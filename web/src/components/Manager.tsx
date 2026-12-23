import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { api, short, type Project, type ThreadSummary } from '../api'
import { useTopic } from '../bus'
import { isChat } from '../chats'
import { useBackends } from '../desktop'
import { type Brief, emptyBrief, labelError, managerPrompt, readBrief, saveBrief, workers } from '../manager'
import { isUpdated } from '../managerActivity'
import { prepareManagerDraft } from '../managerDraft'
import { keys, message } from '../query'
import { hosted } from '../served'
import { store, stored } from '../stored'
import { allLabelOptions } from '../threadLabels'
import { threadDoing } from '../threadLook'
import { Button, buttonClass, EmptyState, Input, Select, Skeleton, Textarea, toast } from '../ui'
import { inWorkspace, useWorkspace, workspaceValue } from '../workspace'
import { ManagerActivity } from './ManagerActivity'
import { Page } from './Page'
import { TeamDelivery } from './Team'

export function Manager() {
  return (
    <Page title="Manager" label="manager" width="wide">
      {hosted() ? 'Open Manager on a machine with a local clone.' : <Projects />}
    </Page>
  )
}

function Projects() {
  useTopic('threads')
  const workspace = useWorkspace()
  const { current } = useBackends()
  const projects = useQuery({ queryKey: keys.projects, queryFn: api.projects })
  const threads = useQuery({ queryKey: keys.threads, queryFn: api.threads })
  const scope = 'silt-manager-v1:' + JSON.stringify([current, workspaceValue(workspace)])
  const [picked, pick] = useState('')
  if (projects.error || threads.error)
    return (
      <div role="alert">
        {message(projects.error ?? threads.error)}
        <Button
          className="ml-2"
          onClick={() => {
            void projects.refetch()
            void threads.refetch()
          }}
        >
          Retry
        </Button>
      </div>
    )
  if (!projects.data || !threads.data) return <Skeleton className="h-16" />
  const visibleRepos = new Set(threads.data.filter((t) => inWorkspace(t, workspace)).map((t) => t.repo))
  const available = projects.data.filter(
    (p) =>
      p.clone &&
      !isChat(p.repo) &&
      (workspace.kind === 'all' ||
        (workspace.kind === 'workspace' && p.workspace === workspace.id) ||
        visibleRepos.has(p.repo) ||
        (workspace.kind === 'server' && (p.home ?? p.server) === workspace.server) ||
        (workspace.kind === 'local' && !(p.home ?? p.server)) ||
        (workspace.kind === 'local' && p.home === 'local')),
  )
  const choices = [...new Map(available.map((p) => [p.repo, p])).values()]
  const chosen = picked || stored(scope, '')
  const project = choices.find((p) => p.repo === chosen) ?? choices[0]
  if (!project?.clone)
    return <EmptyState title="No local projects">Choose a workspace with a clone to start managing work.</EmptyState>
  const storageKey = scope + JSON.stringify(project.repo)
  return (
    <div className="flex flex-col gap-5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label="Project"
          className="max-w-full"
          value={project.repo}
          onChange={(event) => {
            pick(event.target.value)
            store(scope, event.target.value)
          }}
        >
          {choices.map((p) => (
            <option key={p.repo} value={p.repo}>
              {p.name} · {p.clone}
            </option>
          ))}
        </Select>
      </div>
      <TeamDelivery
        key={storageKey}
        repo={project.repo}
        scope={scope}
        defaultAgent={project.default_agent ?? ''}
        manual={
          <div className="flex max-w-3xl flex-col gap-5">
            <p className="text-xs text-fg-2">Brief and review history saved in this browser</p>
            <Milestone storageKey={storageKey} project={project} threads={threads.data} />
          </div>
        }
      />
    </div>
  )
}

