import { afterEach, expect, test } from 'vitest'
import type { ThreadSummary } from './api'
import { emptyBrief, labelError, managerPrompt, readBrief, saveBrief, workers } from './manager'

afterEach(() => localStorage.clear())

const brief = {
  ...emptyBrief,
  origin: 'nuc-m1',
  extra: 'milestone=M1, origin=nuc-m1-review',
  manager: 'coordinator',
  outcome: 'Install',
  criteria: 'Rehearse rollback',
  limits: 'Do not deploy',
  notes: 'ADR 4',
}
const worker = (id: string, labels: Record<string, string>) =>
  ({ id, repo: 'nuc', labels, workspace: 'home', mine: {} }) as ThreadSummary

test('reconstruct the three groups in the NUC release, scoped to project and workspace', () => {
  const roster = Array.from({ length: 34 }, (_, i) =>
    worker('worker-' + (i + 1), i < 3 ? { milestone: 'M1' } : { origin: i < 28 ? 'nuc-m1' : 'nuc-m1-review' }),
  )
  const other = worker('other', { origin: 'nuc-m1' })
  const result = workers(
    [
      ...roster,
      { ...other, workspace: 'work' },
      { ...other, repo: 'elsewhere' },
      worker('coordinator', { milestone: 'M1' }),
      worker('old', { milestone: 'M1', role: 'manager' }),
      worker('unrelated', { origin: 'nuc-m10' }),
    ],
    'nuc',
    { kind: 'workspace', id: 'home', server: null },
    brief,
  )
  expect(result).toEqual(roster)
  const prompt = managerPrompt(brief, result)
  for (const item of [
    'coordinator',
    'worker-34',
    'Install',
    'ADR 4',
    'Rehearse rollback',
    'Do not deploy',
    '--label origin=nuc-m1',
  ])
    expect(prompt).toContain(item)
})

test('the editable brief returns blocked worker assignments for manual dispatch', () => {
  const prompt = managerPrompt(brief, [])
  expect(prompt).not.toContain('Wait for my agreement')
  expect(prompt).toContain(
    'the sandbox or permissions prevent it from launching workers, return the proposed assignments to me for dispatch',
  )
  expect(prompt).toContain('Never bypass sandbox or permission controls.')
})

test('rejects invalid labels before building worker instructions', () => {
  expect(labelError(brief)).toBeUndefined()
  for (const origin of ['a;echo', 'a b', 'a'.repeat(65), '']) expect(labelError({ ...brief, origin })).toBeTruthy()
  for (const extra of ['bad', 'label=', 'a=' + 'ø'.repeat(33)]) expect(labelError({ ...brief, extra })).toBeTruthy()
})

test('review and brief survive reopening and stale writes cannot replace a newer brief', () => {
  const saved = { ...brief, reviewed: { worker: 100 } }
  saveBrief('key', null, saved)
  expect(readBrief('key')).toEqual(saved)
  expect(readBrief('other')).toBeNull()
  saveBrief('key', saved, brief)
  expect(() => saveBrief('key', saved, saved)).toThrow('changed')
  expect(readBrief('key')).toEqual(brief)
  localStorage.setItem('key', '{}')
  expect(() => readBrief('key')).toThrow()
})
