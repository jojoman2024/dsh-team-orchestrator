import { useSyncExternalStore } from 'react'
import type { Intent, LiveInfo } from './types'

interface Snapshot {
  version: number
  intents: Record<string, Intent>
  live: Record<string, LiveInfo>
}

let snapshot: Snapshot = { version: 0, intents: {}, live: {} }
const listeners = new Set<() => void>()

function publish(next: Snapshot) {
  snapshot = next
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      /* subscriber failures must not break the poller */
    }
  }
}

export function subscribeStore(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getStoreSnapshot(): Snapshot {
  return snapshot
}

export function useStore(): Snapshot {
  return useSyncExternalStore(subscribeStore, getStoreSnapshot, getStoreSnapshot)
}

export function setIntent(sessionId: string, intent: Intent) {
  publish({
    ...snapshot,
    version: snapshot.version + 1,
    intents: { ...snapshot.intents, [sessionId]: intent },
  })
}

export function clearIntent(sessionId: string, intentId: string) {
  if (snapshot.intents[sessionId]?.id !== intentId) return
  const intents = { ...snapshot.intents }
  delete intents[sessionId]
  publish({ ...snapshot, version: snapshot.version + 1, intents })
}

export function setLive(sessionId: string, live: LiveInfo) {
  publish({
    ...snapshot,
    version: snapshot.version + 1,
    live: { ...snapshot.live, [sessionId]: live },
  })
}

export function clearSession(sessionId: string) {
  if (!(sessionId in snapshot.intents) && !(sessionId in snapshot.live)) return
  const intents = { ...snapshot.intents }
  const live = { ...snapshot.live }
  delete intents[sessionId]
  delete live[sessionId]
  publish({ ...snapshot, version: snapshot.version + 1, intents, live })
}
