/**
 * Model catalog adapter. The UI only offers models that the running profile's
 * LLM service can currently resolve, together with their supported reasoning
 * efforts. Results are cached briefly because adapter/model updates invalidate
 * them anyway.
 */

const CACHE_TTL_MS = 30_000

export class ModelCatalog {
  constructor(ctx) {
    this.ctx = ctx
    this.cached = null
    this.cachedAt = 0
    this.inflight = null
    this.version = 0
  }

  invalidate() {
    this.cached = null
    this.cachedAt = 0
    this.version += 1
  }

  async get({ force = false } = {}) {
    if (!force && this.cached && Date.now() - this.cachedAt < CACHE_TTL_MS) return this.cached
    if (this.inflight) return this.inflight
    this.inflight = this.load().finally(() => {
      this.inflight = null
    })
    return this.inflight
  }

  async load() {
    const groups = []
    let providers = []
    try {
      providers = await this.ctx.llm.listProviders()
    } catch {
      providers = []
    }
    for (const provider of providers) {
      let models = []
      try {
        models = await this.ctx.llm.listModels(provider.id)
      } catch {
        models = []
      }
      const entries = await Promise.all(models.map(async (model) => {
        let resolved = undefined
        try {
          resolved = await this.ctx.llm.resolveModelInfo(provider.id, model.id)
        } catch {
          resolved = undefined
        }
        const efforts = Array.isArray(resolved?.reasoning?.efforts)
          ? resolved.reasoning.efforts.map((effort) => ({
              id: String(effort.id),
              name: String(effort.name ?? effort.id),
              description: typeof effort.description === 'string' ? effort.description : undefined,
            }))
          : []
        return {
          provider: provider.id,
          providerName: provider.name ?? provider.id,
          id: model.id,
          name: model.name ?? model.id,
          description: typeof model.description === 'string' ? model.description : undefined,
          contextWindow: resolved?.context?.contextWindow,
          defaultMaxTokens: resolved?.defaultMaxTokens,
          defaultEffort: resolved?.reasoning?.defaultEffort,
          efforts,
        }
      }))
      if (entries.length > 0) {
        groups.push({ id: provider.id, name: provider.name ?? provider.id, models: entries })
      }
    }
    const snapshot = { groups, fetchedAt: Date.now(), version: ++this.version }
    this.cached = snapshot
    this.cachedAt = Date.now()
    return snapshot
  }

  /** Resolve and validate one model ref; returns null if it cannot be used. */
  async validateRef(ref) {
    if (!ref || typeof ref.provider !== 'string' || typeof ref.model !== 'string') return null
    try {
      const config = await this.ctx.llm.resolveCallConfig({
        provider: ref.provider,
        model: ref.model,
        ...(ref.reasoningEffort ? { reasoningEffort: ref.reasoningEffort } : {}),
      })
      const selection = { provider: config.provider, model: config.model }
      if (config.reasoningEffort) selection.reasoningEffort = config.reasoningEffort
      return selection
    } catch {
      return null
    }
  }
}

export function modelKey(ref) {
  if (!ref) return ''
  return `${ref.provider}\u0000${ref.model}\u0000${ref.reasoningEffort ?? ''}`
}

export function modelLabel(ref) {
  if (!ref) return '（未指定模型）'
  const effort = ref.reasoningEffort ? ` · ${ref.reasoningEffort}` : ''
  return `${ref.provider}/${ref.model}${effort}`
}
