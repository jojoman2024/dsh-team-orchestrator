import test from 'node:test'
import assert from 'node:assert/strict'
import {
  candidatesAfter,
  classifyCapacityFailure,
  dedupeChain,
  failureOf,
  memberPolicy,
} from '../lib/fallback.js'

const route = (provider, model, reasoningEffort) => ({ provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) })

test('quota, account quota, rate limit and server failures are fallback-eligible', () => {
  for (const code of ['QUOTA', 'ACCOUNT_QUOTA', 'RATE_LIMIT', 'SERVER', 'UNKNOWN_MODEL', 'MODEL_UNSUPPORTED', 'NO_ADAPTER', 'UNSUPPORTED_REASONING_EFFORT']) {
    assert.equal(classifyCapacityFailure({ code }).capacity, true, code)
  }
  assert.equal(classifyCapacityFailure({ code: 'ANY', status: 402 }).capacity, true)
  assert.equal(classifyCapacityFailure({ code: 'ANY', status: 429 }).capacity, true)
  assert.equal(classifyCapacityFailure({ code: 'ANY', status: 503 }).capacity, true)
  assert.equal(classifyCapacityFailure({ code: 'ANY', status: 529 }).capacity, true)
})

test('auth, invalid requests, context overflow and non-LLM failures never fall back', () => {
  for (const code of ['AUTH', 'INVALID_REQUEST', 'CONTEXT_WINDOW_EXCEEDED', 'CONTENT_REFUSED', 'UNKNOWN', 'TIMEOUT', 'TRANSPORT', 'EMPTY_RESPONSE', 'ABORTED', 'PI_AI_ERROR']) {
    assert.equal(classifyCapacityFailure({ code }).capacity, false, code)
  }
  assert.equal(classifyCapacityFailure({ code: 'CONTEXT_WINDOW_EXCEEDED', status: 500 }).capacity, false)
  assert.equal(classifyCapacityFailure({ code: 'AUTH', message: 'quota hint in an auth message' }).capacity, false)
})

test('quota wording is recognized for unknown provider codes', () => {
  assert.equal(classifyCapacityFailure({ code: 'HTTP_403', message: 'insufficient credits' }).capacity, true)
  assert.equal(classifyCapacityFailure({ code: 'PROVIDER_ERR', message: '余额不足，请充值' }).capacity, true)
  assert.equal(classifyCapacityFailure({ code: 'PROVIDER_ERR', message: 'invalid tool arguments' }).capacity, false)
})

test('failureOf reads nested LlmError.failure and flat error objects', () => {
  assert.deepEqual(failureOf({ failure: { code: 'QUOTA', status: 402, message: 'no credit' } }), { code: 'QUOTA', status: 402, message: 'no credit' })
  assert.deepEqual(failureOf({ code: 'RATE_LIMIT', status: 429 }), { code: 'RATE_LIMIT', message: '', status: 429 })
  assert.equal(failureOf(new Error('plain')), null)
})

test('chain deduplication and fallback progression', () => {
  const chain = dedupeChain([
    route('a', 'm1'),
    route('b', 'm2'),
    route('a', 'm1', 'high'),
    route('c', 'm3'),
  ])
  assert.equal(chain.length, 3)
  assert.equal(chain[2].model, 'm3')
  assert.deepEqual(candidatesAfter(chain, chain[0]).map((ref) => ref.model), ['m2', 'm3'])
  assert.deepEqual(candidatesAfter(chain, chain[1]).map((ref) => ref.model), ['m3'])
  assert.deepEqual(candidatesAfter(chain, chain[2]), [])
  // Inheriting a Lead that already advanced cannot select an earlier route.
  assert.deepEqual(candidatesAfter(chain, chain[0], 1).map((ref) => ref.model), ['m3'])
  assert.deepEqual(candidatesAfter(chain, route('unknown', 'x')).map((ref) => ref.model), ['m1', 'm2', 'm3'])
})

test('member policy: own chain vs inherit root current + fallback', () => {
  const rootPrimary = route('root', 'main', 'high')
  const binding = { rootFallback: [route('fb', 'one'), route('fb', 'two')] }
  const own = memberPolicy(binding, { models: [route('own', 'primary'), route('own', 'fallback')] }, rootPrimary)
  assert.equal(own.inherited, false)
  assert.deepEqual(own.chain.map((ref) => `${ref.provider}/${ref.model}`), ['own/primary', 'own/fallback'])

  const inherited = memberPolicy(binding, { models: [] }, rootPrimary)
  assert.equal(inherited.inherited, true)
  assert.deepEqual(inherited.chain.map((ref) => `${ref.provider}/${ref.model}`), ['root/main', 'fb/one', 'fb/two'])
  assert.equal(inherited.primary.model, 'main')
})
