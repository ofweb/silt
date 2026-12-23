import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import type { Attempt, Launch } from '../src/teamContract.ts'
import { makeAdapter } from './adapter.ts'

const origin = 'http://127.0.0.1:12345'
const thread = '1'.repeat(32)
const base = '2'.repeat(40)
const started = Date.now()
const attempt: Attempt = {
  id: '3'.repeat(32),
  role: 'planner',
  task: '',
  machine: 'local',
  agent: 'codex',
  thread,
  base,
  started,
  updated: started,
  state: 'working',
  result: '',
  error: '',
}
const launch: Launch = {
  id: attempt.id,
  role: attempt.role,
  machine: attempt.machine,
  agent: attempt.agent,
  clone: '/project',
  base,
  prompt: 'Prepare a plan',
  title: 'Plan task delivery',
  origin: '4'.repeat(32),
  preset: 'auto',
}
const path = `/api/threads/${thread}`

function mockDaemon(t: TestContext, reply: (path: string, init: RequestInit) => Response) {
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(url.origin, origin)
    const headers = new Headers(init.headers)
    assert.equal(headers.get('authorization'), 'Bearer mock-daemon-token')
    assert.equal(headers.get('x-silt-request'), '1')
    assert.equal(init.redirect, 'error')
    assert.ok(init.signal instanceof AbortSignal)
    const endpoint = url.pathname + url.search
    calls.push(endpoint)
    return reply(endpoint, init)
  })
  return calls
}

function entry(kind: string, text: string, extra: object = {}) {
  return { kind, text, thread, time_ms: started, origin: 'own', ...extra }
}

function mockObservation(t: TestContext, replies: ReturnType<typeof entry>[], agent: object = { state: 'idle' }) {
  return mockDaemon(t, (endpoint) => {
    if (endpoint === `${path}/live`) return Response.json({ agent, deltas: 42 })
    if (endpoint === `${path}/history?limit=0`) return Response.json({ thread, total: replies.length, entries: [] })
    assert.equal(endpoint, `${path}/history?offset=0&limit=64&whole=true`)
    return Response.json({ thread, total: replies.length, entries: replies })
  })
}

test('starts a new isolated thread with a full base and labels and preserves role presets', async (t) => {
  const bodies: unknown[] = []
  const calls = mockDaemon(t, (endpoint, init) => {
    assert.equal(endpoint, '/api/agents/start')
    assert.equal(init.method, 'POST')
    assert.equal(new Headers(init.headers).get('content-type'), 'application/json')
    bodies.push(JSON.parse(String(init.body)))
    return Response.json(thread)
  })
  const adapter = makeAdapter(origin, 'mock-daemon-token', launch.clone)
  assert.equal(await adapter.launch(launch), thread)
  assert.equal(await adapter.launch({ ...launch, role: 'worker', preset: 'ask_before_commands', base: '2'.repeat(64) }), thread)
  assert.deepEqual(bodies, [
    {
      agent: launch.agent,
      clone: launch.clone,
      base,
      here: false,
      prompt: launch.prompt,
      title: launch.title,
      plan: true,
      preset: 'plan',
      labels: [
        ['origin', launch.origin],
        ['role', 'planner'],
        ['attempt', launch.id],
      ],
    },
    {
      agent: launch.agent,
      clone: launch.clone,
      base: '2'.repeat(64),
      here: false,
      prompt: launch.prompt,
      title: launch.title,
      plan: false,
      preset: 'ask_before_commands',
      labels: [
        ['origin', launch.origin],
        ['role', 'worker'],
        ['attempt', launch.id],
      ],
    },
  ])
  await assert.rejects(adapter.launch({ ...launch, base: 'HEAD' }), /full base/)
  await assert.rejects(adapter.launch({ ...launch, machine: 'other' }), /local clone/)
  assert.equal(calls.length, 2)
})

