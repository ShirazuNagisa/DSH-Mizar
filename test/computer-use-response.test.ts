/**
 * Response guard tests use fake proof material only.
 *
 * @module dsh-mizar/test/computer-use-response
 */
import { describe, expect, it } from 'vitest'
import type { CallProof } from '../src/computer-use/proof.js'
import { PROOF_META_KEY } from '../src/computer-use/proof.js'
import { describeMcpError, guardBridgeResult } from '../src/computer-use/response.js'

const TOKEN = 'fake-endpoint-token'
const PROOF: CallProof = {
  identity: {
    sessionId: 'fake-session',
    turn: 1,
    callId: 'fake-call',
    rootCallId: 'fake-root-call',
  },
  issuedAtUnixMs: 1_700_000_000_000,
  nonce: 'fake-proof-nonce',
  mac: 'fake-proof-mac',
}
const LEAK_ERROR = 'dsh-mizar/computer-use: bridge response rejected'

describe('computer-use response guard', () => {
  it('preserves normal text, image, resource, structured, error and meta responses', () => {
    const result = {
      content: [
        { type: 'text', text: 'captured the requested window' },
        { type: 'image', data: 'ZmFrZS1pbWFnZQ==', mimeType: 'image/png' },
        {
          type: 'resource',
          resource: { uri: 'file:///tmp/fake-resource.txt', text: 'normal resource' },
        },
        {
          type: 'text',
          text: 'permission denied by the app',
          annotations: { audience: ['assistant'], priority: 1 },
        },
      ],
      structuredContent: {
        ok: false,
        nested: [{ title: 'normal structured text', count: 2 }],
      },
      isError: true,
      _meta: { traceId: 'fake-trace-id', source: 'fake-bridge' },
    }
    const before = structuredClone(result)

    expect(() => guardBridgeResult(result, TOKEN, PROOF)).not.toThrow()
    expect(result).toEqual(before)
  })

  it.each([
    ['text content', { content: [{ type: 'text', text: `token=${TOKEN}` }] }],
    [
      'error content',
      { isError: true, content: [{ type: 'text', text: `mac=${PROOF.mac}` }] },
    ],
    [
      'structured data',
      { structuredContent: { nested: [{ value: `nonce=${PROOF.nonce}` }] } },
    ],
    ['response meta', { _meta: { [PROOF_META_KEY]: 'redacted' } }],
  ])('rejects proof material echoed in %s', (_label, result) => {
    expect(() => guardBridgeResult(result, TOKEN, PROOF)).toThrow(LEAK_ERROR)
  })

  it('rejects proof material echoed in an object key', () => {
    const result = { structuredContent: { [`prefix-${TOKEN}`]: 'value' } }

    expect(() => guardBridgeResult(result, TOKEN, PROOF)).toThrow(LEAK_ERROR)
  })
})

describe('describeMcpError', () => {
  it('keeps the bridge code and message', () => {
    const error = Object.assign(new Error('request rejected'), {
      data: { code: 'PROTOCOL_MISMATCH', message: 'missing required field stateEpoch' },
    })
    expect(describeMcpError(error)).toBe('PROTOCOL_MISMATCH: missing required field stateEpoch')
  })

  it('answers one field when only one is present', () => {
    expect(describeMcpError({ data: { code: 'WINDOW_GONE' } })).toBe('WINDOW_GONE')
    expect(describeMcpError({ data: { message: 'bridge rejected' } })).toBe('bridge rejected')
  })

  it('answers nothing for a transport error that could quote the request', () => {
    expect(describeMcpError(new Error('spawn failed: --uds /tmp/x'))).toBe('')
    expect(describeMcpError(undefined)).toBe('')
    expect(describeMcpError({ data: null })).toBe('')
  })
})
