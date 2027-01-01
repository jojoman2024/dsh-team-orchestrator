import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  applyPreset,
  confirmSessionTeamSync,
  deletePreset,
  duplicatePreset,
  freezeSessionTeam,
  generatePrompt,
  getModels,
  getState,
  overrideModel,
  previewSessionTeamSync,
  saveDraft,
  saveSessionTeam,
  saveSessionTeamAs,
  setTeamSettings,
} from './api'
import { clearIntent, setLive, useStore } from './store'
import { memberState } from './memberState'
import type {
  EditorState,
  Intent,
  Member,
  ModelGroup,
  ModelInfo,
  ModelRef,
  Preset,
  RuntimeView,
  SelectedNode,
  SessionTeamInfo,
  PendingSessionMember,
  StateResponse,
} from './types'
import { MindMap } from './MindMap'
import { Inspector } from './Inspector'
import { ModelPicker } from './ModelPicker'
import { CSS } from './styles'
import { lineDiff } from './diff'

interface PickerRequest {
  title: string
  exclude?: Set<string>
  onPick: (ref: ModelRef, label: string) => void
}

interface PromptSyncState {
  proposedPrompt: string
  promptMode: 'auto' | 'manual'
  changes: any[]
  mode: 'generated' | 'llm'
}

interface ToastState {
  id: number
  message: string
  kind: 'info' | 'success' | 'error'
}

interface SessionSyncPreviewState {
  pending: PendingSessionMember[]
  members: Array<{ id: string; name: string; dispatchName: string; role?: string }>
  changes: any[]
  proposedPrompt: string
  basePrompt?: string
  promptMode: 'auto' | 'manual'
  mode: 'generated' | 'llm' | 'none'
  promptChanged: boolean
  promptPending: boolean
  updatedAt: number
  confirmOnly?: boolean
  error?: string
  canRegenerate?: boolean
}

interface FreezeDialogState {
  kind: 'confirm' | 'conflict'
  presetId: string
  presetName: string
  currentRevision: number | null
  sessionRevision: number | null
  error?: string
}

interface SaveAsDialogState {
  name: string
  busy: boolean
  error: string
}

