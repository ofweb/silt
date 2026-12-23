import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Attempt, Launch } from '../src/teamContract.ts'
import { machines, makeRemoteAdapter, parseRemoteConfig, RemoteConnectionError, type RemoteTransport } from './remote.ts'

const thread = '1'.repeat(32)
const base = '2'.repeat(40)
const commit = '3'.repeat(40)
const attempt = '4'.repeat(32)
const path = "/srv/clone's team"
const local = '/trusted/local'
const machine = 'buildbox'
const result = JSON.stringify({ summary: 'Done', commit })
const config = parseRemoteConfig(JSON.stringify({ project: { [machine]: path } })).get('project')!
const launch: Launch = {
  id: attempt,
  role: 'worker',
  machine,
  clone: '/unused',
  agent: 'codex',
  base,
  prompt: "text; '$(anything)'",
  preset: 'ask_before_commands',
  title: "-a 'title'",
  origin: 'aa',
}
const run: Attempt = {
  id: attempt,
  role: 'worker',
  task: 'task',
  machine,
  agent: 'codex',
  thread,
  base,
  started: 0,
  updated: 0,
  state: 'working',
  result: '',
  error: '',
}
const pending = { ...run, thread: '', state: 'launching' } satisfies Attempt
const logged = {
  id: thread,
  location: 'here',
  forked_from: null,
  labels: { attempt, role: 'worker', origin: launch.origin },
}

function fixture() {
  const calls: { kind: 'ssh' | 'git'; args: string[]; input?: string; ssh?: boolean }[] = []
  const state = {
    status: 'idle',
    queued: 0,
    waiting: false,
    reject: '',
    recorded: commit,
    getUrl: '',
    disconnect: '',
    listing: JSON.stringify([logged]),
    result,
  }
  const io: RemoteTransport = {
    async ssh(alias, cmd, input) {
      calls.push({ kind: 'ssh', args: [alias, cmd], input })
      if (state.disconnect && cmd.includes(state.disconnect)) throw new RemoteConnectionError()
      if (state.reject && cmd.includes(state.reject)) throw new Error('private command output')
      if (cmd.includes('silt log --label')) return state.listing
      if (cmd.includes("'status'")) {
        return JSON.stringify({ thread, state: state.status, queued: state.queued, waiting_on_owner: state.waiting })
      }
      if (cmd.includes("'new'")) return thread + '\n'
      if (cmd.includes("'history?tail=60&whole=true'")) {
        return JSON.stringify({
          thread,
          entries: [
            { thread, kind: 'assistant', origin: 'own', rewound: false, text: state.result },
            { thread, kind: 'tool_result', origin: 'own', rewound: false, text: 'do not read' },
            { thread, kind: 'assistant', origin: 'upstream', rewound: false, text: 'do not read' },
          ],
        })
      }
      if (cmd.includes("'commits'")) return JSON.stringify([{ commit: state.recorded, member: null }])
      return ''
    },
    async git(clone, args, ssh) {
      calls.push({ kind: 'git', args: [clone, ...args], ssh })
      if (state.reject && args.includes(state.reject)) throw new Error('private Git output')
      if (args[0] === 'ls-remote') return state.getUrl || args.at(-1)!
      if (args[0] === 'rev-parse') return commit
      return ''
    },
  }
  return { adapter: makeRemoteAdapter(config, local, io, async (text) => JSON.parse(text).commit), calls, state }
}

