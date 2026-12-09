/**
 * One bridge child and MCP client for one `(session id, open turn)` pair.
 *
 * The child is started lazily on the first call in the turn and stays alive
 * across serial and concurrent calls so a screenshot followed by a click sees
 * the same snapshot state. The runtime owns the map and removes the entry when
 * this object reports that the transport went away.
 *
 * @module dsh-mizar/computer-use/bridge
 */
import type { ComputerUseSdk, DiscoveredTool, McpClientLike } from './types.js';
import { type CallProof } from './proof.js';
/** Everything one bridge needs to spawn and call. */
export interface BridgeOptions {
    readonly sdk: ComputerUseSdk;
    readonly command: string;
    readonly clientId: string;
    readonly brokerSocket: string;
    readonly sessionId: string;
    readonly turn: number;
    /** Invoked exactly once when the transport disconnects or close begins. */
    readonly onDisconnected: (bridge: Bridge) => void;
    /** Bound for startup, in milliseconds. */
    readonly startTimeoutMs: number;
    /** Bound for each cleanup step, in milliseconds. */
    readonly cleanupTimeoutMs: number;
}
/** A call that never reached the bridge because it is closing or gone. */
export declare class BridgeUnavailableError extends Error {
    readonly name = "BridgeUnavailableError";
    /**
     * @param detail - the bridge's own `code: message`, when the start failed
     *   after the child answered. Empty keeps the plain sentence.
     */
    constructor(detail?: string);
}
export declare class Bridge {
    #private;
    constructor(options: BridgeOptions);
    /** Stable pool key: one bridge per session and turn number. */
    get key(): string;
    /** Start on first use and return the shared client. */
    ensureStarted(): Promise<McpClientLike>;
    /**
     * Call one raw MCP tool with its proof attached to `params._meta`.
     *
     * The proof never enters `arguments`.
     */
    call(rawTool: string, args: Record<string, unknown>, prepareProof: () => Promise<CallProof>, signal: AbortSignal, timeoutMs: number, toolDefinition: DiscoveredTool): Promise<unknown>;
    /**
     * Tell the bridge the turn is over before its child is closed.
     *
     * The bridge's own `turn_ended` route marks the Node runtime idle and lets the
     * 300 s reaper reclaim it. Not every bridge has started a JS runtime yet, so
     * a bridge that was never connected is a no-op rather than an error.
     */
    turnEnded(payload: Record<string, unknown>, timeoutMs?: number): Promise<void>;
    /**
     * Close the client and transport. Bounded and idempotent.
     */
    close(): Promise<void>;
}
/** The one pool key shape. */
export declare function bridgeKey(sessionId: string, turn: number): string;
/** Close the MCP client and its wrapped transport, bounded and total. */
export declare function closeMcpResources(client: {
    close(): Promise<void>;
} | null, transport: {
    close(): Promise<void>;
} | null, timeoutMs: number): Promise<void>;
/** Await `work`, rejecting on timeout or when `signal` aborts. */
export declare function withTimeout<T>(work: Promise<T>, ms: number, message: string, signal?: AbortSignal): Promise<T>;
/** Await `work`, rejecting immediately when `signal` aborts. */
export declare function withAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T>;
