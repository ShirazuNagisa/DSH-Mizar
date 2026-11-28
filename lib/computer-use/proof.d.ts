/** The `_meta` key the broker reads. */
export declare const PROOF_META_KEY = "agi-mizar/dsh-call";
/** The literal HMAC domain-separation prefix (without the NUL). */
export declare const PROOF_CONTEXT = "agi-mizar/dsh-computer-use";
/** Canonical proof format version. */
export declare const PROOF_VERSION = 1;
/** The invocation a call belongs to. */
export interface CallIdentity {
    readonly sessionId: string;
    readonly turn: number;
    readonly callId: string;
    readonly rootCallId: string;
}
/** The proof object sent on the wire. */
export interface CallProof {
    readonly identity: CallIdentity;
    readonly issuedAtUnixMs: number;
    readonly nonce: string;
    readonly mac: string;
}
/** Optional seams for deterministic tests. */
export interface ProofOptions {
    /** Wall clock in epoch milliseconds. */
    readonly now?: () => number;
    /** Hex nonce generator. */
    readonly nonce?: () => string;
}
/** The NUL-terminated literal prefix bytes. */
export declare function proofContextBytes(): Buffer;
/**
 * The canonical JSON array signed by the MAC.
 *
 * Order matters and is asserted by tests: version first, then the four
 * identity fields, the raw MCP tool name, the issue time, and the nonce.
 */
export declare function proofPayloadJson(identity: CallIdentity, rawTool: string, issuedAtUnixMs: number, nonce: string): string;
/** The exact message bytes the HMAC covers. */
export declare function proofMessageBytes(identity: CallIdentity, rawTool: string, issuedAtUnixMs: number, nonce: string): Buffer;
/** Lowercase hex HMAC-SHA256 keyed by the UTF-8 plugin token. */
export declare function proofMac(token: string, identity: CallIdentity, rawTool: string, issuedAtUnixMs: number, nonce: string): string;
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
export declare function createCallProof(token: string, identity: CallIdentity, rawTool: string, options?: ProofOptions): CallProof;
