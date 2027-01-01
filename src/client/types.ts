export interface ModelRef {
  provider: string
  model: string
  reasoningEffort?: string
}

export interface ModelInfo {
  provider: string
  providerName: string
  id: string
  name: string
  description?: string
  contextWindow?: number
  defaultMaxTokens?: number
  defaultEffort?: string
  efforts: { id: string; name: string; description?: string }[]
}

export interface ModelGroup {
  id: string
  name: string
  models: ModelInfo[]
}

export interface Group {
  id: string
  title: string
}

export interface Member {
  id: string
  name: string
  dispatchName?: string
  groupId: string
  role: string
  deliverables: string
  boundaries: string
  models: ModelRef[]
}

export interface Preset {
  schemaVersion?: number
  id: string
  name: string
  description: string
  groups: Group[]
  members: Member[]
  rootFallback: ModelRef[]
  prompt: string
  promptMode: 'auto' | 'manual'
  revision: number
  createdAt?: number
  updatedAt?: number
}

export interface NodeView {
  nodeKey: string
  name: string
  dispatchName?: string
  currentModel: ModelRef | null
  primaryModel: ModelRef | null
  pinnedModel: ModelRef | null
  fallbackIndex: number
  status: 'primary' | 'fallback' | 'pinned'
  running: boolean
  agentId: string | null
  canRestore: boolean
  /** Whether this member ever had a creation record in the parent's subagent catalog. */
  created?: boolean
  /** Whether the member's agent is currently live (resident), not just created before. */
  live?: boolean
  /** Creation timestamp from the catalog record, when available. */
  createdAt?: number | null
  /** @deprecated compatibility alias for `live`; the catalog-backed flag is `created`. */
  spawned?: boolean
  inherited?: boolean
}

export interface RuntimeView {
  presetId: string
  revision: number
  busy: boolean
  root: NodeView
  members: Record<string, NodeView>
  updatedAt: number
  lastError: string | null
}

export interface SessionInfo {
  busy: boolean
  rootModel: ModelRef | null
  hasAgent?: boolean
}

export interface PendingSessionMember {
  name: string
  dispatchName: string
  label: string
  role?: string
  childId?: string
  createdAt?: number | null
  confirmOnly?: boolean
}

export interface SessionTeamInfo {
  autoFollow: boolean
  pending: PendingSessionMember[]
  promptPending: boolean
  promptSyncing?: boolean
  promptPendingError?: string | null
  dirty: boolean
  presetDeleted?: boolean
  presetRevision?: number | null
  sessionRevision?: number | null
  confirmExtrasBefore?: number
}

export interface StateResponse {
  ok: boolean
  sessionId: string
  presets?: Preset[]
  active?: any | null
  runtime?: RuntimeView | null
  sessionTeam?: SessionTeamInfo | null
  session?: SessionInfo
  error?: string
  code?: string
}

/** Compact preset metadata used by the `/team-use` preset picker. */
export interface PresetChoice {
  id: string
  name: string
  description: string
  memberCount: number
  revision?: number
  updatedAt?: number
}

export interface LiveInfo {
  runtime: RuntimeView | null
  session: SessionInfo | null
  /** Compact active binding from the 1s `/inbox` poll (no full prompt). */
  active?: any | null
  /** Session-team follow state from the 1s `/inbox` poll. */
  sessionTeam?: SessionTeamInfo | null
}

export type SelectedNode =
  | { kind: 'root' }
  | { kind: 'group'; id: string }
  | { kind: 'member'; id: string }
  | null

export interface EditorState {
  baseline: Preset
  draft: Preset
  isNew: boolean
  tab: 'map' | 'prompt'
  selected: SelectedNode
  dirty: boolean
  focusName?: boolean
  /** `model-edit` = an unsaved /team-edit draft produced by the model. */
  origin?: 'model-edit'
  /** `session` = editing the current Session's team binding only (never the global preset). */
  scope?: 'preset' | 'session'
  /** Binding token when the Session editor was opened; rejects stale saves. */
  sessionUpdatedAt?: number
}

export interface Intent {
  id: string
  view: 'home' | 'draft' | 'preset' | 'edit-draft'
  draft?: Preset
  presetId?: string
  createdAt?: number
}
