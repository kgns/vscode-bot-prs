import * as vscode from 'vscode';
import { authorDisplayName } from '../core/authors';
import { formatAge, formatAllReposSummary, formatBotSummary } from '../core/grouping';
import { repoFullName, type BotGroup, type BotPullRequest } from '../core/types';
import type { CurrentRepo } from '../currentRepo';
import type { HostAdapter } from '../hosts/host';
import type { RepoTracker, TrackedRepo } from '../repoTracker';
import type { PullRequestStore, RepoStatus } from '../store';

export const VIEW_ID = 'botPrs.pullRequests';
/** Above this many repositories, repository nodes start collapsed. */
const EXPAND_REPOS_UP_TO = 5;

export type Node = SignInNode | RepoNode | BotNode | PullRequestNode;

export interface SignInNode {
  readonly type: 'signIn';
  readonly adapter: HostAdapter;
}

export interface RepoNode {
  readonly type: 'repo';
  readonly repo: TrackedRepo;
  readonly groups: readonly BotGroup[];
  readonly count: number;
  readonly expanded: boolean;
}

export interface BotNode {
  readonly type: 'bot';
  readonly parent: RepoNode | undefined;
  readonly repo: TrackedRepo;
  readonly group: BotGroup;
}

export interface PullRequestNode {
  readonly type: 'pr';
  readonly parent: BotNode;
  readonly pullRequest: BotPullRequest;
}

/**
 * The "Bot Pull Requests" view in the Source Control sidebar.
 *
 * In all-repositories mode it lists repositories with open bot pull requests,
 * most first. In current-repository mode it lists only the repository of the
 * active editor. Changes are applied only while the view's body is on screen
 * (Source Control is open and this section is expanded); otherwise they are
 * remembered and applied once it shows again.
 */
