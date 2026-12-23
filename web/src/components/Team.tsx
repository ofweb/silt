import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { type FormEvent, type ReactNode, useId, useRef, useState } from 'react'
import { api, short } from '../api'
import { keys, message } from '../query'
import { TeamApiError, teamApi } from '../teamApi'
import type { Action, Attempt, Objective, Phase, PlanTask, Team, TeamTask, TeamView } from '../teamContract'
import { Button, Dialog, Input, Select, Skeleton, Tag, Textarea } from '../ui'
import { TeamReview } from './TeamReview'

type Send = (action: Action) => Promise<boolean>
const card = 'min-w-0 rounded-lg border border-line bg-surface-1 p-4 sm:p-5'
const field = 'flex min-w-0 flex-col gap-1'
const actions = 'flex flex-wrap items-center gap-2'
const active = (run: Attempt) => ['launching', 'working', 'waiting'].includes(run.state)
const delivered = (task: TeamTask) => task.stage === 'delivered' || task.stage === 'verified'
const attemptBudget = 'The attempt limit counts every planner, worker, verifier and briefing run, including retries.'
const phases: Record<Phase, string> = {
  draft: 'Draft',
  planning: 'Planning',
  proposed: 'Approval needed',
  running: 'In delivery',
  paused: 'Paused',
  review: 'In review',
  complete: 'Complete',
}
const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const timestamp = (at: number) => timeFormat.format(at)

export function TeamDelivery({
  repo,
  scope,
  defaultAgent,
  manual,
}: {
  repo: string
  scope: string
  defaultAgent: string
  manual: ReactNode
}) {
  const client = useQueryClient()
  const queryKey = ['team-delivery', scope, repo] as const
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => teamApi.get(repo, signal),
    retry: false,
    refetchInterval: 4_000,
    refetchIntervalInBackground: true,
  })
  const [manualSelected, setManual] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const posting = useRef(false)
  const view = query.data
  const unavailable = !view && query.error instanceof TeamApiError && query.error.unavailable
  const loading = !view && query.isPending
  const fallback = !view && !loading && (unavailable || !(query.error instanceof TeamApiError))
  const showManual = fallback || manualSelected

  async function send(action: Action) {
    if (!view || posting.current) return false
    posting.current = true
    setBusy(true)
    setError('')
    try {
      await client.cancelQueries({ queryKey, exact: true })
      const next = await teamApi.post(repo, view.team?.rev ?? 0, action)
      await client.cancelQueries({ queryKey, exact: true })
      client.setQueryData(queryKey, next)
      return true
    } catch (error) {
      if (
        error instanceof TeamApiError &&
        (error.status === 412 ||
          (error.status === 409 &&
            (error.message === 'Milestone changed. Reload and retry.' || /\bstale\b/i.test(error.message))))
      ) {
        const latest = await query.refetch()
        setError(
          latest.isError
            ? 'The milestone changed. Refresh delivery status before retrying. Your edits are still here.'
            : 'The milestone changed. Delivery status is up to date. Review it and retry your changes.',
        )
      } else {
        setError(message(error))
      }
      return false
    } finally {
      posting.current = false
      setBusy(false)
    }
  }

  return (
    <>
      {loading && <Skeleton className="h-24" />}
      {!fallback && !loading && (
        <nav className="flex flex-wrap gap-1 border-b border-line pb-2" aria-label="Manager views">
          <Button variant={showManual ? 'ghost' : 'primary'} aria-pressed={!showManual} onClick={() => setManual(false)}>
            Team delivery
          </Button>
          <Button variant={showManual ? 'primary' : 'ghost'} aria-pressed={showManual} onClick={() => setManual(true)}>
            Manual tracker
          </Button>
        </nav>
      )}
      {showManual && manual}
      <div hidden={showManual}>
        <div className="flex flex-col gap-4">
          {(error || query.error) && !fallback && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-danger-tint p-3">
              <p role="alert" className="min-w-0 flex-1 wrap-anywhere text-danger">
                {error || `Could not refresh team delivery. ${message(query.error)}`}
              </p>
              {query.error && (
                <Button disabled={busy || query.isFetching} onClick={() => void query.refetch()}>
                  Refresh status
                </Button>
              )}
            </div>
          )}
          {view && <Delivery key={view.team?.id ?? 'new'} view={view} defaultAgent={defaultAgent} busy={busy} send={send} />}
        </div>
      </div>
    </>
  )
}

