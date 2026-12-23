import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import type { ThreadSummary } from '../api'
import { activityState } from '../managerActivity'
import { ManagerActivity } from './ManagerActivity'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ params, children }: { params: { id: string }; children: ReactNode }) => <a href={`/t/${params.id}`}>{children}</a>,
}))

afterEach(cleanup)

function worker(id: string, changes: Partial<ThreadSummary> = {}): ThreadSummary {
  return { id, title: id, mine: {}, last_ms: 100, ...changes } as ThreadSummary
}

test('live requests and work take precedence over settled threads', () => {
  for (const agent_state of ['awaiting_permission', 'awaiting_input', 'error'] as const)
    expect(activityState(worker('waiting', { agent_state, merged: true }))).toBe('Needs attention')
  expect(activityState(worker('review', { agent_state: 'working', review: true }))).toBe('Needs attention')
  expect(activityState(worker('background', { agent_state: 'idle', background: 1, merged: true }))).toBe('Working')
  expect(activityState(worker('finished', { merged: true }))).toBe('Settled')
  expect(activityState(worker('stopped', { agent_state: 'stopped' }))).toBe('Ready to inspect')
})

test('links workers by urgency then latest activity and marks only changes after review', () => {
  const threads = [
    worker('Earlier'),
    worker('Latest', { last_ms: 101 }),
    worker('Starting', { agent_state: 'starting' }),
    worker('Approval', { agent_state: 'awaiting_permission' }),
  ]
  const { rerender } = render(<ManagerActivity threads={threads} reviewed={{}} />)
  expect(screen.queryByText('Updated')).toBeNull()
  expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
    '/t/Approval',
    '/t/Starting',
    '/t/Latest',
    '/t/Earlier',
  ])
  const reviewed = { Earlier: 100, Latest: 100, Starting: 100, Approval: 100 }
  rerender(<ManagerActivity threads={threads} reviewed={reviewed} />)
  expect(screen.getByText('Updated').closest('a')?.getAttribute('href')).toBe('/t/Latest')
  rerender(<ManagerActivity threads={[]} reviewed={reviewed} />)
  expect(screen.getByText('No worker threads yet')).toBeTruthy()
})

test('flags a newly synced older worker and a changed clock without flagging unchanged workers', () => {
  const threads = [worker('Known'), worker('Clock', { last_ms: 99 }), worker('Newcomer', { last_ms: 50 })]
  render(<ManagerActivity threads={threads} reviewed={{ Known: 100, Clock: 100 }} />)
  expect(screen.getAllByText('Updated').map((tag) => tag.closest('a')?.getAttribute('href'))).toEqual(['/t/Clock', '/t/Newcomer'])
})