function Milestone({ storageKey, project, threads }: { storageKey: string; project: Project; threads: ThreadSummary[] }) {
  const navigate = useNavigate()
  const workspace = useWorkspace()
  const [record, setRecord] = useState(() => {
    try {
      return { brief: readBrief(storageKey) }
    } catch (error) {
      return { error: message(error), brief: null }
    }
  })
  const brief = record.brief
  const [editing, edit] = useState(!brief)
  const [failure, fail] = useState('')
  if (record.error) return <p role="alert">Cannot read this browser’s milestone. {record.error}</p>
  const save = (next: Brief) => {
    try {
      saveBrief(storageKey, brief, next)
      setRecord({ brief: next })
      edit(false)
      fail('')
    } catch (error) {
      fail(message(error))
    }
  }
  const visible = threads.filter((t) => inWorkspace(t, workspace))
  if (editing || !brief)
    return (
      <BriefEditor
        brief={brief}
        threads={visible}
        project={project}
        onSave={save}
        cancel={() => {
          edit(false)
          fail('')
        }}
        failure={failure}
      />
    )
  const team = workers(threads, project.repo, workspace, brief)
  const manager = visible.find((t) => t.id === brief.manager)
  const previousManagerKey = storageKey + ':previous-manager'
  const previousManagerId = stored(previousManagerKey, '')
  const previousManager = visible.find((t) => t.id === previousManagerId && t.id !== brief.manager)
  const managerFailed = manager?.agent_state === 'error'
  const changed = team.filter((t) => isUpdated(t, brief.reviewed)).length
  function launch(brief: Brief) {
    const clone = project.clone!
    const token = prepareManagerDraft(
      {
        project: clone,
        prompt: managerPrompt(brief, team),
        managerOrigin: brief.origin,
        title: 'Manager · ' + brief.outcome,
      },
      (thread) => {
        try {
          if (
            brief.manager &&
            brief.manager !== thread &&
            (!managerFailed || !previousManagerId) &&
            JSON.stringify(readBrief(storageKey)) === JSON.stringify(brief)
          )
            localStorage.setItem(previousManagerKey, JSON.stringify(brief.manager))
          saveBrief(storageKey, brief, { ...brief, manager: thread })
        } catch {
          toast(
            'Could not save the new manager link. Link the thread in Edit brief because the saved milestone changed or storage is unavailable.',
            'danger',
          )
        }
      },
    )
    void navigate({ to: '/new', search: { project: clone, managerDraft: token } })
  }
  return (
    <>
      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-medium wrap-anywhere">{brief.outcome}</h2>
        <div className="flex flex-wrap items-center gap-2">
          {manager && (
            <Link className={buttonClass('primary')} to="/t/$id" params={{ id: manager.id }}>
              Open manager
            </Link>
          )}
          {previousManager && (
            <Link className={buttonClass('secondary')} to="/t/$id" params={{ id: previousManager.id }}>
              Previous manager
            </Link>
          )}
          <Button variant={manager ? 'secondary' : 'primary'} onClick={() => launch(brief)}>
            {brief.manager ? 'Fresh manager' : 'Start manager'}
          </Button>
          <Button variant="ghost" onClick={() => edit(true)}>
            Edit brief
          </Button>
        </div>
        {brief.manager && (
          <p className="text-xs text-fg-2">
            {manager
              ? [manager.title || short(manager.id), threadDoing(manager) ?? manager.agent_state].filter(Boolean).join(' · ')
              : 'Linked manager unavailable in this workspace.'}{' '}
            Starting fresh won’t stop the previous manager.
          </p>
        )}
        {managerFailed && (
          <p role="alert" className="text-danger">
            The manager agent stopped with an error. Choose Fresh manager to retry with the saved brief.
          </p>
        )}
        {brief.notes && (
          <div>
            <h3 className="mb-1 font-medium">Decisions and evidence</h3>
            <p className="whitespace-pre-wrap wrap-anywhere text-fg-2">{brief.notes}</p>
          </div>
        )}
        <details className="text-fg-2">
          <summary className="cursor-pointer">Acceptance criteria and authority</summary>
          <p className="mt-2 whitespace-pre-wrap wrap-anywhere">{brief.criteria}</p>
          <p className="mt-2 whitespace-pre-wrap wrap-anywhere">{brief.limits}</p>
        </details>
      </section>
      <section className="flex flex-col gap-4 border-t border-line pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="font-medium">
              Workers · {team.length}
              {Object.keys(brief.reviewed).length > 0 && ' · ' + changed + ' updated'}
            </h2>
            <p className="font-mono text-2xs text-fg-2 wrap-anywhere">
              origin={brief.origin}
              {brief.extra && ', ' + brief.extra}
            </p>
          </div>
          <Button
            disabled={!changed}
            onClick={() => save({ ...brief, reviewed: Object.fromEntries(team.map((t) => [t.id, t.last_ms])) })}
          >
            Mark reviewed
          </Button>
        </div>
        {failure && <p role="alert">{failure}</p>}
        <ManagerActivity threads={team} reviewed={brief.reviewed} />
      </section>
    </>
  )
}

