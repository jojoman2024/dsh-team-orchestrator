/**
 * Session runtime: native-team model assignment, host-side capacity fallback,
 * and session-local manual overrides.
 *
 * Routing is host-side and event-driven:
 *  - `subagent/start`: assign the member's primary before its first delivery;
 *  - `agent/error`: diagnose capacity failures, switch to the next route,
 *    prepend a recovery message to the inbox, and wake after the failed turn;
 *  - `agent/inbox/claimed`: reset to primaries for a new human request before
 *    the loop captures `model.current()`;
 *  - `session/event`: read-only turn/step tracking (never append here).
 *
 * Appends are only made from events where the Session is not mid-publication:
 * `subagent/start`, `agent/error`, `agent/inbox/claimed`, `agent/inbox/discarded`.
 */
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  classifyCapacityFailure,
  dedupeChain,
  failureOf,
  sameModelRoute,
  selectionOf,
} from './fallback.js'
import { modelLabel } from './catalog.js'

const RECOVERY_KIND = 'team-orchestrator-fallback'
const NOTICE_KIND = 'team-orchestrator'
const NOTICE_MAX_SUMMARY = 110

function asRef(selection) {
  if (!selection?.provider || !selection?.model) return null
  const ref = { provider: selection.provider, model: selection.model }
  if (selection.reasoningEffort) ref.reasoningEffort = selection.reasoningEffort
  return ref
}

function sameSelection(a, b) {
  if (!a || !b) return false
  return a.provider === b.provider && a.model === b.model && (a.reasoningEffort ?? '') === (b.reasoningEffort ?? '')
}

function summaryOf(text) {
  const trimmed = text.replace(/\s+/g, ' ').trim()
  if (trimmed.length <= NOTICE_MAX_SUMMARY) return trimmed
  return `${trimmed.slice(0, NOTICE_MAX_SUMMARY - 1)}…`
}

