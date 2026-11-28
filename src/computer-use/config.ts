/**
 * Configuration for the optional Computer Use adapter.
 *
 * The managed profile row activates the adapter only when `enabled: true`
 * arrives together with every required field.
 *
 * This module intentionally exports no Cordis `Config` schema. The managed
 * fields carry deployment identity, and Cordis schema failures can echo rejected
 * values into the composition log. Validation therefore happens in
 * {@link resolveConfig}, where every message names the field and never its
 * value. Installed Cordis passes raw config through unchanged when a plugin has
 * no `Config`.
 *
 * @module dsh-mizar/computer-use/config
 */
/** The server name contract imposed by the DSH MCP client. */
const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

/** Default bound for the one-shot discovery child. */
export const DEFAULT_DISCOVERY_TIMEOUT_MS = 15_000

/** Default bound for one call to the bridge. */
export const DEFAULT_TOOL_CALL_TIMEOUT_MS = 120_000

/** Raw configuration as it arrives from the profile patch. */
export interface Config {
  /** Turn the adapter on. Anything but `true` leaves it inert. */
  enabled?: boolean
  /** Absolute path to the `agi-cua-bridge` executable. */
  command?: string
  /** Enrolled client id passed to the bridge. Never logged. */
  clientId?: string
  /** Path of the desktop broker's Unix socket. */
  brokerSocket?: string
  /** MCP server namespace; `agi_mizar_computer_use` keeps the current IDs. */
  serverName?: string
  /** AGI Mizar endpoint file carrying the per-launch token. */
  endpointFile?: string
  /** Per-call budget forwarded to the MCP client. */
  toolCallTimeoutMs?: number
  /** Optional discovery budget; defaults to {@link DEFAULT_DISCOVERY_TIMEOUT_MS}. */
  discoveryTimeoutMs?: number
}

/** A complete managed configuration. */
export interface ManagedConfig {
  readonly command: string
  readonly clientId: string
  readonly brokerSocket: string
  readonly serverName: string
  readonly endpointFile: string
  readonly toolCallTimeoutMs: number
  readonly discoveryTimeoutMs: number
}

/** What the raw configuration means for activation. */
export type ConfigResolution =
  | { readonly kind: 'inert' }
  | { readonly kind: 'incomplete'; readonly missing: readonly string[] }
  | { readonly kind: 'ready'; readonly value: ManagedConfig }

/** A configuration that is enabled but cannot be used as written. */
export class ComputerUseConfigError extends Error {
  override readonly name = 'ComputerUseConfigError'

  constructor(message: string) {
    super(`dsh-mizar/computer-use: ${message}`)
  }
}

const STRING_FIELDS = ['command', 'clientId', 'brokerSocket', 'serverName', 'endpointFile'] as const

type StringField = (typeof STRING_FIELDS)[number]

/**
 * Decide whether the adapter activates.
 *
 * - absent / `enabled: false` → inert;
 * - `enabled: true` with missing or empty managed fields → incomplete (inert);
 * - `enabled: true` with a wrong type, a non-positive timeout, or an invalid
 *   `serverName` → {@link ComputerUseConfigError}, whose message contains no
 *   configured value.
 *
 * @param raw - raw profile configuration.
 * @returns the activation decision.
 */
export function resolveConfig(raw: unknown): ConfigResolution {
  if (raw === undefined) return { kind: 'inert' }
  if (raw === null || typeof raw !== 'object') {
    throw new ComputerUseConfigError('configuration must be an object')
  }
  const record = raw as Record<string, unknown>
  const enabled = record['enabled']
  if (enabled === undefined || enabled === false) return { kind: 'inert' }
  if (enabled !== true) throw new ComputerUseConfigError('enabled must be a boolean')

  const missing: string[] = []
  const strings: Partial<Record<StringField, string>> = {}
  for (const field of STRING_FIELDS) {
    const value = record[field]
    if (value === undefined) {
      missing.push(field)
      continue
    }
    if (typeof value !== 'string') {
      throw new ComputerUseConfigError(`${field} must be a string`)
    }
    if (value.trim() === '') {
      missing.push(field)
      continue
    }
    strings[field] = value
  }

  const timeout = record['toolCallTimeoutMs']
  let toolCallTimeoutMs = DEFAULT_TOOL_CALL_TIMEOUT_MS
  if (timeout === undefined) {
    missing.push('toolCallTimeoutMs')
  } else if (!isPositiveInteger(timeout)) {
    throw new ComputerUseConfigError('toolCallTimeoutMs must be a positive integer')
  } else {
    toolCallTimeoutMs = timeout
  }

  const discovery = record['discoveryTimeoutMs']
  let discoveryTimeoutMs = DEFAULT_DISCOVERY_TIMEOUT_MS
  if (discovery !== undefined) {
    if (!isPositiveInteger(discovery)) {
      throw new ComputerUseConfigError('discoveryTimeoutMs must be a positive integer')
    }
    discoveryTimeoutMs = discovery
  }

  if (missing.length > 0) return { kind: 'incomplete', missing }

  const serverName = strings.serverName as string
  if (!SERVER_NAME_PATTERN.test(serverName)) {
    throw new ComputerUseConfigError(
      'serverName must match [A-Za-z0-9_-]{1,32} so the MCP tool names stay valid',
    )
  }

  return {
    kind: 'ready',
    value: {
      command: strings.command as string,
      clientId: strings.clientId as string,
      brokerSocket: strings.brokerSocket as string,
      serverName,
      endpointFile: strings.endpointFile as string,
      toolCallTimeoutMs,
      discoveryTimeoutMs,
    },
  }
}

/** True for a finite integer greater than zero. */
function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}
