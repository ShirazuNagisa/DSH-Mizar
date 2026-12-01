/**
 * Browser half of the cua-hud bundle.
 *
 * Loaded through the DSH Client module table. It owns one EventSource
 * subscription and contributes one entry to `shell.overlay`. The card follows
 * the host theme tokens only; the component never touches document.body.
 */
window.__ModuleLoader__.load({
  id: '@local/cua-hud',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /**
     * The Session whose conversation is currently mounted.
     *
     * `shell.overlay` is root-scoped, so the floating card cannot see the
     * Session by itself; a zero-render entry in the session-scoped composer
     * dock reports which one is on screen. Without it the card showed up in
     * every conversation while another Session was driving the desktop.
     */
    const presence = {
      sessionId: '',
      listeners: new Set(),
      set(sessionId) {
        const next = typeof sessionId === 'string' ? sessionId : ''
        if (next === presence.sessionId) return
        presence.sessionId = next
        for (const listener of presence.listeners) listener()
      },
      subscribe(listener) {
        presence.listeners.add(listener)
        return () => { presence.listeners.delete(listener) }
      },
    }

    /** Zero-render dock entry: its only job is to name the visible Session. */
    function SessionPresence(props) {
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      React.useEffect(() => {
        presence.set(sessionId)
        return () => {
          // Only clear when this entry is still the reported one: switching
          // Sessions mounts the next entry before the previous one unmounts.
          if (presence.sessionId === sessionId) presence.set('')
        }
      }, [sessionId])
      return null
    }

    /** Local observable handed to the slot renderer through `inject`. */
    function createHudStore() {
      let snapshot = {
        status: 'idle',
        activity: null,
        frame: null,
        icon: null,
        iconBundleId: '',
        stateSeq: 0,
        frameSeq: 0,
        iconSeq: 0,
      }
      const listeners = new Set()
      return {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        update(patch) {
          snapshot = { ...snapshot, ...patch }
          for (const listener of listeners) listener()
        },
      }
    }

    /**
     * Subscribe to the Host SSE route with an explicit reconnect loop.
     * EventSource reconnects on its own only before the stream is closed, so
     * every error closes the current source and schedules a fresh one.
     * @returns {() => void} disposer owned by `ctx.effect`.
     */
    function startLiveSubscription(store) {
      let source
      let retryTimer
      let disposed = false

      const scheduleRetry = () => {
        if (disposed || retryTimer !== undefined) return
        retryTimer = setTimeout(() => {
          retryTimer = undefined
          connect()
        }, 2000)
      }

      const connect = () => {
        if (disposed) return
        if (typeof EventSource === 'undefined') return
        const current = new EventSource('/api/cua-hud/live')
        source = current

        current.addEventListener('state', (event) => {
          const data = parseEvent(event)
          if (data === null || typeof data.seq !== 'number') return
          if (data.seq <= store.getSnapshot().stateSeq) return
          const active = data.status === 'active'
          store.update({
            status: active ? 'active' : 'idle',
            activity: active ? data.activity ?? null : null,
            // Drop the image at idle; the card keeps its own copy long enough
            // to finish the 150 ms fade.
            frame: active ? store.getSnapshot().frame : null,
            stateSeq: data.seq,
          })
        })

        current.addEventListener('frame', (event) => {
          const data = parseEvent(event)
          if (data === null || typeof data.seq !== 'number') return
          const previous = store.getSnapshot()
          if (data.seq <= previous.frameSeq) return
          if (Array.isArray(data.frames)) {
            const first = data.frames.find((entry) => typeof entry?.image === 'string')
            const heldFront = previous.frame
            const image = typeof first?.image === 'string'
              ? first.image
              : heldFront?.jpegBase64
            if (typeof image !== 'string' || image === '') {
              store.update({ frame: null, frameSeq: data.seq })
              return
            }
            store.update({
              frame: {
                windowId: first?.windowId ?? heldFront?.windowId ?? null,
                capturedAtUnixMs: first?.capturedAtUnixMs ?? heldFront?.capturedAtUnixMs ?? 0,
                jpegBase64: image.replace(/^data:[^;]+;base64,/, ''),
                mime: typeof first?.image === 'string' && first.image.startsWith('data:image/png')
                  ? 'image/png'
                  : 'image/jpeg',
              },
              frameSeq: data.seq,
            })
            return
          }
          if (data.frame === null || data.frame === undefined) {
            store.update({ frame: null, frameSeq: data.seq })
            return
          }
          if (data.changed === true && typeof data.frame.jpegBase64 === 'string') {
            store.update({ frame: data.frame, frameSeq: data.seq })
            return
          }
          // Metadata-only tick: keep the JPEG we already hold.
          if (previous.frame !== null) {
            store.update({
              frame: { ...previous.frame, ...data.frame, jpegBase64: previous.frame.jpegBase64 },
              frameSeq: data.seq,
            })
          } else {
            store.update({ frame: data.frame, frameSeq: data.seq })
          }
        })

        current.addEventListener('icon', (event) => {
          const data = parseEvent(event)
          if (data === null || typeof data.seq !== 'number') return
          if (data.seq <= store.getSnapshot().iconSeq) return
          store.update({
            icon: typeof data.icon === 'string' ? data.icon : null,
            iconBundleId: typeof data.bundleId === 'string' ? data.bundleId : '',
            iconSeq: data.seq,
          })
        })

        current.addEventListener('error', () => {
          current.close()
          if (source === current) source = undefined
          scheduleRetry()
        })
      }

      connect()
      return () => {
        disposed = true
        if (retryTimer !== undefined) clearTimeout(retryTimer)
        retryTimer = undefined
        if (source !== undefined) source.close()
        source = undefined
      }
    }

    function parseEvent(event) {
      try {
        return JSON.parse(event.data)
      } catch {
        return null
      }
    }

    /** Where the user last dropped the card; `null` keeps the default corner. */
    const placement = { left: null, top: null }

    /**
     * Follow the pointer with a deliberate lag.
     *
     * The card trails the cursor by a fraction of the remaining distance each
     * frame instead of being glued to it — the "weighted panel" feel the Codex
     * preview has, and the reason a drag reads as a move rather than a jump.
     */
    function useDragPlacement() {
      const [position, setPosition] = React.useState(null)
      const current = React.useRef(null)
      const goal = React.useRef(null)
      const running = React.useRef(0)

      const step = React.useCallback(() => {
        const next = goal.current
        if (next === null) { running.current = 0; return }
        const now = current.current
        if (now === null) {
          current.current = next
          setPosition(next)
          running.current = requestAnimationFrame(step)
          return
        }
        const left = now.left + (next.left - now.left) * 0.22
        const top = now.top + (next.top - now.top) * 0.22
        current.current = { left, top }
        setPosition({ left, top })
        const settled = Math.abs(next.left - left) < 0.5 && Math.abs(next.top - top) < 0.5
        running.current = settled ? 0 : requestAnimationFrame(step)
      }, [])

      const follow = React.useCallback((next) => {
        goal.current = next
        if (running.current === 0) running.current = requestAnimationFrame(step)
      }, [step])

      React.useEffect(() => () => {
        if (running.current !== 0) cancelAnimationFrame(running.current)
      }, [])

      return { position, follow, current }
    }

    const TOKEN = {
      bg: 'var(--dsw-alias-bg-layer-1)',
      surface: 'var(--dsw-alias-bg-layer-2)',
      border: 'var(--dsw-alias-border-l1)',
      label: 'var(--dsw-alias-label-secondary)',
      success: 'var(--dsw-alias-state-success-primary)',
    }

    /** Purely presentational card; all state arrives as a plain value. */
    function HudCard(props) {
      const state = props.state
      const visible = state.status === 'active' && props.visible
      const [image, setImage] = React.useState(null)
      const drag = useDragPlacement()

      const onPointerDown = React.useCallback((event) => {
        if (event.button !== 0) return
        const rect = event.currentTarget.getBoundingClientRect()
        const startLeft = drag.current.current?.left ?? rect.left
        const startTop = drag.current.current?.top ?? rect.top
        const originX = event.clientX
        const originY = event.clientY
        const clamp = (left, top) => ({
          left: Math.min(Math.max(left, 8), window.innerWidth - rect.width - 8),
          top: Math.min(Math.max(top, 8), window.innerHeight - rect.height - 8),
        })
        drag.follow(clamp(startLeft, startTop))
        const onMove = (moveEvent) => {
          drag.follow(clamp(
            startLeft + (moveEvent.clientX - originX),
            startTop + (moveEvent.clientY - originY),
          ))
        }
        const onUp = () => {
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', onUp)
          if (drag.current.current !== null) {
            placement.left = drag.current.current.left
            placement.top = drag.current.current.top
          }
        }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        event.preventDefault()
      }, [drag])

      React.useEffect(() => {
        if (visible) {
          if (state.frame !== null && typeof state.frame.jpegBase64 === 'string') {
            setImage(state.frame)
          }
          return undefined
        }
        // Keep the last screenshot through the fade, then release the base64.
        const timer = setTimeout(() => { setImage(null) }, 180)
        return () => { clearTimeout(timer) }
      }, [visible, state.frame])

      const screenshot = image === null
        ? null
        : h('img', {
          src: `data:${image.mime ?? 'image/jpeg'};base64,${image.jpegBase64}`,
          alt: '',
          draggable: false,
          style: {
            display: 'block',
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            objectPosition: 'center',
          },
        })

      return h('div', {
        'data-cua-hud': state.status,
        'data-cua-hud-tool': state.activity?.tool ?? undefined,
        'aria-hidden': visible ? undefined : 'true',
        title: state.activity?.tool === undefined || state.activity.tool === ''
          ? undefined
          : state.activity.tool,
        onPointerDown,
        style: {
          position: 'fixed',
          ...(drag.position ?? placement.left === null
            ? { right: 24, bottom: 112 }
            : { left: (drag.position ?? placement).left, top: (drag.position ?? placement).top }),
          cursor: 'grab',
          touchAction: 'none',
          userSelect: 'none',
          width: 177,
          borderRadius: 8,
          overflow: 'hidden',
          background: TOKEN.bg,
          border: `1px solid ${TOKEN.border}`,
          boxShadow: '0 5px 20px rgba(0,0,0,.14)',
          opacity: visible ? 1 : 0,
          transition: 'opacity 150ms ease',
          pointerEvents: visible ? 'auto' : 'none',
          zIndex: 60,
        },
      }, h('div', {
        style: {
          position: 'relative',
          width: '100%',
          height: 112,
          overflow: 'hidden',
          background: TOKEN.surface,
        },
      }, [
        h('div', {
          key: 'shot',
          style: { position: 'absolute', inset: 0 },
        }, screenshot),

        h('div', {
          key: 'badge',
          style: {
            position: 'absolute',
            left: '50%',
            top: '50%',
            transform: 'translate(17px, 17px)',
            width: 28,
            height: 28,
            borderRadius: '50%',
            background: TOKEN.success,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: '0 1px 4px rgba(0,0,0,.2)',
          },
        }, h('svg', {
          width: 16,
          height: 16,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: TOKEN.bg,
          strokeWidth: 2.5,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        }, h('path', { d: 'M3.5 8.5l3 3 6-7' }))),
      ]))
    }

    /** True when the activity belongs to the Session the user is looking at. */
    function useVisibleSession(state) {
      const subscribed = React.useSyncExternalStore(
        React.useCallback((listener) => presence.subscribe(listener), []),
        React.useCallback(() => presence.sessionId, []),
        React.useCallback(() => '', []),
      )
      const activitySession = state.activity?.identity?.sessionId ?? ''
      // Before the dock reports a Session (first paint) the card stays hidden:
      // showing it in the wrong conversation is worse than showing it late.
      return subscribed !== '' && activitySession === subscribed
    }

    /** Renderer-bound path: `hooks: { hud }` becomes the `useHud` selector prop. */
    function HookCard(props) {
      const state = props.useHud(state => state)
      return h(HudCard, { state, visible: useVisibleSession(state) })
    }

    /** Fallback path if a slot renderer ever stops binding `hooks`. */
    function StoreCard(props) {
      const state = React.useSyncExternalStore(
        props.hudStore.subscribe,
        props.hudStore.getSnapshot,
      )
      return h(HudCard, { state, visible: useVisibleSession(state) })
    }

    function Card(props) {
      return typeof props.useHud === 'function'
        ? h(HookCard, props)
        : h(StoreCard, props)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const store = createHudStore()

        ctx.effect(() => startLiveSubscription(store), 'cua-hud: live EventSource')

        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'cua-hud-presence',
          order: 90,
        }, SessionPresence))

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'cua-hud',
          order: 100,
          // `hooks` sources are bound by the renderer into selector hooks;
          // keeping the store in plain props too gives the component a
          // no-renderer fallback.
          inject: () => ({ hooks: { hud: store }, hudStore: store }),
        }, Card, { container: 'root' }))
      },
    }
  },
})
