import { spawn } from 'node:child_process'
import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { isAbsolute, join, posix } from 'node:path'
import type { Attempt, Observation, Runtime } from '../src/teamContract.ts'

type Adapter = Pick<Runtime, 'launch' | 'observe' | 'steer' | 'stop'> & {
  recover(run: Attempt): Promise<string | null>
}
type Machine = { alias: string; clone: string }
type Config = Map<string, Map<string, Machine>>

export type RemoteTransport = {
  ssh(alias: string, command: string, input?: string): Promise<string>
  git(clone: string, args: string[], ssh?: boolean): Promise<string>
}

export class RemoteConnectionError extends Error {
  constructor() {
    super('Could not connect to the configured SSH machine')
  }
}

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const THREAD = /^[0-9a-f]{32}$/
const ORIGIN = /^[0-9a-f]{1,64}$/
const ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/
const MAX_CONFIG = 64 * 1024
const MAX_OUTPUT = 4 * 1024 * 1024
const SSH_OPTIONS = [
  'BatchMode=yes',
  'StrictHostKeyChecking=yes',
  'ForwardAgent=no',
  'ForwardX11=no',
  'ClearAllForwardings=yes',
  'ControlPath=none',
  'ControlMaster=no',
  'RequestTTY=no',
  'PermitLocalCommand=no',
  'UpdateHostKeys=no',
  'ConnectTimeout=8',
  'ServerAliveInterval=5',
  'ServerAliveCountMax=2',
].flatMap((option) => ['-o', option])

function object(value: unknown): Record<string, unknown> {
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('Expected an object')
  return value as Record<string, unknown>
}

function hasAsciiControl(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code < 32 || code === 127) return true
  }
  return false
}

export function parseRemoteConfig(text: string): Config {
  const config: Config = new Map()
  try {
    for (const [repo, value] of Object.entries(object(JSON.parse(text)))) {
      if (!repo || repo.length > 1024 || hasAsciiControl(repo)) throw new Error()
      const machines = new Map<string, Machine>()
      for (const [alias, clone] of Object.entries(object(value))) {
        if (
          !ALIAS.test(alias) ||
          alias.toLowerCase() === 'local' ||
          typeof clone !== 'string' ||
          clone.length > 2048 ||
          !clone.startsWith('/') ||
          clone
            .split('/')
            .slice(1)
            .some((part) => !part || part === '.' || part === '..') ||
          hasAsciiControl(clone)
        )
          throw new Error()
        machines.set(alias, { alias, clone })
      }
      config.set(repo, machines)
    }
  } catch {
    throw new Error('Invalid Silt team SSH configuration')
  }
  return config
}

function readConfig(): Config {
  const configHome = process.env.XDG_CONFIG_HOME
  const root = configHome && isAbsolute(configHome) ? configHome : join(homedir(), '.config')
  const directory = join(root, 'silt')
  const uid = userInfo().uid
  try {
    const dir = lstatSync(directory)
    if (!dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o022) !== 0) throw new Error()
    const fd = openSync(join(directory, 'team-remotes.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const file = fstatSync(fd)
      if (!file.isFile() || file.uid !== uid || (file.mode & 0o022) !== 0 || file.size > MAX_CONFIG) throw new Error()
      const text = readFileSync(fd, 'utf8')
      if (Buffer.byteLength(text) > MAX_CONFIG) throw new Error()
      return parseRemoteConfig(text)
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map()
    throw new Error('Invalid Silt team SSH configuration')
  }
}

export function machines(repo: string): string[] {
  return ['local', ...(readConfig().get(repo)?.keys() ?? [])]
}

function quote(value: string): string {
  if (value.includes('\0')) throw new Error('Invalid command argument')
  return "'" + value.replaceAll("'", "'\\''") + "'"
}

function command(args: string[]): string {
  return args.map(quote).join(' ')
}

function script(body: string, ...args: string[]): string {
  return command(['sh', '-ec', body, 'silt-team', ...args])
}

function execute(program: string, args: string[], env: NodeJS.ProcessEnv, input = '', sshFetch = false): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { env, timeout: 30_000, killSignal: 'SIGKILL', stdio: ['pipe', 'pipe', 'ignore'] })
    const chunks: Buffer[] = []
    let size = 0
    const failure = () => reject(new Error('Silt remote command failed'))
    const disconnected = () => reject(new RemoteConnectionError())
    child.on('error', program === 'ssh' || sshFetch ? disconnected : failure)
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_OUTPUT) {
        child.kill('SIGKILL')
        failure()
      } else {
        chunks.push(chunk)
      }
    })
    child.stdin.on('error', failure)
    child.stdin.end(input)
    child.on('close', (code) => {
      if (code === 0 && size <= MAX_OUTPUT) resolve(Buffer.concat(chunks).toString('utf8'))
      else if (sshFetch || (program === 'ssh' && (code === 255 || code === null))) disconnected()
      else failure()
    })
  })
}

