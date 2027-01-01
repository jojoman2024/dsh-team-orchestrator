/**
 * Host half of `dsh-team-orchestrator`.
 *
 * Responsibilities:
 *  - global team preset library + per-Session active bindings;
 *  - one tiny model-facing tool (protocol pointer) and /team-new, /team-use;
 *  - team prompt delivered as appended runtime context (user-role snapshot),
 *    never as a system-prompt section, so the system prefix stays cacheable;
 *  - host-side model routing for native Agent Teams (event-driven: member
 *    primary assignment at `subagent/start`, capacity fallback at
 *    `agent/error`, sticky reset at `agent/inbox/claimed`);
 *  - HTTP routes for the right-sidebar editor.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { TeamStore } from './lib/store.js'
import { ModelCatalog } from './lib/catalog.js'
import { TeamRuntime } from './lib/controller.js'
import { SessionTeamService } from './lib/session-team.js'
import {
  PROMPT_MODE,
  ValidationError,
  describePromptChanges,
  generatePrompt,
  normalizePreset,
  snapshotPreset,
} from './lib/model.js'
import { extractToolInput } from './lib/tool-input.js'
import {
  buildMergeMessages,
  parseMergeResult,
  planPromptSync,
} from './lib/prompt-sync.js'
import { modelLabel } from './lib/catalog.js'

export const name = 'dsh-team-orchestrator'
export const inject = [
  'commands',
  'tools',
  'systemPrompt',
  'agents',
  'agentTeams',
  'subagents',
  'llm',
  'webServer',
]

const PACKAGE_NAME = 'dsh-team-orchestrator'
const PREFIX = `/plugins/${PACKAGE_NAME}`
const NOTICE_KIND = 'team-orchestrator'
const PANEL_KIND = 'teamOrchestrator'
const TOOL_NAME = 'team_orchestrator'
const INTENT_TTL_MS = 120_000
const EDIT_REQUEST_TTL_MS = 30 * 60_000

const DOCS_DIR = fileURLToPath(new URL('./docs/', import.meta.url))
const PROTOCOL_INDEX = (() => {
  try {
    return fs.readFileSync(path.join(DOCS_DIR, 'PROTOCOL.md'), 'utf8')
  } catch {
    return '团队编排协议索引暂不可读，请检查插件安装是否完整（docs/PROTOCOL.md）。'
  }
})()
const PROTOCOL_TOPICS = {
  create: { file: 'protocols/create.md', label: '新建团队', fallback: '新建团队协议暂不可读（docs/protocols/create.md）。' },
  use: { file: 'protocols/use.md', label: '使用团队', fallback: '使用团队协议暂不可读（docs/protocols/use.md）。' },
  modify: { file: 'protocols/modify.md', label: '修改团队预设', fallback: '修改团队预设协议暂不可读（docs/protocols/modify.md）。' },
}
function readProtocolTopic(topic) {
  const entry = PROTOCOL_TOPICS[topic]
  if (!entry) return null
  try {
    return fs.readFileSync(path.join(DOCS_DIR, entry.file), 'utf8')
  } catch {
    return entry.fallback
  }
}

function promptSha256(prompt) {
  return createHash('sha256').update(String(prompt ?? ''), 'utf8').digest('hex')
}

/* ------------------------------ utilities ------------------------------ */

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

function log(ctx, level, ...args) {
  try {
    if (typeof ctx.logger?.[level] === 'function') ctx.logger[level](...args)
    else (console[level] ?? console.log)(...args)
  } catch {
    /* logging must never break agent work */
  }
}

class DomainError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'DomainError'
    this.code = code
    Object.assign(this, details)
  }
}

function resolveDshHome() {
  const explicit = process.env.DSH_HOME
  if (typeof explicit === 'string' && explicit.trim().length > 0) return explicit
  return path.join(os.homedir(), '.dsh')
}

function stateFilePath() {
  return path.join(resolveDshHome(), 'data', 'team-orchestrator', 'state.json')
}

async function readJsonBody(request) {
  let raw = ''
  for await (const chunk of request) {
    raw += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    if (raw.length > 2_000_000) throw new Error('request body is too large')
  }
  if (raw.trim().length === 0) return {}
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('request body is not valid JSON')
  }
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  response.end(JSON.stringify(body))
}

function errorPayload(error) {
  const code = typeof error?.code === 'string' ? error.code : 'INTERNAL'
  const status = error instanceof ValidationError ? 200
    : error instanceof DomainError ? 200
      : 500
  const payload = { ok: false, code, error: errorText(error) }
  if (error?.currentRevision !== undefined) payload.currentRevision = error.currentRevision
  if (error?.currentPromptSha256 !== undefined) payload.currentPromptSha256 = error.currentPromptSha256
  if (error?.reason !== undefined) payload.reason = error.reason
  if (error?.changes !== undefined) payload.changes = error.changes
  if (error?.canRegenerate !== undefined) payload.canRegenerate = error.canRegenerate
  if (error?.sessionRevision !== undefined) payload.sessionRevision = error.sessionRevision
  if (error?.currentName !== undefined) payload.currentName = error.currentName
  if (error?.currentUpdatedAt !== undefined) payload.currentUpdatedAt = error.currentUpdatedAt
  return { status, payload }
}

function selectionOfAgent(agent) {
  try {
    const selection = agent?.model?.current?.()
    if (!selection?.provider || !selection?.model) return null
    return {
      provider: selection.provider,
      model: selection.model,
      ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
    }
  } catch {
    return null
  }
}

function compactRef(ref) {
  if (!ref) return null
  return {
    provider: ref.provider,
    model: ref.model,
    ...(ref.reasoningEffort ? { reasoningEffort: ref.reasoningEffort } : {}),
  }
}

function presetMeta(preset) {
  return {
    id: preset.id,
    name: preset.name,
    description: preset.description,
    memberCount: preset.members.length,
    revision: preset.revision,
    updatedAt: preset.updatedAt,
    promptMode: preset.promptMode,
  }
}

/* ----------------------------- tool draft ------------------------------ */

function makeGroupId() {
  return `g_${Math.random().toString(36).slice(2, 10)}`
}

