import { execFile } from 'node:child_process'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, lstat, mkdir, open, readdir, readFile, realpath, rename, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { Action, Objective, PlanTask, Runtime, Team, TeamView } from '../src/teamContract.ts'

const LOOPBACK = '127.0.0.1'
const BODY_LIMIT = 256 * 1024
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})(?![\s\S])/i
const SLUG = /^[a-z0-9][a-z0-9_-]{0,39}(?![\s\S])/i
const ID = /^[0-9a-f]{32}$/

type Project = { repo: string; clone: string | null; no_git?: boolean; members?: unknown[] }

interface Dependencies {
  token: string
  projects(): Promise<Project[]>
  agents(): Promise<string[]>
  machines(repo: string): string[]
  head(clone: string): Promise<string>
  runtime(team: Team): Omit<Runtime, 'save' | 'now'>
  act(team: Team, action: Action, runtime: Runtime): Promise<void>
  step(team: Team, runtime: Runtime): Promise<void>
  now(): number
  report(message: string): void
}

class ServiceError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function bad(message: string): never {
  throw new ServiceError(400, message)
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) bad('Expected a JSON object')
  return value as Record<string, unknown>
}

function fields(data: Record<string, unknown>, ...keys: string[]) {
  if (Object.keys(data).some((key) => !keys.includes(key))) bad('Unexpected request field')
}

function string(value: unknown, name: string, required = false, max = 16_384): string {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim()) || value.includes('\0')) {
    bad(`Invalid ${name}`)
  }
  return value
}

function integer(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) bad(`Invalid ${name}`)
  return value
}

function slug(value: unknown, name: string): string {
  const id = string(value, name, true, 40)
  if (!SLUG.test(id)) bad(`Invalid ${name}`)
  return id
}

function objective(value: unknown): Objective {
  const data = object(value)
  fields(data, 'outcome', 'criteria', 'limits', 'notes', 'agent', 'verifier', 'preset', 'concurrency', 'minutes', 'maxAttempts')
  if (data.preset !== 'ask_before_commands' && data.preset !== 'auto') bad('Invalid permission preset')
  return {
    outcome: string(data.outcome, 'outcome', true),
    criteria: string(data.criteria, 'criteria', true),
    limits: string(data.limits, 'limits', true),
    notes: string(data.notes, 'notes'),
    agent: string(data.agent, 'agent', true, 256),
    verifier: string(data.verifier, 'verifier', true, 256),
    preset: data.preset,
    concurrency: integer(data.concurrency, 'concurrency', 1, 8),
    minutes: integer(data.minutes, 'minutes', 1, 1440),
    maxAttempts: integer(data.maxAttempts, 'attempts', 1, 100),
  }
}

function tasks(value: unknown): PlanTask[] {
  if (!Array.isArray(value)) bad('Invalid tasks')
  const result = value.map((entry) => {
    const data = object(entry)
    fields(data, 'id', 'title', 'instructions', 'depends', 'machine')
    if (!Array.isArray(data.depends)) bad('Invalid task dependencies')
    const id = slug(data.id, 'task id')
    const depends = data.depends.map((item) => slug(item, 'dependency id'))
    if (depends.includes(id) || new Set(depends).size !== depends.length) bad('Invalid task dependencies')
    return {
      id,
      title: string(data.title, 'title', true),
      instructions: string(data.instructions, 'instructions', true),
      machine: string(data.machine, 'machine', true, 256),
      depends,
    }
  })
  const ids = new Set(result.map((task) => task.id))
  if (ids.size !== result.length || result.some((task) => task.depends.some((id) => !ids.has(id)))) {
    bad('Task IDs must be unique and dependencies must name tasks in the plan')
  }
  return result
}

