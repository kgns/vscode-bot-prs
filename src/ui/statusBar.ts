import * as vscode from 'vscode';
import { formatBotSummary } from '../core/grouping';
import { repoFullName } from '../core/types';
import type { CurrentRepo } from '../currentRepo';
import type { PullRequestStore } from '../store';

/** Status bar item with the bot pull request count of the current repository. */
export class StatusBarIndicator implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private readonly disposables: vscode.Disposable[];

  constructor(
    private readonly store: PullRequestStore,
    private readonly currentRepo: CurrentRepo,
  ) {
    this.item = vscode.window.createStatusBarItem('botPrs.status', vscode.StatusBarAlignment.Left, 0);
    this.item.name = 'Bot Pull Requests';
    this.item.command = 'botPrs.revealCurrent';
    this.disposables = [
      this.item,
      store.onDidChange(() => this.update()),
      currentRepo.onDidChange(() => this.update()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('botPrs.statusBar.enabled') || event.affectsConfiguration('botPrs.hideWhenZero')) {
          this.update();
        }
      }),
    ];
    this.update();
  }

  update(): void {
    const config = vscode.workspace.getConfiguration('botPrs');
    const repo = this.currentRepo.value;
    const status = repo ? this.store.status(repo.key) : undefined;
    if (!config.get<boolean>('statusBar.enabled', true) || !repo || status?.kind !== 'ok') {
      this.item.hide();
      return;
    }
    const count = status.pullRequests.length;
    if (count === 0 && config.get<boolean>('hideWhenZero', true)) {
      this.item.hide();
      return;
    }
    const name = repoFullName(repo.ref);
    this.item.text = `$(git-pull-request) ${count}`;
    this.item.tooltip = new vscode.MarkdownString(
      count === 0
        ? `No open bot pull requests in ${name}`
        : `${count} open bot pull ${count === 1 ? 'request' : 'requests'} in ${name}\n\n${formatBotSummary(status.groups)}`,
    );
    this.item.accessibilityInformation = { label: `${count} open bot pull requests in ${name}` };
    this.item.show();
  }

  dispose(): void {
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
  }
}