function Delivery({ view, defaultAgent, busy, send }: { view: TeamView; defaultAgent: string; busy: boolean; send: Send }) {
  const { team, now, machines } = view
  const [editor, edit] = useState<'objective' | 'new' | null>(null)
  if (!team) return <ObjectiveEditor defaultAgent={defaultAgent} busy={busy} send={send} />
  const runControls = ['planning', 'running', 'paused', 'review'].includes(team.phase)
  const proposal = team.attempts.findLast((run) => run.role === 'planner')?.id ?? team.plan
  const done = team.tasks.filter(delivered).length
  const mergeFailed = !team.candidate && team.problem === 'Could not assemble the candidate from delivered commits'
  const reviewFirst = team.phase === 'review' || team.phase === 'complete' || team.decisions.some((decision) => !decision.answer)
  const review = (
    <TeamReview
      key="review"
      team={team}
      act={async (action) => {
        if (!(await send(action))) throw new Error('Team action did not save.')
      }}
      busy={busy}
    />
  )
  const work =
    team.phase === 'proposed' ? (
      <div key="proposal" hidden={editor === 'objective'}>
        <PlanEditor key={proposal} team={team} machines={machines} busy={busy} send={send} />
      </div>
    ) : team.tasks.length > 0 ? (
      <section key="tasks" className="min-w-0">
        <h3 className="mb-2 text-base font-medium">Tasks</h3>
        <div className="grid items-start gap-3 lg:grid-cols-2">
          {team.tasks.map((task) => (
            <TaskCard
              key={task.id}
              task={task}
              attempts={team.attempts.filter((run) => run.task === task.id)}
              phase={team.phase}
              mergeFailed={mergeFailed}
              busy={busy}
              send={send}
            />
          ))}
        </div>
      </section>
    ) : null
  return (
    <>
      <section className={`${card} border-t-2 border-t-accent`} aria-label="Milestone">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <Tag tone={team.phase === 'complete' ? 'ok' : team.phase === 'paused' ? 'warn' : 'accent'}>{phases[team.phase]}</Tag>
            <h2 className="mt-2 text-xl font-medium wrap-anywhere">{team.objective.outcome}</h2>
          </div>
          {(team.phase === 'draft' || team.phase === 'proposed') && (
            <div className={actions}>
              <Button disabled={busy} onClick={() => edit('objective')}>
                Edit objective
              </Button>
              {team.phase === 'draft' && (
                <Button variant="primary" disabled={busy || !!editor} onClick={() => void send({ type: 'plan' })}>
                  Request manager plan
                </Button>
              )}
            </div>
          )}
          {team.phase === 'complete' && (
            <Button variant="primary" disabled={busy} onClick={() => edit('new')}>
              New milestone
            </Button>
          )}
        </div>
        <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 border-t border-line pt-3 text-xs text-fg-2">
          <span>
            Base <code title={team.base}>{team.base.slice(0, 12)}</code>
          </span>
          {team.candidate && (
            <span>
              Candidate <code title={team.candidate}>{team.candidate.slice(0, 12)}</code>
            </span>
          )}
          {team.started > 0 && <span>Started {timestamp(team.started)}</span>}
          {team.deadline > 0 && (
            <span>
              Deadline {timestamp(team.deadline)}
              {runControls && ` · ${team.deadline <= now ? 'elapsed' : `${Math.ceil((team.deadline - now) / 60_000)} min left`}`}
            </span>
          )}
        </div>
        {team.tasks.length > 0 && (
          <div className="mt-4 flex items-center gap-3 text-xs">
            <progress
              className="h-2 w-full min-w-0 max-w-64 accent-accent"
              aria-label="Tasks delivered"
              value={done}
              max={team.tasks.length}
            />
            <span className="shrink-0 text-fg-2">
              {done} / {team.tasks.length} delivered
            </span>
          </div>
        )}
        {team.problem && <p className="mt-3 whitespace-pre-wrap wrap-anywhere text-danger">{team.problem}</p>}
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-fg-2">Evidence, limits and settings</summary>
          <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
            {(
              [
                ['Evidence required', team.objective.criteria],
                ['Authority and limits', team.objective.limits],
                ['Notes', team.objective.notes],
                [
                  'Run settings',
                  `${team.objective.agent} · ${team.objective.verifier || team.objective.agent} for verification · ${team.objective.preset === 'auto' ? 'Auto' : 'Ask before commands'}`,
                ],
                [
                  'Budget',
                  `${team.objective.minutes} min · ${team.objective.maxAttempts} attempts · ${team.objective.concurrency} concurrent`,
                ],
              ] as const
            )
              .filter(([, value]) => value)
              .map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className="font-medium">{label}</dt>
                  <dd className="mt-0.5 whitespace-pre-wrap wrap-anywhere text-fg-2">{value}</dd>
                </div>
              ))}
          </dl>
        </details>
        {runControls && <RunControls phase={team.phase} busy={busy} send={send} />}
      </section>
      {editor && (
        <ObjectiveEditor
          key={editor}
          objective={editor === 'objective' ? team.objective : undefined}
          replacesProposal={team.phase === 'proposed'}
          defaultAgent={defaultAgent}
          busy={busy}
          send={send}
          close={() => edit(null)}
        />
      )}
      {team.phase === 'planning' && (
        <p role="status" className="text-fg-2">
          The planner is preparing a proposal for your approval.
        </p>
      )}
      {reviewFirst ? [review, work] : [work, review]}
      <Activity team={team} busy={busy} send={send} />
    </>
  )
}