function action(value: unknown): Action {
  const data = object(value)
  const { type } = data
  switch (type) {
    case 'save':
      fields(data, 'type', 'objective')
      return { type, objective: objective(data.objective) }
    case 'approve':
      fields(data, 'type', 'tasks')
      return { type, tasks: tasks(data.tasks) }
    case 'plan':
    case 'pause':
    case 'resume':
    case 'stop':
    case 'reviewed':
    case 'refresh':
    case 'verify':
    case 'brief':
    case 'complete':
      fields(data, 'type')
      return { type }
    case 'claim':
    case 'release':
    case 'retry':
      fields(data, 'type', 'task')
      return { type, task: slug(data.task, 'task id') }
    case 'abandon': {
      fields(data, 'type', 'attempt')
      const attempt = string(data.attempt, 'attempt id', true, 32)
      if (!ID.test(attempt)) bad('Expected a 32-character lowercase hexadecimal attempt ID')
      return { type, attempt }
    }
    case 'deliver': {
      fields(data, 'type', 'task', 'commit', 'evidence')
      const commit = string(data.commit, 'commit', true, 64)
      if (!SHA.test(commit)) bad('Expected a full Git commit SHA')
      return { type, task: slug(data.task, 'task id'), commit: commit.toLowerCase(), evidence: string(data.evidence, 'evidence') }
    }
    case 'steer':
    case 'checkpoint':
    case 'ask':
      fields(data, 'type', 'task', 'text')
      return {
        type,
        task: type === 'ask' && data.task === '' ? '' : slug(data.task, 'task id'),
        text: string(data.text, 'text', type !== 'checkpoint'),
      }
    case 'answer':
      fields(data, 'type', 'decision', 'text')
      return { type, decision: string(data.decision, 'decision id', true, 128), text: string(data.text, 'text', true) }
    case 'extend': {
      fields(data, 'type', 'minutes', 'attempts')
      const minutes = integer(data.minutes, 'minutes', 0, 1440)
      const attempts = integer(data.attempts, 'attempts', 0, 100)
      if (!minutes && !attempts) bad('Increase the time or attempt limit')
      return { type, minutes, attempts }
    }
    default:
      bad('Unknown team action')
  }
}

