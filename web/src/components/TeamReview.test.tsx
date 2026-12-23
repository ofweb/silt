import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, test, vi } from 'vitest'
import type { Action, Attempt, Team, TeamTask } from '../teamContract'
import { TeamReview } from './TeamReview'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ params, children }: { params: { id: string }; children: ReactNode }) => <a href={`/t/${params.id}`}>{children}</a>,
}))

const candidate = 'a'.repeat(40)
const delivery = { branch: 'silt/team/abc', commit: 'd'.repeat(40) }
const task: TeamTask = {
  id: 'release',
  title: 'Release notes',
  instructions: '',
  depends: [],
  machine: 'local',
  stage: 'blocked',
  reason: 'Release title needed',
  checkpoint: '',
  commit: '',
}

function milestone(changes: Partial<Team> = {}): Team {
  return {
    id: 'abc',
    repo: 'silt',
    clone: '/repo',
    rev: 1,
    objective: {
      outcome: 'Prepare the release',
      criteria: '',
      limits: '',
      notes: '',
      agent: '',
      verifier: '',
      preset: 'ask_before_commands',
      concurrency: 1,
      minutes: 30,
      maxAttempts: 2,
    },
    phase: 'review',
    base: 'b'.repeat(40),
    candidate,
    started: 100,
    deadline: 0,
    reviewed: 200,
    plan: '',
    tasks: [task],
    attempts: [],
    decisions: [],
    documents: [],
    events: [],
    verification: '',
    docsReview: '',
    briefing: '',
    problem: '',
    ...changes,
  }
}

function attempt(changes: Partial<Attempt> = {}): Attempt {
  return {
    id: 'a',
    role: 'worker',
    task: task.id,
    machine: 'local',
    agent: '',
    thread: 'thread-local',
    base: 'b'.repeat(40),
    started: 100,
    updated: 200,
    state: 'waiting',
    result: '',
    error: '',
    ...changes,
  }
}

const action = () => vi.fn<(action: Action) => Promise<void>>().mockResolvedValue(undefined)

function openSummary(label: string) {
  const summary = screen.getByText(label, { selector: 'summary' })
  const details = summary.closest('details')!
  details.open = true
  fireEvent(details, new Event('toggle'))
}

test('shows changes since the last review and links only local threads in history', () => {
  const act = action()
  const team = milestone({
    briefing: 'The release title needs a decision.',
    problem: 'Milestone requires attention.',
    tasks: [{ ...task, stage: 'verified', commit: candidate }],
    attempts: [
      attempt({ error: 'Approval required' }),
      attempt({ id: 'b', machine: 'remote', thread: 'thread-remote', state: 'finished' }),
    ],
    events: [
      { at: 100, text: 'Milestone started' },
      { at: 200, text: 'Last review' },
      { at: 300, text: 'Remote run finished', thread: 'thread-remote' },
      { at: 400, text: 'Worker asked for permission', thread: 'thread-local' },
    ],
  })
  const delivered = { ...team, delivery }
  render(<TeamReview team={delivered} act={act} busy={false} />)

  expect(screen.getByText('The release title needs a decision.')).toBeVisible()
  expect(screen.getByRole('alert')).toHaveTextContent('Milestone requires attention.')
  expect(screen.getByRole('list', { name: 'Runs waiting for input' })).toHaveTextContent('Approval required')
  expect(screen.getByText(/2 events since review/)).toBeVisible()
  expect(act).not.toHaveBeenCalled()

  openSummary('Event history · 2 new')
  const history = screen.getByRole('list', { name: 'Milestone events' })
  const entries = within(history).getAllByRole('listitem')
  expect(entries[0]).toHaveTextContent('Worker asked for permission')
  expect(within(entries[0]).getByRole('link')).toHaveAttribute('href', '/t/thread-local')
  expect(within(entries[1]).queryByRole('link')).toBeNull()
  expect(within(history).getAllByText('New')).toHaveLength(2)

  fireEvent.click(screen.getByRole('button', { name: 'Mark reviewed' }))
  fireEvent.click(screen.getByRole('button', { name: 'Request fresh briefing' }))
  expect(act.mock.calls).toEqual([[{ type: 'reviewed' }], [{ type: 'brief' }]])
})

test('asks a milestone or task decision and preserves an answer on failure', async () => {
  const act = action().mockRejectedValueOnce(new Error('Conflict'))
  render(
    <TeamReview
      team={milestone({
        phase: 'running',
        tasks: [
          task,
          { ...task, id: 'build', title: 'Build', stage: 'ready' },
          { ...task, id: 'docs', title: 'Docs', stage: 'running' },
          { ...task, id: 'test', title: 'Tests', stage: 'verified' },
        ],
        decisions: [
          { id: 'title', task: task.id, question: 'Which title?', answer: '', created: 300 },
          { id: 'date', task: '', question: 'Which date?', answer: 'Thursday', created: 200 },
        ],
      })}
      act={act}
      busy={false}
    />,
  )
  expect(screen.queryByText('Which date?')).toBeNull()
  const answer = screen.getByRole('textbox', { name: 'Answer' })
  const send = screen.getByRole('button', { name: 'Send answer' })
  expect(send).toBeDisabled()
  fireEvent.change(answer, { target: { value: '  Winter release  ' } })
  expect(act).not.toHaveBeenCalled()
  fireEvent.click(send)
  expect(act).toHaveBeenLastCalledWith({ type: 'answer', decision: 'title', text: 'Winter release' })
  await waitFor(() => expect(answer).toHaveValue('  Winter release  '))
  fireEvent.click(send)
  await waitFor(() => expect(answer).toHaveValue(''))

  openSummary('Ask for a decision')
  const picker = screen.getByRole('combobox', { name: 'Task (optional)' })
  expect(
    within(picker)
      .getAllByRole('option')
      .map((option) => option.textContent),
  ).toEqual(['Milestone', 'Release notes', 'Build', 'Docs'])
  const question = screen.getByRole('textbox', { name: 'Question' })
  const ask = screen.getByRole('button', { name: 'Ask decision' })
  fireEvent.change(question, { target: { value: '  When should this ship? ' } })
  fireEvent.click(ask)
  expect(act).toHaveBeenLastCalledWith({ type: 'ask', task: '', text: 'When should this ship?' })
  await waitFor(() => expect(question).toHaveValue(''))
  fireEvent.change(picker, { target: { value: task.id } })
  fireEvent.change(question, { target: { value: 'Which version?' } })
  fireEvent.click(ask)
  expect(act).toHaveBeenLastCalledWith({ type: 'ask', task: task.id, text: 'Which version?' })
  await waitFor(() => expect(question).toHaveValue(''))
})

