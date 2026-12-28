import { App } from './App'
import { ackIntent, getInbox } from './api'
import { clearIntent, setIntent, setLive, useStore } from './store'

const PKG = 'dsh-team-orchestrator'
const KIND = 'teamOrchestrator'
const TYPE_ID = 'dsh-team-orchestrator/panel'

function TeamIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="5" r="2.4" />
      <circle cx="6.2" cy="18" r="2.4" />
      <circle cx="17.8" cy="18" r="2.4" />
      <path d="M12 7.6v4.2M12 11.8 7.4 15.8M12 11.8l4.6 4" />
    </svg>
  )
}

function Body(props: any) {
  const sessionId = String(props.sessionId ?? '')
  // Subscribe here so the framework re-renders this tab for new store values.
  useStore()
  return <App sessionId={sessionId} />
}

export const inject = ['slots']

export function apply(ctx: any) {
  ctx.inject(['sidebarRight', 'sidebarRightTabs'], (scope: any) => {
    const tabs = scope.get('sidebarRightTabs')
    const nav = scope.get('sidebarRight')
    if (!tabs || !nav) return

    scope.effect(() => tabs.register({
      id: TYPE_ID,
      kind: KIND,
      priority: 'extension',
      keepMounted: true,
      title: () => '团队编排',
      guide: [{
        id: 'team',
        order: 60,
        title: () => '团队编排',
        description: () => '团队预设、脑图职责、模型兜底与提示词',
        icon: TeamIcon,
      }],
    }), 'team-orchestrator: tab type')

    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () =>
      scope.slots.register({ name: 'sidebar.right.pane.tab', key: TYPE_ID }, Body)
    ), 'team-orchestrator: tab body')

    scope.effect(() => {
      let stopped = false
      let inFlight = false
      let timer: number | null = null
      const seen = new Set<string>()
      const tick = async () => {
        if (stopped || inFlight) return
        const raw = nav.mounted?.getSnapshot?.()
        const sessionId = raw === undefined || raw === null ? '' : String(raw)
        if (!sessionId) return
        inFlight = true
        try {
          const data = await getInbox(sessionId)
          if (stopped || !data?.ok) return
          setLive(sessionId, { runtime: data.runtime ?? null, session: data.session ?? null })
          for (const request of Array.isArray(data.requests) ? data.requests : []) {
            if (!request?.id || seen.has(request.id)) continue
            const mounted = nav.mounted?.getSnapshot?.()
            if (mounted === undefined || mounted === null || String(mounted) !== sessionId) break
            // Set the intent before opening the tab so a freshly mounted Body can
            // consume it immediately; roll back if the sidebar is not ready yet.
            setIntent(sessionId, request)
            try {
              nav.openTab(KIND, { params: { requestId: request.id } })
              seen.add(request.id)
              void ackIntent(sessionId, request.id)
            } catch {
              clearIntent(sessionId, request.id)
              break
            }
          }
        } catch {
          /* transient network/route error: retry on the next tick */
        } finally {
          inFlight = false
        }
      }
      const onVisible = () => {
        if (document.visibilityState === 'visible') void tick()
      }
      void tick()
      timer = window.setInterval(() => { void tick() }, 1000)
      document.addEventListener('visibilitychange', onVisible)
      return () => {
        stopped = true
        if (timer !== null) window.clearInterval(timer)
        document.removeEventListener('visibilitychange', onVisible)
      }
    }, 'team-orchestrator: auto-open poller')
  })
}
