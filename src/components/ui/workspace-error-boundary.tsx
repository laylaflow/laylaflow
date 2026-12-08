'use client'

import { Component, type ErrorInfo, type ReactNode } from 'react'

type Props = {
  children: ReactNode
  workspaceName: string
  resetKey?: string | number | null
}

type State = {
  hasError: boolean
  retryVersion: number
}

/** Isolates a failing workspace panel without taking down the rest of the application shell. */
export class WorkspaceErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, retryVersion: 0 }

  static getDerivedStateFromError(): Partial<State> {
    return { hasError: true }
  }

  componentDidCatch(_error: Error, info: ErrorInfo) {
    // Never print the exception message: provider/API errors can contain user data or credentials.
    if (process.env.NODE_ENV !== 'production') {
      console.error('Workspace render boundary caught an error', { componentStack: info.componentStack })
    }
  }

  componentDidUpdate(previousProps: Props) {
    if (previousProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState(state => ({ hasError: false, retryVersion: state.retryVersion + 1 }))
    }
  }

  private retry = () => {
    this.setState(state => ({ hasError: false, retryVersion: state.retryVersion + 1 }))
  }

  private returnToDashboard = () => {
    window.location.assign('/app')
  }

  render() {
    if (this.state.hasError) {
      return (
        <section role="alert" aria-live="assertive" className="flex h-full min-h-[240px] w-full items-center justify-center overflow-auto bg-slate-50 p-6">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="mb-3 text-sm font-semibold text-rose-700">{this.props.workspaceName} unavailable</div>
            <h2 className="text-lg font-semibold text-slate-900">This workspace encountered an unexpected error.</h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">The rest of LaylaFlow is still available. Try loading this workspace again or return to your dashboard.</p>
            <div className="mt-5 flex flex-wrap gap-2">
              <button type="button" onClick={this.retry} className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500">Try again</button>
              <button type="button" onClick={this.returnToDashboard} className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500">Return to dashboard</button>
            </div>
          </div>
        </section>
      )
    }
    return <div key={this.state.retryVersion} className="h-full min-h-0 w-full">{this.props.children}</div>
  }
}
