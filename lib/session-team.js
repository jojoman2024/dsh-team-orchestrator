/**
 * Session-scoped team composition.
 *
 * A Session binding starts as a snapshot of a global preset. During the
 * Session, the Lead may create additional continuable native subagents (for
 * example `member-4` or `member-2b`). This service follows those durable
 * `subagent/catalog` facts and materializes them as Session-only members,
 * keeps the Session team prompt in sync, and finally lets the user freeze the
 * Session team back into a preset or save it as a new preset.
 *
 * Nothing in this module edits the global preset library unless the caller
 * explicitly asks for freeze/save-as.
 */
import {
  PROMPT_MODE,
  describePromptChanges,
  generatePrompt,
  normalizePreset,
} from './model.js'
import { planPromptSync } from './prompt-sync.js'

const EXTRA_GROUP_ID = 'g_session_extra'
const EXTRA_GROUP_TITLE = '会话新增'
const PROMPT_LIMIT = 120_000

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function asText(value) {
  return typeof value === 'string' ? value : ''
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

function domainError(code, message, details = {}) {
  const error = new Error(message)
  error.name = 'DomainError'
  error.code = code
  Object.assign(error, details)
  return error
}

function contentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((part) => (typeof part === 'string' ? part : asText(part?.text))).join('\n')
}

function firstLine(text) {
  return asText(text).split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? ''
}

/** Name/role defaults for a session-added member, derived from its catalog label. */
function splitLabel(label, dispatchName) {
  const raw = asText(label).trim() || dispatchName
  const matched = raw.match(/^(.+?)[：:]\s*(.+)$/su)
  let name = matched ? matched[1].trim() : ''
  if (!name || name.length > 60) name = dispatchName
  return { name: name.slice(0, 60), role: raw.slice(0, 2000) }
}

function uniqueMemberName(name, usedNames, dispatchName) {
  const used = usedNames
  let candidate = name
  if (used.has(candidate.toLocaleLowerCase())) {
    candidate = `${name}（${dispatchName}）`.slice(0, 60)
  }
  let index = 2
  while (used.has(candidate.toLocaleLowerCase())) {
    candidate = `${dispatchName}-${index}`.slice(0, 60)
    index += 1
  }
  return candidate
}

/** Editable, normalized-looking shape of a Session team (binding) for diffing. */
export function sessionTeamDraft(binding) {
  return {
    id: binding?.presetId ?? 'session-team',
    revision: binding?.revision ?? 1,
    name: asText(binding?.name),
    description: asText(binding?.description),
    groups: Array.isArray(binding?.groups) ? binding.groups.map((group) => ({ id: group.id, title: group.title })) : [],
    members: Array.isArray(binding?.members)
      ? binding.members.map((member) => ({
        id: member.id,
        name: member.name,
        dispatchName: member.dispatchName,
        groupId: member.groupId,
        role: asText(member.role),
        deliverables: asText(member.deliverables),
        boundaries: asText(member.boundaries),
        models: Array.isArray(member.models)
          ? member.models.map((ref) => ({ provider: ref.provider, model: ref.model, ...(ref.reasoningEffort ? { reasoningEffort: ref.reasoningEffort } : {}) }))
          : [],
      }))
      : [],
    rootFallback: Array.isArray(binding?.rootFallback)
      ? binding.rootFallback.map((ref) => ({ provider: ref.provider, model: ref.model, ...(ref.reasoningEffort ? { reasoningEffort: ref.reasoningEffort } : {}) }))
      : [],
    prompt: asText(binding?.prompt),
    promptMode: binding?.promptMode === PROMPT_MODE.manual ? PROMPT_MODE.manual : PROMPT_MODE.auto,
  }
}

function normalizedTeam(team) {
  const normalized = normalizePreset({
    ...team,
    prompt: asText(team?.prompt) || '（空）',
    promptMode: team?.promptMode === PROMPT_MODE.manual ? PROMPT_MODE.manual : PROMPT_MODE.auto,
  })
  return {
    name: normalized.name,
    description: normalized.description,
    groups: normalized.groups,
    members: normalized.members,
    rootFallback: normalized.rootFallback,
    prompt: normalized.prompt,
    promptMode: normalized.promptMode,
  }
}

function sameTeam(left, right) {
  return JSON.stringify(normalizedTeam(left)) === JSON.stringify(normalizedTeam(right))
}

/** True when the first team prompt snapshot was injected by runtime context. */
function isTeamPromptContext(content, markers) {
  const text = contentText(content)
  return markers.some((marker) => marker && text.includes(marker))
}

export class SessionTeamService {
  constructor({ ctx, store, runtime, mergePrompt, log }) {
    this.ctx = ctx
    this.store = store
    this.runtime = runtime
    this.mergePrompt = mergePrompt
    this.log = typeof log === 'function' ? log : () => {}
    this.queue = new Map()
    this.mergeJobs = new Map()
    this.migrations = new Map()
    this.modelCache = new Map()
  }