function ObjectiveEditor({
  objective,
  replacesProposal = false,
  defaultAgent,
  busy,
  send,
  close,
}: {
  objective?: Objective
  replacesProposal?: boolean
  defaultAgent: string
  busy: boolean
  send: Send
  close?: () => void
}) {
  const { data } = useQuery({ queryKey: keys.agents, queryFn: api.agents })
  const id = useId()
  const [draft, setDraft] = useState<Partial<Objective>>({})
  const agent = defaultAgent || data?.agents[0]?.id || ''
  const value: Objective = {
    ...(objective ?? {
      outcome: '',
      criteria: '',
      limits: '',
      notes: '',
      agent,
      verifier: '',
      preset: 'ask_before_commands',
      concurrency: 1,
      minutes: 60,
      maxAttempts: 12,
    }),
    ...draft,
  }
  function update<K extends keyof Objective>(key: K, next: Objective[K]) {
    setDraft((draft) => ({ ...draft, [key]: next }))
  }
  async function save(event: FormEvent) {
    event.preventDefault()
    const next = { ...value }
    for (const key of ['outcome', 'criteria', 'limits', 'notes', 'agent', 'verifier'] as const) next[key] = value[key].trim()
    next.verifier ||= next.agent
    if (await send({ type: 'save', objective: next })) close?.()
  }
  return (
    <form className={`${card} flex max-w-3xl flex-col gap-4`} onSubmit={(event) => void save(event)}>
      <div>
        <h2 className="text-lg font-medium">{objective ? 'Edit objective' : 'Start a team milestone'}</h2>
        {!objective && (
          <p className="mt-1 text-fg-2">Define what to deliver, then approve the manager’s plan before work starts.</p>
        )}
        {replacesProposal && (
          <p className="mt-1 text-fg-2">Saving changes returns the milestone to draft so you can request a new plan.</p>
        )}
      </div>
      <label className={field}>
        Outcome
        <Input
          required
          value={value.outcome}
          onChange={(e) => update('outcome', e.target.value)}
          placeholder="First installable release"
        />
      </label>
      {(
        [
          ['criteria', 'Evidence required', 'What will demonstrate that the outcome is met?'],
          ['limits', 'Authority and limits', 'What may proceed and what needs approval?'],
          ['notes', 'Notes and existing evidence', 'Relevant decisions, revisions or checks'],
        ] as const
      ).map(([key, label, placeholder]) => (
        <label className={field} key={key}>
          {label}
          <Textarea
            required={key !== 'notes'}
            rows={2}
            placeholder={placeholder}
            value={value[key]}
            onChange={(e) => update(key, e.target.value)}
          />
        </label>
      ))}
      <datalist id={id}>
        {data?.agents.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.name}
          </option>
        ))}
      </datalist>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className={field}>
          Agent
          <Input required list={id} value={value.agent} onChange={(e) => update('agent', e.target.value)} />
        </label>
        <label className={field}>
          Verifier
          <Input
            list={id}
            placeholder="Use team agent"
            value={value.verifier}
            onChange={(e) => update('verifier', e.target.value)}
          />
        </label>
        <label className={field}>
          Permission preset
          <Select
            value={value.preset}
            onChange={(e) => update('preset', e.target.value === 'auto' ? 'auto' : 'ask_before_commands')}
          >
            <option value="ask_before_commands">Ask before commands</option>
            <option value="auto">Auto</option>
          </Select>
        </label>
        {(
          [
            ['minutes', 'Budget (minutes)', 1440],
            ['maxAttempts', 'Attempt limit', 100],
            ['concurrency', 'Concurrent runs', 8],
          ] as const
        ).map(([key, label, max]) => (
          <label className={field} key={key}>
            {label}
            <Input
              required
              type="number"
              min="1"
              max={max}
              step="1"
              value={Number.isNaN(value[key]) ? '' : value[key]}
              onChange={(e) => update(key, e.target.valueAsNumber)}
            />
          </label>
        ))}
      </div>
      <p className="text-xs text-fg-2">{attemptBudget}</p>
      <div className={actions}>
        <Button
          type="submit"
          variant="primary"
          disabled={busy || !value.outcome.trim() || !value.criteria.trim() || !value.limits.trim() || !value.agent.trim()}
        >
          {objective ? 'Save objective' : 'Save milestone'}
        </Button>
        {close && (
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  )
}

