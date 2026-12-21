import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { api, type HistoryEntry, type McpOffer, type McpServerView } from '../api'
import { byRun, catalogueSize, mcpCalls, toolLabel } from '../mcpUsage'
import { keys, message } from '../query'
import { hosted, onLan } from '../served'

const summary = 'cursor-pointer py-1 font-mono wrap-anywhere hover:text-accent-fg'
const block = 'max-h-60 overflow-auto whitespace-pre-wrap rounded-md bg-elevated p-2 text-xs wrap-anywhere'

function Offered({ rows, used }: { rows: McpOffer[]; used: Set<string> }) {
  const [unused, setUnused] = useState(false)
  return (
    <details>
      <summary className={summary}>Offered tools · {new Date(rows[0].time_ms).toLocaleString()}</summary>
      <label className="flex items-center gap-2 py-2">
        <input type="checkbox" checked={unused} onChange={(event) => setUnused(event.target.checked)} />
        Only tools with no call in this thread
      </label>
      {rows.map(({ server, names, bytes, time_ms }, index) => {
        const shown = unused ? names.filter((name) => !used.has('mcp__' + server + '__' + name)) : names
        return (
          <details key={index} className="pl-2">
            <summary className={summary}>
              {server} · {shown.length} of {names.length} · {new Date(time_ms).toLocaleTimeString()}
            </summary>
            <p className="text-fg-2">Full list {catalogueSize(bytes)} at 4 bytes per token. Actual context use is unknown.</p>
            <ul className="max-h-60 overflow-auto font-mono wrap-anywhere">
              {shown.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
          </details>
        )
      })}
    </details>
  )
}

export function ThreadMcp({ thread, entries, complete }: { thread: string; entries: HistoryEntry[]; complete: boolean }) {
  const local = !hosted() && !onLan()
  const offers = useQuery({
    queryKey: ['thread', thread, 'mcp-offers'],
    queryFn: () => api.mcpOffers(thread),
    enabled: local,
    retry: false,
    refetchInterval: local ? 15000 : false,
  })
  const groups = useMemo(() => mcpCalls(entries), [entries])
  const used = new Set(groups.keys())
  const runs = byRun(local ? (offers.data ?? []) : [])
  if (!groups.size && !runs.length && !offers.error) return null
  return (
    <section aria-label="MCP tools" className="flex flex-col gap-2 text-xs">
      <h2 className="font-mono text-2xs tracking-[0.06em] text-fg-2 uppercase">
        MCP · {groups.size} tools used · {[...groups.values()].reduce((sum, calls) => sum + calls.length, 0)} calls
      </h2>
      {!complete && <p className="text-fg-2">Counts cover loaded history. Load earlier entries to include older calls.</p>}
      {[...groups].map(([name, calls]) => {
        const failed = calls.filter((call) => call.result?.outcome?.failed).length
        return (
          <details key={name}>
            <summary className={summary}>
              {toolLabel(name)} · {calls.length}
              {failed > 0 && <span className="text-danger"> · {failed} failed</span>}
            </summary>
            {calls.map(({ entry, result }) => (
              <details key={entry.index} className="pl-2">
                <summary className={summary}>
                  {entry.side ?? 'Main'} · {new Date(entry.time_ms).toLocaleTimeString()} ·{' '}
                  {result ? (result.outcome?.failed ? 'Failed' : 'Returned') : 'No result recorded'}
                  {result && result.time_ms >= entry.time_ms && ' · ' + (result.time_ms - entry.time_ms) + ' ms'}
                </summary>
                <pre className={block}>{entry.text || entry.tool?.subject || 'Input unavailable'}</pre>
                {result && <pre className={block}>{result.text || 'Empty result'}</pre>}
                {result?.cut && <p>Output shortened in history.</p>}
              </details>
            ))}
          </details>
        )
      })}
      {local && offers.error && <p className="text-danger">{message(offers.error)}</p>}
      {runs.length > 0 && <p className="text-fg-2">Recent lists from this machine, grouped by run. Calls above span runs.</p>}
      {runs.map((rows) => (
        <Offered key={rows[0].run} rows={rows} used={used} />
      ))}
    </section>
  )
}

type Definition = { name: string; description: string | null; inputSchema?: unknown; rule?: string }

function Definitions({ source, tools, filter }: { source: string; tools: Definition[]; filter: string }) {
  const matches = tools.filter((tool) => [source, tool.name, tool.description].join(' ').toLowerCase().includes(filter))
  if (!matches.length) return null
  return (
    <div className="border-t border-line-subtle py-2">
      <h3 className="font-medium wrap-anywhere">
        {source} · {matches.length} of {tools.length}
      </h3>
      {matches.map((tool) => (
        <details key={tool.name}>
          <summary className={summary}>
            {tool.name} {tool.rule && <span className="text-fg-2">· {tool.rule}</span>}
          </summary>
          <p className="whitespace-pre-wrap wrap-anywhere">{tool.description}</p>
          {tool.inputSchema != null && <pre className={block}>{JSON.stringify(tool.inputSchema, null, 2)}</pre>}
        </details>
      ))}
    </div>
  )
}

function ServerTools({ view, filter }: { view: McpServerView; filter: string }) {
  const { server } = view
  const tools = useQuery({
    queryKey: keys.mcpTools(server.name),
    queryFn: () => api.mcpServerTools(server.name),
    retry: false,
    refetchOnWindowFocus: false,
  })
  if (tools.error) return <p className="text-danger">{server.name} · {message(tools.error)}</p>
  if (!tools.data) return <p>Listing {server.name}…</p>
  const size = new TextEncoder().encode(
    JSON.stringify(tools.data.map(({ name, description, input_schema }) => ({ name, description, inputSchema: input_schema }))),
  ).length
  const definitions = tools.data.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.input_schema,
    rule: (tool.read_only ? 'reads' : 'acts') + ' · ' + (server.rules[tool.name] ?? (tool.read_only ? 'allow' : 'ask')),
  }))
  return (
    <>
      <Definitions source={server.name} tools={definitions} filter={filter} />
      {!filter && (
        <Link to="/settings/plugins/mcp" search={{ name: server.name }} className="text-accent-fg">
          Manage {server.name} · full list {catalogueSize(size)} (4 bytes/token)
        </Link>
      )}
    </>
  )
}

