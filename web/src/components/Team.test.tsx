import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import type { Action, Attempt, Team, TeamView } from '../teamContract'
import { TeamDelivery } from './Team'

vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children: ReactNode }) => <a>{children}</a> }))
vi.mock('./TeamReview', () => ({ TeamReview: ({ team }: { team: Team }) => <p>Review {team.objective.outcome}</p> }))

const objective: Team['objective'] = {
  outcome: 'Release the CLI',
  criteria: 'Pass smoke tests',
  limits: 'Local only',
  notes: '',
  agent: 'codex',
  verifier: 'codex',
  preset: 'ask_before_commands',
  concurrency: 1,
  minutes: 60,
  maxAttempts: 6,
}
const task: Team['tasks'][number] = {
  id: 'release',
  title: 'Build binaries',
  instructions: 'Build the CLI',
  depends: [],
  machine: 'local',
  stage: 'ready',
  reason: '',
  commit: '',
  checkpoint: '',
}
const original: Team = {
  id: 'abcd',
  repo: 'project with spaces',
  clone: '/project',
  rev: 1,
  objective,
  phase: 'draft',
  base: 'a'.repeat(40),
  candidate: '',
  started: 0,
  deadline: 0,
  reviewed: 0,
  plan: '',
  tasks: [],
  attempts: [],
  decisions: [],
  documents: [],
  events: [],
  verification: '',
  docsReview: '',
  briefing: '',
  problem: '',
}
const proposed: Team = { ...original, phase: 'proposed', plan: 'Build the package.', tasks: [task] }
const planner: Attempt = {
  id: 'planner-1',
  role: 'planner',
  task: '',
  machine: 'local',
  agent: 'codex',
  thread: '',
  base: original.base,
  started: 0,
  updated: 0,
  state: 'finished',
  result: '',
  error: '',
}

function open(initial: Team | null, onAction?: (action: Action) => Team | Response) {
  let team = initial
  const fetcher = vi.fn(async (path: string, options: RequestInit) => {
    if (path === '/api/agents') return Response.json({ agents: [{ id: 'codex', name: 'Codex' }] })
    if (options.method === 'POST') {
      const { action } = JSON.parse(String(options.body)) as { action: Action }
      const next = onAction?.(action)
      if (next instanceof Response) return next
      if (next) team = next
    }
    return Response.json({ team, machines: ['local', 'build-box'], now: Date.now() } satisfies TeamView)
  })
  vi.stubGlobal('fetch', fetcher)
  sessionStorage.setItem('silt-token', 'test-token')
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <TeamDelivery repo={original.repo} scope="local" defaultAgent="codex" manual={<p>Manual milestone</p>} />
    </QueryClientProvider>,
  )
  const posts = () =>
    fetcher.mock.calls.filter(([path]) => path === '/team').map(([, request]) => JSON.parse(String(request.body)))
  return {
    fetcher,
    posts,
    update: (next: Team) => {
      team = next
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

test('requires explicit approval and submits the edited plan', async () => {
  const { fetcher, posts } = open(original, (action) => {
    if (action.type === 'plan') return { ...original, rev: 2, phase: 'proposed', plan: 'Build the package.', tasks: [task] }
    if (action.type === 'approve') return { ...original, rev: 3, phase: 'running', tasks: [{ ...task, ...action.tasks[0] }] }
    throw new Error('Unexpected action')
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Request manager plan' }))
  expect(await screen.findByText('Build the package.')).toBeInTheDocument()
  expect(fetcher).toHaveBeenCalledWith(
    '/team?repo=project+with+spaces',
    expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer test-token', 'X-Silt-Request': '1' }),
    }),
  )
  expect(posts()).toEqual([{ repo: original.repo, rev: 1, action: { type: 'plan' } }])
  expect(screen.getByText('Review Release the CLI')).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('Task title'), { target: { value: 'Build and sign' } })
  fireEvent.change(screen.getByLabelText('Machine'), { target: { value: 'build-box' } })
  fireEvent.click(screen.getByRole('button', { name: 'Approve and dispatch' }))
  expect(await screen.findByRole('heading', { name: 'Build and sign' })).toBeInTheDocument()
  expect(posts().at(-1)).toMatchObject({
    repo: original.repo,
    rev: 2,
    action: { type: 'approve', tasks: [{ machine: 'build-box' }] },
  })
})

test('refreshes a stale revision without discarding objective edits', async () => {
  let stale = true
  const { posts, update } = open(original, (action) => {
    if (stale) {
      stale = false
      update({ ...original, rev: 4 })
      return Response.json({ error: 'Milestone changed. Reload and retry.' }, { status: 409 })
    }
    if (action.type !== 'save') throw new Error('Expected save')
    return { ...original, rev: 5, objective: action.objective }
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Edit objective' }))
  fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: 'Release the CLI and SDK' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save objective' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('The milestone changed')
  expect(screen.getByLabelText('Outcome')).toHaveValue('Release the CLI and SDK')
  fireEvent.click(screen.getByRole('button', { name: 'Save objective' }))
  expect(await screen.findByRole('heading', { name: 'Release the CLI and SDK' })).toBeInTheDocument()
  expect(posts().map(({ rev }) => rev)).toEqual([1, 4])
})

test.each([null, 'complete'] as const)('starts a new milestone from %s with the team agent as verifier', async (phase) => {
  const { posts } = open(phase ? { ...original, phase } : null, (action) => {
    if (action.type !== 'save') throw new Error('Expected save')
    return { ...original, id: 'deaf', objective: action.objective }
  })
  if (phase) fireEvent.click(await screen.findByRole('button', { name: 'New milestone' }))
  await screen.findByRole('heading', { name: 'Start a team milestone' })
  expect(screen.getByLabelText('Attempt limit')).toHaveValue(12)
  fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: 'Ship the SDK' } })
  fireEvent.change(screen.getByLabelText('Evidence required'), { target: { value: objective.criteria } })
  fireEvent.change(screen.getByLabelText('Authority and limits'), { target: { value: objective.limits } })
  fireEvent.click(screen.getByRole('button', { name: 'Save milestone' }))
  expect(await screen.findByRole('heading', { name: 'Ship the SDK' })).toBeInTheDocument()
  expect(posts().at(-1)).toMatchObject({ rev: phase ? 1 : 0, action: { type: 'save', objective: { verifier: 'codex' } } })
})

