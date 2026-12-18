import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, type AgentSetting, type RouterPrice } from '../api'
import { Popover } from '../ui'
import { GHOST_CHIP } from './ChipSelect'

type Props = { native?: boolean; workspace: string; model: AgentSetting; onPick: (id: string) => void }

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 })
const money = (n: number | null) => (n === null ? '—' : usd.format(n))
function rate(raw?: string) {
  const n = Number(raw)
  return typeof raw === 'string' && raw.trim() && Number.isFinite(n) && n >= 0 ? money(n * 1e6) : '—'
}
function prices(p: RouterPrice) {
  return rate(p?.prompt) + ' / ' + rate(p?.completion)
}

export function OpenRouter(props: Props) {
  return (
    <Popover
      trigger={props.native ? props.model.current.replace(/^openrouter\//, '') || 'Choose OpenRouter model' : 'OpenRouter'}
      label="OpenRouter"
      triggerClassName={GHOST_CHIP}
      panelClassName="w-[28rem] max-w-[calc(100vw-1rem)] p-3"
    >
      {(close) => (
        <Catalogue
          {...props}
          onPick={(id) => {
            props.onPick(id)
            close()
          }}
        />
      )}
    </Popover>
  )
}

function Catalogue({ workspace, model, onPick, native }: Props) {
  const [search, setSearch] = useState('')
  const [selected, select] = useState('')
  const [available, filter] = useState(!!native)
  const models = useQuery({
    queryKey: ['openrouter', workspace, 'models'],
    queryFn: () => api.routerModels(workspace),
    staleTime: 60000,
    retry: false,
  })
  const account = useQuery({
    queryKey: ['openrouter', workspace, 'account'],
    queryFn: () => api.routerAccount(workspace),
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  })
  const providers = useQuery({
    queryKey: ['openrouter', workspace, 'providers', selected],
    queryFn: () => api.routerProviders(workspace, selected),
    enabled: !!selected,
    retry: false,
  })
  const choices = new Set(model.choices.map((c) => c.id))
  const offered = (m: { id: string; tools: boolean }) => (native ? m.tools : choices.has('openrouter/' + m.id))
  const match = search.trim().toLowerCase()
  const rows = (models.data ?? []).filter(
    (m) => (!available || offered(m)) && (m.name + ' ' + m.id).toLowerCase().includes(match),
  )
  const detail = models.data?.find((m) => m.id === selected)
  const a = account.data
  return (
    <div className="flex h-[min(32rem,70dvh)] flex-col gap-2 overflow-y-auto text-xs text-fg-2">
      <div className="flex items-center justify-between">
        <strong className="text-sm text-fg-1">OpenRouter</strong>
        <button
          type="button"
          className="text-accent-fg"
          disabled={account.isFetching || models.isFetching || providers.isFetching}
          onClick={() => {
            void account.refetch()
            void models.refetch()
            if (selected) void providers.refetch()
          }}
        >
          Refresh
        </button>
      </div>
      {account.error ? (
        <p>{account.error.message}</p>
      ) : a === null ? (
        <p>
          Add a 1Password reference in{' '}
          <a className="text-accent-fg" href="/settings/openrouter">
            Settings › OpenRouter
          </a>{' '}
          or set OPENROUTER_API_KEY.
        </p>
      ) : a ? (
        <div className="rounded-sm bg-surface-2 p-2 tabular-nums">
          <div className="flex justify-between">
            <span>Balance · {a.management ? 'management key' : 'inference key'}</span>
            <strong>{a.balance === null ? 'Unavailable' : money(a.balance)}</strong>
          </div>
          <div>
            Key spend · Today {money(a.daily)} · Week {money(a.weekly)} · Month {money(a.monthly)}
          </div>
          {a.billing_error && <p>Check the billing reference and Billing read permission.</p>}
          {a.remaining !== null && <div>Key budget remaining {money(a.remaining)}</div>}
        </div>
      ) : (
        <span>Checking credits…</span>
      )}
      {models.error ? (
        <p>{models.error.message}</p>
      ) : models.isPending ? (
        <p>Loading models…</p>
      ) : selected ? (
        <>
          <button type="button" className="self-start text-accent-fg" onClick={() => select('')}>
            ← Models
          </button>
          {detail ? (
            <>
              <strong className="text-sm text-fg-1">{detail.name}</strong>
              <span className="break-all">
                {detail.id} · {detail.context?.toLocaleString() ?? 'Unknown'} context ·{' '}
                {detail.tools ? 'Tools' : 'Tools unlisted'}
              </span>
              <span>Providers · Input / output / cached input per 1M tokens</span>
              <div className="min-h-12 overflow-y-auto">
                {providers.error ? (
                  <p>{providers.error.message}</p>
                ) : providers.isPending ? (
                  'Loading providers…'
                ) : providers.data?.length ? (
                  providers.data.map((p, i) => (
                    <div key={i} className="flex justify-between gap-2 border-t border-line-subtle py-1 tabular-nums">
                      <span>{p.name}</span>
                      <span>
                        {prices(p.pricing)} / {rate(p.pricing?.input_cache_read)}
                      </span>
                    </div>
                  ))
                ) : (
                  'No providers listed'
                )}
              </div>
              {offered(detail) ? (
                <button
                  type="button"
                  className="rounded-sm bg-accent-tint p-2 text-accent-fg"
                  onClick={() => onPick('openrouter/' + detail.id)}
                >
                  {native ? 'Use model · OpenRouter routes requests' : 'Use model · Agent controls routing'}
                </button>
              ) : (
                <p>
                  {native
                    ? 'Silt requires a model that lists tool support.'
                    : 'This agent does not list this OpenRouter model. Check its connection or choose another agent.'}
                </p>
              )}
            </>
          ) : (
            <p>Model no longer listed.</p>
          )}
        </>
      ) : (
        <>
          <input
            aria-label="Search OpenRouter"
            placeholder="Search models or IDs"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault()
            }}
            className="rounded-sm border border-line bg-elevated p-2 text-sm text-fg-1"
          />
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={available} onChange={(e) => filter(e.target.checked)} />
            {native ? 'Only models with tool support' : 'Only models offered by this agent'}
          </label>
          <div className="flex justify-between text-fg-3">
            <span>{rows.length} models</span>
            <span>From · Input / output per 1M tokens</span>
          </div>
          <div className="min-h-16 overflow-y-auto">
            {rows.map((m) => (
              <button
                key={m.id}
                type="button"
                className="flex w-full items-center justify-between gap-2 border-t border-line-subtle py-2 text-left hover:bg-surface-2"
                onClick={() => select(m.id)}
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium text-fg-1">{m.name}</span>
                  <span className="block truncate text-fg-3">{m.id}</span>
                </span>
                <span className="shrink-0 tabular-nums">{prices(m.pricing)}</span>
              </button>
            ))}
            {!rows.length && <p>No matching models</p>}
          </div>
        </>
      )}
    </div>
  )
}
