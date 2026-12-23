import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { IncomingMessage, type ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { Action, Objective, Team, TeamView } from '../src/teamContract.ts'
import { createTeamService, daemonFrom, lockManager } from './service.ts'

const AUTHORITY = '127.0.0.1:5173'
const TOKEN = 'test-daemon-token-1049'
const repo = 'example.test/owner/project'
const clone = resolve('/projects/project')
const base = 'a'.repeat(40)
const objective: Objective = {
  outcome: 'A new testable milestone',
  criteria: 'Checks pass',
  limits: 'Keep the change local',
  notes: '',
  agent: 'worker',
  verifier: 'reviewer',
  preset: 'auto',
  concurrency: 2,
  minutes: 45,
  maxAttempts: 4,
}

type Service = Awaited<ReturnType<typeof createTeamService>>
type Dependencies = Parameters<typeof createTeamService>[1]

async function directory(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'silt-team-service-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function setup(t: TestContext, overrides: Partial<Dependencies> = {}) {
  const dir = await directory(t)
  const reports: string[] = []
  const projects = [{ repo, clone }]
  const dependencies: Dependencies = {
    token: TOKEN,
    projects: async () => projects,
    agents: async () => ['worker', 'reviewer'],
    machines: () => ['local', 'configured'],
    head: async (path) => {
      assert.equal(path, clone)
      return base
    },
    runtime: () => ({
      launch: async () => assert.fail('Unexpected launch'),
      observe: async () => assert.fail('Unexpected observe'),
      steer: async () => assert.fail('Unexpected steer'),
      stop: async () => assert.fail('Unexpected stop'),
      documents: async () => [],
      integrate: async () => base,
      deliver: async () => base,
      verifyDelivery: async () => {},
    }),
    act: async () => {},
    step: async () => {},
    now: () => 123,
    report: (message) => reports.push(message),
    ...overrides,
  }
  return { dir, reports, projects, dependencies, service: await createTeamService(dir, dependencies) }
}

async function request(
  service: Service,
  options: { method?: string; url?: string; headers?: Record<string, string>; json?: unknown; raw?: Buffer | string } = {},
) {
  const method = options.method ?? 'GET'
  const headers = {
    Host: AUTHORITY,
    Authorization: `Bearer ${TOKEN}`,
    'X-Silt-Request': '1',
    ...(method === 'POST' ? { Origin: `http://${AUTHORITY}`, 'Content-Type': 'application/json' } : {}),
    ...options.headers,
  }
  const socket = new Socket()
  const req = new IncomingMessage(socket)
  req.method = method
  req.url = options.url ?? (method === 'GET' ? `/team?repo=${encodeURIComponent(repo)}` : '/team')
  const entries = Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value] as const)
  req.headers = Object.fromEntries(entries)
  Object.defineProperty(req, 'headersDistinct', {
    value: Object.fromEntries(entries.map(([name, value]) => [name, [value]])),
  })
  if (options.raw !== undefined) req.push(Buffer.from(options.raw))
  else if (options.json !== undefined) req.push(Buffer.from(JSON.stringify(options.json)))
  req.push(null)
  const response = { status: 0, json: undefined as unknown }
  const res = {
    setHeader() {},
    writeHead(status: number) {
      response.status = status
    },
    end(payload: string) {
      response.json = JSON.parse(payload)
    },
  } as unknown as ServerResponse
  try {
    await service.respond(req, res, AUTHORITY)
    return response
  } finally {
    socket.destroy()
  }
}

function post(service: Service, rev: number, action: Action) {
  return request(service, { method: 'POST', json: { repo, rev, action } })
}

async function initialSave(service: Service) {
  const response = await post(service, 0, { type: 'save', objective })
  assert.equal(response.status, 200)
  const team = (response.json as TeamView).team
  assert.ok(team)
  return team
}

test('requires a loopback Host, matching Origin on POST, Bearer token and Silt header', async (t) => {
  const { service } = await setup(t)
  const cases: [Record<string, string>, number][] = [
    [{ Host: 'looks-local.example:5173' }, 403],
    [{ Origin: 'http://127.0.0.1:5174' }, 403],
    [{ Origin: 'http://localhost:5173' }, 403],
    [{ Origin: '' }, 403],
    [{ Authorization: '' }, 401],
    [{ Authorization: 'Bearer made-up-token' }, 401],
    [{ 'X-Silt-Request': '' }, 403],
  ]
  for (const [headers, status] of cases) {
    const response = await request(service, {
      method: 'POST',
      headers,
      json: { repo, rev: 0, action: { type: 'save', objective } },
    })
    assert.equal(response.status, status)
    assert.equal(typeof (response.json as { error: unknown }).error, 'string')
  }
  assert.equal((await request(service, { headers: { Authorization: '' }, url: `/team?repo=${repo}&token=${TOKEN}` })).status, 401)
  assert.deepEqual(await request(service), {
    status: 200,
    json: { team: null, machines: ['local', 'configured'], now: 123 },
  })
})