test('edits an objective from a proposal and returns to draft on save', async () => {
  const { posts } = open(proposed, (action) => {
    if (action.type !== 'save') throw new Error('Expected save')
    return { ...original, rev: 2, objective: action.objective }
  })
  await screen.findByRole('heading', { name: 'Proposed plan' })
  fireEvent.change(screen.getByLabelText('Task title'), { target: { value: 'Unsaved task edit' } })
  fireEvent.click(screen.getByRole('button', { name: 'Edit objective' }))
  expect(screen.queryByRole('button', { name: 'Approve and dispatch' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.getByLabelText('Task title')).toHaveValue('Unsaved task edit')
  fireEvent.click(screen.getByRole('button', { name: 'Edit objective' }))
  fireEvent.change(screen.getByLabelText('Attempt limit'), { target: { value: '15' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save objective' }))
  expect(await screen.findByRole('button', { name: 'Request manager plan' })).toBeEnabled()
  expect(posts()).toMatchObject([{ rev: 1, action: { type: 'save', objective: { maxAttempts: 15 } } }])
  expect(screen.queryByRole('heading', { name: 'Proposed plan' })).toBeNull()
})

test('keeps task edits if replanning fails and resets them when a new proposal arrives', async () => {
  let blocked = true
  const { posts } = open({ ...proposed, attempts: [planner] }, (action) => {
    if (action.type !== 'plan') throw new Error('Expected plan')
    if (blocked) {
      blocked = false
      return Response.json({ error: 'Resolve open decisions before planning' }, { status: 409 })
    }
    return {
      ...proposed,
      rev: 3,
      tasks: [{ ...task, title: 'Build release archives' }],
      attempts: [planner, { ...planner, id: 'planner-2' }],
    }
  })
  await screen.findByRole('heading', { name: 'Proposed plan' })
  fireEvent.change(screen.getByLabelText('Task title'), { target: { value: 'Unsaved task edit' } })
  fireEvent.click(screen.getByRole('button', { name: 'Request a new plan' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Resolve open decisions before planning')
  expect(screen.getByLabelText('Task title')).toHaveValue('Unsaved task edit')
  fireEvent.click(screen.getByRole('button', { name: 'Request a new plan' }))
  expect(await screen.findByDisplayValue('Build release archives')).toBeInTheDocument()
  expect(screen.queryByDisplayValue('Unsaved task edit')).toBeNull()
  expect(posts().map(({ action }) => action)).toEqual([{ type: 'plan' }, { type: 'plan' }])
})

test('warns when prior attempts and the edited plan exceed the limit for one pass', async () => {
  open({ ...proposed, objective: { ...objective, maxAttempts: 5 }, attempts: [planner, { ...planner, id: 'planner-2' }] })
  await screen.findByRole('heading', { name: 'Proposed plan' })
  expect(screen.getByText('2 of 5 attempts used.', { exact: false })).toBeInTheDocument()
  expect(screen.queryByRole('status')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Add task' }))
  expect(screen.getByRole('status')).toHaveTextContent('too low for one pass')
  expect(screen.getByRole('button', { name: 'Approve and dispatch' })).toHaveAccessibleDescription(
    expect.stringContaining('One pass needs 4 more'),
  )
})

test.each(['pause', 'stop'] as const)('can %s from review', async (type) => {
  const { posts } = open({ ...original, phase: 'review' }, (action) => {
    if (action.type !== type) throw new Error(`Expected ${type}`)
    return { ...original, rev: 2, phase: 'paused' }
  })
  fireEvent.click(await screen.findByRole('button', { name: type === 'pause' ? 'Pause' : 'Stop' }))
  if (type === 'stop') {
    expect(posts()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Stop active attempts' }))
  }
  expect(await screen.findByRole('button', { name: 'Resume' })).toBeInTheDocument()
  expect(posts()).toMatchObject([{ action: { type } }])
})

test.each(['claim', 'retry'] as const)('can %s a delivered task when candidate assembly fails', async (type) => {
  const failed: Team = {
    ...original,
    phase: 'running',
    problem: 'Could not assemble the candidate from delivered commits: Git conflict in task fix',
    tasks: [{ ...task, stage: 'delivered', commit: 'b'.repeat(40) }],
  }
  const { posts } = open(failed, (action) => {
    if (action.type !== type) throw new Error(`Expected ${type}`)
    return { ...failed, rev: 2, problem: '', tasks: [{ ...task, stage: type === 'claim' ? 'human' : 'ready' }] }
  })
  fireEvent.click(await screen.findByRole('button', { name: type === 'claim' ? 'Claim' : 'Retry task' }))
  expect(await screen.findByText(type === 'claim' ? 'Claimed by human' : 'Ready')).toBeInTheDocument()
  expect(posts()).toMatchObject([{ action: { type, task: task.id } }])
})

test('requires a Silt check and a separate confirmation before abandoning an uncertain attempt', async () => {
  const prototype = HTMLDialogElement.prototype
  if (!prototype.showModal) {
    Object.assign(prototype, {
      showModal(this: HTMLDialogElement) {
        this.open = true
      },
      close(this: HTMLDialogElement) {
        this.open = false
      },
    })
    onTestFinished(() => {
      Reflect.deleteProperty(prototype, 'showModal')
      Reflect.deleteProperty(prototype, 'close')
    })
  }
  const run: Attempt = { ...planner, id: 'uncertain', role: 'worker', task: task.id, state: 'launching' }
  const paused: Team = { ...original, phase: 'paused', attempts: [run, { ...run, id: 'known', thread: 'thread-1' }] }
  const { posts } = open(paused, (action) => {
    if (action.type !== 'abandon') throw new Error('Expected abandon')
    return { ...paused, rev: 2, attempts: [{ ...run, state: 'cancelled' }, paused.attempts[1]] }
  })
  const abandon = await screen.findByRole('button', { name: 'Abandon attempt' })
  fireEvent.click(abandon)
  let dialog = within(screen.getByRole('dialog', { name: 'Abandon uncertain attempt?' }))
  expect(dialog.getByRole('button', { name: 'Confirm abandon' })).toBeDisabled()
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
  expect(posts()).toEqual([])

  fireEvent.click(abandon)
  dialog = within(screen.getByRole('dialog', { name: 'Abandon uncertain attempt?' }))
  fireEvent.click(dialog.getByRole('checkbox', { name: /I checked Silt/ }))
  expect(posts()).toEqual([])
  fireEvent.click(dialog.getByRole('button', { name: 'Confirm abandon' }))
  expect(await screen.findByText('cancelled')).toBeInTheDocument()
  expect(posts()).toMatchObject([{ rev: 1, action: { type: 'abandon', attempt: run.id } }])
  expect(screen.queryByRole('button', { name: 'Abandon attempt' })).toBeNull()
})

test('requires dependent tasks to use the local machine', async () => {
  const deploy = { ...task, id: 'package', title: 'Package binaries', depends: [task.id], machine: 'build-box' }
  const { posts } = open({ ...proposed, tasks: [task, deploy] }, (action) => {
    if (action.type !== 'approve') throw new Error('Expected approve')
    return { ...original, rev: 2, phase: 'running' }
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Approve and dispatch' }))
  expect(screen.getByRole('alert')).toHaveTextContent('Tasks with dependencies must run on local')
  expect(posts()).toEqual([])
  fireEvent.change(within(screen.getByRole('group', { name: 'Task 2' })).getByLabelText('Machine'), {
    target: { value: 'local' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Approve and dispatch' }))
  expect(await screen.findByText('In delivery')).toBeInTheDocument()
  expect(posts()[0].action.tasks[1]).toMatchObject({ id: deploy.id, machine: 'local' })
})

test.each(['review', 'complete', 'decision'] as const)('shows TeamReview before tasks for %s', async (state) => {
  open({
    ...original,
    phase: state === 'decision' ? 'running' : state,
    tasks: [task],
    decisions: state === 'decision' ? [{ id: 'decision', question: 'Which files?', task: task.id, answer: '', created: 1 }] : [],
  })
  const review = await screen.findByText('Review Release the CLI')
  const tasks = screen.getByRole('heading', { name: 'Tasks' })
  expect(review.compareDocumentPosition(tasks) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})
