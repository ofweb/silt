import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { api } from '../api'
import { OpenRouterSettings } from './OpenRouterSettings'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

async function setup(inference = '') {
  vi.spyOn(api, 'routerSetup').mockResolvedValue({
    refs: { inference, billing: '' },
    installed: false,
    installer: true,
    legacy: true,
    op: true,
  })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <OpenRouterSettings />
    </QueryClientProvider>,
  )
  return screen.findByLabelText('Inference key reference')
}

test('rejects pasted keys and only checks 1Password on request', async () => {
  const check = vi.spyOn(api, 'checkRouter').mockResolvedValue(true)
  const save = vi.spyOn(api, 'saveRouter').mockResolvedValue(true)
  const input = await setup()
  expect(screen.getByText(/old openrouter-billing-key/)).toBeTruthy()
  fireEvent.change(input, { target: { value: 'sk-or-secret' } })
  fireEvent.click(screen.getByText('Save references'))
  fireEvent.click(screen.getByText('Check 1Password'))
  expect(save).not.toHaveBeenCalled()
  expect(check).not.toHaveBeenCalled()
  const inference = 'op://Personal/OpenRouter/key'
  fireEvent.change(input, { target: { value: inference } })
  fireEvent.click(screen.getByText('Check 1Password'))
  await screen.findByText(/1Password returned/)
  expect(check).toHaveBeenCalledWith({ inference, billing: '' })
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Save references'))
  await screen.findByText(/References saved/)
  expect(save).toHaveBeenCalledWith({ inference, billing: '' })
})

test('disconnect clears both references and installation failures are visible', async () => {
  const save = vi.spyOn(api, 'saveRouter').mockResolvedValue(true)
  vi.spyOn(api, 'installPi').mockRejectedValue(new Error('Offline'))
  await setup('op://Private/OpenRouter/key')
  fireEvent.click(screen.getByText('Disconnect'))
  await screen.findByText(/References removed/)
  expect(save).toHaveBeenCalledWith({ inference: '', billing: '' })
  fireEvent.click(await screen.findByText('Install Pi and OpenMA'))
  await screen.findByText('Offline')
})