const transport: RemoteTransport = {
  ssh: (alias, cmd, input) => execute('ssh', [...SSH_OPTIONS, '--', alias, cmd], process.env, input),
  git: (clone, args, ssh) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
    env.GIT_NO_LAZY_FETCH = '1'
    env.GIT_TERMINAL_PROMPT = '0'
    if (ssh) {
      env.GIT_SSH_VARIANT = 'ssh'
      env.GIT_SSH_COMMAND = command(['ssh', ...SSH_OPTIONS])
      env.GIT_ALLOW_PROTOCOL = 'ssh'
    }
    return execute('git', ['--no-replace-objects', '-c', 'core.hooksPath=/dev/null', '-C', clone, ...args], env, '', ssh)
  },
}

// Keep the daemon bearer on the remote host and out of curl's arguments.
const API_REQUEST = `
url=$(silt open --no-browser)
case "$url" in http://127.0.0.1:*'#token='*) ;; *) exit 1 ;; esac
address=\${url#http://127.0.0.1:}
port=\${address%%/*}
token=\${address##*#token=}
case "$port" in ''|*[!0-9]*) exit 1 ;; esac
case "$token" in *[!0-9a-f]*) exit 1 ;; esac
test "\${#token}" -eq 32
printf 'header = "Authorization: Bearer %s"\\n' "$token" |
  curl -q --silent --fail --noproxy '*' --proto '=http' --max-time 10 --config - \\
    --header 'X-Silt-Request: 1' --request "$1" "http://127.0.0.1:$port/api/threads/$2/$3"
`

const REMOTE_GIT = `
unset GIT_DIR GIT_COMMON_DIR GIT_WORK_TREE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
export GIT_NO_LAZY_FETCH=1
git_check() { git --no-replace-objects "$@"; }
cd "$1"
test "$(pwd -P)" = "$1"
test "$(git_check rev-parse --show-toplevel)" = "$1"
`

const CHECK_BASE =
  REMOTE_GIT +
  `
test "$(git_check rev-parse --verify "$2^{commit}")" = "$2"
`

const CHECK_CHECKOUT = `
common=$(git_check rev-parse --path-format=absolute --git-common-dir)
checkout="$1/.silt/checkouts/$3"
cd "$checkout"
test "$(pwd -P)" = "$checkout"
test "$(git_check rev-parse --show-toplevel)" = "$checkout"
test "$(git_check rev-parse --path-format=absolute --git-common-dir)" = "$common/silt/clones/$3.git"
test "$(git_check config --local --get silt.ready)" = true
`

const CHECK_RECOVERY =
  CHECK_BASE +
  `
test "$(git_check show-ref --verify --hash "refs/silt/threads/$3")" = "$2"
` +
  CHECK_CHECKOUT

const CHECK_COMMIT =
  CHECK_BASE +
  CHECK_CHECKOUT +
  `
test "$(git_check rev-parse --verify 'HEAD^{commit}')" = "$4"
git_check merge-base --is-ancestor "$2" "$4"
`

function failed(error: string): Observation {
  return { state: 'failed', result: '', error }
}

