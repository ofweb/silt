import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { before } from 'node:test'
import type { Launch, Observation, PlanTask, Runtime, Team } from '../src/teamContract.ts'

// Keep the state-machine tests independent of prompt wording and result encoding.
const context = `data:text/javascript,${encodeURIComponent(`
  export const prompt = (team, run) => JSON.stringify({ team, run });
  export const parseResult = (_role, text) => JSON.parse(text);
`)}`
const hooks = registerHooks({
  resolve(specifier, options, next) {
    if (specifier === './context.ts' && options.parentURL?.endsWith('/engine.ts')) {
      return { shortCircuit: true, url: context }
    }
    return next(specifier, options)
  },
})
let act: typeof import('./engine.ts').act
let step: typeof import('./engine.ts').step
before(async () => {
  try {
    const engine = await import('./engine.ts')
    act = engine.act
    step = engine.step
  } finally {
    hooks.deregister()
  }
})

const base = '1'.repeat(40)
const commit = '2'.repeat(40)
const firstCandidate = '3'.repeat(40)
const secondCandidate = '4'.repeat(40)
const spec = (id: string, depends: string[] = []): PlanTask => ({
  id,
  title: id,
  instructions: `Deliver ${id}`,
  machine: 'local',
  depends,
})

function fixture(maxAttempts = 20) {
  const team: Team & { delivery?: { branch: string; commit: string } } = {
    id: 'a'.repeat(32),
    repo: '/repo',
    clone: '/clone',
    rev: 0,
    phase: 'draft',
    base,
    objective: {
      outcome: 'Deliver the milestone',
      criteria: 'Checks pass',
      limits: 'Stay in scope',
      notes: '',
      agent: 'worker-agent',
      verifier: 'test-agent',
      preset: 'ask_before_commands',
      concurrency: 2,
      minutes: 5,
      maxAttempts,
    },
    candidate: '',
    started: 0,
    deadline: 0,
    reviewed: 0,
    plan: '',
    tasks: [],
    attempts: [],
    decisions: [],
    documents: [],
    events: [],
    verification: '',
    docsReview: '',
    briefing: '',
    problem: '',
  }
  const control = {
    now: 1000,
    candidate: firstCandidate,
    launchFails: false,
    stopFails: false,
    deliveryFails: false,
    launches: [] as Launch[],
    stops: [] as string[],
    integrated: [] as string[][],
    deliveries: [] as string[],
    steered: [] as string[],
    snapshots: [] as Team[],
  }
  const results = new Map<string, Observation>()
  const runtime: Runtime & { deliver(team: Team): Promise<string> } = {
    now: () => control.now,
    async save(value) {
      value.rev++
      control.snapshots.push(structuredClone(value))
    },
    async launch(request) {
      const saved = control.snapshots.at(-1)?.attempts.at(-1)
      assert.equal(saved?.id, request.id)
      assert.equal(saved.state, 'launching')
      assert.equal(saved.thread, '')
      control.launches.push(request)
      if (control.launchFails) throw new Error('hidden credential')
      return `thread-${request.id}`
    },
    async observe(run) {
      return results.get(run.thread) ?? { state: 'working', result: '', error: '' }
    },
    async steer(_run, text) {
      control.steered.push(text)
    },
    async stop(run) {
      control.stops.push(run.thread)
      if (control.stopFails) throw new Error('hidden credential')
    },
    async integrate(value) {
      control.integrated.push(value.tasks.filter((item) => item.stage === 'delivered').map((item) => item.commit))
      return control.candidate
    },
    async documents() {
      return [{ path: 'README.md', revision: base, text: 'Milestone context' }]
    },
    async deliver(value) {
      control.deliveries.push(value.candidate)
      if (control.deliveryFails) throw new Error('hidden credential')
      return 'silt/delivery'
    },
  }
  function result(payload: object, index = -1) {
    results.set(team.attempts.at(index)!.thread, { state: 'finished', result: JSON.stringify(payload), error: '' })
  }
  async function propose(plan: PlanTask[]) {
    await act(team, { type: 'plan' }, runtime)
    result({ summary: 'Proposed delivery plan', tasks: plan })
    await step(team, runtime)
    assert.equal(team.phase, 'proposed')
  }
  async function approve(plan: PlanTask[]) {
    await propose(plan)
    await act(team, { type: 'approve', tasks: plan }, runtime)
  }
  return { team, runtime, control, result, results, propose, approve }
}

