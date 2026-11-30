import { readEndpoint } from '../link/endpoint.js';
import { Bridge, BridgeUnavailableError, bridgeKey, withAbort } from './bridge.js';
import { discoverTools } from './discovery.js';
import { publicToolName } from './naming.js';
import { PROOF_META_KEY, createCallProof } from './proof.js';
import { guardBridgeResult } from './response.js';
import { resolveConfig } from './config.js';
import { resolveComputerUseSdk } from './resolver.js';
/** A call that cannot be attributed to a live DSH turn. */
export class ComputerUseCallError extends Error {
    name = 'ComputerUseCallError';
    constructor(message) {
        super(`dsh-mizar/computer-use: ${message}`);
    }
}
/** Generic text for a call the plugin cannot attribute to a bridge error. */
const BRIDGE_CALL_FAILED = 'the CUA bridge call failed';
/**
 * Describe a rejected call with the desktop's own structured error.
 *
 * Only `error.data` is trusted. The bridge puts `{ code, message }` there and
 * both strings are produced by the broker or the sidecar, so they never quote
 * the failing request, the call proof or the endpoint token — while a
 * transport-layer `error.message` can. Without `data` the call falls back to
 * the generic text, which is what keeps tokens out of model-visible errors.
 *
 * @param error - the value thrown by the MCP client for one `tools/call`.
 * @returns `CODE: message`, `CODE`, `message`, or the generic fallback.
 */
export function describeCallFailure(error) {
    if (typeof error !== 'object' || error === null)
        return BRIDGE_CALL_FAILED;
    const data = error.data;
    if (typeof data !== 'object' || data === null)
        return BRIDGE_CALL_FAILED;
    const code = data.code;
    const message = data.message;
    const codeText = typeof code === 'string' ? code.trim() : '';
    const messageText = typeof message === 'string' ? message.trim() : '';
    if (codeText === '' && messageText === '')
        return BRIDGE_CALL_FAILED;
    if (messageText === '')
        return codeText;
    if (codeText === '')
        return messageText;
    return `${codeText}: ${messageText}`;
}
/**
 * Keep a diagnostic only when it cannot carry call credentials.
 *
 * @param detail - candidate text from {@link describeCallFailure}.
 * @param inspected - token and proof of the call, when one was minted.
 * @returns the detail, or the generic fallback when it quotes a secret.
 */
