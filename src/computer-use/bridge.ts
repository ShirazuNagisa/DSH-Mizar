/**
 * One bridge child and MCP client for one `(session id, open turn)` pair.
 *
 * The child is started lazily on the first call in the turn and stays alive
 * across serial and concurrent calls so a screenshot followed by a click sees
 * the same snapshot state. The runtime owns the map and removes the entry when
 * this object reports that the transport went away.
 *
 * @module dsh-mizar/computer-use/bridge
 */
import type {
  ComputerUseSdk,
  DiscoveredTool,
  McpClientLike,
  McpTransportLike,
} from './types.js'
import { PROOF_META_KEY, type CallProof } from './proof.js'
import { describeMcpError } from './response.js'

/** Everything one bridge needs to spawn and call. */
export interface BridgeOptions {
  readonly sdk: ComputerUseSdk
  readonly command: string
  readonly clientId: string
  readonly brokerSocket: string
  readonly sessionId: string
  readonly turn: number
  /** Invoked exactly once when the transport disconnects or close begins. */
  readonly onDisconnected: (bridge: Bridge) => void
  /** Bound for startup, in milliseconds. */
  readonly startTimeoutMs: number
  /** Bound for each cleanup step, in milliseconds. */
  readonly cleanupTimeoutMs: number
}

/** A call that never reached the bridge because it is closing or gone. */
export class BridgeUnavailableError extends Error {
  override readonly name = 'BridgeUnavailableError'

  /**
   * @param detail - the bridge's own `code: message`, when the start failed
   *   after the child answered. Empty keeps the plain sentence.
   */
  constructor(detail = '') {
    super(
      detail === ''
        ? 'dsh-mizar/computer-use: bridge is not available'
        : `dsh-mizar/computer-use: bridge is not available (${detail})`,
    )
  }
}

export class Bridge {
  readonly #options: BridgeOptions
  #client: McpClientLike | null = null
  #connectingClient: McpClientLike | null = null
  #transport: McpTransportLike | null = null
  #connecting: Promise<McpClientLike> | null = null
  #closing: Promise<void> | null = null
  #closed = false
  #notified = false
  /** Why the last start failed, kept because closing aborts the same race. */
  #startFailure: BridgeUnavailableError | null = null
  readonly #abort = new AbortController()

  constructor(options: BridgeOptions) {
    this.#options = options
  }

