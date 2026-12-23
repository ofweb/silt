import { randomBytes } from 'node:crypto'
import type { Action, Attempt, Objective, PlanTask, Role, Runtime, Team, TeamTask } from '../src/teamContract.ts'
import { parseResult, prompt } from './context.ts'

const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i
const slug = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/
const machineName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/
const decisionReason = 'Awaiting a decision'
const stale = 'Evidence superseded'
const integrationProblem = 'Could not assemble the candidate from delivered commits'
const observeProblem = 'Could not observe the thread'
const uncertain = 'Launch outcome is uncertain. Check the daemon before retrying.'
const stopRequested = 'Stop requested'
const stopProblem = 'Could not stop the thread'
const budgetProblem = 'The attempt limit has been reached'
const verifierFailed = 'Verification found issues'
const correctionEvent = 'Queued an automated correction'
const deliveryProblem = 'Could not create the local delivery branch'
const deliveryCheckProblem = 'Could not verify the local delivery branch at the recorded commit'

type DeliveryTeam = Team & { delivery?: { branch: string; commit: string } }
type EngineRuntime = Runtime & {
  deliver?(team: Team): Promise<string>
  recover?(run: Attempt): Promise<string | null>
  verifyDelivery?(team: Team): Promise<void>
}
type EngineAttempt = Attempt & { inputs?: string[] }
type EngineAction = Action | { type: 'abandon'; attempt: string }