test('rejects unsafe IDs and does not expose a failed daemon response body', async (t) => {
  const calls = mockDaemon(t, (_endpoint, init) =>
    init.body ? Response.json('../../unsafe') : Response.json({ error: 'private daemon diagnostics' }, { status: 401 }),
  )
  const adapter = makeAdapter(origin, 'mock-daemon-token', launch.clone)
  await assert.rejects(adapter.launch(launch), /full thread ID/)
  await assert.rejects(adapter.observe({ ...attempt, thread: '../../unsafe' }), /full thread ID/)
  await assert.rejects(adapter.observe({ ...attempt, thread: `${thread.slice(1)}\n` }), /full thread ID/)
  await assert.rejects(adapter.stop(attempt), { message: `Silt rejected POST ${path}/agent/stop (HTTP 401)` })
  assert.deepEqual(calls, ['/api/agents/start', `${path}/agent/stop`])
})

test('steers and stops through the existing Silt thread', async (t) => {
  const bodies: unknown[] = []
  const calls = mockDaemon(t, (_endpoint, init) => {
    assert.equal(init.method, 'POST')
    bodies.push(init.body ? JSON.parse(String(init.body)) : undefined)
    return Response.json('sent')
  })
  const adapter = makeAdapter(origin, 'mock-daemon-token', launch.clone)
  await adapter.steer(attempt, 'Please clarify')
  await adapter.stop(attempt)
  assert.deepEqual(calls, [`${path}/agent/steer`, `${path}/agent/stop`])
  assert.deepEqual(bodies, [{ text: 'Please clarify' }, undefined])
})

test('keeps initial idle and stale replies working', async (t) => {
  mockObservation(t, [
    entry('assistant', 'A previous reply', { time_ms: started - 1 }),
    entry('assistant', 'A rewound reply', { rewound: true }),
    entry('assistant', 'Another turn’s reply'),
    entry('user', 'New prompt'),
    entry('tool_result', 'Raw output'),
    entry('assistant', 'Inherited reply', { origin: 'inherited' }),
    entry('assistant', 'Subagent reply', { side: 'sub' }),
  ])
  const adapter = makeAdapter(origin, 'mock-daemon-token', launch.clone)
  assert.deepEqual(await adapter.observe(attempt), { state: 'working', result: '', error: '' })
})

test('finishes a planner awaiting input with only its final assistant text', async (t) => {
  const final = '{"summary":"Plan ready","tasks":[]}'
  mockObservation(t, [entry('user', 'Prompt'), entry('assistant', final), entry('tool_result', 'Raw output')], {
    state: 'awaiting_input',
  })
  const adapter = makeAdapter(origin, 'mock-daemon-token', launch.clone)
  assert.deepEqual(await adapter.observe(attempt), { state: 'finished', result: final, error: '' })
})

test('reports permissions and agent failure without reading transcripts', async (t) => {
  let state = 'awaiting_permission'
  const calls = mockDaemon(t, () => Response.json({ agent: { state, error: 'private diagnostics' }, deltas: 1 }))
  const adapter = makeAdapter(origin, 'mock-daemon-token', launch.clone)
  assert.deepEqual(await adapter.observe(attempt), { state: 'waiting', result: '', error: 'Waiting for permission in Silt' })
  state = 'stopped'
  assert.deepEqual(await adapter.observe(attempt), { state: 'failed', result: '', error: 'The Silt agent stopped' })
  assert.deepEqual(calls, [`${path}/live`, `${path}/live`])
})

test('does not finish when live state advances during the history read', async (t) => {
  let deltas = 0
  mockDaemon(t, (endpoint) => {
    if (endpoint === `${path}/live`) return Response.json({ deltas: deltas++, agent: { state: 'idle' } })
    return Response.json({ thread, total: 1, entries: [entry('assistant', '{"summary":"Old reply"}')] })
  })
  const adapter = makeAdapter(origin, 'mock-daemon-token', launch.clone)
  assert.deepEqual(await adapter.observe(attempt), { state: 'working', result: '', error: '' })
})

test('caps the final assistant result', async (t) => {
  mockObservation(t, [entry('assistant', 'x'.repeat(32_001))])
  const reply = await makeAdapter(origin, 'mock-daemon-token', launch.clone).observe(attempt)
  assert.equal(reply.state, 'failed')
  assert.equal(reply.result, '')
})

