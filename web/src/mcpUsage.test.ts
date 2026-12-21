import { expect, test } from 'vitest'
import type { HistoryEntry } from './api'
import { byRun, catalogueSize, mcpCalls, toolLabel } from './mcpUsage'

function call(name: string, side: string | null = null) {
  return { origin: 'own', side, tool: { id: '1', name } } as HistoryEntry
}

function result(side: string | null, failed: boolean) {
  return { origin: 'own', side, outcome: { call: '1', failed } } as HistoryEntry
}

test('pairs calls by agent and id and preserves missing results', () => {
  const name = 'mcp__git__search_issues'
  const groups = mcpCalls([call(name), call(name, 'worker'), result('worker', true), result(null, false), call(name)])
  expect(groups.get(name)?.map((item) => item.result?.outcome?.failed)).toEqual([false, true, undefined])
  expect(toolLabel(name)).toBe('git.search_issues')
})

test('filters old history, unrelated commands and rewound results', () => {
  const groups = mcpCalls([
    { ...call('mcp__git__read'), origin: 'inherited' },
    { ...call('mcp__git__read'), origin: 'upstream' },
    { ...call('mcp__git__read'), rewound: true },
    call('shell'),
    call('silt: silt_use_skill'),
    { ...result(null, true), rewound: true },
  ])
  expect([...groups.keys()]).toEqual(['mcp__silt__silt_use_skill'])
  expect(groups.get('mcp__silt__silt_use_skill')?.[0].result).toBeUndefined()
})

test('keeps list changes grouped by run, newest run first', () => {
  const a = { run: 'a', time_ms: 10, server: 'git', names: ['read'], bytes: 42 }
  const b = { ...a, run: 'b' }
  const changed = { ...a, names: [] }
  expect(byRun([a, b, changed])).toEqual([[b], [a, changed]])
  expect(catalogueSize(a.bytes)).toBe('≈11 tokens')
})
