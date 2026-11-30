/**
 * Guards a parsed MCP response before it reaches the model.
 *
 * @module dsh-mizar/computer-use/response
 */
import { type CallProof } from './proof.js';
/** Text used when a failure cannot be attributed to a structured bridge error. */
export declare const BRIDGE_CALL_FAILED = "the CUA bridge call failed";
/**
 * Describe a rejected MCP exchange with the desktop's own structured error.
 *
 * Only `error.data` is trusted. The bridge puts `{ code, message }` there and
 * both strings are produced by the broker or the sidecar, so they never quote
 * the failing request, the call proof or the endpoint token — while a
 * transport-layer `error.message` can. Without `data` the caller falls back to
 * its own generic text, which is what keeps tokens out of model-visible errors.
 *
 * @param error - the value thrown by the MCP client.
 * @returns `CODE: message`, `CODE`, `message`, or an empty string.
 */
export declare function describeMcpError(error: unknown): string;
/**
 * Reject a response that echoes the endpoint token or call proof material.
 *
 * The response is inspected as parsed JSON. Normal MCP content and metadata
 * pass through unchanged.
 *
 * @param result - parsed MCP tool response.
 * @param token - current endpoint token.
 * @param proof - proof attached to the corresponding call.
 */
export declare function guardBridgeResult(result: unknown, token: string, proof: CallProof): void;