export function safeCallFailure(detail, inspected) {
    if (detail === BRIDGE_CALL_FAILED)
        return detail;
    if (inspected === null)
        return detail;
    const forbidden = [
        inspected.token,
        inspected.proof.mac,
        inspected.proof.nonce,
        PROOF_META_KEY,
    ].filter((value) => value !== '');
    if (forbidden.some((value) => detail.includes(value)))
        return BRIDGE_CALL_FAILED;
    return detail;
}
// SDK stdio waits two seconds each for EOF and SIGTERM before SIGKILL.
const DEFAULT_CLEANUP_TIMEOUT_MS = 4_500;
/** The whole adapter for one plugin fiber. */
export class ComputerUseRuntime {
    #ctx;
    #config;
    #sdk;
    #deps;
    #tools;
    #agents;
    #bridges = new Map();
    #toolDisposers = [];
    #callAborts = new Map();
    #endedTurns = new WeakMap();
    #disposedSessions = new WeakSet();
    #offSessionEvent = null;
    #offSessionDisposed = null;
    #disposePromise = null;
    #disposed = false;
    constructor(ctx, config, sdk, deps = {}) {
        this.#ctx = ctx;
        this.#config = config;
        this.#sdk = sdk;
        this.#deps = deps;
        const services = ctx;
        this.#tools = services.tools;
        this.#agents = services.agents;
    }
    /** Registered model-facing names, in registration order. Diagnostics/tests. */
    get toolNames() {
        return this.#registeredNames;
    }
    #registeredNames = [];
    /**
     * Discover, register and subscribe to durable turn ends.
     *
     * A failure rolls back any partial registration and rethrows so the caller
     * can leave the adapter inert.
     */
    async start(signal) {
        const tools = await discoverTools({
            sdk: this.#sdk,
            command: this.#config.command,
            clientId: this.#config.clientId,
            brokerSocket: this.#config.brokerSocket,
            timeoutMs: this.#config.discoveryTimeoutMs,
            cleanupTimeoutMs: this.#cleanupTimeoutMs,
            signal,
        });
        signal.throwIfAborted();
        const seen = new Set();
        try {
            for (const tool of tools) {
                const name = publicToolName(this.#config.serverName, tool.name);
                if (seen.has(name)) {
                    throw new Error(`duplicate MCP tool name after normalization: ${tool.name}`);
                }
                seen.add(name);
                this.#toolDisposers.push(this.#tools.register(this.#definition(tool, name)));
                this.#registeredNames.push(name);
            }
        }
        catch (error) {
            this.#disposeTools();
            throw error;
        }
        this.#offSessionEvent = this.#ctx.on('session/event', ((session, event) => {
            if (event?.type !== 'turn/end')
                return;
            const sessionId = session?.id;
            if (typeof sessionId !== 'string' || sessionId === '')
                return;
            const rawTurn = event.data?.turn;
            const turn = typeof rawTurn === 'number' && Number.isSafeInteger(rawTurn) && rawTurn > 0
                ? rawTurn
                : undefined;
            if (turn !== undefined) {
                const previous = this.#endedTurns.get(session) ?? 0;
                if (turn > previous)
                    this.#endedTurns.set(session, turn);
            }
            this.#abortCalls(sessionId, turn);
            void this.#closeTurn(sessionId, turn);
        }));
        this.#offSessionDisposed = this.#ctx.on('session/disposed', ((session) => {
            const sessionId = session?.id;
            if (typeof sessionId !== 'string' || sessionId === '')
                return;
            this.#disposedSessions.add(session);
            this.#abortCalls(sessionId);
            void this.#closeTurn(sessionId, undefined);
        }));
    }
    /** Unregister tools, disconnect listeners and close every bridge. Idempotent. */
    dispose() {
        if (this.#disposePromise === null) {
            this.#disposed = true;
            this.#disposePromise = this.#doDispose();
        }
        return this.#disposePromise;
    }
    get #cleanupTimeoutMs() {
        return this.#deps.cleanupTimeoutMs ?? DEFAULT_CLEANUP_TIMEOUT_MS;
    }
    /** Build one public ToolDefinition around the raw MCP callback. */
    #definition(tool, name) {
        return this.#sdk.createMcpToolDefinition(this.#ctx, {
            name,
            rawName: tool.name,
            description: tool.description ?? '',
            inputSchema: tool.inputSchema,
            ...(tool.outputSchema === undefined ? {} : { outputSchema: tool.outputSchema }),
            taskRequired: tool.execution?.taskSupport === 'required',
            call: (args, execution) => this.#callTool(tool.name, args, execution, tool),
        });
    }
    /**
     * The one place a model call becomes a proof-carrying MCP call.
     */
    async #callTool(rawTool, args, execution, toolDefinition) {
        const snapshot = this.#snapshotOpenTurn(execution);
        const callKey = bridgeKey(snapshot.sessionId, snapshot.turn);
        const callAbort = new AbortController();
        this.#trackCall(callKey, callAbort);
        const signal = AbortSignal.any([execution.signal, callAbort.signal]);
        let bridge = null;
        const inspection = { current: null };
        const onAbort = () => {
            const active = bridge ?? this.#bridges.get(callKey);
            if (active !== undefined)
                void this.#discard(active);
        };
        signal.addEventListener('abort', onAbort, { once: true });
        try {
            this.#assertTurnOpen(snapshot, signal);
            const initialToken = await this.#readToken(this.#config.endpointFile, signal);
            if (initialToken === null || initialToken === '') {
                throw new ComputerUseCallError('the AGI Mizar endpoint token is unavailable');
            }
            this.#assertTurnOpen(snapshot, signal);
            bridge = this.#bridgeFor(snapshot);
            const result = await bridge.call(rawTool, args, async () => {
                this.#assertTurnOpen(snapshot, signal);
                const token = await this.#readToken(this.#config.endpointFile, signal);
                if (token === null || token === '') {
                    throw new ComputerUseCallError('the AGI Mizar endpoint token is unavailable');
                }
                this.#assertTurnOpen(snapshot, signal);
                const identity = {
                    sessionId: snapshot.sessionId,
                    turn: snapshot.turn,
                    callId: snapshot.callId,
                    rootCallId: snapshot.rootCallId,
                };
                const proof = this.#proof(token, identity, rawTool);
                inspection.current = { token, proof };
                return proof;
            }, signal, this.#config.toolCallTimeoutMs, toolDefinition);
            const inspected = inspection.current;
            if (inspected === null) {
                throw new ComputerUseCallError('the bridge call completed without proof');
            }
            guardBridgeResult(result, inspected.token, inspected.proof);
            return result;
        }
        catch (error) {
            if (bridge !== null)
                await this.#discard(bridge);
            // Transport failures can quote the failing request; never let a proof or
            // token reach the model through an error message. Only the bridge's own
            // structured `{ code, message }` is safe to forward, and even that is
            // re-checked against the live token and proof before it is used.
            if (error instanceof BridgeUnavailableError)
                throw error;
            if (error instanceof ComputerUseCallError)
                throw error;
            const detail = safeCallFailure(describeCallFailure(error), inspection.current);
            throw new ComputerUseCallError(detail === BRIDGE_CALL_FAILED ? BRIDGE_CALL_FAILED : `${BRIDGE_CALL_FAILED} (${detail})`);
        }
        finally {
            signal.removeEventListener('abort', onAbort);
            this.#untrackCall(callKey, callAbort);
        }
    }
    #proof(token, identity, rawTool) {
        return createCallProof(token, identity, rawTool, {
            ...(this.#deps.now === undefined ? {} : { now: this.#deps.now }),
            ...(this.#deps.nonce === undefined ? {} : { nonce: this.#deps.nonce }),
        });
    }
    async #readToken(endpointFile, signal) {
        const readToken = this.#deps.readToken ?? (async (file) => (await readEndpoint(file))?.token ?? null);
        const reading = Promise.resolve()
            .then(() => readToken(endpointFile))
            .catch(() => null);
        try {
            return await withAbort(reading, signal);
        }
        catch {
            if (signal.aborted)
                throw new ComputerUseCallError('the call was cancelled');
            return null;
        }
    }
    /** Return the existing bridge for this turn or create (not start) one. */
    #bridgeFor(snapshot) {
        if (this.#disposed)
            throw new ComputerUseCallError('the adapter has been disposed');
        if (this.#disposedSessions.has(snapshot.session)) {
            throw new ComputerUseCallError('the agent session has been disposed');
        }
        if (this.#closedTurn(snapshot.session) >= snapshot.turn) {
            throw new ComputerUseCallError('the DSH turn ended before the call');
        }
        const key = bridgeKey(snapshot.sessionId, snapshot.turn);
        const existing = this.#bridges.get(key);
        if (existing !== undefined)
            return existing;
        const bridge = new Bridge({
            sdk: this.#sdk,
            command: this.#config.command,
            clientId: this.#config.clientId,
            brokerSocket: this.#config.brokerSocket,
            sessionId: snapshot.sessionId,
            turn: snapshot.turn,
            startTimeoutMs: this.#config.toolCallTimeoutMs,
            cleanupTimeoutMs: this.#cleanupTimeoutMs,
            onDisconnected: (closed) => this.#forget(closed),
        });
        this.#bridges.set(key, bridge);
        return bridge;
    }
    /** Remove a disconnected bridge so the next call makes a fresh child. */
    #forget(bridge) {
        if (this.#bridges.get(bridge.key) === bridge)
            this.#bridges.delete(bridge.key);
    }
    /** Remove and close one bridge. */
    async #discard(bridge) {
        this.#forget(bridge);
        await bridge.close();
    }
    /** Close the bridge for one durable `turn/end`, or all turns for the session. */
    async #closeTurn(sessionId, turn) {
        const prefix = `${sessionId}\u0000`;
        const matches = [];
        for (const [key, bridge] of this.#bridges) {
            if (!key.startsWith(prefix))
                continue;
            if (turn !== undefined && key !== bridgeKey(sessionId, turn))
                continue;
            matches.push(bridge);
        }
        await Promise.allSettled(matches.map((bridge) => this.#discard(bridge)));
    }
    #disposeTools() {
        for (const dispose of this.#toolDisposers.splice(0)) {
            try {
                dispose();
            }
            catch {
                // A registry that already forgot the definition is fine.
            }
        }
        this.#registeredNames.length = 0;
    }
    async #doDispose() {
        const bridges = [...this.#bridges.values()];
        this.#abortCalls();
        this.#offSessionEvent?.();
        this.#offSessionEvent = null;
        this.#offSessionDisposed?.();
        this.#offSessionDisposed = null;
        this.#disposeTools();
        this.#bridges.clear();
        const closing = bridges.map((bridge) => bridge.close());
        await Promise.allSettled(closing);
    }
    #snapshotOpenTurn(execution) {
        if (this.#disposed)
            throw new ComputerUseCallError('the adapter has been disposed');
        const session = execution.agent?.session;
        if (session === undefined) {
            throw new ComputerUseCallError('this tool requires an agent session');
        }
        const sessionId = session.id;
        if (typeof sessionId !== 'string' || sessionId.trim() === '') {
            throw new ComputerUseCallError('this tool requires an agent session');
        }
        if (this.#disposedSessions.has(session)) {
            throw new ComputerUseCallError('the agent session has been disposed');
        }
        if (execution.signal.aborted)
            throw new ComputerUseCallError('the call was cancelled');
        const callId = execution.callId;
        const rootCallId = execution.rootCallId;
        if (typeof callId !== 'string' ||
            callId.trim() === '' ||
            typeof rootCallId !== 'string' ||
            rootCallId.trim() === '') {
            throw new ComputerUseCallError('the call has no ToolRuntime identity');
        }
        let boundary;
        try {
            boundary = this.#agents.turnBoundaryOf(session);
        }
        catch {
            throw new ComputerUseCallError('this tool requires an open DSH turn');
        }
        const openTurnStartSeq = boundary.openTurnStartSeq;
        const turn = boundary.lastTurn;
        if (typeof openTurnStartSeq !== 'number' ||
            !Number.isSafeInteger(openTurnStartSeq) ||
            openTurnStartSeq < 0 ||
            typeof turn !== 'number' ||
            !Number.isSafeInteger(turn) ||
            turn <= 0) {
            throw new ComputerUseCallError('this tool requires an open DSH turn');
        }
        if (this.#closedTurn(session) >= turn) {
            throw new ComputerUseCallError('this tool requires an open DSH turn');
        }
        return {
            session,
            sessionId,
            openTurnStartSeq,
            turn,
            callId,
            rootCallId,
        };
    }
    #assertTurnOpen(snapshot, signal) {
        if (this.#disposed)
            throw new ComputerUseCallError('the adapter has been disposed');
        if (signal.aborted)
            throw new ComputerUseCallError('the call was cancelled');
        if (this.#disposedSessions.has(snapshot.session)) {
            throw new ComputerUseCallError('the agent session has been disposed');
        }
        if (this.#closedTurn(snapshot.session) >= snapshot.turn) {
            throw new ComputerUseCallError('the DSH turn ended before the call');
        }
        let boundary;
        try {
            boundary = this.#agents.turnBoundaryOf(snapshot.session);
        }
        catch {
            throw new ComputerUseCallError('the DSH turn ended before the call');
        }
        if (boundary.openTurnStartSeq !== snapshot.openTurnStartSeq ||
            boundary.lastTurn !== snapshot.turn) {
            throw new ComputerUseCallError('the DSH turn ended before the call');
        }
    }
    #closedTurn(session) {
        return this.#endedTurns.get(session) ?? 0;
    }
    #trackCall(key, controller) {
        const calls = this.#callAborts.get(key) ?? new Set();
        calls.add(controller);
        this.#callAborts.set(key, calls);
    }
    #untrackCall(key, controller) {
        const calls = this.#callAborts.get(key);
        if (calls === undefined)
            return;
        calls.delete(controller);
        if (calls.size === 0)
            this.#callAborts.delete(key);
    }
    #abortCalls(sessionId, turn) {
        const prefix = sessionId === undefined ? undefined : `${sessionId}\u0000`;
        const exact = sessionId !== undefined && turn !== undefined ? bridgeKey(sessionId, turn) : null;
        for (const [key, calls] of this.#callAborts) {
            if (exact !== null && key !== exact)
                continue;
            if (prefix !== undefined && exact === null && !key.startsWith(prefix))
                continue;
            for (const controller of calls) {
                if (!controller.signal.aborted) {
                    controller.abort(new ComputerUseCallError('the call was cancelled'));
                }
            }
        }
    }
}
/**
 * Resolve config, load the SDK and install the adapter.
 *
 * Inert and incomplete configurations return `null` without spawning or
 * registering anything. Malformed enabled configurations throw
 * {@link import('./config.js').ComputerUseConfigError}.
 *
 * @param ctx - plugin context with `tools` and `agents`.
 * @param rawConfig - configuration from the managed profile row.
 * @param deps - test seams.
 * @returns the installed runtime, or `null` when the adapter is inert.
 */
export async function startComputerUse(ctx, rawConfig, deps = {}) {
    const resolution = resolveConfig(rawConfig);
    if (resolution.kind === 'inert')
        return null;
    if (resolution.kind === 'incomplete') {
        deps.log?.(`computer-use is enabled but incomplete (${resolution.missing.join(', ')}); no tools registered`);
        return null;
    }
    const lifetime = new AbortController();
    let runtime;
    let startup;
    ctx.effect(() => async () => {
        lifetime.abort();
        await Promise.allSettled([startup, runtime?.dispose()]);
    }, 'mizar:computer-use');
    try {
        const sdk = await withAbort((deps.resolveSdk ?? resolveComputerUseSdk)(), lifetime.signal);
        lifetime.signal.throwIfAborted();
        runtime = new ComputerUseRuntime(ctx, resolution.value, sdk, deps);
        startup = runtime.start(lifetime.signal);
        await startup;
        return lifetime.signal.aborted ? null : runtime;
    }
    catch (error) {
        await runtime?.dispose();
        if (lifetime.signal.aborted)
            return null;
        throw error;
    }
}
export { PROOF_META_KEY };
