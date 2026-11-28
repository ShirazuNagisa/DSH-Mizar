/**
 * The model-facing tool-name contract.
 *
 * This mirrors `publicToolName` from `@deepseek-ai/dsh-mcp-client` exactly. It
 * is duplicated rather than imported because the resolver loads that package
 * dynamically from the running installation (possibly inside `app.asar`), and
 * the adapter must be able to name its registrations before — and independently
 * of — a successful SDK load.
 *
 * @module dsh-mizar/computer-use/naming
 */
import { createHash } from 'node:crypto';
/** DeepSeek function-name contract: at most 64 characters. */
export const MAX_PUBLIC_NAME_LENGTH = 64;
/** Hex chars of the SHA-256 identity suffix appended on lossy normalization. */
export const HASH_LENGTH = 12;
const INVALID_NAME_CHARS = /[^A-Za-z0-9_-]/g;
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
export function publicToolName(serverName, rawName) {
    const joined = `mcp__${serverName}__${rawName}`;
    const normalized = joined.replace(INVALID_NAME_CHARS, '_');
    if (normalized === joined && normalized.length <= MAX_PUBLIC_NAME_LENGTH)
        return normalized;
    const hash = createHash('sha256')
        .update(`${serverName}\0${rawName}`)
        .digest('hex')
        .slice(0, HASH_LENGTH);
    return `${normalized.slice(0, MAX_PUBLIC_NAME_LENGTH - HASH_LENGTH - 1)}_${hash}`;
}
