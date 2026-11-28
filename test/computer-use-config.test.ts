/**
 * Activation is deliberately strict: absent or incomplete configuration must
 * mean "no child and no tools", while a malformed enabled configuration must
 * fail without echoing a value.
 *
 * @module dsh-mizar/test/computer-use-config
 */
import { describe, expect, it } from 'vitest'
import {
  ComputerUseConfigError,
  DEFAULT_DISCOVERY_TIMEOUT_MS,
  resolveConfig,
} from '../src/computer-use/config.js'

const READY = {
  enabled: true,
  command: '/Applications/AGI Mizar.app/Contents/MacOS/agi-cua-bridge',
  clientId: 'enrolled-client-secret',
  brokerSocket: '/tmp/agi-cua.sock',
  serverName: 'agi_mizar_computer_use',
  endpointFile: '~/.agi-mizar/endpoint.json',
  toolCallTimeoutMs: 30_000,
} as const

describe('computer-use config', () => {
  it('defaults to inert', () => {
    expect(resolveConfig(undefined)).toEqual({ kind: 'inert' })
    expect(resolveConfig({})).toEqual({ kind: 'inert' })
    expect(resolveConfig({ ...READY, enabled: false })).toEqual({ kind: 'inert' })
  })

  it('does not export a Cordis Config schema', async () => {
    const plugin = await import('../src/computer-use.js')
    expect('Config' in plugin).toBe(false)
  })

  it('treats a missing managed field as incomplete, not as an error', () => {
    const { clientId: _omit, ...partial } = READY
    expect(resolveConfig(partial)).toEqual({
      kind: 'incomplete',
      missing: ['clientId'],
    })
  })

  it('treats empty managed fields as incomplete', () => {
    expect(resolveConfig({ ...READY, command: '   ' })).toEqual({
      kind: 'incomplete',
      missing: ['command'],
    })
  })

  it('accepts a complete managed configuration and applies only the discovery default', () => {
    const { enabled: _enabled, ...managed } = READY
    expect(resolveConfig(READY)).toEqual({
      kind: 'ready',
      value: { ...managed, discoveryTimeoutMs: DEFAULT_DISCOVERY_TIMEOUT_MS },
    })
  })

  it('rejects a non-boolean enabled flag without echoing it', () => {
    expect(() => resolveConfig({ ...READY, enabled: 'enrolled-client-secret' })).toThrow(
      ComputerUseConfigError,
    )
    try {
      resolveConfig({ ...READY, enabled: 'enrolled-client-secret' })
    } catch (error) {
      expect(String(error)).not.toContain('enrolled-client-secret')
    }
  })

  it('rejects a wrong field type without echoing its value', () => {
    const secret = 'enrolled-client-secret'
    try {
      resolveConfig({ ...READY, clientId: { secret } })
      throw new Error('expected a config error')
    } catch (error) {
      expect(error).toBeInstanceOf(ComputerUseConfigError)
      expect(String(error)).toContain('clientId must be a string')
      expect(String(error)).not.toContain(secret)
    }
  })

  it('rejects non-positive and non-integer timeouts', () => {
    expect(() => resolveConfig({ ...READY, toolCallTimeoutMs: 0 })).toThrow(/positive integer/)
    expect(() => resolveConfig({ ...READY, toolCallTimeoutMs: 1.5 })).toThrow(/positive integer/)
    expect(() => resolveConfig({ ...READY, discoveryTimeoutMs: -1 })).toThrow(/positive integer/)
  })

  it('rejects a server name that could not produce a valid MCP namespace', () => {
    expect(() => resolveConfig({ ...READY, serverName: 'bad name!' })).toThrow(/serverName must match/)
  })
})
