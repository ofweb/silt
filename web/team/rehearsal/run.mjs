import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'

const exec = promisify(execFile)
const webSource = fileURLToPath(new URL('../..', import.meta.url))
const fixtureSource = fileURLToPath(new URL('.', import.meta.url))
const marker = 'Delivered by the rehearsal worker.\n'
const wrongMarker = 'Wrong rehearsal marker.\n'
const correctionFeedback = `delivery.txt has the wrong contents. Replace them with: ${marker.trimEnd()}`
const { values } = parseArgs({ options: { correction: { type: 'boolean', default: false } } })
const correction = values.correction
const expectedRoles = correction
  ? ['planner', 'worker', 'verifier', 'worker', 'verifier', 'manager']
  : ['planner', 'worker', 'verifier', 'manager']
const sha = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const abort = new AbortController()

function command(program, args, options) {
  return exec(program, args, { ...options, timeout: 15_000 }).then(
    ({ stdout }) => stdout.trim(),
    () => {
      throw new Error(`${program} ${args.slice(0, 2).join(' ')} failed`)
    },
  )
}

async function portForService() {
  const socket = createServer()
  await new Promise((resolve, reject) => {
    socket.once('error', reject)
    socket.listen(0, '127.0.0.1', resolve)
  })
  const { port } = socket.address()
  await new Promise((resolve) => socket.close(resolve))
  return port
}

function authenticatedUrl(output, port) {
  for (const match of output.matchAll(/http:\/\/127\.0\.0\.1:\d+\/[^\s]*/g)) {
    let url
    try {
      url = new URL(match[0])
    } catch {
      continue
    }
    const token = new URLSearchParams(url.hash.slice(1)).get('token')
    if (port !== undefined && (Number(url.port) !== port || url.pathname !== '/manager')) continue
    if (/^[0-9a-f]+$/.test(token ?? '')) return { origin: url.origin, token }
  }
}

async function request(server, path, body) {
  const { origin, token } = server
  let response
  try {
    response = await fetch(new URL(path, origin), {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Silt-Request': '1',
        ...(body === undefined ? {} : { Origin: origin, 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]),
    })
  } catch {
    throw new Error(`Request failed for ${path.split('?')[0]}`)
  }
  assert.ok(response.ok, `${body?.action?.type ?? path.split('?')[0]} returned HTTP ${response.status}`)
  try {
    return await response.json()
  } catch {
    throw new Error(`${path.split('?')[0]} returned invalid JSON`)
  }
}

async function until(label, probe, timeout = 60_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    abort.signal.throwIfAborted()
    const value = await probe()
    if (value) return value
    await delay(250, undefined, { signal: abort.signal })
  }
  throw new Error(`Timed out waiting for ${label}`)
}

function start(program, args, options, onLine) {
  const child = spawn(program, args, {
    ...options,
    stdio: ['ignore', onLine ? 'pipe' : 'ignore', 'ignore'],
  })
  const state = { child, ended: false, done: undefined }
  state.done = new Promise((resolve) => {
    const finish = () => {
      state.ended = true
      resolve()
    }
    child.once('error', finish)
    child.once('close', finish)
  })
  if (onLine) createInterface({ input: child.stdout }).on('line', onLine)
  return state
}

async function stop(run) {
  if (!run || run.ended) return
  const { child, done } = run
  child.kill('SIGTERM')
  await Promise.race([done, delay(2_000, undefined, { ref: false })])
  if (!run.ended) child.kill('SIGKILL')
  await done
}

