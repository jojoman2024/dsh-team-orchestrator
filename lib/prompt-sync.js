/**
 * Prompt synchronization policy.
 *
 * Auto-generated prompts are deterministic. Hand-edited prompts are updated by
 * reading the current text and applying only the node/config changes (a model
 * call supplied by the host), after which the user reviews the diff before it
 * is committed.
 */
import {
  PROMPT_MODE,
  describePromptChanges,
  generatePrompt,
  normalizePreset,
} from './model.js'

function configOf(preset) {
  const normalized = normalizePreset(preset)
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

export function promptAffectingChanges(previousRaw, draftRaw) {
  if (!previousRaw) return []
  const previous = configOf(previousRaw)
  const draft = configOf(draftRaw)
  return describePromptChanges(previous, draft)
}

/**
 * Decide what saving this draft needs.
 *
 * Returns one of:
 *   { action: 'save' }
 *   { action: 'regenerate', prompt, promptMode: 'auto', changes }
 *   { action: 'merge', changes, prompt, promptMode: 'manual', previous, draft }
 */
export function planPromptSync(previousRaw, draftRaw) {
  const draft = configOf(draftRaw)
  if (!previousRaw) {
    // A brand-new preset has no old prompt to preserve. If it is explicitly in
    // auto mode, make sure the saved text is the current generated text.
    if (draft.promptMode === PROMPT_MODE.auto) {
      const generated = generatePrompt(draft)
      if (draft.prompt !== generated) {
        return { action: 'regenerate', prompt: generated, promptMode: PROMPT_MODE.auto, changes: [] }
      }
    }
    return { action: 'save' }
  }
  const previous = configOf(previousRaw)
  const changes = describePromptChanges(previous, draft)
  if (changes.length === 0) return { action: 'save' }
  const generated = generatePrompt(draft)
  if (draft.promptMode === PROMPT_MODE.auto) {
    if (draft.prompt === generated) return { action: 'save' }
    return { action: 'regenerate', prompt: generated, promptMode: PROMPT_MODE.auto, changes }
  }
  // Manual mode may have been set just for a prompt-only edit while the config
  // is unchanged; that case is already handled above. A reset may have put the
  // exact generated text into a mode that was previously manual.
  if (draft.prompt === generated) return { action: 'save' }
  return { action: 'merge', changes, prompt: draft.prompt, promptMode: PROMPT_MODE.manual, previous, draft }
}

export const MERGE_SYSTEM_PROMPT = [
  '你是一个谨慎的文档维护者。你的任务是在保留手写内容的前提下，把团队配置变更同步到现有“团队提示词”中。',
  '',
  '规则：',
  '1. 用户会给你：现有提示词全文、旧配置、新配置、结构化变更列表、以及按新配置自动生成的参考提示词。',
  '2. 只修改与变更列表直接相关的段落或条目；其它段落尽量原样保留，包括用户的措辞、补充说明、格式和顺序。',
  '3. 不要擅自润色、扩写、删减或重写无关注释；不要加入模型名称、provider、优先级或“系统会自动切换模型”之外的实现细节。',
  '4. 如果现有提示词已经被用户大幅重写，导致无法判断某个变更应落在何处，不要猜测或整篇重写：返回 status="unsafe"，在 reason 中说明哪一处无法对应。',
  '5. 如果变更只是新增/删除/修改成员、分组、团队名称或定位，请把变更自然融入现有结构；若现有提示词完全没有对应结构，可以按参考提示词补上相应结构，但保留原有手写内容。',
  '6. 输出必须是一个 JSON 对象，不要加 Markdown 代码围栏或解释文字：',
  '   {"status":"ok","prompt":"<完整的新提示词>"}',
  '   或',
  '   {"status":"unsafe","reason":"<不能安全对应的原因>"}',
].join('\n')

function formatChanges(changes) {
  const lines = []
  for (const change of changes) {
    switch (change.kind) {
      case 'changed':
        lines.push(`- 修改 ${change.target}：\n  旧：${change.before || '（空）'}\n  新：${change.after || '（空）'}`)
        break
      case 'group-added':
        lines.push(`- 新增分组：${change.target}`)
        break
      case 'group-removed':
        lines.push(`- 删除分组：${change.target}`)
        break
      case 'group-renamed':
        lines.push(`- 分组改名：${change.before} → ${change.after}`)
        break
      case 'member-added':
        lines.push(`- 新增成员：${JSON.stringify(change.member, null, 2)}`)
        break
      case 'member-removed':
        lines.push(`- 删除成员：${JSON.stringify(change.member, null, 2)}`)
        break
      case 'member-renamed':
        lines.push(`- 成员改名：${change.before} → ${change.after}`)
        break
      case 'member-moved':
        lines.push(`- 成员「${change.target}」换分组：${change.before || '（无）'} → ${change.after || '（无）'}`)
        break
      case 'member-order-changed':
        lines.push('- 成员顺序有调整（保持现有提示词中的分组结构，按新配置顺序排列即可）')
        break
      case 'group-order-changed':
        lines.push('- 分组顺序有调整')
        break
      default:
        lines.push(`- ${change.kind}：${change.target}`)
    }
  }
  return lines.join('\n')
}

export function buildMergeMessages({ prompt, previous, draft, changes }) {
  const reference = generatePrompt(draft)
  const user = [
    '## 现有提示词（包含用户的全部手写修改）',
    '',
    prompt,
    '',
    '## 结构化变更列表',
    '',
    formatChanges(changes),
    '',
    '## 旧配置（用于理解变更）',
    '',
    JSON.stringify({
      name: previous.name,
      description: previous.description,
      groups: previous.groups,
      members: previous.members.map((member) => ({
        name: member.name,
        dispatchName: member.dispatchName,
        group: previous.groups.find((group) => group.id === member.groupId)?.title ?? '',
        role: member.role,
        deliverables: member.deliverables,
        boundaries: member.boundaries,
      })),
    }, null, 2),
    '',
    '## 新配置',
    '',
    JSON.stringify({
      name: draft.name,
      description: draft.description,
      groups: draft.groups,
      members: draft.members.map((member) => ({
        name: member.name,
        dispatchName: member.dispatchName,
        group: draft.groups.find((group) => group.id === member.groupId)?.title ?? '',
        role: member.role,
        deliverables: member.deliverables,
        boundaries: member.boundaries,
      })),
    }, null, 2),
    '',
    '## 按新配置自动生成的参考提示词（只用于参考结构与缺失段落，不要直接覆盖现有提示词）',
    '',
    reference,
    '',
    '请按系统要求，只返回 JSON。',
  ].join('\n')
  return [
    { role: 'system', content: MERGE_SYSTEM_PROMPT },
    { role: 'user', content: user },
  ]
}

function extractJson(text) {
  const trimmed = text.trim()
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  if (fenced) return fenced[1]
  const first = trimmed.indexOf('{')
  const last = trimmed.lastIndexOf('}')
  if (first >= 0 && last > first) return trimmed.slice(first, last + 1)
  return trimmed
}

export function parseMergeResult(text) {
  let value
  try {
    value = JSON.parse(extractJson(text))
  } catch {
    return { status: 'error', reason: '模型返回的提示词同步结果不是有效 JSON' }
  }
  if (value && value.status === 'ok' && typeof value.prompt === 'string' && value.prompt.trim().length > 0) {
    return { status: 'ok', prompt: value.prompt.trim() }
  }
  if (value && value.status === 'unsafe') {
    return { status: 'unsafe', reason: typeof value.reason === 'string' ? value.reason : '无法安全对应到现有提示词' }
  }
  return { status: 'error', reason: '模型返回的提示词同步结果格式无效' }
}