type PlanRow = Omit<PlanTask, 'depends'> & { dependencies: string; key: number }

function PlanEditor({ team, machines, busy, send }: { team: Team; machines: string[]; busy: boolean; send: Send }) {
  const budgetId = useId()
  const [draft, setDraft] = useState<PlanRow[]>()
  const [error, setError] = useState('')
  const rows =
    draft ??
    team.tasks.map(({ id, title, instructions, depends, machine }, key) => ({
      id,
      title,
      instructions,
      machine,
      key,
      dependencies: depends.join(', '),
    }))
  const nextRow = useRef(team.tasks.length)
  const used = team.attempts.length
  const remaining = Math.max(0, team.objective.maxAttempts - used)
  const onePass = rows.length + 2
  function update(key: number, changes: Partial<PlanRow>) {
    setDraft(rows.map((row) => (row.key === key ? { ...row, ...changes } : row)))
    setError('')
  }
  function approve(event: FormEvent) {
    event.preventDefault()
    const tasks = rows.map(({ id, title, instructions, machine, dependencies }) => ({
      id: id.trim(),
      title: title.trim(),
      instructions: instructions.trim(),
      machine,
      depends: [
        ...new Set(
          dependencies
            .split(',')
            .map((part) => part.trim())
            .filter(Boolean),
        ),
      ],
    }))
    const issue = planProblem(tasks, machines)
    setError(issue)
    if (!issue) void send({ type: 'approve', tasks })
  }
  return (
    <form className="flex min-w-0 flex-col gap-3" onSubmit={approve}>
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-medium">Proposed plan</h3>
          <Button
            disabled={busy}
            onClick={async () => {
              if (await send({ type: 'plan' })) {
                setDraft(undefined)
                setError('')
              }
            }}
          >
            Request a new plan
          </Button>
        </div>
        {team.plan && <p className="mt-1 whitespace-pre-wrap wrap-anywhere text-fg-2">{team.plan}</p>}
        {draft && <p className="mt-1 text-xs text-fg-2">Requesting a new plan replaces these task edits.</p>}
      </div>
      {rows.map((row, index) => (
        <fieldset className={`${card} grid gap-3 sm:grid-cols-2`} key={row.key}>
          <legend className="px-1 text-xs text-fg-2">Task {index + 1}</legend>
          <label className={field}>
            Task title
            <Input required value={row.title} onChange={(e) => update(row.key, { title: e.target.value })} />
          </label>
          <label className={field}>
            Task ID
            <Input
              required
              maxLength={40}
              pattern="[A-Za-z0-9_\\-]+"
              value={row.id}
              onChange={(e) => update(row.key, { id: e.target.value })}
            />
          </label>
          <label className={`${field} sm:col-span-2`}>
            Instructions
            <Textarea
              required
              rows={2}
              value={row.instructions}
              onChange={(e) => update(row.key, { instructions: e.target.value })}
            />
          </label>
          <label className={field}>
            Dependencies
            <Input
              placeholder="Task IDs separated by commas"
              value={row.dependencies}
              onChange={(e) => update(row.key, { dependencies: e.target.value })}
            />
          </label>
          <label className={field}>
            Machine
            <Select value={row.machine} onChange={(e) => update(row.key, { machine: e.target.value })}>
              {[...new Set([...machines, row.machine].filter(Boolean))].map((machine) => (
                <option key={machine}>{machine}</option>
              ))}
            </Select>
          </label>
          <div>
            <Button variant="ghost" onClick={() => setDraft(rows.filter((item) => item.key !== row.key))} disabled={busy}>
              Remove task
            </Button>
          </div>
        </fieldset>
      ))}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <div id={budgetId} className="space-y-1 text-sm text-fg-2">
        <p>{attemptBudget}</p>
        <p>
          {used} of {team.objective.maxAttempts} attempts used. One pass needs {onePass} more for the proposed tasks, verification
          and briefing.
        </p>
        {rows.length > 0 && remaining < onePass && (
          <p role="status" className="rounded-md bg-warn-tint p-2 text-fg-1">
            The attempt limit is too low for one pass. Increase it in Edit objective or reduce the number of tasks before
            approving.
          </p>
        )}
      </div>
      <p className="text-sm text-fg-2">
        Team may correct failed checks within budget and place the verified result on a dedicated local branch. No push or
        deployment.
      </p>
      <div className={actions}>
        <Button type="submit" variant="primary" disabled={busy || rows.length === 0} aria-describedby={budgetId}>
          Approve and dispatch
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            const key = Math.max(nextRow.current, ...rows.map((row) => row.key + 1))
            nextRow.current = key + 1
            setDraft([...rows, { key, id: '', title: '', instructions: '', dependencies: '', machine: 'local' }])
          }}
        >
          Add task
        </Button>
        {draft && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setDraft(undefined)
              setError('')
            }}
          >
            Reset edits
          </Button>
        )}
      </div>
    </form>
  )
}

