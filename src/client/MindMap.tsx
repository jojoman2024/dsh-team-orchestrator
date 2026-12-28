import { useEffect, useMemo, useRef, useState } from 'react'
import type { Member, ModelRef, Preset, RuntimeView, SelectedNode } from './types'

const PAD = 20
const ROOT_W = 132
const ROOT_H = 96
const GAP_X1 = 32
const GAP_X2 = 32
const GROUP_W = 118
const GROUP_H = 66
const MEMBER_W = 182
const MEMBER_H = 102
const MEMBER_GAP_Y = 12
const GROUP_GAP_Y = 18
const GROUP_X = PAD + ROOT_W + GAP_X1
const MEMBER_X = GROUP_X + GROUP_W + GAP_X2
const CANVAS_W = MEMBER_X + MEMBER_W + PAD

interface Props {
  draft: Preset
  selected: SelectedNode
  runtime: RuntimeView | null
  modelLabel: (ref: ModelRef | null | undefined) => string
  onSelect: (selected: SelectedNode) => void
  onAddGroup: () => void
  onAddMember: (groupId?: string) => void
  onMemberDrop: (draggedId: string, targetId: string) => void
  onGroupDrop: (draggedId: string, targetId: string) => void
  onMemberToGroup: (memberId: string, groupId: string) => void
}

interface DragPayload {
  kind: 'member' | 'group'
  id: string
}

function readDrag(event: React.DragEvent): DragPayload | null {
  try {
    const raw = event.dataTransfer.getData('application/x-dsh-team-orchestrator')
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if ((parsed?.kind === 'member' || parsed?.kind === 'group') && typeof parsed.id === 'string') return parsed
  } catch {
    /* ignore malformed drag payload */
  }
  return null
}

function statusBadge(status: string | undefined) {
  if (status === 'fallback') return <span className="dto-badge dto-badge-warn">降级</span>
  if (status === 'pinned') return <span className="dto-badge dto-badge-primary">固定</span>
  return null
}

