import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import type { Action, Team, TeamView } from '../teamContract'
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
      return Response.json({ error: 'Stale revision' }, { status: 409 })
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
  fireEvent.change(screen.getByLabelText('Outcome'), { target: { value: 'Ship the SDK' } })
  fireEvent.change(screen.getByLabelText('Evidence required'), { target: { value: objective.criteria } })
  fireEvent.change(screen.getByLabelText('Authority and limits'), { target: { value: objective.limits } })
  fireEvent.click(screen.getByRole('button', { name: 'Save milestone' }))
  expect(await screen.findByRole('heading', { name: 'Ship the SDK' })).toBeInTheDocument()
  expect(posts().at(-1)).toMatchObject({ rev: phase ? 1 : 0, action: { type: 'save', objective: { verifier: 'codex' } } })
})
