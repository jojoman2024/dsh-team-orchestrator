/**
 * Pure fallback policy helpers. Host wiring lives in index.js; keeping the
 * classification and chain arithmetic separate makes it testable without a
 * live model adapter.
 */
import { modelKey } from './catalog.js'

const CAPACITY_CODES = new Set([
  'QUOTA',
  'ACCOUNT_QUOTA',
  'RATE_LIMIT',
  'TOO_MANY_REQUESTS',
  'SERVER',
  'UNKNOWN_MODEL',
  'MODEL_UNAVAILABLE',
  'MODEL_NOT_FOUND',
  'MODEL_SUPPORT_DISABLED',
  'MODEL_UNSUPPORTED',
  'NO_ADAPTER',
  'INVALID_MODEL_CONTEXT',
  'INVALID_MODEL_MAX_TOKENS',
  'INVALID_MODEL_REASONING',
  'UNSUPPORTED_REASONING_EFFORT',
  'OVERLOADED',
  'MODEL_OVERLOADED',
  'CAPACITY_EXCEEDED',
  'SERVICE_UNAVAILABLE',
  'PROVIDER_UNAVAILABLE',
  'SERVER_BUSY',
  'INSUFFICIENT_QUOTA',
  'INSUFFICIENT_CREDITS',
  'BILLING_HARD_LIMIT',
  'USAGE_LIMIT',
])

const NON_CAPACITY_CODES = new Set([
  'ABORTED',
  'CANCELLED',
  'CANCELED',
  'USER_ABORT',
  'CONTEXT_OVERFLOW',
  'CONTEXT_LENGTH_EXCEEDED',
  'CONTEXT_TOO_LONG',
  'CONTEXT_WINDOW_EXCEEDED',
  'INVALID_REQUEST',
  'INVALID_ARGUMENT',
  'INVALID_TOOL_ARGUMENTS',
  'AUTH',
  'AUTHENTICATION',
  'AUTHORIZATION',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'INVALID_API_KEY',
  'ACCOUNT_SIGN_IN_REQUIRED',
  'ACCOUNT_TOKEN_INVALID',
  'INVALID_CREDENTIAL',
  'MISSING_CREDENTIAL',
  'MISSING_CREDENTIALS',
  'PROTOCOL',
  'EMPTY_RESPONSE',
  'TIMEOUT',
  'TRANSPORT',
  'PI_AI_ERROR',
  'MALFORMED_RESPONSE',
  'CONTENT_POLICY',
  'PROMPT_BLOCKED',
  'CONTENT_REFUSED',
  'ABORTED',
  'UNKNOWN',
])

function normalizedCode(failure) {
  return String(failure?.code ?? '').trim().toUpperCase().replace(/[-\s]+/g, '_')
}

/**
 * Decide whether an LLM failure belongs to the capacity/quota class that may
 * trigger model fallback. Auth, content, context, cancellation and malformed
 * requests deliberately do not.
 */
