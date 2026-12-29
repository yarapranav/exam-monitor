import { Component, type ErrorInfo, type ReactNode } from 'react';

/** Shows a message with a way out instead of a blank page when a screen crashes. */
export default class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="flex min-h-screen items-center justify-center bg-neutral-50 p-6">
        <div className="card w-full max-w-md p-6">
          <h1 className="text-base font-semibold text-neutral-950">Something went wrong</h1>
          <p className="mt-1 text-sm text-neutral-600">This page hit an unexpected error. Saved answers are kept on the server, and an exam timer keeps running.</p>
          <pre className="mt-4 max-h-32 overflow-auto whitespace-pre-wrap rounded border border-neutral-200 bg-neutral-50 p-3 font-mono text-xs text-neutral-700">{error.message}</pre>
          <div className="mt-5 flex gap-2">
            <button className="btn-primary" onClick={() => window.location.reload()}>Reload page</button>
            <a className="btn-secondary" href="/">Go to home</a>
          </div>
        </div>
      </div>
    );
  }
}
