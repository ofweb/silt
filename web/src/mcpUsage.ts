import type { HistoryEntry, McpOffer } from './api'

type Call = { entry: HistoryEntry; result?: HistoryEntry }

export function mcpCalls(entries: HistoryEntry[]) {
  const groups = new Map<string, Call[]>()
  const pending = new Map<string, Call>()
  for (const entry of entries) {
    if (entry.rewound || entry.origin !== 'own') continue
    const { tool, outcome, side } = entry
    if (tool) {
      const key = JSON.stringify([side, tool.id])
      pending.delete(key)
      const raw = tool.name.replace(/^silt: (?=silt_)/, '')
      const name = raw.startsWith('silt_') ? 'mcp__silt__' + raw : raw
      if (!/^mcp__.+?__.+/.test(name)) continue
      const call = { entry }
      const calls = groups.get(name) ?? []
      calls.push(call)
      groups.set(name, calls)
      pending.set(key, call)
    }
    if (outcome) {
      const key = JSON.stringify([side, outcome.call])
      const call = pending.get(key)
      if (call) call.result = entry
      pending.delete(key)
    }
  }
  return groups
}

export function byRun(offers: McpOffer[]) {
  const runs = new Map<string, McpOffer[]>()
  for (const offer of offers) {
    const rows = runs.get(offer.run) ?? []
    rows.push(offer)
    runs.set(offer.run, rows)
  }
  return [...runs.values()].reverse()
}

export function toolLabel(name: string) {
  return name.replace(/^mcp__(.+?)__/, '$1.')
}

export function catalogueSize(bytes: number) {
  return '≈' + Math.ceil(bytes / 4).toLocaleString() + ' tokens'
}
