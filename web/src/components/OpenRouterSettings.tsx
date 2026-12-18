import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api, type RouterRefs } from '../api'
import { keys, message } from '../query'
import { SETTINGS_HEADING } from '../settingsContext'
import { Button, Input } from '../ui'

const setupKey = ['openrouter', 'settings']
const empty = { inference: '', billing: '' }

function valid(value: string) {
  if (!value) return true
  const parts = value.slice(5).split('/')
  return (
    value.startsWith('op://') &&
    !value.includes('sk-or-') &&
    !/[?#\\]/.test(value) &&
    [3, 4].includes(parts.length) &&
    parts.every((p) => p && p.trim() === p && p !== '.' && p !== '..')
  )
}

export function OpenRouterSettings() {
  const queries = useQueryClient()
  const setup = useQuery({ queryKey: setupKey, queryFn: api.routerSetup, retry: false })
  const [draft, edit] = useState<RouterRefs>()
  const [busy, setBusy] = useState('')
  const [notice, say] = useState('')
  const [error, fail] = useState('')
  const state = setup.data
  if (!state) return <p>{setup.error ? message(setup.error) : 'Checking OpenRouter settings…'}</p>
  const refs = draft ?? state.refs
  const invalid = !valid(refs.inference) || !valid(refs.billing)
  const active = !!busy
  async function run(action: 'Save' | 'Check' | 'Disconnect' | 'Install') {
    setBusy(action)
    fail('')
    say('')
    try {
      if (action === 'Check') {
        await api.checkRouter(refs)
        say('1Password returned a key for each reference. Open the composer to check usage and credits.')
        return
      }
      if (action === 'Install') {
        await api.installPi()
        say('Pi installed. Choose Pi (OpenMA) in a new thread.')
      } else {
        await api.saveRouter(action === 'Disconnect' ? empty : refs)
        edit(undefined)
        say(
          action === 'Disconnect'
            ? 'References removed. Existing runs keep their access.'
            : 'References saved. Start a new run to use them.',
        )
      }
      await Promise.all([
        queries.invalidateQueries({ queryKey: ['openrouter'] }),
        queries.invalidateQueries({ queryKey: keys.agents }),
      ])
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy('')
    }
  }
  return (
    <div className="flex max-w-2xl flex-col gap-5 text-sm text-fg-2">
      <h2 className={SETTINGS_HEADING}>OpenRouter</h2>
      <section className="flex flex-col gap-3">
        <h3 className="font-medium text-fg-1">1Password</h3>
        <p>
          In 1Password, copy the secret reference for each field. Silt saves the references on this machine. Keep the keys in your
          vault.
        </p>
        {!state.op && <p>Install the 1Password CLI and enable desktop app integration on this machine.</p>}
        {state.legacy && (
          <p role="alert">
            An old openrouter-billing-key file remains in Silt’s data folder. Silt ignores it. Remove it after moving the key to
            your vault.
          </p>
        )}
        {(['inference', 'billing'] as const).map((field) => (
          <label key={field} className="flex flex-col gap-1 text-fg-1">
            {field === 'inference' ? 'Inference key reference' : 'Billing key reference (optional)'}
            <Input
              disabled={active}
              autoComplete="off"
              spellCheck={false}
              value={refs[field]}
              placeholder={'op://Private/OpenRouter/' + field}
              onChange={(e) => {
                edit({ ...refs, [field]: e.target.value })
                fail('')
                say('')
              }}
            />
          </label>
        ))}
        <p>
          Use a management key with Billing → Read Only if your inference key cannot read credits. Check that both keys belong to
          the same account.
        </p>
        <p>
          The inference reference takes priority over OPENROUTER_API_KEY for Silt (OpenRouter), Pi and the account view. Leave it
          blank to use the environment.
        </p>
        {invalid && <p role="alert">Enter an op://vault/item/field reference. Never paste a key here.</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" disabled={active || invalid || !draft} onClick={() => void run('Save')}>
            Save references
          </Button>
          <Button
            disabled={active || invalid || !state.op || (!refs.inference && !refs.billing)}
            onClick={() => void run('Check')}
          >
            {busy === 'Check' ? 'Checking…' : 'Check 1Password'}
          </Button>
          {(state.refs.inference || state.refs.billing) && (
            <Button disabled={active} onClick={() => void run('Disconnect')}>
              Disconnect
            </Button>
          )}
        </div>
      </section>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <section className="flex flex-col items-start gap-3">
        <h3 className="font-medium text-fg-1">Silt (OpenRouter) · Experimental</h3>
        <p>
          Choose Silt (OpenRouter) in a new thread or chat, then pick a model with tool support. Silt runs its built-in agent in
          the sandbox and sends prompts and tool results to OpenRouter. Requires Gateway or Full network access on Linux or macOS.
        </p>
      </section>
      <section className="flex flex-col items-start gap-3">
        <h3 className="font-medium text-fg-1">Pi (OpenMA)</h3>
        <p>
          Pi requires Full access and can edit files and run commands without approval. To use 1Password, enable Silt’s sandbox
          with Gateway or Full network access.
        </p>
        {state.installed ? (
          <p>Pi SDK and OpenMA installed</p>
        ) : (
          <>
            <p>Requires Node.js 22.19 or newer and npm. Downloads Pi SDK 1.5.2 and OpenMA 0.1.9 from npm.</p>
            <Button disabled={active || !state.installer} onClick={() => void run('Install')}>
              {busy === 'Install' ? 'Installing…' : 'Install Pi and OpenMA'}
            </Button>
          </>
        )}
      </section>
    </div>
  )
}