test('validates actions, clone authority, known agents, machines and caps before act', async (t) => {
  const handled: Action[] = []
  const { service } = await setup(t, {
    act: async (_team, action) => {
      handled.push(action)
    },
  })
  const cases: [unknown, number][] = [
    [{ type: 'shell', command: 'arbitrary' }, 400],
    [{ type: 'plan', clone: '/other', id: 'foreign', phase: 'running' }, 400],
    [{ type: 'save', objective: { ...objective, concurrency: 9 } }, 400],
    [{ type: 'save', objective: { ...objective, minutes: 1441 } }, 400],
    [{ type: 'save', objective: { ...objective, maxAttempts: 101 } }, 400],
    [{ type: 'save', objective: { ...objective, criteria: ' ' } }, 400],
    [{ type: 'save', objective: { ...objective, limits: '' } }, 400],
    [{ type: 'save', objective: { ...objective, agent: 'unknown' } }, 400],
    [{ type: 'save', objective: { ...objective, notes: TOKEN } }, 400],
    [{ type: 'extend', minutes: 0, attempts: 0 }, 400],
    [{ type: 'deliver', task: 'safe', commit: 'deadbeef', evidence: '' }, 400],
    [{ type: 'retry', task: '../escape' }, 400],
    [{ type: 'approve', tasks: [{ id: 'safe', title: 'T', instructions: 'I', depends: [], machine: 'unknown' }] }, 400],
  ]
  const team = await initialSave(service)
  for (const [action, status] of cases) {
    const response = await request(service, { method: 'POST', json: { repo, rev: team.rev, action } })
    assert.equal(response.status, status, JSON.stringify(action).replaceAll(TOKEN, '[redacted]'))
  }
  assert.equal((await request(service, { url: '/team?repo=unregistered' })).status, 404)
  assert.equal((await request(service, { method: 'POST', raw: '{' })).status, 400)
  assert.equal((await request(service, { method: 'POST', raw: Buffer.alloc(260 * 1024) })).status, 413)
  assert.equal((await request(service, { method: 'POST', headers: { 'Content-Type': 'text/plain' } })).status, 415)
  assert.deepEqual(handled, [])
  assert.equal((await post(service, team.rev, { type: 'extend', minutes: 0, attempts: 1 })).status, 200)
  assert.equal((await post(service, team.rev, { type: 'extend', minutes: 7, attempts: 0 })).status, 200)
  assert.equal(handled.length, 2)
  assert.equal(await request(service).then(({ json }) => (json as TeamView).team?.rev), team.rev)
})

test('accepts abandon only with a full lowercase attempt ID', async (t) => {
  const handled: Action[] = []
  const { service } = await setup(t, {
    act: async (_team, action) => {
      handled.push(action)
    },
  })
  const { rev } = await initialSave(service)
  const attempt = '0123456789abcdef'.repeat(2)
  for (const action of [
    { type: 'abandon' },
    { type: 'abandon', attempt: 32 },
    { type: 'abandon', attempt: attempt.slice(1) },
    { type: 'abandon', attempt: attempt.toUpperCase() },
    { type: 'abandon', attempt: attempt + '\n' },
    { type: 'abandon', attempt, task: 'other' },
  ]) {
    assert.equal((await request(service, { method: 'POST', json: { repo, rev, action } })).status, 400)
  }
  assert.deepEqual(handled, [])
  const valid = { type: 'abandon', attempt } as const
  assert.equal((await post(service, rev, valid)).status, 200)
  assert.deepEqual(handled, [valid])
})

test('approval allows remote root tasks and requires their dependents to run locally', async (t) => {
  const handled: Action[] = []
  const { service } = await setup(t, {
    act: async (_team, action) => {
      handled.push(action)
    },
  })
  const { rev } = await initialSave(service)
  const root = { id: 'root', title: 'Root task', instructions: 'Make the change', depends: [], machine: 'configured' }
  const followup = {
    id: 'followup',
    title: 'Follow-up',
    instructions: 'Build on the change',
    depends: ['root'],
    machine: 'configured',
  }
  const rejected = await post(service, rev, { type: 'approve', tasks: [root, followup] })
  assert.deepEqual(rejected, {
    status: 400,
    json: { error: 'Tasks with dependencies must run on the local machine' },
  })
  assert.deepEqual(handled, [])
  const valid: Action = { type: 'approve', tasks: [root, { ...followup, machine: 'local' }] }
  assert.equal((await post(service, rev, valid)).status, 200)
  assert.deepEqual(handled, [valid])
})