  /* ----------------------------- plumbing ---------------------------- */

  enqueue(sessionId, task) {
    const previous = this.queue.get(sessionId) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(task)
    this.queue.set(sessionId, next.catch(() => {}))
    return next
  }

  /** Wait for queued work and in-flight background prompt merges (used by tests). */
  async wait(sessionId) {
    for (let round = 0; round < 60; round += 1) {
      const queued = this.queue.get(sessionId)
      if (queued) await queued.catch(() => {})
      const merge = this.mergeJobs.get(sessionId)
      if (merge) {
        await merge.catch(() => {})
        continue
      }
      if (this.queue.get(sessionId) !== queued) continue
      break
    }
  }

  sessionQuery() {
    try {
      if (typeof this.ctx.get === 'function') return this.ctx.get('sessionQuery')
      return this.ctx.sessionQuery
    } catch {
      return undefined
    }
  }

  async readSessionEvents(sessionId) {
    const query = this.sessionQuery()
    if (!query || typeof query.observeSession !== 'function') return null
    let observation
    try {
      observation = await query.observeSession(sessionId)
    } catch {
      return null
    }
    try {
      return Array.isArray(observation?.events) ? observation.events : null
    } finally {
      try {
        if (typeof observation?.[Symbol.dispose] === 'function') observation[Symbol.dispose]()
        else if (typeof observation?.dispose === 'function') observation.dispose()
      } catch {
        /* ignore */
      }
    }
  }

  /* --------------------------- catalog facts -------------------------- */

  async catalogChildren(rootSessionId) {
    try {
      const entries = await this.ctx.subagents.listDescendants(String(rootSessionId))
      return (Array.isArray(entries) ? entries : []).filter((entry) => entry
        && entry.kind === 'child'
        && entry.depth === 1
        && String(entry.parentId) === String(rootSessionId)
        && entry.mode === 'continuable'
        && (entry.name ?? entry.path))
    } catch {
      return []
    }
  }

  /** Last model actually used by a child session (live agent first, log otherwise). */
  async resolveChildModel(childId) {
    let live
    try {
      live = this.ctx.agents?.get?.(childId)
    } catch {
      live = undefined
    }
    if (live) {
      try {
        const current = live.model?.current?.()
        if (current?.provider && current?.model) {
          return { provider: current.provider, model: current.model, ...(current.reasoningEffort ? { reasoningEffort: current.reasoningEffort } : {}) }
        }
      } catch {
        /* fall through to the durable log */
      }
    }
    if (this.modelCache.has(childId)) return this.modelCache.get(childId)
    let resolved = null
    const events = await this.readSessionEvents(childId)
    if (Array.isArray(events)) {
      let lastSelection = null
      let lastEffort = null
      let lastHeader = null
      for (const event of events) {
        if (!event || typeof event !== 'object') continue
        if (event.type === 'model/selection' && event.data?.provider && event.data?.model) {
          lastSelection = event.data
          if (event.data.reasoningEffort) lastEffort = event.data
        } else if (event.type === 'request/header' && event.data?.header?.config?.provider && event.data?.header?.config?.model) {
          lastHeader = event.data.header.config
        }
      }
      const base = lastSelection ?? lastHeader
      if (base?.provider && base?.model) {
        let effort = base.reasoningEffort ?? null
        if (!effort && lastEffort && lastEffort.provider === base.provider && lastEffort.model === base.model) effort = lastEffort.reasoningEffort
        if (!effort && lastHeader && lastHeader.provider === base.provider && lastHeader.model === base.model && lastHeader.reasoningEffort) effort = lastHeader.reasoningEffort
        resolved = { provider: base.provider, model: base.model, ...(effort ? { reasoningEffort: effort } : {}) }
      }
    }
    this.modelCache.set(childId, resolved)
    return resolved
  }

  /**
   * Migrate older bindings in place: add missing static member fields from the
   * bound preset (older snapshots only kept routing fields) and derive the
   * Session's first team-binding time from its runtime-context history.
   */
  async ensureMigrated(sessionId) {
    const id = String(sessionId)
    const inFlight = this.migrations.get(id)
    if (inFlight) {
      await inFlight.catch(() => {})
      return this.store.getBinding(id)
    }
    const job = this.migrate(id)
    this.migrations.set(id, job)
    try {
      return await job
    } finally {
      this.migrations.delete(id)
    }
  }

