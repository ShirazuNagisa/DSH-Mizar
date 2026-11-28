/**
 * One bounded discovery child per activation.
 *
 * Discovery is separate from every turn bridge on purpose: it uses
 * `--session-id auto`, lists the bridge's tools, and closes before the first
 * model call. A failure here leaves the adapter inert (no tools registered) and
 * never spawns a turn child.
 *
 * @module dsh-mizar/computer-use/discovery
 */
import { closeMcpResources, withAbort } from './bridge.js'
import type { ComputerUseSdk, DiscoveredTool } from './types.js'

/** Options for {@link discoverTools}. */
export interface DiscoveryOptions {
  readonly sdk: ComputerUseSdk
  readonly command: string
  readonly clientId: string
  readonly brokerSocket: string
  readonly timeoutMs: number
  readonly cleanupTimeoutMs: number
  readonly signal: AbortSignal
}

/**
 * List the bridge's tools without a DSH session.
 *
 * @param options - command, client id, socket and bounds.
 * @returns the advertised tools, in bridge order.
 */
export async function discoverTools(options: DiscoveryOptions): Promise<DiscoveredTool[]> {
  const { sdk } = options
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)])
  signal.throwIfAborted()
  const transport = new sdk.StdioClientTransport({
    command: options.command,
    args: [
      '--client-id',
      options.clientId,
      '--session-id',
      'auto',
      '--uds',
      options.brokerSocket,
    ],
    stderr: 'pipe',
  })
  const client = new sdk.Client(
    { name: 'dsh-mizar-computer-use', version: '1' },
    { capabilities: {} },
  )
  try {
    transport.stderr?.on?.('data', () => {})
    await withAbort(client.connect(transport), signal)
    signal.throwIfAborted()
    const response = await withAbort(
      client.listTools(undefined, { cacheMode: 'refresh', signal }),
      signal,
    )
    return Array.isArray(response?.tools) ? [...response.tools] : []
  } finally {
    await closeMcpResources(client, transport, options.cleanupTimeoutMs)
  }
}
