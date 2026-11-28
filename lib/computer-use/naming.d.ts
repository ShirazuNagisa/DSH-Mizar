/** DeepSeek function-name contract: at most 64 characters. */
export declare const MAX_PUBLIC_NAME_LENGTH = 64;
/** Hex chars of the SHA-256 identity suffix appended on lossy normalization. */
export declare const HASH_LENGTH = 12;
/**
 * Derive the public name for one upstream tool.
 *
 * The clean case is `mcp__<serverName>__<rawName>` verbatim. When character
 * replacement or truncation changes that string, a 12-hex SHA-256 suffix of
 * `${serverName}\0${rawName}` is appended so two identities never collapse.
 *
 * @param serverName - stable local namespace.
 * @param rawName - the MCP server's own tool name.
 * @returns the model-facing ToolRuntime name.
 */
export declare function publicToolName(serverName: string, rawName: string): string;
