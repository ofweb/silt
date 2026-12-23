import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { Attempt, Team, TeamTask } from '../src/teamContract.ts'
import { deliver, head, integrate, verifyDelivery } from './git.ts'

const ref = 'refs/silt/teams/abc123/candidate'
const deliveryRef = 'refs/heads/delivery/abc123'

function task(id: string, commit: string, depends: string[] = [], stage: TeamTask['stage'] = 'delivered'): TeamTask {
  return { id, commit, depends, stage, title: id, instructions: '', machine: 'local', reason: '', checkpoint: '' }
}

async function fixture(t: TestContext, objectFormat = 'sha1') {
  const clone = await mkdtemp(join(tmpdir(), 'silt-team-git-test-'))
  t.after(() => rm(clone, { recursive: true, force: true }))
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: clone,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: devNull,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_AUTHOR_DATE: '@1700000000 +0000',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
        GIT_COMMITTER_DATE: '@1700000000 +0000',
      },
    }).trim()
  git('init', '--quiet', '--template=', '--initial-branch=main', `--object-format=${objectFormat}`)

  const write = (filename: string, contents: string) => writeFile(join(clone, filename), contents)
  async function commit(filename: string, contents: string) {
    await write(filename, contents)
    git('add', '--', filename)
    git('commit', '--quiet', '-m', filename)
    return git('rev-parse', 'HEAD')
  }
  const base = await commit('shared.txt', 'base\n')
  const team: Team = {
    id: 'abc123',
    repo: clone,
    clone,
    rev: 0,
    objective: {
      outcome: '',
      criteria: '',
      limits: '',
      notes: '',
      agent: '',
      verifier: '',
      preset: 'ask_before_commands',
      concurrency: 1,
      minutes: 1,
      maxAttempts: 1,
    },
    phase: 'review',
    base,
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
  return { clone, git, write, commit, base, team }
}

function recordVerification(team: Team, candidate: string): Attempt {
  team.candidate = candidate
  team.verification = 'All criteria passed.'
  team.docsReview = 'Documentation is current.'
  const attempt: Attempt = {
    id: 'a'.repeat(32),
    role: 'verifier',
    task: '',
    machine: 'local',
    agent: 'verifier',
    thread: 'thread',
    base: candidate,
    started: 1,
    updated: 2,
    state: 'finished',
    result: team.verification,
    error: '',
  }
  team.attempts = [attempt]
  return attempt
}

test('reads HEAD and returns the base when no tasks have deliverable commits', async (t) => {
  const { clone, git, base, team, commit } = await fixture(t)
  const tip = await commit('later.txt', 'later\n')
  assert.equal(await head(clone), tip)
  team.tasks = [task('pending', tip, [], 'ready'), task('no-code', '')]
  assert.equal(await integrate(team), base)
  assert.equal(git('for-each-ref', 'refs/silt/teams'), '')
})

test('builds successive dependency merges with stable parents and preserves the dirty checkout', async (t) => {
  const { clone, git, write, base, team, commit } = await fixture(t)
  const independent = await commit('independent.txt', 'independent\n')
  git('switch', '--quiet', '--detach', base)
  const parent = await commit('parent.txt', 'parent\n')
  const child = await commit('child.txt', 'child\n')
  git('switch', '--quiet', 'main')
  await write('shared.txt', 'staged\n')
  git('add', '--', 'shared.txt')
  await write('shared.txt', 'unstaged\n')
  await write('untracked.txt', 'untracked\n')
  const status = git('status', '--porcelain')
  const refs = git('for-each-ref', '--format=%(refname) %(objectname)')

  team.tasks = [
    task('b-child', child, ['z-parent'], 'verified'),
    task('z-parent', parent),
    task('a-independent', independent),
    task('c-redundant', parent),
  ]
  const candidate = await integrate(team)
  const intermediate = git('rev-parse', `${candidate}^1`)
  assert.equal(git('show', '-s', '--format=%P', candidate), `${intermediate} ${child}`)
  assert.equal(git('show', '-s', '--format=%ct', candidate), '1700000000')
  assert.equal(git('show', '-s', '--format=%P', intermediate), `${independent} ${parent}`)
  assert.equal(git('ls-tree', '--name-only', candidate), 'child.txt\nindependent.txt\nparent.txt\nshared.txt')
  assert.equal(git('rev-parse', ref), candidate)
  git('update-ref', '-d', ref)
  team.tasks.reverse()
  assert.equal(await integrate(team), candidate)
  assert.equal(git('for-each-ref', '--format=%(refname) %(objectname)'), `${refs}\n${ref} ${candidate}`)
  assert.equal(git('symbolic-ref', 'HEAD'), 'refs/heads/main')
  assert.equal(await head(clone), independent)
  assert.equal(git('status', '--porcelain'), status)
  assert.equal(git('show', ':shared.txt'), 'staged')
  assert.equal(await readFile(join(clone, 'shared.txt'), 'utf8'), 'unstaged\n')
  assert.equal(await readFile(join(clone, 'untracked.txt'), 'utf8'), 'untracked\n')
})