export function classifyCapacityFailure(failure) {
  const code = normalizedCode(failure)
  const status = Number(failure?.status)
  const message = String(failure?.message ?? '')

  if (NON_CAPACITY_CODES.has(code)) {
    return { capacity: false, kind: 'other', label: `非容量错误${code ? `（${code}）` : ''}` }
  }
  // Explicit quota words in a message are strong evidence even when an upstream
  // adapter wraps the error under a generic code.
  if (/(quota|insufficient[_ ]?(credit|balance|funds)|credit(s)? exhausted|usage limit|billing hard limit|余额不足|额度用尽|额度不足|欠费)/i.test(message)) {
    return { capacity: true, kind: 'quota', label: '额度/余额受限' }
  }
  const httpStatus = /^HTTP_(\d{3})$/.exec(code)
  const httpStatusNumber = httpStatus ? Number(httpStatus[1]) : undefined
  const codeCapacity = CAPACITY_CODES.has(code)
    || code === 'HTTP_402'
    || code === 'HTTP_429'
    || (httpStatusNumber !== undefined && httpStatusNumber >= 500 && httpStatusNumber <= 599)
  if (codeCapacity) {
    const kind = /RATE|TOO_MANY/.test(code) || code === 'HTTP_429' ? 'rate_limit'
      : /QUOTA|CREDIT|BILLING|INSUFFICIENT|USAGE/.test(code) || code === 'HTTP_402' ? 'quota'
        : 'unavailable'
    return { capacity: true, kind, label: kind === 'rate_limit' ? '当前模型限流' : kind === 'quota' ? '额度/余额受限' : '当前模型暂不可用' }
  }
  if (status === 429) return { capacity: true, kind: 'rate_limit', label: '当前模型限流（429）' }
  if (status === 402) return { capacity: true, kind: 'quota', label: '额度/余额受限（402）' }
  if (status >= 500 && status <= 599) return { capacity: true, kind: 'unavailable', label: `当前模型暂不可用（${status}）` }
  return { capacity: false, kind: 'other', label: `非容量错误${code ? `（${code}）` : ''}` }
}

/** Extract a normalized {code,status,message} from LlmError or a nested failure. */
export function failureOf(error) {
  if (error === null || typeof error !== 'object') return null
  const nested = error.failure && typeof error.failure === 'object' ? error.failure : null
  const code = nested?.code ?? error.code
  if (typeof code !== 'string' || code.length === 0) return null
  const status = typeof nested?.status === 'number' ? nested.status : typeof error.status === 'number' ? error.status : undefined
  const message = typeof nested?.message === 'string' ? nested.message : typeof error.message === 'string' ? error.message : ''
  return { code, message, ...(status !== undefined ? { status } : {}) }
}

export function dedupeChain(chain) {
  const seen = new Set()
  const out = []
  for (const ref of chain ?? []) {
    if (!ref?.provider || !ref?.model) continue
    const key = `${ref.provider}\u0000${ref.model}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(ref)
  }
  return out
}

export function sameModelRoute(a, b) {
  if (!a || !b) return false
  return a.provider === b.provider && a.model === b.model
}

/**
 * The ordered policy for a member. A member with its own chain is independent;
 * an empty chain inherits the Lead's current primary and fallback chain.
 */
export function memberPolicy(binding, member, rootPrimary) {
  if (Array.isArray(member?.models) && member.models.length > 0) {
    return { chain: dedupeChain(member.models), inherited: false, primary: member.models[0] }
  }
  const chain = dedupeChain([rootPrimary, ...(binding?.rootFallback ?? [])].filter(Boolean))
  return { chain, inherited: true, primary: chain[0] ?? rootPrimary ?? null }
}

/**
 * Return candidates after the current model, optionally excluding everything
 * up to a minimum index (used when inheriting a Lead that already advanced).
 */
export function candidatesAfter(chain, current, minIndex = -1) {
  const list = Array.isArray(chain) ? chain : []
  let index = -1
  if (current) {
    index = list.findIndex((ref) => sameModelRoute(ref, current))
  }
  const from = Math.max(index, minIndex) + 1
  return list.slice(Math.max(0, from))
}

export function indexOfRoute(chain, ref) {
  if (!ref) return -1
  return (chain ?? []).findIndex((candidate) => sameModelRoute(candidate, ref))
}

export function fallbackSummary(failure, from, to) {
  const info = classifyCapacityFailure(failure)
  return `${info.label}：已从 ${from?.provider ?? '?'}/${from?.model ?? '?'} 切换到 ${to?.provider ?? '?'}/${to?.model ?? '?'}`
}

export function selectionOf(ref) {
  if (!ref) return undefined
  const selection = { provider: ref.provider, model: ref.model }
  if (ref.reasoningEffort) selection.reasoningEffort = ref.reasoningEffort
  return selection
}

export { modelKey }
