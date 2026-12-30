import type { Member, ModelRef, NodeView, Preset, RuntimeView, SelectedNode } from './types'
import { memberState } from './memberState'

interface PickerRequest {
  title: string
  exclude?: Set<string>
  onPick: (ref: ModelRef, label: string) => void
}

interface Props {
  draft: Preset
  selected: Exclude<SelectedNode, null>
  runtime: RuntimeView | null
  rootModel: ModelRef | null
  modelLabel: (ref: ModelRef | null | undefined) => string
  mutateDraft: (mutate: (draft: Preset) => void) => void
  openModelPicker: (request: PickerRequest) => void
  onOverride: (nodeKey: string, action: 'pin' | 'restore', model?: ModelRef) => void
  onClose: () => void
}

function modelKey(ref: ModelRef): string {
  return `${ref.provider}/${ref.model}`
}

function statusBadge(status: string | undefined) {
  if (status === 'fallback') return <span className="dto-badge dto-badge-warn">自动降级</span>
  if (status === 'pinned') return <span className="dto-badge dto-badge-primary">已固定</span>
  if (status === 'primary') return <span className="dto-badge dto-badge-success">首选</span>
  return null
}

interface ChainProps {
  chain: ModelRef[]
  emptyText: string
  addTitle: string
  modelLabel: (ref: ModelRef | null | undefined) => string
  onChange: (next: ModelRef[]) => void
  openModelPicker: (request: PickerRequest) => void
}

function ChainEditor(props: ChainProps) {
  const { chain, emptyText, addTitle, modelLabel, onChange, openModelPicker } = props
  return (
    <div className="dto-chain">
      {chain.length === 0 ? <div className="dto-chain-empty">{emptyText}</div> : null}
      {chain.map((ref, index) => (
        <div className="dto-chain-item" key={`${modelKey(ref)}-${ref.reasoningEffort ?? ''}`}>
          <span className="dto-chain-index">{index + 1}</span>
          <button
            type="button"
            className="dto-chain-label dto-chain-pick"
            title="点击重新选择这个模型"
            aria-label={`${index === 0 ? '首选模型' : `第 ${index + 1} 优先级`}：${modelLabel(ref)}，点击重新选择模型`}
            onClick={() => openModelPicker({
              title: index === 0 ? '更换首选模型' : `更换第 ${index + 1} 优先级模型`,
              // Keep the clicked entry selectable (so its thinking effort can
              // be changed) and exclude only models used at other positions.
              exclude: new Set(chain.filter((_, candidate) => candidate !== index).map(modelKey)),
              onPick: (next) => onChange(chain.map((candidate, candidateIndex) => (candidateIndex === index ? next : candidate))),
            })}
          >
            {modelLabel(ref)}
            <small>{index === 0 ? '首选模型' : `第 ${index + 1} 优先级`}{ref.reasoningEffort ? ` · 思考强度 ${ref.reasoningEffort}` : ' · 模型默认思考强度'} · 点击更换</small>
          </button>
          <span className="dto-chain-actions">
            <button type="button" className="dto-icon-btn" title="上移" disabled={index === 0} onClick={() => {
              const next = [...chain]
              ;[next[index - 1], next[index]] = [next[index], next[index - 1]]
              onChange(next)
            }}>↑</button>
            <button type="button" className="dto-icon-btn" title="下移" disabled={index === chain.length - 1} onClick={() => {
              const next = [...chain]
              ;[next[index], next[index + 1]] = [next[index + 1], next[index]]
              onChange(next)
            }}>↓</button>
            <button type="button" className="dto-icon-btn" title="移除" onClick={() => onChange(chain.filter((_, candidate) => candidate !== index))}>✕</button>
          </span>
        </div>
      ))}
      <div className="dto-chain-add">
        <button
          type="button"
          className="dto-btn dto-btn-sm"
          onClick={() => openModelPicker({
            title: addTitle,
            exclude: new Set(chain.map(modelKey)),
            onPick: (ref) => onChange([...chain, ref]),
          })}
        >
          ＋ 添加模型
        </button>
      </div>
    </div>
  )
}

