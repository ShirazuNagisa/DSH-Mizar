/**
 * Anchor resolution: prefer the packaged Electron installation, then
 * ordinary npm's real CLI entry, then this module's own require.
 *
 * @module dsh-mizar/test/computer-use-resolver
 */
import { describe, expect, it } from 'vitest'
import {
  ComputerUseSdkError,
  resolveComputerUseSdk,
  sdkAnchorPaths,
} from '../src/computer-use/resolver.js'

const EXEC = '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness'
const APP_ANCHOR =
  '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/package.json'
const NPM_CLI = '/opt/dsh/node_modules/@deepseek-ai/dsh/dist/cli.js'
const NPM_MCP_CLIENT = '/opt/dsh/node_modules/@deepseek-ai/dsh-mcp-client/dist/index.js'

/** Module exports keyed by the resolved file suffix. */
const MODULES: Record<string, Record<string, unknown>> = {
  '@deepseek-ai/dsh-mcp-client': { createMcpToolDefinition: () => undefined },
  '@modelcontextprotocol/client': { Client: class {} },
  '@modelcontextprotocol/client/stdio': { StdioClientTransport: class {} },
}

function fakeImport(url: string): Promise<Record<string, unknown>> {
  const specifiers = Object.keys(MODULES).sort((a, b) => b.length - a.length)
  for (const specifier of specifiers) {
    if (url.includes(specifier) || url.includes(specifier.replaceAll('/', '_'))) {
      return Promise.resolve(MODULES[specifier] as Record<string, unknown>)
    }
  }
  return Promise.reject(new Error('unknown module'))
}

/** Host resolution must hand off to the resolved dsh-mcp-client package. */
function fakeHostRequire(mcpClientPath: string): { resolve(specifier: string): string } {
  return {
    resolve: (specifier) => {
      if (specifier === '@deepseek-ai/dsh-mcp-client') return mcpClientPath
      throw new Error(`host must not resolve ${specifier} directly`)
    },
  }
}

/** Resolve MCP packages from the dsh-mcp-client package's own dependency tree. */
function fakeMcpClientRequire(mcpClientPath: string): { resolve(specifier: string): string } {
  const root = mcpClientPath.replace(/\/dist\/index\.js$/, '/node_modules')
  return {
    resolve: (specifier) => `${root}/${specifier}.js`,
  }
}