export class BotPullRequestsView implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.changeEmitter.event;

  readonly view: vscode.TreeView<Node>;
  private currentRepoOnly: boolean;
  private stale = true;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly tracker: RepoTracker,
    private readonly store: PullRequestStore,
    private readonly currentRepo: CurrentRepo,
    private readonly state: vscode.Memento,
  ) {
    this.currentRepoOnly = state.get<boolean>('currentRepoOnly', false);
    this.view = vscode.window.createTreeView(VIEW_ID, { treeDataProvider: this, showCollapseAll: false });
    this.disposables.push(
      this.view,
      this.changeEmitter,
      this.view.onDidChangeVisibility(({ visible }) => {
        if (visible && this.stale) {
          this.render();
        }
      }),
      store.onDidChange(() => this.invalidate()),
      tracker.onDidChange(() => this.invalidate()),
      currentRepo.onDidChange(() => {
        if (this.currentRepoOnly) {
          this.invalidate();
        }
      }),
    );
    void this.setContext();
    this.invalidate();
  }

  get isCurrentRepoOnly(): boolean {
    return this.currentRepoOnly;
  }

  async setCurrentRepoOnly(value: boolean): Promise<void> {
    this.currentRepoOnly = value;
    await this.state.update('currentRepoOnly', value);
    await this.setContext();
    this.invalidate();
  }

  /** Marks the view out of date and re-renders it if it is on screen. */
  invalidate(): void {
    this.stale = true;
    if (this.view.visible) {
      this.render();
    }
  }

  /** Shows the view and, in all-repositories mode, selects and expands the repository's node. */
  async reveal(repo: TrackedRepo | undefined): Promise<void> {
    await vscode.commands.executeCommand(`${VIEW_ID}.focus`);
    if (!repo || this.currentRepoOnly || !this.showsRepoLevel()) {
      return;
    }
    const node = this.repoNodes().find((candidate) => candidate.repo.key === repo.key);
    if (node) {
      await this.view.reveal(node, { select: true, focus: true, expand: true });
    }
  }

  getTreeItem(node: Node): vscode.TreeItem {
    switch (node.type) {
      case 'signIn': {
        const item = new vscode.TreeItem(`Sign in to ${node.adapter.label}…`);
        item.id = `signIn:${node.adapter.id}`;
        item.iconPath = new vscode.ThemeIcon('account');
        item.command = { command: 'botPrs.signIn', title: 'Sign In', arguments: [node.adapter.id] };
        return item;
      }
      case 'repo': {
        const item = new vscode.TreeItem(
          node.repo.ref.name,
          node.expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed,
        );
        item.id = `repo:${node.repo.key}`;
        item.description = `${node.repo.ref.owner} · ${node.count}`;
        item.tooltip = new vscode.MarkdownString(
          `**${escapeMarkdown(repoFullName(node.repo.ref))}**\n\n${escapeMarkdown(formatBotSummary(node.groups))}`,
        );
        item.iconPath = new vscode.ThemeIcon('repo');
        item.contextValue = 'botPrs.repo';
        return item;
      }
      case 'bot': {
        const item = new vscode.TreeItem(authorDisplayName(node.group.bot), vscode.TreeItemCollapsibleState.Expanded);
        item.id = `bot:${node.repo.key}:${node.group.bot}`;
        item.description = String(node.group.pullRequests.length);
        item.iconPath = new vscode.ThemeIcon('robot');
        item.contextValue = 'botPrs.bot';
        return item;
      }
      case 'pr': {
        const pr = node.pullRequest;
        const item = new vscode.TreeItem(pr.title);
        item.id = `pr:${node.parent.repo.key}:${pr.number}`;
        item.description = `#${pr.number} · ${formatAge(pr.createdAt, new Date())}`;
        item.tooltip = pullRequestTooltip(node.parent.repo, pr);
        item.iconPath = pullRequestIcon(pr);
        item.contextValue = 'botPrs.pr';
        item.command = { command: 'botPrs.openPullRequest', title: 'Open Pull Request', arguments: [node] };
        return item;
      }
    }
  }

  getChildren(node?: Node): Node[] {
    if (!node) {
      return this.rootNodes();
    }
    switch (node.type) {
      case 'repo':
        return node.groups.map((group) => ({ type: 'bot', parent: node, repo: node.repo, group }));
      case 'bot':
        return node.group.pullRequests.map((pullRequest) => ({ type: 'pr', parent: node, pullRequest }));
      default:
        return [];
    }
  }

  getParent(node: Node): Node | undefined {
    switch (node.type) {
      case 'bot':
        return node.parent;
      case 'pr':
        return node.parent;
      default:
        return undefined;
    }
  }

  dispose(): void {
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
  }

  private render(): void {
    this.stale = false;
    this.updateHeader();
    this.changeEmitter.fire(undefined);
  }

  private rootNodes(): Node[] {
    const signIn: Node[] = this.store.adaptersNeedingSignIn.map((adapter) => ({ type: 'signIn', adapter }));
    // When nothing is signed in, the welcome view with its Sign In button is shown instead.
    const hasSignedInRepos = this.tracker.uniqueRepos.some((repo) => this.store.status(repo.key).kind !== 'signInRequired');
    if (!hasSignedInRepos) {
      return [];
    }

    if (this.currentRepoOnly) {
      const repo = this.currentRepo.value;
      if (!repo) {
        return signIn;
      }
      const status = this.store.status(repo.key);
      return [...signIn, ...(status.kind === 'ok' ? botNodes(repo, status.groups) : [])];
    }

    const repoNodes = this.repoNodes();
    if (!this.showsRepoLevel()) {
      const only = repoNodes[0];
      return [...signIn, ...(only ? botNodes(only.repo, only.groups) : [])];
    }
    return [...signIn, ...repoNodes];
  }

  /** Repositories with at least one open bot pull request, most first. */
  private repoNodes(): RepoNode[] {
    const found: { repo: TrackedRepo; groups: readonly BotGroup[]; count: number }[] = [];
    for (const repo of this.tracker.uniqueRepos) {
      const status = this.store.status(repo.key);
      if (status.kind === 'ok' && status.pullRequests.length > 0) {
        found.push({ repo, groups: status.groups, count: status.pullRequests.length });
      }
    }
    const expanded = found.length <= EXPAND_REPOS_UP_TO;
    const nodes = found.map((entry): RepoNode => ({ type: 'repo', ...entry, expanded }));
    return nodes.sort((a, b) => b.count - a.count || repoFullName(a.repo.ref).localeCompare(repoFullName(b.repo.ref)));
  }

  /** The repository level is left out when the workspace has a single host repository. */
  private showsRepoLevel(): boolean {
    return this.tracker.uniqueRepos.length > 1;
  }

  private updateHeader(): void {
    const repos = this.tracker.uniqueRepos;
    const statuses = repos.map((repo) => ({ repo, status: this.store.status(repo.key) }));
    const loading = statuses.some(({ status }) => status.kind === 'loading');

    if (this.currentRepoOnly) {
      const repo = this.currentRepo.value;
      if (!repo) {
        this.view.description = undefined;
        this.view.message = repos.length > 0 ? 'Open a file from a GitHub repository to see its bot pull requests.' : undefined;
        return;
      }
      const status = this.store.status(repo.key);
      this.view.description = status.kind === 'ok' ? formatBotSummary(status.groups) || undefined : undefined;
      this.view.message = currentRepoMessage(repo, status);
      return;
    }

    const ok = statuses.filter(({ status }) => status.kind === 'ok');
    const total = ok.reduce((sum, { status }) => sum + (status.kind === 'ok' ? status.pullRequests.length : 0), 0);
    const withPullRequests = ok.filter(({ status }) => status.kind === 'ok' && status.pullRequests.length > 0);
    const failed = statuses.filter(({ status }) => status.kind === 'error');

    if (!this.showsRepoLevel() && withPullRequests.length === 1) {
      const only = withPullRequests[0].status;
      this.view.description = only.kind === 'ok' ? formatBotSummary(only.groups) : undefined;
    } else {
      this.view.description = formatAllReposSummary(total, withPullRequests.length) || undefined;
    }

    const messages: string[] = [];
    if (loading && ok.length === 0) {
      messages.push('Loading…');
    } else if (ok.length > 0 && total === 0) {
      messages.push(repos.length === 1 ? 'No open bot pull requests.' : `No open bot pull requests in ${ok.length} repositories.`);
    }
    if (failed.length > 0) {
      const first = failed[0];
      const error = first.status.kind === 'error' ? first.status.error : '';
      messages.push(
        failed.length === 1
          ? `Couldn't load ${repoFullName(first.repo.ref)}: ${error}`
          : `Couldn't load ${failed.length} repositories, e.g. ${repoFullName(first.repo.ref)}: ${error}`,
      );
    }
    this.view.message = messages.join(' ') || undefined;
  }

  private async setContext(): Promise<void> {
    await vscode.commands.executeCommand('setContext', 'botPrs.currentRepoOnly', this.currentRepoOnly);
  }
}

