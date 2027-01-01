import type { Preset, PresetChoice } from './types'

export const PKG = 'dsh-team-orchestrator'
export const BASE = `/plugins/${PKG}`

export async function apiGet(path: string): Promise<any> {
  try {
    const response = await fetch(`${BASE}${path}`, {
      credentials: 'same-origin',
      cache: 'no-store',
    })
    let data: any = null
    try {
      data = await response.json()
    } catch {
      data = null
    }
    if (data === null) return { ok: false, error: `HTTP ${response.status}` }
    return data
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function apiPost(path: string, body: unknown): Promise<any> {
  try {
    const response = await fetch(`${BASE}${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    let data: any = null
    try {
      data = await response.json()
    } catch {
      data = null
    }
    if (data === null) return { ok: false, error: `HTTP ${response.status}` }
    return data
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function getState(sessionId: string): Promise<StateResponse> {
  return apiGet(`/state?sessionId=${encodeURIComponent(sessionId)}`)
}

export function getModels(refresh = false): Promise<any> {
  return apiGet(`/models${refresh ? '?refresh=1' : ''}`)
}

export function getInbox(sessionId: string): Promise<any> {
  return apiGet(`/inbox?sessionId=${encodeURIComponent(sessionId)}`)
}

/**
 * List the preset library for the `/team-use` command picker. A distinct
 * lightweight endpoint keeps prompt bodies out of the dropdown fetch.
 */
export async function getPresetChoices(
  sessionId: string,
  signal?: AbortSignal,
): Promise<{ presets: PresetChoice[]; activePresetId: string | null }> {
  const response = await fetch(`${BASE}/presets?sessionId=${encodeURIComponent(sessionId)}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  })
  let data: any = null
  try {
    data = await response.json()
  } catch {
    data = null
  }
  if (!response.ok || !data || data.ok !== true) {
    const detail = typeof data?.error === 'string' && data.error.length > 0 ? data.error : `HTTP ${response.status}`
    throw new Error(`无法读取团队预设库：${detail}`)
  }
  return {
    presets: Array.isArray(data.presets) ? data.presets : [],
    activePresetId: typeof data.activePresetId === 'string' ? data.activePresetId : null,
  }
}

export function ackIntent(sessionId: string, requestId: string): Promise<any> {
  return apiPost('/ui/ack', { sessionId, requestId })
}

export function saveDraft(payload: {
  sessionId: string
  previous: Preset | null
  draft: Preset
  promptConfirmed?: boolean
}): Promise<any> {
  return apiPost('/save', payload)
}

export function generatePrompt(draft: Preset, sessionId: string): Promise<any> {
  return apiPost('/prompt/generate', { draft, sessionId })
}

export function duplicatePreset(id: string): Promise<any> {
  return apiPost('/duplicate', { id })
}

export function deletePreset(id: string): Promise<any> {
  return apiPost('/delete', { id })
}

export function applyPreset(sessionId: string, presetId: string): Promise<any> {
  return apiPost('/apply', { sessionId, presetId })
}

export function overrideModel(
  sessionId: string,
  nodeKey: string,
  action: 'pin' | 'restore',
  model?: ModelRef,
): Promise<any> {
  return apiPost('/override', { sessionId, nodeKey, action, model })
}

export function saveSessionTeam(payload: {
  sessionId: string
  previous: Preset | null
  draft: Preset
  promptConfirmed?: boolean
  expectedUpdatedAt?: number
}): Promise<any> {
  return apiPost('/session-team/save', payload)
}

export function previewSessionTeamSync(sessionId: string, regenerate = false): Promise<any> {
  return apiPost('/session-team/sync-preview', { sessionId, regenerate })
}

export function confirmSessionTeamSync(payload: any): Promise<any> {
  return apiPost('/session-team/sync-confirm', payload)
}

export function freezeSessionTeam(payload: { sessionId: string; expectedPresetRevision?: number; force?: boolean }): Promise<any> {
  return apiPost('/session-team/freeze', payload)
}

export function saveSessionTeamAs(payload: { sessionId: string; name: string }): Promise<any> {
  return apiPost('/session-team/save-as', payload)
}

export function setTeamSettings(payload: { sessionId: string; autoFollowSessionTeam: boolean }): Promise<any> {
  return apiPost('/settings', payload)
}
