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
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { TeamStore } from './lib/store.js'
import { ModelCatalog } from './lib/catalog.js'
import { TeamRuntime } from './lib/controller.js'
import {
  PROMPT_MODE,
  ValidationError,
  generatePrompt,
  normalizePreset,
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

const PROTOCOL_FILE = fileURLToPath(new URL('./docs/PROTOCOL.md', import.meta.url))
const PROTOCOL_TEXT = (() => {
  try {
    return fs.readFileSync(PROTOCOL_FILE, 'utf8')
  } catch {
    return '团队编排协议文档暂不可读，请检查插件安装是否完整（docs/PROTOCOL.md）。'
  }
})()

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
  if (error?.reason !== undefined) payload.reason = error.reason
  if (error?.changes !== undefined) payload.changes = error.changes
  if (error?.canRegenerate !== undefined) payload.canRegenerate = error.canRegenerate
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
 * Parse `/team-use` input. Team names may be Chinese, contain spaces, or be
 * wrapped in 【】; the remainder is an optional task. A preset id is accepted
 * too (the picker writes the name so the user sees a readable command line).
 * A full name/id prefix with a separator wins over bracket/word parsing, so
 * names containing spaces or brackets still resolve correctly.
 */
function parseUseInput(store, rawInput) {
  let text = String(rawInput ?? '').trim()
  const presets = store.listPresets()
  if (text.length === 0) {
    throw new DomainError('BAD_REQUEST', '请在 /team-use 后写团队名称，例如：/team-use 全栈交付团队')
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
      throw new DomainError('BAD_REQUEST', '请在 /team-use 后写团队名称，例如：/team-use 全栈交付团队')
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

  throw new DomainError('NOT_FOUND', `找不到团队预设。可用团队：${available()}。用法：/team-use <团队名称> [任务]`)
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

export function apply(ctx) {
  const store = new TeamStore(stateFilePath())
  const catalog = new ModelCatalog(ctx)
  const runtime = new TeamRuntime({ ctx, store, catalog })
  const pending = new Map() // sessionId -> Map<intentId, {id, createdAt, view, ...payload}>

  let intentSeq = 0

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
    const binding = store.bind(sessionId, preset)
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
      '请先调用 team_orchestrator 工具，action=help，读取完整协议；然后按协议与用户确认团队目标、成员职责与分组。',
      '在用户明确确认方案之前，不要调用 open_draft，也不要直接打开面板。确认后再调用 open_draft。',
    ].join('\n')
    await Promise.resolve(agent.followup(createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: NOTICE_KIND, form: 'notice', summary: '新建团队：先与用户确认编排需求' },
    })))
  }

  /* ------------------------------ tool -------------------------------- */

  const tool = defineTool({
    name: TOOL_NAME,
    description: [
      '团队编排入口：要新建、编辑或使用团队预设时，先调用 action=help 读取 docs/PROTOCOL.md 完整协议；普通对话不要调用。',
      '动作：help / list_presets / get_preset / open_home / open_draft / open_preset / apply_preset。',
      '参数：help、list_presets、open_home 无需额外参数；get_preset、open_preset、apply_preset 需 preset_id 或 name；open_draft 需 draft 对象（name、groups:[{title}]、members:[{name,groupTitle,role,deliverables?,boundaries?,models?}]，至少 1 名成员；新建时 models 留空，交付物与边界默认留空）。',
      '动作参数可放在 args 字段内（协议写法），也可直接平铺在工具参数中；新建团队必须先与用户确认方案再调用 open_draft，且不要代用户保存。',
    ].join(' '),
    host: 'independent',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['help', 'list_presets', 'get_preset', 'open_home', 'open_draft', 'open_preset', 'apply_preset'],
        description: '动作名；首次先调用 help。',
      },
      args: {
        type: 'json',
        description: '动作参数对象；字段与取值见 help 返回的协议。',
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
      if (action === 'help') return PROTOCOL_TEXT
      if (action === 'list_presets') {
        return JSON.stringify({ presets: store.listPresets().map(presetMeta) }, null, 2)
      }
      if (action === 'get_preset') {
        return JSON.stringify({ preset: resolvePresetInput(store, input) }, null, 2)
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
        const root = sessionId ? ctx.agents.get(sessionId) : undefined
        sendJson(response, 200, {
          ok: true,
          sessionId,
          presets: store.listPresets(),
          active: store.getBinding(sessionId) ?? null,
          runtime: sessionId ? runtime.runtimeView(sessionId) : null,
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
        const requests = [...(pending.get(sessionId)?.values() ?? [])]
        const root = sessionId ? ctx.agents.get(sessionId) : undefined
        sendJson(response, 200, {
          ok: true,
          requests,
          runtime: sessionId ? runtime.runtimeView(sessionId) : null,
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
        sendJson(response, 200, { ok: true, active: result.binding, runtime: runtime.runtimeView(sessionId) })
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
    for (const suffix of ['/models', '/presets', '/state', '/inbox', '/ui/ack', '/save', '/prompt/generate', '/duplicate', '/delete', '/apply', '/override']) {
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
