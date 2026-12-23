import * as vscode from 'vscode';

/** Delay for `soon()`. Repositories keep opening for a few seconds after startup; this merges them into one fetch. */
const SOON_DELAY_MS = 2_000;

/**
 * Calls `refresh` every `intervalMs()` while the window is focused. Ticks that
 * fall while the window is in the background are skipped, and a refresh runs
 * as soon as the window is focused again if the data is older than the interval.
 */
export class Poller implements vscode.Disposable {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private soonTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly disposables: vscode.Disposable[];
  private disposed = false;

  constructor(
    private readonly refresh: () => Promise<void>,
    private readonly lastRefresh: () => number,
    private readonly intervalMs: () => number,
  ) {
    this.disposables = [
      vscode.window.onDidChangeWindowState((state) => {
        if (state.focused && this.isStale()) {
          this.now();
        }
      }),
    ];
  }

  /** Refreshes now and restarts the interval. */
  now(): void {
    clearTimeout(this.soonTimer);
    this.soonTimer = undefined;
    void this.run();
  }

  /** Refreshes after a short delay, merging bursts of calls (for example several repositories opening at startup). */
  soon(): void {
    clearTimeout(this.soonTimer);
    this.soonTimer = setTimeout(() => this.now(), SOON_DELAY_MS);
  }

  /** Restarts the interval, e.g. after the interval setting changed. */
  reschedule(): void {
    this.schedule();
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    clearTimeout(this.soonTimer);
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
  }

  private async run(): Promise<void> {
    clearTimeout(this.timer);
    try {
      await this.refresh();
    } finally {
      this.schedule();
    }
  }

  private schedule(): void {
    if (this.disposed) {
      return;
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (vscode.window.state.focused) {
        void this.run();
      } else {
        this.schedule();
      }
    }, this.intervalMs());
  }

  private isStale(): boolean {
    return Date.now() - this.lastRefresh() >= this.intervalMs();
  }
}
