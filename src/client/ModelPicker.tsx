import { useEffect, useMemo, useRef, useState } from 'react'
import type { ModelGroup, ModelInfo, ModelRef } from './types'
import { refKey } from './diff'

interface Props {
  title: string
  groups: ModelGroup[]
  loading: boolean
  error?: string | null
  exclude?: Set<string>
  onPick: (ref: ModelRef, label: string) => void
  onClose: () => void
}

function fullName(info: ModelInfo): string {
  return `${info.providerName} / ${info.name}`
}

export function ModelPicker(props: Props) {
  const { title, groups, loading, error, exclude, onPick, onClose } = props
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    inputRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return groups
    return groups.map((group) => ({
      ...group,
      models: group.models.filter((model) => {
        const hay = `${group.name} ${model.providerName} ${model.id} ${model.name}`.toLowerCase()
        return hay.includes(q)
      }),
    })).filter((group) => group.models.length > 0)
  }, [groups, query])

  function pick(info: ModelInfo, effort?: string) {
    const ref: ModelRef = { provider: info.provider, model: info.id }
    if (effort) ref.reasoningEffort = effort
    let label = fullName(info)
    if (effort) {
      const effortInfo = info.efforts.find((candidate) => candidate.id === effort)
      label += ` · ${effortInfo?.name ?? effort}`
    }
    onPick(ref, label)
  }

  return (
    <div className="dto-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="dto-modal dto-modal-wide" role="dialog" aria-modal="true" aria-label={title}>
        <div className="dto-modal-head">
          <div className="dto-modal-title">{title}</div>
          <button type="button" className="dto-icon-btn" onClick={onClose} aria-label="关闭">✕</button>
        </div>
        <div className="dto-modal-body">
          <div className="dto-model-picker">
            <input
              ref={inputRef}
              className="dto-input"
              placeholder="搜索模型或 provider…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {loading ? <div className="dto-hint">正在读取模型列表…</div> : null}
            {error ? <div className="dto-inline-error">{error}</div> : null}
            {!loading && !error && filtered.length === 0 ? <div className="dto-hint">没有匹配的模型。</div> : null}
            <div className="dto-model-picker-list" role="listbox" aria-label="可选模型">
              {filtered.map((group) => (
                <div key={group.id}>
                  <div className="dto-model-group-label">{group.name}</div>
                  {group.models.map((model) => {
                    const key = `${model.provider}/${model.id}`
                    const excluded = exclude?.has(key)
                    const isExpanded = expanded === key
                    return (
                      <div key={key}>
                        <button
                          type="button"
                          className={`dto-model-row${isExpanded ? ' dto-model-row-active' : ''}`}
                          disabled={excluded}
                          title={excluded ? '这个模型已经在该优先级链中' : (model.description ?? fullName(model))}
                          onClick={() => {
                            if (model.efforts.length > 0) setExpanded(isExpanded ? null : key)
                            else pick(model)
                          }}
                        >
                          <span className="dto-model-name">
                            {model.name}
                            {model.efforts.length > 0 ? <span className="dto-hint"> · 可选思考强度</span> : null}
                          </span>
                          <span className="dto-model-sub">
                            {model.providerName}
                            {model.description ? ` · ${model.description}` : ''}
                            {excluded ? ' · 已选' : ''}
                          </span>
                        </button>
                        {isExpanded ? (
                          <div className="dto-effort-row">
                            <button type="button" className="dto-effort-chip" onClick={() => pick(model)}>模型默认</button>
                            {model.efforts.map((effort) => (
                              <button
                                key={effort.id}
                                type="button"
                                className="dto-effort-chip"
                                title={effort.description ?? effort.name}
                                onClick={() => pick(model, effort.id)}
                              >
                                {effort.name || effort.id}
                                {model.defaultEffort === effort.id ? '（默认）' : ''}
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="dto-modal-foot">
          <span className="dto-hint">模型按 provider 的当前可用列表显示；不可用模型不会出现。</span>
          <button type="button" className="dto-btn" onClick={onClose}>取消</button>
        </div>
      </div>
    </div>
  )
}
