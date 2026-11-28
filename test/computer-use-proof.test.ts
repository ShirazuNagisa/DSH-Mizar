/**
 * The proof is a wire contract shared with AGI Mizar's Rust core. These tests
 * pin the exact bytes: prefix, NUL, array order, JSON spelling, and the HMAC.
 *
 * @module dsh-mizar/test/computer-use-proof
 */
import { describe, expect, it } from 'vitest'
import {
  PROOF_CONTEXT,
  PROOF_META_KEY,
  createCallProof,
  proofContextBytes,
  proofMac,
  proofMessageBytes,
  proofPayloadJson,
} from '../src/computer-use/proof.js'

const TOKEN = 'token-0123456789abcdef'
const IDENTITY = {
  sessionId: 'session-a',
  turn: 7,
  callId: 'call-a',
  rootCallId: 'root-a',
} as const
const RAW_TOOL = 'get_app_state'
const ISSUED_AT = 1_700_000_000_000
const NONCE = '00112233445566778899aabbccddeeff'

describe('computer-use proof', () => {
  it('signs the exact Rust vector: literal prefix, NUL, canonical array order', () => {
    expect(PROOF_META_KEY).toBe('agi-mizar/dsh-call')
    expect(PROOF_CONTEXT).toBe('agi-mizar/dsh-computer-use')
    expect(proofContextBytes().toString('hex')).toBe('6167692d6d697a61722f6473682d636f6d70757465722d75736500')

    const json =
      '[1,"session-a",7,"call-a","root-a","get_app_state",1700000000000,"00112233445566778899aabbccddeeff"]'
    expect(proofPayloadJson(IDENTITY, RAW_TOOL, ISSUED_AT, NONCE)).toBe(json)

    const message = proofMessageBytes(IDENTITY, RAW_TOOL, ISSUED_AT, NONCE)
    expect(message.toString('hex')).toBe(
      '6167692d6d697a61722f6473682d636f6d70757465722d75736500' +
        '5b312c2273657373696f6e2d61222c372c2263616c6c2d61222c22726f6f742d61222c226765745f6170705f7374617465222c313730303030303030303030302c223030313132323333343435353636373738383939616162626363646465656666225d',
    )
    expect(message[PROOF_CONTEXT.length]).toBe(0)
    expect(proofMac(TOKEN, IDENTITY, RAW_TOOL, ISSUED_AT, NONCE)).toBe(
      'b990756578e9d5a26e3b847e10abe8685b33b298f839feb0bb545c06ba327c73',
    )
  })

  it('mints a proof with a lowercase hex MAC and no model-visible fields', () => {
    const proof = createCallProof(TOKEN, IDENTITY, RAW_TOOL, {
      now: () => ISSUED_AT,
      nonce: () => NONCE,
    })
    expect(proof).toEqual({
      identity: { ...IDENTITY },
      issuedAtUnixMs: ISSUED_AT,
      nonce: NONCE,
      mac: 'b990756578e9d5a26e3b847e10abe8685b33b298f839feb0bb545c06ba327c73',
    })
    expect(proof.mac).toMatch(/^[0-9a-f]{64}$/)
    expect(Object.keys(proof)).not.toContain('token')
  })

  it('fails closed on an empty token', () => {
    expect(() => createCallProof('', IDENTITY, RAW_TOOL)).toThrow(/non-empty endpoint token/)
  })

  it('changes the MAC when the raw tool changes (domain separation)', () => {
    const other = proofMac(TOKEN, IDENTITY, 'click', ISSUED_AT, NONCE)
    expect(other).not.toBe(proofMac(TOKEN, IDENTITY, RAW_TOOL, ISSUED_AT, NONCE))
  })
})