function LiveBox(props: {
  nodeKey: string
  node: NodeView | undefined
  modelLabel: (ref: ModelRef | null | undefined) => string
  openModelPicker: (request: PickerRequest) => void
  onOverride: (nodeKey: string, action: 'pin' | 'restore', model?: ModelRef) => void
}) {
  const { nodeKey, node, modelLabel, openModelPicker, onOverride } = props
  if (!node) return null
  const state = memberState(node)
  return (
    <div className="dto-live-box">
      <div className="dto-live-box-title">
        当前会话实时状态 {statusBadge(node.status)}
        {node.running ? <span className="dto-badge dto-badge-success">运行中</span> : null}
        {nodeKey !== 'root' && state && !state.created ? <span className="dto-badge">尚未创建</span> : null}
        {nodeKey !== 'root' && state && state.created && !state.live ? <span className="dto-badge">已创建·空闲</span> : null}
        {nodeKey !== 'root' && state && state.created && state.live && !state.running ? <span className="dto-badge">已创建·待命</span> : null}
      </div>
      <div className="dto-live-box-row"><span className="dto-hint">当前模型：</span>{modelLabel(node.currentModel)}</div>
      <div className="dto-live-box-row"><span className="dto-hint">首选模型：</span>{modelLabel(node.primaryModel)}</div>
      {node.pinnedModel ? <div className="dto-live-box-row"><span className="dto-hint">固定模型：</span>{modelLabel(node.pinnedModel)}</div> : null}
      <div className="dto-live-box-actions">
        {node.canRestore ? (
          <button type="button" className="dto-btn dto-btn-sm" onClick={() => onOverride(nodeKey, 'restore')}>恢复首选</button>
        ) : null}
        <button
          type="button"
          className="dto-btn dto-btn-sm"
          onClick={() => openModelPicker({
            title: nodeKey === 'root' ? '固定主控模型' : '固定这个成员的模型',
            onPick: (ref) => onOverride(nodeKey, 'pin', ref),
          })}
        >
          {node.pinnedModel ? '更换固定模型…' : '固定模型…'}
        </button>
      </div>
      <div className="dto-hint" style={{ marginTop: 6 }}>临时干预只影响当前会话，不改预设；固定会暂停该节点的自动兜底，直到手动解除或切换团队。</div>
    </div>
  )
}