function lastAssistant(body: Record<string, unknown>, thread: string): string {
  if (body.thread !== thread || !Array.isArray(body.entries)) throw new Error('Invalid remote history')
  for (const value of [...body.entries].reverse()) {
    const entry = object(value)
    if (entry.thread !== thread || entry.origin !== 'own' || entry.rewound !== false) continue
    if (entry.kind === 'assistant' && typeof entry.text === 'string' && entry.text.trim()) return entry.text
    if (entry.kind === 'user' || entry.kind === 'wake' || entry.kind === 'notice') break
  }
  return ''
}

export function makeRemoteAdapter(
  configured: ReadonlyMap<string, Machine>,
  clone: string,
  io: RemoteTransport,
  resultCommit: (result: string) => Promise<string | undefined>,
): Adapter {
  if (!isAbsolute(clone)) throw new Error('Remote import requires an absolute local clone path')

  function target(machine: string, role: string): Machine {
    const config = configured.get(machine)
    if (!config || machine === 'local' || role !== 'worker') throw new Error('Remote runs require a configured worker machine')
    return config
  }

  function runTarget(run: Attempt): Machine {
    if (!THREAD.test(run.thread) || !THREAD.test(run.id) || !SHA.test(run.base)) throw new Error('Invalid remote worker attempt')
    return target(run.machine, run.role)
  }

  function api(machine: Machine, thread: string, endpoint: string, method = 'GET') {
    return io.ssh(machine.alias, script(API_REQUEST, method, thread, endpoint))
  }

  async function importCommit(machine: Machine, run: Attempt, commit: string) {
    if (!SHA.test(commit) || commit === run.base) throw new Error('Invalid remote worker commit')
    const commits: unknown = JSON.parse(await api(machine, run.thread, 'commits'))
    if (
      !Array.isArray(commits) ||
      !commits.some((value) => {
        const entry = object(value)
        return entry.commit === commit && entry.member === null
      })
    )
      throw new Error('Remote commit was not recorded in this thread')

    await io.ssh(machine.alias, script(CHECK_COMMIT, machine.clone, run.base, run.thread, commit))
    const source = `${machine.alias}:${posix.join(machine.clone, '.silt/checkouts', run.thread)}`
    if ((await io.git(clone, ['ls-remote', '--get-url', '--', source])).trim() !== source) {
      throw new Error('Git rewrote the configured SSH source')
    }
    await io.git(
      clone,
      [
        'fetch',
        '--no-tags',
        '--no-recurse-submodules',
        '--no-write-fetch-head',
        '--no-auto-maintenance',
        '--no-prune',
        '--no-prune-tags',
        '--refmap=',
        '--',
        source,
        commit,
      ],
      true,
    )
    if ((await io.git(clone, ['rev-parse', '--verify', `${commit}^{commit}`])).trim() !== commit) {
      throw new Error('Imported object is not the requested commit')
    }
    await io.git(clone, ['merge-base', '--is-ancestor', run.base, commit])
    await io.git(clone, ['update-ref', `refs/silt/team-imports/${run.id}`, commit])
  }

  return {
    async launch(request) {
      const machine = target(request.machine, request.role)
      if (
        !SHA.test(request.base) ||
        !THREAD.test(request.id) ||
        !ORIGIN.test(request.origin) ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(request.agent) ||
        (request.preset !== 'auto' && request.preset !== 'ask_before_commands')
      )
        throw new Error('Invalid remote worker launch')

      try {
        await io.ssh(machine.alias, script(CHECK_BASE, machine.clone, request.base))
      } catch {
        throw new Error('Remote clone must already contain the exact configured base commit')
      }
      const thread = (
        await io.ssh(
          machine.alias,
          command([
            'silt',
            'thread',
            'new',
            '--clone',
            machine.clone,
            '--agent',
            request.agent,
            '--base',
            request.base,
            '--isolated',
            '--preset',
            request.preset === 'auto' ? 'auto' : 'ask',
            `--title=${request.title}`,
            '--label',
            `origin=${request.origin}`,
            '--label',
            'role=worker',
            '--label',
            `attempt=${request.id}`,
            '--no-wait',
            '--print-id',
            '--prompt-file',
            '-',
          ]),
          request.prompt,
        )
      ).trim()
      if (!THREAD.test(thread)) throw new Error('Remote launch did not return a thread ID')
      return thread
    },
    async recover(run) {
      if (!THREAD.test(run.id) || !SHA.test(run.base) || (run.thread && !THREAD.test(run.thread))) {
        throw new Error('Invalid remote worker attempt')
      }
      const machine = target(run.machine, run.role)
      const listing = await io.ssh(
        machine.alias,
        script(REMOTE_GIT + 'silt log --label "attempt=$2" --json\n', machine.clone, run.id),
      )
      let thread: string
      try {
        const matches: unknown = JSON.parse(listing)
        if (!Array.isArray(matches)) throw new Error()
        if (matches.length === 0) return null
        if (matches.length !== 1) throw new Error()
        const match = object(matches[0])
        const labels = object(match.labels)
        if (
          typeof match.id !== 'string' ||
          !THREAD.test(match.id) ||
          (run.thread && match.id !== run.thread) ||
          match.location !== 'here' ||
          match.forked_from !== null ||
          labels.attempt !== run.id ||
          labels.role !== run.role ||
          typeof labels.origin !== 'string' ||
          !ORIGIN.test(labels.origin)
        )
          throw new Error()
        thread = match.id
      } catch {
        throw new Error('Remote recovery did not find a unique, valid worker thread')
      }
      await io.ssh(machine.alias, script(CHECK_RECOVERY, machine.clone, run.base, thread))
      return thread
    },
    async observe(run) {
      let machine: Machine
      try {
        machine = runTarget(run)
        const status = object(
          JSON.parse(await io.ssh(machine.alias, command(['silt', 'thread', 'status', run.thread, '--json']))),
        )
        if (status.thread !== run.thread) return failed('Remote status did not match the worker thread')
        if (status.state === 'error' || status.state === 'stopped') return failed('Remote worker stopped before delivery')
        if (status.state === 'awaiting_permission')
          return { state: 'waiting', result: '', error: 'Remote worker needs permission' }
        if (status.state === 'awaiting_input' || status.waiting_on_owner === true) {
          return { state: 'waiting', result: '', error: 'Remote worker needs input' }
        }
        if (
          status.state === 'working' ||
          status.state === 'starting' ||
          (status.state === 'idle' && typeof status.queued === 'number' && status.queued > 0)
        ) {
          return { state: 'working', result: '', error: '' }
        }
        if (status.state !== 'idle' || status.queued !== 0) return failed('Unknown remote worker status')
      } catch (error) {
        if (error instanceof RemoteConnectionError) throw error
        return failed('Could not read remote worker status')
      }

      let result: string
      try {
        result = lastAssistant(object(JSON.parse(await api(machine, run.thread, 'history?tail=60&whole=true'))), run.thread)
      } catch (error) {
        if (error instanceof RemoteConnectionError) throw error
        return failed('Could not read the remote worker result')
      }
      if (!result) return { state: 'working', result: '', error: '' }
      try {
        const commit = await resultCommit(result)
        if (commit !== undefined) await importCommit(machine, run, commit)
      } catch (error) {
        if (error instanceof RemoteConnectionError) throw error
        return failed('Could not verify and import the remote worker commit')
      }
      return { state: 'finished', result, error: '' }
    },
    async steer(run, text) {
      const machine = runTarget(run)
      await io.ssh(machine.alias, command(['silt', 'thread', 'prompt', run.thread, '--steer', '--file', '-']), text)
    },
    async stop(run) {
      const machine = runTarget(run)
      await api(machine, run.thread, 'agent/stop', 'POST')
    },
  }
}

export function remoteAdapter(repo: string, clone: string): Adapter {
  return makeRemoteAdapter(readConfig().get(repo) ?? new Map(), clone, transport, async (result) => {
    const { parseResult } = await import('./context.ts')
    return parseResult('worker', result).commit
  })
}