test('returns a finished worker question without requiring a checkout or commit', async (t) => {
  const final = '{"summary":"Blocked","question":"Which format should I use?"}'
  mockObservation(t, [entry('assistant', final)])
  const adapter = makeAdapter(origin, 'mock-daemon-token', launch.clone)
  assert.deepEqual(await adapter.observe({ ...attempt, role: 'worker' }), { state: 'finished', result: final, error: '' })
})

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'user.email=team@example.test', '-c', 'user.name=Team Test', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

async function checkouts(t: TestContext) {
  const clone = await realpath(await mkdtemp(join(tmpdir(), 'silt team ')))
  t.after(() => rm(clone, { recursive: true, force: true }))
  git(clone, 'init', '-q')
  await writeFile(join(clone, 'fixture'), 'base\n')
  git(clone, 'add', 'fixture')
  git(clone, 'commit', '-qm', 'base')
  const base = git(clone, 'rev-parse', 'HEAD')
  const isolated = await placeCheckout(clone, base, thread)
  await writeFile(join(isolated, 'fixture'), 'worker change\n')
  git(isolated, 'commit', '-qam', 'worker')
  return { clone, isolated, base, commit: git(isolated, 'rev-parse', 'HEAD') }
}

async function placeCheckout(clone: string, base: string, id: string) {
  const isolated = join(clone, '.silt', 'checkouts', id)
  const isolatedGit = join(clone, '.git', 'silt', 'clones', `${id}.git`)
  await mkdir(isolated, { recursive: true })
  await mkdir(join(isolatedGit, '..'), { recursive: true })
  git(isolated, 'init', '-q', '--separate-git-dir', isolatedGit)
  await writeFile(join(isolatedGit, 'objects', 'info', 'alternates'), `${join(clone, '.git', 'objects')}\n`)
  git(isolated, 'checkout', '-q', '--detach', base)
  return isolated
}

test('imports only the worker HEAD object from a full Silt checkout path', async (t) => {
  const checkout = await checkouts(t)
  const final = `The work is ready.\n\n\`\`\`json\n{"summary":"Delivered","commit":"${checkout.commit}"}\n\`\`\``
  mockObservation(t, [entry('assistant', final)])
  const { clone, base, commit } = checkout
  const refs = git(clone, 'show-ref')
  await writeFile(join(clone, '.git', 'FETCH_HEAD'), 'keep this\n')
  assert.throws(() => git(clone, 'cat-file', '-e', commit))
  const adapter = makeAdapter(origin, 'mock-daemon-token', clone)
  const savedGitDir = process.env.GIT_DIR
  process.env.GIT_DIR = '/should-not-be-inherited'
  let reply
  try {
    reply = await adapter.observe({ ...attempt, role: 'worker', base })
  } finally {
    if (savedGitDir === undefined) delete process.env.GIT_DIR
    else process.env.GIT_DIR = savedGitDir
  }
  assert.deepEqual(reply, { state: 'finished', result: final, error: '' })
  assert.equal(git(clone, 'cat-file', '-t', commit), 'commit')
  assert.equal(git(clone, 'show-ref'), refs)
  assert.equal(git(clone, 'status', '--porcelain', '--untracked-files=no'), '')
  assert.equal(await readFile(join(clone, '.git', 'FETCH_HEAD'), 'utf8'), 'keep this\n')
  assert.equal(await readFile(join(clone, 'fixture'), 'utf8'), 'base\n')
})

test('rejects a worker’s claim of a different commit and a HEAD outside its assigned base', async (t) => {
  const { clone, isolated, base, commit } = await checkouts(t)
  let claim = base
  mockDaemon(t, (endpoint) => {
    if (endpoint === `${path}/live`) return Response.json({ agent: { state: 'idle' }, deltas: 42 })
    return Response.json({ thread, total: 1, entries: [entry('assistant', JSON.stringify({ commit: claim }))] })
  })
  const adapter = makeAdapter(origin, 'mock-daemon-token', clone)
  const run = { ...attempt, role: 'worker' as const, base }
  assert.equal((await adapter.observe(run)).state, 'failed')
  assert.throws(() => git(clone, 'cat-file', '-e', commit))
  git(isolated, 'checkout', '-q', '--orphan', 'unrelated')
  git(isolated, 'commit', '-qm', 'unrelated')
  claim = git(isolated, 'rev-parse', 'HEAD')
  assert.equal((await adapter.observe(run)).state, 'failed')
  assert.throws(() => git(clone, 'cat-file', '-e', claim))
  await rm(isolated, { recursive: true })
  await symlink(clone, isolated, 'dir')
  assert.equal((await adapter.observe(run)).state, 'failed')
})

