/** Default bound for the one-shot discovery child. */
export declare const DEFAULT_DISCOVERY_TIMEOUT_MS = 15000;
/** Default bound for one call to the bridge. */
export declare const DEFAULT_TOOL_CALL_TIMEOUT_MS = 120000;
/** Raw configuration as it arrives from the profile patch. */
export interface Config {
    /** Turn the adapter on. Anything but `true` leaves it inert. */
    enabled?: boolean;
    /** Absolute path to the `agi-cua-bridge` executable. */
    command?: string;
    /** Enrolled client id passed to the bridge. Never logged. */
    clientId?: string;
    /** Path of the desktop broker's Unix socket. */
    brokerSocket?: string;
    /** MCP server namespace; `agi_mizar_computer_use` keeps the current IDs. */
    serverName?: string;
    /** AGI Mizar endpoint file carrying the per-launch token. */
    endpointFile?: string;
    /** Per-call budget forwarded to the MCP client. */
    toolCallTimeoutMs?: number;
    /** Optional discovery budget; defaults to {@link DEFAULT_DISCOVERY_TIMEOUT_MS}. */
    discoveryTimeoutMs?: number;
}
/** A complete managed configuration. */
export interface ManagedConfig {
    readonly command: string;
    readonly clientId: string;
    readonly brokerSocket: string;
    readonly serverName: string;
    readonly endpointFile: string;
    readonly toolCallTimeoutMs: number;
    readonly discoveryTimeoutMs: number;
}
/** What the raw configuration means for activation. */
export type ConfigResolution = {
    readonly kind: 'inert';
} | {
    readonly kind: 'incomplete';
    readonly missing: readonly string[];
} | {
    readonly kind: 'ready';
    readonly value: ManagedConfig;
};
/** A configuration that is enabled but cannot be used as written. */
export declare class ComputerUseConfigError extends Error {
    readonly name = "ComputerUseConfigError";
    constructor(message: string);
}
/**
 * Decide whether the adapter activates.
 *
 * - absent / `enabled: false` → inert;
 * - `enabled: true` with missing or empty managed fields → incomplete (inert);
 * - `enabled: true` with a wrong type, a non-positive timeout, or an invalid
 *   `serverName` → {@link ComputerUseConfigError}, whose message contains no
 *   configured value.
 *
 * @param raw - raw profile configuration.
 * @returns the activation decision.
 */
export declare function resolveConfig(raw: unknown): ConfigResolution;
