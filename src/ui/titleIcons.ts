import * as vscode from 'vscode';
import { countBucket, MAX_COUNT_ICON } from '../core/grouping';
import type { RepoTracker } from '../repoTracker';
import type { PullRequestStore } from '../store';

/** Number of title bar icons: counts 0 to 9 and one for "9+". */
export const ICON_BUCKETS = MAX_COUNT_ICON + 2;

/**
 * Shows each repository's count in the Source Control title bar.
 *
 * Menu icons are static, so `package.json` contributes one command per count
 * (`botPrs.show.0` to `botPrs.show.10`), each shown when the repository's
 * `scmProviderRootUri` is in the context key list for that count. VS Code
 * sets `scmProviderRootUri` per repository row when several repositories are
 * listed, and on the view title when only one is.
 */
export class TitleIcons implements vscode.Disposable {
  private readonly lastValues = new Map<number, string>();
  private readonly disposables: vscode.Disposable[];

  constructor(
    private readonly tracker: RepoTracker,
    private readonly store: PullRequestStore,
    private readonly log: vscode.LogOutputChannel,
  ) {
    this.disposables = [
      store.onDidChange(() => this.update()),
      tracker.onDidChange(() => this.update()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('botPrs.hideWhenZero')) {
          this.update();
        }
      }),
    ];
    this.update();
  }

  update(): void {
    const hideWhenZero = vscode.workspace.getConfiguration('botPrs').get<boolean>('hideWhenZero', true);
    const buckets: vscode.Uri[][] = Array.from({ length: ICON_BUCKETS }, () => []);

    for (const repo of this.tracker.repos) {
      const count = this.store.count(repo.key);
      if (count === undefined || (count === 0 && hideWhenZero)) {
        continue;
      }
      buckets[countBucket(count)].push(repo.rootUri);
    }

    buckets.forEach((roots, bucket) => {
      const value = roots.map((root) => root.toString()).join('\n');
      if (this.lastValues.get(bucket) !== value) {
        this.lastValues.set(bucket, value);
        // Uri objects, not strings: in a remote window the extension host's
        // file: URIs are translated to the window's vscode-remote: URIs only
        // when they are sent as Uri objects. setContext then turns them into
        // the same strings as the scmProviderRootUri context key.
        void vscode.commands.executeCommand('setContext', `botPrs.rootsByCount.${bucket}`, roots);
        if (roots.length > 0) {
          this.log.info(`Title icon ${bucket === ICON_BUCKETS - 1 ? '9+' : bucket}: ${roots.map((root) => root.path).join(', ')}`);
        }
      }
    });
  }

  dispose(): void {
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
  }
}