function log(ctx, level, ...args) {
  try {
    if (typeof ctx.logger?.[level] === 'function') ctx.logger[level](...args)
    else (console[level] ?? console.log)(...args)
  } catch {
    /* logging must never break agent work */
  }
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

function freshRuntime(sessionId, presetId) {
  return {
    sessionId: String(sessionId),
    presetId,
    pins: new Map(),
    rootPin: null,
    rootPrimary: null,
    rootState: null,
    nodeStates: new Map(),
    agentNodes: new Map(),
    lastError: null,
    updatedAt: Date.now(),
  }
}

export class TeamRuntime {
  constructor({ ctx, store, catalog }) {
    this.ctx = ctx
    this.store = store
    this.catalog = catalog
    this.runtimes = new Map()
  }

  /* ----------------------------- helpers ----------------------------- */

  binding(sessionId) {
    return this.store.peekBinding(String(sessionId))
  }

  rootAgent(sessionId) {
    try {
      return this.ctx.agents.get(sessionId)
    } catch {
      return undefined
    }
  }

  getRuntime(sessionId, { create = false } = {}) {
    const id = String(sessionId)
    let runtime = this.runtimes.get(id)
    if (!runtime && create) {
      const binding = this.binding(id)
      if (!binding) return null
      runtime = freshRuntime(id, binding.presetId)
      this.runtimes.set(id, runtime)
    }
    return runtime ?? null
  }

  touch(runtime) {
    if (runtime) runtime.updatedAt = Date.now()
  }

  rootModel(agent) {
    try {
      return agent?.model?.current?.() ?? null
    } catch {
      return null
    }
  }

  selectSync(agent, ref) {
    if (!agent || !ref) return false
    try {
      const selection = selectionOf(ref)
      if (!selection) return false
      const result = agent.model?.select?.(selection)
      if (result && typeof result.catch === 'function') {
        result.catch((error) => log(this.ctx, 'warn', '[team-orchestrator] model.select failed asynchronously:', errorText(error)))
      }
      return true
    } catch (error) {
      log(this.ctx, 'warn', `[team-orchestrator] model.select failed (${modelLabel(ref)}):`, errorText(error))
      return false
    }
  }

  resolveAgent(agent) {
    if (!agent || typeof agent.id !== 'string') return null
    let root = agent
    try {
      root = this.ctx.subagents.rootOf(agent) ?? agent
    } catch {
      root = agent
    }
    const binding = this.binding(root.id)
    if (!binding) return null
    if (String(agent.id) === String(root.id)) {
      return { root, binding, sessionId: String(root.id), nodeKey: 'root', member: null, inherited: false }
    }
    let selfName = ''
    try {
      selfName = String(this.ctx.subagents.namesOf(agent)?.self ?? '')
    } catch {
      return null
    }
    const lookup = selfName.split('/').pop() || selfName
    const member = binding.members.find((candidate) => candidate.dispatchName === lookup)
    if (!member) return null
    return {
      root,
      binding,
      sessionId: String(root.id),
      nodeKey: member.id,
      member,
      inherited: !member.models || member.models.length === 0,
      selfName,
    }
  }

  liveDescendants(root) {
    const out = []
    let all = []
    try {
      all = this.ctx.agents.list()
    } catch {
      return out
    }
    for (const agent of all) {
      if (String(agent.id) === String(root.id)) continue
      try {
        const candidateRoot = this.ctx.subagents.rootOf(agent)
        if (candidateRoot && String(candidateRoot.id) === String(root.id)) out.push(agent)
      } catch {
        /* not a managed descendant */
      }
    }
    return out
  }

  findMemberAgent(sessionId, member) {
    const root = this.rootAgent(sessionId)
    if (!root) return undefined
    for (const child of this.liveDescendants(root)) {
      try {
        const selfName = String(this.ctx.subagents.namesOf(child)?.self ?? '').split('/').pop()
        if (selfName === member.dispatchName) return child
      } catch {
        /* ignore unreadable child */
      }
    }
    return undefined
  }

  /**
   * Direct members that have a durable creation record in the parent's
   * subagent catalog. The catalog stores membership only, not execution
   * state, so a settled/released child is still "created". Returns an empty
   * map when the catalog query is unavailable; callers fall back to live
   * agents so a catalog failure never adds a bogus "未创建" badge.
   */
  async createdMembers(root) {
    const out = new Map()
    if (!root) return out
    try {
      const entries = await this.ctx.subagents.listDescendants(String(root.id))
      for (const entry of entries) {
        if (!entry || entry.kind !== 'child' || entry.depth !== 1) continue
        if (String(entry.parentId) !== String(root.id)) continue
        const name = String(entry.name ?? entry.path ?? '').split('/').pop()
        if (!name) continue
        out.set(name, entry)
      }
    } catch {
      /* catalog unavailable: runtimeView falls back to live agents */
    }
    return out
  }

  isBusy(sessionId) {
    const root = this.rootAgent(sessionId)
    if (!root) return false
    if (root.status === 'running') return true
    return this.liveDescendants(root).some((agent) => agent.status === 'running')
  }

  /* --------------------------- state builders ------------------------ */

  ensureRootState(root, binding, runtime) {
    if (!root) return null
    if (!runtime.rootState) {
      const current = asRef(this.rootModel(root)) ?? runtime.rootPrimary
      const primary = runtime.rootPrimary ?? current
      runtime.rootPrimary = primary
      runtime.rootState = {
        agentId: String(root.id),
        chain: dedupeChain([primary, ...(binding.rootFallback ?? [])].filter(Boolean)),
        position: 0,
        pendingRecovery: null,
        exhausted: false,
        openTurn: undefined,
        stepStarted: false,
        lastFailure: null,
      }
      this.touch(runtime)
    }
    return runtime.rootState
  }

  /**
   * The Lead's current model policy from its current position onward. Used for
   * newly started inherited members.
   */
  rootPolicyNow(root, binding, runtime) {
    const rootState = this.ensureRootState(root, binding, runtime)
    if (runtime.rootPin) {
      return dedupeChain([runtime.rootPin, ...(binding.rootFallback ?? [])].filter(Boolean))
    }
    const rootCurrent = asRef(this.rootModel(root)) ?? rootState?.chain[rootState.position] ?? rootState?.chain[0] ?? null
    const remaining = rootState ? rootState.chain.slice(rootState.position + 1) : []
    return dedupeChain([rootCurrent, ...remaining].filter(Boolean))
  }

  buildMemberState(root, binding, runtime, member, agent) {
    const pinned = runtime.pins.get(member.id) ?? null
    if (pinned) {
      return {
        nodeKey: member.id,
        mode: member.models?.length > 0 ? 'independent' : 'inherited',
        inherited: !(member.models?.length > 0),
        chain: [pinned],
        position: 0,
        pendingRecovery: null,
        exhausted: false,
        pinned: true,
      }
    }
    if (member.models && member.models.length > 0) {
      return {
        nodeKey: member.id,
        mode: 'independent',
        inherited: false,
        chain: dedupeChain(member.models),
        position: 0,
        pendingRecovery: null,
        exhausted: false,
        pinned: false,
      }
    }
    return {
      nodeKey: member.id,
      mode: 'inherited',
      inherited: true,
      chain: this.rootPolicyNow(root, binding, runtime),
      position: 0,
      pendingRecovery: null,
      exhausted: false,
      pinned: false,
    }
  }

  /* -------------------------- binding lifecycle ---------------------- */

  /**
   * Called after a new preset snapshot was written to the binding. Handles
   * both a different team (clear pins + restore old primaries) and a re-apply
   * of the same preset (keep pins, reset automatic fallback).
   */
  afterBinding(sessionId, { previousPresetId } = {}) {
    const id = String(sessionId)
    const binding = this.binding(id)
    if (!binding) return
    const root = this.rootAgent(id)
    const old = this.runtimes.get(id)
    const keepPins = old !== undefined && previousPresetId !== undefined && previousPresetId === binding.presetId
    let runtime = old
    if (!runtime) {
      runtime = freshRuntime(id, binding.presetId)
      this.runtimes.set(id, runtime)
      if (root) this.ensureRootState(root, binding, runtime)
      this.touch(runtime)
      return
    }
    runtime.presetId = binding.presetId
    if (root) {
      // resetTeam captures the old pin/primary before clearing them.
      this.resetTeam(root, binding, runtime, { clearPins: !keepPins })
    } else if (!keepPins) {
      runtime.rootPin = null
      runtime.pins.clear()
      runtime.rootState = null
      runtime.rootPrimary = null
      runtime.nodeStates.clear()
      runtime.agentNodes.clear()
    }
    this.touch(runtime)
  }

  /**
   * Reconcile routing state with a binding whose membership changed (for
   * example a session-added member was materialized or removed). Existing
   * states/pins are kept; only new members get fresh state and stale members
   * are dropped. Running agents are not re-selected mid-turn.
   */
  syncSessionMembers(sessionId) {
    const id = String(sessionId)
    const binding = this.binding(id)
    if (!binding) return
    const root = this.rootAgent(id)
    const runtime = this.getRuntime(id, { create: true })
    if (!runtime) return
    runtime.presetId = binding.presetId
    if (root) this.ensureRootState(root, binding, runtime)
    const byId = new Map(binding.members.map((member) => [member.id, member]))
    for (const nodeKey of [...runtime.nodeStates.keys()]) {
      if (!byId.has(nodeKey)) runtime.nodeStates.delete(nodeKey)
    }
    for (const nodeKey of [...runtime.pins.keys()]) {
      if (!byId.has(nodeKey)) runtime.pins.delete(nodeKey)
    }
    for (const [agentId, nodeKey] of [...runtime.agentNodes.entries()]) {
      if (!byId.has(nodeKey)) runtime.agentNodes.delete(agentId)
    }
    for (const member of binding.members) {
      let state = runtime.nodeStates.get(member.id)
      if (!state) {
        state = this.buildMemberState(root, binding, runtime, member)
        runtime.nodeStates.set(member.id, state)
      }
      const agent = this.findMemberAgent(id, member)
      if (!agent) continue
      state.agentId = String(agent.id)
      runtime.agentNodes.set(String(agent.id), member.id)
      if (runtime.pins.has(member.id) || agent.status === 'running') continue
      const target = state.chain[state.position] ?? state.chain[0]
      if (!target) continue
      const current = asRef(this.rootModel(agent))
      if (!sameSelection(current, target)) this.selectSync(agent, target)
    }
    this.touch(runtime)
  }

  /**
   * Reset automatic routing to primaries for the whole team. Pinned nodes stay
   * pinned unless `clearPins` is passed. Synchronous; safe in an inbox claim.
   */
  resetTeam(root, binding, runtime, { clearPins = false } = {}) {
    if (!root) return
    const rootState = this.ensureRootState(root, binding, runtime)
    const hadRootPin = runtime.rootPin !== null
    const oldRootPin = runtime.rootPin
    const currentRoot = asRef(this.rootModel(root))
    let rootTarget = null
    // The Lead primary is the composer model. If the user changed the
    // composer model while the Lead was pinned, the old pin is no longer the
    // composer selection -> treat the new composer model as the primary.
    const composerAfterPin = currentRoot && oldRootPin && !sameModelRoute(currentRoot, oldRootPin) ? currentRoot : null

    if (clearPins) {
      runtime.rootPin = null
      runtime.pins.clear()
    }

    if (runtime.rootPin) {
      // A pinned Lead stays pinned; automatic fallback state is discarded.
      rootTarget = composerAfterPin ?? runtime.rootPrimary ?? rootState?.chain[0] ?? currentRoot
      runtime.rootPrimary = rootTarget
      if (rootState) {
        rootState.chain = dedupeChain([rootTarget, ...(binding.rootFallback ?? [])].filter(Boolean))
        rootState.position = 0
        rootState.pendingRecovery = null
        rootState.exhausted = false
      }
    } else {
      const state = rootState
      let target = currentRoot
      if (hadRootPin && clearPins) {
        target = composerAfterPin ?? runtime.rootPrimary ?? state?.chain[0] ?? currentRoot
      } else if (currentRoot && state && state.position > 0 && sameModelRoute(currentRoot, state.chain[state.position])) {
        target = state.chain[0]
      } else if (!target) {
        target = state?.chain[0] ?? runtime.rootPrimary ?? null
      }
      rootTarget = target
      runtime.rootPrimary = target
      if (state) {
        state.chain = dedupeChain([target, ...(binding.rootFallback ?? [])].filter(Boolean))
        state.position = 0
        state.pendingRecovery = null
        state.exhausted = false
        if (target && !sameSelection(currentRoot, target)) this.selectSync(root, target)
      }
    }

    // Rebuild routing state for every preset member, including members that
    // are currently dormant, so a member started later in this request gets the
    // right primary/fallback position.
    runtime.nodeStates = new Map()
    runtime.agentNodes = new Map()
    for (const member of binding.members) {
      const state = this.buildMemberState(root, binding, runtime, member)
      const agent = this.findMemberAgent(String(root.id), member)
      state.agentId = agent ? String(agent.id) : null
      if (agent) {
        const target = state.chain[state.position] ?? state.chain[0]
        if (target) {
          const childCurrent = asRef(this.rootModel(agent))
          if (!sameSelection(childCurrent, target)) this.selectSync(agent, target)
        }
        runtime.agentNodes.set(String(agent.id), member.id)
      }
      runtime.nodeStates.set(member.id, state)
    }
    runtime.lastError = null
    this.touch(runtime)
  }

  /** Reset entry for a newly claimed human request on the Lead. */
  resetForNewRequest(root, binding, runtime) {
    this.resetTeam(root, binding, runtime, { clearPins: false })
  }

  /* ------------------------ native team routing ---------------------- */

  ensureRootAgent(agent, source) {
    const sessionId = String(agent.id)
    const binding = this.binding(sessionId)
    if (!binding) return
    let runtime = this.getRuntime(sessionId, { create: true })
    if (!runtime) return
    runtime.presetId = binding.presetId
    this.ensureRootState(agent, binding, runtime)
    if (source === 'startup' || source === 'resume' || source === 'clear') {
      // Resumed/created root: remember its current turn markers; do not reset
      // automatically. A new human request resets through the inbox claim.
      this.touch(runtime)
    }
  }

  /** @param {{id:string,local?:boolean,parentSessionId:string}} info */
  handleSubagentStart(info) {
    if (!info || info.local === false) return
    try {
      const child = this.ctx.agents.get(info.id)
      if (!child) return
      let root
      try {
        root = this.ctx.subagents.rootOf(child)
      } catch {
        return
      }
      const binding = this.binding(root.id)
      if (!binding) return
      const runtime = this.getRuntime(root.id, { create: true })
      if (!runtime) return
      runtime.presetId = binding.presetId
      this.ensureRootState(root, binding, runtime)
      let selfName = ''
      try {
        selfName = String(this.ctx.subagents.namesOf(child)?.self ?? '')
      } catch {
        return
      }
      const lookup = selfName.split('/').pop() || selfName
      const member = binding.members.find((candidate) => candidate.dispatchName === lookup)
      if (!member) return
      let state = runtime.nodeStates.get(member.id)
      if (!state) {
        state = this.buildMemberState(root, binding, runtime, member)
        runtime.nodeStates.set(member.id, state)
      }
      state.agentId = String(child.id)
      const target = state.chain[state.position] ?? state.chain[0]
      if (!target) return
      const pinned = runtime.pins.get(member.id)
      const current = asRef(this.rootModel(child))
      if (pinned || !sameSelection(current, target)) this.selectSync(child, target)
      runtime.agentNodes.set(String(child.id), member.id)
      this.touch(runtime)
    } catch (error) {
      log(this.ctx, 'warn', '[team-orchestrator] subagent/start routing failed:', errorText(error))
    }
  }

  /* ------------------------- request boundaries ---------------------- */

  /** Read-only event observation. MUST never append to a Session here. */
  handleSessionEvent(session, event) {
    if (!session || !event) return
    const sessionId = String(session.id)
    const binding = this.binding(sessionId)
    if (!binding) return
    const runtime = this.getRuntime(sessionId, { create: true })
    if (!runtime) return
    const root = this.rootAgent(sessionId)
    if (!root) return
    runtime.presetId = binding.presetId
    const state = this.ensureRootState(root, binding, runtime)
    if (!state) return
    if (event.type === 'turn/start') {
      state.openTurn = event.data?.turn
      state.stepStarted = false
    } else if (event.type === 'step/start') {
      state.stepStarted = true
    } else if (event.type === 'turn/end') {
      state.openTurn = undefined
      state.stepStarted = false
    }
  }

  /** `agent/inbox/claimed` — appends are legal here and precede model.current(). */
  handleInboxClaimed({ agent, message, turn }) {
    if (!agent || !message) return
    try {
      const sessionId = String(agent.id)
      const binding = this.binding(sessionId)
      if (binding && String(agent.id) === sessionId) {
        const root = this.rootAgent(sessionId) ?? agent
        const runtime = this.getRuntime(sessionId, { create: true })
        if (!runtime) return
        runtime.presetId = binding.presetId
        const state = this.ensureRootState(root, binding, runtime)
        if (!state) return
        if (state.pendingRecovery && state.pendingRecovery.messageId === message.id) {
          // Our recovery turn is starting. Keep the advanced position.
          state.pendingRecovery = null
          this.touch(runtime)
          return
        }
        if (message.source?.kind === RECOVERY_KIND) return
        if (message.source?.kind !== 'user') return
        if (state.openTurn !== turn || state.stepStarted) return
        this.resetForNewRequest(root, binding, runtime)
        return
      }
      // A member starting its recovery turn clears its pending marker.
      for (const runtime of this.runtimes.values()) {
        for (const state of runtime.nodeStates.values()) {
          if (state?.pendingRecovery?.messageId === message.id) {
            state.pendingRecovery = null
            this.touch(runtime)
          }
        }
      }
    } catch (error) {
      log(this.ctx, 'warn', '[team-orchestrator] inbox claim routing failed:', errorText(error))
    }
  }

  /** `agent/error` — synchronous critical path; never await before queueing. */
  handleAgentError({ agent, error }) {
    try {
      const failure = failureOf(error)
      if (!failure) return
      if (!classifyCapacityFailure(failure).capacity) return
      const resolved = this.resolveAgent(agent)
      if (!resolved) return
      const { root, binding, sessionId, nodeKey, member } = resolved
      const runtime = this.getRuntime(sessionId, { create: true })
      if (!runtime) return
      runtime.presetId = binding.presetId

      let state
      if (nodeKey === 'root') {
        state = this.ensureRootState(root, binding, runtime)
        if (runtime.rootPin) return
      } else {
        state = runtime.nodeStates.get(nodeKey)
        if (!state) {
          state = this.buildMemberState(root, binding, runtime, member)
          runtime.nodeStates.set(nodeKey, state)
        }
        state.agentId = String(agent.id)
        runtime.agentNodes.set(String(agent.id), nodeKey)
        if (runtime.pins.has(nodeKey) || state.pinned) return
      }
      if (!state) return
      state.lastFailure = failure
      if (state.exhausted) return
      const nextRef = state.chain[state.position + 1]
      if (!nextRef) {
        state.exhausted = true
        state.pendingRecovery = null
        runtime.lastError = `模型兜底链已用尽（${modelLabel(state.chain[state.position] ?? asRef(this.rootModel(agent)))}）`
        this.touch(runtime)
        return
      }
      const prevRef = asRef(this.rootModel(agent)) ?? state.chain[state.position] ?? null
      const label = classifyCapacityFailure(failure).label
      const memberName = member?.name ?? '主控'
      const isRoot = nodeKey === 'root'

      if (!this.selectSync(agent, nextRef)) {
        state.exhausted = true
        runtime.lastError = `无法切换到兜底模型 ${modelLabel(nextRef)}`
        this.touch(runtime)
        return
      }

      const fromPosition = state.position
      state.position += 1
      state.exhausted = false
      state.pendingRecovery = null

      const text = isRoot
        ? [
            '【团队编排·模型自动兜底】',
            `主控刚才的模型请求因「${label}」在 ${modelLabel(prevRef)} 上失败。`,
            `系统已切换到备用模型 ${modelLabel(nextRef)}，并继续完成当前用户请求。`,
            '请从对话和已有工具结果的中断处继续，不要重复已经成功的操作；完成当前任务后再给用户最终答复，并在答复中简短说明发生了模型自动切换。',
          ].join('\n')
        : [
            '【团队编排·模型自动兜底】',
            `你刚才的模型请求因「${label}」在 ${modelLabel(prevRef)} 上失败。`,
            `系统已把你的模型切换到 ${modelLabel(nextRef)}，并继续当前任务。`,
            '请从中断处继续，不要重复已经成功的操作；完成后按原要求向主控交付结果和证据。',
          ].join('\n')
      const summary = isRoot
        ? `主控模型自动切换：${modelLabel(prevRef)} → ${modelLabel(nextRef)}`
        : `成员「${memberName}」模型自动切换：${modelLabel(prevRef)} → ${modelLabel(nextRef)}`
      const message = createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: RECOVERY_KIND, form: 'notice', summary: summaryOf(summary) },
      })
      try {
        agent.inbox.prepend('next-turn', message)
      } catch (prependError) {
        state.position = fromPosition
        state.pendingRecovery = null
        if (prevRef) this.selectSync(agent, prevRef)
        runtime.lastError = `无法排队模型兜底恢复：${errorText(prependError)}`
        this.touch(runtime)
        log(this.ctx, 'warn', '[team-orchestrator] could not prepend recovery message:', errorText(prependError))
        return
      }
      state.pendingRecovery = {
        messageId: message.id,
        fromPosition,
        prevRoute: prevRef,
      }

      if (isRoot) {
        // Inherited members follow the Lead's new current policy.
        this.syncInheritedAfterRootFallback(root, binding, runtime)
      }
      this.touch(runtime)
      log(this.ctx, 'info', `[team-orchestrator] fallback ${sessionId}/${nodeKey}: ${modelLabel(prevRef)} -> ${modelLabel(nextRef)}`)

      const isPending = () => state.pendingRecovery?.messageId === message.id
      Promise.resolve(agent.whenIdle()).then(() => {
        if (isPending() && this.ctx.agents.get(agent.id) === agent) agent.wake()
      }).catch((wakeError) => log(this.ctx, 'warn', '[team-orchestrator] wake after fallback failed:', errorText(wakeError)))
    } catch (handlerError) {
      log(this.ctx, 'warn', '[team-orchestrator] agent/error fallback failed:', errorText(handlerError))
    }
  }

  /**
   * When the Lead moves to a fallback route, unpinned members that inherit the
   * Lead policy follow it. Independent members and pinned members stay.
   */
  syncInheritedAfterRootFallback(root, binding, runtime) {
    try {
      const rootState = runtime.rootState
      if (!rootState) return
      const rootCurrent = asRef(this.rootModel(root)) ?? rootState.chain[rootState.position] ?? null
      if (!rootCurrent) return
      const remaining = rootState.chain.slice(rootState.position + 1)
      const chain = dedupeChain([rootCurrent, ...remaining].filter(Boolean))
      for (const member of binding.members) {
        if (member.models && member.models.length > 0) continue
        if (runtime.pins.has(member.id)) continue
        const child = this.findMemberAgent(String(root.id), member)
        const existing = runtime.nodeStates.get(member.id)
        const nextState = {
          nodeKey: member.id,
          mode: 'inherited',
          inherited: true,
          chain,
          position: 0,
          pendingRecovery: child ? (existing?.pendingRecovery ?? null) : null,
          exhausted: false,
          pinned: false,
          agentId: child ? String(child.id) : null,
        }
        runtime.nodeStates.set(member.id, nextState)
        if (child) {
          runtime.agentNodes.set(String(child.id), member.id)
          const childCurrent = asRef(this.rootModel(child))
          if (!sameSelection(childCurrent, chain[0])) this.selectSync(child, chain[0])
        }
      }
      this.touch(runtime)
    } catch (error) {
      log(this.ctx, 'warn', '[team-orchestrator] inherited member sync failed:', errorText(error))
    }
  }

  /** Roll back a queued recovery message that cancellation discarded. */
  handleInboxDiscarded({ agent, message }) {
    if (!agent || !message) return
    try {
      const sessionId = String(agent.id)
      let state = null
      let runtime = null
      let isRoot = false
      const rootBinding = this.binding(sessionId)
      if (rootBinding) {
        runtime = this.getRuntime(sessionId)
        state = runtime?.rootState ?? null
        isRoot = true
      } else {
        for (const candidate of this.runtimes.values()) {
          for (const candidateState of candidate.nodeStates.values()) {
            if (candidateState?.pendingRecovery?.messageId === message.id) {
              state = candidateState
              runtime = candidate
              break
            }
          }
          if (state) break
        }
      }
      if (!state || !runtime || state.pendingRecovery?.messageId !== message.id) return
      const { fromPosition, prevRoute } = state.pendingRecovery
      state.pendingRecovery = null
      state.position = Math.max(0, fromPosition)
      if (prevRoute) this.selectSync(agent, prevRoute)
      state.exhausted = false
      if (isRoot) {
        const root = this.rootAgent(sessionId) ?? agent
        const binding = this.binding(sessionId)
        if (root && binding) this.syncInheritedAfterRootFallback(root, binding, runtime)
      }
      this.touch(runtime)
    } catch (error) {
      log(this.ctx, 'warn', '[team-orchestrator] inbox discard rollback failed:', errorText(error))
    }
  }

  handleAgentDisposed(agent) {
    const sessionId = String(agent.id)
    const rootBinding = this.binding(sessionId)
    if (rootBinding) {
      this.runtimes.delete(sessionId)
      return
    }
    for (const runtime of this.runtimes.values()) {
      const nodeKey = runtime.agentNodes.get(sessionId)
      runtime.agentNodes.delete(sessionId)
      if (nodeKey) {
        const state = runtime.nodeStates.get(nodeKey)
        if (state && state.agentId === sessionId) {
          state.agentId = null
          state.pendingRecovery = null
        }
      }
    }
  }

  /* ----------------------- manual node overrides --------------------- */

  async manualOverride(sessionId, nodeKey, action, ref) {
    const id = String(sessionId)
    const binding = this.binding(id)
    if (!binding) throw Object.assign(new Error('当前会话没有启用团队预设'), { code: 'NO_ACTIVE_TEAM' })
    const runtime = this.getRuntime(id, { create: true })
    if (!runtime) throw Object.assign(new Error('当前会话没有启用团队预设'), { code: 'NO_ACTIVE_TEAM' })
    if (runtime.presetId !== binding.presetId) throw Object.assign(new Error('当前会话的团队绑定已变化，请重试'), { code: 'STALE_BINDING' })
    const root = this.rootAgent(id)
    let member = null
    let agent = null
    if (nodeKey === 'root') {
      agent = root
    } else {
      member = binding.members.find((candidate) => candidate.id === nodeKey)
      if (!member) throw Object.assign(new Error('找不到这个成员节点'), { code: 'NODE_NOT_FOUND' })
      agent = this.findMemberAgent(id, member)
    }
    if (!root) throw Object.assign(new Error('当前会话没有在线主代理'), { code: 'NO_AGENT' })
    const rootState = this.ensureRootState(root, binding, runtime)

    if (action === 'pin') {
      const normalized = await this.catalog.validateRef(ref)
      if (!normalized) throw Object.assign(new Error(`模型不可用：${modelLabel(ref)}`), { code: 'MODEL_UNAVAILABLE' })
      const pinnedRef = asRef(normalized)
      if (nodeKey === 'root') {
        const primary = runtime.rootPin ? (runtime.rootPrimary ?? rootState.chain[0]) : (rootState.chain[0] ?? asRef(this.rootModel(root)))
        runtime.rootPrimary = primary ?? null
        runtime.rootPin = pinnedRef
        rootState.chain = dedupeChain([primary, ...(binding.rootFallback ?? [])].filter(Boolean))
        rootState.position = 0
        rootState.pendingRecovery = null
        rootState.exhausted = false
        this.selectSync(root, pinnedRef)
        this.syncInheritedForRootTarget(root, binding, runtime, pinnedRef)
      } else {
        runtime.pins.set(nodeKey, pinnedRef)
        const nextState = {
          nodeKey,
          mode: member.models?.length > 0 ? 'independent' : 'inherited',
          inherited: !(member.models?.length > 0),
          chain: [pinnedRef],
          position: 0,
          pendingRecovery: null,
          exhausted: false,
          pinned: true,
          agentId: agent ? String(agent.id) : null,
        }
        runtime.nodeStates.set(nodeKey, nextState)
        if (agent) runtime.agentNodes.set(String(agent.id), nodeKey)
        if (agent) this.selectSync(agent, pinnedRef)
      }
      this.touch(runtime)
      return this.runtimeView(id)
    }

    if (action === 'restore') {
      if (nodeKey === 'root') {
        const previousPin = runtime.rootPin
        const currentRoot = asRef(this.rootModel(root))
        const composerAfterPin = currentRoot && previousPin && !sameModelRoute(currentRoot, previousPin) ? currentRoot : null
        const primary = composerAfterPin ?? (previousPin ? (runtime.rootPrimary ?? rootState.chain[0] ?? currentRoot) : (rootState.chain[0] ?? currentRoot ?? previousPin))
        runtime.rootPin = null
        runtime.rootPrimary = primary ?? null
        rootState.chain = dedupeChain([primary, ...(binding.rootFallback ?? [])].filter(Boolean))
        rootState.position = 0
        rootState.pendingRecovery = null
        rootState.exhausted = false
        if (primary) this.selectSync(root, primary)
        this.syncInheritedForRootTarget(root, binding, runtime, primary)
      } else {
        const wasPinned = runtime.pins.has(nodeKey)
        runtime.pins.delete(nodeKey)
        const state = wasPinned ? undefined : runtime.nodeStates.get(nodeKey)
        const policy = state
          ? { chain: state.chain, mode: state.mode, inherited: state.inherited }
          : this.policyForRestore(root, binding, runtime, member)
        let chain = policy.chain
        if (!chain || chain.length === 0) chain = this.policyForRestore(root, binding, runtime, member).chain
        const target = chain[0]
        if (agent && target) this.selectSync(agent, target)
        runtime.nodeStates.set(nodeKey, {
          nodeKey,
          mode: policy.inherited ? 'inherited' : 'independent',
          inherited: Boolean(policy.inherited),
          chain,
          position: 0,
          pendingRecovery: null,
          exhausted: false,
          pinned: false,
          agentId: agent ? String(agent.id) : null,
        })
        if (agent) runtime.agentNodes.set(String(agent.id), nodeKey)
      }
      this.touch(runtime)
      return this.runtimeView(id)
    }

    throw Object.assign(new Error('不支持的手动模型操作'), { code: 'BAD_ACTION' })
  }

  policyForRestore(root, binding, runtime, member) {
    if (member.models && member.models.length > 0) {
      return { chain: dedupeChain(member.models), inherited: false, mode: 'independent' }
    }
    return { chain: this.rootPolicyNow(root, binding, runtime), inherited: true, mode: 'inherited' }
  }

  /**
   * Move unpinned members that inherit the Lead policy to the same target
   * (used for Lead pin/restore). Independent members are not touched.
   */
  syncInheritedForRootTarget(root, binding, runtime, targetRef) {
    if (!targetRef) return
    for (const member of binding.members) {
      if (member.models && member.models.length > 0) continue
      if (runtime.pins.has(member.id)) continue
      const chain = dedupeChain([targetRef, ...(binding.rootFallback ?? [])].filter(Boolean))
      const child = this.findMemberAgent(String(root.id), member)
      const existing = runtime.nodeStates.get(member.id)
      const nextState = {
        nodeKey: member.id,
        mode: 'inherited',
        inherited: true,
        chain,
        position: 0,
        pendingRecovery: child ? (existing?.pendingRecovery ?? null) : null,
        exhausted: false,
        pinned: false,
        agentId: child ? String(child.id) : null,
      }
      runtime.nodeStates.set(member.id, nextState)
      if (child) {
        runtime.agentNodes.set(String(child.id), member.id)
        const current = asRef(this.rootModel(child))
        if (!sameSelection(current, targetRef)) this.selectSync(child, targetRef)
      }
    }
    this.touch(runtime)
  }

  /* ------------------------------ read view --------------------------- */

  async runtimeView(sessionId) {
    const id = String(sessionId)
    const binding = this.binding(id)
    if (!binding) return null
    const runtime = this.getRuntime(id)
    const root = this.rootAgent(id)
    const created = await this.createdMembers(root)
    const rootCurrent = asRef(this.rootModel(root)) ?? null
    const rootState = runtime?.rootState ?? null
    const rootPin = runtime?.rootPin ?? null
    const rootPosition = rootPin ? 0 : (rootState?.position ?? 0)
    const rootPrimary = rootPin ? (runtime?.rootPrimary ?? rootState?.chain[0] ?? rootCurrent) : (rootState?.chain[0] ?? runtime?.rootPrimary ?? rootCurrent)
    const view = {
      presetId: binding.presetId,
      revision: binding.revision,
      busy: this.isBusy(id),
      root: {
        nodeKey: 'root',
        name: '主控（当前会话）',
        currentModel: rootCurrent,
        primaryModel: rootPrimary,
        pinnedModel: rootPin,
        fallbackIndex: rootPosition,
        status: rootPin ? 'pinned' : rootPosition > 0 ? 'fallback' : 'primary',
        running: root?.status === 'running',
        agentId: root ? String(root.id) : null,
        canRestore: Boolean(rootPin || rootPosition > 0),
      },
      members: {},
      updatedAt: runtime?.updatedAt ?? Date.now(),
      lastError: runtime?.lastError ?? null,
    }
    for (const member of binding.members) {
      const agent = this.findMemberAgent(id, member)
      const record = created.get(member.dispatchName)
      const state = runtime?.nodeStates.get(member.id)
      const pinned = runtime?.pins.get(member.id) ?? null
      const current = agent ? asRef(this.rootModel(agent)) : null
      const inherited = !member.models || member.models.length === 0
      const defaultPrimary = pinned ?? state?.chain[0] ?? (inherited ? this.rootPolicyNow(root, binding, runtime)[0] : member.models[0]) ?? null
      view.members[member.id] = {
        nodeKey: member.id,
        name: member.name,
        dispatchName: member.dispatchName,
        currentModel: current ?? defaultPrimary,
        primaryModel: defaultPrimary,
        pinnedModel: pinned,
        fallbackIndex: pinned ? 0 : (state?.position ?? 0),
        status: pinned ? 'pinned' : state && state.position > 0 ? 'fallback' : 'primary',
        running: agent?.status === 'running',
        agentId: agent ? String(agent.id) : null,
        live: Boolean(agent),
        created: Boolean(record) || Boolean(agent),
        createdAt: record?.createdAt ?? null,
        spawned: Boolean(agent),
        inherited,
        canRestore: Boolean(pinned || (state && state.position > 0)),
      }
    }
    return view
  }
}
