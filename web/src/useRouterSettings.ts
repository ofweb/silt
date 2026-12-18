import { useQuery } from '@tanstack/react-query'
import { api, type AgentSetting } from './api'
import { isModel, withRouterEffort } from './agentSettings'
import { hosted, onLan } from './served'

/**
 * The settings Silt's own agent starts on OpenRouter with: with how hard the chosen model reasons, from the catalogue,
 * so it can be chosen before the agent runs. Others' are as given.
 */
export function useRouterSettings(
  native: boolean,
  workspace: string | undefined,
  settings: AgentSetting[],
  value: (setting: AgentSetting) => string,
) {
  const model = settings.find(isModel)
  const id = native && model ? value(model).replace(/^openrouter\//, '') : ''
  const models = useQuery({
    queryKey: ['openrouter', workspace, 'models'],
    queryFn: () => api.routerModels(workspace!),
    enabled: !!id && !!workspace && !hosted() && !onLan(),
    staleTime: 60000,
    retry: false,
  })
  return id
    ? withRouterEffort(
        settings,
        value,
        models.data?.find((m) => m.id === id),
      )
    : { settings, value }
}
