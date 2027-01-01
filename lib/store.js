/**
 * Durable state for the team library and per-Session bindings.
 *
 * One small JSON file is owned by the plugin. Writes are atomic (temp file +
 * rename), and validation happens before any data is committed.
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  PROMPT_MODE,
  ValidationError,
  generatePrompt,
  hasPromptAffectingChanges,
  normalizePreset,
  snapshotPreset,
} from './model.js'

export const STATE_VERSION = 1

function emptyState() {
  return {
    schemaVersion: STATE_VERSION,
    presets: [],
    bindings: {},
    settings: { autoFollowSessionTeam: false },
  }
}

function copy(value) {
  return JSON.parse(JSON.stringify(value))
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export class TeamStore {
  constructor(filePath) {
    this.filePath = filePath
    this.state = this.read()
  }

  read() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
      if (!isObject(raw) || !Array.isArray(raw.presets)) return emptyState()
      const state = emptyState()
      state.presets = raw.presets.map((entry) => {
        try {
          return normalizePreset(entry)
        } catch {
          return null
        }
      }).filter(Boolean)
      if (isObject(raw.bindings)) state.bindings = raw.bindings
      if (isObject(raw.settings)) {
        state.settings.autoFollowSessionTeam = raw.settings.autoFollowSessionTeam === true
      }
      return state
    } catch {
      return emptyState()
    }
  }

  /** Reload from disk before a read-modify-write to reduce lost updates. */
  reload() {
    this.state = this.read()
  }

  persist() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const temp = `${this.filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
    const body = JSON.stringify(this.state, null, 2)
    fs.writeFileSync(temp, body, 'utf8')
    fs.renameSync(temp, this.filePath)
  }

  listPresets() {
    this.reload()
    return copy(this.state.presets).map((preset) => this.publicPreset(preset))
  }

  publicPreset(preset) {
    return copy(preset)
  }

  getPreset(id) {
    this.reload()
    const preset = this.state.presets.find((entry) => entry.id === id)
    return preset ? copy(preset) : undefined
  }

  nameTaken(name, exceptId) {
    const key = name.trim().toLocaleLowerCase()
    return this.state.presets.some((entry) => entry.id !== exceptId && entry.name.toLocaleLowerCase() === key)
  }

  /**
   * Create or replace a preset. Existing records keep their id/createdAt and
   * revision is incremented. A stale `expectedRevision` rejects the write.
   */
  savePreset(raw, { expectedRevision, newNameOk = true } = {}) {
    this.reload()
    const exists = raw && typeof raw.id === 'string' ? this.state.presets.find((entry) => entry.id === raw.id) : undefined
    if (exists) {
      if (expectedRevision !== undefined && expectedRevision !== exists.revision) {
        const error = new ValidationError('团队预设已被其他修改更新，请重新载入后再保存', 'STALE_REVISION')
        error.currentRevision = exists.revision
        throw error
      }
    }
    const source = { ...raw, id: exists?.id ?? raw?.id, revision: exists ? exists.revision : 1, createdAt: exists?.createdAt, updatedAt: Date.now() }
    const normalized = normalizePreset(source)
    if (!existingNameOk(exists, normalized, this.state.presets)) {
      if (!newNameOk) throw new ValidationError(`已存在名为「${normalized.name}」的团队预设`, 'DUPLICATE_NAME')
      throw new ValidationError(`已存在名为「${normalized.name}」的团队预设，请换一个名称`, 'DUPLICATE_NAME')
    }
    if (exists) {
      normalized.revision = exists.revision + 1
      normalized.createdAt = exists.createdAt
      normalized.updatedAt = Date.now()
      const index = this.state.presets.findIndex((entry) => entry.id === exists.id)
      this.state.presets[index] = normalized
    } else {
      normalized.revision = 1
      normalized.createdAt = Date.now()
      normalized.updatedAt = Date.now()
      this.state.presets.push(normalized)
    }
    this.persist()
    return copy(normalized)
  }

  renamePreset(id, name) {
    const existing = this.getPreset(id)
    if (!existing) throw new ValidationError('找不到这个团队预设', 'NOT_FOUND')
    const target = name.trim()
    if (!target) throw new ValidationError('团队名称不能为空')
    if (this.nameTaken(target, id)) throw new ValidationError(`已存在名为「${target}」的团队预设`, 'DUPLICATE_NAME')
    return this.savePreset({ ...existing, name: target, updatedAt: Date.now() }, { expectedRevision: existing.revision })
  }

  duplicatePreset(id, requestedName) {
    const source = this.getPreset(id)
    if (!source) throw new ValidationError('找不到这个团队预设', 'NOT_FOUND')
    let base = String(requestedName ?? `${source.name} 副本`).trim() || '未命名团队'
    let name = base.slice(0, 80)
    let counter = 2
    while (this.nameTaken(name, undefined)) {
      const suffix = ` ${counter}`
      name = `${base.slice(0, 80 - suffix.length)}${suffix}`
      counter += 1
    }
    const duplicate = normalizePreset({
      ...source,
      id: undefined,
      name,
      revision: 1,
      createdAt: undefined,
      updatedAt: undefined,
    })
    duplicate.id = `p_${randomUUID().replaceAll('-', '').slice(0, 10)}`
    duplicate.revision = 1
    duplicate.createdAt = Date.now()
    duplicate.updatedAt = Date.now()
    this.state.presets.push(duplicate)
    this.persist()
    return copy(duplicate)
  }

  deletePreset(id) {
    this.reload()
    const index = this.state.presets.findIndex((entry) => entry.id === id)
    if (index < 0) throw new ValidationError('找不到这个团队预设', 'NOT_FOUND')
    const [removed] = this.state.presets.splice(index, 1)
    // A binding is a snapshot, so deleting the library entry does not have to
    // delete an already-active team. Drop stale references only.
    for (const [sessionId, binding] of Object.entries(this.state.bindings)) {
      if (binding && binding.presetId === id) {
        // Keep the active snapshot; it remains usable until the user switches.
        this.state.bindings[sessionId] = { ...binding, presetDeleted: true }
      }
    }
    this.persist()
    return copy(removed)
  }

  getBinding(sessionId) {
    this.reload()
    const binding = this.state.bindings[sessionId]
    return binding ? copy(binding) : undefined
  }

  /**
   * Read-only, no disk reload. Used by the synchronous system-prompt callback
   * that runs on every assembly; the in-memory state is kept current by every
   * mutation performed through this store.
   */
  peekBinding(sessionId) {
    return this.state.bindings[sessionId]
  }

  peekPreset(id) {
    return this.state.presets.find((entry) => entry.id === id)
  }

  listBindings() {
    this.reload()
    return copy(this.state.bindings)
  }

  /** Read-only live view of the in-memory bindings (no disk reload). */
  peekBindings() {
    return this.state.bindings
  }

  getSettings() {
    this.reload()
    return copy(this.state.settings)
  }

  setSettings(patch = {}) {
    this.reload()
    if (typeof patch.autoFollowSessionTeam === 'boolean') {
      this.state.settings.autoFollowSessionTeam = patch.autoFollowSessionTeam
    }
    this.persist()
    return copy(this.state.settings)
  }

  /**
   * Write a new binding snapshot for a Session. When re-applying a preset,
   * callers may carry over Session-added members/groups and the Session's
   * original team baseline via options.
   */
  bind(sessionId, preset, options = {}) {
    this.reload()
    const now = options.now ?? Date.now()
    const previous = this.state.bindings[sessionId]
    const snapshot = snapshotPreset(preset)
    const groups = snapshot.groups.map((group) => ({ ...group }))
    const members = snapshot.members.map((member) => ({
      ...member,
      models: member.models.map((ref) => ({ ...ref })),
    }))
    for (const group of Array.isArray(options.sessionGroups) ? options.sessionGroups : []) {
      if (!group || typeof group !== 'object' || typeof group.id !== 'string') continue
      if (!groups.some((entry) => entry.id === group.id)) groups.push({ id: group.id, title: String(group.title ?? '') })
    }
    for (const member of Array.isArray(options.sessionMembers) ? options.sessionMembers : []) {
      if (!member || typeof member !== 'object' || typeof member.id !== 'string') continue
      if (members.some((entry) => entry.id === member.id || (member.dispatchName && entry.dispatchName === member.dispatchName))) continue
      let groupId = member.groupId
      if (!groups.some((entry) => entry.id === groupId)) groupId = groups[0]?.id
      if (!groupId) continue
      members.push({
        id: member.id,
        name: String(member.name ?? ''),
        dispatchName: String(member.dispatchName ?? ''),
        groupId,
        role: String(member.role ?? ''),
        deliverables: String(member.deliverables ?? ''),
        boundaries: String(member.boundaries ?? ''),
        models: Array.isArray(member.models) ? member.models.map((ref) => ({ ...ref })) : [],
      })
    }
    let sessionTeamSince
    if (Number.isSafeInteger(options.sessionTeamSince)) sessionTeamSince = options.sessionTeamSince
    else if (Number.isSafeInteger(previous?.sessionTeamSince)) sessionTeamSince = previous.sessionTeamSince
    else if (previous) sessionTeamSince = 0
    else sessionTeamSince = now
    const binding = {
      sessionId,
      ...snapshot,
      groups,
      members,
      activatedAt: now,
      updatedAt: now,
      sessionTeamSince,
      confirmExtrasBefore: Number.isSafeInteger(options.confirmExtrasBefore) ? options.confirmExtrasBefore : 0,
      sessionAdded: Array.isArray(options.sessionAdded) ? copy(options.sessionAdded) : [],
      ignoredSessionMembers: Array.isArray(options.ignoredSessionMembers) ? copy(options.ignoredSessionMembers) : [],
      promptPending: options.promptPending === true,
      promptPendingBase: options.promptPendingBase && typeof options.promptPendingBase === 'object' ? copy(options.promptPendingBase) : null,
      promptPendingError: typeof options.promptPendingError === 'string' ? options.promptPendingError : null,
    }
    this.state.bindings[sessionId] = binding
    this.persist()
    return copy(binding)
  }

  /**
   * Read-modify-write one binding. `expectedUpdatedAt` rejects a save when the
   * Session team changed underneath the editor (e.g. a member was auto-added).
   */
  updateBinding(sessionId, mutate, { expectedUpdatedAt } = {}) {
    this.reload()
    const current = this.state.bindings[sessionId]
    if (!current) throw new ValidationError('当前会话没有启用团队', 'NO_ACTIVE_TEAM')
    const currentToken = current.updatedAt ?? current.activatedAt ?? 0
    if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== null && Number(expectedUpdatedAt) !== Number(currentToken)) {
      const error = new ValidationError('会话团队在编辑期间发生了变化（可能有新增成员或同步），请刷新后重试', 'STALE_SESSION_TEAM')
      error.currentUpdatedAt = currentToken
      throw error
    }
    const next = copy(current)
    const result = mutate(next)
    const updated = result && typeof result === 'object' && !Array.isArray(result) ? result : next
    updated.sessionId = sessionId
    updated.updatedAt = Date.now()
    this.state.bindings[sessionId] = updated
    this.persist()
    return copy(updated)
  }

  clearBinding(sessionId) {
    this.reload()
    if (this.state.bindings[sessionId] !== undefined) {
      delete this.state.bindings[sessionId]
      this.persist()
    }
  }

  /** Update an active binding snapshot (re-apply after a save). */
  refreshBinding(sessionId, preset, options = {}) {
    return this.bind(sessionId, preset, options)
  }
}

function existingNameOk(exists, normalized, presets) {
  const key = normalized.name.trim().toLocaleLowerCase()
  return !presets.some((entry) => entry.id !== exists?.id && entry.name.trim().toLocaleLowerCase() === key)
}

/** Generate a fresh auto prompt and report whether prompt-affecting fields changed. */
export function regeneratePrompt(preset) {
  return {
    prompt: generatePrompt(preset),
    promptMode: PROMPT_MODE.auto,
    affected: true,
  }
}

export { hasPromptAffectingChanges }