const pass = { summary: 'Executed all acceptance checks successfully', passed: true, docsReview: 'Reviewed the README' }

test('requires editable human approval and integrates dependencies before dispatch', async () => {
  const { team, runtime, control, result, propose } = fixture()
  await propose([spec('source'), spec('dependent', ['source'])])
  assert.equal(control.launches[0].preset, 'plan')
  assert.equal(team.documents[0].path, 'README.md')
  await step(team, runtime)
  assert.equal(control.launches.length, 1)
  const rev = team.rev
  await assert.rejects(act(team, { type: 'approve', tasks: [spec('a', ['b']), spec('b', ['a'])] }, runtime), /cycle/)
  assert.equal(team.rev, rev)
  const input = { ...spec('source'), stage: 'verified', commit, checkpoint: 'fake', unexpected: true }
  await act(team, { type: 'approve', tasks: [input, spec('dependent', ['source'])] }, runtime)
  assert.equal(team.tasks[0].stage, 'ready')
  assert.equal(team.tasks[0].commit, '')
  assert.equal(Object.hasOwn(team.tasks[0], 'unexpected'), false)
  await step(team, runtime)
  assert.equal(control.launches[1].base, base)
  assert.equal(control.launches[1].preset, 'ask_before_commands')
  result({ summary: 'Source checks passed', commit })
  await step(team, runtime)
  assert.deepEqual(control.integrated, [[commit]])
  assert.equal(control.launches[2].base, firstCandidate)
  assert.equal(control.launches[2].role, 'worker')
  await assert.rejects(act(team, { type: 'retry', task: 'source' }, runtime), /dependent work/)
})

test('delivers once before briefing and requires human acknowledgement afterward', async () => {
  const { team, runtime, control, result, approve } = fixture()
  await approve([spec('a')])
  await act(team, { type: 'claim', task: 'a' }, runtime)
  await assert.rejects(act(team, { type: 'deliver', task: 'a', commit, evidence: ' ' }, runtime), /required/)
  await act(team, { type: 'deliver', task: 'a', commit, evidence: 'Human ran the acceptance checks' }, runtime)
  await step(team, runtime)
  assert.equal(control.launches.at(-1)?.role, 'verifier')
  assert.equal(control.launches.at(-1)?.agent, 'test-agent')
  await assert.rejects(act(team, { type: 'reviewed' }, runtime), /Delivery/)
  result(pass)
  control.deliveryFails = true
  await step(team, runtime)
  assert.match(team.problem, /delivery branch/)
  assert.equal(control.launches.at(-1)?.role, 'verifier')
  control.deliveryFails = false
  await step(team, runtime)
  assert.deepEqual(team.delivery, { branch: 'silt/delivery', commit: firstCandidate })
  assert.equal(control.launches.at(-1)?.role, 'manager')
  result({ summary: 'Milestone briefing' })
  await step(team, runtime)
  await step(structuredClone(team), runtime)
  assert.deepEqual(control.deliveries, [firstCandidate, firstCandidate])
  assert.equal(team.docsReview, pass.docsReview)
  await assert.rejects(act(team, { type: 'complete' }, runtime), /Review/)
  await act(team, { type: 'reviewed' }, runtime)
  await act(team, { type: 'complete' }, runtime)
  assert.equal(team.phase, 'complete')
})

test('runs two in-scope corrections based on integrated candidates and no third correction', async () => {
  const { team, runtime, control, result, approve } = fixture()
  await approve([spec('a')])
  await step(team, runtime)
  result({ summary: 'Implemented the change', commit })
  await step(team, runtime)
  const failure = { summary: 'Acceptance check failed', passed: false, docsReview: 'Update the README' }
  for (let pass = 0; pass < 2; pass++) {
    const prior = team.tasks.map(({ id }) => id)
    result(failure)
    await step(team, runtime)
    const correction = team.tasks.at(-1)!
    assert.deepEqual(correction.depends, prior)
    assert.match(correction.instructions, /Acceptance check failed/)
    assert.match(correction.instructions, /Update the README/)
    assert.equal(control.launches.at(-1)?.base, team.candidate)
    assert.equal(control.launches.at(-1)?.role, 'worker')
    control.candidate = pass === 0 ? secondCandidate : '5'.repeat(40)
    result({ summary: 'Worked through the failed checks', commit })
    await step(team, runtime)
    assert.equal(control.launches.at(-1)?.role, 'verifier')
    assert.equal(control.launches.at(-1)?.base, control.candidate)
  }
  result(failure)
  await step(team, runtime)
  await step(team, runtime)
  assert.equal(team.tasks.length, 3)
  assert.match(team.problem, /correction limit/)
  assert.deepEqual(control.deliveries, [])
})

