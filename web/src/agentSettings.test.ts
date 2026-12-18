import { describe, expect, it } from 'vitest'
import type { AgentChoiceItem, AgentSetting, RouterModel } from './api'
import { effortLevel, isContext, withRouterEffort } from './agentSettings'

const choices = (...ids: string[]): AgentChoiceItem[] =>
  ids.map((id) => ({
    id,
    name: id[0].toUpperCase() + id.slice(1),
    description: null,
  }))

describe('effortLevel', () => {
  const claude = choices('default', 'low', 'medium', 'high', 'xhigh', 'max')

  it('gives each level its own place and leaves the default out', () => {
    expect(claude.map((choice) => effortLevel(claude, choice.id))).toEqual([
      { at: null, of: 5 },
      { at: 0, of: 5 },
      { at: 1, of: 5 },
      { at: 2, of: 5 },
      { at: 3, of: 5 },
      { at: 4, of: 5 },
    ])
  })

  it('counts every choice where none is the default', () => {
    expect(effortLevel(choices('low', 'medium', 'high'), 'high')).toEqual({
      at: 2,
      of: 3,
    })
  })

  it('has no level for a choice it no longer lists', () => {
    expect(effortLevel(claude, 'ultra')).toEqual({ at: null, of: 5 })
  })
})

describe('isContext', () => {
  const setting = (id: string, name: string, category: string | null = null): AgentSetting => ({
    id,
    name,
    category,
    current: 'default',
    choices: choices('default'),
  })

  it("finds Copilot's context size by its id or its name", () => {
    expect(isContext(setting('contextTier', 'Context Size'))).toBe(true)
    expect(isContext(setting('tier', 'Context window'))).toBe(true)
  })

  it('leaves the model, the effort and other settings out', () => {
    expect(isContext(setting('model', 'Model', 'model'))).toBe(false)
    expect(isContext(setting('reasoning_effort', 'Reasoning Effort', 'thought_level'))).toBe(false)
    expect(isContext(setting('agent', 'Agent'))).toBe(false)
  })
})

describe('withRouterEffort', () => {
  const model: AgentSetting = {
    id: 'model',
    name: 'OpenRouter',
    category: 'model',
    current: 'openrouter/deepseek/deepseek-v4-flash',
    choices: [],
  }
  const flash = (efforts: string[], default_effort: string | null): RouterModel => ({
    id: 'deepseek/deepseek-v4-flash',
    name: 'Flash',
    pricing: {},
    context: null,
    tools: true,
    efforts,
    default_effort,
  })
  const chosen =
    (picked: Record<string, string>) =>
    (setting: AgentSetting): string =>
      picked[setting.id] ?? setting.current

  it('offers the efforts the model lists, from the least reasoning to the most, at its default', () => {
    const { settings, value } = withRouterEffort([model], chosen({}), flash(['max', 'high', 'low', 'none'], 'high'))
    const effort = settings[1]
    expect(effort.category).toBe('thought_level')
    expect(effort.choices.map((choice) => choice.name)).toEqual(['Off', 'Low', 'High', 'Max'])
    expect(value(effort)).toBe('high')
  })

  it('keeps a choice the model takes and falls back from one it does not', () => {
    const model_ = flash(['max', 'high', 'low', 'none'], 'high')
    const low = withRouterEffort([model], chosen({ reasoning: 'low' }), model_)
    expect(low.value(low.settings[1])).toBe('low')
    const xhigh = withRouterEffort([model], chosen({ reasoning: 'xhigh' }), model_)
    expect(xhigh.value(xhigh.settings[1])).toBe('high')
    const kept = { id: 'reasoning', name: 'Reasoning', category: 'thought_level', current: 'max', choices: [] }
    const again = withRouterEffort([model, kept], chosen({}), model_)
    expect(again.settings).toHaveLength(2)
    expect(again.value(again.settings[1])).toBe('max')
  })

  it('drops the effort for a model that lists none and waits for the catalogue', () => {
    const kept = { id: 'reasoning', name: 'Reasoning', category: 'thought_level', current: 'max', choices: [] }
    expect(withRouterEffort([model, kept], chosen({}), flash([], null)).settings).toEqual([model])
    expect(withRouterEffort([model, kept], chosen({}), undefined).settings).toEqual([model, kept])
  })
})
