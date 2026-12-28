import test from 'node:test'
import assert from 'node:assert/strict'
import { extractToolInput } from '../lib/tool-input.js'

test('extractToolInput accepts the documented nested args object', () => {
  const draft = { name: '团队', members: [{ name: '大脑', role: '策略' }] }
  assert.deepEqual(extractToolInput({ action: 'open_draft', args: { draft } }), { draft })
})

test('extractToolInput parses stringified json args', () => {
  const input = { preset_id: 'p_1' }
  assert.deepEqual(extractToolInput({ action: 'get_preset', args: JSON.stringify(input) }), input)
})

test('extractToolInput accepts flattened tool arguments', () => {
  const draft = { name: '团队', members: [{ name: '大脑', role: '策略' }] }
  assert.deepEqual(extractToolInput({ action: 'open_draft', draft }), { draft })
  assert.deepEqual(extractToolInput({ action: 'apply_preset', name: '量化策略双闸门团队' }), { name: '量化策略双闸门团队' })
})

test('extractToolInput returns empty object for missing or invalid args', () => {
  assert.deepEqual(extractToolInput({ action: 'get_preset' }), {})
  assert.deepEqual(extractToolInput({ action: 'get_preset', args: 'not-json' }), {})
  assert.deepEqual(extractToolInput(null), {})
})