  async migrate(sessionId) {
    const binding = this.store.getBinding(sessionId)
    if (!binding) return null
    const needsSince = !Number.isSafeInteger(binding.sessionTeamSince)
    const needsHydrate = (binding.members ?? []).some((member) => typeof member?.role !== 'string'
      || typeof member?.deliverables !== 'string'
      || typeof member?.boundaries !== 'string')
    const needsDefaults = !Array.isArray(binding.sessionAdded)
      || !Array.isArray(binding.ignoredSessionMembers)
      || typeof binding.updatedAt !== 'number'
      || typeof binding.promptPending !== 'boolean'
      || !Number.isSafeInteger(binding.confirmExtrasBefore)
    if (!needsSince && !needsHydrate && !needsDefaults) return binding
    const preset = binding.presetId ? this.store.getPreset(binding.presetId) : undefined
    const since = needsSince ? await this.deriveFirstBoundAt(sessionId, binding) : binding.sessionTeamSince
    return this.store.updateBinding(sessionId, (next) => {
      if (!Number.isSafeInteger(next.sessionTeamSince)) next.sessionTeamSince = since
      if (!Array.isArray(next.sessionAdded)) next.sessionAdded = []
      if (!Array.isArray(next.ignoredSessionMembers)) next.ignoredSessionMembers = []
      if (!Number.isSafeInteger(next.confirmExtrasBefore)) next.confirmExtrasBefore = 0
      if (typeof next.updatedAt !== 'number') next.updatedAt = next.activatedAt ?? Date.now()
      if (typeof next.promptPending !== 'boolean') next.promptPending = false
      if (next.promptPendingBase === undefined) next.promptPendingBase = null
      if (next.promptPendingError === undefined) next.promptPendingError = null
      for (const member of next.members ?? []) {
        if (typeof member.role !== 'string') member.role = ''
        if (typeof member.deliverables !== 'string') member.deliverables = ''
        if (typeof member.boundaries !== 'string') member.boundaries = ''
        if (preset && (!member.role || !member.deliverables || !member.boundaries)) {
          const source = preset.members.find((candidate) => candidate.id === member.id)
            ?? preset.members.find((candidate) => candidate.dispatchName === member.dispatchName)
          if (source) {
            if (!member.role) member.role = source.role ?? ''
            if (!member.deliverables) member.deliverables = source.deliverables ?? ''
            if (!member.boundaries) member.boundaries = source.boundaries ?? ''
          }
        }
      }
      return next
    })
  }

  async deriveFirstBoundAt(sessionId, binding) {
    const events = await this.readSessionEvents(sessionId)
    if (Array.isArray(events)) {
      const markers = ['# 团队预设', binding?.name ? `团队预设：${binding.name}` : '', firstLine(binding?.prompt)]
      for (const event of events) {
        if (!event || event.type !== 'user/message' || event.data?.source?.kind !== 'runtime-context') continue
        if (isTeamPromptContext(event.data?.content, markers)) {
          return Number.isFinite(event.time) ? event.time : (binding.activatedAt ?? 0)
        }
      }
      // No team prompt observed: the current binding is most likely the first.
      return Number.isFinite(binding?.activatedAt) ? binding.activatedAt : 0
    }
    // Could not read history: do not drop any already-created subagent.
    return 0
  }

  /** Catalog children created after the Session's first team binding that are not in the team. */
  async detectPending(sessionId, binding) {
    const entries = await this.catalogChildren(sessionId)
    const since = Number.isSafeInteger(binding.sessionTeamSince) ? binding.sessionTeamSince : 0
    const known = new Set((binding.members ?? []).map((member) => member.dispatchName))
    const ignoredEntries = binding.ignoredSessionMembers ?? []
    const usedNames = new Set((binding.members ?? []).map((member) => String(member.name).toLocaleLowerCase()))
    const confirmBefore = Number.isSafeInteger(binding.confirmExtrasBefore) ? binding.confirmExtrasBefore : 0
    const pending = []
    for (const entry of entries) {
      const dispatchName = String(entry.name ?? entry.path ?? '').split('/').pop()
      if (!dispatchName || known.has(dispatchName)) continue
      const ignored = ignoredEntries.find((candidate) => String(candidate.dispatchName) === dispatchName)
      // An ignored auto member stays hidden only while it is the same child.
      // A brand-new subagent created later with that name is a new member
      // (a removed preset member without a known child matches by name).
      if (ignored) {
        const ignoredChild = ignored.childId ? String(ignored.childId) : null
        if (!ignoredChild || ignoredChild === String(entry.id)) continue
      }
      const createdAt = Number.isFinite(entry.createdAt) ? entry.createdAt : 0
      if (since > 0 && createdAt > 0 && createdAt < since) continue
      const label = asText(entry.label)
      const parsed = splitLabel(label, dispatchName)
      const name = usedNames.has(parsed.name.toLocaleLowerCase())
        ? uniqueMemberName(parsed.name, usedNames, dispatchName)
        : parsed.name
      usedNames.add(name.toLocaleLowerCase())
      pending.push({
        dispatchName,
        name,
        label,
        role: parsed.role,
        childId: String(entry.id),
        createdAt: createdAt || null,
        mode: entry.mode,
        // Extras that predate a switch to a different preset need explicit confirmation.
        confirmOnly: confirmBefore > 0 && createdAt > 0 && createdAt < confirmBefore,
      })
    }
    return pending
  }

