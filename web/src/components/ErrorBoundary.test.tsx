import { render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { ErrorBoundary } from './ErrorBoundary'

function Panel({ broken }: { broken: boolean }) {
  if (broken) throw new Error('failed to render')
  return <p>Ready</p>
}

test('a failed page retries on reconnect or navigation, without looping on a persistent error', () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const page = (path: string, connected: boolean, broken: boolean) => (
    <ErrorBoundary path={path} connected={connected}>
      <Panel broken={broken} />
    </ErrorBoundary>
  )
  try {
    const { rerender } = render(page('/', false, true))
    rerender(page('/', false, false))
    expect(screen.queryByText('Ready')).toBeNull()
    rerender(page('/', true, false))
    expect(screen.getByText('Ready')).toBeTruthy()
    rerender(page('/', true, true))
    rerender(page('/', false, false))
    expect(screen.queryByText('Ready')).toBeNull()
    rerender(page('/inbox', false, false))
    expect(screen.getByText('Ready')).toBeTruthy()
  } finally {
    logged.mockRestore()
  }
})
