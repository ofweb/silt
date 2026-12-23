import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Team, TeamTask } from '../src/teamContract.ts'

const fullSha = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i
const taskSlug = /^[a-zA-Z0-9_-]{1,40}$/
const inheritedEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')))
const gitEnv = {
  ...inheritedEnv,
  LC_ALL: 'C',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: devNull,
  GIT_ATTR_NOSYSTEM: '1',
  GIT_NO_LAZY_FETCH: '1',
  GIT_ALLOW_PROTOCOL: '',
  GIT_TERMINAL_PROMPT: '0',
}

function gitAt(cwd: string, env: NodeJS.ProcessEnv = {}) {
  return (args: string[], overrides: NodeJS.ProcessEnv = {}) =>
    new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
      execFile(
        'git',
        [
          '--no-pager',
          '--no-replace-objects',
          '-c',
          `core.hooksPath=${devNull}`,
          '-c',
          `core.attributesFile=${devNull}`,
          ...args,
        ],
        { cwd, env: { ...gitEnv, ...env, ...overrides } },
        (error, stdout, stderr) => {
          if (error && typeof error.code !== 'number') {
            reject(new Error('Could not run Git. Check the local checkout and Git installation.'))
          } else {
            resolve({ code: typeof error?.code === 'number' ? error.code : 0, stdout, stderr })
          }
        },
      )
    })
}

export async function head(clone: string): Promise<string> {
  const { code, stdout } = await gitAt(clone)(['rev-parse', '--verify', 'HEAD^{commit}'])
  const sha = stdout.trim()
  if (code !== 0 || !fullSha.test(sha)) throw new Error('Could not read HEAD. Check that the local repository has a commit.')
  return sha
}

function orderedTasks(tasks: TeamTask[]): TeamTask[] {
  const byId = new Map<string, TeamTask>()
  for (const task of tasks) {
    if (!taskSlug.test(task.id)) throw new Error('Task IDs must be slugs of 1 to 40 characters.')
    if (byId.has(task.id)) throw new Error(`Rename the duplicate task ID "${task.id}".`)
    byId.set(task.id, task)
  }

  const state = new Map<string, 'visiting' | 'done'>()
  const ordered: TeamTask[] = []
  function visit(task: TeamTask) {
    if (state.get(task.id) === 'done') return
    if (state.get(task.id) === 'visiting') throw new Error(`Remove the dependency cycle involving task "${task.id}".`)
    state.set(task.id, 'visiting')
    for (const id of [...task.depends].sort()) {
      const dependency = byId.get(id)
      if (!dependency) throw new Error(`Fix the missing dependency for task "${task.id}".`)
      visit(dependency)
    }
    state.set(task.id, 'done')
    ordered.push(task)
  }
  for (const id of [...byId.keys()].sort()) visit(byId.get(id)!)
  return ordered.filter((task) => (task.stage === 'delivered' || task.stage === 'verified') && task.commit !== '')
}

export async function integrate(team: Team): Promise<string> {
  if (!/^[0-9a-f]+$/.test(team.id)) throw new Error('The team ID must be lowercase hexadecimal.')
  const tasks = orderedTasks(team.tasks)
  const clone = gitAt(team.clone)
  const format = await clone(['rev-parse', '--show-object-format'])
  const objectFormat = format.stdout.trim()
  if (format.code !== 0 || (objectFormat !== 'sha1' && objectFormat !== 'sha256')) {
    throw new Error('Could not identify the Git object format. Check the local repository.')
  }
  const shaLength = objectFormat === 'sha1' ? 40 : 64
  const objects = await clone(['rev-parse', '--path-format=absolute', '--git-path', 'objects'])
  if (objects.code !== 0 || !objects.stdout) throw new Error('Could not locate the local Git objects.')

  // Use only the clone's object database. Its config and checkout can supply
  // external merge drivers or attributes that change how the same commits merge.
  const scratch = await mkdtemp(join(tmpdir(), 'silt-team-git-'))
  try {
    const init = await gitAt(scratch)(['init', '--bare', '--template=', `--object-format=${objectFormat}`])
    if (init.code !== 0) throw new Error('Could not initialize a temporary repository for the candidate.')
    const git = gitAt(scratch, { GIT_OBJECT_DIRECTORY: objects.stdout.replace(/\r?\n$/, '') })

    async function requireCommit(sha: string, subject: string) {
      if (sha.length !== shaLength || !fullSha.test(sha)) throw new Error(`${subject} needs a full Git commit SHA.`)
      const commit = await git(['cat-file', '-t', sha.toLowerCase()])
      if (commit.code !== 0 || commit.stdout.trim() !== 'commit') {
        throw new Error(`${subject} must refer to a commit available in the local repository.`)
      }
      return sha.toLowerCase()
    }

    async function isAncestor(first: string, second: string) {
      const { code } = await git(['merge-base', '--is-ancestor', first, second])
      if (code === 0 || code === 1) return code === 0
      throw new Error('Could not read candidate history. Check that the commit histories are available locally.')
    }

    let candidate = await requireCommit(team.base, 'The milestone base')
    if (tasks.length === 0) return team.base
    for (const task of tasks) {
      const subject = `Task "${task.id}"`
      const commit = await requireCommit(task.commit, subject)
      if (await isAncestor(commit, candidate)) continue
      if (await isAncestor(candidate, commit)) {
        candidate = commit
        continue
      }

      const merge = await git(['merge-tree', '--write-tree', '--no-messages', candidate, commit], { GIT_ATTR_SOURCE: candidate })
      if (merge.code === 1) {
        throw new Error(
          `${subject} conflicts with the candidate. Resolve the conflicts in an isolated checkout and deliver a new commit.`,
        )
      }
      if (merge.stderr.includes('refusing to merge unrelated histories')) {
        throw new Error(`${subject} has unrelated history. Deliver a commit based on the milestone history.`)
      }
      const tree = merge.stdout.split('\n')[0]
      if (merge.code !== 0 || !tree || !fullSha.test(tree)) {
        throw new Error(`${subject} could not be merged. Check that its history and files are available locally.`)
      }

      const dates = await git(['show', '-s', '--format=%ct', candidate, commit])
      const [first, second] = dates.stdout.trim().split('\n')
      if (dates.code !== 0 || !first || !second || !/^\d+$/.test(first) || !/^\d+$/.test(second)) {
        throw new Error(`${subject} has unreadable parent commit dates.`)
      }
      const date = `@${BigInt(first) > BigInt(second) ? first : second} +0000`
      const merged = await git(['commit-tree', tree, '-p', candidate, '-p', commit, '-m', `Merge team task ${task.id}`], {
        GIT_AUTHOR_NAME: 'Silt Team',
        GIT_AUTHOR_EMAIL: 'team@silt.local',
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_NAME: 'Silt Team',
        GIT_COMMITTER_EMAIL: 'team@silt.local',
        GIT_COMMITTER_DATE: date,
      })
      candidate = merged.stdout.trim()
      if (merged.code !== 0 || !fullSha.test(candidate)) {
        throw new Error(`${subject} could not be saved as a merge commit. Check the local object database.`)
      }
    }

    const ref = `refs/silt/teams/${team.id}/candidate`
    const updated = await clone(['update-ref', '--no-deref', ref, candidate])
    if (updated.code !== 0) throw new Error('Could not store the candidate ref. Check the local repository ref permissions.')
    return candidate
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