test('reports conflicts and keeps the previous recovery ref without executing hooks or merge drivers', async (t) => {
  const { clone, git, write, team, commit } = await fixture(t)
  team.base = await commit('.gitattributes', 'shared.txt merge=custom\n')
  const left = await commit('shared.txt', 'left\n')
  git('switch', '--quiet', '--detach', team.base)
  const right = await commit('shared.txt', 'right\n')
  git('switch', '--quiet', 'main')
  git('config', 'merge.custom.driver', 'true')

  await mkdir(join(clone, '.git/hooks'))
  await write('.git/hooks/reference-transaction', '#!/bin/sh\nexit 1\n')
  await chmod(join(clone, '.git/hooks/reference-transaction'), 0o755)
  team.tasks = [task('left', left)]
  assert.equal(await integrate(team), left)
  team.tasks.push(task('right', right))
  await assert.rejects(integrate(team), /Task "right" conflicts.*Resolve the conflicts/)
  assert.equal(git('rev-parse', ref), left)
  assert.equal(git('status', '--porcelain'), '')
})

test('rejects unrelated history, invalid objects, and dependency cycles', async (t) => {
  const { git, base, team, commit } = await fixture(t)
  git('switch', '--quiet', '--orphan', 'unrelated')
  const unrelated = await commit('other.txt', 'other\n')
  team.tasks = [task('other', unrelated)]
  await assert.rejects(integrate(team), /Task "other" has unrelated history/)
  team.tasks = [task('bad', 'HEAD')]
  await assert.rejects(integrate(team), /full Git commit SHA/)
  team.tasks = [task('bad', 'f'.repeat(40))]
  await assert.rejects(integrate(team), /commit available in the local repository/)
  team.tasks = [task('bad', git('rev-parse', `${base}^{tree}`))]
  await assert.rejects(integrate(team), /commit available in the local repository/)
  team.tasks = [task('a', base, ['b']), task('b', base, ['a'])]
  await assert.rejects(integrate(team), /dependency cycle/)
  assert.equal(git('for-each-ref', 'refs/silt/teams'), '')
})

test('integrates full SHA-256 commits', async (t) => {
  const { clone, git, base, team, commit } = await fixture(t, 'sha256')
  const left = await commit('left.txt', 'left\n')
  git('switch', '--quiet', '--detach', base)
  const right = await commit('right.txt', 'right\n')
  team.tasks = [task('left', left), task('right', right)]
  assert.equal(await head(clone), right)
  const candidate = await integrate(team)
  assert.match(candidate, /^[0-9a-f]{64}$/)
  assert.equal(git('show', '-s', '--format=%P', candidate), `${left} ${right}`)
  for (const entry of team.tasks) entry.stage = 'verified'
  recordVerification(team, candidate)
  assert.equal(await deliver(team), 'delivery/abc123')
  assert.equal(git('rev-parse', deliveryRef), candidate)
})

test('creates the local delivery branch once and preserves the checkout', async (t) => {
  const { git, base, team, commit, write } = await fixture(t)
  git('switch', '--quiet', '--detach', base)
  const candidate = await commit('delivered.txt', 'ready\n')
  team.tasks = [task('delivered', candidate, [], 'verified')]
  recordVerification(team, await integrate(team))
  team.decisions = [{ id: 'resolved', task: 'delivered', question: 'Continue?', answer: 'Yes', created: 1 }]
  git('switch', '--quiet', 'main')
  await write('shared.txt', 'dirty\n')
  const status = git('status', '--porcelain')

  assert.deepEqual(await Promise.all([deliver(team), deliver(team)]), ['delivery/abc123', 'delivery/abc123'])
  assert.equal(await deliver(team), 'delivery/abc123')
  assert.equal(git('rev-parse', deliveryRef), candidate)
  assert.equal(git('rev-parse', ref), candidate)
  assert.equal(git('symbolic-ref', 'HEAD'), 'refs/heads/main')
  assert.equal(git('rev-parse', 'HEAD'), base)
  assert.equal(git('status', '--porcelain'), status)
  assert.equal(git('reflog', 'show', '--format=%H', deliveryRef), candidate)
})

test('refuses delivery without verified tasks, resolved decisions, and matching verifier evidence', async (t) => {
  const { git, base, team, commit } = await fixture(t)
  const candidate = await commit('delivered.txt', 'ready\n')
  team.tasks = [task('delivered', candidate)]
  const attempt = recordVerification(team, await integrate(team))
  await assert.rejects(deliver(team), /Verify all tasks/)
  team.tasks[0].stage = 'verified'
  team.decisions = [{ id: 'open', task: 'delivered', question: 'Continue?', answer: '  ', created: 1 }]
  await assert.rejects(deliver(team), /Answer all open decisions/)
  team.decisions = []

  attempt.base = base
  await assert.rejects(deliver(team), /finished verifier run/)
  attempt.base = candidate
  attempt.result = 'A different summary.'
  await assert.rejects(deliver(team), /matching summary/)
  const summary = team.verification
  team.verification = attempt.result = ' \n'
  await assert.rejects(deliver(team), /matching summary/)
  team.verification = attempt.result = summary
  team.attempts.push({ ...attempt, id: 'b'.repeat(32), state: 'working' })
  await assert.rejects(deliver(team), /finished verifier run/)
  team.attempts.pop()
  attempt.error = 'Verifier failed.'
  await assert.rejects(deliver(team), /finished verifier run/)
  attempt.error = ''
  team.docsReview = '  '
  await assert.rejects(deliver(team), /documentation review/)
  assert.equal(git('for-each-ref', deliveryRef), '')
})

