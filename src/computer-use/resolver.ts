/**
 * Load the public DSH SDK from the installation that is already running.
 *
 * This plugin ships as a profile dependency and must not pull a second copy of
 * the harness runtime with it. It therefore never imports the SDK statically:
 * it resolves the packages from an installation anchor and dynamically imports
 * the resolved files.
 *
 * Anchor order:
 *
 * 1. `process.execPath` when Electron is running as Node —
 *    `<...>.app/Contents/Resources/app.asar/dsh/package.json`;
 * 2. `process.resourcesPath` (`app.asar/dsh` or unpacked `app/dsh`);
 * 3. the real runtime entry from `process.argv[1]` for ordinary npm hosts;
 * 4. `createRequire(import.meta.url)` only as the npm-host plugin fallback.
 *
 * Electron anchors are authoritative. If the active installation is
 * incomplete, resolution fails instead of silently using the plugin's copy.
 *
 * Every seam is injectable so tests never need the real installation.
 *
 * @module dsh-mizar/computer-use/resolver
 */
import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ComputerUseSdk, McpClientLike, McpTransportLike } from './types.js'

/** A resolved package file path. */
type RequireLike = { resolve(specifier: string): string }
type ModuleExports = Record<string, unknown>
type ImportModule = (url: string) => Promise<ModuleExports>

/** Injection points for anchor and import tests. */
export interface ResolverOptions {
  /** Defaults to `process.execPath`. */
  readonly execPath?: string
  /** Defaults to `process.resourcesPath` when the host defines it. */
  readonly resourcesPath?: string | null
  /** Defaults to `createRequire`. */
  readonly createRequire?: (anchor: string | URL) => RequireLike
  /** Defaults to dynamic `import()`. */
  readonly importModule?: ImportModule
  /** Defaults to `process.argv[1]`; use `null` to disable the npm host anchor. */
  readonly argv1?: string | null
  /** Defaults to `realpathSync`. */
  readonly realpath?: (path: string) => string
}

/** A clear failure that never includes a token, proof, or client id. */
export class ComputerUseSdkError extends Error {
  override readonly name = 'ComputerUseSdkError'

  constructor(message: string) {
    super(`dsh-mizar/computer-use: ${message}`)
  }
}

const MCP_CLIENT_PACKAGE = '@deepseek-ai/dsh-mcp-client'
const MCP_SDK_PACKAGE = '@modelcontextprotocol/client'
const MCP_STDIO_PACKAGE = '@modelcontextprotocol/client/stdio'

/**
 * Candidate Electron `package.json` anchors, most specific first.
 *
 * The candidates are returned whether or not this process can stat them: inside
 * `app.asar` only Electron's patched `fs` can see the file, while
 * `createRequire` can still resolve through it. Ordinary npm anchors are
 * resolved separately by {@link resolveComputerUseSdk}.
 */
export function sdkAnchorPaths(options: ResolverOptions = {}): string[] {
  const execPath = options.execPath ?? process.execPath
  const resourcesPath =
    options.resourcesPath ??
    (typeof (process as unknown as { resourcesPath?: unknown }).resourcesPath === 'string'
      ? ((process as unknown as { resourcesPath: string }).resourcesPath)
      : null)
  const candidates: string[] = []
  const app = /^(.*?)[\\/]Contents[\\/]MacOS[\\/][^\\/]+$/.exec(execPath)
  if (app !== null) {
    candidates.push(join(app[1] as string, 'Contents', 'Resources', 'app.asar', 'dsh', 'package.json'))
  }
  if (typeof resourcesPath === 'string' && resourcesPath !== '') {
    candidates.push(join(resourcesPath, 'app.asar', 'dsh', 'package.json'))
    candidates.push(join(resourcesPath, 'app', 'dsh', 'package.json'))
  }

  return [...new Set(candidates)]
}

/**
 * Resolve and load the three verified exports.
 *
 * @param options - anchor and import seams.
 * @returns the loaded SDK plus the anchor that supplied it.
 * @throws {@link ComputerUseSdkError} when no anchor exposes all three exports.
 */
export async function resolveComputerUseSdk(options: ResolverOptions = {}): Promise<ComputerUseSdk> {
  const requireOf = options.createRequire ?? ((anchor: string | URL) => createRequire(anchor))
  const importModule = options.importModule ?? ((url: string) => import(url) as Promise<ModuleExports>)
  const electronAnchors = sdkAnchorPaths(options)

  for (const anchor of electronAnchors) {
    const sdk = await tryAnchor(anchor, requireOf, importModule)
    if (sdk !== null) return sdk
  }

  if (electronAnchors.length > 0) {
    throw new ComputerUseSdkError(
      'cannot load the public SDK from the active Electron installation ' +
        '(dsh-mcp-client, MCP client, MCP stdio)',
    )
  }

  const npmAnchor = npmHostAnchor(options)
  if (npmAnchor !== null) {
    const sdk = await tryAnchor(npmAnchor, requireOf, importModule)
    if (sdk !== null) return sdk
  }

  const pluginSdk = await tryAnchor(import.meta.url, requireOf, importModule)
  if (pluginSdk !== null) return pluginSdk

  throw new ComputerUseSdkError(
    'cannot load the running DSH public SDK (dsh-mcp-client, MCP client, MCP stdio)',
  )
}

/** Resolve the ordinary npm CLI entry, following shims and package-manager links. */
function npmHostAnchor(options: ResolverOptions): string | null {
  const argv1 = options.argv1 === undefined ? process.argv[1] : options.argv1
  if (typeof argv1 !== 'string' || argv1 === '') return null

  try {
    return (options.realpath ?? realpathSync)(argv1)
  } catch {
    return argv1
  }
}

/** Try one anchor; `null` means it did not expose the full contract. */
async function tryAnchor(
  anchor: string | URL,
  requireOf: (anchor: string | URL) => RequireLike,
  importModule: ImportModule,
): Promise<ComputerUseSdk | null> {
  try {
    const require = requireOf(anchor)
    const mcpPath = require.resolve(MCP_CLIENT_PACKAGE)
    const mcpRequire = requireOf(mcpPath)
    const clientPath = mcpRequire.resolve(MCP_SDK_PACKAGE)
    const stdioPath = mcpRequire.resolve(MCP_STDIO_PACKAGE)

    const [mcp, client, stdio] = await Promise.all([
      importModule(pathToFileURL(mcpPath).href),
      importModule(pathToFileURL(clientPath).href),
      importModule(pathToFileURL(stdioPath).href),
    ])

    const createMcpToolDefinition = mcp['createMcpToolDefinition']
    const Client = client['Client']
    const StdioClientTransport = stdio['StdioClientTransport']
    if (
      typeof createMcpToolDefinition !== 'function' ||
      typeof Client !== 'function' ||
      typeof StdioClientTransport !== 'function'
    ) {
      return null
    }

    return {
      createMcpToolDefinition: createMcpToolDefinition as ComputerUseSdk['createMcpToolDefinition'],
      Client: Client as new (
        clientInfo: { readonly name: string; readonly version: string },
        options?: { readonly capabilities?: Record<string, unknown> },
      ) => McpClientLike,
      StdioClientTransport: StdioClientTransport as new (params: {
        readonly command: string
        readonly args?: readonly string[]
        readonly stderr?: 'pipe'
      }) => McpTransportLike,
      anchors: [String(anchor)],
    }
  } catch {
    return null
  }
}
