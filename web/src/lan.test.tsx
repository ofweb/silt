import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { api, ApiError } from './api'
import { useLanUnpaired } from './lan'

test.each([0, 401, 503])('phone identity failure with status %i only asks for pairing on 401', async (status) => {
  const meta = document.createElement('meta')
  meta.name = 'silt-served-by'
  meta.content = 'lan'
  document.head.append(meta)
  const client = new QueryClient()
  const request = vi.spyOn(api, 'lanMe').mockRejectedValue(Object.assign(new ApiError(), { status }))
  try {
    const { result } = renderHook(useLanUnpaired, {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    })
    await waitFor(() => expect(client.getQueryState(['lan-me'])?.status).toBe('error'))
    await waitFor(() => expect(result.current).toBe(status === 401))
  } finally {
    request.mockRestore()
    meta.remove()
    client.clear()
  }
})