test('shows candidate and delivery evidence and closes only after review and confirmation', () => {
  const act = action()
  const team = milestone({
    verification: 'Unit tests passed.',
    docsReview: 'Release notes inspected.',
    tasks: [{ ...task, stage: 'delivered', commit: candidate }],
  })
  const { rerender } = render(<TeamReview team={team} act={act} busy={false} />)
  expect(screen.getByText('Proposed')).toBeVisible()
  expect(screen.getByText(candidate)).toBeVisible()
  expect(screen.getByText('Unit tests passed.')).toBeVisible()
  expect(screen.getByText('Release notes inspected.')).toBeVisible()
  const review = screen.getByRole('button', { name: 'Mark reviewed' })
  const close = screen.getByRole('button', { name: 'Close milestone' })
  expect(review).toBeDisabled()
  expect(close).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Retry verification' }))
  expect(act).toHaveBeenLastCalledWith({ type: 'verify' })

  const verified = { ...team, reviewed: 0, tasks: [{ ...task, stage: 'verified' as const, commit: candidate }] }
  rerender(<TeamReview team={verified} act={act} busy={false} />)
  expect(screen.getByText('Verified')).toBeVisible()
  expect(review).toBeDisabled()

  const delivered = { ...verified, delivery }
  rerender(<TeamReview team={delivered} act={act} busy={false} />)
  expect(screen.getByText(delivery.branch)).toBeVisible()
  expect(screen.getByText(delivery.commit)).toBeVisible()
  expect(screen.getByText(candidate)).toBeVisible()
  expect(close).toBeDisabled()
  fireEvent.click(review)
  expect(act).toHaveBeenLastCalledWith({ type: 'reviewed' })

  rerender(<TeamReview team={{ ...delivered, reviewed: 500, attempts: [attempt()] }} act={act} busy={false} />)
  expect(close).toBeDisabled()
  rerender(<TeamReview team={{ ...delivered, reviewed: 500 }} act={act} busy={false} />)
  fireEvent.click(close)
  expect(act).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByText('Cancel', { selector: 'button' }))
  expect(act).toHaveBeenCalledTimes(2)
  fireEvent.click(close)
  fireEvent.click(screen.getByText('Confirm close', { selector: 'button' }))
  expect(act).toHaveBeenLastCalledWith({ type: 'complete' })
  expect(screen.queryByText('Confirm close', { selector: 'button' })).toBeNull()
})

test('requires approval before briefing and prevents launching while paused', () => {
  const act = action()
  const { rerender } = render(<TeamReview team={milestone({ phase: 'proposed' })} act={act} busy={false} />)
  const brief = screen.getByRole('button', { name: 'Request fresh briefing' })
  expect(brief).toBeDisabled()
  rerender(<TeamReview team={milestone({ phase: 'paused' })} act={act} busy={false} />)
  expect(brief).toBeDisabled()
  rerender(<TeamReview team={milestone({ phase: 'running' })} act={act} busy={false} />)
  expect(brief).toBeEnabled()
  expect(act).not.toHaveBeenCalled()
})

test('expands document snapshots with source revisions and disables busy mutations', () => {
  const act = action()
  const team = milestone({
    documents: [{ path: '.workflow/direction.md', revision: 'c'.repeat(40), text: 'Ship the release.' }],
    attempts: [attempt({ role: 'verifier', state: 'working' })],
  })
  const { rerender } = render(<TeamReview team={team} act={act} busy />)
  expect(screen.getByRole('button', { name: 'Mark reviewed' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Request fresh briefing' })).toBeDisabled()
  openSummary('Project documents (1)')
  openSummary('.workflow/direction.md')
  expect(screen.getByText('c'.repeat(40))).toBeVisible()
  expect(screen.getByText('Ship the release.')).toBeVisible()
  const refresh = screen.getByRole('button', { name: 'Refresh documents' })
  expect(refresh).toBeDisabled()
  expect(act).not.toHaveBeenCalled()

  rerender(<TeamReview team={team} act={act} busy={false} />)
  expect(screen.getByRole('button', { name: 'Retry verification' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Close milestone' })).toBeDisabled()
  fireEvent.click(refresh)
  expect(act).toHaveBeenCalledExactlyOnceWith({ type: 'refresh' })
})
