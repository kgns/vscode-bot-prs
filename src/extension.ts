import * as vscode from 'vscode';
import { normalizeAuthors } from './core/authors';
import type { FilterOptions } from './core/grouping';
import { CurrentRepo } from './currentRepo';
import type { GitAPI, GitExtension } from './git/api';
import type { AuthorFilter, HostAdapter } from './hosts/host';
import { createGitHubAdapters } from './hosts/github/adapter';
import { Poller } from './poller';
import { RepoTracker, type TrackedRepo } from './repoTracker';
import { PullRequestStore } from './store';
import { StatusBarIndicator } from './ui/statusBar';
import { ICON_BUCKETS, TitleIcons } from './ui/titleIcons';
import { BotPullRequestsView, type Node, type PullRequestNode } from './ui/treeView';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const log = vscode.window.createOutputChannel('Bot PRs', { log: true });
  context.subscriptions.push(log);

  const git = await getGitApi(context);
  if (!git) {
    log.warn('The built-in Git extension is disabled (git.enabled), so there are no repositories to show. Reload the window after enabling it.');
    return;
  }

  const userAgent = `bot-prs-vscode/${context.extension.packageJSON.version as string}`;
  let adapters: HostAdapter[] = createAdapters(userAgent);
  context.subscriptions.push({ dispose: () => adapters.forEach((adapter) => adapter.dispose()) });

  const tracker = new RepoTracker(git, adapters, () => config().get<string[]>('remotes', ['origin', 'upstream']));
  const store = new PullRequestStore(tracker, readFilterOptions, log);
  const currentRepo = new CurrentRepo(tracker, log);
  const view = new BotPullRequestsView(tracker, store, currentRepo, context.workspaceState);
  const statusBar = new StatusBarIndicator(store, currentRepo);
  const titleIcons = new TitleIcons(tracker, store, log);
  const poller = new Poller(
    () => store.refresh(),
    () => store.lastRefresh,
    () => Math.max(1, config().get<number>('refreshIntervalMinutes', 5)) * 60_000,
  );
  context.subscriptions.push(tracker, store, currentRepo, view, statusBar, titleIcons, poller);

  const updateContext = () => {
    void setContext('botPrs.hasRepos', tracker.repos.length > 0);
    void setContext('botPrs.singleRepo', tracker.uniqueRepos.length === 1);
    void setContext('botPrs.needsSignIn', store.adaptersNeedingSignIn.length > 0);
    void setContext('botPrs.hasCurrentRepo', currentRepo.value !== undefined);
  };

  const subscribeToSessions = () =>
    vscode.Disposable.from(...adapters.map((adapter) => adapter.onDidChangeSession(() => poller.now())));
  let sessionSubscriptions = subscribeToSessions();
  context.subscriptions.push({ dispose: () => sessionSubscriptions.dispose() });

  context.subscriptions.push(
    tracker.onDidChange(() => {
      updateContext();
      poller.soon();
    }),
    store.onDidChange(updateContext),
    currentRepo.onDidChange(updateContext),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('botPrs.authors') || event.affectsConfiguration('botPrs.includeDrafts')) {
        store.refilter();
      }
      if (event.affectsConfiguration('botPrs.authors')) {
        poller.soon();
      }
      if (event.affectsConfiguration('botPrs.remotes')) {
        tracker.rebuild();
      }
      if (event.affectsConfiguration('botPrs.refreshIntervalMinutes')) {
        poller.reschedule();
      }
      if (event.affectsConfiguration('github-enterprise.uri')) {
        const previous = adapters;
        adapters = createAdapters(userAgent);
        sessionSubscriptions.dispose();
        sessionSubscriptions = subscribeToSessions();
        tracker.setAdapters(adapters);
        previous.forEach((adapter) => adapter.dispose());
        poller.soon();
      }
    }),
  );

  registerCommands(context, { tracker, store, currentRepo, view, poller, adapters: () => adapters });

  updateContext();
  await setContext('botPrs.ready', true);
  poller.now();
}

export function deactivate(): void {}

interface Services {
  readonly tracker: RepoTracker;
  readonly store: PullRequestStore;
  readonly currentRepo: CurrentRepo;
  readonly view: BotPullRequestsView;
  readonly poller: Poller;
  readonly adapters: () => readonly HostAdapter[];
}