test('refuses an unpinned candidate or history outside the milestone base', async (t) => {
  const { git, base, team, commit } = await fixture(t)
  const candidate = await commit('delivered.txt', 'ready\n')
  team.tasks = [task('delivered', candidate, [], 'verified')]
  recordVerification(team, candidate)
  await assert.rejects(deliver(team), /match the saved candidate ref/)
  git('update-ref', ref, base)
  await assert.rejects(deliver(team), /match the saved candidate ref/)
  assert.equal(git('for-each-ref', deliveryRef), '')

  git('switch', '--quiet', '--detach', base)
  team.base = await commit('different-base.txt', 'another line of history\n')
  git('update-ref', ref, candidate)
  await assert.rejects(deliver(team), /descend from the milestone base/)
  assert.equal(git('for-each-ref', deliveryRef), '')
})

test('preserves delivery branches that already point at another commit or ref', async (t) => {
  const { git, base, team, commit } = await fixture(t)
  const candidate = await commit('delivered.txt', 'ready\n')
  team.tasks = [task('delivered', candidate, [], 'verified')]
  recordVerification(team, await integrate(team))
  git('update-ref', deliveryRef, base)
  await assert.rejects(deliver(team), /branch name is already in use/)
  assert.equal(git('rev-parse', deliveryRef), base)

  git('update-ref', '-d', deliveryRef)
  git('symbolic-ref', deliveryRef, 'refs/heads/main')
  await assert.rejects(deliver(team), /branch name is already in use/)
  assert.equal(git('symbolic-ref', deliveryRef), 'refs/heads/main')
  assert.equal(git('rev-parse', 'refs/heads/main'), candidate)
})

test('creates a deterministic follow-up branch after the initial delivery is recorded', async (t) => {
  const { git, team, commit } = await fixture(t)
  const first = await commit('delivered.txt', 'first\n')
  team.tasks = [task('delivered', first, [], 'verified')]
  recordVerification(team, await integrate(team))
  const initialBranch = await deliver(team)
  assert.equal(initialBranch, 'delivery/abc123')

  const next = await commit('delivered.txt', 'follow-up\n')
  team.tasks[0].commit = next
  recordVerification(team, await integrate(team))
  const branch = `delivery/abc123-${next}`
  const branchRef = `refs/heads/${branch}`
  await assert.rejects(deliver(team), /branch name is already in use/)
  assert.equal(git('for-each-ref', branchRef), '')

  team.events.push({ at: 1, text: `Delivered candidate on ${initialBranch}` })
  await assert.rejects(verifyDelivery(team), /must point directly to the delivered candidate/)
  git('update-ref', branchRef, first)
  await assert.rejects(deliver(team), /branch name is already in use/)
  assert.equal(git('rev-parse', branchRef), first)
  git('update-ref', '-d', branchRef)

  assert.deepEqual(await Promise.all([deliver(team), deliver(team)]), [branch, branch])
  team.events.push({ at: 2, text: `Delivered candidate on ${branch}` })
  team.events.push({ at: 3, text: 'Milestone reviewed.' })
  await verifyDelivery(team)
  assert.equal(await deliver(team), branch)
  assert.equal(git('rev-parse', deliveryRef), first)
  assert.equal(git('rev-parse', branchRef), next)
})

test('checks the latest recorded delivery branch without repairing stale or symbolic refs', async (t) => {
  const { git, base, team, commit } = await fixture(t)
  const candidate = await commit('delivered.txt', 'ready\n')
  team.tasks = [task('delivered', candidate, [], 'verified')]
  recordVerification(team, await integrate(team))
  const branch = await deliver(team)
  await assert.rejects(verifyDelivery(team), /No delivery branch is recorded/)
  team.events.push({ at: 1, text: `Delivered candidate on ${branch}` })
  await verifyDelivery(team)

  team.events.push({ at: 2, text: `Delivered candidate on ${branch}-${base}` })
  await assert.rejects(verifyDelivery(team), /name does not match this team and candidate/)
  team.events.pop()
  git('update-ref', deliveryRef, base)
  await assert.rejects(verifyDelivery(team), /must point directly to the delivered candidate/)
  assert.equal(git('rev-parse', deliveryRef), base)

  git('update-ref', '-d', deliveryRef)
  await assert.rejects(verifyDelivery(team), /must point directly to the delivered candidate/)
  assert.equal(git('for-each-ref', deliveryRef), '')
  git('symbolic-ref', deliveryRef, 'refs/heads/main')
  await assert.rejects(verifyDelivery(team), /must point directly to the delivered candidate/)
  assert.equal(git('symbolic-ref', deliveryRef), 'refs/heads/main')
  assert.equal(git('rev-parse', 'refs/heads/main'), candidate)
})