test('persists revisions atomically, redacts the token and archives completed milestones', async (t) => {
  const { service, dir } = await setup(t, {
    act: async (team, action, runtime) => {
      if (action.type === 'complete') {
        team.phase = 'complete'
        team.events.push({ at: runtime.now(), text: `Finished ${TOKEN}` })
        await runtime.save(team)
      }
    },
  })
  const first = await initialSave(service)
  assert.equal(first.rev, 1)
  assert.equal(first.phase, 'draft')
  assert.equal(first.base, base)
  assert.equal(first.clone, clone)
  assert.match(first.id, /^[0-9a-f]{32}$/)
  assert.equal((await post(service, 0, { type: 'plan' })).status, 409)
  const finished = await post(service, first.rev, { type: 'complete' })
  assert.equal((finished.json as TeamView).team?.rev, 2)
  assert.equal((finished.json as TeamView).team?.events[0].text, 'Finished [redacted]')
  const replacement = await post(service, 2, { type: 'save', objective })
  assert.equal(replacement.status, 200)
  const next = (replacement.json as TeamView).team
  assert.notEqual(next?.id, first.id)
  assert.equal(next?.rev, 3)
  assert.equal(next?.phase, 'draft')
  const archive = await readFile(join(dir, 'archive', first.id + '.json'), 'utf8')
  assert.equal(JSON.parse(archive).phase, 'complete')
  assert.ok(!archive.includes(TOKEN))
  const files = (await readdir(dir)).filter((name) => name !== 'archive')
  assert.equal(files.length, 1)
  if (process.platform !== 'win32') {
    assert.equal((await stat(dir)).mode & 0o777, 0o700)
    assert.equal((await stat(join(dir, files[0]))).mode & 0o777, 0o600)
  }
})

test('recovers saved milestones with a fresh daemon token and skips a changed clone', async (t) => {
  const steps: Team[] = []
  const { dir, service, projects, dependencies, reports } = await setup(t, {
    step: async (team) => {
      steps.push(team)
      team.plan = 'Updated by a scheduled tick'
    },
  })
  const first = await initialSave(service)
  const newToken = 'fresh-daemon-token-2049'
  const restarted = await createTeamService(dir, { ...dependencies, token: newToken })
  assert.equal((await request(restarted)).status, 401)
  projects[0].clone = resolve('/projects/replacement')
  await restarted.tick()
  assert.equal(steps.length, 0)
  assert.equal(reports.length, 1)
  assert.equal((await request(restarted, { headers: { Authorization: `Bearer ${newToken}` } })).status, 404)
  projects[0].clone = clone
  await restarted.tick()
  const response = await request(restarted, { headers: { Authorization: `Bearer ${newToken}` } })
  assert.equal(response.status, 200)
  assert.equal(steps.length, 1)
  const recovered = (response.json as TeamView).team
  assert.equal(recovered?.id, first.id)
  assert.equal(recovered?.plan, 'Updated by a scheduled tick')
  assert.equal(recovered?.rev, 2)
})

test('serializes competing writes and ticks for the same repo', async (t) => {
  let entered!: () => void
  let release!: () => void
  const actionEntered = new Promise<void>((done) => {
    entered = done
  })
  const actionRelease = new Promise<void>((done) => {
    release = done
  })
  const seen: string[] = []
  const { service } = await setup(t, {
    act: async (team) => {
      seen.push('act')
      entered()
      await actionRelease
      team.plan = 'Human request'
    },
    step: async (team) => {
      seen.push(team.plan)
    },
  })
  const team = await initialSave(service)
  const first = post(service, team.rev, { type: 'plan' })
  await actionEntered
  const competing = post(service, team.rev, { type: 'pause' })
  const scheduled = service.tick()
  const duplicateTick = service.tick()
  assert.deepEqual(seen, ['act'])
  release()
  const [accepted, conflict] = await Promise.all([first, competing, scheduled, duplicateTick])
  assert.equal(accepted.status, 200)
  assert.equal(conflict.status, 409)
  assert.deepEqual(seen, ['act', 'Human request'])
})

test('holds one manager lock and can reacquire it after close', async (t) => {
  const dir = await directory(t)
  const release = await lockManager(dir)
  try {
    await assert.rejects(() => lockManager(dir), /locked/)
  } finally {
    release()
  }
  const releaseAgain = await lockManager(dir)
  releaseAgain()
})

test('extracts the daemon origin and only accepts a local token URL', () => {
  assert.deepEqual(daemonFrom(`http://127.0.0.1:41625/?project=ignored#token=${TOKEN}\n`), {
    origin: 'http://127.0.0.1:41625',
    token: TOKEN,
  })
  for (const invalid of [
    `http://remote.example:41625/#token=${TOKEN}`,
    `http://user@127.0.0.1:41625/#token=${TOKEN}`,
    'http://127.0.0.1:41625/#code=not-a-token',
    `http://127.0.0.1:41625/#token=${TOKEN}&token=${TOKEN}`,
  ]) {
    assert.throws(() => daemonFrom(invalid), /local daemon URL/)
  }
})