/** Bot groups shown at the top level, without a repository node above them. */
function botNodes(repo: TrackedRepo, groups: readonly BotGroup[]): BotNode[] {
  return groups.map((group) => ({ type: 'bot', parent: undefined, repo, group }));
}

function currentRepoMessage(repo: TrackedRepo, status: RepoStatus): string | undefined {
  const name = repoFullName(repo.ref);
  switch (status.kind) {
    case 'loading':
      return 'Loading…';
    case 'signInRequired':
      return `Sign in to ${repo.adapter.label} to see the bot pull requests of ${name}.`;
    case 'error':
      return `Couldn't load ${name}: ${status.error}`;
    case 'ok':
      return status.pullRequests.length === 0 ? `No open bot pull requests in ${name}.` : undefined;
  }
}

function pullRequestIcon(pr: BotPullRequest): vscode.ThemeIcon {
  if (pr.isDraft) {
    return new vscode.ThemeIcon('git-pull-request-draft', new vscode.ThemeColor('descriptionForeground'));
  }
  switch (pr.checks) {
    case 'success':
      return new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('testing.iconPassed'));
    case 'failure':
      return new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'));
    case 'pending':
      return new vscode.ThemeIcon('clock', new vscode.ThemeColor('testing.iconQueued'));
    default:
      return new vscode.ThemeIcon('git-pull-request');
  }
}

const CHECK_LABELS: Record<BotPullRequest['checks'], string> = {
  success: 'Checks passed',
  failure: 'Checks failed',
  pending: 'Checks running',
  none: 'No checks',
};

function pullRequestTooltip(repo: TrackedRepo, pr: BotPullRequest): vscode.MarkdownString {
  const created = new Date(pr.createdAt);
  const lines = [
    `**${escapeMarkdown(pr.title)}**`,
    '',
    `${escapeMarkdown(repoFullName(repo.ref))} #${pr.number} by ${escapeMarkdown(pr.authorLogin)}${pr.isDraft ? ' (draft)' : ''}`,
    '',
    `${CHECK_LABELS[pr.checks]} · opened ${Number.isNaN(created.getTime()) ? pr.createdAt : created.toLocaleString()}`,
  ];
  return new vscode.MarkdownString(lines.join('\n'));
}

function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&');
}