test('reads only a user config file and selects machines by exact repository key', (t) => {
  const old = process.env.XDG_CONFIG_HOME
  const root = mkdtempSync(join(tmpdir(), 'silt-team-config-'))
  process.env.XDG_CONFIG_HOME = root
  t.after(() => {
    if (old === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = old
    rmSync(root, { recursive: true, force: true })
  })
  assert.deepEqual(machines('project'), ['local'])
  mkdirSync(join(root, 'silt'))
  const file = join(root, 'silt', 'team-remotes.json')
  writeFileSync(file, JSON.stringify({ project: { [machine]: path }, different: { laptop: '/srv/project' } }), { mode: 0o600 })
  assert.deepEqual(machines('project'), ['local', machine])
  assert.deepEqual(machines('__proto__'), ['local'])
  rmSync(file)
  symlinkSync(join(root, 'elsewhere.json'), file)
  assert.throws(() => machines('project'), /Invalid Silt team SSH configuration/)
})

test('rejects unsafe aliases, remote paths and config shapes', () => {
  for (const [alias, clone] of [
    ['-F', '/srv/repo'],
    ['local', '/srv/repo'],
    ['user@box', '/srv/repo'],
    ['box:22', '/srv/repo'],
    ['host', 'relative'],
    ['host', '/srv/../repo'],
    ['host', '/srv/repo\n'],
    ['host', '//srv/repo'],
    ['host', { path: '/srv/repo' }],
  ]) {
    assert.throws(() => parseRemoteConfig(JSON.stringify({ project: { [String(alias)]: clone } })))
  }
  for (const value of ['null', '[]', '{"project":[]}', '{"project":"anything"}']) {
    assert.throws(() => parseRemoteConfig(value))
  }
})

test('launch validates the exact base and quotes arguments while supplying the prompt over stdin', async () => {
  const { adapter, calls } = fixture()
  assert.equal(await adapter.launch(launch), thread)
  assert.equal(calls.length, 2)
  assert.match(calls[0].args[1], /rev-parse --verify/)
  assert.ok(calls[0].args[1].endsWith(`'${base}'`))
  const cmd = calls[1].args[1]
  assert.ok(cmd.includes("'--clone' '/srv/clone'\\''s team'"))
  assert.ok(cmd.includes("'--title=-a '\\''title'\\'''"))
  assert.ok(cmd.includes("'--agent' 'codex'"))
  assert.ok(cmd.includes(`'--base' '${base}' '--isolated' '--preset' 'ask'`))
  assert.ok(cmd.includes(`'--label' 'origin=aa' '--label' 'role=worker' '--label' 'attempt=${attempt}'`))
  assert.ok(cmd.endsWith("'--prompt-file' '-'"))
  assert.equal(calls[1].input, launch.prompt)
})

test('missing base, unsafe identifiers and non-workers fail before dispatch', async () => {
  const { adapter, calls, state } = fixture()
  for (const changes of [{ role: 'planner' }, { machine: 'other' }, { base: 'HEAD' }, { agent: '--help' }] as Partial<Launch>[]) {
    await assert.rejects(adapter.launch({ ...launch, ...changes }))
  }
  assert.equal(calls.length, 0)
  state.reject = 'rev-parse'
  await assert.rejects(adapter.launch(launch), /exact configured base/)
  assert.equal(calls.length, 1)
})

test('recovers an uncertain launch from the configured clone without retrying the launch', async () => {
  const { adapter, calls, state } = fixture()
  state.disconnect = "'new'"
  await assert.rejects(adapter.launch(launch), RemoteConnectionError)
  state.disconnect = ''
  state.listing = '[]'
  assert.equal(await adapter.recover(pending), null)
  state.listing = JSON.stringify([logged])
  assert.equal(await adapter.recover(pending), thread)

  const lookups = calls.filter(({ args }) => args[1].includes('silt log --label'))
  assert.equal(lookups.length, 2)
  for (const { args, input } of lookups) {
    assert.equal(args[0], machine)
    assert.ok(args[1].includes('silt log --label "attempt=$2" --json'))
    assert.ok(args[1].endsWith(`'silt-team' '/srv/clone'\\''s team' '${attempt}'`))
    assert.equal(input, undefined)
  }
  const validation = calls.at(-1)?.args[1] ?? ''
  assert.match(validation, /show-ref --verify --hash "refs\/silt\/threads\/\$3"/)
  assert.match(validation, /silt\.ready/)
  assert.ok(validation.endsWith(`'${base}' '${thread}'`))
  assert.equal(calls.filter(({ args }) => args[1].includes("'new'")).length, 1)
  assert.ok(calls.every(({ kind }) => kind === 'ssh'))
})

test('rejects ambiguous or invalid remote recovery metadata before accepting a checkout', async () => {
  for (const listing of [
    'invalid JSON',
    JSON.stringify([logged, { ...logged, id: '5'.repeat(32) }]),
    JSON.stringify([{ ...logged, id: '../other-thread' }]),
    JSON.stringify([{ ...logged, location: 'remote' }]),
    JSON.stringify([{ ...logged, forked_from: '5'.repeat(32) }]),
    ...[
      { ...logged.labels, role: 'planner' },
      { ...logged.labels, attempt: '5'.repeat(32) },
      { ...logged.labels, origin: 'invalid' },
    ].map((labels) => JSON.stringify([{ ...logged, labels }])),
  ]) {
    const { adapter, calls, state } = fixture()
    state.listing = listing
    await assert.rejects(adapter.recover(pending), /unique, valid worker thread/)
    assert.equal(calls.length, 1)
  }
})

test('propagates unavailable recovery and rejects a thread without the expected clone or base', async () => {
  const { adapter, calls, state } = fixture()
  await assert.rejects(adapter.recover({ ...pending, id: 'invalid' }), /Invalid remote worker attempt/)
  await assert.rejects(adapter.recover({ ...pending, role: 'manager' }), /configured worker machine/)
  assert.equal(calls.length, 0)
  state.disconnect = 'silt log --label'
  await assert.rejects(adapter.recover(pending), RemoteConnectionError)
  state.disconnect = ''
  state.reject = 'show-ref --verify'
  await assert.rejects(adapter.recover(pending))
  assert.ok(calls.every(({ args }) => !args[1].includes("'new'")))
})

test('permission blocks stay visible, and steer and stop use the existing thread', async () => {
  const { adapter, calls, state } = fixture()
  state.status = 'awaiting_permission'
  assert.deepEqual(await adapter.observe(run), { state: 'waiting', result: '', error: 'Remote worker needs permission' })
  assert.equal(calls.length, 1)
  await adapter.steer(run, '-follow up')
  assert.match(calls[1].args[1], /'prompt'.*'--steer' '--file' '-'/)
  assert.equal(calls[1].input, '-follow up')
  await adapter.stop(run)
  assert.match(calls[2].args[1], /X-Silt-Request: 1/)
  assert.match(calls[2].args[1], new RegExp(`'POST' '${thread}' 'agent/stop'$`))
  await assert.rejects(adapter.stop({ ...run, thread: '../../other' }))
  assert.equal(calls.length, 3)
})

test('imports the recorded checkout tip into the trusted clone before finishing', async () => {
  const { adapter, calls } = fixture()
  assert.deepEqual(await adapter.observe(run), { state: 'finished', result, error: '' })
  const checkout = `${machine}:${path}/.silt/checkouts/${thread}`
  assert.match(calls[3].args[1], /silt\.ready/)
  assert.match(calls[3].args[1], /merge-base --is-ancestor/)
  const gitCalls = calls.filter((entry) => entry.kind === 'git')
  assert.deepEqual(
    gitCalls.map(({ args }) => args),
    [
      [local, 'ls-remote', '--get-url', '--', checkout],
      [
        local,
        'fetch',
        '--no-tags',
        '--no-recurse-submodules',
        '--no-write-fetch-head',
        '--no-auto-maintenance',
        '--no-prune',
        '--no-prune-tags',
        '--refmap=',
        '--',
        checkout,
        commit,
      ],
      [local, 'rev-parse', '--verify', `${commit}^{commit}`],
      [local, 'merge-base', '--is-ancestor', base, commit],
      [local, 'update-ref', `refs/silt/team-imports/${attempt}`, commit],
    ],
  )
  assert.equal(gitCalls[1].ssh, true)
})

test('fails closed on unrecorded commits, provenance errors, rewrites and local ancestry failures', async () => {
  for (const change of [
    { result: JSON.stringify({ commit: 'HEAD' }) },
    { recorded: base },
    { reject: 'silt.ready' },
    { getUrl: 'other:/project' },
    { reject: 'merge-base' },
  ]) {
    const { adapter, calls, state } = fixture()
    Object.assign(state, change)
    assert.deepEqual(await adapter.observe(run), {
      state: 'failed',
      result: '',
      error: 'Could not verify and import the remote worker commit',
    })
    assert.ok(!calls.some(({ args }) => args.includes('update-ref')))
    if (change.reject !== 'merge-base') assert.ok(!calls.some(({ args }) => args.includes('fetch')))
  }
})

test('returns a question without a Git transfer and waits on queued work', async () => {
  const { adapter, calls, state } = fixture()
  state.queued = 1
  assert.equal((await adapter.observe(run)).state, 'working')
  assert.equal(calls.length, 1)
  state.queued = 0
  state.result = JSON.stringify({ question: 'Which documentation should I update?' })
  assert.deepEqual(await adapter.observe(run), { state: 'finished', result: state.result, error: '' })
  assert.ok(!calls.some((entry) => entry.kind === 'git'))
})

test('transient SSH disconnects propagate so the engine keeps observing the same run', async () => {
  for (const disconnect of ["'status'", "'history?", "'commits'", 'silt.ready']) {
    const { adapter, calls, state } = fixture()
    state.disconnect = disconnect
    await assert.rejects(adapter.observe(run), RemoteConnectionError)
    assert.ok(!calls.some(({ args }) => args.includes('fetch')))
  }
})
