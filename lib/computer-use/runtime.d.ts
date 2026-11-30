/**
 * The Computer Use runtime: discovery, tool registration, turn bridge pool and
 * cleanup.
 *
 * Identity rules enforced here:
 *
 * - a call must run for a real DSH session inside an open turn;
 * - one bridge child exists per `(session id, turn)`;
 * - the endpoint token is read immediately before each call and a missing
 *   token fails closed before any spawn or wire write;
 * - the proof travels only in `params._meta`, never in tool arguments and never
 *   back to the model.
 *
 * @module dsh-mizar/computer-use/runtime
 */
import type { Context } from '../dsh.js';
import { PROOF_META_KEY, type CallProof } from './proof.js';
import { type ManagedConfig } from './config.js';
import type { ComputerUseSdk } from './types.js';
/** A call that cannot be attributed to a live DSH turn. */
export declare class ComputerUseCallError extends Error {
    readonly name = "ComputerUseCallError";
    constructor(message: string);
}
/** Generic text for a call the plugin cannot attribute to a bridge error. */
export declare const BRIDGE_CALL_FAILED = "the CUA bridge call failed";
/**
 * Keep a diagnostic only when it cannot carry call credentials.
 *
 * @param detail - candidate text from `describeMcpError`.
 * @param inspected - token and proof of the call, when one was minted.
 * @returns the detail, or the generic fallback when it quotes a secret.
 */
export declare function safeCallFailure(detail: string, inspected: {
    readonly token: string;
    readonly proof: CallProof;
} | null): string;
/** Injection seams for tests. */
export interface ComputerUseDeps {
    /** Defaults to {@link resolveComputerUseSdk}. */
    readonly resolveSdk?: () => Promise<ComputerUseSdk>;
    /** Defaults to `readEndpoint(endpointFile)?.token`. */
    readonly readToken?: (endpointFile: string) => Promise<string | null>;
    /** Defaults to `Date.now`. */
    readonly now?: () => number;
    /** Defaults to 16 random bytes as hex. */
    readonly nonce?: () => string;
    /** Bound for each cleanup step. */
    readonly cleanupTimeoutMs?: number;
    /** Diagnostic sink; never receives config values or proofs. */
    readonly log?: (message: string) => void;
}
/** The whole adapter for one plugin fiber. */
export declare class ComputerUseRuntime {
    #private;
    constructor(ctx: Context, config: ManagedConfig, sdk: ComputerUseSdk, deps?: ComputerUseDeps);
    /** Registered model-facing names, in registration order. Diagnostics/tests. */
    get toolNames(): readonly string[];
    /**
     * Discover, register and subscribe to durable turn ends.
     *
     * A failure rolls back any partial registration and rethrows so the caller
     * can leave the adapter inert.
     */
    start(signal: AbortSignal): Promise<void>;
    /** Unregister tools, disconnect listeners and close every bridge. Idempotent. */
    dispose(): Promise<void>;
}
/**
 * Resolve config, load the SDK and install the adapter.
 *
 * Inert and incomplete configurations return `null` without spawning or
 * registering anything. Malformed enabled configurations throw
 * {@link import('./config.js').ComputerUseConfigError}.
 *
 * @param ctx - plugin context with `tools` and `agents`.
 * @param rawConfig - configuration from the managed profile row.
 * @param deps - test seams.
 * @returns the installed runtime, or `null` when the adapter is inert.
 */
export declare function startComputerUse(ctx: Context, rawConfig: unknown, deps?: ComputerUseDeps): Promise<ComputerUseRuntime | null>;
export { PROOF_META_KEY };