function BriefEditor({
  brief,
  project,
  threads,
  onSave,
  cancel,
  failure,
}: {
  brief: Brief | null
  project: Project
  threads: ThreadSummary[]
  onSave: (brief: Brief) => void
  cancel: () => void
  failure: string
}) {
  const [draft, set] = useState(brief ?? emptyBrief)
  const [error, setError] = useState('')
  const [managerId, setManagerId] = useState(brief?.manager ?? '')
  const field = (name: Exclude<keyof Brief, 'reviewed'>) => ({
    value: draft[name],
    onChange: (e: { target: { value: string } }) => set({ ...draft, [name]: e.target.value }),
  })
  const labels = allLabelOptions(threads.filter((t) => t.repo === project.repo))
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        const invalid = labelError(draft)
        if (invalid || ![draft.outcome, draft.criteria, draft.limits].every((s) => s.trim())) {
          setError(invalid || 'Enter the outcome, evidence and limits.')
          return
        }
        const id = managerId.trim()
        const matches = threads.filter((t) => t.id === id || short(t.id) === id)
        if (id && id !== brief?.manager && matches.length !== 1) {
          setError('Choose a visible manager thread or enter its full ID or last 12 characters.')
          return
        }
        const changed = draft.origin !== brief?.origin || draft.extra !== brief?.extra
        onSave({ ...draft, manager: matches[0]?.id ?? id, reviewed: changed ? {} : draft.reviewed })
      }}
    >
      <h2 className="text-lg font-medium">{brief ? 'Edit brief' : 'Set a milestone'}</h2>
      <label className="flex flex-col gap-1">
        Outcome
        <Input required maxLength={120} {...field('outcome')} placeholder="First installable release" />
      </label>
      <label>
        Evidence required
        <Textarea rows={2} required {...field('criteria')} placeholder="What should the team demonstrate?" />
      </label>
      <label>
        Authority and limits
        <Textarea rows={2} required {...field('limits')} placeholder="What may proceed? What needs your approval?" />
      </label>
      <label>
        Decisions and evidence
        <Textarea rows={3} {...field('notes')} placeholder="Link decisions, checks, revisions and open questions." />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex min-w-0 flex-col gap-1">
          Worker origin
          <Input required list="origins" {...field('origin')} placeholder="release-1" />
        </label>
        <datalist id="origins">
          {labels
            .filter((l) => l.key === 'origin')
            .map((l) => (
              <option key={l.spec} value={l.value} />
            ))}
        </datalist>
        <label className="flex min-w-0 flex-col gap-1">
          Other labels (optional)
          <Input {...field('extra')} placeholder="milestone=M1, origin=review" />
        </label>
      </div>
      <p className="-mt-2 text-xs text-fg-2">
        Workers match the origin or any additional label in this project. Separate labels with commas.
      </p>
      <label className="flex min-w-0 flex-col gap-1">
        Existing manager (optional)
        <Input
          list="manager-threads"
          value={managerId}
          onChange={(event) => setManagerId(event.target.value)}
          placeholder="Thread ID or last 12 characters"
        />
        <datalist id="manager-threads">
          {threads
            .filter((t) => t.repo === project.repo)
            .slice(0, 100)
            .map((t) => (
              <option key={t.id} value={short(t.id)}>
                {t.title || 'Untitled'}
              </option>
            ))}
        </datalist>
      </label>
      <p className="text-xs text-fg-2">
        Saving changes this brief only. A fresh manager receives it as editable guidance. Agent permissions still apply.
      </p>
      {(error || failure) && (
        <p role="alert" className="text-danger">
          {error || failure}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" variant="primary">
          Save brief
        </Button>
        {brief && <Button onClick={cancel}>Cancel</Button>}
      </div>
    </form>
  )
}
