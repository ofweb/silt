import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { type ThreadSummary, api } from '../api'
import { ThreadList } from './ThreadList'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, className }: { children: ReactNode; className?: string }) => (
    <a href="#test" className={className}>
      {children}
    </a>
  ),
  useNavigate: () => vi.fn(),
  useRouterState: () => ({ location: { pathname: '/threads' } }),
}))

vi.mock('../bus', () => ({
  useTopic: () => undefined,
}))

vi.mock('../workspace', () => ({
  useWorkspace: () => null,
  inWorkspace: () => true,
}))

const THREAD: ThreadSummary = {
  id: '01a27e08c64e7257accef2465b42be14',
  repo: 'github.com/Urcra/silt',
  title: 'Fix mobile threads list',
  agent: 'claude',
  created_ms: Date.now() - 60_000,
  messages: 4,
  edits: 2,
  shared: false,
  location: 'here',
  forked_from: null,
  owner: '',
  collaborators: [],
  writable: true,
  agent_state: null,
  background: 0,
  last_ms: Date.now() - 30_000,
  merged: false,
  review: false,
  mine: {
    pinned: false,
    snoozed_until: null,
    snoozed_at: null,
    wake_on_activity: false,
    settled: true,
    seen_ms: null,
    reviewed_turn: null,
  },
  visibility: null,
  server: null,
  local_only: false,
  workspace: null,
  cloud: null,
  machine: null,
  terminal: false,
  agent_settings: null,
  computer: false,
}

function setViewport(width: number) {
  Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 844 })
  window.matchMedia = vi.fn().mockImplementation((query: string) => {
    const matches = query === '(max-width: 767px)' ? width <= 767 : query === '(min-width: 1280px)' ? width >= 1280 : false
    return {
      matches,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }
  })
}

function renderList() {
  vi.spyOn(api, 'threads').mockResolvedValue([THREAD])
  vi.spyOn(api, 'mergeRequests').mockResolvedValue([])
  vi.spyOn(api, 'status').mockResolvedValue({ servers: [], recoveries: [] } as never)
  vi.spyOn(api, 'projects').mockResolvedValue([])
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queries}>
      <ThreadList />
    </QueryClientProvider>,
  )
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

test('on a phone, All threads uses two matched columns and shows title and state inline', async () => {
  setViewport(390)
  const { container } = renderList()
  expect(await screen.findByText('Fix mobile threads list')).toBeTruthy()
  expect(screen.getByText('Settled')).toBeTruthy()
  const headers = [...container.querySelectorAll('thead th')].map((cell) => cell.textContent?.trim())
  expect(headers).toEqual(['Thread', 'Last activity↓'])
  expect(container.querySelectorAll('colgroup col')).toHaveLength(2)
  const projectHeading = container.querySelector('tbody th[scope="rowgroup"]')
  expect(projectHeading?.getAttribute('colspan')).toBe('2')
})

test('on desktop, All threads shows all seven columns with matching colSpan', async () => {
  setViewport(1440)
  const { container } = renderList()
  expect(await screen.findByText('Fix mobile threads list')).toBeTruthy()
  expect(container.querySelectorAll('thead th')).toHaveLength(7)
  expect(container.querySelectorAll('colgroup col')).toHaveLength(7)
  const projectHeading = container.querySelector('tbody th[scope="rowgroup"]')
  expect(projectHeading?.getAttribute('colspan')).toBe('7')
})
