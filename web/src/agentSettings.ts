import type { AgentChoiceItem, AgentSetting, RouterModel } from './api'

/** By its tag, or by its id where the agent tags none. */
export function isModel(setting: AgentSetting): boolean {
  return setting.category === 'model' || (setting.category === null && setting.id === 'model')
}

/** How hard the agent thinks, by its tag or a name agents give it. */
export function isEffort(setting: AgentSetting): boolean {
  return setting.category === 'thought_level' || /^(effort|reasoning|thinking)/i.test(setting.id)
}

/**
 * Which context window the model runs with, such as Copilot's `contextTier` (200K or 1M), which it tags with no
 * category: by its id or its name.
 */
export function isContext(setting: AgentSetting): boolean {
  return !isModel(setting) && !isEffort(setting) && (/context/i.test(setting.id) || /context/i.test(setting.name))
}

/** Its name where it's listed on its own, the same for every agent's model and effort. */
export function settingLabel(setting: AgentSetting): string {
  return isModel(setting) ? 'Model' : isEffort(setting) ? 'Effort' : setting.name
}

/**
 * Where an effort choice sits among the agent's levels, for one bar per level. The agent's own default, which leaves
 * the level to it, isn't a level: it's `null` and isn't counted.
 */
export function effortLevel(choices: AgentChoiceItem[], id: string): { at: number | null; of: number } {
  const levels = choices.filter((choice) => !isDefaultEffort(choice))
  const at = levels.findIndex((choice) => choice.id === id)
  return { at: at < 0 ? null : at, of: levels.length }
}

function isDefaultEffort(choice: AgentChoiceItem): boolean {
  return /^(default|auto)$/i.test(choice.id) || /^(default|auto)$/i.test(choice.name)
}

/** OpenRouter's efforts from the least reasoning to the most; one it doesn't know goes last. */
const ROUTER_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const rank = (effort: string) => (ROUTER_EFFORTS.includes(effort) ? ROUTER_EFFORTS.indexOf(effort) : ROUTER_EFFORTS.length)

function routerEffortName(effort: string): string {
  if (effort === 'none') return 'Off'
  if (effort === 'xhigh') return 'Extra high'
  return effort.charAt(0).toUpperCase() + effort.slice(1)
}

/**
 * Silt's own agent on OpenRouter before it starts: its settings with how hard the chosen model reasons, as the
 * catalogue lists it, named and ordered as the running agent offers it. The choice made for a model that doesn't take
 * it falls back to the one kept, else the model's default. Unchanged while the model isn't in the catalogue.
 */
export function withRouterEffort(
  settings: AgentSetting[],
  value: (setting: AgentSetting) => string,
  model: RouterModel | undefined,
): { settings: AgentSetting[]; value: (setting: AgentSetting) => string } {
  if (!model) return { settings, value }
  const rest = settings.filter((setting) => !isEffort(setting))
  if (!model.efforts.length) return { settings: rest, value }
  const kept = settings.find(isEffort)
  const efforts = [...model.efforts].sort((a, b) => rank(a) - rank(b))
  const takes = (effort: string | undefined) => effort !== undefined && efforts.includes(effort)
  const current = takes(kept?.current) ? kept!.current : (model.default_effort ?? model.efforts[0])
  const effort: AgentSetting = {
    id: 'reasoning',
    name: 'Reasoning',
    category: 'thought_level',
    current,
    choices: efforts.map((id) => ({ id, name: routerEffortName(id), description: null })),
  }
  return {
    settings: [...rest, effort],
    value: (setting) => {
      if (!isEffort(setting)) return value(setting)
      const chosen = value(setting)
      return takes(chosen) ? chosen : current
    },
  }
}
