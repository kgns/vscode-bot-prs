import * as vscode from 'vscode';
import { selectRemoteRepo } from './core/remote';
import { repoKey, type RepoRef } from './core/types';
import type { GitAPI, Repository } from './git/api';
import type { HostAdapter } from './hosts/host';

/** A git repository open in VS Code whose remote is on a supported host. */
export interface TrackedRepo {
  /** `rootUri.toString()`, the same string VS Code uses for the `scmProviderRootUri` context key. */
  readonly root: string;
  readonly rootUri: vscode.Uri;
  readonly ref: RepoRef;
  /** `repoKey(ref)`. Several working copies (for example git worktrees) can share one key. */
  readonly key: string;
  readonly adapter: HostAdapter;
}

const REMOTE_CHANGE_DEBOUNCE_MS = 500;

/**
 * Maps the repositories of VS Code's Git extension to host repositories,
 * following repositories as they open and close and remotes as they change.
 */
export class RepoTracker implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;

  private tracked = new Map<string, TrackedRepo>();
  private signature = '';
  private readonly repoSubscriptions = new Map<Repository, vscode.Disposable>();
  private readonly disposables: vscode.Disposable[] = [];
  private debounce: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly git: GitAPI,
    private adapters: readonly HostAdapter[],
    private readonly preferredRemotes: () => readonly string[],
  ) {
    this.disposables.push(
      git.onDidOpenRepository((repository) => {
        this.watch(repository);
        this.rebuild();
      }),
      git.onDidCloseRepository((repository) => {
        this.repoSubscriptions.get(repository)?.dispose();
        this.repoSubscriptions.delete(repository);
        this.rebuild();
      }),
    );
    for (const repository of git.repositories) {
      this.watch(repository);
    }
    this.rebuild();
  }

  /** Tracked repositories sorted by root path. */
  get repos(): readonly TrackedRepo[] {
    return [...this.tracked.values()];
  }

  /** Distinct host repositories, one entry per key. */
  get uniqueRepos(): readonly TrackedRepo[] {
    const byKey = new Map<string, TrackedRepo>();
    for (const repo of this.tracked.values()) {
      if (!byKey.has(repo.key)) {
        byKey.set(repo.key, repo);
      }
    }
    return [...byKey.values()];
  }

  byRoot(root: string): TrackedRepo | undefined {
    return this.tracked.get(root);
  }

  /**
   * The tracked repository that contains `uri`, `null` when the file is in no
   * repository or in one on an unsupported host, and `undefined` when the
   * Git extension doesn't know the URI's scheme.
   */
  forUri(uri: vscode.Uri): TrackedRepo | null | undefined {
    const repository = this.git.getRepository(uri);
    if (repository) {
      return this.tracked.get(repository.rootUri.toString()) ?? null;
    }
    return uri.scheme === 'file' ? null : undefined;
  }

  setAdapters(adapters: readonly HostAdapter[]): void {
    this.adapters = adapters;
    this.signature = '';
    this.rebuild();
  }

  /** Re-reads every repository's remotes and fires `onDidChange` if the result differs. */
  rebuild(): void {
    const preferred = this.preferredRemotes();
    const next = new Map<string, TrackedRepo>();
    const repositories = [...this.git.repositories].sort((a, b) => a.rootUri.fsPath.localeCompare(b.rootUri.fsPath));

    for (const repository of repositories) {
      let adapter: HostAdapter | undefined;
      const ref = selectRemoteRepo(repository.state.remotes, preferred, (host) => {
        adapter = this.adapters.find((candidate) => candidate.matches(host));
        return adapter !== undefined;
      });
      if (ref && adapter) {
        const root = repository.rootUri.toString();
        next.set(root, { root, rootUri: repository.rootUri, ref, key: repoKey(ref), adapter });
      }
    }

    const signature = [...next.values()].map((repo) => `${repo.root}=${repo.adapter.id}:${repo.key}`).join('\n');
    this.tracked = next;
    if (signature !== this.signature) {
      this.signature = signature;
      this.emitter.fire();
    }
  }

  dispose(): void {
    clearTimeout(this.debounce);
    for (const subscription of this.repoSubscriptions.values()) {
      subscription.dispose();
    }
    this.repoSubscriptions.clear();
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.emitter.dispose();
  }

  private watch(repository: Repository): void {
    if (this.repoSubscriptions.has(repository)) {
      return;
    }
    // Repository state changes on every working tree change, so remote
    // changes are picked up with a debounced, cheap re-read.
    this.repoSubscriptions.set(
      repository,
      repository.state.onDidChange(() => {
        clearTimeout(this.debounce);
        this.debounce = setTimeout(() => this.rebuild(), REMOTE_CHANGE_DEBOUNCE_MS);
      }),
    );
  }
}
