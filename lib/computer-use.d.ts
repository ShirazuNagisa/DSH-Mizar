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
import type { Context } from './dsh.js';
/** Cordis plugin name for the managed profile row. */
export declare const name = "mizar-computer-use";
/** Services this plugin cannot work without. */
export declare const inject: string[];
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
export declare function apply(ctx: Context, rawConfig: unknown): Promise<void>;
