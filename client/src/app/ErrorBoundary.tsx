import { Component, type ReactNode } from 'react';
import { Button } from '../ui/Button';
import { errorMessage } from '../ui/errorMessage';
import { PageFrame } from './PageFrame';
import { libraryHref } from './routes';

interface ErrorBoundaryProps {
  readonly children: ReactNode;
  /** Changing it leaves the error behind: the failed page is no longer shown. */
  readonly page: string;
}

interface ErrorBoundaryState {
  readonly error: unknown;
  readonly failed: boolean;
  readonly page: string;
}

/** Replaces a page that failed while rendering, so that one defect does not leave a blank window. */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null, failed: false, page: this.props.page };

  static getDerivedStateFromError(error: unknown): Partial<ErrorBoundaryState> {
    return { error, failed: true };
  }

  static getDerivedStateFromProps(props: ErrorBoundaryProps, state: ErrorBoundaryState): Partial<ErrorBoundaryState> | null {
    return props.page === state.page ? null : { error: null, failed: false, page: props.page };
  }

  override render(): ReactNode {
    const { error, failed } = this.state;
    if (!failed) return this.props.children;
    return (
      <PageFrame>
        <h1>This page stopped working</h1>
        <p role="alert">{errorMessage(error)}</p>
        <p>
          Everything that was saved before stays stored on this device. Text you were still typing may have to be entered
          again.
        </p>
        <div>
          <Button variant="primary" onClick={() => location.reload()}>
            Reload
          </Button>
        </div>
        <p>
          <a href={libraryHref}>Go to your documents</a>
        </p>
      </PageFrame>
    );
  }
}
