import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import type { Project, ThreadSummary } from '../api'
import { emptyBrief, readBrief, saveBrief } from '../manager'
import { managerDraft } from '../managerDraft'
import { keys } from '../query'
import { Manager } from './Manager'

const navigate = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-router', () => ({
  Link: ({ params, children }: { params: { id: string }; children: ReactNode }) => <a href={`/t/${params.id}`}>{children}</a>,
  useNavigate: () => navigate,
}))
vi.mock('../bus', () => ({ useTopic: () => {} }))
vi.mock('./Page', () => ({ Page: ({ children }: { children: ReactNode }) => children }))

afterEach(() => {
  localStorage.clear()
  navigate.mockClear()
  vi.unstubAllGlobals()
})

test('keeps the previous manager and saved brief available after a replacement fails', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 404 })),
  )
  const project = { repo: 'project', name: 'Project', clone: '/project' } as Project
  const storageKey = 'silt-manager-v1:' + JSON.stringify([null, 'all']) + JSON.stringify(project.repo)
  const brief = {
    ...emptyBrief,
    outcome: 'First release',
    criteria: 'Pass the release checks',
    limits: 'Wait before publishing',
    origin: 'release',
    manager: 'previous',
  }
  saveBrief(storageKey, null, brief)

  const previous = { id: brief.manager, repo: project.repo, title: 'Release manager', agent_state: 'idle' } as ThreadSummary
  const replacement = { ...previous, id: 'replacement', agent_state: 'starting' } satisfies ThreadSummary
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } })
  client.setQueryData(keys.projects, [project])
  client.setQueryData(keys.threads, [previous])
  const openManager = () =>
    render(
      <QueryClientProvider client={client}>
        <Manager />
      </QueryClientProvider>,
    )
  const freshManager = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Fresh manager' }))
    return managerDraft(navigate.mock.lastCall?.[0].search.managerDraft, project.clone!)!
  }

  const firstView = openManager()
  await screen.findByRole('button', { name: 'Fresh manager' })
  freshManager().started(replacement.id)
  firstView.unmount()
  client.setQueryData(keys.threads, [previous, replacement])
  const replacementView = openManager()
  expect(await screen.findByRole('link', { name: 'Open manager' })).toHaveAttribute('href', '/t/replacement')
  expect(await screen.findByRole('link', { name: 'Previous manager' })).toHaveAttribute('href', '/t/previous')
  expect(screen.queryByRole('alert')).toBeNull()

  const failed = { ...replacement, agent_state: 'error' } satisfies ThreadSummary
  act(() => {
    client.setQueryData(keys.threads, [previous, failed])
  })
  expect(await screen.findByRole('alert')).toHaveTextContent('The manager agent stopped with an error')
  expect(readBrief(storageKey)).toEqual({ ...brief, manager: replacement.id })

  const retry = freshManager()
  expect(retry.prompt).toContain(brief.criteria)
  retry.started('retry')
  replacementView.unmount()
  client.setQueryData(keys.threads, [previous, failed, { ...replacement, id: 'retry' }])
  openManager()
  expect(await screen.findByRole('link', { name: 'Previous manager' })).toHaveAttribute('href', '/t/previous')
})
