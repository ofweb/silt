import { Link } from '@tanstack/react-router'
import { useId, useState } from 'react'
import type { Action, Attempt, Decision, Team } from '../teamContract'
import { Banner, Button, Dialog, Select, Tag, Textarea, toast } from '../ui'
import { Fold } from './Fold'

type ReviewProps = { team: Team; act: (action: Action) => Promise<void>; busy: boolean }
type Submit = (action: Action, onSuccess?: () => void) => void
type Delivery = { branch: string; commit: string }

const prose = 'whitespace-pre-wrap wrap-anywhere text-fg-2'
const summary = 'cursor-pointer py-1 font-medium max-md:min-h-11'
const active = (run: Attempt) => run.state === 'launching' || run.state === 'working' || run.state === 'waiting'

function Time({ at }: { at: number }) {
  const date = new Date(at)
  return <time dateTime={date.toISOString()}>{date.toLocaleString()}</time>
}

function ThreadLink({ thread }: { thread?: string }) {
  if (!thread || !/^[a-zA-Z0-9_-]+$/.test(thread)) return null
  return (
    <Link className="text-accent-fg underline underline-offset-2" to="/t/$id" params={{ id: thread }}>
      Open thread
    </Link>
  )
}

export function TeamReview(props: ReviewProps) {
  return <MilestoneReview key={props.team.id} {...props} />
}

