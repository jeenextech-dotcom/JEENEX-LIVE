import {Component, type ErrorInfo, type ReactNode} from 'react';

interface AppErrorBoundaryProps {
  children: ReactNode;
}

interface AppErrorBoundaryState {
  hasError: boolean;
  message: string | null;
}

export class AppErrorBoundary extends Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  state: AppErrorBoundaryState = {
    hasError: false,
    message: null,
  };

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Unexpected application error.',
    };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.error('JEENEX LIVE application error:', error, errorInfo);
  }

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0A1E4D] px-6 py-10 text-white">
        <div className="w-full max-w-md rounded-2xl bg-white p-6 text-slate-900 shadow-2xl">
          <h1 className="font-display text-xl font-bold text-[#0A1E4D]">
            JEENEX LIVE Recovery
          </h1>
          <p className="mt-2 text-sm text-slate-600">
            Something interrupted the studio startup. Reload the page to restore your session.
          </p>
          {this.state.message && (
            <p className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-700 break-words">
              {this.state.message}
            </p>
          )}
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-5 h-11 w-full rounded-xl bg-[#FF6A00] text-sm font-bold text-white hover:bg-[#E65F00] cursor-pointer"
          >
            Reload JEENEX LIVE
          </button>
        </div>
      </div>
    );
  }
}
