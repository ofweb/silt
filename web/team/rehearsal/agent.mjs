import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { createInterface } from 'node:readline'

const task = {
  id: 'delivery',
  title: 'Write the rehearsal delivery',
  instructions: 'Create delivery.txt with the rehearsal marker.',
  depends: [],
  machine: 'local',
}
const marker = 'Delivered by the rehearsal worker.\n'
const wrongMarker = process.env.REHEARSAL_WRONG_MARKER
const feedback = process.env.REHEARSAL_CORRECTION_FEEDBACK
const sessions = new Map()
const modes = ['code', 'plan'].map((id) => ({ id, name: id === 'plan' ? 'Plan' : 'Code' }))

function git(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function isolatedCheckout(cwd) {
  const checkout = realpathSync(cwd)
  const repo = realpathSync(process.env.REHEARSAL_REPO)
  const underFixture = relative(realpathSync(process.env.REHEARSAL_ROOT), checkout)
  if (!underFixture || underFixture === '..' || underFixture.startsWith(`..${sep}`) || isAbsolute(underFixture)) {
    throw new Error('Checkout is outside the rehearsal fixture')
  }
  if (checkout === repo || git(checkout, 'rev-parse', '--show-toplevel') !== checkout) {
    throw new Error('Expected an isolated Git checkout')
  }
  return checkout
}

function result(session, prompt) {
  const text = prompt
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
  const role = text.match(/^# Silt milestone (planner|worker|verifier|manager)[ \t]*$/m)?.[1]
  if (!role) throw new Error('Missing milestone role heading')
  if (process.env.REHEARSAL_AGENT !== (role === 'verifier' ? 'verifier' : 'worker')) {
    throw new Error('Wrong scripted agent for role')
  }
  const cwd = isolatedCheckout(session.cwd)
  const base = git(cwd, 'rev-parse', 'HEAD')
  appendFileSync(process.env.REHEARSAL_RUNS, `${JSON.stringify({ role, cwd, base })}\n`)
  switch (role) {
    case 'planner':
      if (session.mode !== 'plan') throw new Error('Planner did not enter Plan mode')
      return { summary: 'One offline delivery task.', tasks: [task] }
    case 'worker': {
      if (session.mode === 'plan') throw new Error('Worker is in Plan mode')
      const file = join(cwd, 'delivery.txt')
      const correcting = base !== process.env.REHEARSAL_BASE
      if (correcting) {
        if (!wrongMarker || !feedback || !text.includes(feedback) || readFileSync(file, 'utf8') !== wrongMarker) {
          throw new Error('Correction worker needs the rejected file and specific verifier feedback')
        }
        if (git(process.env.REHEARSAL_REPO, 'for-each-ref', '--format=%(refname)', 'refs/heads') !== 'refs/heads/main') {
          throw new Error('A branch was created before the correction')
        }
      } else if (!text.includes(task.instructions)) {
        throw new Error('Missing initial worker assignment')
      }
      writeFileSync(file, correcting ? marker : wrongMarker || marker, { flag: correcting ? 'w' : 'wx' })
      git(cwd, 'add', '--', 'delivery.txt')
      git(
        cwd,
        '-c',
        'user.name=Silt Rehearsal',
        '-c',
        'user.email=rehearsal@example.invalid',
        'commit',
        '-m',
        'test: deliver rehearsal marker',
      )
      return { summary: 'Committed the rehearsal marker.', commit: git(cwd, 'rev-parse', 'HEAD') }
    }
    case 'verifier': {
      const passed = readFileSync(join(cwd, 'delivery.txt'), 'utf8') === marker
      return {
        summary: passed ? 'Checked the rehearsal marker.' : feedback,
        passed,
        docsReview: 'No documentation changes needed.',
      }
    }
    case 'manager':
      return { summary: 'The rehearsal delivery is ready for human review.' }
  }
}

function send(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) continue
  try {
    let reply
    switch (method) {
      case 'initialize':
        reply = { protocolVersion: 1, agentCapabilities: {}, authMethods: [] }
        break
      case 'session/new': {
        const sessionId = `rehearsal-${sessions.size + 1}`
        sessions.set(sessionId, { cwd: params.cwd, mode: 'code' })
        reply = { sessionId, modes: { currentModeId: 'code', availableModes: modes } }
        break
      }
      case 'session/set_mode':
        if (!modes.some(({ id: mode }) => mode === params.modeId)) throw new Error('Unknown mode')
        sessions.get(params.sessionId).mode = params.modeId
        reply = {}
        break
      case 'session/prompt': {
        const answer = result(sessions.get(params.sessionId), params.prompt)
        send({
          method: 'session/update',
          params: {
            sessionId: params.sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: '```json\n' + JSON.stringify(answer) + '\n```' },
            },
          },
        })
        reply = { stopReason: 'end_turn' }
        break
      }
      default:
        send({ id, error: { code: -32601, message: 'Method not found' } })
        continue
    }
    send({ id, result: reply })
  } catch (error) {
    send({ id, error: { code: -32603, message: error.message } })
  }
}
