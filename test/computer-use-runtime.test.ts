/**
 * End-to-end adapter behaviour with a fake public SDK: discovery, per-turn
 * bridge reuse, proof placement, and every cleanup path.
 *
 * @module dsh-mizar/test/computer-use-runtime
 */
import { describe, expect, it } from 'vitest'
import { proofMac } from '../src/computer-use/proof.js'
import { PROOF_META_KEY, startComputerUse } from '../src/computer-use/runtime.js'
import type { ComputerUseSdk } from '../src/computer-use/types.js'

const SERVER = 'agi_mizar_computer_use'
const CLIENT_ID = 'enrolled-client-secret'
const INITIAL_TOKEN = 'stale-token-secret'
const TOKEN = 'test-token-secret'
const BROKER = '/tmp/agi-cua.sock'
const ISSUED = 1_700_000_000_000
const NONCE = 'fixed-nonce'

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

const EXPECTED_IDS = [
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
] as const

const READY = {
  enabled: true,
  command: '/opt/agi-cua-bridge',
  clientId: CLIENT_ID,
  brokerSocket: BROKER,
  serverName: SERVER,
  endpointFile: '~/.agi-mizar/endpoint.json',
  toolCallTimeoutMs: 5_000,
} as const

const RESULT = {
  content: [{ type: 'text', text: 'ok' }],
  structuredContent: { ok: true },
}

class FakeTransport {
  static instances: FakeTransport[] = []
  readonly params: { command: string; args?: string[]; stderr?: 'pipe' }
  closed = false
  readonly stderr = { on: () => undefined }

  constructor(params: { command: string; args?: string[]; stderr?: 'pipe' }) {
    this.params = params
    FakeTransport.instances.push(this)
  }

  close(): Promise<void> {
    this.closed = true
    return Promise.resolve()
  }
}

class FakeClient {
  static instances: FakeClient[] = []
  static hangBridgeClose = false
  static failBridgeConnect = false
  static connectError: unknown = null
  static deferBridgeConnect = false
  static releaseBridgeConnect: (() => void) | null = null
  static failCall = false
  static callError: unknown = null
  static deferCall = false
  static releaseCall: (() => void) | null = null
  static result: unknown = RESULT

  readonly info: { name: string; version: string }
  readonly options: unknown
  transport: FakeTransport | null = null
  calls: Array<{ params: Record<string, unknown>; options: unknown }> = []
  closed = false
  onclose: (() => void) | undefined
  onerror: ((error: Error) => void) | undefined

  constructor(info: { name: string; version: string }, options?: unknown) {
    this.info = info
    this.options = options
    FakeClient.instances.push(this)
  }

  connect(transport: FakeTransport): Promise<void> {
    this.transport = transport
    if (FakeClient.failBridgeConnect && this.isBridge()) {
      return Promise.reject(FakeClient.connectError ?? new Error('spawn failed'))
    }
    if (FakeClient.deferBridgeConnect && this.isBridge()) {
      return new Promise((resolve) => {
        FakeClient.releaseBridgeConnect = resolve
      })
    }
    return Promise.resolve()
  }

  listTools(): Promise<{ tools: Array<Record<string, unknown>> }> {
    return Promise.resolve({
      tools: RAW_TOOLS.map((name) => ({
        name,
        description: `${name} description`,
        inputSchema: { type: 'object', properties: {} },
      })),
    })
  }

  callTool(params: Record<string, unknown>, options?: unknown): Promise<unknown> {
    this.calls.push({ params, options })
    if (FakeClient.callError !== null) {
      return Promise.reject(FakeClient.callError)
    }
    if (FakeClient.failCall) {
      return Promise.reject(new Error(`request rejected: ${JSON.stringify(params)}`))
    }
    if (FakeClient.deferCall) {
      return new Promise((resolve) => {
        FakeClient.releaseCall = () => resolve(FakeClient.result)
      })
    }
    return Promise.resolve(FakeClient.result)
  }

  close(): Promise<void> {
    this.closed = true
    if (FakeClient.hangBridgeClose && this.isBridge()) return new Promise(() => undefined)
    return Promise.resolve()
  }