function Catalogue({ views }: { views: McpServerView[] }) {
  const [search, setSearch] = useState('')
  const [list, setList] = useState(false)
  const builtins = useQuery({ queryKey: ['mcp-builtins'], queryFn: api.mcpBuiltins })
  const plugins = useQuery({ queryKey: keys.plugins, queryFn: api.plugins })
  const filter = search.trim().toLowerCase()
  return (
    <div className="flex flex-col gap-2">
      <input
        type="search"
        aria-label="Search MCP tools"
        placeholder="Search names, servers and descriptions"
        className="rounded-md border border-line bg-elevated px-3 py-2 text-sm"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <p className="text-fg-2">Built-ins and plugin actions vary by workspace. Thread Details shows recorded offers.</p>
      {views.length > 0 && !list && (
        <button type="button" className="text-left text-accent-fg" onClick={() => setList(true)}>
          Include configured servers (starts local servers and contacts remote ones)
        </button>
      )}
      {list && views.map((view) => <ServerTools key={view.server.name} view={view} filter={filter} />)}
      {builtins.error && <p className="text-danger">{message(builtins.error)}</p>}
      <Definitions source="Silt" tools={builtins.data ?? []} filter={filter} />
      {plugins.error && <p className="text-danger">{message(plugins.error)}</p>}
      {plugins.data?.map(({ installed, manifest }) => (
        <Definitions
          key={installed.id}
          source={installed.id}
          filter={filter}
          tools={(manifest?.actions ?? []).map((action) => ({
            name: action.id,
            description: action.description,
            rule: 'default ' + action.default,
          }))}
        />
      ))}
    </div>
  )
}

export function McpCatalogue({ views }: { views: McpServerView[] }) {
  const [open, setOpen] = useState(false)
  return (
    <details className="text-xs" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className={summary}>Browse MCP tools</summary>
      {open && <Catalogue views={views} />}
    </details>
  )
}