function registerCommands(context: vscode.ExtensionContext, services: Services): void {
  const { tracker, store, currentRepo, view, poller } = services;

  const openOnHost = (node?: Node) => {
    const repo = node?.type === 'repo' ? node.repo : currentRepo.value;
    if (!repo) {
      return;
    }
    const status = store.status(repo.key);
    const authors: AuthorFilter[] =
      status.kind === 'ok'
        ? status.groups.map((group) => ({ login: group.bot, isBot: group.pullRequests[0]?.authorIsBot ?? true }))
        : [];
    void vscode.env.openExternal(vscode.Uri.parse(repo.adapter.pullRequestsWebUrl(repo.ref, authors)));
  };

  /** Handles a click on a title bar icon. VS Code passes the clicked repository's `SourceControl`. */
  const showFromTitle = async (arg?: unknown) => {
    const rootUri = (arg as { rootUri?: vscode.Uri } | undefined)?.rootUri;
    const repo: TrackedRepo | undefined = rootUri ? tracker.byRoot(rootUri.toString()) : currentRepo.value;
    if (repo) {
      currentRepo.set(repo);
    }
    await view.reveal(repo);
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('botPrs.refresh', () => poller.now()),
    vscode.commands.registerCommand('botPrs.showCurrentRepoOnly', () => view.setCurrentRepoOnly(true)),
    vscode.commands.registerCommand('botPrs.showAllRepos', () => view.setCurrentRepoOnly(false)),
    vscode.commands.registerCommand('botPrs.openOnHost', openOnHost),
    vscode.commands.registerCommand('botPrs.revealCurrent', () => view.reveal(currentRepo.value)),
    vscode.commands.registerCommand('botPrs.openPullRequest', (node?: PullRequestNode) => {
      if (node?.type === 'pr') {
        void vscode.env.openExternal(vscode.Uri.parse(node.pullRequest.url));
      }
    }),
    vscode.commands.registerCommand('botPrs.copyLink', (node?: PullRequestNode) => {
      if (node?.type === 'pr') {
        void vscode.env.clipboard.writeText(node.pullRequest.url);
      }
    }),
    vscode.commands.registerCommand('botPrs.signIn', async (adapterId?: string) => {
      const candidates = store.adaptersNeedingSignIn.length > 0 ? store.adaptersNeedingSignIn : services.adapters();
      let adapter = candidates.find((candidate) => candidate.id === adapterId);
      if (!adapter) {
        adapter =
          candidates.length === 1
            ? candidates[0]
            : (
                await vscode.window.showQuickPick(
                  candidates.map((candidate) => ({ label: candidate.label, adapter: candidate })),
                  { placeHolder: 'Sign in to' },
                )
              )?.adapter;
      }
      if (adapter && (await adapter.signIn())) {
        poller.now();
      }
    }),
    ...Array.from({ length: ICON_BUCKETS }, (_, bucket) =>
      vscode.commands.registerCommand(`botPrs.show.${bucket}`, showFromTitle),
    ),
  );
}

async function getGitApi(context: vscode.ExtensionContext): Promise<GitAPI | undefined> {
  const extension = vscode.extensions.getExtension<GitExtension>('vscode.git');
  if (!extension) {
    return undefined;
  }
  const gitExtension = extension.isActive ? extension.exports : await extension.activate();
  if (!gitExtension.enabled) {
    return undefined;
  }
  const api = gitExtension.getAPI(1);
  if (api.state !== 'initialized') {
    await new Promise<void>((resolve) => {
      const subscription = api.onDidChangeState((state) => {
        if (state === 'initialized') {
          subscription.dispose();
          resolve();
        }
      });
      context.subscriptions.push(subscription);
    });
  }
  return api;
}

function createAdapters(userAgent: string): HostAdapter[] {
  return createGitHubAdapters(userAgent);
}

function config(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration('botPrs');
}

function readFilterOptions(): FilterOptions {
  return {
    authors: normalizeAuthors(config().get<string[]>('authors', ['dependabot', 'renovate'])),
    includeDrafts: config().get<boolean>('includeDrafts', true),
  };
}

function setContext(key: string, value: unknown): Thenable<unknown> {
  return vscode.commands.executeCommand('setContext', key, value);
}