  /** Build Session-only member objects (and any needed group) for pending catalog rows. */
  async buildPendingMembers(sessionId, binding, pending) {
    const groups = (binding.groups ?? []).map((group) => ({ id: group.id, title: group.title }))
    const members = (binding.members ?? []).map((member) => ({ ...member }))
    const usedNames = new Set(members.map((member) => String(member.name).toLocaleLowerCase()))
    const usedIds = new Set(members.map((member) => member.id))
    const usedDispatch = new Set(members.map((member) => member.dispatchName))
    let group = groups.find((candidate) => candidate.id === EXTRA_GROUP_ID)
    if (!group) {
      group = { id: EXTRA_GROUP_ID, title: EXTRA_GROUP_TITLE }
      groups.push(group)
    }
    const added = []
    const meta = []
    for (const row of pending) {
      const memberId = `sm_${row.childId}`
      if (usedDispatch.has(row.dispatchName) || usedIds.has(memberId)) continue
      const name = usedNames.has(row.name.toLocaleLowerCase())
        ? uniqueMemberName(row.name, usedNames, row.dispatchName)
        : row.name
      const model = await this.resolveChildModel(row.childId)
      const member = {
        id: memberId,
        name,
        dispatchName: row.dispatchName,
        groupId: group.id,
        role: row.role || row.label || `${row.name}（会话内新增成员）`,
        deliverables: '',
        boundaries: '',
        models: model ? [model] : [],
      }
      usedNames.add(name.toLocaleLowerCase())
      usedIds.add(member.id)
      usedDispatch.add(row.dispatchName)
      added.push(member)
      meta.push({ dispatchName: row.dispatchName, childId: row.childId, memberId, createdAt: row.createdAt ?? null, auto: true })
    }
    return { members: added, meta, groups }
  }

  /* --------------------------- state & views -------------------------- */

  async sessionState(sessionId) {
    const id = String(sessionId)
    const settings = this.store.getSettings()
    const binding = await this.ensureMigrated(id)
    if (!binding) {
      return {
        autoFollow: settings.autoFollowSessionTeam,
        pending: [],
        promptPending: false,
        promptSyncing: false,
        promptPendingError: null,
        dirty: false,
        presetDeleted: false,
        presetRevision: null,
        sessionRevision: null,
        confirmExtrasBefore: 0,
      }
    }
    const pending = await this.detectPending(id, binding)
    const preset = binding.presetId ? this.store.getPreset(binding.presetId) : undefined
    const dirty = preset ? !sameTeam(sessionTeamDraft(binding), preset) : true
    return {
      autoFollow: settings.autoFollowSessionTeam,
      pending: pending.map((row) => ({
        name: row.name,
        dispatchName: row.dispatchName,
        label: row.label,
        role: row.role,
        childId: row.childId,
        createdAt: row.createdAt,
        confirmOnly: row.confirmOnly,
      })),
      promptPending: binding.promptPending === true,
      promptSyncing: this.mergeJobs.has(id),
      promptPendingError: typeof binding.promptPendingError === 'string' ? binding.promptPendingError : null,
      dirty,
      presetDeleted: !preset,
      presetRevision: preset?.revision ?? null,
      sessionRevision: binding.revision ?? null,
      confirmExtrasBefore: binding.confirmExtrasBefore ?? 0,
    }
  }

  /* ------------------------- automatic following ---------------------- */

  /** Called by /state, /inbox, /settings and catalog events. Fast unless switch is ON. */
  async syncSession(sessionId) {
    const id = String(sessionId)
    const binding = await this.ensureMigrated(id)
    if (!binding) return
    if (!this.store.getSettings().autoFollowSessionTeam) return
    await this.enqueue(id, async () => {
      try {
        await this.syncAuto(id)
      } catch (error) {
        this.log('warn', '[team-orchestrator] session-team auto sync:', errorText(error))
      }
    })
  }

