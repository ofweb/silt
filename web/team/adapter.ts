import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { devNull } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { Attempt, Observation, Runtime } from '../src/teamContract.ts'

const runFile = promisify(execFile)
const fullSha = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i
const historyLimit = 64
const resultLimit = 32_000

interface Live {
  deltas: number
  agent: {
    state: string
    streaming?: string
    error?: string | null
    permissions?: unknown[]
    escalations?: unknown[]
    questions?: unknown[]
    sign_in?: unknown
    waiting_steers?: string[]
  } | null
}

interface History {
  thread: string
  total: number
  entries: {
    thread: string
    origin: string
    kind: string
    text: string
    time_ms: number
    rewound?: boolean
    side?: string | null
  }[]
}

interface ThreadSummary {
  id: string
  location: string
  labels?: Record<string, string>
}

type LocalAdapter = Pick<Runtime, 'launch' | 'observe' | 'steer' | 'stop'> & {
  recover(run: Attempt): Promise<string | null>
}

function isFullId(value: unknown): value is string {
  return typeof value === 'string' && value.length === 32 && /^[0-9a-f]{32}$/.test(value)
}

function threadId(value: unknown): string {
  if (!isFullId(value)) throw new Error('Silt did not provide a full thread ID')
  return value
}

function observed(state: Observation['state'], error = '', result = ''): Observation {
  return { state, result, error }
}

