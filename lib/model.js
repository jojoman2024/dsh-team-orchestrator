/**
 * Pure data model for team presets.
 *
 * This module is shared by the host plugin, the client-facing HTTP routes and
 * the unit tests. It deliberately has no dependency on DSH or on the DOM.
 */
import { randomUUID } from 'node:crypto'

export const PRESET_SCHEMA_VERSION = 1

export const LIMITS = Object.freeze({
  name: 80,
  description: 600,
  groupTitle: 80,
  memberName: 60,
  responsibility: 2000,
  deliverables: 2000,
  boundaries: 2000,
  prompt: 120000,
  chain: 32,
})

export const PROMPT_MODE = Object.freeze({
  auto: 'auto',
  manual: 'manual',
})

export class ValidationError extends Error {
  constructor(message, code = 'VALIDATION') {
    super(message)
    this.name = 'ValidationError'
    this.code = code
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value, max, label, { required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw new ValidationError(`${label}不能为空`)
    return ''
  }
  if (typeof value !== 'string') throw new ValidationError(`${label}必须是文本`)
  const trimmed = value.trim()
  if (required && trimmed.length === 0) throw new ValidationError(`${label}不能为空`)
  if (trimmed.length > max) throw new ValidationError(`${label}不能超过 ${max} 个字符`)
  return trimmed
}

export function newId(prefix) {
  return `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 10)}`
}

/** Turn ASCII-ish display names into a stable native-agent name seed. */
export function asciiNameSeed(displayName) {
  const folded = String(displayName ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
  if (!/^[\x00-\x7f]*$/.test(folded)) return ''
  const slug = folded.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24)
  if (!/^[a-z]/.test(slug)) return ''
  return slug
}

/**
 * Native subagent names are 1-32 lowercase letters/digits/hyphens, start with
 * a letter, and may not be `lead`. Generated names are ASCII even when the
 * visible role name is Chinese.
 */
export function uniqueDispatchName(displayName, used, fallbackIndex = 1) {
  const taken = used instanceof Set ? used : new Set(used ?? [])
  let base = asciiNameSeed(displayName)
  if (base.length === 0 || base === 'lead') base = `member-${Math.max(1, fallbackIndex)}`
  if (base === 'lead') base = 'member-1'
  let candidate = base
  let suffix = 2
  while (taken.has(candidate) || candidate === 'lead') {
    const suffixText = `-${suffix}`
    candidate = `${base.slice(0, 32 - suffixText.length)}${suffixText}`
    suffix += 1
  }
  return candidate
}

export function validateDispatchName(value) {
  return typeof value === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(value) && value !== 'lead'
}

export function normalizeModelRef(raw, label = '模型') {
  if (!isObject(raw)) throw new ValidationError(`${label}格式无效`)
  const provider = text(raw.provider, 120, `${label}的 provider`, { required: true })
  const model = text(raw.model, 200, `${label}的模型 id`, { required: true })
  let reasoningEffort = ''
  if (raw.reasoningEffort !== undefined && raw.reasoningEffort !== null) {
    reasoningEffort = text(raw.reasoningEffort, 40, `${label}的思考强度`)
  }
  const ref = { provider, model }
  if (reasoningEffort.length > 0) ref.reasoningEffort = reasoningEffort
  return ref
}

function normalizeModelChain(raw, label) {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new ValidationError(`${label}必须是模型列表`)
  if (raw.length > LIMITS.chain) throw new ValidationError(`${label}最多配置 ${LIMITS.chain} 个模型`)
  const seen = new Set()
  const result = []
  for (let index = 0; index < raw.length; index += 1) {
    const ref = normalizeModelRef(raw[index], `${label}第 ${index + 1} 项`)
    const key = `${ref.provider}\u0000${ref.model}`
    if (seen.has(key)) throw new ValidationError(`${label}中同一个模型不能重复出现（${ref.provider}/${ref.model}）`)
    seen.add(key)
    result.push(ref)
  }
  return result
}

export function sameModelRef(a, b) {
  if (!a || !b) return false
  return a.provider === b.provider && a.model === b.model && (a.reasoningEffort ?? '') === (b.reasoningEffort ?? '')
}

/**
 * Normalize a preset draft, assigning missing ids and dispatch names. Names
 * that must be unique are checked here; preset-name uniqueness is checked by
 * the store because it needs the full library.
 */
export function normalizePreset(raw) {
  if (!isObject(raw)) throw new ValidationError('团队预设格式无效')
  const name = text(raw.name, LIMITS.name, '团队名称', { required: true })
  const description = text(raw.description, LIMITS.description, '团队定位/适用场景')
  const usedGroupIds = new Set()
  const rawGroups = Array.isArray(raw.groups) ? raw.groups : []
  const groups = rawGroups.map((rawGroup, index) => {
    if (!isObject(rawGroup)) throw new ValidationError(`第 ${index + 1} 个分组格式无效`)
    let id = typeof rawGroup.id === 'string' && rawGroup.id.trim() ? rawGroup.id.trim() : newId('g')
    if (usedGroupIds.has(id)) id = newId('g')
    usedGroupIds.add(id)
    return { id, title: text(rawGroup.title, LIMITS.groupTitle, `第 ${index + 1} 个分组标题`, { required: true }) }
  })
  if (groups.length === 0) throw new ValidationError('至少需要一个职责分组')

  const rawMembers = Array.isArray(raw.members) ? raw.members : []
  if (rawMembers.length === 0) throw new ValidationError('至少需要一名团队成员')
  const usedMemberIds = new Set()
  const usedDispatchNames = new Set()
  const usedDisplayNames = new Set()
  const members = rawMembers.map((rawMember, index) => {
    if (!isObject(rawMember)) throw new ValidationError(`第 ${index + 1} 名成员格式无效`)
    let id = typeof rawMember.id === 'string' && rawMember.id.trim() ? rawMember.id.trim() : newId('m')
    if (usedMemberIds.has(id)) id = newId('m')
    usedMemberIds.add(id)
    const memberName = text(rawMember.name, LIMITS.memberName, `第 ${index + 1} 名成员名称`, { required: true })
    const nameKey = memberName.toLocaleLowerCase()
    if (usedDisplayNames.has(nameKey)) throw new ValidationError(`成员名称不能重复：${memberName}`)
    usedDisplayNames.add(nameKey)
    const groupId = typeof rawMember.groupId === 'string' ? rawMember.groupId.trim() : ''
    if (!usedGroupIds.has(groupId)) {
      throw new ValidationError(`成员「${memberName}」必须归入一个有效的职责分组`)
    }
    let dispatchName = typeof rawMember.dispatchName === 'string' ? rawMember.dispatchName.trim() : ''
    if (dispatchName) {
      if (!validateDispatchName(dispatchName)) {
        throw new ValidationError(`成员「${memberName}」的派发名无效：需以小写字母开头，仅含小写字母、数字、连字符，最长 32 位，且不能是 lead`)
      }
      if (usedDispatchNames.has(dispatchName)) {
        throw new ValidationError(`派发名不能重复：${dispatchName}`)
      }
    } else {
      dispatchName = uniqueDispatchName(memberName, usedDispatchNames, index + 1)
    }
    usedDispatchNames.add(dispatchName)
    return {
      id,
      name: memberName,
      dispatchName,
      groupId,
      role: text(rawMember.role, LIMITS.responsibility, `成员「${memberName}」的职责说明`),
      deliverables: text(rawMember.deliverables, LIMITS.deliverables, `成员「${memberName}」的交付物与完成标准`),
      boundaries: text(rawMember.boundaries, LIMITS.boundaries, `成员「${memberName}」的工作边界/禁止事项`),
      models: normalizeModelChain(rawMember.models, `成员「${memberName}」的模型优先级链`),
    }
  })
  const rootFallback = normalizeModelChain(raw.rootFallback, '根节点兜底模型链')
  const rawPrompt = typeof raw.prompt === 'string' ? raw.prompt : ''
  if (rawPrompt.length > LIMITS.prompt) throw new ValidationError(`团队提示词不能超过 ${LIMITS.prompt} 个字符`)
  const promptMode = raw.promptMode === PROMPT_MODE.manual ? PROMPT_MODE.manual : PROMPT_MODE.auto
  const prompt = rawPrompt.trim().length > 0 ? rawPrompt : generatePrompt({
    name,
    description,
    groups,
    members,
    rootFallback,
  })
  const now = Date.now()
  return {
    schemaVersion: PRESET_SCHEMA_VERSION,
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : newId('p'),
    name,
    description,
    groups,
    members,
    rootFallback,
    prompt,
    promptMode,
    revision: Number.isSafeInteger(raw.revision) && raw.revision > 0 ? raw.revision : 1,
    createdAt: Number.isSafeInteger(raw.createdAt) ? raw.createdAt : now,
    updatedAt: Number.isSafeInteger(raw.updatedAt) ? raw.updatedAt : now,
  }
}

function memberById(preset) {
  const map = new Map()
  for (const member of preset.members) map.set(member.id, member)
  return map
}

/** True only when items present on both sides changed their relative order. */
function relativeOrderChanged(beforeIds, afterIds) {
  const afterSet = new Set(afterIds)
  const beforeSet = new Set(beforeIds)
  const commonBefore = beforeIds.filter((id) => afterSet.has(id))
  const commonAfter = afterIds.filter((id) => beforeSet.has(id))
  return commonBefore.length > 1 && commonBefore.join('\u0000') !== commonAfter.join('\u0000')
}

function groupTitle(preset, groupId) {
  return preset.groups.find((group) => group.id === groupId)?.title ?? ''
}

export function emptyOr(value) {
  return value && value.trim().length > 0 ? value.trim() : ''
}

/**
 * Human-readable, structured change list between two presets. Only fields that
 * appear in the generated prompt are included; model routing is intentionally
 * absent because it is host-side policy, not prompt text.
 */
export function describePromptChanges(previous, next) {
  const changes = []
  const before = previous ?? {}
  const after = next ?? {}
  if ((before.name ?? '') !== (after.name ?? '')) {
    changes.push({ kind: 'changed', target: '团队名称', field: 'name', before: before.name ?? '', after: after.name ?? '' })
  }
  if ((before.description ?? '') !== (after.description ?? '')) {
    changes.push({ kind: 'changed', target: '团队定位/适用场景', field: 'description', before: before.description ?? '', after: after.description ?? '' })
  }

  const oldGroups = Array.isArray(before.groups) ? before.groups : []
  const newGroups = Array.isArray(after.groups) ? after.groups : []
  const oldGroupMap = new Map(oldGroups.map((group) => [group.id, group]))
  const newGroupMap = new Map(newGroups.map((group) => [group.id, group]))
  for (const group of newGroups) {
    const old = oldGroupMap.get(group.id)
    if (!old) changes.push({ kind: 'group-added', target: group.title })
    else if (old.title !== group.title) {
      changes.push({ kind: 'group-renamed', target: old.title, before: old.title, after: group.title })
    }
  }
  for (const group of oldGroups) {
    if (!newGroupMap.has(group.id)) changes.push({ kind: 'group-removed', target: group.title })
  }
  if (relativeOrderChanged(oldGroups.map((group) => group.id), newGroups.map((group) => group.id))) {
    changes.push({ kind: 'group-order-changed', target: '职责分组顺序' })
  }

  const oldMembers = memberById({ members: Array.isArray(before.members) ? before.members : [] })
  const newMembers = memberById({ members: Array.isArray(after.members) ? after.members : [] })
  for (const member of Array.isArray(after.members) ? after.members : []) {
    const old = oldMembers.get(member.id)
    if (!old) {
      changes.push({
        kind: 'member-added',
        target: member.name,
        member: {
          name: member.name,
          dispatchName: member.dispatchName,
          group: groupTitle(after, member.groupId),
          role: member.role,
          deliverables: member.deliverables,
          boundaries: member.boundaries,
        },
      })
      continue
    }
    if (old.name !== member.name) {
      changes.push({ kind: 'member-renamed', target: member.name, field: 'name', before: old.name, after: member.name })
    }
    if ((old.dispatchName ?? '') !== (member.dispatchName ?? '')) {
      changes.push({ kind: 'changed', target: `成员「${member.name}」派发名`, field: 'dispatchName', before: old.dispatchName ?? '', after: member.dispatchName ?? '' })
    }
    if (old.groupId !== member.groupId) {
      changes.push({
        kind: 'member-moved',
        target: member.name,
        field: 'group',
        before: groupTitle(before, old.groupId),
        after: groupTitle(after, member.groupId),
      })
    }
    for (const [field, label] of [
      ['role', '职责说明'],
      ['deliverables', '交付物与完成标准'],
      ['boundaries', '工作边界/禁止事项'],
    ]) {
      if ((old[field] ?? '') !== (member[field] ?? '')) {
        changes.push({
          kind: 'changed',
          target: `成员「${member.name}」${label}`,
          field,
          memberId: member.id,
          before: old[field] ?? '',
          after: member[field] ?? '',
        })
      }
    }
  }
  for (const member of Array.isArray(before.members) ? before.members : []) {
    if (!newMembers.has(member.id)) {
      changes.push({
        kind: 'member-removed',
        target: member.name,
        member: {
          name: member.name,
          dispatchName: member.dispatchName,
          group: groupTitle(before, member.groupId),
          role: member.role,
          deliverables: member.deliverables,
          boundaries: member.boundaries,
        },
      })
    }
  }
  if (relativeOrderChanged(
    (Array.isArray(before.members) ? before.members : []).map((member) => member.id),
    (Array.isArray(after.members) ? after.members : []).map((member) => member.id),
  )) {
    changes.push({ kind: 'member-order-changed', target: '成员顺序' })
  }
  return changes
}

export function hasPromptAffectingChanges(previous, next) {
  return describePromptChanges(previous, next).length > 0
}

function groupMembers(preset) {
  const result = []
  for (const group of preset.groups) {
    result.push({
      id: group.id,
      title: group.title,
      members: (preset.members ?? []).filter((member) => member.groupId === group.id),
    })
  }
  return result
}

/**
 * Generate the complete team prompt. Model names deliberately never appear:
 * routing and fallback are guaranteed by the host, not by model cooperation.
 */
export function generatePrompt(preset) {
  const name = emptyOr(preset.name) || '未命名团队'
  const description = emptyOr(preset.description)
  const lines = []
  lines.push(`# 团队预设：${name}`)
  lines.push('')
  lines.push('## 团队定位')
  lines.push(description || '由主控结合当前用户任务确定本团队的具体目标、范围与验收口径。')
  lines.push('')
  lines.push('## 你的身份与职责')
  lines.push('在本会话中，你是这个团队的主控（Lead），也是当前会话的主代理。')
  lines.push('- 你负责理解用户任务、拆解工作、分派成员、维护共享任务板、整合与验收结果，并对用户作最终答复。')
  lines.push('- 所有成员都是你的直接下属，由你通过原生 `subagent` 工具直接创建和分派。成员之间没有上下级；下方的“职责分组”只是分工的可视化归类，不是管理层级。')
  lines.push('- 不要让成员再派生下级成员，也不要使用预设成员名单之外的角色；只有用户明确要求增加角色时才可以扩展团队。')
  lines.push('- 本提示词是你的团队章程；除非用户要求，不要向用户复述全文。')
  lines.push('')
  lines.push('## 原生团队协作规则')
  lines.push('1. **先拆解再分派**：理解用户任务后，用共享任务板（可用时使用 `team_task_create`）记录工作项、目标、期望产出、依赖和建议写入范围。独立工作并行，有依赖的工作按依赖顺序推进；写入范围尽量互不重叠。')
  lines.push('2. **按派发名创建成员**：使用原生 `subagent` 工具创建成员（不要用 `subagent_fork` 创建团队成员），`name` 必须使用下面列出的“派发名”，`description` 写清该成员本次承担的任务。不要改动派发名，不要创建名单之外的成员；不要在 `subagent` 调用里指定 `provider`、`model` 或 `reasoning_effort`，系统会按派发名自动配置模型。')
  lines.push('3. **委派必须自包含**：给每个成员的任务要包含用户目标与约束、该成员职责、本次交付物与完成标准、工作边界、已知上下文/文件/接口，以及需要谁配合或向谁汇报。预设中未填写的“交付物与完成标准”或“工作边界/禁止事项”，由你结合当前任务补充并写进首次委派。')
  lines.push('4. **模型由系统管理**：不要在任务里指定、切换或要求成员更换模型；不要因模型报错而创建新角色绕过。系统会在额度/容量故障时自动切换可用模型并继续该成员的工作。')
  lines.push('5. **复用同一成员**：需要成员继续工作时，优先用 `send_message` 联系同一个派发名，避免重复创建相同角色。只有原成员明确无法继续时才重新创建。')
  lines.push('6. **等待、核对、整合**：等待必须的成员结果，核对事实与证据后再整合。处理成员之间的冲突，需要时向成员追问或让成员直接沟通；不要把未验证或未完成的成员输出当作最终结论。')
  lines.push('7. **对结果负责**：成员职责是分工依据，不是拒绝合理任务的借口。任务不适合某个角色或用户改变目标时，由你调整分工并在最终答复中说明；最终由你统一向用户交付结果。')
  lines.push('8. **控制协作噪声**：一轮用户请求内的多个目标可以并行推进，但最终要统一收敛并汇报；不要在关键工作尚未完成时频繁中断用户。')
  lines.push('')
  lines.push('## 团队成员与职责')
  const grouped = groupMembers(preset)
  if (grouped.length === 0) {
    lines.push('（当前没有配置成员。请向用户说明团队尚未配置，不要自行虚构成员。）')
  }
  for (const group of grouped) {
    lines.push(`### 分组：${group.title}`)
    if (group.members.length === 0) {
      lines.push('（本组暂无成员）')
      lines.push('')
      continue
    }
    for (const member of group.members) {
      lines.push(`#### ${member.name}`)
      lines.push(`- **派发名**：\`${member.dispatchName}\``)
      lines.push(`- **职责**：${emptyOr(member.role) || '（预设未填写；由主控结合当前任务明确该成员负责什么）'}`)
      lines.push(`- **交付物与完成标准**：${emptyOr(member.deliverables) || '（预设未填写；由主控结合当前任务补充，并写入对该成员的委派）'}`)
      lines.push(`- **工作边界/禁止事项**：${emptyOr(member.boundaries) || '（预设未填写；由主控结合当前任务补充，并写入对该成员的委派）'}`)
      lines.push('')
    }
  }
  lines.push('## 收尾')
  lines.push('- 交付前确认所有必需成员的工作已经结束，未完成或失败的项要明确说明。')
  lines.push('- 最终答复面向用户，给出结果、关键证据、未解决/未验证的部分以及必要的后续建议。')
  return `${lines.join('\n').trim()}\n`
}

/** A stable fingerprint of prompt-relevant data, used for diff baseline checks. */
export function promptView(preset) {
  return {
    name: preset.name,
    description: preset.description,
    groups: (preset.groups ?? []).map((group) => ({ id: group.id, title: group.title })),
    members: (preset.members ?? []).map((member) => ({
      id: member.id,
      name: member.name,
      dispatchName: member.dispatchName,
      groupId: member.groupId,
      role: member.role,
      deliverables: member.deliverables,
      boundaries: member.boundaries,
    })),
  }
}

/**
 * Snapshot an active preset for a Session. Model routing data is included, but
 * the snapshot is intentionally decoupled from later edits to the library.
 */
export function snapshotPreset(preset) {
  return {
    presetId: preset.id,
    revision: preset.revision,
    name: preset.name,
    description: preset.description,
    prompt: preset.prompt,
    promptMode: preset.promptMode,
    groups: preset.groups.map((group) => ({ ...group })),
    members: preset.members.map((member) => ({
      id: member.id,
      name: member.name,
      dispatchName: member.dispatchName,
      groupId: member.groupId,
      role: member.role ?? '',
      deliverables: member.deliverables ?? '',
      boundaries: member.boundaries ?? '',
      models: member.models.map((ref) => ({ ...ref })),
    })),
    rootFallback: preset.rootFallback.map((ref) => ({ ...ref })),
  }
}

/** Extract the Lead-facing prompt for an active binding. Kept for tests/routes. */
export function promptOfBinding(binding) {
  return typeof binding?.prompt === 'string' ? binding.prompt : ''
}