  isBridge(): boolean {
    return this.transport?.params.args?.includes('--session-id') === true &&
      this.transport.params.args[this.transport.params.args.indexOf('--session-id') + 1] !== 'auto'
  }

  static reset(): void {
    FakeClient.instances = []
    FakeClient.hangBridgeClose = false
    FakeClient.failBridgeConnect = false
    FakeClient.connectError = null
    FakeClient.deferBridgeConnect = false
    FakeClient.releaseBridgeConnect = null
    FakeClient.failCall = false
    FakeClient.callError = null
    FakeClient.deferCall = false
    FakeClient.releaseCall = null
    FakeClient.result = RESULT
  }
}

const sdk: ComputerUseSdk = {
  createMcpToolDefinition(_ctx, options) {
    return {
      name: options.name,
      description: options.description,
      parameters: options.inputSchema,
      execute: options.call,
    } as ReturnType<ComputerUseSdk['createMcpToolDefinition']>
  },
  Client: FakeClient as unknown as ComputerUseSdk['Client'],
  StdioClientTransport: FakeTransport as unknown as ComputerUseSdk['StdioClientTransport'],
  anchors: ['fake'],
}

interface Boundary {
  openTurnStartSeq: number | null
  lastTurn: number
}

function makeHarness(boundary: Boundary = { openTurnStartSeq: 1, lastTurn: 3 }) {
  const tools = new Map<string, { execute: (args: unknown, exec: unknown) => Promise<unknown> }>()
  const effects: Array<() => Promise<void>> = []
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
  const state = { boundary }

  const ctx = {
    tools: {
      register(definition: { name: string; execute: (args: unknown, exec: unknown) => Promise<unknown> }) {
        tools.set(definition.name, definition)
        return () => tools.delete(definition.name)
      },
    },
    agents: {
      turnBoundaryOf() {
        return state.boundary
      },
    },
    on(event: string, listener: (...args: unknown[]) => void) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => {
        const current = listeners.get(event) ?? []
        listeners.set(
          event,
          current.filter((entry) => entry !== listener),
        )
      }
    },
    effect(fn: () => () => Promise<void>) {
      effects.push(fn())
    },
  }

  return {
    ctx: ctx as never,
    tools,
    effects,
    state,
    emit(event: string, ...args: unknown[]): void {
      for (const listener of listeners.get(event) ?? []) listener(...args)
    },
  }
}

interface Exec {
  callId: string
  rootCallId: string
  agent?: { session: { id: string } }
  signal: AbortSignal
}

const SESSION = { id: 'session-a' }

function makeExec(
  callId = 'call-a',
  rootCallId = 'root-a',
  signal: AbortSignal = new AbortController().signal,
): Exec {
  return { callId, rootCallId, agent: { session: SESSION }, signal }
}

function makeDeps(overrides: Record<string, unknown> = {}) {
  const reads: string[] = []
  return {
    reads,
    deps: {
      resolveSdk: () => Promise.resolve(sdk),
      readToken: (file: string) => {
        reads.push(file)
        return Promise.resolve(TOKEN)
      },
      now: () => ISSUED,
      nonce: () => NONCE,
      cleanupTimeoutMs: 25,
      log: () => undefined,
      ...overrides,
    },
  }
}

