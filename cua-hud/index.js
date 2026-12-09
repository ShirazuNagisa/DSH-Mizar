/**
 * Host half of the cua-hud bundle.
 *
 * Exposes one authenticated Server-Sent-Events route below the DSH `/api`
 * carrier. The browser card subscribes to it; this module polls the desktop
 * (AGI Mizar) computer-use "picture-in-picture" endpoint and forwards a
 * coalesced activity state plus at most one screenshot per tick.
 *
 * The desktop endpoint is a separate process: every failure here is silent and
 * retried, because a missing desktop must never break the Web GUI.
 */
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Stable Cordis plugin name. */
export const name = 'cua-hud'

/** The Connection service owns the authenticated `/api` carrier. */
export const inject = ['connection']

const ROUTE = '/api/cua-hud/live'
const ENDPOINT_FILE = join(homedir(), '.agi-mizar', 'endpoint.json')
const TICK_MS = 250
const HEARTBEAT_MS = 15_000
const RETRY_MS = 2_000
const HOLD_MS = 5_000
const UPSTREAM_TIMEOUT_MS = 1_200
const ACTIVE_PHASES = new Set(['awaiting_approval', 'running'])

/**
 * Bundle id → `data:` URI (or `null` for "this app has no icon").
 *
 * The icon never changes for the life of a bundle id, so one lookup per app is
 * enough for the whole process; the string is a few kilobytes and is sent to a
 * client once instead of on every 250 ms state tick.
 */
const iconCache = new Map()

/**
 * Register the live SSE route on the Connection Fetch registry.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 */
export function apply(ctx) {
  /** Live streams owned by this plugin, closed when the row unloads. */
  const live = new Set()
  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: ROUTE,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: (request) => {
        let handle
        handle = createLiveStream(request, () => { live.delete(handle) })
        live.add(handle)
        return new Response(handle.stream, {
          status: 200,
          headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            'connection': 'keep-alive',
            'x-accel-buffering': 'no',
          },
        })
      },
    })
    return async () => {
      await dispose()
      for (const handle of live) handle.close()
      live.clear()
    }
  }, 'cua-hud: /api/cua-hud/live SSE route')
}

/**
 * One client's live stream. All polling, sequence numbers, and timers belong to
 * this call, so a browser disconnect tears everything down.
 * @param {Request} request - authenticated Fetch request from the Connection carrier.
 * @param {() => void} onClose - removes this stream from the plugin's live set.
 * @returns {{stream: ReadableStream<Uint8Array>, close: () => void}}
 */
