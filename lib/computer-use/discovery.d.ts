import type { ComputerUseSdk, DiscoveredTool } from './types.js';
/** Options for {@link discoverTools}. */
export interface DiscoveryOptions {
    readonly sdk: ComputerUseSdk;
    readonly command: string;
    readonly clientId: string;
    readonly brokerSocket: string;
    readonly timeoutMs: number;
    readonly cleanupTimeoutMs: number;
    readonly signal: AbortSignal;
}
/**
 * List the bridge's tools without a DSH session.
 *
 * @param options - command, client id, socket and bounds.
 * @returns the advertised tools, in bridge order.
 */
export declare function discoverTools(options: DiscoveryOptions): Promise<DiscoveredTool[]>;