describe('computer-use resolver', () => {
  it('derives the packaged app.asar anchor from process.execPath', () => {
    expect(
      sdkAnchorPaths({
        execPath: EXEC,
      }),
    ).toEqual([APP_ANCHOR])
  })

  it('supports process.resourcesPath for asar and unpacked layouts', () => {
    expect(
      sdkAnchorPaths({
        execPath: '/usr/local/bin/node',
        resourcesPath: '/Applications/X.app/Contents/Resources',
      }),
    ).toEqual([
      '/Applications/X.app/Contents/Resources/app.asar/dsh/package.json',
      '/Applications/X.app/Contents/Resources/app/dsh/package.json',
    ])
  })

  it('does not stat anchors: only Electron can see inside app.asar', () => {
    expect(
      sdkAnchorPaths({
        execPath: EXEC,
      }),
    ).toEqual([APP_ANCHOR])
  })

  it('loads the first anchor that exposes all three public functions', async () => {
    const requireAnchors: string[] = []
    const imported: string[] = []
    const sdk = await resolveComputerUseSdk({
      execPath: EXEC,
      createRequire: (anchor) => {
        requireAnchors.push(String(anchor))
        const mcp = '/sdk/node_modules/@deepseek-ai/dsh-mcp-client/dist/index.js'
        if (String(anchor) === APP_ANCHOR) return fakeHostRequire(mcp)
        if (String(anchor) === mcp) return fakeMcpClientRequire(mcp)
        throw new Error('unexpected anchor')
      },
      importModule: (url) => {
        imported.push(url)
        return fakeImport(url)
      },
    })

    expect(requireAnchors).toEqual([
      APP_ANCHOR,
      '/sdk/node_modules/@deepseek-ai/dsh-mcp-client/dist/index.js',
    ])
    expect(sdk.anchors).toEqual([APP_ANCHOR])
    expect(imported).toHaveLength(3)
    expect(imported.every((url) => url.startsWith('file://'))).toBe(true)
    expect(typeof sdk.createMcpToolDefinition).toBe('function')
    expect(typeof sdk.Client).toBe('function')
    expect(typeof sdk.StdioClientTransport).toBe('function')
  })

  it('prefers the realpathed npm CLI anchor and uses its package-local MCP SDK copy', async () => {
    const realpathCalls: string[] = []
    const requireAnchors: string[] = []
    const imported: string[] = []
    const sdk = await resolveComputerUseSdk({
      execPath: '/usr/local/bin/node',
      resourcesPath: null,
      argv1: '/usr/local/bin/dsh',
      realpath: (path) => {
        realpathCalls.push(path)
        return NPM_CLI
      },
      createRequire: (anchor) => {
        requireAnchors.push(String(anchor))
        if (String(anchor) === NPM_CLI) return fakeHostRequire(NPM_MCP_CLIENT)
        if (String(anchor) === NPM_MCP_CLIENT) return fakeMcpClientRequire(NPM_MCP_CLIENT)
        throw new Error('plugin fallback should not be used')
      },
      importModule: (url) => {
        imported.push(url)
        return fakeImport(url)
      },
    })

    expect(realpathCalls).toEqual(['/usr/local/bin/dsh'])
    expect(requireAnchors).toEqual([NPM_CLI, NPM_MCP_CLIENT])
    expect(sdk.anchors).toEqual([NPM_CLI])
    expect(imported).toEqual([
      'file:///opt/dsh/node_modules/@deepseek-ai/dsh-mcp-client/dist/index.js',
      'file:///opt/dsh/node_modules/@deepseek-ai/dsh-mcp-client/node_modules/@modelcontextprotocol/client.js',
      'file:///opt/dsh/node_modules/@deepseek-ai/dsh-mcp-client/node_modules/@modelcontextprotocol/client/stdio.js',
    ])
  })

  it('falls back to createRequire(import.meta.url) for npm hosts', async () => {
    const anchors: string[] = []
    const pluginCli = '/plugin/node_modules/@deepseek-ai/dsh/dist/cli.cjs'
    const pluginMcp = '/plugin/node_modules/@deepseek-ai/dsh-mcp-client/dist/index.js'
    await resolveComputerUseSdk({
      execPath: '/usr/local/bin/node',
      resourcesPath: null,
      argv1: '/usr/local/bin/dsh',
      realpath: () => pluginCli,
      createRequire: (anchor) => {
        const label = String(anchor)
        anchors.push(label)
        if (label === pluginCli) throw new Error('host package is incomplete')
        if (/^file:\/\/.*computer-use\/resolver\.(ts|js)$/.test(label)) {
          return fakeHostRequire(pluginMcp)
        }
        if (label === pluginMcp) return fakeMcpClientRequire(pluginMcp)
        throw new Error(`unexpected anchor ${label}`)
      },
      importModule: fakeImport,
    })

    expect(anchors[0]).toBe(pluginCli)
    expect(anchors[1]).toMatch(/^file:\/\/.*computer-use\/resolver\.(ts|js)$/)
    expect(anchors[2]).toBe(pluginMcp)
  })

  it.each(['.cjs', '.mjs'])('supports current Node %s CLI entry anchors', async (extension) => {
    const cli = `/opt/dsh/bin/dsh${extension}`
    const mcp = '/opt/dsh/node_modules/@deepseek-ai/dsh-mcp-client/dist/index.js'
    const sdk = await resolveComputerUseSdk({
      execPath: '/usr/local/bin/node',
      resourcesPath: null,
      argv1: cli,
      realpath: (path) => path,
      createRequire: (anchor) => {
        if (String(anchor) === cli) return fakeHostRequire(mcp)
        if (String(anchor) === mcp) return fakeMcpClientRequire(mcp)
        throw new Error('unexpected anchor')
      },
      importModule: fakeImport,
    })

    expect(sdk.anchors).toEqual([cli])
  })

  it('keeps the packaged Electron anchor preferred over npm', async () => {
    const anchors: string[] = []
    const sdk = await resolveComputerUseSdk({
      execPath: EXEC,
      argv1: '/usr/local/bin/dsh',
      realpath: () => NPM_CLI,
      createRequire: (anchor) => {
        anchors.push(String(anchor))
        const mcp = '/electron/node_modules/@deepseek-ai/dsh-mcp-client/dist/index.js'
        if (String(anchor) === APP_ANCHOR) return fakeHostRequire(mcp)
        if (String(anchor) === mcp) return fakeMcpClientRequire(mcp)
        throw new Error('npm anchor should not be used')
      },
      importModule: fakeImport,
    })

    expect(anchors[0]).toBe(APP_ANCHOR)
    expect(sdk.anchors).toEqual([APP_ANCHOR])
  })

  it('fails closed when the active Electron installation is incomplete', async () => {
    const anchors: string[] = []
    await expect(
      resolveComputerUseSdk({
        execPath: EXEC,
        argv1: '/usr/local/bin/dsh',
        realpath: () => NPM_CLI,
        createRequire: (anchor) => {
          anchors.push(String(anchor))
          throw new Error('Electron package is incomplete')
        },
      }),
    ).rejects.toBeInstanceOf(ComputerUseSdkError)

    expect(anchors).toEqual([APP_ANCHOR])
  })

  it('fails clearly when no anchor exposes the public exports', async () => {
    await expect(
      resolveComputerUseSdk({
        execPath: '/usr/local/bin/node',
        resourcesPath: null,
        argv1: null,
        createRequire: () => ({ resolve: () => '/missing.js' }),
        importModule: () => Promise.resolve({}),
      }),
    ).rejects.toBeInstanceOf(ComputerUseSdkError)
  })
})
