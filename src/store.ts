import * as vscode from 'vscode';
import { filterBotPullRequests, groupByBot, type FilterOptions } from './core/grouping';
import { repoKey, type BotGroup, type BotPullRequest, type RepoFetchResult, type RepoRef } from './core/types';
import { SignInRequiredError, type HostAdapter } from './hosts/host';
import type { RepoTracker } from './repoTracker';

/** What the views know about one host repository. */
export type RepoStatus =
  | { readonly kind: 'loading' }
  | { readonly kind: 'signInRequired' }
  | { readonly kind: 'error'; readonly error: string }
  | { readonly kind: 'ok'; readonly webUrl: string; readonly pullRequests: readonly BotPullRequest[]; readonly groups: readonly BotGroup[] };

/**
 * Holds the latest bot pull requests of every tracked repository. Hosts are
 * asked for the configured authors only, so an author change needs a new
 * fetch; the author and draft filters are applied again locally so that the
 * views follow a settings change at once.
 */
export class PullRequestStore implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;

  private results = new Map<string, RepoFetchResult>();
  private signInRequired = new Set<string>();
  private filtered = new Map<string, RepoStatus>();
  private running: Promise<void> | undefined;
  private queued = false;
  private controller = new AbortController();
  private hasCompletedRefresh = false;
  private lastRefreshAt = 0;

  constructor(
    private readonly tracker: RepoTracker,
    private readonly filterOptions: () => FilterOptions,
    private readonly log: vscode.LogOutputChannel,
  ) {}

  /** Time of the last completed refresh, in epoch milliseconds, or 0. */
  get lastRefresh(): number {
    return this.lastRefreshAt;
  }

  /** Adapters that have repositories in the workspace but no session. */
  get adaptersNeedingSignIn(): readonly HostAdapter[] {
    const adapters = new Map<string, HostAdapter>();
    for (const repo of this.tracker.repos) {
      if (this.signInRequired.has(repo.adapter.id)) {
        adapters.set(repo.adapter.id, repo.adapter);
      }
    }
    return [...adapters.values()];
  }

  status(key: string): RepoStatus {
    let status = this.filtered.get(key);
    if (!status) {
      status = this.computeStatus(key);
      this.filtered.set(key, status);
    }
    return status;
  }

  /** Number of bot pull requests of a repository, or `undefined` while it is loading or failed. */
  count(key: string): number | undefined {
    const status = this.status(key);
    return status.kind === 'ok' ? status.pullRequests.length : undefined;
  }

  /** Re-applies the author and draft settings to the fetched data. */
  refilter(): void {
    this.filtered.clear();
    this.emitter.fire();
  }

  /** Fetches all tracked repositories. Calls made while a refresh runs are merged into one follow-up refresh. */
  refresh(): Promise<void> {
    if (this.running) {
      this.queued = true;
      return this.running;
    }
    this.running = this.runRefresh().finally(() => {
      this.running = undefined;
      if (this.queued) {
        this.queued = false;
        void this.refresh();
      }
    });
    return this.running;
  }

  dispose(): void {
    this.controller.abort();
    this.emitter.dispose();
  }

  private async runRefresh(): Promise<void> {
    const repos = this.tracker.uniqueRepos;
    const byAdapter = new Map<HostAdapter, RepoRef[]>();
    for (const repo of repos) {
      const list = byAdapter.get(repo.adapter) ?? [];
      list.push(repo.ref);
      byAdapter.set(repo.adapter, list);
    }

    const results = new Map<string, RepoFetchResult>();
    const signInRequired = new Set<string>();
    const signal = this.controller.signal;

    await Promise.all(
      [...byAdapter.entries()].map(async ([adapter, refs]) => {
        try {
          if (!(await adapter.hasSession())) {
            signInRequired.add(adapter.id);
            return;
          }
          const fetched = await adapter.fetchBotPullRequests(refs, this.filterOptions().authors, signal);
          const failed: string[] = [];
          for (const [key, result] of fetched) {
            results.set(key, result);
            if (!result.ok) {
              failed.push(`${key}: ${result.error}`);
            }
          }
          this.log.info(`${adapter.label}: fetched ${refs.length} repositories`);
          if (failed.length > 0) {
            this.log.warn(`${adapter.label}: couldn't load ${failed.length} repositories:\n  ${failed.join('\n  ')}`);
          }
        } catch (error) {
          if (signal.aborted) {
            return;
          }
          if (error instanceof SignInRequiredError) {
            signInRequired.add(adapter.id);
            this.log.warn(`${adapter.label}: ${error.message}`);
            return;
          }
          const message = error instanceof Error ? error.message : String(error);
          this.log.error(`${adapter.label}: ${message}`);
          // Keep showing the last good data of each repository and report the
          // error only for repositories that have none.
          for (const ref of refs) {
            const key = repoKey(ref);
            const previous = this.results.get(key);
            results.set(key, previous?.ok ? previous : { ok: false, error: message });
          }
        }
      }),
    );

    if (signal.aborted) {
      return;
    }
    this.results = results;
    this.signInRequired = signInRequired;
    this.filtered.clear();
    this.hasCompletedRefresh = true;
    this.lastRefreshAt = Date.now();
    this.emitter.fire();
  }

  private computeStatus(key: string): RepoStatus {
    const repo = this.tracker.uniqueRepos.find((candidate) => candidate.key === key);
    if (repo && this.signInRequired.has(repo.adapter.id)) {
      return { kind: 'signInRequired' };
    }
    const result = this.results.get(key);
    if (!result) {
      return this.hasCompletedRefresh && !repo ? { kind: 'error', error: 'Repository is not tracked' } : { kind: 'loading' };
    }
    if (!result.ok) {
      return { kind: 'error', error: result.error };
    }
    const options = this.filterOptions();
    const pullRequests = filterBotPullRequests(result.pullRequests, options);
    return { kind: 'ok', webUrl: result.webUrl, pullRequests, groups: groupByBot(pullRequests, options.authors) };
  }
}
