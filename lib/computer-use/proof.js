/**
 * The per-call proof AGI Mizar's broker uses to bind a CUA tool call to one DSH
 * invocation.
 *
 * The broker never trusts the bridge's claimed session id. It accepts a call
 * only when `params._meta['agi-mizar/dsh-call']` carries an identity, a fresh
 * issue time, a one-time nonce, and an HMAC-SHA256 over a canonical byte
 * sequence keyed by the endpoint token the desktop minted for this launch.
 *
 * Byte layout (the Rust core's vector, not a new format):
 *
 * ```
 * "agi-mizar/dsh-computer-use" || 0x00 ||
 *   UTF-8(JSON.stringify([1, sessionId, turn, callId, rootCallId, rawTool,
 *                         issuedAtUnixMs, nonce]))
 * ```
 *
 * Nothing here is model-visible: the proof is attached to the MCP request's
 * `_meta`, never to tool arguments, and it is never returned to the caller.
 *
 * @module dsh-mizar/computer-use/proof
 */
import { createHmac, randomBytes } from 'node:crypto';
/** The `_meta` key the broker reads. */
export const PROOF_META_KEY = 'agi-mizar/dsh-call';
/** The literal HMAC domain-separation prefix (without the NUL). */
export const PROOF_CONTEXT = 'agi-mizar/dsh-computer-use';
/** Canonical proof format version. */
export const PROOF_VERSION = 1;
/** The NUL-terminated literal prefix bytes. */
export function proofContextBytes() {
    return Buffer.concat([Buffer.from(PROOF_CONTEXT, 'utf8'), Buffer.from([0])]);
}
/**
 * The canonical JSON array signed by the MAC.
 *
 * Order matters and is asserted by tests: version first, then the four
 * identity fields, the raw MCP tool name, the issue time, and the nonce.
 */
export function proofPayloadJson(identity, rawTool, issuedAtUnixMs, nonce) {
    return JSON.stringify([
        PROOF_VERSION,
        identity.sessionId,
        identity.turn,
        identity.callId,
        identity.rootCallId,
        rawTool,
        issuedAtUnixMs,
        nonce,
    ]);
}
/** The exact message bytes the HMAC covers. */
export function proofMessageBytes(identity, rawTool, issuedAtUnixMs, nonce) {
    return Buffer.concat([
        proofContextBytes(),
        Buffer.from(proofPayloadJson(identity, rawTool, issuedAtUnixMs, nonce), 'utf8'),
    ]);
}
/** Lowercase hex HMAC-SHA256 keyed by the UTF-8 plugin token. */
export function proofMac(token, identity, rawTool, issuedAtUnixMs, nonce) {
    return createHmac('sha256', Buffer.from(token, 'utf8'))
        .update(proofMessageBytes(identity, rawTool, issuedAtUnixMs, nonce))
        .digest('hex');
}
/**
 * Mint one proof for one call.
 *
 * The caller owns the token life cycle: it reads the current endpoint file
 * immediately before calling, so a desktop restart invalidates the previous
 * token here rather than at the broker.
 *
 * @param token - current `readEndpoint(endpointFile).token`, non-empty.
 * @param identity - DSH session, turn and call identity.
 * @param rawTool - the upstream MCP tool name (`tools/call.params.name`).
 * @param options - clock and nonce seams.
 * @returns the proof to place under {@link PROOF_META_KEY}.
 */
export function createCallProof(token, identity, rawTool, options = {}) {
    if (token === '')
        throw new Error('computer-use proof requires a non-empty endpoint token');
    const now = options.now ?? Date.now;
    const nonce = (options.nonce ?? (() => randomBytes(16).toString('hex')))();
    const issuedAtUnixMs = now();
    return {
        identity: {
            sessionId: identity.sessionId,
            turn: identity.turn,
            callId: identity.callId,
            rootCallId: identity.rootCallId,
        },
        issuedAtUnixMs,
        nonce,
        mac: proofMac(token, identity, rawTool, issuedAtUnixMs, nonce),
    };
}
