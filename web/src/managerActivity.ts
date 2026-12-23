import type { ThreadSummary } from './api'
import { needsYou, settled } from './sections'
import { inProgress } from './threadLook'

export const activityStates = ['Needs attention', 'Working', 'Ready to inspect', 'Settled'] as const

/** A personal pin or snooze doesn't change what a worker needs. Settling a thread can leave its agent running. */
export function activityState(thread: ThreadSummary): (typeof activityStates)[number] {
  if (needsYou(thread)) return 'Needs attention'
  if (inProgress(thread)) return 'Working'
  if (settled(thread)) return 'Settled'
  return 'Ready to inspect'
}

/** A worker can sync after review even when its last activity predates the reviewer's clock. */
export function isUpdated(thread: ThreadSummary, reviewed: Record<string, number>): boolean {
  return reviewed[thread.id] !== thread.last_ms
}
