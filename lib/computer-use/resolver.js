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
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
/** A clear failure that never includes a token, proof, or client id. */
export class ComputerUseSdkError extends Error {
    name = 'ComputerUseSdkError';
    constructor(message) {
        super(`dsh-mizar/computer-use: ${message}`);
    }
}
const MCP_CLIENT_PACKAGE = '@deepseek-ai/dsh-mcp-client';
const MCP_SDK_PACKAGE = '@modelcontextprotocol/client';
const MCP_STDIO_PACKAGE = '@modelcontextprotocol/client/stdio';
/**
 * Candidate Electron `package.json` anchors, most specific first.
 *
 * The candidates are returned whether or not this process can stat them: inside
 * `app.asar` only Electron's patched `fs` can see the file, while
 * `createRequire` can still resolve through it. Ordinary npm anchors are
 * resolved separately by {@link resolveComputerUseSdk}.
 */
export function sdkAnchorPaths(options = {}) {
    const execPath = options.execPath ?? process.execPath;
    const resourcesPath = options.resourcesPath ??
        (typeof process.resourcesPath === 'string'
            ? (process.resourcesPath)
            : null);
    const candidates = [];
    const app = /^(.*?)[\\/]Contents[\\/]MacOS[\\/][^\\/]+$/.exec(execPath);
    if (app !== null) {
        candidates.push(join(app[1], 'Contents', 'Resources', 'app.asar', 'dsh', 'package.json'));
    }
    if (typeof resourcesPath === 'string' && resourcesPath !== '') {
        candidates.push(join(resourcesPath, 'app.asar', 'dsh', 'package.json'));
        candidates.push(join(resourcesPath, 'app', 'dsh', 'package.json'));
    }
    return [...new Set(candidates)];
}
/**
 * Resolve and load the three verified exports.
 *
 * @param options - anchor and import seams.
 * @returns the loaded SDK plus the anchor that supplied it.
 * @throws {@link ComputerUseSdkError} when no anchor exposes all three exports.
 */
export async function resolveComputerUseSdk(options = {}) {
    const requireOf = options.createRequire ?? ((anchor) => createRequire(anchor));
    const importModule = options.importModule ?? ((url) => import(url));
    const electronAnchors = sdkAnchorPaths(options);
    for (const anchor of electronAnchors) {
        const sdk = await tryAnchor(anchor, requireOf, importModule);
        if (sdk !== null)
            return sdk;
    }
    if (electronAnchors.length > 0) {
        throw new ComputerUseSdkError('cannot load the public SDK from the active Electron installation ' +
            '(dsh-mcp-client, MCP client, MCP stdio)');
    }
    const npmAnchor = npmHostAnchor(options);
    if (npmAnchor !== null) {
        const sdk = await tryAnchor(npmAnchor, requireOf, importModule);
        if (sdk !== null)
            return sdk;
    }
    const pluginSdk = await tryAnchor(import.meta.url, requireOf, importModule);
    if (pluginSdk !== null)
        return pluginSdk;
    throw new ComputerUseSdkError('cannot load the running DSH public SDK (dsh-mcp-client, MCP client, MCP stdio)');
}
/** Resolve the ordinary npm CLI entry, following shims and package-manager links. */
function npmHostAnchor(options) {
    const argv1 = options.argv1 === undefined ? process.argv[1] : options.argv1;
    if (typeof argv1 !== 'string' || argv1 === '')
        return null;
    try {
        return (options.realpath ?? realpathSync)(argv1);
    }
    catch {
        return argv1;
    }
}
/** Try one anchor; `null` means it did not expose the full contract. */
async function tryAnchor(anchor, requireOf, importModule) {
    try {
        const require = requireOf(anchor);
        const mcpPath = require.resolve(MCP_CLIENT_PACKAGE);
        const mcpRequire = requireOf(mcpPath);
        const clientPath = mcpRequire.resolve(MCP_SDK_PACKAGE);
        const stdioPath = mcpRequire.resolve(MCP_STDIO_PACKAGE);
        const [mcp, client, stdio] = await Promise.all([
            importModule(pathToFileURL(mcpPath).href),
            importModule(pathToFileURL(clientPath).href),
            importModule(pathToFileURL(stdioPath).href),
        ]);
        const createMcpToolDefinition = mcp['createMcpToolDefinition'];
        const Client = client['Client'];
        const StdioClientTransport = stdio['StdioClientTransport'];
        if (typeof createMcpToolDefinition !== 'function' ||
            typeof Client !== 'function' ||
            typeof StdioClientTransport !== 'function') {
            return null;
        }
        return {
            createMcpToolDefinition: createMcpToolDefinition,
            Client: Client,
            StdioClientTransport: StdioClientTransport,
            anchors: [String(anchor)],
        };
    }
    catch {
        return null;
    }
}
