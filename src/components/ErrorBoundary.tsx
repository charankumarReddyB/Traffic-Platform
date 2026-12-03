import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export default class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected application error occurred.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('ErrorBoundary caught error:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      let friendly = this.state.message;
      try {
        const parsed = JSON.parse(this.state.message);
        if (parsed && typeof parsed.error === 'string') {
          friendly = `Firestore ${parsed.operationType ?? 'operation'} on "${parsed.path ?? 'unknown'}" failed: ${parsed.error}`;
        }
      } catch {
        // Not structured JSON error
      }

      return (
        <div className="min-h-screen bg-slate-50 dark:bg-slate-950 px-6 py-12 text-slate-900 dark:text-slate-100">
          <div className="mx-auto max-w-2xl rounded-lg border border-red-200 dark:border-red-900/60 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
              <div className="space-y-1">
                <h1 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Application Error / Access Denied
                </h1>
                <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300 break-words">{friendly}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, message: '' })}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Dismiss and Continue
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