function MilestoneReview({ team, act, busy }: ReviewProps) {
  const heading = useId()
  const [confirming, setConfirming] = useState(false)
  const isComplete = team.phase === 'complete'
  const inReview = team.phase === 'review'
  const newEvents = team.events.filter((event) => event.at > team.reviewed).length
  const unanswered = team.decisions.filter((decision) => !decision.answer)
  const answered = team.decisions.filter((decision) => decision.answer)
  const waiting = isComplete ? [] : team.attempts.filter((run) => run.state === 'waiting')
  const remoteThreads = new Set(team.attempts.filter((run) => run.machine !== 'local').map((run) => run.thread))
  const activeRuns = team.attempts.filter(active)
  const briefing = activeRuns.some((run) => run.role === 'manager')
  const verifying = activeRuns.some((run) => run.role === 'verifier')
  const verified = team.tasks.length > 0 && team.tasks.every((task) => task.stage === 'verified')
  const allDelivered = team.tasks.length > 0 && team.tasks.every(({ stage }) => stage === 'delivered' || stage === 'verified')
  const candidateReady = !!team.candidate && allDelivered
  const showRetry = inReview || (team.phase === 'running' && candidateReady)
  const { delivery }: Team & { delivery?: Delivery } = team
  const reviewed = team.reviewed > 0
  const canBrief = team.phase === 'running' || inReview
  const readyForReview = !isComplete && verified && !!delivery
  const canReview = readyForReview && !reviewed && unanswered.length === 0
  const canClose = inReview && readyForReview && reviewed && activeRuns.length === 0

  const submit: Submit = (action, onSuccess) => {
    if (busy) return
    // The parent displays action errors. Keep form inputs on failure.
    void act(action).then(onSuccess, () => undefined)
  }

  return (
    <section aria-labelledby={heading} className="flex min-w-0 flex-col gap-4 border-t border-line pt-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id={heading} className="font-medium">
            Morning briefing
          </h2>
          <p className="text-xs text-fg-2">
            {team.reviewed ? (
              <>
                {newEvents} {newEvents === 1 ? 'event' : 'events'} since review · <Time at={team.reviewed} />
              </>
            ) : (
              'First review'
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy || !canReview} onClick={() => submit({ type: 'reviewed' })}>
            Mark reviewed
          </Button>
          {!isComplete && (
            <Button size="sm" disabled={busy || briefing || !canBrief} onClick={() => submit({ type: 'brief' })}>
              {briefing ? 'Preparing briefing…' : 'Request fresh briefing'}
            </Button>
          )}
        </div>
      </div>
      {team.problem && (
        <Banner tone="warn" urgent>
          <p className="wrap-anywhere">{team.problem}</p>
        </Banner>
      )}
      {waiting.length > 0 && (
        <ul aria-label="Runs waiting for input" className="space-y-2 rounded-md border border-line p-3">
          {waiting.map((run) => (
            <li key={run.id} className="wrap-anywhere">
              <p>
                {team.tasks.find((task) => task.id === run.task)?.title ?? run.role} · Waiting for input
                {run.machine !== 'local' && <span className="text-fg-2"> · {run.machine}</span>}
              </p>
              {run.error && <p className={prose}>{run.error}</p>}
              {run.machine === 'local' && <ThreadLink thread={run.thread} />}
            </li>
          ))}
        </ul>
      )}
      {delivery && <DeliverySummary delivery={delivery} />}
      {team.briefing && <p className={prose}>{team.briefing}</p>}
      {!isComplete && (
        <section aria-label="Decisions" className="space-y-3">
          {unanswered.length > 0 && <h3 className="font-medium">Open decisions</h3>}
          {unanswered.map((decision) => (
            <DecisionAnswer
              key={decision.id}
              decision={decision}
              taskTitle={team.tasks.find((task) => task.id === decision.task)?.title ?? decision.task}
              busy={busy}
              submit={submit}
            />
          ))}
          <AskDecision
            tasks={team.tasks.filter(({ stage }) => stage === 'ready' || stage === 'running' || stage === 'blocked')}
            busy={busy}
            submit={submit}
          />
        </section>
      )}
      {answered.length > 0 && (
        <Fold summary={<summary className={summary}>Answered decisions ({answered.length})</summary>}>
          <ul aria-label="Answered decisions" className="divide-y divide-line-subtle rounded-md border border-line px-3">
            {answered.map((decision) => (
              <li key={decision.id} className="space-y-2 py-2">
                <p className="text-xs wrap-anywhere text-fg-2">
                  {(team.tasks.find((task) => task.id === decision.task)?.title ?? decision.task) || 'Milestone'}
                </p>
                <dl className="space-y-1">
                  <dt className="font-medium">Question</dt>
                  <dd className={prose}>{decision.question}</dd>
                  <dt className="font-medium">Answer</dt>
                  <dd className={prose}>{decision.answer}</dd>
                </dl>
              </li>
            ))}
          </ul>
        </Fold>
      )}

      <section aria-label="Milestone evidence" className="space-y-2 border-t border-line-subtle pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-medium">Milestone evidence</h3>
          {team.candidate && <Tag tone={verified ? 'ok' : 'warn'}>{verified ? 'Verified' : 'Proposed'}</Tag>}
        </div>
        {team.candidate && (
          <p className="text-xs text-fg-2">
            Candidate <code className="wrap-anywhere">{team.candidate}</code>
          </p>
        )}
        <dl className="grid gap-3 sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="font-medium">Verification</dt>
            <dd className={prose}>
              {team.verification || (verifying ? 'Verification in progress.' : 'No verification recorded.')}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="font-medium">Documentation review</dt>
            <dd className={prose}>{team.docsReview || 'No documentation review recorded.'}</dd>
          </div>
        </dl>
        {showRetry && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy || verifying || !candidateReady} onClick={() => submit({ type: 'verify' })}>
              Retry verification
            </Button>
            {inReview && (
              <Button size="sm" variant="primary" disabled={busy || !canClose} onClick={() => setConfirming(true)}>
                Close milestone
              </Button>
            )}
          </div>
        )}
        <Dialog open={confirming && canClose} title="Close milestone?" onClose={() => setConfirming(false)}>
          <div className="space-y-3">
            <p className="wrap-anywhere">{team.objective.outcome}</p>
            <p className="text-fg-2">Closing marks this reviewed milestone complete.</p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button autoFocus onClick={() => setConfirming(false)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={busy || !canClose}
                onClick={() => {
                  setConfirming(false)
                  submit({ type: 'complete' })
                }}
              >
                Confirm close
              </Button>
            </div>
          </div>
        </Dialog>
      </section>

      <Fold
        className="border-t border-line-subtle pt-2"
        summary={<summary className={summary}>Project documents ({team.documents.length})</summary>}
      >
        <div className="space-y-2 pb-2">
          <Button size="sm" disabled={busy} onClick={() => submit({ type: 'refresh' })}>
            Refresh documents
          </Button>
          {team.documents.length === 0 && <p className="text-fg-2">No project documents selected.</p>}
          {team.documents.map((document) => (
            <Fold
              key={document.path}
              className="rounded-md border border-line px-3 py-1"
              summary={<summary className={`${summary} wrap-anywhere`}>{document.path}</summary>}
            >
              <p className="mb-2 text-xs text-fg-2">
                Source revision <code className="wrap-anywhere">{document.revision}</code>
              </p>
              <p className={`${prose} pb-2`}>{document.text}</p>
            </Fold>
          ))}
        </div>
      </Fold>
      <Fold
        className="border-t border-line-subtle pt-2"
        summary={
          <summary className={summary}>
            {team.reviewed && newEvents > 0 ? `Event history · ${newEvents} new` : 'Event history'}
          </summary>
        }
      >
        {team.events.length === 0 && <p className="text-fg-2">No events recorded.</p>}
        <ol aria-label="Milestone events" className="divide-y divide-line-subtle">
          {team.events.toReversed().map((event, index) => (
            <li key={team.events.length - index} className="space-y-1 py-2">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-2">
                <Time at={event.at} />
                {team.reviewed > 0 && event.at > team.reviewed && <Tag tone="accent">New</Tag>}
                {!remoteThreads.has(event.thread ?? '') && <ThreadLink thread={event.thread} />}
              </div>
              <p className={prose}>{event.text}</p>
            </li>
          ))}
        </ol>
      </Fold>
    </section>
  )
}