  async syncAuto(sessionId) {
    let binding = this.store.getBinding(sessionId)
    if (!binding) return
    if (!this.store.getSettings().autoFollowSessionTeam) return
    const pending = await this.detectPending(sessionId, binding)
    const autoEligible = pending.filter((row) => !row.confirmOnly)
    const previousTeam = binding.promptPending && binding.promptPendingBase ? binding.promptPendingBase : sessionTeamDraft(binding)
    let addedAny = false
    if (autoEligible.length > 0) {
      const built = await this.buildPendingMembers(sessionId, binding, autoEligible)
      if (built.members.length > 0) {
        const before = binding
        binding = this.store.updateBinding(sessionId, (next) => {
          if (!Array.isArray(next.groups)) next.groups = []
          if (!Array.isArray(next.members)) next.members = []
          if (!Array.isArray(next.sessionAdded)) next.sessionAdded = []
          for (const group of built.groups) if (!next.groups.some((entry) => entry.id === group.id)) next.groups.push(group)
          for (const member of built.members) if (!next.members.some((entry) => entry.id === member.id || entry.dispatchName === member.dispatchName)) next.members.push(member)
          for (const meta of built.meta) if (!next.sessionAdded.some((entry) => entry.memberId === meta.memberId)) next.sessionAdded.push(meta)
          if (!next.promptPending) {
            next.promptPending = true
            next.promptPendingBase = clone(before.promptPending && before.promptPendingBase ? before.promptPendingBase : previousTeam)
            next.promptPendingError = null
          }
          return next
        })
        addedAny = true
        this.runtime.syncSessionMembers(sessionId)
      }
    }
    if (!addedAny && !binding.promptPending) return
    if (!addedAny && binding.promptPending && binding.promptPendingError) return
    if (this.mergeJobs.has(sessionId)) return
    const baseTeam = binding.promptPendingBase ?? previousTeam
    const draftTeam = sessionTeamDraft(binding)
    const plan = planPromptSync(baseTeam, draftTeam)
    if (plan.action === 'regenerate') {
      binding = this.store.updateBinding(sessionId, (next) => {
        next.prompt = plan.prompt
        next.promptMode = PROMPT_MODE.auto
        next.promptPending = false
        next.promptPendingBase = null
        next.promptPendingError = null
        return next
      })
      this.runtime.syncSessionMembers(sessionId)
      return
    }
    if (plan.action === 'merge') {
      binding = this.store.updateBinding(sessionId, (next) => {
        next.promptPending = true
        next.promptPendingBase = clone(baseTeam)
        next.promptPendingError = null
        return next
      })
      this.scheduleMerge(sessionId, plan)
      return
    }
    if (binding.promptPending) {
      this.store.updateBinding(sessionId, (next) => {
        next.promptPending = false
        next.promptPendingBase = null
        next.promptPendingError = null
        return next
      })
    }
  }

  scheduleMerge(sessionId, plan) {
    if (this.mergeJobs.has(sessionId)) return
    const job = (async () => {
      try {
        let agent
        try {
          agent = this.ctx.agents?.get?.(sessionId)
        } catch {
          agent = undefined
        }
        if (!agent) throw new Error('当前会话没有在线主代理，无法自动同步提示词')
        const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(90_000)
          : undefined
        const result = await this.mergePrompt(this.ctx, agent, plan, signal)
        const latest = this.store.getBinding(sessionId)
        if (!latest || !latest.promptPending) return
        if (!sameTeam(sessionTeamDraft(latest), plan.draft)) {
          // The team changed while the model was merging; recompute once the lock is free.
          this.mergeJobs.delete(sessionId)
          await this.retryPromptMerge(sessionId)
          return
        }
        this.store.updateBinding(sessionId, (next) => {
          next.prompt = result.prompt
          next.promptMode = PROMPT_MODE.manual
          next.promptPending = false
          next.promptPendingBase = null
          next.promptPendingError = null
          return next
        })
      } catch (error) {
        try {
          const latest = this.store.getBinding(sessionId)
          if (latest && latest.promptPending) {
            this.store.updateBinding(sessionId, (next) => {
              next.promptPendingError = errorText(error)
              return next
            })
          }
        } catch {
          /* ignore */
        }
      } finally {
        this.mergeJobs.delete(sessionId)
      }
    })()
    this.mergeJobs.set(sessionId, job)
  }

  async retryPromptMerge(sessionId) {
    if (this.mergeJobs.has(sessionId)) return
    const binding = this.store.getBinding(sessionId)
    if (!binding || !binding.promptPending || !binding.promptPendingBase) return
    if (!this.store.getSettings().autoFollowSessionTeam) return
    const plan = planPromptSync(binding.promptPendingBase, sessionTeamDraft(binding))
    if (plan.action === 'merge') {
      this.scheduleMerge(sessionId, plan)
    } else if (plan.action === 'regenerate') {
      this.store.updateBinding(sessionId, (next) => {
        next.prompt = plan.prompt
        next.promptMode = PROMPT_MODE.auto
        next.promptPending = false
        next.promptPendingBase = null
        next.promptPendingError = null
        return next
      })
    } else if (binding.promptPending) {
      this.store.updateBinding(sessionId, (next) => {
        next.promptPending = false
        next.promptPendingBase = null
        next.promptPendingError = null
        return next
      })
    }
  }

  /* -------------------------- preview & confirm ----------------------- */

