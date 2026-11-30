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
      const visible = state.status === 'active'
      const [image, setImage] = React.useState(null)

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

      const appIcon =
        typeof state.icon === 'string' &&
        state.icon !== '' &&
        state.iconBundleId === (state.activity?.appBundleId ?? '')
          ? state.icon
          : null

      const iconMark = appIcon === null
        ? h('svg', {
          width: 28,
          height: 28,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: TOKEN.label,
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        }, [
          h('rect', { key: 'screen', x: 3, y: 4.5, width: 18, height: 12, rx: 1.5 }),
          h('path', { key: 'stand', d: 'M9 20h6M12 16.5V20' }),
        ])
        : h('img', {
          src: appIcon,
          alt: '',
          draggable: false,
          style: { display: 'block', width: 48, height: 48, objectFit: 'contain' },
        })

      return h('div', {
        'data-cua-hud': state.status,
        'data-cua-hud-tool': state.activity?.tool ?? undefined,
        'aria-hidden': visible ? undefined : 'true',
        title: state.activity?.tool === undefined || state.activity.tool === ''
          ? undefined
          : state.activity.tool,
        style: {
          position: 'fixed',
          right: 24,
          bottom: 112,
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
          key: 'icon',
          style: {
            position: 'absolute',
            left: '50%',
            top: '50%',
            width: 62,
            height: 62,
            marginLeft: -31,
            marginTop: -31,
            borderRadius: 14,
            background: TOKEN.surface,
            border: `1px solid ${TOKEN.border}`,
            boxShadow: '0 2px 8px rgba(0,0,0,.18)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          },
        }, iconMark),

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

    /** Renderer-bound path: `hooks: { hud }` becomes the `useHud` selector prop. */
    function HookCard(props) {
      return h(HudCard, { state: props.useHud(state => state) })
    }

    /** Fallback path if a slot renderer ever stops binding `hooks`. */
    function StoreCard(props) {
      const state = React.useSyncExternalStore(
        props.hudStore.subscribe,
        props.hudStore.getSnapshot,
      )
      return h(HudCard, { state })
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
