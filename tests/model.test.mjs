import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ValidationError,
  describePromptChanges,
  generatePrompt,
  hasPromptAffectingChanges,
  normalizePreset,
  uniqueDispatchName,
} from '../lib/model.js'
import { TeamStore } from '../lib/store.js'

function draft(overrides = {}) {
  return {
    name: '全栈交付团队',
    description: '适合在一个代码仓库内完成从需求到验证的交付',
    groups: [
      { id: 'g_dev', title: '研发' },
      { id: 'g_review', title: '评审' },
    ],
    members: [
      { id: 'm_arch', name: '架构师', groupId: 'g_dev', role: '负责方案设计与取舍', models: [] },
      { id: 'm_back', name: 'Backend Dev', groupId: 'g_dev', role: '负责服务端实现', models: [] },
      { id: 'm_review', name: '评审员', groupId: 'g_review', role: '负责代码与风险审查', models: [] },
    ],
    rootFallback: [],
    ...overrides,
  }
}

test('Chinese and ASCII names get stable native dispatch names', () => {
  const used = new Set()
  assert.equal(uniqueDispatchName('架构师', used, 1), 'member-1')
  used.add('member-1')
  assert.equal(uniqueDispatchName('Backend Dev', used, 2), 'backend-dev')
  used.add('backend-dev')
  assert.equal(uniqueDispatchName('Backend Dev', used, 3), 'backend-dev-2')
  assert.equal(uniqueDispatchName('lead', new Set(), 1), 'member-1')
})

test('normalization fills dispatch names and generates prompt', () => {
  const preset = normalizePreset(draft())
  assert.equal(preset.members[0].dispatchName, 'member-1')
  assert.equal(preset.members[1].dispatchName, 'backend-dev')
  assert.equal(preset.members[2].dispatchName, 'member-3')
  assert.ok(preset.prompt.includes('# 团队预设：全栈交付团队'))
  assert.ok(preset.prompt.includes('### 分组：研发'))
  assert.ok(preset.prompt.includes('#### 架构师'))
  assert.ok(preset.prompt.includes('派发名**：`member-1`'))
  assert.ok(preset.prompt.includes('预设未填写；由主控结合当前任务补充'))
  assert.equal(preset.promptMode, 'auto')
})

test('generated prompt never includes model routing details', () => {
  const preset = normalizePreset(draft({
    members: draft().members.map((member, index) => ({
      ...member,
      models: index === 0 ? [{ provider: 'workbuddy', model: 'secret-model-a', reasoningEffort: 'high' }] : [],
    })),
    rootFallback: [{ provider: 'workbuddy', model: 'secret-model-b', reasoningEffort: 'low' }],
  }))
  assert.equal(preset.prompt.includes('secret-model-a'), false)
  assert.equal(preset.prompt.includes('secret-model-b'), false)
  assert.equal(preset.prompt.includes('workbuddy'), false)
  assert.ok(preset.prompt.includes('模型由系统管理'))
})

test('duplicate member names, invalid groups and duplicate models are rejected', () => {
  assert.throws(() => normalizePreset(draft({
    members: [
      { name: 'A', groupId: 'g_dev' },
      { name: 'a', groupId: 'g_dev' },
    ],
  })), ValidationError)
  assert.throws(() => normalizePreset(draft({
    members: [{ name: 'A', groupId: 'missing' }],
  })), /有效的职责分组/)
  assert.throws(() => normalizePreset(draft({
    members: [{
      name: 'A',
      groupId: 'g_dev',
      models: [
        { provider: 'p', model: 'm' },
        { provider: 'p', model: 'm', reasoningEffort: 'high' },
      ],
    }],
  })), /不能重复出现/)
  assert.throws(() => normalizePreset(draft({ groups: [], members: [] })), /至少需要一个职责分组/)
})

test('model-only changes do not change the prompt contract', () => {
  const before = normalizePreset(draft())
  const after = normalizePreset({
    ...before,
    members: before.members.map((member, index) => index === 0
      ? { ...member, models: [{ provider: 'p', model: 'm', reasoningEffort: 'high' }] }
      : member),
    rootFallback: [{ provider: 'p', model: 'fallback' }],
  })
  assert.equal(hasPromptAffectingChanges(before, after), false)
  assert.deepEqual(describePromptChanges(before, after), [])
})

test('role, grouping and dispatch-name changes are prompt-affecting', () => {
  const before = normalizePreset(draft())
  const roleChanged = normalizePreset({
    ...before,
    members: before.members.map((member, index) => index === 0 ? { ...member, role: '负责架构与关键取舍' } : member),
  })
  const changes = describePromptChanges(before, roleChanged)
  assert.equal(changes.length, 1)
  assert.equal(changes[0].kind, 'changed')
  assert.match(changes[0].target, /职责说明/)

  const moved = normalizePreset({
    ...before,
    members: before.members.map((member, index) => index === 0 ? { ...member, groupId: 'g_review' } : member),
  })
  assert.ok(describePromptChanges(before, moved).some((change) => change.kind === 'member-moved'))

  const renamedGroup = normalizePreset({
    ...before,
    groups: before.groups.map((group, index) => index === 0 ? { ...group, title: '工程' } : group),
  })
  assert.ok(describePromptChanges(before, renamedGroup).some((change) => change.kind === 'group-renamed'))
})

test('generated prompt is deterministic and snapshot survives library edits', () => {
  const preset = normalizePreset(draft())
  assert.equal(generatePrompt(preset), preset.prompt)
  const snapshot = JSON.parse(JSON.stringify(preset))
  const edited = normalizePreset({ ...preset, name: '改名后', prompt: undefined, promptMode: 'auto' })
  assert.notEqual(snapshot.name, edited.name)
  assert.ok(snapshot.prompt.includes('全栈交付团队'))
  assert.ok(edited.prompt.includes('改名后'))
})

test('store enforces unique names, revisions and preserves active snapshots on delete', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-team-store-'))
  const file = path.join(dir, 'state.json')
  const store = new TeamStore(file)
  const first = store.savePreset(normalizePreset(draft()))
  assert.equal(first.revision, 1)
  assert.throws(() => store.savePreset({ ...draft(), name: '全栈交付团队' }), /已存在/)
  const saved = store.savePreset({ ...first, description: '更新后的定位' }, { expectedRevision: 1 })
  assert.equal(saved.revision, 2)
  assert.equal(saved.id, first.id)
  assert.throws(() => store.savePreset({ ...first, description: '过期写' }, { expectedRevision: 1 }), /已被其他修改更新/)
  store.bind('sess-1', saved)
  store.deletePreset(saved.id)
  const binding = store.getBinding('sess-1')
  assert.equal(binding.presetId, saved.id)
  assert.ok(binding.prompt.includes('全栈交付团队'))
  assert.equal(binding.presetDeleted, true)
  assert.equal(store.listPresets().length, 0)
  const reloaded = new TeamStore(file)
  assert.equal(reloaded.getBinding('sess-1').name, saved.name)
})

test('duplicate creates an independent preset with a unique name', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-team-store-'))
  const store = new TeamStore(path.join(dir, 'state.json'))
  const first = store.savePreset(normalizePreset(draft()))
  const second = store.duplicatePreset(first.id)
  assert.notEqual(second.id, first.id)
  assert.equal(second.name, '全栈交付团队 副本')
  const third = store.duplicatePreset(first.id)
  assert.equal(third.name, '全栈交付团队 副本 2')
})