function planProblem(tasks: PlanTask[], machines: string[]) {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  if (byId.size !== tasks.length) return 'Use a different ID for each task.'
  for (const task of tasks) {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(task.id)) return 'Use 1–40 letters, numbers, hyphens or underscores for each task ID.'
    if (!task.title || !task.instructions) return `Enter a title and instructions for ${task.id}.`
    if (!machines.includes(task.machine)) return `Select an available machine for ${task.id}.`
    const unknown = task.depends.find((id) => !byId.has(id))
    if (unknown) return `Task ${task.id} depends on unknown task ${unknown}.`
    if (task.depends.length && task.machine !== 'local')
      return `Tasks with dependencies must run on local. Change the machine for ${task.id}.`
  }
  const remaining = new Set(byId.keys())
  while (remaining.size) {
    const ready = [...remaining].filter((id) => byId.get(id)!.depends.every((parent) => !remaining.has(parent)))
    if (!ready.length) return 'Remove circular dependencies before approving the plan.'
    ready.forEach((id) => remaining.delete(id))
  }
  return ''
}

function RunControls({ phase, busy, send }: { phase: Phase; busy: boolean; send: Send }) {
  const [extend, setExtend] = useState(false)
  const [confirmStop, setStop] = useState(false)
  const [minutes, setMinutes] = useState(30)
  const [attempts, setAttempts] = useState(0)
  const toggle = phase === 'paused' ? 'resume' : 'pause'
  return (
    <div className="mt-4 flex flex-col gap-3 border-t border-line pt-3">
      <div className={actions}>
        <Button disabled={busy} onClick={() => void send({ type: toggle })}>
          {toggle === 'resume' ? 'Resume' : 'Pause'}
        </Button>
        <Button disabled={busy} aria-expanded={extend} onClick={() => setExtend(!extend)}>
          Extend budget
        </Button>
        <Button variant="ghost" disabled={busy} aria-expanded={confirmStop} onClick={() => setStop(!confirmStop)}>
          Stop
        </Button>
      </div>
      {confirmStop && (
        <div className={actions}>
          <span className="text-fg-2">Stop active attempts and pause delivery?</span>
          <Button
            variant="danger"
            disabled={busy}
            onClick={async () => {
              if (await send({ type: 'stop' })) setStop(false)
            }}
          >
            Stop active attempts
          </Button>
          <Button disabled={busy} onClick={() => setStop(false)}>
            Cancel
          </Button>
        </div>
      )}
      {extend && (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={async (event) => {
            event.preventDefault()
            if (await send({ type: 'extend', minutes, attempts })) setExtend(false)
          }}
        >
          <label className={field}>
            Extra minutes
            <Input
              className="w-28"
              type="number"
              required
              min="0"
              value={Number.isNaN(minutes) ? '' : minutes}
              onChange={(e) => setMinutes(e.target.valueAsNumber)}
            />
          </label>
          <label className={field}>
            Extra attempts
            <Input
              className="w-28"
              type="number"
              required
              min="0"
              value={Number.isNaN(attempts) ? '' : attempts}
              onChange={(e) => setAttempts(e.target.valueAsNumber)}
            />
          </label>
          <Button type="submit" variant="primary" disabled={busy || !(minutes > 0 || attempts > 0)}>
            Apply extension
          </Button>
        </form>
      )}
    </div>
  )
}

