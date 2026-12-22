import { Component, type ReactNode } from 'react';

/**
 * Without this, one failing part leaves a completely empty page. The usual reason is a tab that was open while the
 * console was updated: it asks for a file that no longer exists.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="center">
        <div className="door" role="alert">
          <h1>This page stopped working</h1>
          <p>The console may have been updated while this tab was open. Your VMs aren't affected.</p>
          <button className="primary" onClick={() => location.reload()}>Reload the page</button>
        </div>
      </main>
    );
  }
}