function DeliverySummary({ delivery }: { delivery: Delivery }) {
  async function copy(label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value)
      toast(`${label} copied`, 'ok')
    } catch {
      toast(`Could not copy. Select the ${label.toLowerCase()} to copy it.`, 'danger')
    }
  }

  return (
    <section aria-label="Local delivery" className="space-y-2 rounded-md border border-line bg-surface-1 p-3">
      <h3 className="font-medium text-ok">Delivered to local branch</h3>
      {[
        { label: 'Branch', value: delivery.branch },
        { label: 'Revision', value: delivery.commit },
      ].map(({ label, value }) => (
        <div key={label} className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1 basis-44">
            <p className="text-xs text-fg-2">{label}</p>
            <code className="text-xs wrap-anywhere select-all">{value}</code>
          </div>
          <Button size="sm" icon="copy" onClick={() => void copy(label, value)}>
            Copy {label.toLowerCase()}
          </Button>
        </div>
      ))}
    </section>
  )
}

function AskDecision({ tasks, busy, submit }: { tasks: Team['tasks']; busy: boolean; submit: Submit }) {
  const [question, setQuestion] = useState('')
  const [task, setTask] = useState('')
  const taskId = tasks.some(({ id }) => id === task) ? task : ''
  return (
    <Fold summary={<summary className={summary}>Ask for a decision</summary>}>
      <form
        aria-label="Ask for a decision"
        className="space-y-2 rounded-md border border-line p-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (!question.trim()) return
          submit({ type: 'ask', task: taskId, text: question.trim() }, () => {
            setQuestion('')
            setTask('')
          })
        }}
      >
        <label className="block space-y-1">
          <span>Question</span>
          <Textarea rows={2} value={question} onChange={(event) => setQuestion(event.target.value)} />
        </label>
        {tasks.length > 0 && (
          <label className="block space-y-1">
            <span className="block">Task (optional)</span>
            <Select className="max-w-full" value={taskId} onChange={(event) => setTask(event.target.value)}>
              <option value="">Milestone</option>
              {tasks.map(({ id, title }) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </Select>
          </label>
        )}
        <Button type="submit" size="sm" disabled={busy || !question.trim()}>
          Ask decision
        </Button>
      </form>
    </Fold>
  )
}

function DecisionAnswer({
  decision,
  taskTitle,
  busy,
  submit,
}: {
  decision: Decision
  taskTitle: string
  busy: boolean
  submit: Submit
}) {
  const questionId = useId()
  const [answer, setAnswer] = useState('')
  return (
    <form
      aria-labelledby={questionId}
      className="space-y-2 rounded-md border border-line p-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (!answer.trim()) return
        submit({ type: 'answer', decision: decision.id, text: answer.trim() }, () => setAnswer(''))
      }}
    >
      {taskTitle && <p className="text-xs wrap-anywhere text-fg-2">{taskTitle}</p>}
      <p id={questionId} className="whitespace-pre-wrap wrap-anywhere">
        {decision.question}
      </p>
      <label className="block space-y-1">
        <span>Answer</span>
        <Textarea rows={2} value={answer} onChange={(event) => setAnswer(event.target.value)} />
      </label>
      <Button type="submit" size="sm" disabled={busy || !answer.trim()}>
        Send answer
      </Button>
    </form>
  )
}