const stages: Record<TeamTask['stage'], string> = {
  ready: 'Ready',
  running: 'Running',
  blocked: 'Blocked',
  human: 'Claimed by human',
  delivered: 'Delivered',
  verified: 'Verified',
}

function TaskCard({
  task,
  attempts,
  phase,
  mergeFailed,
  busy,
  send,
}: {
  task: TeamTask
  attempts: Attempt[]
  phase: Phase
  mergeFailed: boolean
  busy: boolean
  send: Send
}) {
  const [editor, edit] = useState<'steer' | 'deliver' | 'checkpoint'>()
  const [text, setText] = useState('')
  const [commit, setCommit] = useState('')
  const latest = attempts.at(-1)
  const working = latest && active(latest)
  const reopen = mergeFailed && delivered(task)
  const mutable = phase === 'paused' || phase === 'running' || (phase === 'review' && reopen)
  const tone = delivered(task) ? 'ok' : task.stage === 'blocked' ? 'warn' : task.stage === 'running' ? 'accent' : 'neutral'
  const modes = {
    steer: !!working && !!latest?.thread,
    deliver: task.stage === 'human',
    checkpoint: !delivered(task),
  }
  const titles = { steer: 'Steering message', deliver: 'Delivery evidence', checkpoint: 'Checkpoint note' }
  function open(mode: keyof typeof modes) {
    edit(mode)
    setText(mode === 'checkpoint' ? task.checkpoint : '')
    setCommit('')
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!editor || !text.trim()) return
    const action: Action =
      editor === 'deliver'
        ? { type: 'deliver', task: task.id, commit: commit.trim(), evidence: text.trim() }
        : { type: editor, task: task.id, text: text.trim() }
    if (await send(action)) edit(undefined)
  }
  return (
    <article className={card}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h4 className="min-w-0 flex-1 font-medium wrap-anywhere">{task.title}</h4>
        <Tag tone={tone}>{stages[task.stage]}</Tag>
      </div>
      <p className="mt-1 font-mono text-xs wrap-anywhere text-fg-2">
        {task.id} · {task.machine}
      </p>
      {task.depends.length > 0 && <p className="mt-1 text-xs wrap-anywhere text-fg-2">Depends on {task.depends.join(', ')}</p>}
      <p className="mt-2 whitespace-pre-wrap wrap-anywhere">{task.instructions}</p>
      {task.reason && <p className="mt-2 whitespace-pre-wrap wrap-anywhere text-fg-2">{task.reason}</p>}
      {task.checkpoint && (
        <p className="mt-2 border-l-2 border-line pl-2 whitespace-pre-wrap wrap-anywhere text-fg-2">
          <strong>Checkpoint</strong> {task.checkpoint}
        </p>
      )}
      {task.commit && (
        <p className="mt-2 text-xs wrap-anywhere text-fg-2">
          Commit <code>{task.commit}</code>
        </p>
      )}
      {latest && (
        <div className="mt-3 border-t border-line pt-2">
          <AttemptLine run={latest} label="Open latest attempt" />
        </div>
      )}
      {mutable && (
        <div className={`${actions} mt-3`}>
          {(task.stage === 'ready' || task.stage === 'blocked' || reopen) && (
            <Button disabled={busy || !!working} onClick={() => void send({ type: 'claim', task: task.id })}>
              Claim
            </Button>
          )}
          {task.stage === 'human' && (
            <Button disabled={busy} onClick={() => void send({ type: 'release', task: task.id })}>
              Release
            </Button>
          )}
          {(task.stage === 'blocked' || reopen) && (
            <Button disabled={busy || !!working} onClick={() => void send({ type: 'retry', task: task.id })}>
              Retry task
            </Button>
          )}
          {modes.deliver && (
            <Button variant="primary" disabled={busy} onClick={() => open('deliver')}>
              Deliver commit
            </Button>
          )}
          {modes.steer && (
            <Button disabled={busy} onClick={() => open('steer')}>
              Steer
            </Button>
          )}
          {modes.checkpoint && (
            <Button variant="ghost" disabled={busy} onClick={() => open('checkpoint')}>
              Checkpoint
            </Button>
          )}
        </div>
      )}
      {editor && (
        <form className="mt-3 flex flex-col gap-2 rounded-md border border-line p-3" onSubmit={(event) => void submit(event)}>
          {editor === 'deliver' && (
            <label className={field}>
              Full local commit SHA
              <Input
                required
                pattern="[0-9a-fA-F]{40}([0-9a-fA-F]{24})?"
                value={commit}
                onChange={(e) => setCommit(e.target.value)}
              />
            </label>
          )}
          <label className={field}>
            {titles[editor]}
            <Textarea required rows={2} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className={actions}>
            <Button type="submit" variant="primary" disabled={busy || !mutable || !modes[editor] || !text.trim()}>
              {editor === 'deliver' ? 'Submit delivery' : editor === 'steer' ? 'Send message' : 'Save checkpoint'}
            </Button>
            <Button disabled={busy} onClick={() => edit(undefined)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </article>
  )
}

function AttemptLine({ run, label }: { run: Attempt; label?: string }) {
  return (
    <div className="min-w-0 text-xs">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Tag tone={run.state === 'failed' ? 'danger' : run.state === 'waiting' ? 'warn' : active(run) ? 'accent' : 'neutral'}>
          {run.state}
        </Tag>
        <span className="min-w-0 wrap-anywhere text-fg-2">
          {[run.role, run.task, run.machine, run.agent].filter(Boolean).join(' · ')}
        </span>
        {run.thread && (
          <Link className="text-accent-fg underline" to="/t/$id" params={{ id: run.thread }}>
            {label ?? `Open ${run.role} attempt ${short(run.thread)}`}
          </Link>
        )}
      </div>
      <p className="mt-1 text-fg-2">
        {run.started > 0 && `Started ${timestamp(run.started)}`}
        {run.updated > run.started && ` · Updated ${timestamp(run.updated)}`}
      </p>
      {run.error && <p className="mt-1 whitespace-pre-wrap wrap-anywhere text-danger">{run.error}</p>}
    </div>
  )
}

function AbandonAttempt({ run, busy, send }: { run: Attempt; busy: boolean; send: Send }) {
  const [confirmation, setConfirmation] = useState<'closed' | 'unchecked' | 'checked'>('closed')
  return (
    <div className="mt-2">
      <Button disabled={busy} onClick={() => setConfirmation('unchecked')}>
        Abandon attempt
      </Button>
      <Dialog open={confirmation !== 'closed'} onClose={() => setConfirmation('closed')} title="Abandon uncertain attempt?">
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-fg-2">
            This {run.role} attempt may still be running without a linked thread. Check Silt on {run.machine} and stop any
            matching session there before abandoning the attempt.
          </p>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-1"
              checked={confirmation === 'checked'}
              onChange={(event) => setConfirmation(event.target.checked ? 'checked' : 'unchecked')}
            />
            I checked Silt and confirmed this attempt has no running session.
          </label>
          <div className={`${actions} justify-end`}>
            <Button onClick={() => setConfirmation('closed')}>Cancel</Button>
            <Button
              variant="danger"
              disabled={busy || confirmation !== 'checked'}
              onClick={async () => {
                if (confirmation === 'checked' && (await send({ type: 'abandon', attempt: run.id }))) setConfirmation('closed')
              }}
            >
              Confirm abandon
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  )
}

function Activity({ team, busy, send }: { team: Team; busy: boolean; send: Send }) {
  if (!team.attempts.length && !team.events.length) return null
  return (
    <section className={`${card} flex flex-col gap-4`} aria-label="Delivery activity">
      {team.attempts.length > 0 && (
        <details open>
          <summary className="cursor-pointer font-medium">Attempts ({team.attempts.length})</summary>
          <ol className="mt-2 divide-y divide-line">
            {[...team.attempts].reverse().map((run) => (
              <li key={run.id} className="py-2">
                <AttemptLine run={run} />
                {team.phase === 'paused' && run.state === 'launching' && !run.thread && (
                  <AbandonAttempt run={run} busy={busy} send={send} />
                )}
                {run.result && <p className="mt-1 whitespace-pre-wrap wrap-anywhere text-xs text-fg-2">{run.result}</p>}
              </li>
            ))}
          </ol>
        </details>
      )}
      {team.events.length > 0 && (
        <details>
          <summary className="cursor-pointer font-medium">Milestone history</summary>
          <ol className="mt-2 flex flex-col gap-2 text-xs text-fg-2">
            {[...team.events].reverse().map(({ at, text, thread }, index) => (
              <li key={`${at}-${index}`} className="wrap-anywhere">
                <time dateTime={new Date(at).toISOString()}>{timestamp(at)}</time> · {text}
                {thread && (
                  <>
                    {' '}
                    ·{' '}
                    <Link className="text-accent-fg underline" to="/t/$id" params={{ id: thread }}>
                      Open thread
                    </Link>
                  </>
                )}
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  )
}
