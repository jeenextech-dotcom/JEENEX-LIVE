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
      <div className="flex min-h-screen items-center justify-center studio-canvas px-6 py-10 text-white">
        <div className="w-full max-w-md rounded-2xl studio-glass p-6 text-slate-100 shadow-2xl">
          <h1 className="font-display text-xl font-bold text-white">
            JEENEX LIVE Recovery
          </h1>
          <p className="mt-2 text-sm text-slate-300">
            Something interrupted the studio startup. Reload the page to restore your session.
          </p>
          {this.state.message && (
            <p className="mt-3 rounded-xl border border-white/10 bg-[#040B1D]/80 p-3 font-mono text-xs text-rose-300 break-words">
              {this.state.message}
            </p>
          )}
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="btn-studio-orange mt-5 h-11 w-full rounded-xl text-sm font-bold cursor-pointer"
          >
            Reload JEENEX LIVE
          </button>
        </div>
      </div>
    );
  }
}
