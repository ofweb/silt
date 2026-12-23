import type { ThreadSummary } from './api'
import { activityState } from './managerActivity'
import { matchesLabelFilters } from './threadLabels'
import { inWorkspace, type Workspace } from './workspace'

export interface Brief {
  outcome: string
  criteria: string
  limits: string
  notes: string
  origin: string
  extra: string
  manager: string
  reviewed: Record<string, number>
}

export const emptyBrief: Brief = {
  outcome: '',
  criteria: '',
  limits: '',
  notes: '',
  origin: '',
  extra: '',
  manager: '',
  reviewed: {},
}

export function readBrief(key: string): Brief | null {
  const raw = localStorage.getItem(key)
  if (raw === null) return null
  const brief = JSON.parse(raw) as Brief
  if (
    !brief?.reviewed ||
    Array.isArray(brief.reviewed) ||
    !Object.values(brief.reviewed).every(Number.isFinite) ||
    !Object.keys(emptyBrief).every((k) => typeof brief[k as keyof Brief] === typeof emptyBrief[k as keyof Brief])
  )
    throw new Error('The saved milestone could not be read.')
  return brief
}

export function saveBrief(key: string, previous: Brief | null, next: Brief) {
  if (JSON.stringify(readBrief(key)) !== JSON.stringify(previous))
    throw new Error('This milestone changed in another tab. Reopen Manager before saving.')
  localStorage.setItem(key, JSON.stringify(next))
}

export const extraLabels = (extra: string) =>
  extra
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

export function labelError(brief: Brief) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(brief.origin))
    return 'Choose a worker origin of up to 64 letters, numbers, dots, underscores or hyphens. Start with a letter or number.'
  for (const spec of extraLabels(brief.extra)) {
    if (
      !/^[a-z0-9][a-z0-9._-]{0,31}=[^\s,\p{Cc}]+$/u.test(spec) ||
      new TextEncoder().encode(spec.slice(spec.indexOf('=') + 1)).length > 64
    )
      return 'Use comma-separated key=value labels, with up to 64 bytes per value.'
  }
}

export function workers(threads: ThreadSummary[], repo: string, workspace: Workspace, brief: Brief) {
  const filters = ['origin=' + brief.origin, ...extraLabels(brief.extra)]
  return threads.filter(
    (t) =>
      t.repo === repo &&
      inWorkspace(t, workspace) &&
      t.id !== brief.manager &&
      t.labels?.role !== 'manager' &&
      filters.some((spec) => matchesLabelFilters(t.labels, [spec])),
  )
}

export function managerPrompt(brief: Brief, team: ThreadSummary[]) {
  const roster = team.map((t) => t.id + ' · ' + activityState(t) + (t.agent_state ? ' (' + t.agent_state + ')' : ''))
  return [
    'You manage this milestone. Own the plan, delegate implementation to isolated Silt threads, monitor them and review the integrated result. Discuss consequential decisions with me. Keep project documentation current.',
    'Outcome\n' + brief.outcome,
    'Evidence required\n' + brief.criteria,
    'Authority and limits\n' + brief.limits,
    brief.notes && 'Decisions, evidence and open questions\n' + brief.notes,
    'Check project guidance, decisions, Git and live worker state before assigning work. Avoid duplicate assignments. Choose the appropriate agent and base revision. For each authorised worker use silt thread new with --agent, --base, --prompt-file, --isolated and --label origin=' +
      brief.origin +
      '. If Silt is unavailable or the sandbox or permissions prevent it from launching workers, return the proposed assignments to me for dispatch. Never bypass sandbox or permission controls.',
    brief.manager && 'Previous manager thread for reference: ' + brief.manager,
    roster.length && 'Existing worker threads (activity only, verify results independently)\n' + roster.join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n')
}