function createLiveStream(request, onClose) {
  const encoder = new TextEncoder()
  let controller
  let closed = false
  let tickTimer
  let heartbeatTimer
  let seq = 0
  let lastWriteAt = Date.now()
  let lastSuccessAt = 0
  let nextPollAt = 0
  let polling = false
  /** When this Session last had desktop activity; the card holds from here. */
  let lastActivityAt = 0
  /** Identity of the last phase seen, so a settled call arms the hold once. */
  let lastPhaseKey = ''
  /** One entry per window the Session is moving, newest first (max 3). */
  let stack = []
  /** The last image sent per window id, so a back card is not re-sent. */
  const sentStackImages = new Map()
  let lastSentFrameKey = ''
  let frameAnnounced = false
  /** Icon of the application the card is showing, and what the client has. */
  let icon = null
  let iconKey = ''
  let sentIconKey = ''
  let iconPending = ''
  let lastEndpoint = null

  /** Mirrored state sent to the browser; replaced, never mutated in place. */
  let snapshot = { status: 'idle', activity: null, frame: null, frameKey: '' }

  const write = (chunk) => {
    if (closed || controller === undefined) return
    try {
      controller.enqueue(encoder.encode(chunk))
      lastWriteAt = Date.now()
    } catch {
      close()
    }
  }

  const send = (event, data) => {
    write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }

  const goIdle = () => {
    lastActivityAt = 0
    lastPhaseKey = ''
    snapshot = { status: 'idle', activity: null, frame: null, frameKey: '' }
  }

  /** Ask the desktop for this app's icon once, then remember the answer. */
  const ensureIcon = (bundleId) => {
    if (typeof bundleId !== 'string' || bundleId === '') return
    if (iconCache.has(bundleId)) {
      if (iconKey !== bundleId) {
        iconKey = bundleId
        icon = iconCache.get(bundleId) ?? null
      }
      return
    }
    if (iconPending !== '') return
    const endpoint = lastEndpoint
    if (endpoint === null) return
    iconPending = bundleId
    const headers = {}
    if (endpoint.token !== '') headers.authorization = `Bearer ${endpoint.token}`
    fetch(
      `http://127.0.0.1:${endpoint.port}/api/v1/computer-use/icon?bundleId=${encodeURIComponent(bundleId)}`,
      { headers, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) },
    )
      .then((response) => (response.ok ? response.json() : null))
      .then((payload) => {
        const uri = typeof payload?.dataUri === 'string' ? payload.dataUri : null
        iconCache.set(bundleId, uri)
        if (iconKey === bundleId || iconKey === '') {
          iconKey = bundleId
          icon = uri
        }
      })
      .catch(() => undefined)
      .finally(() => { iconPending = '' })
  }

  /**
   * Announce the icon once per bundle id.
   *
   * It rides a separate event because the state tick repeats four times a
   * second and must stay small: the client keeps the icon and only asks again
   * when the card switches to a different application.
   */
  const publishIcon = () => {
    if (iconKey === '' || iconKey === sentIconKey) return
    send('icon', { seq: ++seq, bundleId: iconKey, icon })
    sentIconKey = iconKey
  }

  const publishState = () => {
    send('state', {
      seq: ++seq,
      status: snapshot.status,
      activity: snapshot.activity,
      // The client hides the card from this stamp, so its lifetime does not
      // depend on this state machine being correct.
      activityAtUnixMs: lastActivityAt,
      atUnixMs: Date.now(),
    })
  }

  const publishFrame = () => {
    if (snapshot.status !== 'active' || stack.length === 0) {
      // Tell the client once that the screenshot is gone; the card fades out on
      // the preceding `state` event and must not keep a stale image.
      if (frameAnnounced) {
        send('frame', { seq: ++seq, changed: true, frames: [] })
        frameAnnounced = false
        lastSentFrameKey = ''
        sentStackImages.clear()
      }
      return
    }
    const frames = stack.map((entry) => {
      const key = `${entry.windowId}:${entry.capturedAtUnixMs ?? 0}:${entry.jpegBase64?.length ?? 0}`
      const changed = sentStackImages.get(entry.windowId) !== key
      if (changed) sentStackImages.set(entry.windowId, key)
      return {
        windowId: entry.windowId,
        sessionId: entry.sessionId,
        capturedAtUnixMs: entry.capturedAtUnixMs ?? 0,
        width: entry.width,
        height: entry.height,
        scale: entry.scale,
        changed,
        ...(changed ? { image: dataUriOf(entry) } : {}),
      }
    })
    const changed = snapshot.frameKey !== lastSentFrameKey || frames.some((entry) => entry.changed)
    send('frame', { seq: ++seq, changed, frames })
    lastSentFrameKey = snapshot.frameKey
    frameAnnounced = true
  }

  const maybeHeartbeat = () => {
    if (Date.now() - lastWriteAt >= HEARTBEAT_MS) write(': heartbeat\n\n')
  }

  const tick = () => {
    if (closed) return
    const now = Date.now()
    if (!polling && now >= nextPollAt) {
      polling = true
      pollOnce()
        .catch(() => { noteFailure() })
        .finally(() => { polling = false })
    }
    publishState()
    publishIcon()
    publishFrame()
    maybeHeartbeat()
  }

  const close = () => {
    if (closed) return
    closed = true
    clearInterval(tickTimer)
    clearInterval(heartbeatTimer)
    request.signal.removeEventListener('abort', close)
    try { controller?.close() } catch { /* already cancelled */ }
    if (typeof onClose === 'function') onClose()
  }

  const stream = new ReadableStream({
    start(c) {
      controller = c
      send('hello', { version: 1, tickMs: TICK_MS, heartbeatMs: HEARTBEAT_MS })
      publishState()
      tick()
    },
    cancel() { close() },
  })

  tickTimer = setInterval(tick, TICK_MS)
  heartbeatTimer = setInterval(maybeHeartbeat, HEARTBEAT_MS)
  request.signal.addEventListener('abort', close, { once: true })

  return { stream, close }

  /** One upstream attempt; a failure schedules the next one two seconds later. */
  async function pollOnce() {
    const endpoint = await readEndpoint()
    if (closed) return
    if (endpoint === null) {
      noteFailure()
      return
    }
    lastEndpoint = endpoint
    const headers = { accept: 'application/json' }
    if (endpoint.token !== '') headers.authorization = `Bearer ${endpoint.token}`
    let payload
    try {
      const response = await fetch(
        `http://127.0.0.1:${endpoint.port}/api/v1/computer-use/pip`,
        { headers, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) },
      )
      if (!response.ok) {
        noteFailure()
        return
      }
      payload = await response.json()
    } catch {
      // Desktop not running, endpoint not implemented yet, or a transient
      // timeout: stay quiet and retry later.
      noteFailure()
      return
    }
    if (closed) return
    applyPayload(payload)
    lastSuccessAt = Date.now()
    nextPollAt = Date.now() + TICK_MS
  }

  /** Silent degradation: retry slowly and let a stale card fall back to idle. */
  function noteFailure() {
    nextPollAt = Date.now() + RETRY_MS
    if (lastSuccessAt !== 0 && Date.now() - lastSuccessAt > HOLD_MS) goIdle()
  }

  /**
   * Fold one desktop snapshot into the card state machine.
   *
   * The card is a "what this Session is doing right now" surface, not a
   * per-call popup: once an activity is seen it stays for `HOLD_MS` after the
   * last one, across the quiet gaps while the model thinks between tool calls.
   * Hiding on the first idle poll is what made the card blink.
   */
  function applyPayload(payload) {
    const now = Date.now()
    const activity = normalizeActivity(payload?.activity)
    if (activity !== null) {
      // The desktop keeps publishing the last call after it settled, so a
      // terminal phase must arm the hold exactly once: re-arming on every poll
      // is what kept the card on screen forever.
      const key = [
        activity.identity?.sessionId ?? '',
        activity.identity?.callId ?? '',
        activity.phase,
      ].join('|')
      if (ACTIVE_PHASES.has(activity.phase)) {
        lastActivityAt = now
        lastPhaseKey = key
        snapshot = { ...snapshot, status: 'active', activity }
        ensureIcon(activity.appBundleId)
      } else if (activity.phase === 'completed' || activity.phase === 'failed') {
        if (key !== lastPhaseKey) {
          lastPhaseKey = key
          lastActivityAt = now
        }
        // The desktop keeps republishing a settled call. Re-asserting `active`
        // here re-opened the card on every poll after the hold expired, which
        // is why it never went away; only a call still inside its hold may
        // keep the card up.
        if (now - lastActivityAt < HOLD_MS) {
          snapshot = { ...snapshot, status: 'active', activity }
        } else {
          snapshot = { ...snapshot, activity }
          if (snapshot.status === 'active') goIdle()
          return
        }
      } else {
        snapshot = { ...snapshot, activity }
      }
    }

    if (snapshot.status !== 'active') return

    let frame = pickFrame(payload?.frames, snapshot.activity)
    if (frame === undefined || frame === null) {
      const still = pickStill(payload?.stills, snapshot.activity)
      if (still !== undefined) frame = still
    }
    stack = pickStack(payload?.frames, snapshot.activity, frame)
    if (frame === null) {
      snapshot = { ...snapshot, frame: null, frameKey: '' }
    } else if (frame !== undefined) {
      const frameKey = [
        frame.capturedAtUnixMs ?? 0,
        frame.sessionId ?? '',
        frame.windowId ?? '',
        frame.jpegBase64.length,
      ].join(':')
      if (frameKey !== snapshot.frameKey) {
        snapshot = { ...snapshot, frame, frameKey }
      }
    }

    if (lastActivityAt !== 0 && now - lastActivityAt >= HOLD_MS) goIdle()
  }
}

