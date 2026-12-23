import { Link } from '@tanstack/react-router'
import { short, type ThreadSummary } from '../api'
import { activityState, activityStates, isUpdated } from '../managerActivity'
import { useNow } from '../now'
import { byActivity } from '../sections'
import { inProgress, threadDoing } from '../threadLook'
import { agoWithSuffix } from '../time'
import { EmptyState, Tag } from '../ui'
import { ThreadMark } from './ThreadMark'

export function ManagerActivity({ threads, reviewed }: { threads: ThreadSummary[]; reviewed: Record<string, number> }) {
  const now = useNow()
  if (!threads.length)
    return <EmptyState title="No worker threads yet">Threads with any of this milestone’s labels will appear here.</EmptyState>

  const hasReview = Object.keys(reviewed).length > 0
  const sorted = [...threads].sort(byActivity)
  return (
    <div className="flex flex-col gap-5">
      {activityStates.map((state) => {
        const group = sorted.filter((thread) => activityState(thread) === state)
        if (!group.length) return null
        return (
          <section key={state}>
            <h3 className="mb-1 text-sm font-medium">
              {state} <span className="font-mono text-xs text-fg-2">{group.length}</span>
            </h3>
            <ul className="divide-y divide-line-subtle">
              {group.map((thread) => {
                const doing = threadDoing(thread) ?? (thread.merged ? 'merged' : thread.agent_state)
                return (
                  <li key={thread.id}>
                    <Link
                      to="/t/$id"
                      params={{ id: thread.id }}
                      className="flex items-center gap-2 rounded-sm px-1 py-2 hover:bg-surface-1"
                    >
                      <span className="flex w-4 shrink-0 justify-center">
                        <ThreadMark thread={thread} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm">{thread.title || short(thread.id)}</span>
                        <span className="block truncate text-xs text-fg-2">
                          {[thread.agent, doing, thread.review && inProgress(thread) && 'review requested']
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end gap-1 text-xs text-fg-2 sm:flex-row sm:items-center sm:gap-3">
                        {hasReview && isUpdated(thread, reviewed) && <Tag tone="accent">Updated</Tag>}
                        <span data-volatile title={new Date(thread.last_ms).toLocaleString()}>
                          {agoWithSuffix(thread.last_ms, now)}
                        </span>
                      </span>
                    </Link>
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