function requireThat(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function bounded(value: unknown, label: string, limit = 16_000, optional = false): string {
  requireThat(typeof value === 'string' && value.length <= limit, `Invalid ${label}`)
  const result = value.trim()
  requireThat(optional || result.length > 0, `${label} is required`)
  return result
}

function count(value: unknown, min: number, max: number, label: string): number {
  requireThat(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max,
    `${label} must be an integer from ${min} to ${max}`,
  )
  return value
}

function objective(input: Objective): Objective {
  requireThat(input && typeof input === 'object', 'Invalid objective')
  requireThat(input.preset === 'auto' || input.preset === 'ask_before_commands', 'Invalid permission preset')
  return {
    outcome: bounded(input.outcome, 'Outcome'),
    criteria: bounded(input.criteria, 'Criteria', 16_000, true),
    limits: bounded(input.limits, 'Limits', 16_000, true),
    notes: bounded(input.notes, 'Notes', 16_000, true),
    agent: bounded(input.agent, 'Agent', 100),
    verifier: bounded(input.verifier, 'Verifier', 100, true),
    preset: input.preset,
    concurrency: count(input.concurrency, 1, 32, 'Concurrency'),
    minutes: count(input.minutes, 1, 10_080, 'Minutes'),
    maxAttempts: count(input.maxAttempts, 1, 1000, 'Attempts'),
  }
}

function tasks(input: PlanTask[]): TeamTask[] {
  requireThat(Array.isArray(input) && input.length > 0 && input.length <= 100, 'A plan needs 1 to 100 tasks')
  const validated = input.map((item): TeamTask => {
    requireThat(item && typeof item === 'object' && typeof item.id === 'string' && slug.test(item.id), 'Invalid task ID')
    requireThat(Array.isArray(item.depends) && item.depends.length < 100, 'Invalid task dependencies')
    const depends = item.depends.map((id) => {
      requireThat(typeof id === 'string' && slug.test(id), 'Invalid dependency ID')
      return id
    })
    requireThat(new Set(depends).size === depends.length, 'Duplicate task dependency')
    const machine = item.machine === '' || item.machine === undefined ? 'local' : item.machine
    requireThat(typeof machine === 'string' && machineName.test(machine), 'Invalid machine name')
    return {
      id: item.id,
      title: bounded(item.title, 'Task title', 240),
      instructions: bounded(item.instructions, 'Task instructions'),
      depends,
      machine,
      stage: 'ready',
      reason: '',
      checkpoint: '',
      commit: '',
    }
  })
  const byId = new Map(validated.map((task) => [task.id, task]))
  requireThat(byId.size === validated.length, 'Duplicate task ID')
  const visiting = new Set<string>()
  const visited = new Set<string>()
  function visit(id: string) {
    requireThat(!visiting.has(id), 'Task dependencies contain a cycle')
    if (visited.has(id)) return
    const task = byId.get(id)
    requireThat(task, 'Unknown task dependency')
    visiting.add(id)
    task.depends.forEach(visit)
    visiting.delete(id)
    visited.add(id)
  }
  validated.forEach(({ id }) => visit(id))
  return validated
}

function event(team: Team, runtime: Runtime, text: string, thread?: string) {
  const at = Math.max(runtime.now(), team.events.at(-1)?.at ?? 0)
  team.events.push(thread ? { at, text, thread } : { at, text })
}

async function problem(team: Team, runtime: Runtime, message: string) {
  if (team.problem === message) return
  team.problem = message
  event(team, runtime, message)
  await runtime.save(team)
}

function active(run: Attempt) {
  return run.state === 'launching' || run.state === 'working' || run.state === 'waiting'
}

function unresolved(run: Attempt) {
  return !run.thread && (active(run) || run.state === 'failed')
}

function delivered(task: TeamTask) {
  return task.stage === 'delivered' || task.stage === 'verified'
}

function allDelivered(team: Team) {
  return team.tasks.length > 0 && team.tasks.every(delivered)
}

function expired(team: Team, runtime: Runtime) {
  return team.deadline > 0 && runtime.now() >= team.deadline
}

function openDecision(team: Team, task?: string) {
  return team.decisions.some((decision) => !decision.answer && (task === undefined || !decision.task || decision.task === task))
}

function addDecision(team: Team, runtime: Runtime, task: string, question: string) {
  if (team.decisions.some((item) => !item.answer && item.task === task && item.question === question)) return
  team.decisions.push({ id: randomBytes(16).toString('hex'), task, question, answer: '', created: runtime.now() })
  event(team, runtime, task ? `Decision requested for ${task}` : 'Milestone decision requested')
}

function prerequisites(team: Team, task: TeamTask) {
  const checked = new Set<string>()
  function available(id: string): boolean {
    if (checked.has(id)) return true
    const dependency = team.tasks.find((item) => item.id === id)
    if (!dependency || !delivered(dependency) || openDecision(team, id)) return false
    checked.add(id)
    return dependency.depends.every(available)
  }
  return !openDecision(team, task.id) && task.depends.every(available)
}

function isStale(run: Attempt) {
  return run.error.startsWith(stale)
}

function pendingStop(run: Attempt) {
  return run.error.endsWith(stopProblem) || run.error.endsWith(stopRequested)
}

function recordStop(run: Attempt, status: string) {
  run.error = [isStale(run) ? `${stale}.` : '', run.error.includes(uncertain) ? uncertain : '', status].filter(Boolean).join(' ')
}

function invalidate(team: DeliveryTeam, clearCandidate: boolean) {
  delete team.delivery
  if (clearCandidate) team.candidate = ''
  team.verification = ''
  team.docsReview = ''
  team.reviewed = 0
  team.briefing = ''
  for (const task of team.tasks) {
    if (task.stage === 'verified') task.stage = 'delivered'
  }
  for (const run of team.attempts) {
    if ((run.role === 'verifier' || run.role === 'manager') && !isStale(run)) {
      run.error = pendingStop(run) || unresolved(run) ? `${stale}. ${run.error}` : stale
    }
  }
  if (team.phase === 'review') team.phase = 'running'
}

function currentAttempt(team: Team, role: Role) {
  return team.attempts.findLast((run) => run.role === role && run.base === team.candidate && !isStale(run))
}

function readyForReview(team: Team) {
  const verifier = currentAttempt(team, 'verifier')
  return Boolean(
    team.candidate &&
    verifier?.state === 'finished' &&
    team.verification.trim() &&
    team.docsReview.trim() &&
    allDelivered(team) &&
    team.tasks.every((task) => task.stage === 'verified' && sha.test(task.commit) && task.checkpoint.trim()),
  )
}

function canLaunch(team: Team, runtime: Runtime) {
  return (
    team.phase !== 'paused' &&
    !team.attempts.some(unresolved) &&
    !expired(team, runtime) &&
    team.attempts.length < team.objective.maxAttempts &&
    team.attempts.filter(active).length < team.objective.concurrency
  )
}

function checkLaunch(team: Team, runtime: Runtime) {
  requireThat(team.phase !== 'paused', 'Resume the milestone before launching work')
  requireThat(!team.attempts.some(unresolved), 'Reconcile the uncertain launch before dispatching work')
  requireThat(!expired(team, runtime), 'The milestone deadline has passed')
  requireThat(team.attempts.length < team.objective.maxAttempts, budgetProblem)
  requireThat(team.attempts.filter(active).length < team.objective.concurrency, 'All run slots are occupied')
}

function failRun(team: Team, run: Attempt, message: string) {
  run.state = 'failed'
  if (!isStale(run)) run.error = message
  const task = team.tasks.find((item) => item.id === run.task)
  if (task?.stage === 'running') {
    task.stage = 'blocked'
    task.reason = message
  }
  if (run.role === 'planner' && team.phase === 'planning') team.phase = 'draft'
  if (run.role === 'verifier' && team.phase !== 'paused' && allDelivered(team) && currentAttempt(team, 'verifier') === run)
    team.phase = 'review'
}

async function uncertainLaunch(team: Team, runtime: Runtime, run: Attempt) {
  if (run.state === 'launching' && run.error.includes(uncertain) && team.phase === 'paused') return
  const stop = pendingStop(run) ? stopRequested : ''
  run.error = [isStale(run) ? `${stale}.` : '', uncertain, stop].filter(Boolean).join(' ')
  run.state = 'launching'
  run.updated = runtime.now()
  const task = team.tasks.find((item) => item.id === run.task)
  if (task?.stage === 'running') {
    task.stage = 'blocked'
    task.reason = uncertain
  }
  team.phase = 'paused'
  team.problem = uncertain
  event(team, runtime, `${run.role} ${run.id}: ${uncertain}`)
  await runtime.save(team)
}

async function recoverLaunch(team: Team, runtime: EngineRuntime, run: Attempt): Promise<boolean> {
  const thread = await runtime.recover?.(run)
  if (thread === null || thread === undefined) return false
  requireThat(typeof thread === 'string' && thread.trim(), 'Invalid recovered thread ID')
  const stop = pendingStop(run)
  run.thread = thread
  run.state = 'working'
  run.updated = runtime.now()
  run.error = isStale(run) ? stale : ''
  if (stop) recordStop(run, stopRequested)
  const task = team.tasks.find((item) => item.id === run.task)
  if (task?.stage === 'blocked' && task.reason === uncertain) {
    task.stage = 'running'
    task.reason = ''
  }
  if (!team.attempts.some(unresolved) && team.problem === uncertain) team.problem = ''
  event(team, runtime, `Recovered ${run.role} run ${run.id}`, run.thread)
  await runtime.save(team)
  return true
}

async function launch(team: Team, runtime: Runtime, role: Role, base: string, task?: TeamTask, resetVerification = false) {
  checkLaunch(team, runtime)
  requireThat(sha.test(base), 'A full Git SHA is required to launch')
  const started = runtime.now()
  const run: EngineAttempt = {
    id: randomBytes(16).toString('hex'),
    role,
    task: task?.id ?? '',
    machine: task?.machine ?? 'local',
    agent: role === 'verifier' ? team.objective.verifier || team.objective.agent : team.objective.agent,
    thread: '',
    base,
    started,
    updated: started,
    state: 'launching',
    result: '',
    error: '',
  }
  if (base === team.candidate && (task ? task.depends.length > 0 : role !== 'planner')) {
    run.inputs = team.tasks.filter(delivered).map(({ id }) => id)
  }
  const promptProblem = `Could not build the ${role} prompt. Reduce the size of the milestone input.`
  let message: string
  try {
    const context = resetVerification ? structuredClone(team) : team
    if (resetVerification) invalidate(context, false)
    message = prompt(context, run)
  } catch {
    const previousPhase = team.phase
    if (task) {
      task.stage = 'blocked'
      task.reason = promptProblem
    }
    if (role === 'planner') team.phase = 'draft'
    if (role === 'verifier' && !readyForReview(team)) team.phase = 'review'
    if (team.problem !== promptProblem || task || team.phase !== previousPhase) {
      team.problem = promptProblem
      event(team, runtime, promptProblem)
      await runtime.save(team)
    }
    return
  }
  if (resetVerification) invalidate(team, false)
  if (team.problem === promptProblem) team.problem = ''
  if (task) {
    task.stage = 'running'
    task.reason = ''
  }
  team.attempts.push(run)
  event(team, runtime, `Reserved ${role} run${task ? ` for ${task.id}` : ''}`)
  await runtime.save(team)
  if (expired(team, runtime)) {
    run.state = 'cancelled'
    run.error = 'The deadline passed before dispatch'
    run.updated = runtime.now()
    if (task) {
      task.stage = 'blocked'
      task.reason = run.error
    }
    await enforceDeadline(team, runtime)
    await runtime.save(team)
    return
  }
  try {
    const thread = await runtime.launch({
      id: run.id,
      role,
      machine: run.machine,
      clone: team.clone,
      agent: run.agent,
      base,
      prompt: message,
      preset: role === 'planner' ? 'plan' : team.objective.preset,
      title: task?.title ?? `${role} milestone`,
      origin: team.id,
    })
    requireThat(typeof thread === 'string' && thread.trim(), 'Missing thread ID')
    run.thread = thread
  } catch {
    run.updated = runtime.now()
    await uncertainLaunch(team, runtime, run)
    return
  }
  run.state = 'working'
  run.updated = runtime.now()
  event(team, runtime, `Started ${role} run${task ? ` for ${task.id}` : ''}`, run.thread)
  await runtime.save(team)
}

function queueStops(team: Team) {
  let changed = false
  for (const run of team.attempts) {
    if ((!active(run) && !unresolved(run)) || pendingStop(run)) continue
    recordStop(run, stopRequested)
    changed = true
  }
  return changed
}

function cancelRun(team: Team, runtime: Runtime, run: Attempt) {
  run.state = 'cancelled'
  run.error = isStale(run) ? stale : ''
  run.updated = runtime.now()
  const task = team.tasks.find((item) => item.id === run.task)
  if (task?.stage === 'running') {
    task.stage = 'blocked'
    task.reason = 'Run stopped'
  }
  event(team, runtime, `Stopped ${run.role} run`, run.thread)
}

async function stopRuns(team: Team, runtime: Runtime) {
  for (const run of team.attempts.filter((item) => item.thread && active(item) && pendingStop(item))) {
    try {
      await runtime.stop(run)
    } catch {
      if (run.error.endsWith(stopProblem)) continue
      recordStop(run, stopProblem)
      run.updated = runtime.now()
      event(team, runtime, stopProblem, run.thread)
      await runtime.save(team)
      continue
    }
    cancelRun(team, runtime, run)
    await runtime.save(team)
  }
}

async function enforceDeadline(team: Team, runtime: Runtime) {
  if (!expired(team, runtime)) return
  const queued = queueStops(team)
  if (team.phase !== 'paused' || queued) {
    team.phase = 'paused'
    event(team, runtime, 'Milestone deadline reached')
    await runtime.save(team)
  }
}

function finish(team: Team, runtime: Runtime, run: Attempt, result: string) {
  if (isStale(run)) return
  const parsed = parseResult(run.role, result)
  run.result = bounded(parsed.summary, 'Run summary', 16_000, true)
  const question = parsed.question === undefined ? '' : bounded(parsed.question, 'Question', 4000, true)
  switch (run.role) {
    case 'planner': {
      if (question) {
        addDecision(team, runtime, '', question)
        if (team.phase !== 'paused') team.phase = 'draft'
        return
      }
      requireThat(run.result, 'Planner did not provide a summary')
      team.tasks = tasks(parsed.tasks ?? [])
      team.plan = run.result
      if (team.phase !== 'paused') team.phase = 'proposed'
      return
    }
    case 'worker': {
      const task = team.tasks.find((item) => item.id === run.task)
      if (task?.stage !== 'running') return
      if (question) {
        addDecision(team, runtime, task.id, question)
        if (run.result) task.checkpoint = run.result
        task.stage = 'blocked'
        task.reason = decisionReason
        return
      }
      if (run.result) task.checkpoint = run.result
      requireThat(typeof parsed.commit === 'string' && sha.test(parsed.commit) && run.result, 'Worker evidence is incomplete')
      task.commit = parsed.commit.toLowerCase()
      task.stage = 'delivered'
      task.reason = ''
      invalidate(team, true)
      return
    }
    case 'verifier': {
      if (run.base !== team.candidate || !allDelivered(team) || currentAttempt(team, 'verifier') !== run) return
      if (question) addDecision(team, runtime, '', question)
      requireThat(run.result, 'Verifier did not provide evidence')
      team.docsReview = parsed.docsReview === undefined ? '' : bounded(parsed.docsReview, 'Document review', 16_000, true)
      requireThat(parsed.passed !== true || team.docsReview, 'A passing verifier must review the documents')
      team.verification = run.result
      if (parsed.passed === false && !question) run.error = verifierFailed
      if (parsed.passed === true && !question) {
        for (const task of team.tasks) task.stage = 'verified'
      }
      if (team.phase !== 'paused') team.phase = 'review'
      return
    }
    case 'manager': {
      if (question) addDecision(team, runtime, '', question)
      team.briefing = run.result
    }
  }
}

function observationReason(state: string, error: unknown) {
  const details = typeof error === 'string' ? error.slice(0, 4000) : ''
  if (/permission|approval/i.test(details)) return 'Waiting for or denied permission'
  if (/rate.?limit|quota/i.test(details)) return 'Agent rate or quota limit reached'
  if (/timed? ?out|timeout/i.test(details)) return 'Agent operation timed out'
  if (/checkout|worktree|commit|import/i.test(details)) return 'Could not prepare the checkout or import delivery'
  if (/authen|credential|token/i.test(details)) return 'Agent authentication failed'
  if (/offline|unavailable|network|connection/i.test(details)) return 'Agent connection unavailable'
  if (state === 'waiting') return 'Waiting for input or approval'
  return 'Thread reported failure'
}

async function observeRuns(team: Team, runtime: Runtime) {
  for (const run of team.attempts.filter((item) => item.thread && active(item))) {
    const observation = await runtime.observe(run).catch(() => undefined)
    if (!observation) {
      if (isStale(run) || pendingStop(run) || run.error === observeProblem) continue
      run.error = observeProblem
      run.updated = runtime.now()
      event(team, runtime, observeProblem, run.thread)
      await runtime.save(team)
      continue
    }
    if (pendingStop(run) && (observation.state === 'failed' || observation.state === 'finished')) {
      cancelRun(team, runtime, run)
      await runtime.save(team)
      continue
    }
    const reason =
      observation.state === 'waiting' || observation.state === 'failed'
        ? observationReason(observation.state, observation.error)
        : ''
    const error = isStale(run) || pendingStop(run) ? run.error : reason
    if (run.state === observation.state && run.error === error) continue
    run.state = observation.state
    run.updated = runtime.now()
    run.error = error
    if (observation.state === 'failed') failRun(team, run, reason)
    if (observation.state === 'finished') {
      try {
        finish(team, runtime, run, observation.result)
      } catch {
        failRun(team, run, `Invalid or incomplete ${run.role} result`)
      }
    }
    const status = run.state === 'failed' || run.state === 'waiting' ? run.error : run.state
    event(team, runtime, `${run.role} run ${status}`, run.thread)
    await runtime.save(team)
  }
}

async function assemble(team: Team, runtime: Runtime) {
  if (team.candidate || !team.tasks.some(delivered)) return
  let candidate: string
  try {
    candidate = await runtime.integrate(team)
    requireThat(typeof candidate === 'string' && sha.test(candidate), 'Invalid candidate SHA')
  } catch (error) {
    const details =
      typeof error === 'object' && error !== null
        ? (error as { message?: unknown; code?: unknown; name?: unknown; taskId?: unknown; task?: unknown })
        : { message: error }
    const message = typeof details.message === 'string' ? details.message.slice(0, 4000) : ''
    const code = typeof details.code === 'string' ? details.code : ''
    const name = typeof details.name === 'string' ? details.name : ''
    const mentioned = message.matchAll(
      /\b(?:task|(?:integrat(?:e|ing)|merg(?:e|ing))(?:\s+task)?)\s*[:=]?\s+["'`]?([a-zA-Z0-9][a-zA-Z0-9_-]*)/gi,
    )
    const ids = [details.taskId, details.task, ...Array.from(mentioned, (match) => match[1])]
    const task =
      /conflict/i.test(`${message} ${code} ${name}`) &&
      team.tasks.find((item) => delivered(item) && slug.test(item.id) && ids.includes(item.id))
    await problem(team, runtime, task ? `${integrationProblem}: Git conflict in task ${task.id}` : integrationProblem)
    return
  }
  team.candidate = candidate.toLowerCase()
  if (team.problem.startsWith(integrationProblem)) team.problem = ''
  event(team, runtime, 'Assembled delivered commits')
  await runtime.save(team)
}

async function deliverCandidate(team: DeliveryTeam, runtime: EngineRuntime) {
  if (team.delivery?.commit === team.candidate && team.delivery.branch) return true
  if (!runtime.deliver) {
    await problem(team, runtime, 'Local branch delivery is unavailable')
    return false
  }
  let branch: string
  try {
    branch = bounded(await runtime.deliver(team), 'Delivery branch', 1024)
  } catch {
    await problem(team, runtime, deliveryProblem)
    return false
  }
  team.delivery = { branch, commit: team.candidate }
  if (team.problem === deliveryProblem || team.problem === 'Local branch delivery is unavailable') team.problem = ''
  event(team, runtime, `Delivered candidate on ${branch}`)
  await runtime.save(team)
  return true
}

async function queueCorrection(team: Team, runtime: Runtime) {
  if (team.events.filter(({ text }) => text === correctionEvent).length >= 2) {
    await problem(team, runtime, 'The automated correction limit has been reached')
    return
  }
  if (team.attempts.length + 2 > team.objective.maxAttempts) {
    await problem(team, runtime, 'The attempt limit leaves no room for a correction and verification')
    return
  }
  if (!canLaunch(team, runtime)) return
  const instructions = `Correct the failed checks within the approved objective and limits. Candidate: ${team.candidate}

Verification findings:
${team.verification}

Document review:
${team.docsReview}`
  const task: TeamTask = {
    id: `correction-${randomBytes(8).toString('hex')}`,
    title: 'Address verification findings',
    instructions,
    depends: team.tasks.map(({ id }) => id),
    machine: 'local',
    stage: 'ready',
    checkpoint: '',
    reason: '',
    commit: '',
  }
  invalidate(team, false)
  team.tasks.push(task)
  event(team, runtime, correctionEvent)
  await runtime.save(team)
}

export async function step(team: DeliveryTeam, runtime: EngineRuntime): Promise<void> {
  if (team.phase === 'complete') return
  await enforceDeadline(team, runtime)
  for (const run of team.attempts.filter(unresolved)) {
    await uncertainLaunch(team, runtime, run)
    try {
      await recoverLaunch(team, runtime, run)
    } catch (error) {
      if (run.thread) throw error
    }
  }
  await enforceDeadline(team, runtime)
  await stopRuns(team, runtime)
  await observeRuns(team, runtime)
  if (expired(team, runtime) && team.phase !== 'paused') {
    await enforceDeadline(team, runtime)
    await stopRuns(team, runtime)
  }
  if (readyForReview(team) && !openDecision(team)) await deliverCandidate(team, runtime)
  if (team.phase !== 'running' && team.phase !== 'review') return
  await assemble(team, runtime)
  if (allDelivered(team) && team.candidate && !openDecision(team)) {
    const verifier = currentAttempt(team, 'verifier')
    if (!verifier && !team.attempts.some((run) => run.role === 'verifier' && active(run))) {
      if (canLaunch(team, runtime)) await launch(team, runtime, 'verifier', team.candidate)
      else if (team.attempts.length >= team.objective.maxAttempts) await problem(team, runtime, budgetProblem)
    } else if (verifier?.error === verifierFailed) {
      await queueCorrection(team, runtime)
    } else if (
      readyForReview(team) &&
      team.delivery?.commit === team.candidate &&
      !currentAttempt(team, 'manager') &&
      !team.attempts.some((run) => run.role === 'manager' && active(run)) &&
      canLaunch(team, runtime)
    ) {
      await launch(team, runtime, 'manager', team.candidate)
    }
  }
  if (team.phase !== 'running') return
  for (const task of team.tasks) {
    if (task.stage !== 'ready' || !prerequisites(team, task)) continue
    if (task.depends.length && !team.candidate) continue
    if (!canLaunch(team, runtime)) {
      if (team.attempts.length >= team.objective.maxAttempts) await problem(team, runtime, budgetProblem)
      break
    }
    await launch(team, runtime, 'worker', task.depends.length ? team.candidate : team.base, task)
  }
  await enforceDeadline(team, runtime)
  await stopRuns(team, runtime)
}

function taskById(team: Team, id: string) {
  requireThat(typeof id === 'string' && slug.test(id), 'Invalid task ID')
  const task = team.tasks.find((item) => item.id === id)
  requireThat(task, 'Unknown task')
  return task
}

function approved(team: Team) {
  requireThat(team.deadline > 0, 'Approve the plan first')
}

function resetTask(team: Team, task: TeamTask, stage: 'ready' | 'human') {
  requireThat(
    !team.attempts.some((run) => run.task === task.id && unresolved(run)),
    'Reconcile the uncertain launch before reassigning this task',
  )
  if (delivered(task)) {
    const uses = new Map<string, string[]>()
    for (const item of team.tasks) {
      const attempt: EngineAttempt | undefined = team.attempts.findLast((run) => run.role === 'worker' && run.task === item.id)
      if (attempt?.inputs && (active(attempt) || unresolved(attempt) || (delivered(item) && attempt.state === 'finished'))) {
        uses.set(item.id, attempt.inputs)
      }
    }
    const downstream = new Set([task.id])
    function findDependents(id: string) {
      for (const item of team.tasks) {
        if (downstream.has(item.id) || !(item.depends.includes(id) || uses.get(item.id)?.includes(id))) continue
        downstream.add(item.id)
        findDependents(item.id)
      }
    }
    findDependents(task.id)
    requireThat(
      !team.tasks.some(
        (item) =>
          item !== task &&
          downstream.has(item.id) &&
          (delivered(item) ||
            item.stage === 'running' ||
            item.stage === 'human' ||
            team.attempts.some((run) => run.task === item.id && unresolved(run))),
      ),
      'Release, retry, or stop dependent work before reopening this task',
    )
    invalidate(team, true)
  }
  task.stage = stage
  task.reason = ''
  task.commit = ''
}

async function checkDelivery(team: DeliveryTeam, runtime: EngineRuntime) {
  try {
    await runtime.verifyDelivery?.(team)
  } catch {
    const changed = team.reviewed !== 0
    team.reviewed = 0
    if (changed && team.problem === deliveryCheckProblem) await runtime.save(team)
    else await problem(team, runtime, deliveryCheckProblem)
    throw new Error(deliveryCheckProblem)
  }
  if (team.problem === deliveryCheckProblem) team.problem = ''
}

export async function act(team: DeliveryTeam, action: EngineAction, runtime: EngineRuntime): Promise<void> {
  requireThat(action && typeof action === 'object', 'Invalid action')
  requireThat(team.phase !== 'complete', 'The milestone is complete')
  let message: string
  switch (action.type) {
    case 'save': {
      requireThat(!team.deadline && (team.phase === 'draft' || team.phase === 'proposed'), 'The objective is locked')
      const updated = objective(action.objective)
      if (JSON.stringify(updated) === JSON.stringify(team.objective)) return
      team.objective = updated
      team.phase = 'draft'
      team.plan = ''
      team.tasks = []
      team.documents = []
      message = 'Updated the objective'
      break
    }
    case 'plan': {
      requireThat(!team.deadline && (team.phase === 'draft' || team.phase === 'proposed'), 'Cannot plan at this stage')
      requireThat(!openDecision(team), 'Resolve open decisions before planning')
      checkLaunch(team, runtime)
      objective(team.objective)
      requireThat(sha.test(team.base), 'A full Git SHA is required to launch')
      const docs = await runtime.documents(team)
      team.documents = docs
      team.tasks = []
      team.plan = ''
      team.problem = ''
      team.phase = 'planning'
      await launch(team, runtime, 'planner', team.base)
      return
    }
    case 'approve': {
      requireThat(team.phase === 'proposed' && !team.deadline, 'A proposed plan is required')
      requireThat(!openDecision(team), 'Resolve open decisions before approval')
      objective(team.objective)
      team.tasks = tasks(action.tasks)
      team.started = runtime.now()
      team.deadline = team.started + team.objective.minutes * 60_000
      team.phase = 'running'
      team.problem = ''
      message = 'Approved the plan'
      break
    }
    case 'pause':
      requireThat(team.phase !== 'draft', 'There is no work to pause')
      if (team.phase === 'paused') return
      team.phase = 'paused'
      message = 'Paused launches'
      break
    case 'resume':
      requireThat(team.phase === 'paused', 'The milestone is not paused')
      requireThat(!expired(team, runtime), 'Extend the deadline before resuming')
      requireThat(
        !team.attempts.some((run) => unresolved(run) || (active(run) && pendingStop(run))),
        'Resolve outstanding launch or stop requests before resuming',
      )
      if (team.deadline) {
        const verifier = currentAttempt(team, 'verifier')
        team.phase = team.verification || verifier?.state === 'failed' ? 'review' : 'running'
      } else if (team.attempts.some((run) => run.role === 'planner' && active(run))) team.phase = 'planning'
      else team.phase = team.plan && team.tasks.length ? 'proposed' : 'draft'
      team.problem = ''
      message = 'Resumed launches'
      break
    case 'stop':
      requireThat(team.phase !== 'draft', 'There is no work to stop')
      if (team.phase !== 'paused' || team.attempts.some((run) => active(run) || unresolved(run))) {
        team.phase = 'paused'
        queueStops(team)
        event(team, runtime, 'Requested stop and paused launches')
        await runtime.save(team)
        await stopRuns(team, runtime)
      }
      return
    case 'abandon': {
      const run = team.attempts.find(({ id }) => id === action.attempt)
      requireThat(run && unresolved(run), 'Only an unresolved launch can be abandoned')
      await enforceDeadline(team, runtime)
      await uncertainLaunch(team, runtime, run)
      let recovered: boolean
      try {
        recovered = await recoverLaunch(team, runtime, run)
      } catch (error) {
        if (run.thread) throw error
        throw new Error('Could not check for the unresolved thread')
      }
      if (recovered) {
        await stopRuns(team, runtime)
        throw new Error('The launch was reconciled with an existing thread')
      }
      run.state = 'cancelled'
      run.updated = runtime.now()
      run.error = isStale(run) ? `${stale}. Launch abandoned after human check` : 'Launch abandoned after human check'
      const task = team.tasks.find((item) => item.id === run.task)
      if (task?.stage === 'blocked' && task.reason === uncertain) task.reason = run.error
      if (!team.attempts.some(unresolved) && team.problem === uncertain) team.problem = ''
      message = `Human acknowledged and abandoned ${run.role} launch ${run.id}`
      break
    }
    case 'claim': {
      approved(team)
      const task = taskById(team, action.task)
      requireThat(task.stage !== 'running' && task.stage !== 'human', 'Task is already assigned')
      requireThat(prerequisites(team, task), 'Resolve decisions and deliver dependencies first')
      resetTask(team, task, 'human')
      message = `Human claimed ${task.id}`
      break
    }
    case 'release': {
      approved(team)
      const task = taskById(team, action.task)
      requireThat(task.stage === 'human', 'The task is not claimed by a human')
      resetTask(team, task, 'ready')
      message = `Released ${task.id}`
      break
    }
    case 'retry': {
      approved(team)
      const task = taskById(team, action.task)
      requireThat(task.stage === 'blocked' || delivered(task), 'Task is not eligible for retry')
      requireThat(prerequisites(team, task), 'Resolve decisions and deliver dependencies first')
      resetTask(team, task, 'ready')
      message = `Queued ${task.id} for retry`
      break
    }
    case 'deliver': {
      approved(team)
      const task = taskById(team, action.task)
      requireThat(task.stage === 'human', 'Claim the task before delivering it')
      requireThat(prerequisites(team, task), 'Resolve decisions and deliver dependencies first')
      requireThat(typeof action.commit === 'string' && sha.test(action.commit), 'A full Git SHA is required')
      task.checkpoint = bounded(action.evidence, 'Delivery evidence')
      task.commit = action.commit.toLowerCase()
      task.stage = 'delivered'
      task.reason = ''
      invalidate(team, true)
      message = `Human delivered ${task.id}`
      break
    }
    case 'checkpoint': {
      approved(team)
      const task = taskById(team, action.task)
      requireThat(!delivered(task), 'Delivery evidence is already recorded')
      const checkpoint = bounded(action.text, 'Checkpoint')
      if (checkpoint === task.checkpoint) return
      task.checkpoint = checkpoint
      message = `Recorded a checkpoint for ${task.id}`
      break
    }
    case 'steer': {
      approved(team)
      const task = taskById(team, action.task)
      requireThat(!expired(team, runtime), 'The milestone deadline has passed')
      const run = team.attempts.findLast((item) => item.task === task.id && active(item) && item.thread)
      requireThat(task.stage === 'running' && run && !pendingStop(run), 'The task has no steerable thread')
      const text = bounded(action.text, 'Steering message')
      const sent = await runtime.steer(run, text).then(
        () => true,
        () => false,
      )
      if (!sent) {
        await problem(team, runtime, 'Could not steer the thread')
        throw new Error('Could not steer the thread')
      }
      event(team, runtime, `Steered ${task.id}`, run.thread)
      await runtime.save(team)
      return
    }
    case 'ask': {
      const task = action.task === '' ? undefined : taskById(team, action.task)
      const question = bounded(action.text, 'Question', 4000)
      const previous = team.decisions.length
      addDecision(team, runtime, task?.id ?? '', question)
      if (team.decisions.length !== previous) {
        if (team.deadline) invalidate(team, false)
        await runtime.save(team)
      }
      return
    }
    case 'answer': {
      const decision = team.decisions.find((item) => item.id === action.decision)
      requireThat(decision && !decision.answer, 'No open decision with that ID')
      decision.answer = bounded(action.text, 'Answer')
      for (const task of team.tasks) {
        if (task.stage === 'blocked' && task.reason === decisionReason && !openDecision(team, task.id)) {
          resetTask(team, task, 'ready')
        }
      }
      if (team.deadline) invalidate(team, false)
      message = 'Answered a decision'
      break
    }
    case 'extend': {
      const minutes = count(action.minutes, 0, 10_080 - team.objective.minutes, 'Additional minutes')
      const attempts = count(action.attempts, 0, 1000 - team.objective.maxAttempts, 'Additional attempts')
      requireThat(minutes || attempts, 'An extension must increase a limit')
      await enforceDeadline(team, runtime)
      await stopRuns(team, runtime)
      team.objective.minutes += minutes
      team.objective.maxAttempts += attempts
      if (attempts && team.problem.startsWith('The attempt limit')) team.problem = ''
      if (team.deadline && minutes) team.deadline = Math.max(team.deadline, runtime.now()) + minutes * 60_000
      message = 'Extended milestone limits'
      break
    }
    case 'refresh': {
      const docs = await runtime.documents(team)
      if (JSON.stringify(docs) === JSON.stringify(team.documents)) return
      team.documents = docs
      if (team.deadline) invalidate(team, false)
      message = 'Refreshed milestone documents'
      break
    }
    case 'verify': {
      approved(team)
      requireThat(allDelivered(team) && !openDecision(team), 'Deliver all tasks and resolve decisions before verification')
      requireThat(!team.attempts.some((run) => run.role === 'verifier' && active(run)), 'Verification is already running')
      checkLaunch(team, runtime)
      await assemble(team, runtime)
      requireThat(team.candidate, integrationProblem)
      await launch(team, runtime, 'verifier', team.candidate, undefined, true)
      return
    }
    case 'brief':
      approved(team)
      requireThat(!openDecision(team, ''), 'Resolve the milestone decision before briefing')
      requireThat(!team.attempts.some((run) => run.role === 'manager' && active(run)), 'A briefing is already running')
      requireThat(
        !readyForReview(team) || team.delivery?.commit === team.candidate,
        'Deliver the verified candidate before briefing',
      )
      await launch(team, runtime, 'manager', team.candidate || team.base)
      return
    case 'reviewed':
      requireThat(
        readyForReview(team) && team.delivery?.commit === team.candidate && !openDecision(team),
        'Delivery, current evidence, and resolved decisions are required',
      )
      if (team.reviewed) return
      await checkDelivery(team, runtime)
      team.reviewed = runtime.now()
      message = 'Human reviewed the candidate'
      break
    case 'complete':
      requireThat(
        readyForReview(team) && team.delivery?.commit === team.candidate && team.reviewed && !openDecision(team),
        'Review current verification evidence and resolve decisions first',
      )
      requireThat(!team.attempts.some((run) => active(run) || unresolved(run)), 'Finish or stop active runs before completing')
      await checkDelivery(team, runtime)
      team.phase = 'complete'
      message = 'Human completed the milestone'
      break
    default:
      throw new Error('Unknown team action')
  }
  event(team, runtime, message)
  await runtime.save(team)
}
