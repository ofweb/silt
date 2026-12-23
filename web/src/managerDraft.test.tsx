import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import App from './App'
import { api } from './api'
import { draftOf, keepDraft, NEW_THREAD_DRAFT } from './drafts'
import { managerDraft, prepareManagerDraft } from './managerDraft'
import { queryClient } from './query'
import { router } from './router'

const brief = { project: '/home/me/project', prompt: 'Review the milestone', title: 'Release manager', managerOrigin: 'release' }

afterEach(() => {
  cleanup()
  queryClient.clear()
  keepDraft(NEW_THREAD_DRAFT, '')
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('handoffs only open for the intended project and backend and expire when replaced', () => {
  const token = prepareManagerDraft(brief, vi.fn())
  expect(managerDraft(token, '/other')).toBeUndefined()
  window.__siltBackend = 'ssh:nuc'
  try {
    expect(managerDraft(token, brief.project)).toBeUndefined()
  } finally {
    delete window.__siltBackend
  }
  expect(managerDraft(token, brief.project)?.prompt).toBe(brief.prompt)
  prepareManagerDraft(brief, vi.fn())
  expect(managerDraft(token, brief.project)).toBeUndefined()
})

async function openDraft(token: string, project = brief.project) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path === '/api/agents')
        return Response.json({
          agents: [{ id: 'codex', name: 'Codex' }],
          clones: [
            { repo: 'other', path: '/other' },
            { repo: 'project', path: brief.project },
          ],
        })
      if (path.includes('/usage')) return Response.json({ limits: [] })
      if (path === '/api/status') return Response.json({ servers: [] })
      return Response.json([])
    }),
  )
  render(<App />)
  await act(() => router.navigate({ to: '/new', search: { project, managerDraft: token } }))
}

test('expired handoffs cannot silently fall back to an ordinary draft', async () => {
  await openDraft('expired')
  expect(await screen.findByText(/manager draft expired/)).toBeInTheDocument()
  expect(screen.queryByLabelText('first prompt')).toBeNull()
})

test('a missing clone cannot redirect the handoff into another project', async () => {
  const project = '/gone'
  const token = prepareManagerDraft({ ...brief, project }, vi.fn())
  await openDraft(token, project)
  expect(await screen.findByText(/unavailable on this machine/)).toBeInTheDocument()
  expect(screen.queryByLabelText('first prompt')).toBeNull()
})

test('the manager brief is editable and sends only on request, leaving the ordinary draft intact', async () => {
  const started = vi.fn()
  const token = prepareManagerDraft(brief, started)
  keepDraft(NEW_THREAD_DRAFT, 'ordinary')
  localStorage.setItem('silt-mode:' + brief.project, JSON.stringify('cloud'))
  const start = vi.spyOn(api, 'startAgent').mockRejectedValueOnce(new Error('Retry later')).mockResolvedValue('ab'.repeat(16))
  await openDraft(token)
  const prompt = await screen.findByLabelText('first prompt')
  expect(prompt).toHaveValue(brief.prompt)
  expect(location.href).not.toContain('milestone')
  expect(screen.queryByRole('radio', { name: 'Cloud' })).toBeNull()
  expect(screen.getByRole('radio', { name: 'Worktree' })).toHaveAttribute('aria-checked', 'true')
  fireEvent.change(prompt, { target: { value: 'Edited brief' } })
  const submit = screen.getByRole('button', { name: 'Start manager' })
  await waitFor(() => expect(submit).toBeEnabled())
  expect(start).not.toHaveBeenCalled()
  fireEvent.click(submit)
  expect(await screen.findByText('Retry later')).toBeInTheDocument()
  expect(started).not.toHaveBeenCalled()
  expect(start).toHaveBeenCalledWith(
    'codex',
    { clone: brief.project },
    expect.objectContaining({
      prompt: 'Edited brief',
      plan: true,
      preset: 'plan',
      title: brief.title,
      labels: [
        ['role', 'manager'],
        ['milestone', 'release'],
      ],
      here: false,
    }),
  )
  fireEvent.click(submit)
  await waitFor(() => expect(started).toHaveBeenCalledWith('ab'.repeat(16)))
  expect(managerDraft(token, brief.project)).toBeUndefined()
  expect(draftOf(NEW_THREAD_DRAFT)).toBe('ordinary')
})
