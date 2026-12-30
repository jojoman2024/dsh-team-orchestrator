import type { NodeView } from './types'

export interface MemberDisplayState {
  /** A durable creation record (or a live agent) exists for this member. */
  created: boolean
  /** The member's agent is currently resident, not merely created. */
  live: boolean
  running: boolean
}

/**
 * Derive the display state of a member row. `created` falls back to the live
 * flag when talking to an older host that predates the catalog field, so the
 * panel keeps its previous behavior instead of inventing a "created" state.
 */
export function memberState(node: NodeView | undefined): MemberDisplayState | null {
  if (!node) return null
  const live = Boolean(node.live ?? node.spawned)
  const created = node.created ?? Boolean(node.spawned)
  return { created, live, running: Boolean(node.running) }
}
