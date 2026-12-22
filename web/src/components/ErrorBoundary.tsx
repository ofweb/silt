import { Component, type ReactNode } from 'react'
import { tell } from '../pageLog'
import { Banner, Button } from '../ui'

type Props = { children: ReactNode; path?: string; connected?: boolean }

type State = Pick<Props, 'path' | 'connected'> & { error: Error | null }

/** Keeps one panel's failure from taking the whole app down. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, path: this.props.path, connected: this.props.connected }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error) {
    tell({ kind: 'error', source: 'ErrorBoundary', message: error.message, stack: error.stack ?? null })
  }

  static getDerivedStateFromProps({ path, connected }: Props, previous: State) {
    if (path === previous.path && connected === previous.connected) return null
    const retry = path !== previous.path || connected
    return { path, connected, error: retry ? null : previous.error }
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="p-4">
        <Banner tone="danger" urgent>
          <p>This part of the page failed: {this.state.error.message}</p>
          <Button className="mt-2" onClick={() => this.setState({ error: null })}>
            Try again
          </Button>
        </Banner>
      </div>
    )
  }
}