  /** Stable pool key: one bridge per session and turn number. */
  get key(): string {
    return bridgeKey(this.#options.sessionId, this.#options.turn)
  }

  /** Start on first use and return the shared client. */
  async ensureStarted(): Promise<McpClientLike> {
    if (this.#closed) throw new BridgeUnavailableError()
    if (this.#client !== null) return this.#client

    const connecting = this.#connecting ?? this.#beginStart()
    try {
      return await withAbort(connecting, this.#abort.signal)
    } catch (error) {
      // `close()` aborts this same race with a bare BridgeUnavailableError, so
      // the reason `#start` recorded is the one worth reporting: without it
      // "not available (clientId is not enrolled)" degrades to the plain
      // sentence.
      if (this.#startFailure !== null) throw this.#startFailure
      if (error instanceof BridgeUnavailableError) throw error
      if (this.#closed || this.#abort.signal.aborted) throw new BridgeUnavailableError()
      throw error
    }
  }

  /**
   * Call one raw MCP tool with its proof attached to `params._meta`.
   *
   * The proof never enters `arguments`.
   */
  async call(
    rawTool: string,
    args: Record<string, unknown>,
    prepareProof: () => Promise<CallProof>,
    signal: AbortSignal,
    timeoutMs: number,
    toolDefinition: DiscoveredTool,
  ): Promise<unknown> {
    const client = await this.ensureStarted()
    if (this.#closed || this.#abort.signal.aborted) throw new BridgeUnavailableError()
    if (signal.aborted) throw new BridgeUnavailableError()

    // Endpoint reads happen after connect. Nothing can await between this final
    // close check and `callTool`, so a proof is never sent on a closed bridge.
    const proof = await prepareProof()
    if (this.#closed || this.#abort.signal.aborted) throw new BridgeUnavailableError()
    const callSignal = AbortSignal.any([signal, this.#abort.signal])
    if (callSignal.aborted) throw new BridgeUnavailableError()

    try {
      return await withAbort(
        client.callTool(
          {
            name: rawTool,
            arguments: args,
            _meta: { [PROOF_META_KEY]: proof },
          },
          { signal: callSignal, timeout: timeoutMs, toolDefinition },
        ),
        callSignal,
      )
    } catch (error) {
      if (this.#closed || this.#abort.signal.aborted) throw new BridgeUnavailableError()
      throw error
    }
  }

  /**
   * Tell the bridge the turn is over before its child is closed.
   *
   * The bridge's own `turn_ended` route marks the Node runtime idle and lets the
   * 300 s reaper reclaim it. Not every bridge has started a JS runtime yet, so
   * a bridge that was never connected is a no-op rather than an error.
   */
  async turnEnded(payload: Record<string, unknown>, timeoutMs = 1500): Promise<void> {
    if (this.#closed) return
    const client = this.#client
    if (client === null) return
    try {
      await withTimeout(
        Promise.resolve(client.callTool({ name: 'turn_ended', arguments: payload })),
        timeoutMs,
        'turn_ended timed out',
      )
    } catch {
      // A bridge that is closing, or an older one without the tool, is not a
      // reason to keep this turn alive.
    }
  }

  /**
   * Close the client and transport. Bounded and idempotent.
   */
  close(): Promise<void> {
    if (this.#closing === null) {
      this.#closed = true
      this.#notifyDisconnected()
      this.#abort.abort(new BridgeUnavailableError())
      this.#closing = this.#doClose()
    }
    return this.#closing
  }

  #beginStart(): Promise<McpClientLike> {
    const connecting = this.#start()
    this.#connecting = connecting
    const clear = (): void => {
      if (this.#connecting === connecting) this.#connecting = null
    }
    void connecting.then(clear, clear)
    return connecting
  }

  async #start(): Promise<McpClientLike> {
    const { sdk, command, clientId, brokerSocket, sessionId } = this.#options
    if (this.#closed || this.#abort.signal.aborted) throw new BridgeUnavailableError()

    const transport = new sdk.StdioClientTransport({
      command,
      args: [
        '--client-id',
        clientId,
        '--session-id',
        sessionId,
        '--uds',
        brokerSocket,
      ],
      stderr: 'pipe',
    })
    if (this.#closed || this.#abort.signal.aborted) {
      await closeMcpResources(null, transport, this.#options.cleanupTimeoutMs)
      throw new BridgeUnavailableError()
    }

    const client = new sdk.Client(
      { name: 'dsh-mizar-computer-use', version: '1' },
      { capabilities: {} },
    )
    this.#transport = transport
    this.#connectingClient = client
    // stderr can contain bridge diagnostics; the plugin never forwards it.
    transport.stderr?.on?.('data', () => {})
    client.onclose = () => this.#transportClosed()

    const connecting = client.connect(transport)
    // A connect that loses the bound must not surface as an unhandled rejection.
    connecting.catch(() => {})
    try {
      await withTimeout(
        connecting,
        this.#options.startTimeoutMs,
        'bridge startup timed out',
        this.#abort.signal,
      )
      if (this.#closed || this.#abort.signal.aborted) throw new BridgeUnavailableError()
      this.#client = client
      if (this.#connectingClient === client) this.#connectingClient = null
      return client
    } catch (error) {
      // A failed start is a disconnect as far as the pool is concerned: remove
      // the entry so the next call can make a fresh child. Carry the bridge's
      // own reason — "bridge is not available" alone cannot tell a missing
      // socket from a refused enrollment.
      this.#startFailure = new BridgeUnavailableError(describeMcpError(error))
      this.#transportClosed()
      await this.close()
      throw this.#startFailure
    }
  }

  #transportClosed(): void {
    this.#notifyDisconnected()
    void this.close()
  }

  #notifyDisconnected(): void {
    if (this.#notified) return
    this.#notified = true
    this.#options.onDisconnected(this)
  }

  async #doClose(): Promise<void> {
    const client = this.#client ?? this.#connectingClient
    const transport = this.#transport
    this.#client = null
    this.#connectingClient = null
    this.#transport = null
    this.#connecting = null

    await closeMcpResources(client, transport, this.#options.cleanupTimeoutMs)
  }
}

/** The one pool key shape. */
export function bridgeKey(sessionId: string, turn: number): string {
  return `${sessionId}\u0000${turn}`
}

/** Close the MCP client and its wrapped transport, bounded and total. */
export async function closeMcpResources(
  client: { close(): Promise<void> } | null,
  transport: { close(): Promise<void> } | null,
  timeoutMs: number,
): Promise<void> {
  const tasks: Promise<unknown>[] = []
  if (client !== null) {
    tasks.push(Promise.resolve().then(() => client.close()).catch(() => undefined))
  }
  if (transport !== null) {
    tasks.push(Promise.resolve().then(() => transport.close()).catch(() => undefined))
  }
  if (tasks.length === 0) return
  await withTimeout(Promise.allSettled(tasks), timeoutMs, 'MCP cleanup timed out').catch(
    () => undefined,
  )
}

/** Await `work`, rejecting on timeout or when `signal` aborts. */
export async function withTimeout<T>(
  work: Promise<T>,
  ms: number,
  message: string,
  signal?: AbortSignal,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  if (signal?.aborted === true) throw abortReason(signal)
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms)
        timer.unref?.()
        if (signal !== undefined) {
          onAbort = () => reject(abortReason(signal))
          signal.addEventListener('abort', onAbort, { once: true })
        }
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (signal !== undefined && onAbort !== undefined) {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

/** Await `work`, rejecting immediately when `signal` aborts. */
export async function withAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        if (signal.aborted) {
          reject(abortReason(signal))
          return
        }
        onAbort = () => reject(abortReason(signal))
        signal.addEventListener('abort', onAbort, { once: true })
      }),
    ])
  } finally {
    if (onAbort !== undefined) signal.removeEventListener('abort', onAbort)
  }
}

/** Preserve an Error abort reason; otherwise use a generic non-sensitive error. */
function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('operation aborted')
}
