import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizePreset } from '../lib/model.js'
import {
  buildMergeMessages,
  parseMergeResult,
  planPromptSync,
  promptAffectingChanges,
} from '../lib/prompt-sync.js'

function draft(overrides = {}) {
  return normalizePreset({
    name: '平台团队',
    description: '负责平台能力建设',
    groups: [{ id: 'g_dev', title: '研发' }],
    members: [
      { id: 'm_one', name: '架构师', groupId: 'g_dev', role: '负责架构设计', models: [] },
      { id: 'm_two', name: '后端开发', groupId: 'g_dev', role: '负责服务端实现', models: [] },
    ],
    rootFallback: [],
    ...overrides,
  })
}

test('auto prompt regenerates when configuration changes, without model call', () => {
  const previous = draft()
  const next = draft({ description: '负责平台能力建设与稳定性' })
  assert.ok(promptAffectingChanges(previous, next).length > 0)
  const plan = planPromptSync(previous, { ...next, prompt: previous.prompt, promptMode: 'auto' })
  assert.equal(plan.action, 'regenerate')
  assert.equal(plan.promptMode, 'auto')
  assert.ok(plan.prompt.includes('负责平台能力建设与稳定性'))
})

test('model-only change needs no prompt sync', () => {
  const previous = draft()
  const next = {
    ...previous,
    members: previous.members.map((member, index) => index === 0
      ? { ...member, models: [{ provider: 'p', model: 'm' }] }
      : member),
    prompt: previous.prompt,
    promptMode: 'manual',
  }
  const plan = planPromptSync(previous, next)
  assert.equal(plan.action, 'save')
})

test('prompt-only manual edit needs no sync', () => {
  const previous = draft()
  const next = { ...previous, promptMode: 'manual', prompt: `${previous.prompt}\n## 我的补充\n始终先写测试。` }
  const plan = planPromptSync(previous, next)
  assert.equal(plan.action, 'save')
})

test('manual prompt plus config change requires read-modify-merge', () => {
  const previous = draft()
  const manualPrompt = `${previous.prompt}\n## 我的补充\n始终先写测试。`
  const next = draft({
    description: '负责平台能力建设与稳定性',
    prompt: manualPrompt,
    promptMode: 'manual',
  })
  const plan = planPromptSync(previous, next)
  assert.equal(plan.action, 'merge')
  assert.equal(plan.prompt, manualPrompt)
  assert.ok(plan.changes.some((change) => change.target === '团队定位/适用场景'))
  const messages = buildMergeMessages(plan)
  assert.equal(messages.length, 2)
  assert.ok(messages[1].content.includes('始终先写测试'))
  assert.ok(messages[1].content.includes('负责平台能力建设与稳定性'))
})

test('manual prompt on a newly added member triggers merge', () => {
  const previous = draft()
  const next = draft({
    members: [
      ...previous.members,
      { id: 'm_three', name: '评审员', groupId: 'g_dev', role: '负责评审', models: [] },
    ],
    prompt: `${previous.prompt}\n手写内容`,
    promptMode: 'manual',
  })
  const plan = planPromptSync(previous, next)
  assert.equal(plan.action, 'merge')
  assert.ok(plan.changes.some((change) => change.kind === 'member-added' && change.member.name === '评审员'))
})

test('exact generated prompt in auto mode is saved without a round-trip', () => {
  const previous = draft()
  const next = draft({ name: '平台团队二', promptMode: 'auto', prompt: '' })
  const plan = planPromptSync(previous, next)
  // normalizePreset generated the prompt before planPromptSync; it matches.
  assert.equal(plan.action, 'save')
})

test('merge result parser accepts JSON, fenced JSON, unsafe and rejects garbage', () => {
  assert.deepEqual(parseMergeResult('{"status":"ok","prompt":"新的提示词"}'), { status: 'ok', prompt: '新的提示词' })
  assert.deepEqual(parseMergeResult('```json\n{"status":"ok","prompt":"新"}\n```'), { status: 'ok', prompt: '新' })
  assert.equal(parseMergeResult('{"status":"unsafe","reason":"找不到分组"}').status, 'unsafe')
  assert.equal(parseMergeResult('not json').status, 'error')
})