export function MindMap(props: Props) {
  const { draft, selected, runtime, modelLabel, onSelect, onAddGroup, onAddMember, onMemberDrop, onGroupDrop, onMemberToGroup } = props
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const panRef = useRef<{ pointerId: number; clientX: number; clientY: number; x: number; y: number } | null>(null)
  const fittedRef = useRef(false)

  const layout = useMemo(() => {
    const groups = draft.groups.map((group) => {
      const members = draft.members.filter((member) => member.groupId === group.id)
      return { group, members }
    })
    let cursor = PAD
    const groupLayouts = groups.map(({ group, members }) => {
      const blockHeight = Math.max(GROUP_H, members.length * (MEMBER_H + MEMBER_GAP_Y) - MEMBER_GAP_Y)
      const groupY = cursor + (blockHeight - GROUP_H) / 2
      const memberLayouts = members.map((member, index) => ({
        member,
        y: cursor + index * (MEMBER_H + MEMBER_GAP_Y),
      }))
      const entry = {
        group,
        members,
        x: GROUP_X,
        y: groupY,
        blockY: cursor,
        blockHeight,
        memberLayouts,
      }
      cursor += blockHeight + GROUP_GAP_Y
      return entry
    })
    const blocksBottom = groupLayouts.length > 0 ? cursor - GROUP_GAP_Y : PAD
    const blockSpan = blocksBottom - PAD
    const totalH = Math.max(blocksBottom, PAD + ROOT_H) + PAD
    const rootY = PAD + Math.max(0, (blockSpan - ROOT_H) / 2)
    return {
      groups: groupLayouts,
      root: { x: PAD, y: rootY },
      width: CANVAS_W,
      height: totalH,
    }
  }, [draft.groups, draft.members])

  function fitView() {
    const viewport = viewportRef.current
    if (!viewport) return
    const vw = viewport.clientWidth
    const vh = viewport.clientHeight
    const scale = Math.max(0.5, Math.min(1, (vw - 8) / layout.width, (vh - 8) / layout.height))
    const x = Math.max(4, (vw - layout.width * scale) / 2)
    const y = Math.max(4, (vh - layout.height * scale) / 2)
    setView({ scale, x, y })
  }

  useEffect(() => {
    if (!fittedRef.current) {
      fittedRef.current = true
      const timer = window.setTimeout(fitView, 0)
      return () => window.clearTimeout(timer)
    }
    return undefined
  }, [layout.width, layout.height])

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const observer = new ResizeObserver(() => {
      // Keep the current zoom/pan while the user is working; only initial fit.
    })
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [])

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest('.dto-map-node')) return
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    panRef.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      x: view.x,
      y: view.y,
    }
    setDragging(true)
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const pan = panRef.current
    if (!pan || pan.pointerId !== event.pointerId) return
    setView((current) => ({
      ...current,
      x: pan.x + (event.clientX - pan.clientX),
      y: pan.y + (event.clientY - pan.clientY),
    }))
  }

  function endPan(event: React.PointerEvent<HTMLDivElement>) {
    if (panRef.current?.pointerId === event.pointerId) {
      try { event.currentTarget.releasePointerCapture(event.pointerId) } catch { /* ignore */ }
      panRef.current = null
      setDragging(false)
    }
  }

  function onWheel(event: React.WheelEvent<HTMLDivElement>) {
    if (!event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    const factor = event.deltaY < 0 ? 1.1 : 0.9
    setView((current) => {
      const nextScale = Math.min(1.6, Math.max(0.5, current.scale * factor))
      const rect = viewportRef.current?.getBoundingClientRect()
      if (!rect) return { ...current, scale: nextScale }
      const px = event.clientX - rect.left
      const py = event.clientY - rect.top
      const ratio = nextScale / current.scale
      return {
        scale: nextScale,
        x: px - (px - current.x) * ratio,
        y: py - (py - current.y) * ratio,
      }
    })
  }

  function zoom(factor: number) {
    setView((current) => ({ ...current, scale: Math.min(1.6, Math.max(0.5, current.scale * factor)) }))
  }

  function dragStart(event: React.DragEvent, payload: DragPayload) {
    event.dataTransfer.setData('application/x-dsh-team-orchestrator', JSON.stringify(payload))
    event.dataTransfer.setData('text/plain', `${payload.kind}:${payload.id}`)
    event.dataTransfer.effectAllowed = 'move'
  }

  function memberDrop(event: React.DragEvent, targetId: string) {
    event.preventDefault()
    event.stopPropagation()
    const payload = readDrag(event)
    if (payload?.kind === 'member' && payload.id !== targetId) onMemberDrop(payload.id, targetId)
  }

  function groupDrop(event: React.DragEvent, targetId: string) {
    event.preventDefault()
    event.stopPropagation()
    const payload = readDrag(event)
    if (payload?.kind === 'group' && payload.id !== targetId) onGroupDrop(payload.id, targetId)
    if (payload?.kind === 'member') onMemberToGroup(payload.id, targetId)
  }

  function memberDragOver(event: React.DragEvent) {
    if (Array.from(event.dataTransfer.types).includes('application/x-dsh-team-orchestrator')) event.preventDefault()
  }

  const rootRuntime = runtime?.root
  const selectedNode = selected
  const rootMeta = rootRuntime?.currentModel ? modelLabel(rootRuntime.currentModel) : '来自输入框'

  return (
    <div className="dto-map-shell">
      <div className="dto-map-toolbar">
        <button type="button" className="dto-btn dto-btn-sm" onClick={onAddGroup}>＋ 分组</button>
        <button type="button" className="dto-btn dto-btn-sm" onClick={() => onAddMember()}>＋ 成员</button>
        <span className="dto-hint">点击节点编辑 · 拖动成员/分组调整顺序或换组</span>
        <div className="dto-zoom-controls">
          <button type="button" className="dto-icon-btn" title="缩小" onClick={() => zoom(0.88)}>−</button>
          <span className="dto-hint" style={{ minWidth: 36, textAlign: 'center' }}>{Math.round(view.scale * 100)}%</span>
          <button type="button" className="dto-icon-btn" title="放大" onClick={() => zoom(1.14)}>＋</button>
          <button type="button" className="dto-btn dto-btn-sm" onClick={fitView}>适应</button>
        </div>
      </div>
      <div
        ref={viewportRef}
        className={`dto-map-viewport${dragging ? ' dragging' : ''}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPan}
        onPointerCancel={endPan}
        onWheel={onWheel}
      >
        <div className="dto-map-stage" style={{ width: layout.width, height: layout.height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
          <svg className="dto-map-svg" width={layout.width} height={layout.height} aria-hidden="true">
            {layout.groups.map((groupLayout) => {
              const rx = layout.root.x + ROOT_W
              const ry = layout.root.y + ROOT_H / 2
              const gx = groupLayout.x
              const gy = groupLayout.y + GROUP_H / 2
              const gxEnd = groupLayout.x + GROUP_W
              return (
                <g key={groupLayout.group.id}>
                  <path
                    className="dto-map-link"
                    d={`M ${rx} ${ry} C ${rx + GAP_X1 * 0.55} ${ry}, ${gx - GAP_X1 * 0.55} ${gy}, ${gx} ${gy}`}
                  />
                  {groupLayout.memberLayouts.map(({ member, y }) => (
                    <path
                      key={member.id}
                      className="dto-map-link"
                      d={`M ${gxEnd} ${gy} C ${gxEnd + GAP_X2 * 0.55} ${gy}, ${MEMBER_X - GAP_X2 * 0.55} ${y + MEMBER_H / 2}, ${MEMBER_X} ${y + MEMBER_H / 2}`}
                    />
                  ))}
                </g>
              )
            })}
          </svg>

          <div
            className={`dto-map-node dto-node-root${selectedNode?.kind === 'root' ? ' dto-selected' : ''}`}
            style={{ left: layout.root.x, top: layout.root.y, width: ROOT_W, height: ROOT_H }}
            onClick={() => onSelect({ kind: 'root' })}
            role="button"
            tabIndex={0}
            onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') onSelect({ kind: 'root' }) }}
            title="主控：当前会话模型与根节点兜底策略"
          >
            <div className="dto-node-head">
              <span className="dto-node-title">主控（Lead）</span>
              {rootRuntime?.running ? <span className="dto-node-running" title="运行中" /> : null}
            </div>
            <div className="dto-node-role">当前会话主代理；所有成员由主控直接分派。</div>
            <div className="dto-node-meta">
              <span className="dto-node-model" title={rootMeta}>模型：{rootMeta}</span>
              {statusBadge(rootRuntime?.status)}
            </div>
          </div>

          {layout.groups.map((groupLayout) => {
            const isSelected = selectedNode?.kind === 'group' && selectedNode.id === groupLayout.group.id
            return (
              <div
                key={groupLayout.group.id}
                className={`dto-map-node dto-node-group${isSelected ? ' dto-selected' : ''}`}
                style={{ left: groupLayout.x, top: groupLayout.y, width: GROUP_W, height: GROUP_H }}
                onClick={() => onSelect({ kind: 'group', id: groupLayout.group.id })}
                onDragOver={memberDragOver}
                onDrop={(event) => groupDrop(event, groupLayout.group.id)}
                draggable
                onDragStart={(event) => dragStart(event, { kind: 'group', id: groupLayout.group.id })}
                role="button"
                tabIndex={0}
                onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') onSelect({ kind: 'group', id: groupLayout.group.id }) }}
                title="分组只用于可视化归类；点击编辑，拖动排序"
              >
                <div className="dto-node-head">
                  <span className="dto-node-title">{groupLayout.group.title}</span>
                  <span className="dto-node-count">{groupLayout.members.length} 人</span>
                </div>
                <button
                  type="button"
                  className="dto-btn dto-btn-ghost dto-btn-sm dto-node-plus"
                  onClick={(event) => { event.stopPropagation(); onAddMember(groupLayout.group.id) }}
                  onPointerDown={(event) => event.stopPropagation()}
                  title="在这个分组里添加成员"
                >
                  ＋成员
                </button>
              </div>
            )
          })}

          {layout.groups.flatMap((groupLayout) => groupLayout.memberLayouts.map(({ member, y }) => {
            const isSelected = selectedNode?.kind === 'member' && selectedNode.id === member.id
            const nodeRuntime = runtime?.members?.[member.id]
            const model = nodeRuntime?.currentModel ?? member.models[0] ?? null
            const meta = nodeRuntime ? modelLabel(nodeRuntime.currentModel) : (model ? modelLabel(model) : '继承主控策略')
            const isInherited = !member.models || member.models.length === 0
            return (
              <div
                key={member.id}
                className={`dto-map-node dto-node-member${isSelected ? ' dto-selected' : ''}`}
                style={{ left: MEMBER_X, top: y, width: MEMBER_W, height: MEMBER_H }}
                onClick={() => onSelect({ kind: 'member', id: member.id })}
                onDragOver={memberDragOver}
                onDrop={(event) => memberDrop(event, member.id)}
                draggable
                onDragStart={(event) => dragStart(event, { kind: 'member', id: member.id })}
                role="button"
                tabIndex={0}
                onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') onSelect({ kind: 'member', id: member.id }) }}
                title="点击编辑成员；拖动排序或换组"
              >
                <div className="dto-node-head">
                  <span className="dto-node-title">{member.name || '未命名成员'}</span>
                  {nodeRuntime?.running ? <span className="dto-node-running" title="运行中" /> : null}
                  {statusBadge(nodeRuntime?.status)}
                </div>
                <div className="dto-node-role">{member.role || '（职责待补充）'}</div>
                <div className="dto-node-meta">
                  <span className="dto-node-model" title={meta}>模型：{meta}</span>
                  {isInherited && !nodeRuntime ? <span className="dto-badge">继承</span> : null}
                </div>
              </div>
            )
          }))}
        </div>
      </div>
    </div>
  )
}
