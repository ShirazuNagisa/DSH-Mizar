/**
 * The 11 IDs the model sees today must survive the move from the generic MCP
 * bridge to this adapter.
 *
 * @module dsh-mizar/test/computer-use-naming
 */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  HASH_LENGTH,
  MAX_PUBLIC_NAME_LENGTH,
  publicToolName,
} from '../src/computer-use/naming.js'

const SERVER = 'agi_mizar_computer_use'
const RAW_TOOLS = [
  'list_apps',
  'get_app_state',
  'click',
  'perform_secondary_action',
  'set_value',
  'select_text',
  'scroll',
  'drag',
  'press_key',
  'type_text',
  'paste',
] as const

describe('publicToolName', () => {
  it('keeps all 11 current model-facing IDs verbatim', () => {
    expect(RAW_TOOLS.map((raw) => publicToolName(SERVER, raw))).toEqual([
      'mcp__agi_mizar_computer_use__list_apps',
      'mcp__agi_mizar_computer_use__get_app_state',
      'mcp__agi_mizar_computer_use__click',
      'mcp__agi_mizar_computer_use__perform_secondary_action',
      'mcp__agi_mizar_computer_use__set_value',
      'mcp__agi_mizar_computer_use__select_text',
      'mcp__agi_mizar_computer_use__scroll',
      'mcp__agi_mizar_computer_use__drag',
      'mcp__agi_mizar_computer_use__press_key',
      'mcp__agi_mizar_computer_use__type_text',
      'mcp__agi_mizar_computer_use__paste',
    ])
  })

  it('normalizes invalid characters and appends a 12-hex SHA-256 suffix', () => {
    const name = publicToolName(SERVER, 'click/element')
    expect(name).toBe(
      `mcp__agi_mizar_computer_use__click_element_${hashOf(SERVER, 'click/element')}`,
    )
    expect(name).not.toContain('/')
  })

  it('truncates long names to 64 characters with the identity hash', () => {
    const raw = 'a'.repeat(80)
    const name = publicToolName(SERVER, raw)
    expect(name.length).toBe(MAX_PUBLIC_NAME_LENGTH)
    expect(name.endsWith(`_${hashOf(SERVER, raw)}`)).toBe(true)
    expect(name).toMatch(/^[A-Za-z0-9_-]+$/)
  })

  it('does not collapse two distinct identities into one public name', () => {
    const first = publicToolName(SERVER, 'click/element')
    const second = publicToolName(SERVER, 'click:element')
    expect(first).not.toBe(second)
  })
})

function hashOf(serverName: string, rawName: string): string {
  return createHash('sha256')
    .update(`${serverName}\0${rawName}`)
    .digest('hex')
    .slice(0, HASH_LENGTH)
}