function newTeam(repo: string, clone: string, objective: Objective, base: string): Team {
  return {
    id: randomBytes(16).toString('hex'),
    repo,
    clone,
    rev: 0,
    objective,
    phase: 'draft',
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
}

function repoFile(repo: string): string {
  return createHash('sha256').update(repo).digest('hex') + '.json'
}

async function privateDir(path: string) {
  await mkdir(path, { mode: 0o700, recursive: true })
  if (!(await lstat(path)).isDirectory()) throw new ServiceError(500, 'Invalid manager data directory')
  await chmod(path, 0o700)
}

async function atomicJson(path: string, json: string) {
  const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`
  const file = await open(temporary, 'wx', 0o600)
  try {
    try {
      await file.writeFile(json)
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}

// SQLite holds the process lock. Closing or dying releases it at the OS level.
export async function lockManager(dir: string): Promise<() => void> {
  await privateDir(dir)
  const path = join(dir, 'manager.lock')
  const file = await open(path, 'a', 0o600)
  await file.close()
  const { DatabaseSync } = await import('node:sqlite')
  const lock = new DatabaseSync(path)
  try {
    lock.exec('BEGIN EXCLUSIVE')
  } catch {
    lock.close()
    throw new ServiceError(503, 'Manager data is locked by another process')
  }
  return () => lock.close()
}

function reply(res: ServerResponse, status: number, data: TeamView | { error: string }) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(data))
}

async function body(req: IncomingMessage): Promise<unknown> {
  if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    throw new ServiceError(415, 'Expected application/json')
  }
  if (Number(req.headers['content-length']) > BODY_LIMIT) throw new ServiceError(413, 'Request is too large')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > BODY_LIMIT) throw new ServiceError(413, 'Request is too large')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch {
    bad('Invalid JSON')
  }
}

export async function createTeamService(dir: string, deps: Dependencies) {
  const archive = join(dir, 'archive')
  await privateDir(dir)
  await privateDir(archive)
  const teams = new Map<string, Team>()
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !/^[0-9a-f]{64}\.json$/.test(entry.name)) continue
    const saved = JSON.parse(await readFile(join(dir, entry.name), 'utf8')) as Team
    if (
      !saved ||
      typeof saved.repo !== 'string' ||
      repoFile(saved.repo) !== entry.name ||
      !ID.test(saved.id) ||
      typeof saved.clone !== 'string' ||
      !isAbsolute(saved.clone) ||
      !SHA.test(saved.base) ||
      !Number.isSafeInteger(saved.rev) ||
      saved.rev < 1
    ) {
      throw new ServiceError(500, 'Invalid saved milestone')
    }
    teams.set(saved.repo, saved)
  }

  const queue = new Map<string, Promise<unknown>>()
  const ticking = new Set<string>()
  let closing = false
  const expectedAuth = Buffer.from(`Bearer ${deps.token}`)
  const redact = (text: string) => text.replaceAll(deps.token, '[redacted]')

  async function serial<T>(repo: string, work: () => Promise<T>): Promise<T> {
    const current = (queue.get(repo) ?? Promise.resolve()).catch(() => {}).then(work)
    queue.set(repo, current)
    try {
      return await current
    } finally {
      if (queue.get(repo) === current) queue.delete(repo)
    }
  }

  function cloneFor(projects: Project[], repo: string, saved?: Team): string {
    const project = projects.find(
      (project) =>
        project.repo === repo &&
        project.clone &&
        isAbsolute(project.clone) &&
        !project.no_git &&
        !project.members?.length &&
        (!saved || saved.clone === project.clone),
    )
    if (!project?.clone) throw new ServiceError(404, 'No authorized local Git clone for this project')
    return project.clone
  }

  async function save(team: Team): Promise<void> {
    const previous = teams.get(team.repo)
    const snapshot = redact(JSON.stringify(team))
    if (previous && snapshot === JSON.stringify(previous)) return
    const rev = Math.max(team.rev, previous?.rev ?? 0) + 1
    const json = redact(JSON.stringify({ ...team, rev }))
    if (previous && previous.id !== team.id) {
      if (previous.phase !== 'complete') throw new ServiceError(409, 'A milestone is already active')
      await write(join(archive, `${previous.id}.json`), JSON.stringify(previous))
    }
    await write(join(dir, repoFile(team.repo)), json)
    teams.set(team.repo, JSON.parse(json) as Team)
    team.rev = rev
  }

  async function write(path: string, json: string) {
    try {
      await atomicJson(path, json)
    } catch {
      throw new ServiceError(500, 'Could not save milestone data')
    }
  }

  function runtime(team: Team): Runtime {
    return { ...deps.runtime(team), save, now: deps.now }
  }

  async function change(repo: string, rev: number, request: Action, projects: Project[], machines: string[]) {
    const current = teams.get(repo)
    if (rev !== (current?.rev ?? 0)) throw new ServiceError(409, 'Milestone changed. Reload and retry.')
    if (request.type === 'save') {
      const known = await deps.agents()
      if (!known.includes(request.objective.agent) || !known.includes(request.objective.verifier)) bad('Unknown agent')
      if (!current || current.phase === 'complete') {
        const clone = cloneFor(projects, repo)
        const base = await deps.head(clone).catch(() => '')
        if (!SHA.test(base)) throw new ServiceError(422, 'Could not resolve the local clone HEAD')
        await save(newTeam(repo, clone, request.objective, base.toLowerCase()))
        return
      }
    }
    if (!current) throw new ServiceError(409, 'Save an objective first')
    cloneFor(projects, repo, current)
    if (request.type === 'approve') {
      if (request.tasks.some((task) => !machines.includes(task.machine))) bad('Unknown machine')
      if (request.tasks.some((task) => task.machine !== 'local' && task.depends.length > 0)) {
        bad('Tasks with dependencies must run on the local machine')
      }
    }
    const team = structuredClone(current)
    try {
      await deps.act(team, request, runtime(team))
    } catch (error) {
      if (error instanceof ServiceError) throw error
      if (error instanceof Error) throw new ServiceError(409, redact(error.message).slice(0, 1000))
      throw error
    }
    await save(team)
  }

  function view(repo: string, machines: string[]): TeamView {
    return { team: teams.get(repo) ?? null, machines, now: deps.now() }
  }

  async function respond(req: IncomingMessage, res: ServerResponse, authority: string) {
    try {
      if (req.headersDistinct.host?.length !== 1 || req.headers.host !== authority) {
        throw new ServiceError(403, 'Unexpected Host')
      }
      const origins = req.headersDistinct.origin
      if ((origins || req.method === 'POST') && (origins?.length !== 1 || origins[0] !== `http://${authority}`)) {
        throw new ServiceError(403, 'Unexpected Origin')
      }
      const auth = Buffer.from(req.headers.authorization ?? '')
      if (
        req.headersDistinct.authorization?.length !== 1 ||
        auth.length !== expectedAuth.length ||
        !timingSafeEqual(auth, expectedAuth)
      ) {
        throw new ServiceError(401, 'Open the manager with its local daemon URL')
      }
      if (req.headersDistinct['x-silt-request']?.length !== 1 || req.headers['x-silt-request'] !== '1') {
        throw new ServiceError(403, 'Missing Silt request header')
      }
      const url = new URL(req.url ?? '/team', `http://${authority}`)
      let repo: string
      let mutation: { rev: number; action: Action } | undefined
      if (req.method === 'GET') {
        if (url.searchParams.size !== 1) bad('Expected one repo query parameter')
        repo = string(url.searchParams.get('repo'), 'repo', true, 4096)
      } else if (req.method === 'POST') {
        if (url.searchParams.size) bad('POST takes its repo in the JSON body')
        const data = object(await body(req))
        fields(data, 'repo', 'rev', 'action')
        if (JSON.stringify(data).includes(deps.token)) bad('Request contains the daemon credential')
        repo = string(data.repo, 'repo', true, 4096)
        mutation = { rev: integer(data.rev, 'revision', 0, Number.MAX_SAFE_INTEGER), action: action(data.action) }
      } else {
        res.setHeader('Allow', 'GET, POST')
        throw new ServiceError(405, 'Use GET or POST')
      }
      if (closing) throw new ServiceError(503, 'Manager is shutting down')
      const result = await serial(repo, async () => {
        const projects = await deps.projects()
        cloneFor(projects, repo)
        const machines = [...new Set(['local', ...deps.machines(repo)])]
        if (mutation) await change(repo, mutation.rev, mutation.action, projects, machines)
        else cloneFor(projects, repo, teams.get(repo))
        return view(repo, machines)
      })
      reply(res, 200, result)
    } catch (error) {
      req.resume()
      if (!(error instanceof ServiceError)) deps.report('Manager request failed')
      reply(res, error instanceof ServiceError ? error.status : 500, {
        error: error instanceof ServiceError ? redact(error.message) : 'Manager request failed',
      })
    }
  }

  async function tick() {
    if (closing) return
    const repos = [...teams.values()].filter((team) => team.phase !== 'complete' && !ticking.has(team.repo))
    if (!repos.length) return
    for (const { repo } of repos) ticking.add(repo)
    const projects = await deps.projects().catch(() => {
      deps.report('Manager could not read local daemon projects')
      return null
    })
    if (!projects || closing) {
      for (const { repo } of repos) ticking.delete(repo)
      return
    }
    await Promise.all(
      repos.map(({ repo }) =>
        serial(repo, async () => {
          try {
            const saved = teams.get(repo)
            if (!saved || saved.phase === 'complete') return
            cloneFor(projects, repo, saved)
            const team = structuredClone(saved)
            await deps.step(team, runtime(team))
            await save(team)
          } catch {
            deps.report('Manager could not advance a saved milestone')
          } finally {
            ticking.delete(repo)
          }
        }),
      ),
    )
  }

  async function close() {
    closing = true
    await Promise.allSettled(queue.values())
  }

  return { respond, tick, close }
}

