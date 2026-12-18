import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { api } from '../api'
import { AgentSettings } from './AgentSettings'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
function setup(native = false) {
  const id = 'deepseek/deepseek-v4-flash'
  const pricing = { prompt: '0.00000007', completion: '0.00000014' }
  vi.spyOn(api, 'routerModels').mockResolvedValue([
    { id, name: 'Flash', pricing, context: 1000000, tools: true, efforts: ['high', 'low'], default_effort: 'high' },
    { id: 'other/flash', name: 'Other', pricing: {}, context: null, tools: false, efforts: [], default_effort: null },
  ])
  vi.spyOn(api, 'routerProviders').mockResolvedValue([{ name: 'Provider', pricing }])
  vi.spyOn(api, 'routerAccount').mockResolvedValue({
    balance: 17,
    management: true,
    daily: 0,
    weekly: 1,
    monthly: 2,
    remaining: 4,
  })
  const onSetting = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AgentSettings
        nativeRouter={native}
        routerWorkspace="default"
        settings={[
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            current: native ? '' : 'default',
            choices: native ? [] : [{ id: 'openrouter/' + id, name: 'Flash', description: null }],
          },
        ]}
        onSetting={onSetting}
      />
    </QueryClientProvider>,
  )
  expect(api.routerModels).not.toHaveBeenCalled()
  return onSetting
}

test('browse, compare and pick the exact model offered by this agent', async () => {
  const change = setup()
  fireEvent.click(screen.getByRole('button', { name: 'OpenRouter' }))
  expect(await screen.findByText('$17.00')).toBeInTheDocument()
  expect(screen.getByText(/Key budget remaining/)).toHaveTextContent('$4.00')
  fireEvent.click(screen.getByRole('checkbox'))
  expect(screen.queryByText('Other')).toBeNull()
  fireEvent.click(screen.getByText('Flash'))
  expect(await screen.findByText('Provider')).toBeInTheDocument()
  expect(screen.getByText('$0.07 / $0.14 / —')).toBeInTheDocument()
  fireEvent.click(screen.getByText(/Use model/))
  expect(change).toHaveBeenCalledWith('model', 'openrouter/deepseek/deepseek-v4-flash')
})

test('catalogue survives denied billing and does not substitute another model', async () => {
  const change = setup()
  vi.mocked(api.routerAccount).mockRejectedValue(new Error('Access denied'))
  fireEvent.click(screen.getByRole('button', { name: 'OpenRouter' }))
  expect(await screen.findByText('Access denied')).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('Search OpenRouter'), { target: { value: 'OTHER/' } })
  expect(screen.queryByText('Flash')).toBeNull()
  fireEvent.click(screen.getByText('Other'))
  expect(await screen.findByText(/does not list/)).toBeInTheDocument()
  expect(screen.queryByText(/Use model/)).toBeNull()
  expect(change).not.toHaveBeenCalled()
})

test('the built-in remote agent chooses a tool model without an installed agent catalogue', async () => {
  const change = setup(true)
  fireEvent.click(screen.getByText('Choose OpenRouter model'))
  await screen.findByText('Flash')
  expect(screen.queryByText('Other')).toBeNull()
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(screen.getByText('Other'))
  expect(await screen.findByText(/requires a model/)).toBeInTheDocument()
  fireEvent.click(screen.getByText(/← Models/))
  fireEvent.click(screen.getByText('Flash'))
  fireEvent.click(await screen.findByText(/Use model/))
  expect(change).toHaveBeenCalledWith('model', 'openrouter/deepseek/deepseek-v4-flash')
})

test('the built-in remote agent chooses how hard the model reasons before it starts', () => {
  const onSetting = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AgentSettings
        nativeRouter
        routerWorkspace="default"
        settings={[
          { id: 'model', name: 'OpenRouter', category: 'model', current: 'openrouter/deepseek/deepseek-v4-flash', choices: [] },
          {
            id: 'reasoning',
            name: 'Reasoning',
            category: 'thought_level',
            current: 'high',
            choices: [
              { id: 'low', name: 'Low', description: null },
              { id: 'high', name: 'High', description: null },
            ],
          },
        ]}
        onSetting={onSetting}
      />
    </QueryClientProvider>,
  )
  expect(screen.getByText('deepseek/deepseek-v4-flash')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'effort: High' }))
  fireEvent.click(screen.getByRole('radio', { name: /Low/ }))
  expect(onSetting).toHaveBeenCalledWith('reasoning', 'low')
})