function makeMemberId() {
  return `m_${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Convert the compact draft shape the Lead sends into the editor preset shape.
 * The draft may use `groupTitle` references and omit ids/roles/names.
 */
function prepareToolDraft(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DomainError('BAD_DRAFT', '草稿必须是一个对象')
  }
  const rawGroups = Array.isArray(raw.groups) ? raw.groups : []
  const groups = []
  const titleToId = new Map()
  for (const group of rawGroups) {
    const title = typeof group === 'string' ? group : group?.title
    const cleanTitle = typeof title === 'string' ? title.trim() : ''
    if (cleanTitle.length === 0) continue
    const id = typeof group === 'object' && typeof group.id === 'string' && group.id.trim() ? group.id.trim() : makeGroupId()
    groups.push({ id, title: cleanTitle })
    titleToId.set(cleanTitle, id)
  }
  const rawMembers = Array.isArray(raw.members) ? raw.members : []
  if (groups.length === 0) {
    const id = makeGroupId()
    groups.push({ id, title: '成员' })
    titleToId.set('成员', id)
  }
  if (rawMembers.length === 0) {
    throw new DomainError('BAD_DRAFT', '团队草稿至少需要一名成员；请先设计成员角色再打开面板')
  }
  const members = rawMembers.map((member, index) => {
    if (!member || typeof member !== 'object') {
      throw new DomainError('BAD_DRAFT', `第 ${index + 1} 名成员格式无效`)
    }
    let groupId = typeof member.groupId === 'string' ? member.groupId.trim() : ''
    if (!groups.some((group) => group.id === groupId)) {
      const byTitle = typeof member.groupTitle === 'string' ? titleToId.get(member.groupTitle.trim()) : undefined
      groupId = byTitle ?? groups[0].id
    }
    const name = typeof member.name === 'string' && member.name.trim().length > 0 ? member.name.trim() : `成员 ${index + 1}`
    const result = {
      id: typeof member.id === 'string' && member.id.trim() ? member.id.trim() : makeMemberId(),
      name,
      groupId,
      role: typeof member.role === 'string' ? member.role : '',
      deliverables: typeof member.deliverables === 'string' ? member.deliverables : '',
      boundaries: typeof member.boundaries === 'string' ? member.boundaries : '',
      models: Array.isArray(member.models) ? member.models : [],
    }
    if (typeof member.dispatchName === 'string' && member.dispatchName.trim()) result.dispatchName = member.dispatchName.trim()
    return result
  })
  return normalizePreset({
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : undefined,
    name: typeof raw.name === 'string' && raw.name.trim().length > 0 ? raw.name.trim() : '未命名团队',
    description: typeof raw.description === 'string' ? raw.description : '',
    groups,
    members,
    rootFallback: Array.isArray(raw.rootFallback) ? raw.rootFallback : [],
    promptMode: PROMPT_MODE.auto,
  })
}

/* ----------------------------- parsing / presets ----------------------- */

function resolvePresetInput(store, input) {
  const presets = store.listPresets()
  if (!input || typeof input !== 'object') throw new DomainError('BAD_REQUEST', '缺少团队预设标识')
  if (typeof input.preset_id === 'string' && input.preset_id.trim()) {
    const byId = presets.find((preset) => preset.id === input.preset_id.trim())
    if (!byId) throw new DomainError('NOT_FOUND', '找不到这个团队预设')
    return byId
  }
  if (typeof input.name === 'string' && input.name.trim()) {
    const target = input.name.trim()
    const exact = presets.filter((preset) => preset.name === target)
    if (exact.length === 1) return exact[0]
    if (exact.length > 1) throw new DomainError('AMBIGUOUS', `有多个同名团队「${target}」，请使用预设 id。`)
    const lower = presets.filter((preset) => preset.name.toLocaleLowerCase() === target.toLocaleLowerCase())
    if (lower.length === 1) return lower[0]
    const partial = presets.filter((preset) => preset.name.includes(target))
    if (partial.length === 1) return partial[0]
    if (partial.length > 1) throw new DomainError('AMBIGUOUS', `名称「${target}」匹配到多个团队：${partial.map((preset) => preset.name).join('、')}`)
    throw new DomainError('NOT_FOUND', `找不到名为「${target}」的团队预设`)
  }
  throw new DomainError('BAD_REQUEST', '缺少 preset_id 或 name')
}

/**
 * Parse `/team-use` or `/team-edit` input. Team names may be Chinese, contain spaces, or be
 * wrapped in 【】; the remainder is an optional task. A preset id is accepted
 * too (the picker writes the name so the user sees a readable command line).
 * A full name/id prefix with a separator wins over bracket/word parsing, so
 * names containing spaces or brackets still resolve correctly.
 */
function parseUseInput(store, rawInput, options = {}) {
  const command = options.command ?? '/team-use'
  const usage = options.usage ?? '/team-use <团队名称> [任务]'
  const example = options.example ?? '/team-use 全栈交付团队'
  let text = String(rawInput ?? '').trim()
  const presets = store.listPresets()
  if (text.length === 0) {
    throw new DomainError('BAD_REQUEST', `请在 ${command} 后写团队名称，例如：${example}`)
  }
  const available = () => presets.map((preset) => preset.name).join('、') || '（暂无）'

  // Complete name or id as a prefix (longest first), followed by end or a
  // separator before the optional task.
  const direct = []
  for (const preset of presets) {
    direct.push({ token: preset.name, preset })
    direct.push({ token: preset.id, preset })
  }
  direct.sort((a, b) => b.token.length - a.token.length)
  const directMatch = (value) => {
    for (const { token, preset } of direct) {
      if (!token) continue
      if (value === token) return { preset, task: '' }
      if (value.startsWith(token)) {
        const rest = value.slice(token.length)
        if (/^[\s,，:：、]/.test(rest)) return { preset, task: rest.trim() }
      }
    }
    return null
  }

  // The optional leading 「使用」 is stripped only when the raw text does not
  // itself match a preset name/id prefix (a preset may genuinely be named
  // 「使用说明…」).
  if (text.startsWith('使用')) {
    const asIs = directMatch(text)
    if (asIs) return asIs
    const stripped = text.slice(2).trim()
    if (stripped.length === 0) {
      throw new DomainError('BAD_REQUEST', `请在 ${command} 后写团队名称，例如：${example}`)
    }
    const strippedMatch = directMatch(stripped)
    if (strippedMatch) return strippedMatch
    text = stripped
  }

  // 1) Complete name or id prefix before the bracket/first-token fallbacks.
  const directResult = directMatch(text)
  if (directResult) return directResult

  // 2) Bracket form 【团队名】任务 / [团队名]任务, also tolerating a
  //    user-supplied 「团队」 suffix around a bare name.
  const bracketed = text.match(/^[【\[](.+?)[】\]]\s*(.*)$/s)
  if (bracketed) {
    const name = bracketed[1].trim().replace(/团队$/, '').trim()
    let task = bracketed[2].trim()
    if (task.startsWith('团队')) task = task.slice(2).trim()
    const matches = presets.filter((candidate) => candidate.name === name || candidate.name === `${name}团队`)
    if (matches.length > 1) throw new DomainError('AMBIGUOUS', `有多个同名团队「${name}」，请使用面板或完整名称。`)
    if (matches.length === 0) throw new DomainError('NOT_FOUND', `找不到名为「${name}」的团队预设。可用团队：${available()}`)
    return { preset: matches[0], task }
  }

  // 3) Fallback: the first whitespace-delimited token is exactly a name or id.
  const firstSpace = text.search(/\s/)
  const first = firstSpace >= 0 ? text.slice(0, firstSpace) : text
  const byToken = presets.find((candidate) => candidate.name === first || candidate.id === first)
  if (byToken) return { preset: byToken, task: firstSpace >= 0 ? text.slice(firstSpace).trim() : '' }

  throw new DomainError('NOT_FOUND', `找不到团队预设。可用团队：${available()}。用法：${usage}`)
}

/* ---------------------------- prompt sync model ------------------------ */

async function mergePromptWithModel(ctx, agent, plan, signal) {
  const selection = selectionOfAgent(agent)
  if (!selection) throw new Error('当前会话没有可用的主模型，无法让模型同步提示词')
  const [system, user] = buildMergeMessages(plan)
  const messages = [{ role: 'user', content: [{ type: 'text', text: user.content }] }]
  let text = ''
  let finish
  const stream = ctx.llm.stream({
    provider: selection.provider,
    model: selection.model,
    ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
    system: system.content,
    messages,
    signal,
  })
  for await (const chunk of stream) {
    if (chunk.type === 'text-delta') text += chunk.text
    else if (chunk.type === 'finish') finish = chunk.reason
  }
  if (finish && finish.kind !== 'stop') {
    const detail = finish.kind === 'error' || finish.kind === 'aborted'
      ? `${finish.failure?.code ?? finish.kind}: ${finish.failure?.message ?? ''}`
      : finish.kind
    throw new Error(`模型同步提示词未正常结束（${detail}）`)
  }
  const parsed = parseMergeResult(text)
  if (parsed.status === 'ok') return parsed
  if (parsed.status === 'unsafe') throw Object.assign(new Error(parsed.reason), { code: 'PROMPT_SYNC_UNSAFE', reason: parsed.reason })
  throw Object.assign(new Error(parsed.reason), { code: 'PROMPT_SYNC_FAILED' })
}

/* --------------------------------- apply ------------------------------- */

/** UI-facing binding summary: keep members/name/revision, drop the full prompt. */
function compactBindingForUi(binding) {
  if (!binding || typeof binding !== 'object') return null
  const { prompt: _prompt, promptPendingBase: _pendingBase, ...rest } = binding
  return rest
}

export function apply(ctx) {
  const store = new TeamStore(stateFilePath())
  const catalog = new ModelCatalog(ctx)
  const runtime = new TeamRuntime({ ctx, store, catalog })
  const sessionTeam = new SessionTeamService({
    ctx,
    store,
    runtime,
    mergePrompt: mergePromptWithModel,
    log: (level, ...args) => log(ctx, level, ...args),
  })
  const pending = new Map() // sessionId -> Map<intentId, {id, createdAt, view, ...payload}>
  // /team-edit -> the one pending modify request per session. The modify tool
  // only opens a draft while a matching request is alive, and consumes it on
  // success. This is the hard gate that keeps preset edits slash-command-only.
  const editRequests = new Map() // sessionId -> {id, presetId, presetName, requirement, createdAt}

  let intentSeq = 0
  let editSeq = 0

  function editRequestFor(sessionId) {
    const request = editRequests.get(sessionId)
    if (!request) return null
    if (Date.now() - request.createdAt > EDIT_REQUEST_TTL_MS) {
      editRequests.delete(sessionId)
      return null
    }
    return request
  }

  function pruneIntents(sessionId) {
    const map = pending.get(sessionId)
    if (!map) return
    const now = Date.now()
    for (const [id, entry] of map) {
      if (now - entry.createdAt > INTENT_TTL_MS) map.delete(id)
    }
    if (map.size === 0) pending.delete(sessionId)
  }

  function enqueueIntent(sessionId, payload) {
    const id = `i-${Date.now().toString(36)}-${++intentSeq}`
    let map = pending.get(sessionId)
    if (!map) {
      map = new Map()
      pending.set(sessionId, map)
    }
    map.set(id, { id, createdAt: Date.now(), ...payload })
    return id
  }

  function rootOfAgent(agent) {
    if (!agent) return undefined
    try {
      return ctx.subagents.rootOf(agent) ?? agent
    } catch {
      return agent
    }
  }

  function sessionIdOfAgent(agent) {
    const root = rootOfAgent(agent)
    return root ? String(root.id) : undefined
  }

  /**
   * Bind a preset to a Session while preserving Session-only state:
   *  - re-applying the same preset keeps session-added members;
   *  - switching to a different preset makes old extras confirmation-only;
   *  - the first team-binding baseline survives rebinds.
   */
  function bindSessionPreset(sessionId, preset, previous) {
    if (!previous) return store.bind(sessionId, preset)
    const samePreset = previous.presetId === preset.id
    const added = Array.isArray(previous.sessionAdded) ? previous.sessionAdded : []
    const addedIds = new Set(added.map((entry) => entry.memberId))
    const sessionMembers = samePreset
      ? (previous.members ?? []).filter((member) => addedIds.has(member.id))
      : []
    const sessionGroups = samePreset ? (previous.groups ?? []) : []
    const carriedAdded = samePreset
      ? added.filter((entry) => sessionMembers.some((member) => member.id === entry.memberId))
      : []
    let binding = store.bind(sessionId, preset, {
      sessionMembers,
      sessionGroups,
      sessionAdded: carriedAdded,
      sessionTeamSince: previous.sessionTeamSince,
      ignoredSessionMembers: previous.ignoredSessionMembers ?? [],
      confirmExtrasBefore: samePreset ? (previous.confirmExtrasBefore ?? 0) : Date.now(),
      promptPending: false,
      promptPendingBase: null,
      promptPendingError: null,
    })
    if (samePreset && sessionMembers.length > 0) {
      // The preset prompt only describes preset members. Session-added members
      // survived this re-apply, so mark the prompt for synchronization again.
      const base = snapshotPreset(preset)
      binding = store.updateBinding(sessionId, (next) => {
        next.promptPending = true
        next.promptPendingBase = {
          name: base.name,
          description: base.description,
          groups: base.groups,
          members: base.members,
          rootFallback: base.rootFallback,
          prompt: base.prompt,
          promptMode: base.promptMode,
        }
        next.promptPendingError = null
        return next
      })
    }
    return binding
  }

  async function activatePresetForAgent(agent, preset, { via = 'ui', signal, strictIdle = true } = {}) {
    if (!agent) throw new DomainError('NO_AGENT', '当前会话没有可用的主代理')
    const root = rootOfAgent(agent)
    const sessionId = String(root.id)
    const previous = store.getBinding(sessionId)
    const wasRunning = root.status === 'running' || runtime.liveDescendants(root).some((child) => child.status === 'running')
    if (via === 'tool') {
      // The current user turn may already be running because it asked to switch
      // teams. Still refuse when members of a previous team are actively running.
      if (runtime.liveDescendants(root).some((child) => child.status === 'running')) {
        throw new DomainError('BUSY', '当前会话仍有成员在任务中运行，请等任务结束后再切换团队')
      }
    } else if (strictIdle && wasRunning) {
      throw new DomainError('BUSY', '当前会话有任务进行中，不能切换团队；请等任务结束后再试')
    }
    try {
      if (!ctx.agentTeams.isEnabled(root)) await ctx.agentTeams.setEnabled(root, true, signal)
    } catch (error) {
      throw new DomainError('TEAM_MODE_FAILED', `无法为当前会话开启原生 Team 模式：${errorText(error)}`)
    }
    const binding = bindSessionPreset(sessionId, preset, previous)
    runtime.afterBinding(sessionId, { previousPresetId: previous?.presetId })
    return { binding, root, sessionId }
  }

  function describeActivation(binding) {
    const memberCount = binding.members.length
    const fallbackCount = binding.rootFallback.length
    const ownChains = binding.members.filter((member) => member.models.length > 0).length
    return `已启用团队「${binding.name}」（${memberCount} 名成员；${ownChains} 名有独立模型策略，其余继承主控；主控兜底 ${fallbackCount} 个）。当前会话已开启原生 Team 模式，团队提示词将在下一次请求时作为运行上下文生效（不改动系统提示词）。`
  }

  async function sendTaskFollowup(agent, task) {
    if (!task) return
    await Promise.resolve(agent.followup(createUserMessage({
      content: [{ type: 'text', text: task }],
      source: { kind: 'user' },
    })))
  }

  async function sendTeamNewFollowup(agent, requirement) {
    const text = [
      '用户请求新建一个团队预设。',
      '',
      `编排需求：${requirement}`,
      '',
      '请先调用 team_orchestrator 工具 action=help 读取索引，再按索引读取 topic="create" 的详细协议；然后按协议与用户确认团队目标、成员职责与分组。',
      '在用户明确确认方案之前，不要调用 open_draft，也不要直接打开面板。确认后再调用 open_draft。',
    ].join('\n')
    await Promise.resolve(agent.followup(createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: NOTICE_KIND, form: 'notice', summary: '新建团队：先与用户确认编排需求' },
    })))
  }

  async function sendTeamEditFollowup(agent, preset, requirement) {
    const text = [
      `用户通过 /team-edit 请求修改团队预设：「${preset.name}」（id: ${preset.id}）。`,
      '',
      `修改需求：${requirement}`,
      '',
      '请先调用 team_orchestrator 工具 action=help 读取索引；再调用 action=help, args={topic:"modify"} 读取修改协议。',
      '按修改协议先读取当前预设与提示词，再按要求生成完整的新草稿并调用 open_modify_draft。不要直接改预设库或声称已经保存；工具只会打开右侧未保存草稿，由用户核对后手动保存。',
    ].join('\n')
    await Promise.resolve(agent.followup(createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: NOTICE_KIND, form: 'notice', summary: `修改团队预设：${preset.name}` },
    })))
  }

  /* ------------------------------ tool -------------------------------- */

  const tool = defineTool({
    name: TOOL_NAME,
    description: '团队编排入口：仅当用户要求新建、使用或修改团队预设（含 /team-edit 请求）时调用；先 action=help 读取索引，再按索引读取对应详细协议。普通对话不要调用。',
    host: 'independent',
    parameters: {
      action: {
        type: 'string',
        required: true,
        description: '动作名；先调用 help 读取索引。',
      },
      args: {
        type: 'json',
        description: '动作参数对象；按索引与对应详细协议填写。',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    isConcurrencySafe: () => false,
    async execute(rawArgs, exec) {
      const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
      const action = String(args.action ?? '')
      const input = extractToolInput(args)
      const agent = exec.agent
      const root = rootOfAgent(agent)
      if (action === 'help') {
        const topic = typeof input.topic === 'string' ? input.topic.trim().toLowerCase() : ''
        if (!topic) return PROTOCOL_INDEX
        const text = readProtocolTopic(topic)
        if (text === null) {
          throw new DomainError('BAD_REQUEST', `未知协议主题「${topic}」。可用的 topic：create、use、modify；先调用 action=help 查看索引。`)
        }
        return text
      }
      if (action === 'list_presets') {
        return JSON.stringify({ presets: store.listPresets().map(presetMeta) }, null, 2)
      }
      if (action === 'get_preset') {
        const preset = resolvePresetInput(store, input)
        return JSON.stringify({ preset, prompt_sha256: promptSha256(preset.prompt) }, null, 2)
      }
      if (!root) throw new Error('当前没有会话，无法打开团队面板')
      const sessionId = String(root.id)
      if (action === 'open_home') {
        enqueueIntent(sessionId, { view: 'home' })
        return '已请求在右侧栏打开团队编排首页。'
      }
      if (action === 'open_draft') {
        const draft = prepareToolDraft(input.draft ?? input)
        enqueueIntent(sessionId, { view: 'draft', draft })
        return `已在右侧栏打开团队草稿「${draft.name}」（${draft.members.length} 名成员）。请告诉用户可以在面板里调整节点、模型与提示词，并点击保存。草稿尚未保存。`
      }
      if (action === 'open_preset') {
        const preset = resolvePresetInput(store, input)
        enqueueIntent(sessionId, { view: 'preset', presetId: preset.id })
        return `已在右侧栏打开预设「${preset.name}」的编辑页。`
      }
      if (action === 'apply_preset') {
        const preset = resolvePresetInput(store, input)
        const result = await activatePresetForAgent(root, preset, { via: 'tool', signal: exec.signal, strictIdle: false })
        return `${describeActivation(result.binding)}\n如果用户这条消息同时给出了任务，请立即以该团队主控身份开始工作；如果只是要求启用团队，简短确认即可。`
      }
      if (action === 'open_modify_draft') {
        const target = resolvePresetInput(store, {
          preset_id: input.preset_id,
          ...(input.name !== undefined ? { name: input.name } : {}),
        })
        const editRequest = editRequestFor(sessionId)
        if (!editRequest) {
          throw new DomainError('EDIT_NOT_REQUESTED', '当前会话没有待处理的修改请求。修改预设只能由用户先执行 /team-edit 触发；请让用户运行 /team-edit，选择预设并填写修改需求。')
        }
        if (editRequest.presetId !== target.id) {
          throw new DomainError('EDIT_REQUEST_MISMATCH', `待处理的修改请求针对的是「${editRequest.presetName}」（${editRequest.presetId}），不是「${target.name}」（${target.id}）。请按用户通过 /team-edit 选择的预设修改，或让用户重新执行 /team-edit。`)
        }
        const current = store.getPreset(target.id)
        if (!current) throw new DomainError('NOT_FOUND', '找不到这个团队预设')
        const currentHash = promptSha256(current.prompt)
        const baseRevision = Number(input.base_revision)
        const suppliedHash = typeof input.prompt_sha256 === 'string' ? input.prompt_sha256.trim().toLowerCase() : ''
        if (!Number.isSafeInteger(baseRevision) || baseRevision <= 0) {
          throw new DomainError('BAD_REQUEST', 'open_modify_draft 需要 base_revision（正整数）；请先调用 get_preset 读取当前的 revision。')
        }
        if (!/^[0-9a-f]{64}$/.test(suppliedHash)) {
          throw new DomainError('BAD_REQUEST', 'open_modify_draft 需要 prompt_sha256（64 位十六进制）；请先调用 get_preset 读取当前提示词的哈希。')
        }
        if (baseRevision !== current.revision || suppliedHash !== currentHash) {
          throw new DomainError('STALE_PRESET', `预设「${current.name}」在你读取后已发生变化，或 base_revision / prompt_sha256 与当前值不一致。请重新调用 get_preset 读取最新的 preset、revision 与 prompt_sha256，再基于最新提示词修改。`, { currentRevision: current.revision, currentPromptSha256: currentHash })
        }
        const rawDraft = input.draft
        if (!rawDraft || typeof rawDraft !== 'object' || Array.isArray(rawDraft)) {
          throw new DomainError('BAD_REQUEST', 'open_modify_draft 需要 draft 对象（完整的新预设）')
        }
        if (typeof rawDraft.prompt !== 'string' || rawDraft.prompt.trim().length === 0) {
          throw new DomainError('PROMPT_REQUIRED', '修改预设必须提交完整的新提示词（draft.prompt）。请先读取当前提示词，按需求在原文上增删/改写，不要留空让插件自动生成。')
        }
        // Keep identity/lineage from the stored preset; the model only supplies
        // the new content of user-editable fields.
        const normalized = normalizePreset({
          ...rawDraft,
          id: current.id,
          revision: current.revision,
          createdAt: current.createdAt,
          updatedAt: current.updatedAt,
        })
        if (store.nameTaken(normalized.name, current.id)) {
          throw new DomainError('DUPLICATE_NAME', `已存在名为「${normalized.name}」的团队预设，请换一个名称。`)
        }
        const configChanges = describePromptChanges(current, normalized)
        const promptChanged = normalized.prompt !== current.prompt
        if (configChanges.length > 0 && !promptChanged) {
          throw new DomainError('PROMPT_UPDATE_REQUIRED', `编排已发生变化（${configChanges.length} 项），但提交的提示词与旧提示词完全相同。请先读取旧提示词，按修改需求同步增删/改写提示词后再提交。`, { changes: configChanges })
        }
        normalized.promptMode = promptChanged ? PROMPT_MODE.manual : current.promptMode
        editRequests.delete(sessionId)
        enqueueIntent(sessionId, { view: 'edit-draft', draft: normalized })
        return `已将修改后的「${normalized.name}」作为未保存草稿打开到右侧栏（基于 revision ${current.revision}）。请告诉用户你改了哪些地方，并请其在面板核对后手动点击保存；你尚未保存任何改动。`
      }
      throw new Error(`未知动作：${action}。请先调用 action=help 查看协议。`)
    },
  })

  /* ---------------------------- commands ------------------------------ */

  const teamNewCommand = {
    name: 'team-new',
    description: '新建团队预设：描述你的编排需求，助手会先与你确认方案，再打开右侧编排面板。',
    input: { hint: '<编排需求>' },
    handler: async ({ agent, rawInput }) => {
      const requirement = String(rawInput ?? '').trim()
      if (!requirement) {
        return { kind: 'error', text: '请写下你的编排需求，例如：/team-new 一个负责后端实现和代码评审的团队' }
      }
      try {
        await sendTeamNewFollowup(agent, requirement)
        return { kind: 'success', text: '已收到新建团队需求。助手会先与你确认编排方案；确认后才会打开右侧编排面板。' }
      } catch (error) {
        return { kind: 'error', text: `无法启动团队编排对话：${errorText(error)}` }
      }
    },
  }

  const teamUseCommand = {
    name: 'team-use',
    description: '使用已保存的团队预设：绑定当前会话、开启原生 Team 模式并注入团队提示词；可在名称后附任务。',
    input: { hint: '<团队名称> [任务]' },
    handler: async ({ agent, rawInput, signal }) => {
      try {
        const { preset, task } = parseUseInput(store, rawInput)
        const root = rootOfAgent(agent)
        const result = await activatePresetForAgent(root, preset, { via: 'command', signal })
        let text = describeActivation(result.binding)
        if (task) {
          await sendTaskFollowup(root, task)
          text += ' 已把附带任务交给主控开始执行。'
        } else {
          text += ' 下一条任务将按该团队执行。'
        }
        return { kind: 'success', text }
      } catch (error) {
        return { kind: 'error', text: errorText(error) }
      }
    },
  }

  const teamEditCommand = {
    name: 'team-edit',
    description: '修改已保存的团队预设：先选预设再写修改需求，助手会读取当前提示词生成修改草稿，在右侧栏由你核对保存。',
    input: { hint: '<预设名> <修改需求>' },
    handler: async ({ agent, rawInput }) => {
      try {
        const { preset, task } = parseUseInput(store, rawInput, {
          command: '/team-edit',
          usage: '/team-edit <预设名> <修改需求>',
          example: '/team-edit 全栈交付团队 把后端开发的职责改为负责接口与数据库，并同步更新提示词',
        })
        const requirement = task.trim()
        if (!requirement) {
          return { kind: 'error', text: '请在预设名称后写修改需求，例如：/team-edit 全栈交付团队 增加一名前端开发并更新提示词' }
        }
        const root = rootOfAgent(agent)
        if (!root) return { kind: 'error', text: '当前没有会话，无法修改团队预设' }
        const sessionId = String(root.id)
        editRequests.set(sessionId, {
          id: `e-${Date.now().toString(36)}-${++editSeq}`,
          sessionId,
          presetId: preset.id,
          presetName: preset.name,
          requirement,
          createdAt: Date.now(),
        })
        await sendTeamEditFollowup(root, preset, requirement)
        return { kind: 'success', text: `已收到修改「${preset.name}」的需求。助手会读取当前提示词并生成修改草稿，在右侧栏打开供你核对保存；不会直接改库。` }
      } catch (error) {
        return { kind: 'error', text: errorText(error) }
      }
    },
  }

  /* ---------------------------- HTTP routes --------------------------- */

  async function saveFromDraft(body) {
    const draft = body.draft
    const previous = body.previous && typeof body.previous === 'object' ? body.previous : null
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
    if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
      throw new DomainError('BAD_REQUEST', '缺少团队草稿')
    }
    if (body.promptConfirmed !== true) {
      const plan = planPromptSync(previous, draft)
      if (plan.action === 'regenerate') {
        return { ok: true, needsPromptSync: true, proposedPrompt: plan.prompt, promptMode: PROMPT_MODE.auto, changes: plan.changes, mode: 'generated' }
      }
      if (plan.action === 'merge') {
        const agent = sessionId ? ctx.agents.get(sessionId) : undefined
        if (!agent) {
          throw new DomainError('PROMPT_SYNC_FAILED', '当前会话没有在线主代理，无法用模型同步提示词。可以手动修改提示词，或一键按新编排重新生成。', { canRegenerate: true, changes: plan.changes })
        }
        try {
          const signal = AbortSignal.timeout(90_000)
          const result = await mergePromptWithModel(ctx, agent, plan, signal)
          return {
            ok: true,
            needsPromptSync: true,
            proposedPrompt: result.prompt,
            promptMode: PROMPT_MODE.manual,
            changes: plan.changes,
            mode: 'llm',
          }
        } catch (error) {
          const code = error?.code === 'PROMPT_SYNC_UNSAFE' ? 'PROMPT_SYNC_UNSAFE' : 'PROMPT_SYNC_FAILED'
          throw new DomainError(code, `提示词未能自动同步：${errorText(error)}。请手动修改提示词，或一键按新编排重新生成。`, {
            canRegenerate: true,
            changes: plan.changes,
          })
        }
      }
    }
    const normalized = normalizePreset(draft)
    if (previous && Number.isSafeInteger(previous.revision) && previous.id && normalized.id === previous.id) {
      // expectedRevision is enforced by the store.
    }
    const saved = store.savePreset(normalized, { expectedRevision: previous?.id === normalized.id ? previous?.revision : undefined })
    return { ok: true, needsPromptSync: false, preset: saved }
  }

  async function handleApi(request, response, pathname) {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (request.method === 'GET' && pathname.endsWith('/models')) {
      try {
        const snapshot = await catalog.get({ force: url.searchParams.get('refresh') === '1' })
        sendJson(response, 200, { ok: true, ...snapshot })
      } catch (error) {
        const payload = errorPayload(error)
        sendJson(response, payload.status, payload.payload)
      }
      return
    }
    if (request.method === 'GET' && pathname.endsWith('/presets')) {
      try {
        const sessionId = url.searchParams.get('sessionId') ?? ''
        const presets = store.listPresets().map((preset) => ({
          id: preset.id,
          name: preset.name,
          description: preset.description,
          memberCount: preset.members.length,
          revision: preset.revision,
          updatedAt: preset.updatedAt,
        }))
        const activePresetId = sessionId ? (store.getBinding(sessionId)?.presetId ?? null) : null
        sendJson(response, 200, { ok: true, presets, activePresetId })
      } catch (error) {
        const payload = errorPayload(error)
        sendJson(response, payload.status, payload.payload)
      }
      return
    }
    if (request.method === 'GET' && pathname.endsWith('/state')) {
      const sessionId = url.searchParams.get('sessionId') ?? ''
      try {
        store.reload()
        if (sessionId) {
          try { await sessionTeam.syncSession(sessionId) } catch (error) { log(ctx, 'warn', '[team-orchestrator] state session-team sync:', errorText(error)) }
        }
        const root = sessionId ? ctx.agents.get(sessionId) : undefined
        sendJson(response, 200, {
          ok: true,
          sessionId,
          presets: store.listPresets(),
          active: sessionId ? store.getBinding(sessionId) ?? null : null,
          runtime: sessionId ? await runtime.runtimeView(sessionId) : null,
          sessionTeam: sessionId ? await sessionTeam.sessionState(sessionId) : null,
          session: {
            busy: sessionId ? runtime.isBusy(sessionId) : false,
            rootModel: selectionOfAgent(root),
            hasAgent: Boolean(root),
          },
        })
      } catch (error) {
        const payload = errorPayload(error)
        sendJson(response, payload.status, payload.payload)
      }
      return
    }
    if (request.method === 'GET' && pathname.endsWith('/inbox')) {
      const sessionId = url.searchParams.get('sessionId') ?? ''
      try {
        pruneIntents(sessionId)
        if (sessionId) {
          try { await sessionTeam.syncSession(sessionId) } catch (error) { log(ctx, 'warn', '[team-orchestrator] inbox session-team sync:', errorText(error)) }
        }
        const requests = [...(pending.get(sessionId)?.values() ?? [])]
        const root = sessionId ? ctx.agents.get(sessionId) : undefined
        sendJson(response, 200, {
          ok: true,
          requests,
          active: sessionId ? compactBindingForUi(store.getBinding(sessionId)) : null,
          runtime: sessionId ? await runtime.runtimeView(sessionId) : null,
          sessionTeam: sessionId ? await sessionTeam.sessionState(sessionId) : null,
          session: {
            busy: sessionId ? runtime.isBusy(sessionId) : false,
            rootModel: selectionOfAgent(root),
            hasAgent: Boolean(root),
          },
        })
      } catch (error) {
        const payload = errorPayload(error)
        sendJson(response, payload.status, payload.payload)
      }
      return
    }
    if (request.method !== 'POST') {
      sendJson(response, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Method not allowed' })
      return
    }
    let body
    try {
      body = await readJsonBody(request)
      if (body === null) throw new Error('request body must be a JSON object')
    } catch (error) {
      sendJson(response, 400, { ok: false, code: 'BAD_REQUEST', error: errorText(error) })
      return
    }
    try {
      if (pathname.endsWith('/ui/ack')) {
        const sessionId = String(body.sessionId ?? '')
        const requestId = String(body.requestId ?? '')
        pending.get(sessionId)?.delete(requestId)
        sendJson(response, 200, { ok: true })
        return
      }
      if (pathname.endsWith('/session-team/save')) {
        const sessionId = String(body.sessionId ?? '')
        if (!sessionId) throw new DomainError('BAD_REQUEST', '缺少 sessionId')
        const previous = body.previous && typeof body.previous === 'object' ? body.previous : null
        const draft = body.draft
        if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw new DomainError('BAD_REQUEST', '缺少会话团队草稿')
        if (body.promptConfirmed !== true) {
          const plan = planPromptSync(previous, draft)
          if (plan.action === 'regenerate') {
            sendJson(response, 200, { ok: true, needsPromptSync: true, proposedPrompt: plan.prompt, promptMode: PROMPT_MODE.auto, changes: plan.changes, mode: 'generated' })
            return
          }
          if (plan.action === 'merge') {
            const agent = ctx.agents.get(sessionId)
            if (!agent) {
              throw new DomainError('PROMPT_SYNC_FAILED', '当前会话没有在线主代理，无法用模型同步提示词。可以手动修改提示词，或一键按新编排重新生成。', { canRegenerate: true, changes: plan.changes })
            }
            try {
              const result = await mergePromptWithModel(ctx, agent, plan, AbortSignal.timeout(90_000))
              sendJson(response, 200, { ok: true, needsPromptSync: true, proposedPrompt: result.prompt, promptMode: PROMPT_MODE.manual, changes: plan.changes, mode: 'llm' })
            } catch (error) {
              const code = error?.code === 'PROMPT_SYNC_UNSAFE' ? 'PROMPT_SYNC_UNSAFE' : 'PROMPT_SYNC_FAILED'
              throw new DomainError(code, `提示词未能自动同步：${errorText(error)}。请手动修改提示词，或一键按新编排重新生成。`, { canRegenerate: true, changes: plan.changes })
            }
            return
          }
        }
        const normalized = normalizePreset(draft)
        sendJson(response, 200, await sessionTeam.saveDraft(sessionId, normalized, { expectedUpdatedAt: body.expectedUpdatedAt }))
        return
      }
      if (pathname.endsWith('/session-team/sync-preview')) {
        const sessionId = String(body.sessionId ?? '')
        if (!sessionId) throw new DomainError('BAD_REQUEST', '缺少 sessionId')
        sendJson(response, 200, await sessionTeam.previewSync(sessionId, { regenerate: body.regenerate === true }))
        return
      }
      if (pathname.endsWith('/session-team/sync-confirm')) {
        const sessionId = String(body.sessionId ?? '')
        if (!sessionId) throw new DomainError('BAD_REQUEST', '缺少 sessionId')
        sendJson(response, 200, await sessionTeam.confirmSync(sessionId, body))
        return
      }
      if (pathname.endsWith('/session-team/freeze')) {
        const sessionId = String(body.sessionId ?? '')
        if (!sessionId) throw new DomainError('BAD_REQUEST', '缺少 sessionId')
        sendJson(response, 200, await sessionTeam.freeze(sessionId, {
          expectedPresetRevision: Number.isSafeInteger(body.expectedPresetRevision) ? body.expectedPresetRevision : undefined,
          force: body.force === true,
        }))
        return
      }
      if (pathname.endsWith('/session-team/save-as')) {
        const sessionId = String(body.sessionId ?? '')
        if (!sessionId) throw new DomainError('BAD_REQUEST', '缺少 sessionId')
        sendJson(response, 200, await sessionTeam.saveAs(sessionId, { name: body.name }))
        return
      }
      if (pathname.endsWith('/settings')) {
        const sessionId = String(body.sessionId ?? '')
        if (typeof body.autoFollowSessionTeam !== 'boolean') throw new DomainError('BAD_REQUEST', '缺少 autoFollowSessionTeam 布尔值')
        const settings = store.setSettings({ autoFollowSessionTeam: body.autoFollowSessionTeam })
        if (settings.autoFollowSessionTeam && sessionId) {
          try { await sessionTeam.syncSession(sessionId) } catch (error) { log(ctx, 'warn', '[team-orchestrator] settings session-team sync:', errorText(error)) }
        }
        const active = sessionId ? store.getBinding(sessionId) ?? null : null
        sendJson(response, 200, {
          ok: true,
          settings,
          active,
          runtime: sessionId ? await runtime.runtimeView(sessionId) : null,
          sessionTeam: sessionId ? await sessionTeam.sessionState(sessionId) : null,
        })
        return
      }
      if (pathname.endsWith('/save')) {
        sendJson(response, 200, await saveFromDraft(body))
        return
      }
      if (pathname.endsWith('/prompt/generate')) {
        const draft = body.draft
        if (!draft || typeof draft !== 'object') throw new DomainError('BAD_REQUEST', '缺少团队草稿')
        const normalized = normalizePreset({ ...draft, name: draft.name?.trim() || '未命名团队' })
        sendJson(response, 200, { ok: true, prompt: generatePrompt(normalized), promptMode: PROMPT_MODE.auto })
        return
      }
      if (pathname.endsWith('/duplicate')) {
        const id = String(body.id ?? '')
        const preset = store.duplicatePreset(id, body.name)
        sendJson(response, 200, { ok: true, preset })
        return
      }
      if (pathname.endsWith('/delete')) {
        const id = String(body.id ?? '')
        const removed = store.deletePreset(id)
        sendJson(response, 200, { ok: true, removed: { id: removed.id, name: removed.name } })
        return
      }
      if (pathname.endsWith('/apply')) {
        const sessionId = String(body.sessionId ?? '')
        const agent = ctx.agents.get(sessionId)
        if (!agent) throw new DomainError('NO_AGENT', '当前会话没有在线主代理')
        const preset = resolvePresetInput(store, { preset_id: body.presetId })
        const result = await activatePresetForAgent(agent, preset, { via: 'ui' })
        sendJson(response, 200, { ok: true, active: result.binding, runtime: await runtime.runtimeView(sessionId) })
        return
      }
      if (pathname.endsWith('/override')) {
        const sessionId = String(body.sessionId ?? '')
        const nodeKey = String(body.nodeKey ?? '')
        const action = String(body.action ?? '')
        if (nodeKey !== 'root' && !nodeKey) throw new DomainError('BAD_REQUEST', '缺少节点')
        if (action !== 'pin' && action !== 'restore') throw new DomainError('BAD_REQUEST', '不支持的操作')
        const runtimeView = await runtime.manualOverride(sessionId, nodeKey, action, compactRef(body.model))
        sendJson(response, 200, { ok: true, runtime: runtimeView })
        return
      }
      sendJson(response, 404, { ok: false, code: 'NOT_FOUND', error: 'Unknown team-orchestrator route' })
    } catch (error) {
      const payload = errorPayload(error)
      if (payload.status === 500) log(ctx, 'warn', '[team-orchestrator] route error:', errorText(error))
      sendJson(response, payload.status, payload.payload)
    }
  }

  /* ----------------------------- registration ------------------------- */

  // Team prompt is delivered as a runtime-context snapshot (a sourced user-role
  // message appended at the tail by DSH), NOT as a system-prompt section. The
  // system prompt therefore stays byte-identical when a team is applied, edited
  // or switched; only the appended snapshot changes, preserving the cached
  // prefix. `interpolate: false` keeps literal `{{...}}` in team prompts safe,
  // and `required: true` keeps the charter even when optional runtime context is
  // suppressed. DSH re-injects the current snapshot after compaction.
  ctx.effect(() => ctx.systemPrompt.context({
    name: 'team-orchestrator:prompt',
    order: 126,
    interpolate: false,
    required: true,
    text: (context) => {
      const sessionId = context?.session?.id
      if (sessionId === undefined) return ''
      const binding = store.peekBinding(String(sessionId))
      return binding?.prompt ?? ''
    },
  }), 'team-orchestrator: team prompt runtime context')

  ctx.effect(() => {
    const disposers = []
    disposers.push(ctx.commands.register(teamNewCommand))
    disposers.push(ctx.commands.register(teamUseCommand))
    disposers.push(ctx.commands.register(teamEditCommand))
    try {
      disposers.push(ctx.tools.register(tool))
    } catch (error) {
      log(ctx, 'warn', '[team-orchestrator] tool registration warning:', errorText(error))
      throw error
    }
    return () => {
      for (const dispose of disposers) {
        try { dispose() } catch { /* ignore */ }
      }
    }
  }, 'team-orchestrator: tool and commands')

  ctx.effect(() => {
    const onError = ctx.on('agent/error', (payload) => {
      try { runtime.handleAgentError(payload) } catch (error) { log(ctx, 'warn', '[team-orchestrator] error handler:', errorText(error)) }
    })
    const onClaimed = ctx.on('agent/inbox/claimed', (payload) => {
      try { runtime.handleInboxClaimed(payload) } catch (error) { log(ctx, 'warn', '[team-orchestrator] claimed handler:', errorText(error)) }
    })
    const onDiscarded = ctx.on('agent/inbox/discarded', (payload) => {
      try { runtime.handleInboxDiscarded(payload) } catch (error) { log(ctx, 'warn', '[team-orchestrator] discarded handler:', errorText(error)) }
    })
    const onSubagentStart = ctx.on('subagent/start', (info) => {
      try { runtime.handleSubagentStart(info) } catch (error) { log(ctx, 'warn', '[team-orchestrator] subagent/start handler:', errorText(error)) }
    })
    const onSessionEvent = ctx.on('session/event', (session, event) => {
      try { runtime.handleSessionEvent(session, event) } catch (error) { log(ctx, 'warn', '[team-orchestrator] session/event handler:', errorText(error)) }
      try {
        if (event?.type === 'subagent/catalog') void sessionTeam.handleCatalogEvent(session, event)
        else if (event?.type === 'turn/start') void sessionTeam.handleSessionActivity(session, event)
      } catch (error) {
        log(ctx, 'warn', '[team-orchestrator] session/event session-team handler:', errorText(error))
      }
    }, { global: true })
    const onCreated = ctx.on('agent/created', async ({ agent, source, signal }) => {
      try {
        const binding = store.getBinding(String(agent.id))
        if (!binding) return
        if (agent.session?.header?.origin === 'subagent') return
        runtime.ensureRootAgent(agent, source)
        if (!ctx.agentTeams.isEnabled(agent)) await ctx.agentTeams.setEnabled(agent, true, signal)
      } catch (error) {
        log(ctx, 'warn', '[team-orchestrator] agent/created handler:', errorText(error))
      }
    })
    const onDisposed = ctx.on('agent/disposed', ({ agent }) => {
      try { runtime.handleAgentDisposed(agent) } catch { /* ignore */ }
    })
    const onAdapters = ctx.on('llm/adapters-updated', () => catalog.invalidate())
    const onModels = ctx.on('llm/models-updated', () => catalog.invalidate())
    return () => {
      for (const dispose of [onError, onClaimed, onDiscarded, onSubagentStart, onSessionEvent, onCreated, onDisposed, onAdapters, onModels]) {
        try { dispose() } catch { /* ignore */ }
      }
    }
  }, 'team-orchestrator: runtime listeners')

  ctx.effect(() => {
    const disposers = []
    const handle = async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      await handleApi(req, res, url.pathname)
    }
    const route = (suffix) => {
      disposers.push(ctx.webServer.register({
        kind: 'exact',
        path: `${PREFIX}${suffix}`,
        handler: handle,
      }))
    }
    for (const suffix of [
      '/models', '/presets', '/state', '/inbox', '/ui/ack', '/save', '/prompt/generate', '/duplicate', '/delete', '/apply', '/override',
      '/settings', '/session-team/save', '/session-team/sync-preview', '/session-team/sync-confirm', '/session-team/freeze', '/session-team/save-as',
    ]) {
      route(suffix)
    }
    return () => {
      for (const dispose of disposers) {
        try { dispose() } catch { /* ignore */ }
      }
      pending.clear()
    }
  }, 'team-orchestrator: HTTP routes')

  // Agents that predate this plugin load never emit agent/created.
  try {
    for (const agent of ctx.agents.list()) {
      const binding = store.getBinding(String(agent.id))
      if (!binding) continue
      if (agent.session?.header?.origin === 'subagent') continue
      runtime.ensureRootAgent(agent, 'sync')
      if (!ctx.agentTeams.isEnabled(agent)) {
        ctx.agentTeams.setEnabled(agent, true).catch((error) => {
          log(ctx, 'warn', '[team-orchestrator] initial Team enable failed:', errorText(error))
        })
      }
    }
  } catch (error) {
    log(ctx, 'warn', '[team-orchestrator] initial runtime sync:', errorText(error))
  }
}