export function daemonFrom(output: string): { origin: string; token: string } {
  let url: URL
  try {
    url = new URL(output.trim())
  } catch {
    throw new ServiceError(502, 'Silt did not return a local daemon URL')
  }
  const fragment = new URLSearchParams(url.hash.slice(1))
  const token = fragment.get('token') ?? ''
  if (
    url.protocol !== 'http:' ||
    url.hostname !== LOOPBACK ||
    !url.port ||
    url.username ||
    url.password ||
    fragment.size !== 1 ||
    !/^[a-z0-9_-]{16,256}$/i.test(token)
  ) {
    throw new ServiceError(502, 'Silt did not return a valid local daemon URL')
  }
  return { origin: url.origin, token }
}

async function daemonRead(origin: string, token: string, path: '/api/projects' | '/api/agents'): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(origin + path, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    })
  } catch {
    throw new ServiceError(502, 'Could not reach the local Silt daemon')
  }
  if (response.status === 401 || response.status === 403) {
    throw new ServiceError(401, 'The local daemon rejected its token. Restart the manager.')
  }
  if (!response.ok) throw new ServiceError(502, 'The local daemon request failed')
  return response.json().catch(() => {
    throw new ServiceError(502, 'The local daemon returned invalid JSON')
  })
}

async function main() {
  const web = fileURLToPath(new URL('../', import.meta.url))
  const localAppData = process.platform === 'win32' && process.env.LOCALAPPDATA
  const siltHome = resolve(
    process.env.SILT_HOME ??
      (localAppData
        ? join(localAppData, 'silt', 'data')
        : join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), 'silt')),
  )
  const dir = join(siltHome, 'team-manager')
  const root = await realpath(join(web, '..'))
  function requireOutsideCheckout(path: string) {
    const fromRoot = relative(root, path)
    if (!isAbsolute(fromRoot) && !fromRoot.startsWith('..' + sep)) {
      throw new ServiceError(500, 'Manager data must be outside the Silt checkout')
    }
  }
  requireOutsideCheckout(dir)
  await mkdir(siltHome, { recursive: true, mode: 0o700 })
  requireOutsideCheckout(join(await realpath(siltHome), 'team-manager'))

  const unlock = await lockManager(dir)
  try {
    const silt = process.env.SILT || 'silt'
    const executable = silt.includes('/') || silt.includes('\\') ? resolve(silt) : silt
    const { stdout } = await promisify(execFile)(executable, ['open', '--no-browser'], {
      cwd: parse(siltHome).root,
      env: { ...process.env, SILT_HOME: siltHome },
      timeout: 30_000,
      maxBuffer: 64 * 1024,
    }).catch(() => {
      throw new ServiceError(502, 'Could not open the installed Silt daemon')
    })
    const { origin, token } = daemonFrom(stdout)
    async function projects(): Promise<Project[]> {
      const value = await daemonRead(origin, token, '/api/projects')
      if (
        !Array.isArray(value) ||
        value.some(
          (p) =>
            !p ||
            typeof p.repo !== 'string' ||
            (p.clone !== null && typeof p.clone !== 'string') ||
            (p.members !== undefined && !Array.isArray(p.members)),
        )
      ) {
        throw new ServiceError(502, 'The local daemon returned invalid projects')
      }
      return value
    }
    async function agents(): Promise<string[]> {
      const value = (await daemonRead(origin, token, '/api/agents')) as { agents?: { id: string }[] } | null
      if (!Array.isArray(value?.agents) || value.agents.some((agent) => typeof agent?.id !== 'string')) {
        throw new ServiceError(502, 'The local daemon returned invalid agents')
      }
      return value.agents.map((agent) => agent.id)
    }
    await projects()
    process.env.SILT_DAEMON_URL = origin
    process.env.SILT_HOME = siltHome
    const [
      { createServer },
      { act, step },
      { documents },
      { head, integrate, deliver, verifyDelivery },
      { makeAdapter },
      { machines, remoteAdapter },
    ] = await Promise.all([
      import('vite'),
      import('./engine.ts'),
      import('./context.ts'),
      import('./git.ts'),
      import('./adapter.ts'),
      import('./remote.ts'),
    ])
    const service = await createTeamService(dir, {
      token,
      projects,
      agents,
      machines,
      head,
      act,
      step,
      now: Date.now,
      report: (message) => console.error(message),
      runtime(team) {
        const local = makeAdapter(origin, token, team.clone)
        const adapter = (machine: string) => (machine === 'local' ? local : remoteAdapter(team.repo, team.clone))
        return {
          launch: (request) => {
            const preset = request.role === 'planner' ? 'plan' : team.objective.preset
            if (
              request.clone !== team.clone ||
              !SHA.test(request.base) ||
              request.preset !== preset ||
              !machines(team.repo).concat('local').includes(request.machine)
            ) {
              throw new ServiceError(422, 'Invalid launch configuration')
            }
            return adapter(request.machine).launch(request)
          },
          recover: (run) => adapter(run.machine).recover(run),
          observe: (run) => adapter(run.machine).observe(run),
          steer: (run, message) => adapter(run.machine).steer(run, message),
          stop: (run) => adapter(run.machine).stop(run),
          documents,
          integrate,
          deliver,
          verifyDelivery,
        }
      },
    })
    const port = Number(process.env.PORT ?? 5173)
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ServiceError(500, 'Invalid manager port')
    const authority = `${LOOPBACK}:${port}`
    const vite = await createServer({
      root: web,
      appType: 'spa',
      server: {
        host: LOOPBACK,
        port,
        strictPort: true,
        cors: false,
        open: false,
        fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/team-manager/**'] },
      },
      plugins: [
        {
          name: 'silt-team-manager',
          configureServer(server) {
            server.middlewares.use((req, res, next) => {
              if (req.url !== '/team' && !req.url?.startsWith('/team?')) return next()
              void service.respond(req, res, authority)
            })
          },
        },
      ],
    })
    try {
      await vite.listen()
    } catch {
      await vite.close()
      throw new ServiceError(500, 'Could not bind the loopback manager port')
    }
    await new Promise<void>((done) => {
      const pending = new Set<Promise<void>>()
      const tick = () => {
        const work = service.tick().finally(() => pending.delete(work))
        pending.add(work)
      }
      const interval = setInterval(tick, 4000)
      function stop() {
        process.off('SIGINT', stop)
        process.off('SIGTERM', stop)
        clearInterval(interval)
        void Promise.allSettled([service.close(), vite.close(), ...pending]).then(() => done())
      }
      process.on('SIGINT', stop)
      process.on('SIGTERM', stop)
      console.log(`http://${authority}/manager#token=${encodeURIComponent(token)}`)
      tick()
    })
  } finally {
    unlock()
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof ServiceError ? error.message : 'Could not start the Silt manager')
    process.exitCode = 1
  })
}