async function rehearse(root) {
  const serviceSource = join(webSource, 'team', 'service.ts')
  await stat(serviceSource).catch(() => {
    throw new Error('web/team/service.ts is required to run the rehearsal')
  })
  const home = join(root, 'home')
  const siltHome = join(root, 'silt')
  const repoPath = join(root, 'repo')
  await Promise.all([home, siltHome, repoPath].map((path) => mkdir(path)))

  const binary = process.env.SILT || 'silt'
  const silt = binary.includes('/') && !isAbsolute(binary) ? resolve(binary) : binary
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    XDG_RUNTIME_DIR: root,
    TMPDIR: root,
    SILT_HOME: siltHome,
    SILT_OFFLINE: '1',
    SILT_UPDATE_CHECK: 'never',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file',
    SILT: silt,
  }
  const inRepo = { cwd: repoPath, env }
  const git = (...args) => command('git', args, inRepo)
  await git('config', '--global', 'user.name', 'Silt Rehearsal')
  await git('config', '--global', 'user.email', 'rehearsal@example.invalid')
  await git('init', '-b', 'main')
  await writeFile(join(repoPath, '.gitignore'), '/.silt/\n')
  await writeFile(join(repoPath, 'README.md'), '# Rehearsal repository\n')
  await git('add', '.')
  await git('commit', '-m', 'test: initialize rehearsal repository')
  const base = await git('rev-parse', 'HEAD')
  const status = () => git('status', '--porcelain=v1', '--untracked-files=all')
  assert.equal(await status(), '')
  const runs = join(root, 'runs.jsonl')
  await writeFile(runs, '')
  await writeFile(
    join(siltHome, 'agents.json'),
    JSON.stringify(
      ['worker', 'verifier'].map((role) => ({
        id: `rehearsal-${role}`,
        name: `Rehearsal ${role}`,
        command: process.execPath,
        args: [join(fixtureSource, 'agent.mjs')],
        env: {
          REHEARSAL_AGENT: role,
          REHEARSAL_ROOT: root,
          REHEARSAL_REPO: repoPath,
          REHEARSAL_BASE: base,
          REHEARSAL_RUNS: runs,
          REHEARSAL_WRONG_MARKER: correction ? wrongMarker : '',
          REHEARSAL_CORRECTION_FEEDBACK: correctionFeedback,
        },
      })),
    ),
  )

  const daemon = start(silt, ['daemon', 'run'], inRepo)
  let service
  try {
    await until(
      'fixture daemon',
      async () => {
        assert.ok(!daemon.ended, 'Fixture daemon exited during startup')
        return (await command(silt, ['daemon', 'status'], inRepo)).startsWith('running (')
      },
      15_000,
    )
    const daemonApi = authenticatedUrl(await command(silt, ['open', '--no-browser'], inRepo))
    assert.ok(daemonApi, 'Silt did not print a loopback authentication URL')
    const repo = await request(daemonApi, '/api/projects', { path: repoPath })
    assert.ok(typeof repo === 'string' && repo.length > 0, 'Silt did not register the fixture repository')

    const port = await portForService()
    async function startService() {
      let api
      service = start(
        process.execPath,
        ['--experimental-strip-types', 'team/service.ts'],
        {
          cwd: webSource,
          env: { ...env, PORT: String(port) },
        },
        (line) => {
          api ??= authenticatedUrl(line, port)
        },
      )
      return until(
        'team service authentication URL',
        () => {
          assert.ok(!service.ended, 'Team service exited during startup')
          return api
        },
        15_000,
      )
    }

    let api = await startService()
    const read = () => request(api, `/team?repo=${encodeURIComponent(repo)}`)
    const act = async (team, action) => {
      const view = await request(api, '/team', { repo, rev: team?.rev ?? 0, action })
      assert.ok(view.team && view.team.rev > (team?.rev ?? 0), `${action.type} did not advance revision`)
      return view.team
    }
    const waitFor = (label, condition) =>
      until(label, async () => {
        assert.ok(!service.ended, 'Team service exited')
        const { team } = await read()
        const failed = team?.attempts.find(({ state }) => state === 'failed')
        assert.ok(!failed, `${failed?.role} attempt failed`)
        if (team && condition(team)) return team
        if (team?.problem === 'The attempt limit has been reached') {
          throw new Error(`${label}: ${team.problem}`)
        }
      })

    const initial = await read()
    assert.equal(initial.team, null)
    assert.ok(initial.machines.includes('local'))
    let team = await act(null, {
      type: 'save',
      objective: {
        outcome: 'Deliver and verify one rehearsal marker file.',
        criteria: 'delivery.txt contains the rehearsal marker.',
        limits: 'Work in the assigned isolated checkout.',
        notes: '',
        agent: 'rehearsal-worker',
        verifier: 'rehearsal-verifier',
        preset: 'ask_before_commands',
        concurrency: 1,
        minutes: 5,
        maxAttempts: expectedRoles.length,
      },
    })
    assert.equal(team.phase, 'draft')
    assert.equal(team.base, base)
    assert.equal(team.clone, repoPath)
    assert.equal(team.attempts.length, 0)
    await act(team, { type: 'plan' })
    team = await waitFor('a plan awaiting approval', ({ phase }) => phase === 'proposed')
    assert.equal(team.attempts.length, 1)
    const [planner] = team.attempts
    assert.ok(planner.role === 'planner' && planner.state === 'finished' && planner.thread)
    assert.equal(team.tasks.length, 1)
    assert.equal(team.tasks[0].id, 'delivery')
    assert.equal(team.tasks[0].machine, 'local')
    console.log('Plan proposed. Restarting the team service before approval.')

    await stop(service)
    api = await startService()
    const restored = await read()
    assert.equal(restored.team?.id, team.id)
    assert.equal(restored.team?.rev, team.rev)
    assert.equal(restored.team?.phase, 'proposed')
    assert.deepEqual(restored.team?.tasks, team.tasks)
    assert.deepEqual(
      restored.team?.attempts.map(({ id, thread }) => ({ id, thread })),
      [{ id: planner.id, thread: planner.thread }],
    )

    const tasks = team.tasks.map(({ id, title, instructions, depends, machine }) => ({
      id,
      title,
      instructions,
      depends,
      machine,
    }))
    await act(restored.team, { type: 'approve', tasks })
    let rejectedBase
    if (correction) {
      const rejected = await waitFor('the first verification', ({ attempts }) =>
        attempts.some(({ role, state }) => role === 'verifier' && state === 'finished'),
      )
      const verifier = rejected.attempts.find(({ role }) => role === 'verifier')
      rejectedBase = verifier.base
      assert.equal(verifier.result, correctionFeedback)
      assert.notEqual(rejected.delivery?.commit, rejectedBase)
      assert.equal(await git('show', `${rejectedBase}:delivery.txt`), wrongMarker.trimEnd())
      assert.equal(await git('for-each-ref', `--points-at=${rejectedBase}`, 'refs/heads'), '')
      console.log('The verifier rejected the first candidate. No branch points to it.')
    }
    team = await waitFor(
      'verification and a delivery branch',
      ({ candidate, verification, delivery, attempts }) =>
        candidate &&
        verification &&
        delivery?.branch &&
        attempts.some(({ role, state }) => role === 'verifier' && state === 'finished'),
    )
    assert.equal(team.phase, 'review')
    assert.match(team.candidate, sha)
    assert.equal(team.delivery.commit, team.candidate)
    assert.match(team.tasks[0].commit, sha)
    assert.equal(await git('rev-parse', '--verify', `${team.delivery.branch}^{commit}`), team.candidate)
    assert.equal(await git('rev-parse', `${team.tasks[0].commit}^`), base)
    await git('merge-base', '--is-ancestor', team.tasks[0].commit, team.candidate)
    assert.equal(await git('show', `${team.candidate}:delivery.txt`), marker.trimEnd())
    assert.equal(team.docsReview, 'No documentation changes needed.')
    assert.equal(team.tasks.length, correction ? 2 : 1)
    if (correction) {
      const [original, fix] = team.tasks
      assert.deepEqual(fix.depends, [original.id])
      assert.ok(fix.instructions.includes(correctionFeedback))
      const fixRun = team.attempts.find(({ task, role }) => role === 'worker' && task === fix.id)
      assert.equal(fixRun?.base, rejectedBase)
      assert.equal(await git('rev-parse', `${fix.commit}^`), rejectedBase)
      await git('merge-base', '--is-ancestor', fix.commit, team.candidate)
    }
    console.log('Worker commit imported and verified. The local delivery branch points to the candidate.')

    team = await waitFor(
      'the manager briefing',
      ({ briefing, attempts }) => briefing && attempts.every(({ state }) => state === 'finished'),
    )
    team = await act(team, { type: 'reviewed' })
    assert.ok(team.reviewed > 0)
    team = await act(team, { type: 'complete' })
    assert.equal(team.phase, 'complete')
    assert.equal((await read()).team?.phase, 'complete')
    assert.deepEqual(
      team.attempts.map(({ role }) => role),
      expectedRoles,
    )
    assert.equal(new Set(team.attempts.map(({ id }) => id)).size, expectedRoles.length)
    assert.equal(new Set(team.attempts.map(({ thread }) => thread)).size, expectedRoles.length)

    const receipts = (await readFile(runs, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    assert.deepEqual(
      receipts.map(({ role }) => role),
      expectedRoles,
    )
    assert.deepEqual(
      receipts.filter(({ role }) => role === 'verifier').map(({ base }) => base),
      correction ? [rejectedBase, team.candidate] : [team.candidate],
    )
    assert.equal(await git('rev-parse', 'HEAD'), base)
    assert.equal(await git('symbolic-ref', 'HEAD'), 'refs/heads/main')
    assert.equal(await status(), '')
    console.log('Milestone closed. The fixture user branch and working tree are unchanged.')
  } finally {
    await stop(service)
    try {
      if (!daemon.ended) await command(silt, ['daemon', 'stop'], inRepo)
    } finally {
      await stop(daemon)
    }
  }
}

const root = await mkdtemp(join(await realpath(tmpdir()), 'silt-team-'))
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => abort.abort(new Error(`Interrupted by ${signal}`)))
}
try {
  await rehearse(root)
} catch (error) {
  console.error(`Rehearsal failed: ${error.message}`)
  process.exitCode = 1
} finally {
  await rm(root, { recursive: true, force: true })
}
