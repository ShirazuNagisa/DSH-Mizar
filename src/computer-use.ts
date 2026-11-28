/**
 * `dsh-mizar/computer-use` — an optional native ToolRuntime adapter for AGI
 * Mizar's Computer Use bridge.
 *
 * This subpath is independent of the main `dsh-mizar` plugin: it has its own
 * MCP client, its own bridge children, and no dependency on the link. It is
 * inert until a profile supplies `enabled: true` and every managed field.
 *
 * @module dsh-mizar/computer-use
 */
import type { Context } from './dsh.js'
import { ComputerUseConfigError } from './computer-use/config.js'
import { startComputerUse } from './computer-use/runtime.js'

/** Cordis plugin name for the managed profile row. */
export const name = 'mizar-computer-use'

/** Services this plugin cannot work without. */
export const inject = ['tools', 'agents']

/**
 * Mount the adapter.
 *
 * Malformed enabled configuration fails loudly; a missing SDK or an
 * unreachable bridge leaves the adapter inert (no tools, no children) and is
 * reported without any configuration value.
 *
 * @param ctx - plugin context carrying `tools` and `agents`.
 * @param rawConfig - the managed profile row's configuration.
 */
export async function apply(ctx: Context, rawConfig: unknown): Promise<void> {
  try {
    const runtime = await startComputerUse(ctx, rawConfig, {
      log: (message) => console.log(`[mizar/computer-use] ${message}`),
    })
    if (runtime !== null) {
      const config = rawConfig as {
        readonly serverName?: string
      }
      console.log(
        `[mizar/computer-use] registered ${runtime.toolNames.length} tool(s) for ${config.serverName ?? 'MCP'} ` +
          '(bridge children start lazily per session turn)',
      )
    }
  } catch (error) {
    if (error instanceof ComputerUseConfigError) throw error
    // Never echo a value from the environment: the token, client id and proof
    // must not reach a log even when startup fails.
    const kind = error instanceof Error ? error.name : 'unknown error'
    console.error(
      `[mizar/computer-use] unavailable (${kind}); no tools registered and no bridge started`,
    )
  }
}