async function waitUntil(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe('computer-use runtime', () => {
  it('discovers with --session-id auto and registers all 11 current IDs', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    const harness = makeHarness()
    const { deps } = makeDeps()

    const runtime = await startComputerUse(harness.ctx, READY, deps)

    expect(runtime?.toolNames).toEqual([...EXPECTED_IDS])
    expect([...harness.tools.keys()]).toEqual([...EXPECTED_IDS])
    expect(FakeTransport.instances).toHaveLength(1)
    expect(FakeTransport.instances[0]?.params.args).toEqual([
      '--client-id',
      CLIENT_ID,
      '--session-id',
      'auto',
      '--uds',
      BROKER,
    ])
    expect(FakeClient.instances).toHaveLength(1)
  })

  it('starts one bridge lazily per session turn and signs every call', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    const harness = makeHarness()
    const reads: string[] = []
    let tokenReads = 0
    const { deps } = makeDeps({
      readToken: (file: string) => {
        reads.push(file)
        tokenReads += 1
        return Promise.resolve(tokenReads === 1 ? INITIAL_TOKEN : TOKEN)
      },
    })
    await startComputerUse(harness.ctx, READY, deps)

    expect(FakeClient.instances).toHaveLength(1) // discovery only, no lazy child yet

    const tool = harness.tools.get('mcp__agi_mizar_computer_use__get_app_state')
    expect(tool).toBeDefined()

    const result = await tool?.execute({ includeInstalled: true }, makeExec('call-a', 'root-a'))

    expect(FakeClient.instances).toHaveLength(2)
    const bridge = FakeClient.instances[1] as FakeClient
    expect(bridge.calls).toHaveLength(1)
    expect(FakeTransport.instances[1]?.params.args).toEqual([
      '--client-id',
      CLIENT_ID,
      '--session-id',
      'session-a',
      '--uds',
      BROKER,
    ])

    const params = bridge.calls[0]?.params as {
      name: string
      arguments: Record<string, unknown>
      _meta: Record<string, Record<string, unknown>>
    }
    const callOptions = bridge.calls[0]?.options as {
      toolDefinition?: Record<string, unknown>
    }
    expect(params.name).toBe('get_app_state')
    expect(params.arguments).toEqual({ includeInstalled: true })
    expect(callOptions.toolDefinition).toMatchObject({ name: 'get_app_state' })
    expect(JSON.stringify(params.arguments)).not.toContain(PROOF_META_KEY)
    expect(JSON.stringify(params.arguments)).not.toContain('session-a')
    expect(JSON.stringify(result)).not.toContain(PROOF_META_KEY)
    expect(JSON.stringify(result)).not.toContain(TOKEN)

    const proof = params._meta[PROOF_META_KEY] as {
      identity: Record<string, unknown>
      issuedAtUnixMs: number
      nonce: string
      mac: string
    }
    expect(proof.identity).toEqual({
      sessionId: 'session-a',
      turn: 3,
      callId: 'call-a',
      rootCallId: 'root-a',
    })
    expect(proof.issuedAtUnixMs).toBe(ISSUED)
    expect(proof.nonce).toBe(NONCE)
    expect(proof.mac).toBe(
      proofMac(TOKEN, { sessionId: 'session-a', turn: 3, callId: 'call-a', rootCallId: 'root-a' }, 'get_app_state', ISSUED, NONCE),
    )
    expect(JSON.stringify(params)).not.toContain(TOKEN)
    expect(JSON.stringify(params)).not.toContain(INITIAL_TOKEN)
    expect(reads).toEqual(['~/.agi-mizar/endpoint.json', '~/.agi-mizar/endpoint.json'])
  })

  it('reuses the same child for concurrent and serial calls in one turn', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    const harness = makeHarness()
    const { deps } = makeDeps()
    await startComputerUse(harness.ctx, READY, deps)

    const tool = harness.tools.get('mcp__agi_mizar_computer_use__click')
    await Promise.all([
      tool?.execute({}, makeExec('call-1', 'root-1')),
      tool?.execute({}, makeExec('call-2', 'root-1')),
    ])
    await tool?.execute({}, makeExec('call-3', 'root-1'))

    const bridges = FakeClient.instances.filter((client) => client.isBridge())
    expect(bridges).toHaveLength(1)
    expect(bridges[0]?.calls).toHaveLength(3)
  })

  it('makes every concurrent caller await the one shared bridge connect', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    FakeClient.deferBridgeConnect = true
    const harness = makeHarness()
    const { deps } = makeDeps()
    await startComputerUse(harness.ctx, READY, deps)

    const tool = harness.tools.get('mcp__agi_mizar_computer_use__click')
    const first = tool?.execute({}, makeExec('call-1', 'root-1'))
    const second = tool?.execute({}, makeExec('call-2', 'root-1'))

    await waitUntil(() => FakeClient.releaseBridgeConnect !== null)
    const bridges = FakeClient.instances.filter((client) => client.isBridge())
    expect(bridges).toHaveLength(1)
    expect(bridges[0]?.calls).toHaveLength(0)

    FakeClient.releaseBridgeConnect?.()
    await Promise.all([first, second])

    expect(bridges[0]?.calls).toHaveLength(2)
  })

  it('makes a new child for a new turn', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    const harness = makeHarness()
    const { deps } = makeDeps()
    await startComputerUse(harness.ctx, READY, deps)

    const tool = harness.tools.get('mcp__agi_mizar_computer_use__click')
    await tool?.execute({}, makeExec('call-1', 'root-1'))
    harness.state.boundary = { openTurnStartSeq: 2, lastTurn: 4 }
    await tool?.execute({}, makeExec('call-2', 'root-2'))

    const bridges = FakeClient.instances.filter((client) => client.isBridge())
    expect(bridges).toHaveLength(2)
    expect(bridges[0]?.calls).toHaveLength(1)
    expect(bridges[1]?.calls).toHaveLength(1)
  })

  it('fails without spawning when the turn ends during the first endpoint read', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    const harness = makeHarness()
    let releaseRead: ((token: string | null) => void) | null = null
    const { deps } = makeDeps({
      readToken: () =>
        new Promise<string | null>((resolve) => {
          releaseRead = resolve
        }),
    })
    await startComputerUse(harness.ctx, READY, deps)

    const tool = harness.tools.get('mcp__agi_mizar_computer_use__click')
    const pending = tool?.execute({}, makeExec('call-1', 'root-1'))
    const settled = pending?.then(
      () => 'resolved',
      (error: unknown) => error,
    )
    await waitUntil(() => releaseRead !== null)

    harness.emit('session/event', SESSION, { type: 'turn/end', data: { turn: 3 } })
    releaseRead?.(TOKEN)

    const outcome = await settled
    expect(String(outcome)).toMatch(/cancelled|turn ended/)
    expect(FakeClient.instances.filter((client) => client.isBridge())).toHaveLength(0)
  })

  it('revalidates the captured open-turn snapshot after the endpoint read', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    const harness = makeHarness()
    let releaseRead: ((token: string | null) => void) | null = null
    const { deps } = makeDeps({
      readToken: () =>
        new Promise<string | null>((resolve) => {
          releaseRead = resolve
        }),
    })
    await startComputerUse(harness.ctx, READY, deps)

    const tool = harness.tools.get('mcp__agi_mizar_computer_use__click')
    const pending = tool?.execute({}, makeExec('call-1', 'root-1'))
    await waitUntil(() => releaseRead !== null)

    harness.state.boundary = { openTurnStartSeq: 2, lastTurn: 4 }
    releaseRead?.(TOKEN)

    await expect(pending).rejects.toThrow(/turn ended/)
    expect(FakeClient.instances.filter((client) => client.isBridge())).toHaveLength(0)
  })

  it('aborts a bridge still connecting when the turn ends', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    FakeClient.deferBridgeConnect = true
    const harness = makeHarness()
    const { deps } = makeDeps()
    await startComputerUse(harness.ctx, READY, deps)

    const tool = harness.tools.get('mcp__agi_mizar_computer_use__click')
    const pending = tool?.execute({}, makeExec('call-1', 'root-1'))
    const settled = pending?.then(
      () => 'resolved',
      (error: unknown) => error,
    )
    await waitUntil(() => FakeClient.releaseBridgeConnect !== null)
    const bridge = FakeClient.instances.find((client) => client.isBridge()) as FakeClient

    harness.emit('session/event', SESSION, { type: 'turn/end', data: { turn: 3 } })
    FakeClient.releaseBridgeConnect?.()

    const outcome = await settled
    expect(String(outcome)).toMatch(/bridge is not available|cancelled|turn ended/)
    expect(bridge.calls).toHaveLength(0)
    await waitUntil(() => bridge.closed)
    expect(bridge.transport?.closed).toBe(true)
  })

  it('closes the matching turn bridge on durable turn/end', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    const harness = makeHarness()
    const { deps } = makeDeps()
    await startComputerUse(harness.ctx, READY, deps)

    const tool = harness.tools.get('mcp__agi_mizar_computer_use__click')
    await tool?.execute({}, makeExec('call-1', 'root-1'))
    const bridge = FakeClient.instances.filter((client) => client.isBridge())[0] as FakeClient

    harness.emit('session/event', SESSION, { type: 'turn/end', data: { turn: 3 } })
    await waitUntil(() => bridge.closed)
    expect(bridge.transport?.closed).toBe(true)
    const turnEnded = bridge.calls.find((call) => call.params.name === 'turn_ended')
    expect(turnEnded?.params.arguments).toMatchObject({
      hookEventName: 'turn_end',
      sessionId: SESSION.id,
      turnId: '3',
    })

    // The disposed turn cannot mint a new child.
    await expect(tool?.execute({}, makeExec('call-2', 'root-2'))).rejects.toThrow(
      /open DSH turn/,
    )
    harness.state.boundary = { openTurnStartSeq: 2, lastTurn: 4 }
    await tool?.execute({}, makeExec('call-3', 'root-3'))
    expect(FakeClient.instances.filter((client) => client.isBridge())).toHaveLength(2)
  })

  it('closes the bridge on tool-call abort', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    FakeClient.deferCall = true
    const harness = makeHarness()
    const { deps } = makeDeps()
    await startComputerUse(harness.ctx, READY, deps)

    const tool = harness.tools.get('mcp__agi_mizar_computer_use__click')
    const controller = new AbortController()
    const pending = tool?.execute({}, makeExec('call-1', 'root-1', controller.signal))
    await waitUntil(() => FakeClient.instances.length === 2)
    const bridge = FakeClient.instances.filter((client) => client.isBridge())[0] as FakeClient
    await waitUntil(() => bridge.calls.length === 1)

    controller.abort()
    await expect(pending).rejects.toThrow(/bridge is not available|cancelled/)
    await waitUntil(() => bridge.closed)
    FakeClient.releaseCall?.()

    expect(bridge.transport?.closed).toBe(true)
  })

  it('removes the entry on transport disconnect so the next call is fresh', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    const harness = makeHarness()
    const { deps } = makeDeps()
    await startComputerUse(harness.ctx, READY, deps)

    const tool = harness.tools.get('mcp__agi_mizar_computer_use__click')
    await tool?.execute({}, makeExec('call-1', 'root-1'))
    const first = FakeClient.instances.filter((client) => client.isBridge())[0] as FakeClient

    first.onclose?.()
    await waitUntil(() => first.closed)

    await tool?.execute({}, makeExec('call-2', 'root-1'))
    const bridges = FakeClient.instances.filter((client) => client.isBridge())
    expect(bridges).toHaveLength(2)
    expect(bridges[1]).not.toBe(first)
  })

  it('removes a bridge that failed to start so the next call retries', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    const harness = makeHarness()
    const { deps } = makeDeps()
    await startComputerUse(harness.ctx, READY, deps)
    const tool = harness.tools.get('mcp__agi_mizar_computer_use__click')

    FakeClient.failBridgeConnect = true
    await expect(tool?.execute({}, makeExec('call-1', 'root-1'))).rejects.toThrow(
      /bridge is not available/,
    )

    FakeClient.failBridgeConnect = false
    await expect(tool?.execute({}, makeExec('call-2', 'root-1'))).resolves.toEqual(RESULT)
    expect(FakeClient.instances.filter((client) => client.isBridge())).toHaveLength(2)
  })

  it('unregisters tools and closes every bridge on plugin disposal', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    const harness = makeHarness()
    const { deps } = makeDeps()
    await startComputerUse(harness.ctx, READY, deps)

    const tool = harness.tools.get('mcp__agi_mizar_computer_use__click')
    await tool?.execute({}, makeExec('call-1', 'root-1'))
    const bridge = FakeClient.instances.filter((client) => client.isBridge())[0] as FakeClient

    expect(harness.effects).toHaveLength(1)
    await harness.effects[0]?.()

    expect(harness.tools.size).toBe(0)
    expect(bridge.closed).toBe(true)
  })

  it('aborts an in-flight endpoint read on plugin disposal without spawning', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    const harness = makeHarness()
    let releaseRead: ((token: string | null) => void) | null = null
    const { deps } = makeDeps({
      readToken: () =>
        new Promise<string | null>((resolve) => {
          releaseRead = resolve
        }),
    })
    await startComputerUse(harness.ctx, READY, deps)

    const tool = harness.tools.get('mcp__agi_mizar_computer_use__click')
    const pending = tool?.execute({}, makeExec('call-1', 'root-1'))
    const settled = pending?.then(
      () => 'resolved',
      (error: unknown) => error,
    )
    await waitUntil(() => releaseRead !== null)

    await harness.effects[0]?.()
    releaseRead?.(TOKEN)

    const outcome = await settled
    expect(String(outcome)).toMatch(/cancelled|disposed/)
    expect(FakeClient.instances.filter((client) => client.isBridge())).toHaveLength(0)
  })

  it('closes a live bridge and rejects later calls after session disposal', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    const harness = makeHarness()
    const { deps } = makeDeps()
    await startComputerUse(harness.ctx, READY, deps)

    const tool = harness.tools.get('mcp__agi_mizar_computer_use__click')
    await tool?.execute({}, makeExec('call-1', 'root-1'))
    const bridge = FakeClient.instances.filter((client) => client.isBridge())[0] as FakeClient

    harness.emit('session/disposed', SESSION)
    await waitUntil(() => bridge.closed)

    await expect(tool?.execute({}, makeExec('call-2', 'root-1'))).rejects.toThrow(
      /session has been disposed/,
    )
    const reopened = { ...makeExec('call-3', 'root-3'), agent: { session: { id: SESSION.id } } }
    await expect(tool?.execute({}, reopened)).resolves.toEqual(RESULT)
    expect(FakeClient.instances.filter((client) => client.isBridge())).toHaveLength(2)
  })

  it('bounds cleanup when a bridge close never settles', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    FakeClient.hangBridgeClose = true
    const harness = makeHarness()
    const { deps } = makeDeps({ cleanupTimeoutMs: 20 })
    await startComputerUse(harness.ctx, READY, deps)

    const tool = harness.tools.get('mcp__agi_mizar_computer_use__click')
    await tool?.execute({}, makeExec('call-1', 'root-1'))

    const started = Date.now()
    await harness.effects[0]?.()
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(harness.tools.size).toBe(0)
  })

  it('never exposes a proof or token through a transport error', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    const harness = makeHarness()
    const { deps } = makeDeps()
    await startComputerUse(harness.ctx, READY, deps)
    const tool = harness.tools.get('mcp__agi_mizar_computer_use__click')

    FakeClient.failCall = true
    try {
      await tool?.execute({}, makeExec())
      throw new Error('expected a call failure')
    } catch (error) {
      const text = String(error)
      expect(text).toContain('CUA bridge call failed')
      expect(text).not.toContain(TOKEN)
      expect(text).not.toContain(PROOF_META_KEY)
      expect(text).not.toContain('session-a')
    }
  })

  it('explains why the bridge could not start', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    const harness = makeHarness()
    const { deps } = makeDeps()
    await startComputerUse(harness.ctx, READY, deps)
    const tool = harness.tools.get('mcp__agi_mizar_computer_use__click')

    FakeClient.failBridgeConnect = true
    FakeClient.connectError = Object.assign(new Error('request rejected'), {
      data: { code: 'PROTOCOL_MISMATCH', message: 'initializeClient clientId is not enrolled' },
    })
    try {
      await tool?.execute({}, makeExec())
      throw new Error('expected a bridge failure')
    } catch (error) {
      const text = String(error)
      expect(text).toContain('bridge is not available')
      expect(text).toContain('initializeClient clientId is not enrolled')
      expect(text).not.toContain(TOKEN)
    }
  })

  it('surfaces the bridge structured rejection instead of a generic failure', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    const harness = makeHarness()
    const { deps } = makeDeps()
    await startComputerUse(harness.ctx, READY, deps)
    const tool = harness.tools.get('mcp__agi_mizar_computer_use__get_app_state')

    FakeClient.callError = Object.assign(new Error('request rejected'), {
      code: -32010,
      data: { code: 'PROTOCOL_MISMATCH', message: 'windowId must be a JSON integer' },
    })
    try {
      await tool?.execute({}, makeExec())
      throw new Error('expected a call failure')
    } catch (error) {
      const text = String(error)
      expect(text).toContain('CUA bridge call failed')
      expect(text).toContain('PROTOCOL_MISMATCH: windowId must be a JSON integer')
      expect(text).not.toContain(TOKEN)
      expect(text).not.toContain(NONCE)
    }
  })

  it('drops a structured rejection that quotes the endpoint token', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    const harness = makeHarness()
    const { deps } = makeDeps()
    await startComputerUse(harness.ctx, READY, deps)
    const tool = harness.tools.get('mcp__agi_mizar_computer_use__get_app_state')

    FakeClient.callError = Object.assign(new Error('request rejected'), {
      code: -32010,
      data: { code: 'PROTOCOL_MISMATCH', message: `quoted ${TOKEN}` },
    })
    try {
      await tool?.execute({}, makeExec())
      throw new Error('expected a call failure')
    } catch (error) {
      const text = String(error)
      expect(text).toContain('CUA bridge call failed')
      expect(text).not.toContain(TOKEN)
      expect(text).not.toContain('quoted')
    }
  })

  it('rejects a bridge result that echoes proof material without exposing it', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    FakeClient.result = {
      content: [{ type: 'text', text: `request token ${TOKEN}` }],
    }
    const harness = makeHarness()
    const { deps } = makeDeps()
    await startComputerUse(harness.ctx, READY, deps)
    const tool = harness.tools.get('mcp__agi_mizar_computer_use__click')

    try {
      await tool?.execute({}, makeExec())
      throw new Error('expected a guarded result failure')
    } catch (error) {
      const text = String(error)
      expect(text).toContain('CUA bridge call failed')
      expect(text).not.toContain(TOKEN)
      expect(text).not.toContain(NONCE)
      expect(text).not.toContain(PROOF_META_KEY)
    }
  })

  it('fails closed before spawning a bridge when the token is missing', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    const harness = makeHarness()
    const { deps } = makeDeps({ readToken: () => Promise.resolve(null) })
    await startComputerUse(harness.ctx, READY, deps)

    const tool = harness.tools.get('mcp__agi_mizar_computer_use__click')
    await expect(tool?.execute({}, makeExec())).rejects.toThrow(/endpoint token is unavailable/)
    expect(FakeClient.instances).toHaveLength(1) // discovery only
  })

  it('requires an agent session and an open turn', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    const harness = makeHarness()
    const { deps, reads } = makeDeps()
    await startComputerUse(harness.ctx, READY, deps)
    const tool = harness.tools.get('mcp__agi_mizar_computer_use__click')

    await expect(tool?.execute({}, { callId: 'c', rootCallId: 'r', signal: new AbortController().signal })).rejects.toThrow(
      /requires an agent session/,
    )

    harness.state.boundary = { openTurnStartSeq: null, lastTurn: 3 }
    await expect(tool?.execute({}, makeExec())).rejects.toThrow(/requires an open DSH turn/)

    harness.state.boundary = { openTurnStartSeq: 1, lastTurn: 0 }
    await expect(tool?.execute({}, makeExec())).rejects.toThrow(/requires an open DSH turn/)

    // None of those reached the endpoint read or the bridge.
    expect(reads).toEqual([])
    expect(FakeClient.instances).toHaveLength(1)
  })

  it('is inert with no config or incomplete config', async () => {
    FakeClient.reset()
    FakeTransport.instances = []
    const harness = makeHarness()
    const { deps } = makeDeps()

    expect(await startComputerUse(harness.ctx, {}, deps)).toBeNull()
    expect(await startComputerUse(harness.ctx, { enabled: true, command: '/opt/x' }, deps)).toBeNull()
    expect(harness.tools.size).toBe(0)
    expect(FakeClient.instances).toHaveLength(0)
    expect(FakeTransport.instances).toHaveLength(0)
  })
})