  async previewSync(sessionId, { regenerate = false } = {}) {
    const id = String(sessionId)
    const initial = await this.ensureMigrated(id)
    if (!initial) throw domainError('NO_ACTIVE_TEAM', '当前会话没有启用团队预设')
    return this.enqueue(id, async () => {
      const binding = this.store.getBinding(id)
      if (!binding) throw domainError('NO_ACTIVE_TEAM', '当前会话没有启用团队预设')
      const pending = await this.detectPending(id, binding)
      const base = sessionTeamDraft(binding)
      const baseForPlan = binding.promptPending && binding.promptPendingBase ? binding.promptPendingBase : base
      const built = pending.length > 0
        ? await this.buildPendingMembers(id, binding, pending)
        : { members: [], meta: [], groups: base.groups.map((group) => ({ ...group })) }
      const draftTeam = { ...base, groups: built.groups, members: [...base.members, ...built.members] }
      const changes = describePromptChanges(baseForPlan, draftTeam)
      let plan
      if (regenerate) {
        plan = { action: 'regenerate', prompt: generatePrompt(draftTeam), promptMode: PROMPT_MODE.auto, changes }
      } else {
        plan = planPromptSync(baseForPlan, draftTeam)
      }
      const preview = (proposedPrompt, promptMode, mode) => ({
        ok: true,
        sessionId: id,
        pending: pending.map((row) => ({
          name: row.name,
          dispatchName: row.dispatchName,
          label: row.label,
          role: row.role,
          childId: row.childId,
        })),
        members: built.members.map((member) => ({
          id: member.id,
          name: member.name,
          dispatchName: member.dispatchName,
          role: member.role,
          groupId: member.groupId,
          models: member.models,
        })),
        changes: Array.isArray(changes) ? changes : [],
        proposedPrompt,
        basePrompt: binding.prompt,
        promptMode,
        mode,
        promptChanged: proposedPrompt !== binding.prompt,
        promptPending: binding.promptPending === true,
        confirmOnly: pending.some((row) => row.confirmOnly),
        updatedAt: binding.updatedAt ?? binding.activatedAt ?? 0,
        autoFollow: this.store.getSettings().autoFollowSessionTeam,
      })
      if (plan.action === 'merge') {
        let agent
        try {
          agent = this.ctx.agents?.get?.(id)
        } catch {
          agent = undefined
        }
        if (!agent) {
          throw domainError('PROMPT_SYNC_FAILED', '当前会话没有在线主代理，无法用模型同步提示词。可以按新编组重新生成提示词，或稍后再试。', { canRegenerate: true, changes: plan.changes ?? [] })
        }
        try {
          const result = await this.mergePrompt(this.ctx, agent, plan, AbortSignal.timeout(90_000))
          return preview(result.prompt, PROMPT_MODE.manual, 'llm')
        } catch (error) {
          const code = error?.code === 'PROMPT_SYNC_UNSAFE' ? 'PROMPT_SYNC_UNSAFE' : 'PROMPT_SYNC_FAILED'
          throw domainError(code, `提示词未能自动同步：${errorText(error)}。可以按新编组重新生成提示词，或稍后再试。`, {
            canRegenerate: true,
            changes: plan.changes ?? [],
            reason: error?.reason,
          })
        }
      }
      if (plan.action === 'regenerate') {
        return preview(plan.prompt, PROMPT_MODE.auto, 'generated')
      }
      return preview(binding.prompt, binding.promptMode === PROMPT_MODE.manual ? PROMPT_MODE.manual : PROMPT_MODE.auto, 'none')
    })
  }

  async confirmSync(sessionId, payload = {}) {
    const id = String(sessionId)
    const initial = await this.ensureMigrated(id)
    if (!initial) throw domainError('NO_ACTIVE_TEAM', '当前会话没有启用团队预设')
    return this.enqueue(id, async () => {
      let binding = this.store.getBinding(id)
      if (!binding) throw domainError('NO_ACTIVE_TEAM', '当前会话没有启用团队预设')
      const token = binding.updatedAt ?? binding.activatedAt ?? 0
      if (payload.expectedUpdatedAt !== undefined && payload.expectedUpdatedAt !== null && Number(payload.expectedUpdatedAt) !== Number(token)) {
        throw domainError('STALE_SESSION_TEAM', '会话团队在这期间发生了变化（可能有新成员加入），请重新查看差异并确认。', { currentUpdatedAt: token })
      }
      const wanted = new Set(Array.isArray(payload.pending) ? payload.pending.map(String) : [])
      let addedCount = 0
      let promptUpdated = false
      if (wanted.size > 0) {
        const all = await this.detectPending(id, binding)
        const selected = all.filter((row) => wanted.has(row.dispatchName))
        const built = await this.buildPendingMembers(id, binding, selected)
        if (built.members.length > 0) {
          binding = this.store.updateBinding(id, (next) => {
            if (!Array.isArray(next.groups)) next.groups = []
            if (!Array.isArray(next.members)) next.members = []
            if (!Array.isArray(next.sessionAdded)) next.sessionAdded = []
            for (const group of built.groups) if (!next.groups.some((entry) => entry.id === group.id)) next.groups.push(group)
            for (const member of built.members) if (!next.members.some((entry) => entry.id === member.id || entry.dispatchName === member.dispatchName)) next.members.push(member)
            for (const meta of built.meta) if (!next.sessionAdded.some((entry) => entry.memberId === meta.memberId)) next.sessionAdded.push(meta)
            return next
          })
          addedCount = built.members.length
        }
      }
      if (typeof payload.prompt === 'string') {
        const nextPrompt = payload.prompt.trim()
        if (nextPrompt.length > PROMPT_LIMIT) throw domainError('BAD_REQUEST', `团队提示词不能超过 ${PROMPT_LIMIT} 个字符`)
        if (nextPrompt.length > 0 && nextPrompt !== binding.prompt) {
          const mode = payload.promptMode === PROMPT_MODE.manual ? PROMPT_MODE.manual : PROMPT_MODE.auto
          binding = this.store.updateBinding(id, (next) => {
            next.prompt = nextPrompt
            next.promptMode = mode
            next.promptPending = false
            next.promptPendingBase = null
            next.promptPendingError = null
            return next
          })
          promptUpdated = true
        } else if (binding.promptPending) {
          binding = this.store.updateBinding(id, (next) => {
            next.promptPending = false
            next.promptPendingBase = null
            next.promptPendingError = null
            return next
          })
          promptUpdated = true
        }
      }
      if (addedCount > 0 || promptUpdated) {
        this.runtime.afterBinding(id, { previousPresetId: binding.presetId })
      }
      return {
        ok: true,
        active: binding,
        runtime: await this.runtime.runtimeView(id),
        sessionTeam: await this.sessionState(id),
      }
    })
  }