function settled(live: Live, role: Attempt['role']): Observation | undefined {
  const agent = live.agent
  if (agent === undefined || (agent !== null && typeof agent.state !== 'string')) {
    throw new Error('Silt returned incomplete live status')
  }
  if (agent === null || agent.state === 'stopped') return observed('failed', 'The Silt agent stopped')
  if (agent.state === 'error') return observed('failed', 'The Silt agent encountered an error')
  if (agent.state === 'awaiting_permission' || agent.permissions?.length || agent.escalations?.length) {
    return observed('waiting', 'Waiting for permission in Silt')
  }
  if (agent.sign_in) return observed('waiting', 'Waiting for sign-in in Silt')
  if (agent.questions?.length) return observed('waiting', 'Waiting for an answer in Silt')
  if (agent.streaming || agent.waiting_steers?.length) return observed('working')
  if (agent.state === 'idle' || agent.state === 'awaiting_input') {
    if (agent.error) return observed('failed', 'The Silt agent could not complete its turn')
    if (agent.state === 'awaiting_input' && role !== 'planner' && role !== 'worker') {
      return observed('waiting', 'Waiting for input in Silt')
    }
    return undefined
  }
  return observed('working')
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')))
  const { stdout } = await runFile('git', ['-c', `core.hooksPath=${devNull}`, ...args], {
    cwd,
    env: { ...env, GIT_ALLOW_PROTOCOL: 'file', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' },
    timeout: 30_000,
  })
  return stdout.trimEnd()
}

async function isolatedCheckout(root: string, id: string): Promise<string> {
  const checkout = join(root, '.silt', 'checkouts', threadId(id))
  if ((await realpath(checkout)) !== checkout || (await git(checkout, 'rev-parse', '--show-toplevel')) !== checkout) {
    throw new Error('The isolated checkout could not be verified')
  }
  return checkout
}

async function importWorkerHead(clone: string, run: Attempt, commit: string): Promise<void> {
  const root = await realpath(clone)
  const checkout = await isolatedCheckout(root, run.thread)
  const head = await git(checkout, 'rev-parse', '--verify', 'HEAD^{commit}')
  if (commit !== head || head === run.base.toLowerCase()) throw new Error('Worker commit must be the isolated checkout HEAD')
  await git(checkout, 'merge-base', '--is-ancestor', run.base, head)
  // Transfer only the pinned commit. The daemon keeps each checkout's Git objects separately.
  await git(
    root,
    'fetch',
    '--no-tags',
    '--no-prune',
    '--no-prune-tags',
    '--no-recurse-submodules',
    '--no-write-fetch-head',
    '--no-write-commit-graph',
    '--no-auto-maintenance',
    '--refmap=',
    '--',
    checkout,
    head,
  )
  await git(root, 'cat-file', '-e', `${head}^{commit}`)
}

function workerResult(text: string): { commit?: string; question?: string } | undefined {
  const fenced = /(?:^|\n)```(?:json)?[^\S\n]*\n((?:(?!\n```)[\s\S])*?)\n```$/i.exec(text)
  try {
    const result: unknown = JSON.parse(fenced?.[1] ?? text)
    if (!result || typeof result !== 'object' || Array.isArray(result)) return undefined
    if ('commit' in result && result.commit != null && typeof result.commit !== 'string') return undefined
    return {
      commit: 'commit' in result && typeof result.commit === 'string' ? result.commit : undefined,
      question: 'question' in result && typeof result.question === 'string' ? result.question : undefined,
    }
  } catch {
    return undefined
  }
}

export function makeAdapter(url: string, token: string, clone: string): LocalAdapter {
  const root = resolve(clone)
  async function request<T>(path: string, method: 'GET' | 'POST' = 'GET', body?: object): Promise<T> {
    const response = await fetch(new URL(path, url), {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(method === 'GET' ? 10_000 : 60_000),
      headers: {
        authorization: `Bearer ${token}`,
        'x-silt-request': '1',
        ...(body && { 'content-type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
    }).catch(() => {
      throw new Error(`Could not reach Silt for ${method} ${path}`)
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(`Silt rejected ${method} ${path} (HTTP ${response.status})`)
    }
    return (await response.json().catch(() => {
      throw new Error(`Silt returned invalid JSON for ${method} ${path}`)
    })) as T
  }

  function threadPath(run: Attempt): string {
    return `/api/threads/${threadId(run.thread)}`
  }

  return {
    async launch(start) {
      if (start.machine !== 'local' || resolve(start.clone) !== root) throw new Error('The launch does not match the local clone')
      if (!fullSha.test(start.base) || start.base.trim() !== start.base) throw new Error('A full base commit SHA is required')
      const plan = start.role === 'planner'
      return threadId(
        await request<unknown>('/api/agents/start', 'POST', {
          agent: start.agent,
          clone: root,
          base: start.base,
          here: false,
          prompt: start.prompt,
          title: start.title,
          preset: plan ? 'plan' : start.preset,
          plan,
          labels: [
            ['origin', start.origin],
            ['role', start.role],
            ['attempt', start.id],
          ],
        }),
      )
    },
    async recover(run) {
      if (run.machine !== 'local' || !isFullId(run.id)) return null
      const listing = await request<ThreadSummary[]>('/api/threads')
      if (!Array.isArray(listing)) throw new Error('Silt returned an invalid thread listing')
      const ids = new Set(
        listing
          .filter((entry) => entry?.location === 'here' && entry.labels?.attempt === run.id && isFullId(entry.id))
          .map((entry) => entry.id),
      )
      if (ids.size === 0) return null

      // The listing's repo name can be shared by multiple clones.
      const clone = await realpath(root)
      let found: string | null = null
      for (const id of ids) {
        const checkout = await isolatedCheckout(clone, id).catch(() => null)
        if (!checkout) continue
        if (found) return null
        found = id
      }
      return found
    },
    async observe(run) {
      const path = threadPath(run)
      const live = await request<Live>(`${path}/live`)
      if (live.agent === null && Date.now() - run.started < 15_000) return observed('working')
      const status = settled(live, run.role)
      if (status) return status

      const metadata = await request<History>(`${path}/history?limit=0`)
      if (metadata.thread !== run.thread || !Number.isSafeInteger(metadata.total) || metadata.total < 0) {
        throw new Error('Silt returned invalid history metadata')
      }
      if (metadata.total === 0) return observed('working')
      const offset = Math.max(0, metadata.total - historyLimit)
      const history = await request<History>(`${path}/history?offset=${offset}&limit=${historyLimit}&whole=true`)
      if (history.thread !== run.thread || history.total !== metadata.total) return observed('working')
      const own = history.entries.filter(
        (entry) =>
          entry.thread === run.thread && entry.origin === 'own' && !entry.rewound && !entry.side && entry.time_ms >= run.started,
      )
      const prompt = own.findLastIndex((entry) => ['user', 'notice', 'wake'].includes(entry.kind))
      const result = own
        .slice(prompt + 1)
        .findLast((entry) => entry.kind === 'assistant' && entry.text.trim())
        ?.text.trim()
      if (!result) {
        return live.agent?.state === 'awaiting_input' ? observed('waiting', 'Waiting for input in Silt') : observed('working')
      }

      // The agent may have taken another turn while its history was being read.
      const current = await request<Live>(`${path}/live`)
      const changed = settled(current, run.role)
      if (changed) return changed
      if (current.deltas !== live.deltas || current.agent?.state !== live.agent?.state) return observed('working')
      if (Buffer.byteLength(result) > resultLimit || (token && result.includes(token))) {
        return observed('failed', 'The final Silt reply exceeds the result limit or contains the daemon token')
      }
      if (run.role === 'worker') {
        const answer = workerResult(result)
        if (!answer) return observed('failed', 'The worker did not return a JSON result')
        if (!answer.commit && answer.question?.trim()) return observed('finished', '', result)
        if (!answer.commit && live.agent?.state === 'awaiting_input') return observed('waiting', 'Waiting for input in Silt')
        if (!answer.commit || !fullSha.test(answer.commit) || answer.commit.trim() !== answer.commit) {
          return observed('failed', 'The worker did not return a full commit SHA or a question')
        }
        if (!fullSha.test(run.base) || run.base.trim() !== run.base)
          return observed('failed', 'The worker has an invalid base SHA')
        try {
          await importWorkerHead(root, run, answer.commit.toLowerCase())
        } catch {
          return observed('failed', 'Could not import the worker commit from its isolated HEAD on the assigned base')
        }
      }
      if (run.role === 'verifier') {
        try {
          const checkout = await isolatedCheckout(await realpath(root), run.thread)
          const head = await git(checkout, 'rev-parse', '--verify', 'HEAD^{commit}')
          if (head !== run.base.toLowerCase()) return observed('failed', 'The verifier checkout HEAD differs from the candidate')
          const status = await git(
            checkout,
            '--no-optional-locks',
            '-c',
            'core.fsmonitor=false',
            'status',
            '--porcelain',
            '--untracked-files=normal',
            '--ignore-submodules=none',
          )
          if (status) return observed('failed', 'The verifier checkout has uncommitted changes')
        } catch {
          return observed('failed', 'Could not inspect the isolated verifier checkout')
        }
      }
      return observed('finished', '', result)
    },
    async steer(run, text) {
      await request(`${threadPath(run)}/agent/steer`, 'POST', { text })
    },
    async stop(run) {
      await request(`${threadPath(run)}/agent/stop`, 'POST')
    },
  }
}