function sessionPresetFromBinding(binding: any): Preset {
  return {
    schemaVersion: binding?.schemaVersion ?? 1,
    id: binding?.presetId ?? 'session-team',
    name: binding?.name ?? '',
    description: binding?.description ?? '',
    groups: clone(binding?.groups ?? []),
    members: clone(binding?.members ?? []).map((member: any) => ({ role: '', deliverables: '', boundaries: '', ...member })),
    rootFallback: clone(binding?.rootFallback ?? []),
    prompt: binding?.prompt ?? '',
    promptMode: binding?.promptMode === 'manual' ? 'manual' : 'auto',
    revision: binding?.revision ?? 1,
    updatedAt: binding?.updatedAt,
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function localId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`
}

function uniqueMemberName(existing: Member[], base = '新成员'): string {
  const names = new Set(existing.map((member) => member.name))
  if (!names.has(base)) return base
  let index = 2
  while (names.has(`${base} ${index}`)) index += 1
  return `${base} ${index}`
}

function changeSummary(change: any): string {
  switch (change?.kind) {
    case 'changed':
      return `修改 ${change.target}`
    case 'group-added':
      return `新增分组「${change.target}」`
    case 'group-removed':
      return `删除分组「${change.target}」`
    case 'group-renamed':
      return `分组改名「${change.before}」→「${change.after}」`
    case 'group-order-changed':
      return '分组顺序调整'
    case 'member-added':
      return `新增成员「${change.member?.name ?? change.target}」`
    case 'member-removed':
      return `删除成员「${change.member?.name ?? change.target}」`
    case 'member-renamed':
      return `成员改名「${change.before}」→「${change.after}」`
    case 'member-moved':
      return `成员「${change.target}」换分组：${change.before || '（无）'} → ${change.after || '（无）'}`
    case 'member-order-changed':
      return '成员顺序调整'
    default:
      return `${change?.kind ?? '变更'}：${change?.target ?? ''}`
  }
}

function BrandMark() {
  return (
    <svg width="19" height="19" viewBox="0 0 36 36" fill="none" aria-hidden="true">
      <circle cx="18" cy="8" r="4" fill="currentColor" />
      <circle cx="10" cy="24" r="4" fill="currentColor" opacity="0.72" />
      <circle cx="26" cy="24" r="4" fill="currentColor" opacity="0.72" />
      <path d="M18 12v5M18 17l-6 4M18 17l6 4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" opacity="0.65" />
    </svg>
  )
}

function statusDot(status: string | undefined) {
  return <span className={`dto-status-dot ${status ?? ''}`} aria-hidden="true" />
}

function statusText(status: string | undefined) {
  if (status === 'fallback') return '降级'
  if (status === 'pinned') return '固定'
  if (status === 'primary') return '首选'
  return ''
}

function PromptDiffModal(props: {
  state: PromptSyncState
  before: string
  saving: boolean
  onCancel: () => void
  onAccept: () => void
}) {
  const { state, before, saving, onCancel, onAccept } = props
  const lines = useMemo(() => lineDiff(before, state.proposedPrompt), [before, state.proposedPrompt])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !saving) onCancel() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onCancel, saving])
  return (
    <div className="dto-modal-backdrop">
      <div className="dto-modal dto-modal-wide" role="dialog" aria-modal="true" aria-label="提示词同步预览">
        <div className="dto-modal-head">
          <div className="dto-modal-title">提示词同步预览</div>
          <span className="dto-badge">{state.mode === 'llm' ? '读取现有提示词后增量修改' : '按最新编排自动生成'}</span>
        </div>
        <div className="dto-modal-body">
          <div className="dto-hint" style={{ marginBottom: 10 }}>
            {state.mode === 'llm'
              ? '已读取你当前的手写提示词，只针对本次节点/职责差异做了修改，其余手写内容保留。确认后才会写入并保存。'
              : '团队配置有改动，已按当前编排重新生成提示词。确认后才会写入并保存；如果你之前手改过提示词，可取消并到“团队提示词”里手动调整。'}
          </div>
          {state.changes.length > 0 ? (
            <ul className="dto-change-list">
              {state.changes.map((change, index) => <li key={index}>{changeSummary(change)}</li>)}
            </ul>
          ) : null}
          <div className="dto-diff-box" aria-label="提示词差异">
            {lines.map((line, index) => (
              <div key={index} className={`dto-diff-line dto-diff-${line.type}`}>
                {line.type === 'add' ? '+ ' : line.type === 'del' ? '− ' : '  '}{line.text}
              </div>
            ))}
          </div>
        </div>
        <div className="dto-modal-foot">
          <span className="dto-hint">还没保存；只有点击“应用并保存”才会生效。</span>
          <button type="button" className="dto-btn" onClick={onCancel} disabled={saving}>取消</button>
          <button type="button" className="dto-btn dto-btn-primary" onClick={onAccept} disabled={saving}>{saving ? '保存中…' : '应用并保存'}</button>
        </div>
      </div>
    </div>
  )
}

export function App({ sessionId }: { sessionId: string }) {
  const store = useStore()
  const intent = store.intents[sessionId] ?? null
  const live = store.live[sessionId] ?? null

  const [data, setData] = useState<StateResponse | null>(null)
  const dataRef = useRef<StateResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [models, setModels] = useState<ModelGroup[]>([])
  const [modelsLoading, setModelsLoading] = useState(true)
  const [modelsError, setModelsError] = useState<string | null>(null)
  const [editor, setEditor] = useState<EditorState | null>(null)
  const editorRef = useRef<EditorState | null>(null)
  editorRef.current = editor
  dataRef.current = data
  const [saving, setSaving] = useState(false)
  const [applyingId, setApplyingId] = useState<string | null>(null)
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null)
  const [picker, setPicker] = useState<PickerRequest | null>(null)
  const [promptSync, setPromptSync] = useState<PromptSyncState | null>(null)
  const [promptFailure, setPromptFailure] = useState<{ error: string; changes: any[] } | null>(null)
  const [reapplyInfo, setReapplyInfo] = useState<{ presetId: string; name: string } | null>(null)
  const [settingBusy, setSettingBusy] = useState(false)
  const [autoFollowPending, setAutoFollowPending] = useState<boolean | null>(null)
  const [syncPreview, setSyncPreview] = useState<SessionSyncPreviewState | null>(null)
  const [syncRegenerating, setSyncRegenerating] = useState(false)
  const [freezeDialog, setFreezeDialog] = useState<FreezeDialogState | null>(null)
  const [freezeBusy, setFreezeBusy] = useState(false)
  const [saveAsDialog, setSaveAsDialog] = useState<SaveAsDialogState | null>(null)
  const [toast, setToast] = useState<ToastState | null>(null)
  const toastIdRef = useRef(0)
  const lastIntentRef = useRef<string | null>(null)

  const showToast = useCallback((message: string, kind: ToastState['kind'] = 'info') => {
    setToast({ id: ++toastIdRef.current, message, kind })
  }, [])

  useEffect(() => {
    if (!toast) return undefined
    const timer = window.setTimeout(() => {
      setToast((current) => (current?.id === toast.id ? null : current))
    }, toast.kind === 'error' ? 5200 : 3200)
    return () => window.clearTimeout(timer)
  }, [toast])

  const refreshState = useCallback(async (): Promise<StateResponse | null> => {
    const response = await getState(sessionId)
    if (response.ok) {
      setData(response)
      dataRef.current = response
      setLoadError(null)
      setLive(sessionId, {
        runtime: response.runtime ?? null,
        session: response.session ?? null,
        active: response.active ?? null,
        sessionTeam: response.sessionTeam ?? null,
      })
      return response
    }
    setLoadError(response.error || '读取团队数据失败')
    return null
  }, [sessionId])

  const loadModels = useCallback(async (refresh = false) => {
    setModelsLoading(true)
    const response = await getModels(refresh)
    if (response.ok) {
      setModels(Array.isArray(response.groups) ? response.groups : [])
      setModelsError(null)
    } else {
      setModelsError(response.error || '读取模型列表失败')
    }
    setModelsLoading(false)
  }, [])

  useEffect(() => {
    let alive = true
    setLoading(true)
    Promise.all([refreshState(), loadModels(false)]).finally(() => {
      if (alive) setLoading(false)
    })
    return () => { alive = false }
  }, [sessionId, refreshState, loadModels])

  // `/inbox` is polled every second and now carries a compact active binding.
  // Merge it into `data.active` so teams activated via `/team-use` or the
  // apply_preset tool show up without remounting this keepMounted sidebar tab.
  useEffect(() => {
    if (!live || !Object.prototype.hasOwnProperty.call(live, 'active')) return
    const current = dataRef.current
    if (!current) return
    const prev = current.active ?? null
    const next = live.active ?? null
    const same = (prev?.presetId ?? null) === (next?.presetId ?? null)
      && (prev?.revision ?? null) === (next?.revision ?? null)
      && (prev?.name ?? null) === (next?.name ?? null)
      && (prev?.activatedAt ?? null) === (next?.activatedAt ?? null)
      && (prev?.updatedAt ?? null) === (next?.updatedAt ?? null)
      && Boolean(prev?.presetDeleted) === Boolean(next?.presetDeleted)
    if (same) return
    const updated: StateResponse = { ...current, active: next }
    dataRef.current = updated
    setData(updated)
  }, [live, data])

  const modelIndex = useMemo(() => {
    const map = new Map<string, { model: ModelInfo; groupName: string }>()
    for (const group of models) {
      for (const model of group.models) {
        map.set(`${model.provider}/${model.id}`, { model, groupName: group.name })
      }
    }
    return map
  }, [models])

  const modelLabel = useCallback((ref: ModelRef | null | undefined): string => {
    if (!ref) return '—'
    const info = modelIndex.get(`${ref.provider}/${ref.model}`)
    let label = info ? `${info.model.providerName || info.groupName} / ${info.model.name}` : `${ref.provider}/${ref.model}`
    if (ref.reasoningEffort) {
      const effort = info?.model.efforts.find((candidate) => candidate.id === ref.reasoningEffort)
      label += ` · ${effort?.name ?? ref.reasoningEffort}`
    }
    return label
  }, [modelIndex])

  const runtime: RuntimeView | null = live?.runtime ?? data?.runtime ?? null
  const sessionInfo = live?.session ?? data?.session ?? null
  const busy = Boolean(sessionInfo?.busy)
  const rootModel: ModelRef | null = sessionInfo?.rootModel ?? runtime?.root?.currentModel ?? null
  const active = data?.active ?? null
  const presets = data?.presets ?? []
  const activePreset = active ? presets.find((preset) => preset.id === active.presetId) ?? null : null
  const sessionTeam: SessionTeamInfo | null = live?.sessionTeam ?? data?.sessionTeam ?? null
  // Keep the checkbox optimistic while the settings request and its poll land;
  // an in-flight (older) /inbox response must not flip it back mid-toggle.
  const autoFollow = autoFollowPending ?? Boolean(sessionTeam?.autoFollow)

  useEffect(() => {
    if (autoFollowPending === null) return undefined
    if (sessionTeam?.autoFollow === autoFollowPending) {
      setAutoFollowPending(null)
      return undefined
    }
    const timer = window.setTimeout(() => setAutoFollowPending(null), 5000)
    return () => window.clearTimeout(timer)
  }, [sessionTeam, autoFollowPending])

  function openEditor(
    preset: Preset,
    isNew: boolean,
    focusName = false,
    options: { dirty?: boolean; origin?: 'model-edit'; scope?: 'preset' | 'session'; sessionUpdatedAt?: number } = {},
  ) {
    setEditor({
      baseline: clone(preset),
      draft: clone(preset),
      isNew,
      tab: 'map',
      selected: null,
      dirty: options.dirty ?? isNew,
      focusName,
      ...(options.origin ? { origin: options.origin } : {}),
      ...(options.scope ? { scope: options.scope } : {}),
      ...(options.sessionUpdatedAt !== undefined ? { sessionUpdatedAt: options.sessionUpdatedAt } : {}),
    })
    setPromptSync(null)
    setPromptFailure(null)
    setReapplyInfo(null)
  }

  const openPresetById = useCallback(async (presetId: string, focusName = false) => {
    let preset = dataRef.current?.presets?.find((candidate) => candidate.id === presetId)
    if (!preset) {
      const response = await refreshState()
      preset = response?.presets?.find((candidate) => candidate.id === presetId)
    }
    if (!preset) {
      showToast('找不到这个团队预设，可能已被删除。', 'error')
      return
    }
    openEditor(preset, false, focusName)
  }, [refreshState, showToast])

  const openSessionEditor = useCallback(async () => {
    const response = await refreshState()
    const current = response?.active
    if (!current) {
      showToast('当前会话还没有启用团队预设，无法编辑会话团队。', 'error')
      return
    }
    openEditor(sessionPresetFromBinding(current), false, false, { scope: 'session', sessionUpdatedAt: current.updatedAt })
  }, [refreshState, showToast])

  async function handleIntent(current: Intent) {
    if (current.view === 'home') {
      setEditor(null)
      setPromptSync(null)
      setPromptFailure(null)
      setReapplyInfo(null)
      return
    }
    if (current.view === 'draft' && current.draft) {
      openEditor(current.draft, true, false)
      showToast('已打开团队草稿；调整并保存后才会进入团队库。')
      return
    }
    if (current.view === 'edit-draft' && current.draft) {
      openEditor(current.draft, false, false, { dirty: true, origin: 'model-edit' })
      showToast('已打开模型修改后的团队草稿，核对后点击保存生效。')
      return
    }
    if (current.view === 'preset' && current.presetId) {
      let preset = dataRef.current?.presets?.find((candidate) => candidate.id === current.presetId)
      if (!preset) {
        const response = await getState(sessionId)
        if (response.ok) {
          setData(response)
          dataRef.current = response
          preset = response.presets?.find((candidate) => candidate.id === current.presetId)
        }
      }
      if (preset) openEditor(preset, false, false)
      else showToast('找不到要打开的团队预设。', 'error')
    }
  }

  useEffect(() => {
    if (!intent || loading || !data) return
    if (lastIntentRef.current === intent.id) return
    lastIntentRef.current = intent.id
    const current = intent
    void handleIntent(current).finally(() => clearIntent(sessionId, current.id))
  }, [intent, loading, data, sessionId])

  function mutateDraft(mutate: (draft: Preset) => void) {
    setEditor((current) => {
      if (!current) return current
      const draft = clone(current.draft)
      mutate(draft)
      return { ...current, draft, dirty: true }
    })
  }

  function setSelected(selected: SelectedNode) {
    setEditor((current) => (current ? { ...current, selected } : current))
  }

  function setTab(tab: 'map' | 'prompt') {
    setEditor((current) => (current ? { ...current, tab } : current))
  }

  function openModelPicker(request: PickerRequest) {
    if (models.length === 0 && !modelsLoading) void loadModels(false)
    setPicker(request)
  }

  function addGroup() {
    const id = localId('g')
    mutateDraft((draft) => {
      draft.groups.push({ id, title: `分组 ${draft.groups.length + 1}` })
    })
    setSelected({ kind: 'group', id })
  }

  function addMember(groupId?: string) {
    if (!editor) return
    let chosenGroup = groupId
    if (!chosenGroup && editor.selected?.kind === 'group') chosenGroup = editor.selected.id
    if (!chosenGroup && editor.selected?.kind === 'member') {
      chosenGroup = editor.draft.members.find((member) => member.id === editor.selected?.id)?.groupId
    }
    if (!chosenGroup) chosenGroup = editor.draft.groups[0]?.id
    if (!chosenGroup) {
      showToast('请先添加一个分组。', 'error')
      return
    }
    const id = localId('m')
    mutateDraft((draft) => {
      draft.members.push({
        id,
        name: uniqueMemberName(draft.members),
        groupId: chosenGroup,
        role: '',
        deliverables: '',
        boundaries: '',
        models: [],
      })
    })
    setSelected({ kind: 'member', id })
  }

  function onMemberDrop(draggedId: string, targetId: string) {
    mutateDraft((draft) => {
      const dragged = draft.members.find((member) => member.id === draggedId)
      const target = draft.members.find((member) => member.id === targetId)
      if (!dragged || !target || dragged.id === target.id) return
      const targetGroup = target.groupId
      const without = draft.members.filter((member) => member.id !== dragged.id)
      const targetIndex = without.findIndex((member) => member.id === target.id)
      dragged.groupId = targetGroup
      without.splice(targetIndex, 0, dragged)
      draft.members = without
    })
  }

  function onGroupDrop(draggedId: string, targetId: string) {
    mutateDraft((draft) => {
      const dragged = draft.groups.find((group) => group.id === draggedId)
      if (!dragged || draggedId === targetId) return
      const without = draft.groups.filter((group) => group.id !== draggedId)
      const targetIndex = without.findIndex((group) => group.id === targetId)
      if (targetIndex < 0) return
      without.splice(targetIndex, 0, dragged)
      draft.groups = without
    })
  }

  function onMemberToGroup(memberId: string, groupId: string) {
    mutateDraft((draft) => {
      const member = draft.members.find((candidate) => candidate.id === memberId)
      if (!member || member.groupId === groupId) return
      if (!draft.groups.some((group) => group.id === groupId)) return
      member.groupId = groupId
      draft.members = [...draft.members.filter((candidate) => candidate.id !== memberId), member]
    })
  }

  async function handleOverride(nodeKey: string, action: 'pin' | 'restore', model?: ModelRef) {
    const response = await overrideModel(sessionId, nodeKey, action, model)
    if (response.ok) {
      showToast(action === 'pin' ? '已固定模型（仅当前会话）' : '已恢复首选模型（仅当前会话）', 'success')
      await refreshState()
    } else {
      showToast(response.error || '模型操作失败', 'error')
    }
  }

  function openPinPicker(nodeKey: string, title: string) {
    openModelPicker({
      title,
      onPick: (ref) => { void handleOverride(nodeKey, 'pin', ref) },
    })
  }

  async function handleApply(preset: Preset) {
    if (busy) {
      showToast('当前会话有任务进行中，请等结束后再应用团队。', 'error')
      return
    }
    setApplyingId(preset.id)
    try {
      const response = await applyPreset(sessionId, preset.id)
      if (response.ok) {
        showToast(`已启用团队「${preset.name}」；下一条任务会按该团队执行。`, 'success')
        await refreshState()
      } else {
        showToast(response.error || '应用团队失败', 'error')
      }
    } finally {
      setApplyingId(null)
    }
  }

  async function handleDuplicate(preset: Preset) {
    setDuplicatingId(preset.id)
    try {
      const response = await duplicatePreset(preset.id)
      if (response.ok) {
        showToast(`已复制为「${response.preset?.name ?? '副本'}」`, 'success')
        await refreshState()
      } else {
        showToast(response.error || '复制失败', 'error')
      }
    } finally {
      setDuplicatingId(null)
    }
  }

  async function handleDelete(preset: Preset) {
    const inUse = active?.presetId === preset.id
    const message = inUse
      ? `删除团队预设「${preset.name}」？当前已启用它的会话会保留启用的快照，直到你切换团队；删除后不能再从团队库重新应用。`
      : `删除团队预设「${preset.name}」？此操作不可恢复。`
    if (!window.confirm(message)) return
    const response = await deletePreset(preset.id)
    if (response.ok) {
      showToast('团队预设已删除', 'success')
      await refreshState()
    } else {
      showToast(response.error || '删除失败', 'error')
    }
  }

  async function finishSavedPreset(saved: Preset) {
    setEditor((current) => {
      if (!current) return current
      return {
        ...current,
        baseline: clone(saved),
        draft: clone(saved),
        isNew: false,
        dirty: false,
        focusName: false,
      }
    })
    showToast('团队预设已保存', 'success')
    const hadActive = dataRef.current?.active?.presetId === saved.id
    const response = await refreshState()
    if (hadActive && response?.active?.presetId === saved.id) {
      setReapplyInfo({ presetId: saved.id, name: saved.name })
    }
  }

  async function finishSavedSessionTeam(binding: any) {
    const saved = sessionPresetFromBinding(binding)
    setEditor((current) => {
      if (!current) return current
      return {
        ...current,
        baseline: clone(saved),
        draft: clone(saved),
        isNew: false,
        dirty: false,
        focusName: false,
        sessionUpdatedAt: binding?.updatedAt,
      }
    })
    showToast('会话团队已保存（仅本会话生效，不改全局预设）', 'success')
    await refreshState()
  }

  async function performSave(draft: Preset, promptConfirmed: boolean) {
    const current = editorRef.current
    if (!current) return
    const response = current.scope === 'session'
      ? await saveSessionTeam({
        sessionId,
        previous: current.baseline,
        draft,
        promptConfirmed,
        expectedUpdatedAt: current.sessionUpdatedAt,
      })
      : await saveDraft({
        sessionId,
        previous: current.baseline,
        draft,
        promptConfirmed,
      })
    if (response.ok && response.needsPromptSync) {
      setPromptSync({
        proposedPrompt: response.proposedPrompt,
        promptMode: response.promptMode,
        changes: Array.isArray(response.changes) ? response.changes : [],
        mode: response.mode === 'llm' ? 'llm' : 'generated',
      })
      return
    }
    if (response.ok) {
      if (current.scope === 'session') await finishSavedSessionTeam(response.active)
      else if (response.preset) await finishSavedPreset(response.preset)
      return
    }
    if (response.code === 'STALE_SESSION_TEAM') {
      showToast(response.error || '会话团队在编辑期间发生了变化，请返回首页刷新后重试。', 'error')
      await refreshState()
      return
    }
    if (response.code === 'PROMPT_SYNC_UNSAFE' || response.code === 'PROMPT_SYNC_FAILED') {
      setPromptFailure({
        error: response.error || '提示词未能自动同步',
        changes: Array.isArray(response.changes) ? response.changes : [],
      })
      return
    }
    showToast(response.error || '保存失败', 'error')
  }

  async function handleSaveClick() {
    const current = editorRef.current
    if (!current || saving) return
    if (!current.draft.name.trim()) {
      showToast('请先给团队起个名字。', 'error')
      return
    }
    setSaving(true)
    try {
      await performSave(current.draft, false)
    } finally {
      setSaving(false)
    }
  }

  async function handleAcceptPromptSync() {
    const current = editorRef.current
    const proposal = promptSync
    if (!current || !proposal) return
    setPromptSync(null)
    setSaving(true)
    const updated: Preset = { ...current.draft, prompt: proposal.proposedPrompt, promptMode: proposal.promptMode }
    setEditor((prev) => (prev ? { ...prev, draft: updated, dirty: true } : prev))
    try {
      await performSave(updated, true)
    } finally {
      setSaving(false)
    }
  }

  async function handleRegenerateAndSave() {
    const current = editorRef.current
    if (!current || saving) return
    setPromptFailure(null)
    setSaving(true)
    try {
      const generated = await generatePrompt(current.draft, sessionId)
      if (!generated.ok) {
        showToast(generated.error || '重新生成提示词失败，请先补全缺失字段。', 'error')
        setEditor((prev) => (prev ? { ...prev, tab: 'map' } : prev))
        return
      }
      const updated: Preset = { ...current.draft, prompt: generated.prompt, promptMode: 'auto' }
      setEditor((prev) => (prev ? { ...prev, draft: updated, dirty: true } : prev))
      await performSave(updated, false)
    } finally {
      setSaving(false)
    }
  }

  async function handleResetPrompt() {
    const current = editorRef.current
    if (!current || saving) return
    if (!window.confirm('按当前编排重新生成提示词？这会在保存后覆盖你手改的提示词。')) return
    const generated = await generatePrompt(current.draft, sessionId)
    if (!generated.ok) {
      showToast(generated.error || '重新生成失败：请先补全团队名称、分组和成员。', 'error')
      return
    }
    setEditor((prev) => (prev ? { ...prev, draft: { ...prev.draft, prompt: generated.prompt, promptMode: 'auto' }, dirty: true } : prev))
    showToast('已按当前编排重新生成提示词；保存后生效。', 'success')
  }

  async function handleReapply() {
    const info = reapplyInfo
    if (!info) return
    setReapplyInfo(null)
    if (busy) {
      showToast('当前会话有任务进行中，稍后可在团队库中对该预设点击“重新应用”。', 'error')
      return
    }
    const response = await applyPreset(sessionId, info.presetId)
    if (response.ok) {
      showToast(`已把「${info.name}」的最新版本重新应用到当前会话。`, 'success')
      await refreshState()
    } else {
      showToast(response.error || '重新应用失败', 'error')
    }
  }

  async function handleToggleAutoFollow(next: boolean) {
    if (settingBusy) return
    setAutoFollowPending(next)
    setSettingBusy(true)
    try {
      const response = await setTeamSettings({ sessionId, autoFollowSessionTeam: next })
      if (response.ok) {
        showToast(next ? '已开启：会话内新建的 continuable 子代理会自动加入会话团队并同步提示词。' : '已关闭：新增成员会以提示条提醒，由你确认后再同步。', 'success')
        await refreshState()
      } else {
        setAutoFollowPending(null)
        showToast(response.error || '切换开关失败', 'error')
      }
    } finally {
      setSettingBusy(false)
    }
  }

  async function handleOpenSessionSync() {
    try {
      const response = await previewSessionTeamSync(sessionId, false)
      if (response.ok) {
        setSyncPreview({ ...response, error: undefined, canRegenerate: false })
        return
      }
      if (response.code === 'PROMPT_SYNC_UNSAFE' || response.code === 'PROMPT_SYNC_FAILED') {
        setSyncPreview({
          pending: [], members: [], changes: Array.isArray(response.changes) ? response.changes : [],
          proposedPrompt: '', promptMode: 'manual', mode: 'llm', promptChanged: false, promptPending: true,
          updatedAt: 0, error: response.error || '提示词未能自动同步', canRegenerate: true,
        })
        return
      }
      showToast(response.error || '读取会话团队变化失败', 'error')
      await refreshState()
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  async function handleRegenerateSessionSync() {
    if (syncRegenerating) return
    setSyncRegenerating(true)
    try {
      const response = await previewSessionTeamSync(sessionId, true)
      if (response.ok) setSyncPreview({ ...response, error: undefined, canRegenerate: false })
      else showToast(response.error || '重新生成提示词失败', 'error')
    } finally {
      setSyncRegenerating(false)
    }
  }

  async function handleConfirmSessionSync() {
    const preview = syncPreview
    if (!preview || preview.error || saving) return
    setSaving(true)
    try {
      const response = await confirmSessionTeamSync({
        sessionId,
        pending: preview.pending.map((row) => row.dispatchName),
        prompt: preview.proposedPrompt,
        promptMode: preview.promptMode,
        expectedUpdatedAt: preview.updatedAt,
      })
      if (response.ok) {
        setSyncPreview(null)
        showToast('已同步到当前会话团队（不改全局预设）', 'success')
        await refreshState()
        return
      }
      if (response.code === 'STALE_SESSION_TEAM') {
        setSyncPreview(null)
        showToast(response.error || '会话团队已发生变化，请重新查看差异。', 'error')
        await refreshState()
        return
      }
      setSyncPreview({ ...preview, error: response.error || '同步失败', canRegenerate: true })
    } finally {
      setSaving(false)
    }
  }

  function handleFreezeClick() {
    const currentActive = dataRef.current?.active
    if (!currentActive) return
    const preset = (dataRef.current?.presets ?? []).find((candidate: Preset) => candidate.id === currentActive.presetId) ?? null
    if (!preset) {
      setFreezeDialog({
        kind: 'conflict', presetId: currentActive.presetId, presetName: currentActive.name,
        currentRevision: null, sessionRevision: currentActive.revision ?? null,
        error: '当前会话绑定的全局预设已被删除，只能另存为新预设。',
      })
      return
    }
    if (Number(preset.revision) !== Number(currentActive.revision)) {
      setFreezeDialog({
        kind: 'conflict', presetId: preset.id, presetName: preset.name,
        currentRevision: preset.revision, sessionRevision: currentActive.revision ?? null,
      })
      return
    }
    setFreezeDialog({
      kind: 'confirm', presetId: preset.id, presetName: preset.name,
      currentRevision: preset.revision, sessionRevision: currentActive.revision ?? null,
    })
  }

  async function submitFreeze(force: boolean) {
    const dialog = freezeDialog
    if (!dialog || freezeBusy) return
    if (dialog.kind === 'conflict' && dialog.currentRevision === null) {
      openSaveAsDialog()
      return
    }
    setFreezeBusy(true)
    try {
      const response = await freezeSessionTeam({ sessionId, expectedPresetRevision: dialog.currentRevision ?? undefined, force })
      if (response.ok) {
        setFreezeDialog(null)
        showToast(`已把会话团队固化回预设「${response.preset?.name ?? dialog.presetName}」（rev ${response.preset?.revision ?? '?'}）`, 'success')
        await refreshState()
        return
      }
      if (response.code === 'PRESET_CHANGED' || response.code === 'PRESET_CONFLICT') {
        setFreezeDialog({
          kind: 'conflict', presetId: dialog.presetId, presetName: response.currentName ?? dialog.presetName,
          currentRevision: response.currentRevision ?? dialog.currentRevision,
          sessionRevision: response.sessionRevision ?? dialog.sessionRevision,
        })
        return
      }
      if (response.code === 'PRESET_DELETED') {
        setFreezeDialog({
          kind: 'conflict', presetId: dialog.presetId, presetName: dialog.presetName,
          currentRevision: null, sessionRevision: dialog.sessionRevision, error: response.error,
        })
        return
      }
      setFreezeDialog((current) => (current ? { ...current, error: response.error || '固化失败' } : current))
    } finally {
      setFreezeBusy(false)
    }
  }

  function openSaveAsDialog() {
    const currentActive = dataRef.current?.active
    if (!currentActive) return
    setFreezeDialog(null)
    setSaveAsDialog({ name: `${currentActive.name}（会话版）`, busy: false, error: '' })
  }

  async function submitSaveAs() {
    const dialog = saveAsDialog
    if (!dialog || dialog.busy) return
    const name = dialog.name.trim()
    if (!name) {
      setSaveAsDialog({ ...dialog, error: '请输入新预设名称。' })
      return
    }
    setSaveAsDialog({ ...dialog, busy: true, error: '' })
    try {
      const response = await saveSessionTeamAs({ sessionId, name })
      if (response.ok) {
        setSaveAsDialog(null)
        showToast(`已另存为新预设「${response.preset?.name ?? name}」，当前会话已切换到它`, 'success')
        await refreshState()
        return
      }
      setSaveAsDialog((current) => (current ? { ...current, busy: false, error: response.error || '另存失败' } : current))
    } catch (error) {
      setSaveAsDialog((current) => (current ? { ...current, busy: false, error: error instanceof Error ? error.message : String(error) } : current))
    }
  }

  function backHome() {
    if (editor?.dirty && !window.confirm('有未保存的修改，确定返回团队库吗？')) return
    setEditor(null)
    setPromptSync(null)
    setPromptFailure(null)
    setReapplyInfo(null)
  }

  const sessionScope = editor?.scope === 'session'
  const samePresetActive = Boolean(!sessionScope && active && editor && active.presetId === editor.baseline.id)
  const activeMatchesEditor = Boolean(sessionScope
    ? active && editor && active.presetId === editor.baseline.id
    : samePresetActive && editor && active.revision === editor.baseline.revision)
  const activeRuntime = activeMatchesEditor ? runtime : null

  if (loading) {
    return (
      <div className="dto-root">
        <style>{CSS}</style>
        <div className="dto-toolbar">
          <div className="dto-toolbar-title"><BrandMark />团队编排</div>
        </div>
        <div className="dto-loading">正在读取团队库和模型列表…</div>
      </div>
    )
  }

  if (!data) {
    return (
      <div className="dto-root">
        <style>{CSS}</style>
        <div className="dto-toolbar">
          <div className="dto-toolbar-title"><BrandMark />团队编排</div>
          <div className="dto-toolbar-actions"><button type="button" className="dto-btn dto-btn-sm" onClick={() => { setLoading(true); void refreshState().finally(() => setLoading(false)) }}>重试</button></div>
        </div>
        <div className="dto-error">
          <div>{loadError || '读取团队数据失败'}</div>
          <div className="dto-hint">插件路由可能尚未就绪，请稍后重试。</div>
        </div>
      </div>
    )
  }

  return (
    <div className="dto-root">
      <style>{CSS}</style>

      {editor ? (
        <div className="dto-editor">
          <div className="dto-toolbar">
            <button type="button" className="dto-btn dto-btn-ghost dto-btn-sm" onClick={backHome}>{sessionScope ? '← 当前团队' : '← 团队库'}</button>
            <div className="dto-toolbar-title" style={{ fontSize: 13.5 }}><BrandMark />{editor.isNew ? '新建团队' : sessionScope ? '编辑会话团队' : '编辑团队'}</div>
            <div className="dto-toolbar-actions">
              {editor.dirty ? <span className="dto-badge dto-badge-warn">未保存</span> : <span className="dto-badge dto-badge-success">已保存</span>}
              {sessionScope ? <span className="dto-badge dto-badge-primary">仅当前会话</span> : activeMatchesEditor ? <span className="dto-badge dto-badge-primary">当前会话使用中</span> : null}
              <button type="button" className="dto-btn dto-btn-primary dto-btn-sm" disabled={!editor.dirty || saving} onClick={() => { void handleSaveClick() }}>
                {saving ? '处理中…' : '保存'}
              </button>
            </div>
          </div>
          <div className="dto-editor-head">
            <div className="dto-editor-row">
              <input
                className="dto-input dto-name-input"
                placeholder="团队名称（保存必填）"
                value={editor.draft.name}
                autoFocus={Boolean(editor.focusName)}
                onChange={(event) => mutateDraft((draft) => { draft.name = event.target.value })}
              />
            </div>
            <input
              className="dto-input dto-desc-input"
              placeholder="团队定位 / 适用场景（可选，用于首页展示与提示词开头）"
              value={editor.draft.description}
              onChange={(event) => mutateDraft((draft) => { draft.description = event.target.value })}
            />
            <div className="dto-tabs" role="tablist" aria-label="团队编辑视图">
              <button type="button" role="tab" aria-selected={editor.tab === 'map'} className={`dto-tab${editor.tab === 'map' ? ' dto-tab-active' : ''}`} onClick={() => setTab('map')}>脑图编排</button>
              <button type="button" role="tab" aria-selected={editor.tab === 'prompt'} className={`dto-tab${editor.tab === 'prompt' ? ' dto-tab-active' : ''}`} onClick={() => setTab('prompt')}>团队提示词</button>
            </div>
            {editor.origin === 'model-edit' && editor.dirty ? (
              <div className="dto-notice">
                这是模型按 /team-edit 生成的修改草稿，尚未保存。请核对后点击「保存」；未保存前预设库不会被改动。
              </div>
            ) : null}
            {sessionScope ? (
              <div className="dto-notice">
                正在编辑当前会话的团队编组：保存只写入本会话，不会改动全局预设「{active?.name ?? editor.draft.name}」。会话内新增/修改的成员可以在这里继续编辑；返回首页后可将最新编组「固化回预设」或「另存为新预设」。
              </div>
            ) : null}
            {samePresetActive && !activeMatchesEditor ? (
              <div className="dto-notice dto-notice-warn">
                当前会话正在使用这个预设的旧快照（rev {active?.revision}）。这里的修改尚未应用；保存后系统会询问是否重新应用到当前会话。
              </div>
            ) : null}
            {!sessionScope && !samePresetActive && active ? (
              <div className="dto-notice">
                当前会话生效团队：{active.name}（rev {active.revision}）。编辑或保存这个预设不会自动切换当前会话的团队；需要时可在团队库点击“重新应用”。
              </div>
            ) : null}
            {busy && !sessionScope ? <div className="dto-notice dto-notice-warn">当前会话有任务进行中：可以继续编辑并保存预设，但要等任务结束后才能重新应用或切换团队。</div> : null}
          </div>

          {editor.tab === 'map' ? (
            <div className="dto-editor-body">
              <MindMap
                draft={editor.draft}
                selected={editor.selected}
                runtime={activeRuntime}
                modelLabel={modelLabel}
                onSelect={setSelected}
                onAddGroup={addGroup}
                onAddMember={addMember}
                onMemberDrop={onMemberDrop}
                onGroupDrop={onGroupDrop}
                onMemberToGroup={onMemberToGroup}
              />
            </div>
          ) : (
            <div className="dto-editor-body">
              <div className="dto-prompt-panel">
                <div className="dto-prompt-head">
                  <span className={`dto-badge${editor.draft.promptMode === 'auto' ? ' dto-badge-primary' : ''}`}>
                    {editor.draft.promptMode === 'auto' ? '自动生成' : '手动编辑'}
                  </span>
                  <span className="dto-hint">
                    保存时若配置有改动，会先读取当前提示词与本次差异，只改相关处并展示差异预览；不会直接覆盖你的手写内容。
                  </span>
                  <button type="button" className="dto-btn dto-btn-sm" onClick={() => { void handleResetPrompt() }}>重置为自动生成</button>
                </div>
                {editor.dirty ? <div className="dto-notice">有未保存的改动。若改过节点/职责，保存时会弹出提示词同步预览；只改模型链或手改提示词则不需要同步。</div> : null}
                <textarea
                  className="dto-prompt-area"
                  value={editor.draft.prompt}
                  spellCheck={false}
                  onChange={(event) => mutateDraft((draft) => { draft.prompt = event.target.value; draft.promptMode = 'manual' })}
                  aria-label="团队提示词"
                />
                <div className="dto-hint">
                  提示词不包含成员模型名或优先级。它会在使用预设后、下一次请求时作为运行上下文快照追加到主会话（不改动系统提示词；旧快照留在历史中，以最新为准）；本面板始终展示当前版本。
                </div>
              </div>
            </div>
          )}

          {editor.selected ? (
            <Inspector
              draft={editor.draft}
              selected={editor.selected}
              runtime={activeRuntime}
              rootModel={rootModel}
              modelLabel={modelLabel}
              mutateDraft={mutateDraft}
              openModelPicker={openModelPicker}
              onOverride={(nodeKey, action, model) => { void handleOverride(nodeKey, action, model) }}
              onClose={() => setSelected(null)}
            />
          ) : null}
        </div>
      ) : (
        <>
          <div className="dto-toolbar">
            <div className="dto-toolbar-title"><BrandMark />团队编排</div>
            <div className="dto-toolbar-actions">
              <button type="button" className="dto-btn dto-btn-sm" onClick={() => { void refreshState(); void loadModels(false) }}>刷新</button>
            </div>
          </div>
          <div className="dto-content">
            <div className="dto-home">
              <div className="dto-hero">
                <h2>把团队职责画成脑图</h2>
                <p>每个节点是一名成员角色；分组只用于职责归类，所有成员都由当前会话主控直接分派。预设全局共享，可在这里调整模型优先级与团队提示词。</p>
              </div>

              <div className="dto-auto-follow">
                <label className="dto-switch">
                  <input
                    type="checkbox"
                    checked={autoFollow}
                    disabled={settingBusy}
                    onChange={(event) => { void handleToggleAutoFollow(event.target.checked) }}
                  />
                  <span>会话内自动显示会话实时编组</span>
                </label>
                <span className="dto-hint">
                  {autoFollow
                    ? '开启中：会话里新建的 continuable 子代理会自动加入会话团队并同步团队提示词（仅本会话，不改全局预设）。'
                    : '关闭中：会话里新建 continuable 子代理时只显示提示条；点击并确认差异后才写入会话团队与提示词。'}
                </span>
              </div>

              {active ? (
                <div>
                  <div className="dto-section-head">
                    <h3>当前会话生效团队</h3>
                    <span className="dto-hint">仅当前会话</span>
                  </div>
                  {sessionTeam && (sessionTeam.pending.length > 0 || sessionTeam.promptPending) ? (
                    <div className="dto-session-sync-bar">
                      <span>
                        {sessionTeam.promptPending
                          ? (sessionTeam.promptSyncing ? '团队提示词正在后台同步…' : `团队提示词待同步${sessionTeam.promptPendingError ? `：${sessionTeam.promptPendingError}` : ''}`)
                          : `检测到会话编组变化：新增 ${sessionTeam.pending.map((row) => row.name).join('、')}（${sessionTeam.pending.length} 名）${sessionTeam.pending.some((row) => row.confirmOnly) ? '（来自切换预设前的会话，需确认后加入）' : ''}`}
                        {sessionTeam.pending.length > 0 && sessionTeam.promptPending ? `；另有 ${sessionTeam.pending.length} 名新成员待确认` : ''}
                      </span>
                      <button type="button" className="dto-btn dto-btn-sm" onClick={() => { void handleOpenSessionSync() }}>查看并同步</button>
                    </div>
                  ) : null}
                  <div className="dto-live-card">
                    <div className="dto-live-head">
                      <span className="dto-badge dto-badge-success">生效中</span>
                      <span className="dto-live-title">{active.name}</span>
                      <span className="dto-badge">rev {active.revision}</span>
                      {sessionTeam?.dirty ? <span className="dto-badge dto-badge-warn">未固化到预设</span> : null}
                      {activePreset && activePreset.revision !== active.revision ? <span className="dto-badge" title={`全局预设已是 rev ${activePreset.revision}，当前会话快照为 rev ${active.revision}`}>会话基于旧快照</span> : null}
                      {busy ? <span className="dto-badge dto-badge-warn">任务进行中</span> : null}
                      <span className="dto-spacer" />
                      {activePreset ? <button type="button" className="dto-btn dto-btn-sm" onClick={() => { void openPresetById(active.presetId) }}>编辑预设</button> : <span className="dto-hint">预设已从团队库删除，当前仅保留快照</span>}
                    </div>
                    <div className="dto-live-body">
                      {runtime ? (
                        <>
                          <div className="dto-live-row">
                            {statusDot(runtime.root?.status)}
                            <span className="dto-live-name">主控（当前会话）</span>
                            <span className="dto-badge">{statusText(runtime.root?.status) || '主控'}</span>
                            <span className="dto-live-model" title={modelLabel(runtime.root?.currentModel)}>模型：{modelLabel(runtime.root?.currentModel)}</span>
                            <div className="dto-live-actions">
                              {runtime.root?.canRestore ? <button type="button" className="dto-btn dto-btn-sm" onClick={() => { void handleOverride('root', 'restore') }}>恢复首选</button> : null}
                              <button type="button" className="dto-btn dto-btn-sm" onClick={() => openPinPicker('root', '固定主控模型')}>{runtime.root?.pinnedModel ? '更换固定' : '固定模型'}</button>
                            </div>
                          </div>
                          {(active.members ?? []).map((member: Member) => {
                            const node = runtime.members?.[member.id]
                            const state = memberState(node)
                            return (
                              <div className="dto-live-row" key={member.id}>
                                {statusDot(node?.status)}
                                <span className="dto-live-name">{member.name}</span>
                                <span className="dto-badge">{statusText(node?.status) || '—'}</span>
                                {state?.running ? <span className="dto-badge dto-badge-success">运行中</span> : null}
                                {state && !state.created ? <span className="dto-badge">未创建</span> : null}
                                {state && state.created && !state.live ? <span className="dto-badge">已创建·空闲</span> : null}
                                {state && state.created && state.live && !state.running ? <span className="dto-badge">已创建·待命</span> : null}
                                <span className="dto-live-model" title={modelLabel(node?.currentModel)}>模型：{modelLabel(node?.currentModel)}</span>
                                <div className="dto-live-actions">
                                  {node?.canRestore ? <button type="button" className="dto-btn dto-btn-sm" onClick={() => { void handleOverride(member.id, 'restore') }}>恢复首选</button> : null}
                                  <button type="button" className="dto-btn dto-btn-sm" onClick={() => openPinPicker(member.id, `固定「${member.name}」的模型`)}>{node?.pinnedModel ? '更换固定' : '固定模型'}</button>
                                </div>
                              </div>
                            )
                          })}
                          {runtime.lastError ? <div className="dto-notice dto-notice-error" style={{ marginTop: 6 }}>{runtime.lastError}</div> : null}
                        </>
                      ) : (
                        <div className="dto-hint">尚未收到这个会话的实时路由状态；如果任务正在运行，请稍后刷新。</div>
                      )}
                    </div>
                    <div className="dto-live-footer">
                      <button type="button" className="dto-btn dto-btn-sm" onClick={() => { void openSessionEditor() }}>编辑会话团队</button>
                      <button type="button" className="dto-btn dto-btn-sm" disabled={Boolean(sessionTeam?.promptPending)} title={sessionTeam?.promptPending ? '团队提示词待同步，请先点提示条处理' : '把当前会话团队写回绑定的全局预设'} onClick={handleFreezeClick}>固化回预设</button>
                      <button type="button" className="dto-btn dto-btn-sm" disabled={Boolean(sessionTeam?.promptPending)} title={sessionTeam?.promptPending ? '团队提示词待同步，请先点提示条处理' : '用当前会话团队另存为新预设'} onClick={openSaveAsDialog}>另存为新预设</button>
                      <span className="dto-hint">会话内新增/修改只影响本会话；固化或另存才会写入团队库。</span>
                    </div>
                  </div>
                  {runtime ? <div className="dto-hint" style={{ marginTop: 6 }}>“固定模型”只影响当前会话，不改预设；会暂停该节点的自动兜底，直到手动恢复或换团队。</div> : null}
                </div>
              ) : (
                <div className="dto-notice">
                  当前会话还没有启用团队。你可以在对话里说“使用【团队名称】团队”，或使用 <code>/team-use 团队名称</code>；要让主控按预设团队执行任务，先在下方团队库里点击“应用”。
                </div>
              )}

              <div>
                <div className="dto-section-head">
                  <h3>团队库</h3>
                  <span className="dto-hint">全局可用 · 共 {presets.length} 个</span>
                </div>
                {presets.length === 0 ? (
                  <div className="dto-empty">
                    <strong>还没有保存的团队预设</strong>
                    在对话里说“我要编排团队”并描述需求，或使用 <code>/team-new 你的编排需求</code>。助手会先与你确认方案，再在右侧打开脑图面板；调整后在这里保存。
                  </div>
                ) : (
                  <div className="dto-grid">
                    {presets.map((preset) => {
                      const isActivePreset = active?.presetId === preset.id
                      const hasNewerRevision = isActivePreset && active?.revision !== preset.revision
                      const ownChains = preset.members.filter((member) => member.models.length > 0).length
                      return (
                        <div key={preset.id} className={`dto-card${isActivePreset ? ' dto-card-active' : ''}`}>
                          <div
                            className="dto-card-main"
                            role="button"
                            tabIndex={0}
                            onClick={() => openEditor(preset, false)}
                            onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') openEditor(preset, false) }}
                            title="打开编辑"
                          >
                            <div className="dto-editor-row">
                              <span className="dto-card-name">{preset.name}</span>
                              {isActivePreset ? <span className="dto-badge dto-badge-primary">当前生效</span> : null}
                              {hasNewerRevision ? <span className="dto-badge dto-badge-warn">有更新</span> : null}
                            </div>
                            <div className="dto-card-desc">{preset.description || '（未填写团队定位）'}</div>
                            <div className="dto-card-meta">
                              <span>{preset.members.length} 名成员</span>
                              <span>·</span>
                              <span>{preset.groups.length} 个分组</span>
                              <span>·</span>
                              <span>{ownChains} 个独立模型策略</span>
                              <span>·</span>
                              <span>{preset.rootFallback.length} 个主控兜底</span>
                            </div>
                          </div>
                          <div className="dto-card-actions">
                            <button type="button" className="dto-btn dto-btn-sm" disabled={busy || applyingId === preset.id} onClick={() => { void handleApply(preset) }} title={busy ? '当前会话有任务进行中，暂时不能切换团队' : '绑定当前会话并注入团队提示词'}>
                              {applyingId === preset.id ? '应用中…' : isActivePreset ? '重新应用' : '应用'}
                            </button>
                            <button type="button" className="dto-btn dto-btn-ghost dto-btn-sm" onClick={() => openEditor(preset, false, true)} title="在编辑页修改团队名称">重命名</button>
                            <button type="button" className="dto-btn dto-btn-ghost dto-btn-sm" disabled={duplicatingId === preset.id} onClick={() => { void handleDuplicate(preset) }}>{duplicatingId === preset.id ? '复制中…' : '复制'}</button>
                            <button type="button" className="dto-btn dto-btn-ghost dto-btn-sm dto-btn-danger" onClick={() => { void handleDelete(preset) }}>删除</button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
              <div className="dto-hint">
                新建或大幅调整可以在对话里让助手重新编排；保存后的预设都在这里全局可见。提示词编辑、模型优先级和兜底状态以右侧面板为准。
              </div>
            </div>
          </div>
        </>
      )}

      {syncPreview ? (
        <div className="dto-modal-backdrop">
          <div className="dto-modal dto-modal-wide" role="dialog" aria-modal="true" aria-label="同步会话团队变化">
            <div className="dto-modal-head">
              <div className="dto-modal-title">{syncPreview.error ? '提示词同步失败' : '同步会话团队变化'}</div>
              <span className="dto-badge">{syncPreview.mode === 'llm' ? '读取现有提示词后增量修改' : syncPreview.mode === 'generated' ? '按新编组自动生成' : '仅更新会话编组'}</span>
            </div>
            <div className="dto-modal-body">
              {syncPreview.error ? <div className="dto-notice dto-notice-error" style={{ marginBottom: 10 }}>{syncPreview.error}</div> : null}
              <div className="dto-hint" style={{ marginBottom: 10 }}>
                {syncPreview.error
                  ? '现有手写提示词没有被改动。可以按新编组重新生成一份提示词并同步，或取消后稍后再试。'
                  : '以下变化只写入当前会话的团队编组与提示词，不会改动全局预设。确认后才生效。'}
              </div>
              {syncPreview.members.length > 0 ? (
                <div style={{ marginBottom: 10 }}>
                  <div className="dto-hint" style={{ marginBottom: 4 }}>将加入会话团队的成员（{syncPreview.members.length}）：</div>
                  <ul className="dto-change-list">
                    {syncPreview.members.map((member) => (
                      <li key={member.id}>
                        {member.name}（<code>{member.dispatchName}</code>）{member.role ? ` — ${member.role}` : ''}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {syncPreview.changes.length > 0 ? (
                <ul className="dto-change-list">
                  {syncPreview.changes.map((change, index) => <li key={index}>{changeSummary(change)}</li>)}
                </ul>
              ) : null}
              {!syncPreview.error && (syncPreview.promptChanged || syncPreview.mode !== 'none') ? (
                <div className="dto-diff-box" aria-label="提示词差异">
                  {lineDiff(syncPreview.basePrompt ?? '', syncPreview.proposedPrompt).map((line, index) => (
                    <div key={index} className={`dto-diff-line dto-diff-${line.type}`}>
                      {line.type === 'add' ? '+ ' : line.type === 'del' ? '− ' : '  '}{line.text}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
            <div className="dto-modal-foot">
              <span className="dto-hint">只影响当前会话。</span>
              <button type="button" className="dto-btn" onClick={() => setSyncPreview(null)} disabled={saving}>取消</button>
              {syncPreview.error ? (
                <button type="button" className="dto-btn dto-btn-primary" disabled={saving || syncRegenerating} onClick={() => { void handleRegenerateSessionSync() }}>
                  {syncRegenerating ? '处理中…' : '按新编组重新生成并同步'}
                </button>
              ) : (
                <button type="button" className="dto-btn dto-btn-primary" disabled={saving} onClick={() => { void handleConfirmSessionSync() }}>
                  {saving ? '同步中…' : '确认同步'}
                </button>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {freezeDialog ? (
        <div className="dto-modal-backdrop">
          <div className="dto-modal" role="dialog" aria-modal="true" aria-label={freezeDialog.kind === 'conflict' ? '固化冲突' : '固化回预设'}>
            <div className="dto-modal-head">
              <div className="dto-modal-title">{freezeDialog.kind === 'conflict' ? '全局预设已更新' : '固化回预设？'}</div>
              <button type="button" className="dto-icon-btn" onClick={() => { if (!freezeBusy) setFreezeDialog(null) }} aria-label="关闭">✕</button>
            </div>
            <div className="dto-modal-body">
              {freezeDialog.error ? <div className="dto-notice dto-notice-error" style={{ marginBottom: 10 }}>{freezeDialog.error}</div> : null}
              {freezeDialog.kind === 'conflict' ? (
                freezeDialog.currentRevision === null ? (
                  <div className="dto-hint">{freezeDialog.error || '当前会话绑定的全局预设已被删除，只能另存为新预设。'}</div>
                ) : (
                  <div className="dto-hint">
                    当前会话基于 rev {freezeDialog.sessionRevision} 的团队快照，而全局预设「{freezeDialog.presetName}」已是 rev {freezeDialog.currentRevision}。
                    继续固化会用当前会话团队整体覆盖全局预设并生成 rev {freezeDialog.currentRevision + 1}；也可以改为另存为新预设。
                  </div>
                )
              ) : (
                <div className="dto-hint">
                  将把当前会话团队（{active?.members?.length ?? 0} 名成员）整套写回全局预设「{freezeDialog.presetName}」并生成 rev {(freezeDialog.currentRevision ?? 0) + 1}。
                  名称、描述、分组、成员、模型链、主控兜底与提示词都会以会话版本为准。
                </div>
              )}
              {sessionTeam?.pending?.length ? (
                <div className="dto-notice dto-notice-warn" style={{ marginTop: 10 }}>还有 {sessionTeam.pending.length} 名待确认成员未纳入会话团队，不会写入本次固化。</div>
              ) : null}
            </div>
            <div className="dto-modal-foot">
              {freezeDialog.kind === 'conflict' ? (
                <>
                  <button type="button" className="dto-btn" disabled={freezeBusy} onClick={openSaveAsDialog}>另存为新预设</button>
                  {freezeDialog.currentRevision !== null ? (
                    <button type="button" className="dto-btn dto-btn-primary" disabled={freezeBusy} onClick={() => { void submitFreeze(true) }}>{freezeBusy ? '处理中…' : '用会话版本覆盖'}</button>
                  ) : null}
                </>
              ) : (
                <>
                  <button type="button" className="dto-btn" disabled={freezeBusy} onClick={() => setFreezeDialog(null)}>取消</button>
                  <button type="button" className="dto-btn dto-btn-primary" disabled={freezeBusy} onClick={() => { void submitFreeze(false) }}>{freezeBusy ? '处理中…' : '确认固化'}</button>
                </>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {saveAsDialog ? (
        <div className="dto-modal-backdrop">
          <div className="dto-modal" role="dialog" aria-modal="true" aria-label="另存为新预设">
            <div className="dto-modal-head">
              <div className="dto-modal-title">另存为新预设</div>
              <button type="button" className="dto-icon-btn" onClick={() => { if (!saveAsDialog.busy) setSaveAsDialog(null) }} aria-label="关闭">✕</button>
            </div>
            <div className="dto-modal-body">
              {saveAsDialog.error ? <div className="dto-notice dto-notice-error" style={{ marginBottom: 10 }}>{saveAsDialog.error}</div> : null}
              <div className="dto-hint" style={{ marginBottom: 8 }}>
                用当前会话团队（{active?.members?.length ?? 0} 名成员；含会话内新增/修改）创建一个新的全局预设，原预设不变。创建后当前会话会切换到新预设。
              </div>
              <input
                className="dto-input"
                placeholder="新预设名称"
                value={saveAsDialog.name}
                autoFocus
                onChange={(event) => setSaveAsDialog({ ...saveAsDialog, name: event.target.value, error: '' })}
              />
              {sessionTeam?.pending?.length ? (
                <div className="dto-notice dto-notice-warn" style={{ marginTop: 10 }}>还有 {sessionTeam.pending.length} 名待确认成员未纳入会话团队，不会写入新预设。</div>
              ) : null}
            </div>
            <div className="dto-modal-foot">
              <button type="button" className="dto-btn" disabled={saveAsDialog.busy} onClick={() => setSaveAsDialog(null)}>取消</button>
              <button type="button" className="dto-btn dto-btn-primary" disabled={saveAsDialog.busy} onClick={() => { void submitSaveAs() }}>{saveAsDialog.busy ? '处理中…' : '另存并切换'}</button>
            </div>
          </div>
        </div>
      ) : null}

      {promptSync && editor ? (
        <PromptDiffModal
          state={promptSync}
          before={editor.draft.prompt}
          saving={saving}
          onCancel={() => setPromptSync(null)}
          onAccept={() => { void handleAcceptPromptSync() }}
        />
      ) : null}

      {promptFailure ? (
        <div className="dto-modal-backdrop">
          <div className="dto-modal" role="dialog" aria-modal="true" aria-label="提示词同步失败">
            <div className="dto-modal-head">
              <div className="dto-modal-title">提示词未能自动同步</div>
              <button type="button" className="dto-icon-btn" onClick={() => setPromptFailure(null)} aria-label="关闭">✕</button>
            </div>
            <div className="dto-modal-body">
              <div className="dto-notice dto-notice-error" style={{ marginBottom: 10 }}>{promptFailure.error}</div>
              <div className="dto-hint">
                现有手写内容没有被改动，预设也还没有保存。你可以先去“团队提示词”里手动修改，再重新保存；或按当前节点编排重新生成一份提示词。
              </div>
              {promptFailure.changes.length > 0 ? (
                <ul className="dto-change-list" style={{ marginTop: 10 }}>
                  {promptFailure.changes.map((change, index) => <li key={index}>{changeSummary(change)}</li>)}
                </ul>
              ) : null}
            </div>
            <div className="dto-modal-foot">
              <button type="button" className="dto-btn" onClick={() => setPromptFailure(null)}>取消</button>
              <button type="button" className="dto-btn" onClick={() => {
                setPromptFailure(null)
                setEditor((current) => (current ? { ...current, tab: 'prompt' } : current))
              }}>手动编辑</button>
              <button type="button" className="dto-btn dto-btn-primary" disabled={saving} onClick={() => { void handleRegenerateAndSave() }}>{saving ? '处理中…' : '按新编排重新生成并保存'}</button>
            </div>
          </div>
        </div>
      ) : null}

      {reapplyInfo ? (
        <div className="dto-modal-backdrop">
          <div className="dto-modal" role="dialog" aria-modal="true" aria-label="重新应用预设">
            <div className="dto-modal-head">
              <div className="dto-modal-title">重新应用到当前会话？</div>
              <button type="button" className="dto-icon-btn" onClick={() => setReapplyInfo(null)} aria-label="关闭">✕</button>
            </div>
            <div className="dto-modal-body">
              <div className="dto-hint">
                已保存团队「{reapplyInfo.name}」。当前会话正在使用这个预设的旧快照；重新应用会在下一次请求时追加新的团队提示词运行上下文（不改动系统提示词），并更新成员/根节点的模型策略。尚未开始的任务和新委派会使用新版本。
              </div>
              {busy ? <div className="dto-notice dto-notice-warn" style={{ marginTop: 10 }}>当前会话有任务进行中，暂时不能重新应用。可以先“稍后”，等任务结束后在团队库点击该预设的“重新应用”。</div> : null}
            </div>
            <div className="dto-modal-foot">
              <button type="button" className="dto-btn" onClick={() => setReapplyInfo(null)}>稍后</button>
              <button type="button" className="dto-btn dto-btn-primary" disabled={busy} onClick={() => { void handleReapply() }}>重新应用到当前会话</button>
            </div>
          </div>
        </div>
      ) : null}

      {picker ? (
        <ModelPicker
          title={picker.title}
          groups={models}
          loading={modelsLoading}
          error={modelsError}
          exclude={picker.exclude}
          onPick={(ref, label) => {
            const request = picker
            setPicker(null)
            request.onPick(ref, label)
          }}
          onClose={() => setPicker(null)}
        />
      ) : null}

      {toast ? <div className={`dto-toast ${toast.kind}`} role="status">{toast.message}</div> : null}
    </div>
  )
}