  /* --------------------------- session editing ----------------------- */

  /**
   * Persist a user-edited Session team (only this Session's binding). Tracks
   * session-added members, ignores removed ones, and applies model policies.
   */
  async saveDraft(sessionId, normalized, { expectedUpdatedAt } = {}) {
    const id = String(sessionId)
    const before = await this.ensureMigrated(id)
    if (!before) throw domainError('NO_ACTIVE_TEAM', '当前会话没有启用团队预设')
    const beforeMembers = before.members ?? []
    const beforeAdded = before.sessionAdded ?? []
    const afterMembers = normalized.members
    const afterDispatch = new Set(afterMembers.map((member) => member.dispatchName))
    const removed = beforeMembers.filter((member) => !afterDispatch.has(member.dispatchName))
    const childByName = new Map()
    if (removed.length > 0) {
      for (const entry of await this.catalogChildren(id)) {
        const name = String(entry.name ?? entry.path ?? '').split('/').pop()
        if (name) childByName.set(name, String(entry.id))
      }
    }
    const oldIgnored = before.ignoredSessionMembers ?? []
    const ignored = oldIgnored.filter((entry) => !afterDispatch.has(String(entry.dispatchName)))
    for (const member of removed) {
      if (ignored.some((entry) => entry.dispatchName === member.dispatchName)) continue
      const meta = beforeAdded.find((entry) => entry.memberId === member.id)
      ignored.push({
        dispatchName: member.dispatchName,
        childId: meta?.childId ?? childByName.get(member.dispatchName) ?? null,
        removedAt: Date.now(),
      })
    }
    const beforeById = new Map(beforeMembers.map((member) => [member.id, member]))
    const sessionAdded = []
    for (const member of afterMembers) {
      const existingMeta = beforeAdded.find((entry) => entry.memberId === member.id)
      if (existingMeta) {
        sessionAdded.push({ ...existingMeta, dispatchName: member.dispatchName })
        continue
      }
      if (!beforeById.has(member.id)) {
        sessionAdded.push({ dispatchName: member.dispatchName, childId: null, memberId: member.id, createdAt: null, auto: false })
      }
    }
    const next = this.store.updateBinding(id, (binding) => {
      binding.name = normalized.name
      binding.description = normalized.description
      binding.groups = normalized.groups
      binding.members = normalized.members
      binding.rootFallback = normalized.rootFallback
      binding.prompt = normalized.prompt
      binding.promptMode = normalized.promptMode
      binding.sessionAdded = sessionAdded
      binding.ignoredSessionMembers = ignored
      binding.promptPending = false
      binding.promptPendingBase = null
      binding.promptPendingError = null
      return binding
    }, { expectedUpdatedAt })
    this.runtime.afterBinding(id, { previousPresetId: before.presetId })
    return {
      ok: true,
      active: next,
      runtime: await this.runtime.runtimeView(id),
      sessionTeam: await this.sessionState(id),
    }
  }

  /* ------------------------- freeze / save as ------------------------ */

  presetDraftFromBinding(binding, { name } = {}) {
    const base = sessionTeamDraft(binding)
    return {
      name: name !== undefined ? name : base.name,
      description: base.description,
      groups: base.groups,
      members: base.members,
      rootFallback: base.rootFallback,
      prompt: base.prompt,
      promptMode: base.promptMode,
    }
  }