/**
 * The windows this Session is moving, newest first.
 *
 * One `SCStream` runs at a time, so the other entries are the last pixels each
 * window had: the card draws them as the stack behind the front one.
 *
 * @param {unknown} frames
 * @param {{identity: {sessionId: string}, windowId: unknown} | null} activity
 * @param {{[key: string]: any} | null | undefined} front
 * @returns {Array<{[key: string]: any}>}
 */
function pickStack(frames, activity, front) {
  const entries = []
  const seen = new Set()
  const push = (frame) => {
    if (typeof frame !== 'object' || frame === null) return
    if (typeof frame.jpegBase64 !== 'string' || frame.jpegBase64 === '') return
    const windowId = frame.windowId
    const key = String(windowId ?? '')
    if (seen.has(key)) return
    seen.add(key)
    entries.push(frame)
  }
  if (front !== null && front !== undefined) push(front)
  if (Array.isArray(frames)) {
    const sessionId = activity?.identity?.sessionId ?? ''
    const byWindow = new Map()
    for (const frame of frames) {
      if (typeof frame !== 'object' || frame === null) continue
      if (typeof frame.jpegBase64 !== 'string' || frame.jpegBase64 === '') continue
      if (sessionId !== '' && frame.sessionId !== sessionId) continue
      const key = String(frame.windowId ?? '')
      const previous = byWindow.get(key)
      if (previous === undefined || (frame.capturedAtUnixMs ?? 0) > (previous.capturedAtUnixMs ?? 0)) {
        byWindow.set(key, frame)
      }
    }
    ;[...byWindow.values()]
      .sort((a, b) => (b.capturedAtUnixMs ?? 0) - (a.capturedAtUnixMs ?? 0))
      .forEach(push)
  }
  return entries.slice(0, 3)
}

