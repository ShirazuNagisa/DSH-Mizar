/**
 * Guards a parsed MCP response before it reaches the model.
 *
 * @module dsh-mizar/computer-use/response
 */
import { PROOF_META_KEY } from './proof.js';
const BRIDGE_RESULT_LEAK_ERROR = 'dsh-mizar/computer-use: bridge response rejected';
/** Text used when a failure cannot be attributed to a structured bridge error. */
export const BRIDGE_CALL_FAILED = 'the CUA bridge call failed';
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
export function describeMcpError(error) {
    if (typeof error !== 'object' || error === null)
        return '';
    const data = error.data;
    if (typeof data !== 'object' || data === null)
        return '';
    const code = data.code;
    const message = data.message;
    const codeText = typeof code === 'string' ? code.trim() : '';
    const messageText = typeof message === 'string' ? message.trim() : '';
    if (codeText === '' && messageText === '')
        return '';
    if (messageText === '')
        return codeText;
    if (codeText === '')
        return messageText;
    return `${codeText}: ${messageText}`;
}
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