  async freeze(sessionId, { expectedPresetRevision, force = false } = {}) {
    const id = String(sessionId)
    const binding = await this.ensureMigrated(id)
    if (!binding) throw domainError('NO_ACTIVE_TEAM', '当前会话没有启用团队预设')
    if (binding.promptPending) {
      throw domainError('PROMPT_PENDING', '团队提示词仍在等待同步，请先处理面板中的提示词同步，再固化或另存。')
    }
    const preset = binding.presetId ? this.store.getPreset(binding.presetId) : undefined
    if (!preset) {
      throw domainError('PRESET_DELETED', '当前会话绑定的全局预设已被删除，只能另存为新预设。')
    }
    const expected = Number.isSafeInteger(expectedPresetRevision) ? expectedPresetRevision : undefined
    if (expected !== undefined && expected !== preset.revision) {
      throw domainError('PRESET_CHANGED', `全局预设「${preset.name}」已更新为 rev ${preset.revision}，请重新确认是否覆盖。`, {
        currentRevision: preset.revision,
        sessionRevision: binding.revision,
        currentName: preset.name,
      })
    }
    if (!force && Number(binding.revision) !== Number(preset.revision)) {
      throw domainError('PRESET_CONFLICT', `当前会话快照基于 rev ${binding.revision}，而全局预设已是 rev ${preset.revision}。继续固化会用会话团队整体覆盖全局预设。`, {
        currentRevision: preset.revision,
        sessionRevision: binding.revision,
        currentName: preset.name,
      })
    }
    const saved = this.store.savePreset({ ...this.presetDraftFromBinding(binding), id: preset.id }, { expectedRevision: preset.revision })
    const rebound = this.store.bind(id, saved, {
      sessionTeamSince: binding.sessionTeamSince,
      ignoredSessionMembers: binding.ignoredSessionMembers ?? [],
      confirmExtrasBefore: binding.confirmExtrasBefore ?? 0,
      sessionAdded: [],
      promptPending: false,
    })
    this.runtime.afterBinding(id, { previousPresetId: binding.presetId })
    return {
      ok: true,
      preset: saved,
      active: rebound,
      runtime: await this.runtime.runtimeView(id),
      sessionTeam: await this.sessionState(id),
    }
  }

  async saveAs(sessionId, { name } = {}) {
    const id = String(sessionId)
    const binding = await this.ensureMigrated(id)
    if (!binding) throw domainError('NO_ACTIVE_TEAM', '当前会话没有启用团队预设')
    if (binding.promptPending) {
      throw domainError('PROMPT_PENDING', '团队提示词仍在等待同步，请先处理面板中的提示词同步，再固化或另存。')
    }
    const nextName = typeof name === 'string' && name.trim() ? name.trim() : `${binding.name}（会话版）`
    const saved = this.store.savePreset({ ...this.presetDraftFromBinding(binding), name: nextName })
    const rebound = this.store.bind(id, saved, {
      sessionTeamSince: binding.sessionTeamSince,
      ignoredSessionMembers: binding.ignoredSessionMembers ?? [],
      confirmExtrasBefore: Date.now(),
      sessionAdded: [],
      promptPending: false,
    })
    this.runtime.afterBinding(id, { previousPresetId: binding.presetId })
    return {
      ok: true,
      preset: saved,
      active: rebound,
      runtime: await this.runtime.runtimeView(id),
      sessionTeam: await this.sessionState(id),
    }
  }

  /* ----------------------------- events ------------------------------ */

  async handleCatalogEvent(session, event) {
    try {
      const sessionId = String(session?.id ?? '')
      if (!sessionId) return
      const binding = this.store.getBinding(sessionId)
      if (!binding) return
      const data = event?.data
      if (!data || data.mode !== 'continuable') return
      const name = String(data.name ?? '')
      if (!name) return
      await this.syncSession(sessionId)
    } catch (error) {
      this.log('warn', '[team-orchestrator] subagent/catalog session-team handler:', errorText(error))
    }
  }

  /**
   * A removed auto member that resumes work must re-enter detection. The child
   * Session emits turn/start when it runs again; clear the ignore entry and
   * resync (auto-add when the switch is on, prompt bar otherwise).
   */
  async handleSessionActivity(session, event) {
    try {
      if (!event || event.type !== 'turn/start') return
      const childId = String(session?.id ?? '')
      if (!childId) return
      const bindings = this.store.peekBindings()
      for (const [sessionId, binding] of Object.entries(bindings)) {
        if (!binding || !Array.isArray(binding.ignoredSessionMembers)) continue
        const ignored = binding.ignoredSessionMembers.some((entry) => entry && String(entry.childId ?? '') === childId)
        if (!ignored) continue
        this.store.updateBinding(sessionId, (next) => {
          next.ignoredSessionMembers = (next.ignoredSessionMembers ?? []).filter((entry) => String(entry.childId ?? '') !== childId)
          return next
        })
        await this.syncSession(sessionId)
      }
    } catch (error) {
      this.log('warn', '[team-orchestrator] session-team child activity handler:', errorText(error))
    }
  }
}