export function Inspector(props: Props) {
  const { draft, selected, runtime, rootModel, modelLabel, mutateDraft, openModelPicker, onOverride, onClose } = props
  const group = selected.kind === 'group' ? draft.groups.find((candidate) => candidate.id === selected.id) : undefined
  const member = selected.kind === 'member' ? draft.members.find((candidate) => candidate.id === selected.id) : undefined
  const memberNode = member ? runtime?.members?.[member.id] : undefined
  const rootNode = runtime?.root

  function patchMember(mutate: (member: Member) => void) {
    if (!member) return
    mutateDraft((current) => {
      const target = current.members.find((candidate) => candidate.id === member.id)
      if (target) mutate(target)
    })
  }

  function moveMember(dir: -1 | 1) {
    if (!member) return
    mutateDraft((current) => {
      const groupMembers = current.members.filter((candidate) => candidate.groupId === member.groupId)
      const localIndex = groupMembers.findIndex((candidate) => candidate.id === member.id)
      const other = groupMembers[localIndex + dir]
      if (!other) return
      const indexA = current.members.findIndex((candidate) => candidate.id === member.id)
      const indexB = current.members.findIndex((candidate) => candidate.id === other.id)
      ;[current.members[indexA], current.members[indexB]] = [current.members[indexB], current.members[indexA]]
    })
  }

  function removeMember() {
    if (!member) return
    if (draft.members.length <= 1) {
      window.alert('团队至少需要保留一名成员。')
      return
    }
    if (!window.confirm(`删除成员「${member.name}」？此操作会在保存后生效。`)) return
    mutateDraft((current) => {
      current.members = current.members.filter((candidate) => candidate.id !== member.id)
    })
    onClose()
  }

  function removeGroup() {
    if (!group) return
    if (draft.groups.length <= 1) {
      window.alert('团队至少需要保留一个分组。')
      return
    }
    const affected = draft.members.filter((candidate) => candidate.groupId === group.id).length
    const message = affected > 0
      ? `删除分组「${group.title}」？其中的 ${affected} 名成员会移动到其他分组，保存后生效。`
      : `删除分组「${group.title}」？保存后生效。`
    if (!window.confirm(message)) return
    mutateDraft((current) => {
      const other = current.groups.find((candidate) => candidate.id !== group.id)
      if (!other) return
      for (const candidate of current.members) {
        if (candidate.groupId === group.id) candidate.groupId = other.id
      }
      current.groups = current.groups.filter((candidate) => candidate.id !== group.id)
    })
    onClose()
  }

  function moveGroup(dir: -1 | 1) {
    if (!group) return
    mutateDraft((current) => {
      const index = current.groups.findIndex((candidate) => candidate.id === group.id)
      const target = index + dir
      if (target < 0 || target >= current.groups.length) return
      ;[current.groups[index], current.groups[target]] = [current.groups[target], current.groups[index]]
    })
  }

  return (
    <div className="dto-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="dto-modal" role="dialog" aria-modal="true" aria-label="节点编辑">
        <div className="dto-modal-head">
          <div className="dto-modal-title">
            {selected.kind === 'root' ? '主控（根节点）' : selected.kind === 'group' ? '职责分组' : '成员设置'}
          </div>
          <button type="button" className="dto-icon-btn" onClick={onClose} aria-label="关闭">✕</button>
        </div>
        <div className="dto-modal-body">
          {selected.kind === 'root' ? (
            <div className="dto-inspector">
              <div className="dto-notice" style={{ marginBottom: 12 }}>
                根节点的首选模型始终是当前会话在输入框里选择的模型；预设只负责给它安排兜底模型链。模型切换由宿主侧完成，不会写进团队提示词。
              </div>
              <div className="dto-field">
                <label>当前会话模型</label>
                <div style={{ fontSize: 12.5 }}>{rootModel ? modelLabel(rootModel) : '未检测到在线主模型（由输入框决定）'}</div>
                <span className="dto-hint">下一轮用户请求会重新从输入框当前模型开始。</span>
              </div>
              {runtime && rootNode ? (
                <LiveBox nodeKey="root" node={rootNode} modelLabel={modelLabel} openModelPicker={openModelPicker} onOverride={onOverride} />
              ) : null}
              <div className="dto-field">
                <label>根节点兜底模型链（按优先级）</label>
                <ChainEditor
                  chain={draft.rootFallback}
                  emptyText="未配置兜底模型：主控的模型遇到额度或容量故障时会直接失败。"
                  addTitle="添加根节点兜底模型"
                  modelLabel={modelLabel}
                  onChange={(next) => mutateDraft((current) => { current.rootFallback = next })}
                  openModelPicker={openModelPicker}
                />
                <span className="dto-hint">仅当当前模型触发限额、额度耗尽、模型不可用/过载，或重试后仍被限流时，才按顺序顺延。</span>
              </div>
            </div>
          ) : null}

          {selected.kind === 'group' && group ? (
            <div className="dto-inspector">
              <div className="dto-notice" style={{ marginBottom: 12 }}>
                分组标题只用于脑图归类和团队提示词中的职责分组；它不算成员、不能配置模型，也不产生上下级分派关系。
              </div>
              <div className="dto-field">
                <label htmlFor="dto-group-title">分组标题</label>
                <input
                  id="dto-group-title"
                  className="dto-input"
                  value={group.title}
                  placeholder="例如：研发、评审"
                  onChange={(event) => {
                    const value = event.target.value
                    mutateDraft((current) => {
                      const target = current.groups.find((candidate) => candidate.id === group.id)
                      if (target) target.title = value
                    })
                  }}
                />
              </div>
              <div className="dto-field">
                <label>这个分组中的成员</label>
                <div className="dto-hint">
                  {draft.members.filter((candidate) => candidate.groupId === group.id).map((candidate) => candidate.name || '未命名成员').join('、') || '暂无成员'}
                </div>
              </div>
              <div className="dto-editor-row">
                <button type="button" className="dto-btn dto-btn-sm" onClick={() => moveGroup(-1)}>↑ 上移分组</button>
                <button type="button" className="dto-btn dto-btn-sm" onClick={() => moveGroup(1)}>↓ 下移分组</button>
                <span className="dto-spacer" />
                <button type="button" className="dto-btn dto-btn-sm dto-btn-danger" onClick={removeGroup}>删除分组</button>
              </div>
            </div>
          ) : null}

          {selected.kind === 'member' && member ? (
            <div className="dto-inspector">
              {runtime && memberNode ? (
                <LiveBox nodeKey={member.id} node={memberNode} modelLabel={modelLabel} openModelPicker={openModelPicker} onOverride={onOverride} />
              ) : null}
              <div className="dto-inspector-grid">
                <div className="dto-field">
                  <label htmlFor="dto-member-name">名称</label>
                  <input
                    id="dto-member-name"
                    className="dto-input"
                    value={member.name}
                    placeholder="例如：后端开发"
                    onChange={(event) => patchMember((target) => { target.name = event.target.value })}
                  />
                </div>
                <div className="dto-field">
                  <label htmlFor="dto-member-group">职责分组</label>
                  <select
                    id="dto-member-group"
                    className="dto-select"
                    value={member.groupId}
                    onChange={(event) => patchMember((target) => { target.groupId = event.target.value })}
                  >
                    {draft.groups.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.title}</option>)}
                  </select>
                </div>
              </div>
              <div className="dto-hint" style={{ marginBottom: 10 }}>
                派发名：{member.dispatchName ? <code>{member.dispatchName}</code> : '保存时自动生成'}。主控会用这个名称创建原生成员；派发名不是成员之间的上下级关系。
              </div>
              <div className="dto-field">
                <label htmlFor="dto-member-role">职责说明</label>
                <textarea
                  id="dto-member-role"
                  className="dto-textarea"
                  value={member.role}
                  placeholder="这个成员负责什么、对什么结果负责。"
                  onChange={(event) => patchMember((target) => { target.role = event.target.value })}
                />
              </div>
              <div className="dto-field">
                <label htmlFor="dto-member-deliverables">交付物与完成标准</label>
                <textarea
                  id="dto-member-deliverables"
                  className="dto-textarea"
                  value={member.deliverables}
                  placeholder="可留空：主控会结合具体任务补充，并写进委派。"
                  onChange={(event) => patchMember((target) => { target.deliverables = event.target.value })}
                />
              </div>
              <div className="dto-field">
                <label htmlFor="dto-member-boundaries">工作边界 / 禁止事项</label>
                <textarea
                  id="dto-member-boundaries"
                  className="dto-textarea"
                  value={member.boundaries}
                  placeholder="可留空：主控会结合具体任务补充，并写进委派。"
                  onChange={(event) => patchMember((target) => { target.boundaries = event.target.value })}
                />
              </div>
              <div className="dto-field">
                <label>模型优先级链（独立策略）</label>
                <ChainEditor
                  chain={member.models}
                  emptyText="不配置模型时，继承主控的完整策略：当前会话模型 + 根节点兜底链。"
                  addTitle={`为「${member.name || '成员'}」添加模型`}
                  modelLabel={modelLabel}
                  onChange={(next) => patchMember((target) => { target.models = next })}
                  openModelPicker={openModelPicker}
                />
                <span className="dto-hint">成员模型按链顺序兜底；不写进团队提示词。根节点策略变化时，未配置独立链的成员会跟随主控。</span>
              </div>
              <div className="dto-editor-row">
                <button type="button" className="dto-btn dto-btn-sm" onClick={() => moveMember(-1)}>↑ 上移</button>
                <button type="button" className="dto-btn dto-btn-sm" onClick={() => moveMember(1)}>↓ 下移</button>
                <span className="dto-spacer" />
                <button type="button" className="dto-btn dto-btn-sm dto-btn-danger" onClick={removeMember}>删除成员</button>
              </div>
            </div>
          ) : null}
        </div>
        <div className="dto-modal-foot">
          <span className="dto-hint">改动先保存在编辑草稿中，点击保存后生效。</span>
          <button type="button" className="dto-btn dto-btn-primary" onClick={onClose}>完成</button>
        </div>
      </div>
    </div>
  )
}
