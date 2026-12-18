import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { api } from '../api'
import { AgentSettings } from './AgentSettings'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
function setup() {
  const id = 'deepseek/deepseek-v4-flash'
  const pricing = { prompt: '0.00000007', completion: '0.00000014' }
  vi.spyOn(api, 'routerModels').mockResolvedValue([
    { id, name: 'Flash', pricing, context: 1000000, tools: true },
    { id: 'other/flash', name: 'Other', pricing: {}, context: null, tools: false },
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
        routerWorkspace="default"
        settings={[
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            current: 'default',
            choices: [{ id: 'openrouter/' + id, name: 'Flash', description: null }],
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
