/**
 * Guards a parsed MCP response before it reaches the model.
 *
 * @module dsh-mizar/computer-use/response
 */
import { type CallProof } from './proof.js';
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
