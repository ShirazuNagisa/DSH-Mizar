/**
 * The small structural surface this adapter needs from the dynamically loaded
 * public SDK.
 *
 * These interfaces are intentionally local: the SDK is resolved and imported at
 * runtime from the running installation, so the plugin must not declare a
 * static dependency on the harness packages (and must not drag a second copy of
 * their types into the profile).
 *
 * @module dsh-mizar/computer-use/types
 */
/** One tool as advertised by the bridge's `tools/list`. */
export interface DiscoveredTool {
    readonly name: string;
    readonly description?: string;
    readonly inputSchema: Record<string, unknown>;
    readonly outputSchema?: unknown;
    readonly execution?: {
        readonly taskSupport?: string;
    };
}
/** A DSH tool definition, as far as registration and invocation go. */
export interface ToolDefinitionLike {
    readonly name: string;
    readonly description?: string;
    readonly parameters?: unknown;
    execute(args: unknown, execution: unknown): Promise<unknown>;
}
/** The options accepted by the public `createMcpToolDefinition`. */
export interface McpToolDefinitionOptionsLike {
    readonly name: string;
    readonly rawName: string;
    readonly description: string;
    readonly inputSchema: Record<string, unknown>;
    readonly outputSchema?: unknown;
    readonly taskRequired?: boolean;
    call(args: Record<string, unknown>, execution: unknown): Promise<unknown>;
}
/** The public factory, verified to be a function at load time. */
export type CreateMcpToolDefinition = (ctx: unknown, options: McpToolDefinitionOptionsLike) => ToolDefinitionLike;
/** The transport surface used for lifecycle and cleanup. */
export interface McpTransportLike {
    close(): Promise<void>;
    readonly stderr?: {
        on?(event: 'data', listener: (chunk: unknown) => void): unknown;
    } | null;
    onclose?: (() => void) | undefined;
    onerror?: ((error: Error) => void) | undefined;
}
/** The client surface used for discovery and calls. */
export interface McpClientLike {
    connect(transport: McpTransportLike): Promise<void>;
    listTools(params?: unknown, options?: {
        readonly signal?: AbortSignal;
        readonly cacheMode?: 'refresh';
    }): Promise<{
        readonly tools: readonly DiscoveredTool[];
    }>;
    callTool(params: unknown, options?: {
        readonly signal?: AbortSignal;
        readonly timeout?: number;
        readonly toolDefinition?: DiscoveredTool;
    }): Promise<unknown>;
    close(): Promise<void>;
    onclose?: (() => void) | undefined;
    onerror?: ((error: Error) => void) | undefined;
}
/** The three verified public exports plus the anchors that supplied them. */
export interface ComputerUseSdk {
    readonly createMcpToolDefinition: CreateMcpToolDefinition;
    readonly Client: new (clientInfo: {
        readonly name: string;
        readonly version: string;
    }, options?: {
        readonly capabilities?: Record<string, unknown>;
    }) => McpClientLike;
    readonly StdioClientTransport: new (params: {
        readonly command: string;
        readonly args?: readonly string[];
        readonly stderr?: 'pipe';
    }) => McpTransportLike;
    /** Installation anchors that resolved the SDK, in try order. */
    readonly anchors: readonly string[];
}
