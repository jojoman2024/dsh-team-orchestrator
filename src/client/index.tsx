import { App } from './App'
import { ackIntent, getInbox, getPresetChoices } from './api'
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

function presetDetail(preset: any): string {
  const description = String(preset?.description ?? '').replace(/\s+/g, ' ').trim()
  const short = description.length > 72 ? `${description.slice(0, 71)}…` : description
  const count = Number(preset?.memberCount)
  const members = Number.isFinite(count) && count > 0 ? `${count} 名成员` : ''
  return [short, members].filter(Boolean).join(' · ') || '（暂无说明）'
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
          setLive(sessionId, {
            runtime: data.runtime ?? null,
            session: data.session ?? null,
            ...(Object.prototype.hasOwnProperty.call(data, 'active') ? { active: data.active ?? null } : {}),
            ...(Object.prototype.hasOwnProperty.call(data, 'sessionTeam') ? { sessionTeam: data.sessionTeam ?? null } : {}),
          })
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

  // `/team-use` 与 `/team-edit` 的预设选择弹窗：复用 DSH 官方 popupSelect（搜索/键盘/加载/重试），
  // 选中后只回填草稿，由用户继续补任务/修改需求再回车执行——与 /memj-get-handoff-project 同款。
  ctx.inject(['commandUi', 'sessions'], (scope: any) => {
    const commandUi = scope.get('commandUi')
    const sessions = scope.get('sessions')
    if (!commandUi || typeof commandUi.decorate !== 'function') return
    if (!sessions || typeof sessions.binding !== 'function') return

    const makePicker = (name: string, labels: { placeholder: string; empty: string; noResults: string }) => ({
      name,
      available: () => true,
      ui: {
        kind: 'popupSelect' as const,
        searchLabels: () => labels,
        options: async (session: any, signal: AbortSignal) => {
          const sessionId = String(session?.sessionId ?? '')
          const { presets, activePresetId } = await getPresetChoices(sessionId, signal)
          return presets.map((preset) => {
            const option: any = {
              id: preset.id,
              label: preset.name,
              detail: presetDetail(preset),
            }
            if (preset.id === activePresetId) option.badge = '使用中'
            return option
          })
        },
        onSelect: async (option: any, session: any) => {
          const sessionId = String(session?.sessionId ?? '')
          const face = sessions.binding(sessionId)
          if (!face?.ctx) return
          const sctx = face.ctx
          const conversation = sctx.get?.('conversation')
          const presetName = String(option?.label ?? '').trim()
          if (!presetName) return
          const line = `/${name} ${presetName} `
          // 延后一拍：DSH 在 onSelect 返回后才 consume 触发 token 并把焦点还给输入框；
          // 这样写回的草稿不会被消费逻辑删掉（与 memj 的 get-handoff 弹窗一致）。
          queueMicrotask(() => {
            try {
              conversation?.input?.for?.(sctx)?.setDraft?.(line)
            } catch {
              /* 会话已关闭 / 输入框不可用：静默降级为手打 */
            }
          })
        },
      },
    })

    for (const decoration of [
      makePicker('team-use', {
        placeholder: '搜索团队预设…',
        empty: '还没有团队预设。先用 /team-new 新建一个，保存后这里就会出现。',
        noResults: '没有匹配的团队预设',
      }),
      makePicker('team-edit', {
        placeholder: '搜索要修改的团队预设…',
        empty: '还没有团队预设。先用 /team-new 新建一个，保存后才能修改。',
        noResults: '没有匹配的团队预设',
      }),
    ]) {
      scope.effect(() => commandUi.decorate(decoration), `team-orchestrator: /${decoration.name} preset picker`)
    }
  })
}
