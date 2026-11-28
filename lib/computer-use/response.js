/**
 * Guards a parsed MCP response before it reaches the model.
 *
 * @module dsh-mizar/computer-use/response
 */
import { PROOF_META_KEY } from './proof.js';
const BRIDGE_RESULT_LEAK_ERROR = 'dsh-mizar/computer-use: bridge response rejected';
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
export function guardBridgeResult(result, token, proof) {
    const forbidden = [token, proof.mac, proof.nonce, PROOF_META_KEY].filter((value) => value !== '');
    const seen = new Set();
    const pending = [result];
    while (pending.length > 0) {
        const value = pending.pop();
        if (typeof value === 'string') {
            if (containsForbidden(value, forbidden))
                throw new Error(BRIDGE_RESULT_LEAK_ERROR);
            continue;
        }
        if (value === null || typeof value !== 'object' || seen.has(value))
            continue;
        seen.add(value);
        if (Array.isArray(value)) {
            pending.push(...value);
            continue;
        }
        for (const [key, child] of Object.entries(value)) {
            if (containsForbidden(key, forbidden))
                throw new Error(BRIDGE_RESULT_LEAK_ERROR);
            pending.push(child);
        }
    }
}
function containsForbidden(value, forbidden) {
    return forbidden.some((candidate) => value.includes(candidate));
}