/** One frame's pixels as a `data:` URI. */
function dataUriOf(frame) {
  const mime = typeof frame.mime === 'string' ? frame.mime : 'image/jpeg'
  return `data:${mime};base64,${frame.jpegBase64}`
}

/**
 * Read `{ port, token }` from the desktop endpoint file.
 * @returns {Promise<{port: number, token: string} | null>}
 */
async function readEndpoint() {
  try {
    const parsed = JSON.parse(await readFile(ENDPOINT_FILE, 'utf8'))
    if (typeof parsed?.port !== 'number' || !Number.isFinite(parsed.port)) return null
    return {
      port: parsed.port,
      token: typeof parsed.token === 'string' ? parsed.token : '',
    }
  } catch {
    return null
  }
}

/**
 * Keep only well-formed activity fields; anything else means "no activity".
 * @param {unknown} value
 */
function normalizeActivity(value) {
  if (typeof value !== 'object' || value === null) return null
  const activity = /** @type {Record<string, any>} */ (value)
  if (typeof activity.phase !== 'string') return null
  const identity = typeof activity.identity === 'object' && activity.identity !== null
    ? activity.identity
    : {}
  return {
    identity: {
      sessionId: typeof identity.sessionId === 'string' ? identity.sessionId : '',
      turn: identity.turn,
      callId: identity.callId,
      rootCallId: identity.rootCallId,
    },
    tool: typeof activity.tool === 'string' ? activity.tool : '',
    phase: activity.phase,
    appBundleId: typeof activity.appBundleId === 'string' ? activity.appBundleId : '',
    windowId: activity.windowId,
  }
}

/**
 * Pick the newest screenshot for the active window.
 * @param {unknown} frames
 * @param {{identity: {sessionId: string}, windowId: unknown} | null} activity
 * @returns {{[key: string]: any} | null | undefined} `undefined` = keep the
 *   previous image (the desktop sent no frame list), `null` = the active window
 *   no longer has a frame.
 */
function pickFrame(frames, activity) {
  if (!Array.isArray(frames) || frames.length === 0) return undefined
  const sessionId = activity?.identity?.sessionId ?? ''
  const windowId = activity?.windowId
  const matching = frames.filter((frame) => {
    if (typeof frame !== 'object' || frame === null) return false
    if (typeof frame.jpegBase64 !== 'string' || frame.jpegBase64 === '') return false
    if (sessionId !== '' && frame.sessionId !== sessionId) return false
    if (windowId !== undefined && windowId !== null && frame.windowId !== windowId) return false
    return true
  })
  if (matching.length === 0) return null
  return matching.reduce((newest, frame) =>
    (frame.capturedAtUnixMs ?? 0) > (newest.capturedAtUnixMs ?? 0) ? frame : newest)
}

/**
 * The newest PNG the broker admitted for this session, shaped like a frame.
 * @param {unknown} stills
 * @param {{identity: {sessionId: string}} | null} activity
 * @returns {{[key: string]: any} | undefined}
 */
function pickStill(stills, activity) {
  if (!Array.isArray(stills) || stills.length === 0) return undefined
  const sessionId = activity?.identity?.sessionId ?? ''
  const windowId = activity?.windowId
  const usable = stills.filter((still) => {
    if (typeof still !== 'object' || still === null) return false
    if (typeof still.pngBase64 !== 'string' || still.pngBase64 === '') return false
    if (sessionId !== '' && still.sessionId !== sessionId) return false
    if (windowId !== undefined && windowId !== null && still.windowId !== windowId) return false
    return true
  })
  if (usable.length === 0) return undefined
  const newest = usable.reduce((fresh, still) =>
    (still.capturedAtUnixMs ?? 0) > (fresh.capturedAtUnixMs ?? 0) ? still : fresh)
  return {
    sessionId: newest.sessionId,
    windowId: newest.windowId,
    width: newest.width,
    height: newest.height,
    scale: newest.scale,
    jpegBase64: newest.pngBase64,
    mime: 'image/png',
    capturedAtUnixMs: newest.capturedAtUnixMs,
  }
}

/** Metadata-only copy used when a tick repeats the same screenshot. */
function withoutImage(frame) {
  const { jpegBase64: _jpegBase64, ...metadata } = frame
  return metadata
}