test('a waiting run remains visible when paused and deadline stop is durable', async () => {
  const { team, runtime, control, results, approve } = fixture()
  await approve([spec('a')])
  await step(team, runtime)
  const run = team.attempts.at(-1)!
  results.set(run.thread, { state: 'waiting', result: '', error: 'Awaiting permission, credential SECRET' })
  await act(team, { type: 'pause' }, runtime)
  await step(team, runtime)
  assert.equal(run.state, 'waiting')
  assert.match(run.error, /permission/)
  assert.doesNotMatch(JSON.stringify(team), /SECRET/)
  await act(team, { type: 'steer', task: 'a', text: 'Work from the checkpoint' }, runtime)
  assert.deepEqual(control.steered, ['Work from the checkpoint'])
  control.now = team.deadline
  control.stopFails = true
  await step(team, runtime)
  assert.match(run.error, /Could not stop/)
  control.stopFails = false
  await step(team, runtime)
  assert.equal(run.state, 'cancelled')
  assert.equal(team.phase, 'paused')
  assert.equal(team.tasks[0].stage, 'blocked')
  assert.deepEqual(control.stops, [run.thread, run.thread])
})

test('a recovered reservation without a thread is never dispatched again', async () => {
  const { team, runtime, control, approve } = fixture()
  await approve([spec('a')])
  await step(team, runtime)
  const recovered = structuredClone(control.snapshots.findLast((snapshot) => snapshot.attempts.at(-1)?.state === 'launching')!)
  await step(recovered, runtime)
  assert.equal(recovered.phase, 'paused')
  assert.match(recovered.problem, /uncertain/)
  assert.equal(recovered.tasks[0].stage, 'blocked')
  await act(recovered, { type: 'resume' }, runtime)
  await step(recovered, runtime)
  assert.equal(control.launches.length, 2)
})

test('decisions gate only affected work and supersede any in-flight verification', async () => {
  const { team, runtime, control, result, approve } = fixture()
  await approve([spec('a'), spec('b')])
  await act(team, { type: 'ask', task: 'a', text: 'Which format?' }, runtime)
  await step(team, runtime)
  assert.equal(team.tasks[0].stage, 'ready')
  assert.equal(team.tasks[1].stage, 'running')
  result({ summary: 'Delivered b', commit })
  await step(team, runtime)
  await act(team, { type: 'answer', decision: team.decisions[0].id, text: 'Plain text' }, runtime)
  await step(team, runtime)
  result({ summary: 'Delivered a', commit })
  await step(team, runtime)
  const staleVerifier = team.attempts.at(-1)
  await act(team, { type: 'ask', task: 'a', text: 'Recheck the format?' }, runtime)
  result(pass)
  await step(team, runtime)
  assert.equal(team.verification, '')
  assert.deepEqual(control.deliveries, [])
  await act(team, { type: 'answer', decision: team.decisions.at(-1)!.id, text: 'Yes' }, runtime)
  await step(team, runtime)
  assert.notEqual(team.attempts.at(-1), staleVerifier)
  assert.equal(team.attempts.at(-1)?.role, 'verifier')
  result({ ...pass, docsReview: '' })
  await step(team, runtime)
  assert.deepEqual(control.deliveries, [])
  await assert.rejects(act(team, { type: 'reviewed' }, runtime), /evidence/)
})

test('the planner consumes attempt budget and exhausted scheduling does not churn saves', async () => {
  const { team, runtime, control, approve } = fixture(1)
  await approve([spec('a')])
  await step(team, runtime)
  assert.match(team.problem, /attempt limit/)
  const rev = team.rev
  await step(team, runtime)
  assert.equal(team.rev, rev)
  await act(team, { type: 'extend', attempts: 1, minutes: 0 }, runtime)
  await step(team, runtime)
  assert.equal(control.launches.at(-1)?.role, 'worker')
})