test('requires a clean verifier checkout at the assigned candidate and allows ignored build files', async (t) => {
  const { clone, isolated, base } = await checkouts(t)
  const final = '{"summary":"Tests passed","passed":true}'
  mockObservation(t, [entry('assistant', final)])
  const adapter = makeAdapter(origin, 'mock-daemon-token', clone)
  const run = { ...attempt, role: 'verifier' as const, base }
  assert.deepEqual(await adapter.observe(run), {
    state: 'failed',
    result: '',
    error: 'The verifier checkout HEAD differs from the candidate',
  })

  git(isolated, 'checkout', '-q', '--detach', base)
  const gitDir = git(isolated, 'rev-parse', '--absolute-git-dir')
  await writeFile(join(gitDir, 'info', 'exclude'), 'build.log\n')
  await writeFile(join(isolated, 'build.log'), 'ignored build output\n')
  assert.deepEqual(await adapter.observe(run), { state: 'finished', result: final, error: '' })

  const dirty = { state: 'failed', result: '', error: 'The verifier checkout has uncommitted changes' }
  await writeFile(join(isolated, 'fixture'), 'modified tracked file\n')
  assert.deepEqual(await adapter.observe(run), dirty)
  git(isolated, 'add', 'fixture')
  assert.deepEqual(await adapter.observe(run), dirty)
  git(isolated, 'restore', '--staged', '--worktree', 'fixture')
  await writeFile(join(isolated, 'new-test'), 'untracked file\n')
  assert.deepEqual(await adapter.observe(run), dirty)
})

test('a verifier cannot finish from a missing checkout, nested directory or symlink', async (t) => {
  const { clone, isolated, base } = await checkouts(t)
  mockObservation(t, [entry('assistant', '{"summary":"Tests passed","passed":true}')])
  const adapter = makeAdapter(origin, 'mock-daemon-token', clone)
  const run = { ...attempt, role: 'verifier' as const, base }
  const failed = { state: 'failed', result: '', error: 'Could not inspect the isolated verifier checkout' }
  await rm(isolated, { recursive: true })
  assert.deepEqual(await adapter.observe(run), failed)
  await mkdir(isolated)
  assert.deepEqual(await adapter.observe(run), failed)
  await rm(isolated, { recursive: true })
  await symlink(clone, isolated, 'dir')
  assert.deepEqual(await adapter.observe(run), failed)
})

test('recovers a unique local checkout by exact attempt label without starting a thread', async (t) => {
  const { clone, base } = await checkouts(t)
  const otherClone = await checkouts(t)
  const other = 'a'.repeat(32)
  const unmatched = 'b'.repeat(32)
  await placeCheckout(otherClone.clone, otherClone.base, other)
  await placeCheckout(clone, base, unmatched)
  const reply = (id: string, label: string) => ({ id, repo: 'same-project', location: 'here', labels: { attempt: label } })
  const rows = [reply(other, attempt.id), reply(unmatched, `${attempt.id}0`), reply('../../unsafe', attempt.id)]
  const calls = mockDaemon(t, (endpoint, init) => {
    assert.equal(endpoint, '/api/threads')
    assert.equal(init.method, 'GET')
    return Response.json(rows)
  })
  const adapter = makeAdapter(origin, 'mock-daemon-token', clone)
  const run = { ...attempt, thread: '', state: 'launching' as const }
  assert.equal(await adapter.recover(run), null)
  rows.push(reply(thread, attempt.id))
  assert.equal(await adapter.recover(run), thread)
  rows.push(reply(unmatched, attempt.id))
  assert.equal(await adapter.recover(run), null)
  assert.equal(await adapter.recover({ ...run, machine: 'other' }), null)
  assert.deepEqual(calls, ['/api/threads', '/api/threads', '/api/threads'])
})
