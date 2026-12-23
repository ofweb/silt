import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import App from './App'
import { api, type Preset } from './api'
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

async function openDraft(token: string | undefined, project = brief.project, cap?: Preset) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path === '/api/agents')
        return Response.json({
          agents: [
            {
              id: 'codex',
              name: 'Codex',
              modes: {
                current: 'default',
                available: [
                  { id: 'default', name: 'Default', description: null },
                  { id: 'review', name: 'Review', description: null },
                ],
              },
            },
            {
              id: 'claude',
              name: 'Claude Code',
              settings: [
                {
                  id: 'permissions',
                  name: 'Permissions',
                  category: 'permissions',
                  current: 'unrestricted',
                  choices: [{ id: 'unrestricted', name: 'Unrestricted', description: null }],
                },
              ],
            },
          ],
          clones: [
            { repo: 'other', path: '/other' },
            { repo: 'project', path: brief.project },
          ],
        })
      if (path === '/api/projects')
        return Response.json([
          { repo: 'project', name: 'Project', clone: brief.project, default_preset: 'full_access', members: [] },
        ])
      if (path === '/api/workspaces' && cap) {
        const policy = { max_preset: cap }
        return Response.json({
          default: 'home',
          backends: [],
          workspaces: [
            {
              workspace: { id: 'home', name: 'Home', server: null, defaults: {}, policy, rules: [], env: {} },
              effective: policy,
              projects: [],
            },
          ],
        })
      }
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

test.each([
  { cap: undefined, label: 'Plan', preset: 'plan' },
  { cap: 'ask_for_everything', label: 'Ask for everything', preset: 'ask_for_everything' },
] as const)('manager launch locks permissions at $label across agent changes', async ({ cap, label, preset }) => {
  const start = vi.spyOn(api, 'startAgent').mockRejectedValue(new Error('Retry later'))
  await openDraft(prepareManagerDraft(brief, vi.fn()), brief.project, cap)
  const agent = await screen.findByRole('button', { name: 'agent to start' })
  const permissions = await screen.findByText(`Permissions · ${label}`)
  expect(screen.queryByRole('button', { name: 'permissions' })).toBeNull()
  expect(fireEvent.keyDown(screen.getByLabelText('first prompt'), { key: 'Tab', shiftKey: true })).toBe(true)
  fireEvent.click(agent)
  fireEvent.click(screen.getByRole('menuitemradio', { name: /Claude Code/ }))
  expect(permissions).toHaveTextContent(`Permissions · ${label}`)
  const submit = screen.getByRole('button', { name: 'Start manager' })
  await waitFor(() => expect(submit).toBeEnabled())
  fireEvent.click(submit)
  expect(await screen.findByText('Retry later')).toBeInTheDocument()
  expect(start).toHaveBeenCalledWith(
    'claude',
    { clone: brief.project },
    expect.objectContaining({ mode: null, plan: true, preset, settings: [] }),
  )
})

test('ordinary drafts can still choose an agent mode and cycle permissions', async () => {
  await openDraft(undefined)
  await screen.findByRole('button', { name: 'agent to start' })
  const permissions = screen.getByRole('button', { name: 'permissions' })
  fireEvent.click(permissions)
  fireEvent.click(screen.getByRole('menuitemradio', { name: /^Review/ }))
  expect(permissions).toHaveTextContent('Review')
  expect(fireEvent.keyDown(screen.getByLabelText('first prompt'), { key: 'Tab', shiftKey: true })).toBe(false)
  expect(permissions).toHaveTextContent('Plan')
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
  expect(prompt).toHaveValue('Edited brief')
  expect(start).toHaveBeenCalledWith(
    'codex',
    { clone: brief.project },
    expect.objectContaining({
      prompt:
        'Edited brief\n\nFirst review the current work and propose a plan. Wait for my agreement before starting or changing work.',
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
