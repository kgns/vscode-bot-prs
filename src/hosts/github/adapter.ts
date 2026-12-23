import * as vscode from 'vscode';
import { repoKey, type PullRequest, type RepoFetchResult, type RepoRef } from '../../core/types';
import { SignInRequiredError, type AuthorFilter, type HostAdapter } from '../host';
import {
  buildBotSearchQuery,
  isSafeLogin,
  isSafeRepoName,
  parseBotSearchResponse,
  type RepoLookup,
  type SearchPullRequest,
} from './graphql';
import { graphqlEndpoint, pullRequestsWebUrl } from './urls';

/**
 * Repositories per search. Each adds a `repo:` qualifier to the search string
 * and a lookup to the query; 20 keeps both small and the search fast.
 */
const REPOS_PER_REQUEST = 20;
/** Search pages per chunk, 100 results each. GitHub search returns at most 1,000 results. */
const MAX_PAGES = 10;
const REQUEST_TIMEOUT_MS = 30_000;
/** `repo` is needed to read pull requests of private repositories. */
const SCOPES = ['repo'];

export interface GitHubAdapterOptions {
  readonly id: string;
  readonly label: string;
  /** VS Code authentication provider: `github` or `github-enterprise`. */
  readonly authProviderId: string;
  /** Web origin, e.g. `https://github.com` or `https://ghe.example.com`. */
  readonly webOrigin: string;
  readonly userAgent: string;
}

/** Adapter for github.com and GitHub Enterprise (Server and Cloud with data residency). */
export class GitHubAdapter implements HostAdapter {
  readonly id: string;
  readonly label: string;
  readonly onDidChangeSession: vscode.Event<void>;

  private readonly host: string;
  private readonly endpoint: string;
  private readonly emitter = new vscode.EventEmitter<void>();
  private readonly subscription: vscode.Disposable;

  constructor(private readonly options: GitHubAdapterOptions) {
    this.id = options.id;
    this.label = options.label;
    this.host = new URL(options.webOrigin).hostname.toLowerCase();
    this.endpoint = graphqlEndpoint(options.webOrigin);
    this.onDidChangeSession = this.emitter.event;
    this.subscription = vscode.authentication.onDidChangeSessions((event) => {
      if (event.provider.id === options.authProviderId) {
        this.emitter.fire();
      }
    });
  }

  matches(host: string): boolean {
    return host === this.host;
  }

  async hasSession(): Promise<boolean> {
    return (await this.getSession(false)) !== undefined;
  }

  async signIn(): Promise<boolean> {
    return (await this.getSession(true)) !== undefined;
  }

  async fetchBotPullRequests(
    repos: readonly RepoRef[],
    authors: readonly string[],
    signal: AbortSignal,
  ): Promise<Map<string, RepoFetchResult>> {
    const session = await this.getSession(false);
    if (!session) {
      throw new SignInRequiredError(this.id);
    }

    const results = new Map<string, RepoFetchResult>();
    const searchable: RepoRef[] = [];
    for (const repo of repos) {
      if (isSafeRepoName(repo)) {
        searchable.push(repo);
      } else {
        results.set(repoKey(repo), { ok: false, error: 'Unsupported characters in the repository name' });
      }
    }

    const searchAuthors = authors.filter(isSafeLogin);
    for (let start = 0; start < searchable.length; start += REPOS_PER_REQUEST) {
      const chunk = searchable.slice(start, start + REPOS_PER_REQUEST);
      const chunkResults = await this.fetchChunk(chunk, searchAuthors, session.accessToken, signal);
      for (const [key, result] of chunkResults) {
        results.set(key, result);
      }
    }
    return results;
  }

  pullRequestsWebUrl(repo: RepoRef, authors: readonly AuthorFilter[]): string {
    return pullRequestsWebUrl(this.options.webOrigin, repo, authors);
  }

  dispose(): void {
    this.subscription.dispose();
    this.emitter.dispose();
  }

  /**
   * Runs one search for the bot pull requests of a set of repositories and
   * follows its pages. The first page also looks every repository up, so a
   * repository that is missing or unreadable is reported as such instead of
   * showing up as having no bot pull requests.
   */
  private async fetchChunk(
    repos: readonly RepoRef[],
    authors: readonly string[],
    token: string,
    signal: AbortSignal,
  ): Promise<Map<string, RepoFetchResult>> {
    const pullRequests: SearchPullRequest[] = [];
    let lookups: readonly (RepoLookup | undefined)[] = [];
    let after: string | undefined;

    if (authors.length > 0) {
      for (let page = 0; page < MAX_PAGES; page++) {
        const built = buildBotSearchQuery({ repos, authors, checkRepos: page === 0, after });
        const body = await this.post({ query: built.query, variables: built.variables }, token, signal);
        const parsed = parseBotSearchResponse(body, built.repoAliases);
        if (page === 0) {
          lookups = built.repoAliases.map((alias) => parsed.repos.get(alias));
        }
        pullRequests.push(...parsed.pullRequests);
        after = parsed.nextCursor;
        if (!after) {
          break;
        }
      }
    }

    const byRepository = new Map<string, PullRequest[]>();
    for (const { repository, ...pullRequest } of pullRequests) {
      const key = repository.toLowerCase();
      const list = byRepository.get(key) ?? [];
      list.push(pullRequest);
      byRepository.set(key, list);
    }

    const results = new Map<string, RepoFetchResult>();
    repos.forEach((repo, index) => {
      const lookup = lookups[index];
      if (lookup && !lookup.ok) {
        results.set(repoKey(repo), { ok: false, error: lookup.error });
        return;
      }
      const names = new Set([`${repo.owner}/${repo.name}`.toLowerCase()]);
      if (lookup?.ok) {
        names.add(lookup.nameWithOwner.toLowerCase());
      }
      const found = [...names].flatMap((name) => byRepository.get(name) ?? []);
      const webUrl = lookup?.ok ? lookup.url : `${this.options.webOrigin}/${repo.owner}/${repo.name}`;
      results.set(repoKey(repo), { ok: true, webUrl, pullRequests: found });
    });
    return results;
  }

  private async post(payload: unknown, token: string, signal: AbortSignal): Promise<unknown> {
    const response = await fetch(this.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': this.options.userAgent,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });

    if (response.status === 401) {
      throw new SignInRequiredError(this.id, `${this.label} rejected the token (401)`);
    }
    if (!response.ok) {
      const resetAt = response.headers.get('x-ratelimit-reset');
      if ((response.status === 403 || response.status === 429) && response.headers.get('x-ratelimit-remaining') === '0' && resetAt) {
        const time = new Date(Number(resetAt) * 1000).toLocaleTimeString();
        throw new Error(`${this.label} API rate limit reached, resets at ${time}`);
      }
      throw new Error(`${this.label} API returned HTTP ${response.status}`);
    }
    return response.json();
  }

  private async getSession(prompt: boolean): Promise<vscode.AuthenticationSession | undefined> {
    try {
      return prompt
        ? await vscode.authentication.getSession(this.options.authProviderId, SCOPES, { createIfNone: true })
        : await vscode.authentication.getSession(this.options.authProviderId, SCOPES, { silent: true });
    } catch {
      // The provider rejects when the user cancels the sign-in or when
      // github-enterprise.uri is missing or invalid.
      return undefined;
    }
  }
}

/**
 * Adapters for github.com and, when `github-enterprise.uri` is set, for that
 * GitHub Enterprise instance. The URI is the same setting VS Code's built-in
 * GitHub Enterprise sign-in uses.
 */
export function createGitHubAdapters(userAgent: string): GitHubAdapter[] {
  const adapters = [
    new GitHubAdapter({
      id: 'github',
      label: 'GitHub',
      authProviderId: 'github',
      webOrigin: 'https://github.com',
      userAgent,
    }),
  ];

  const enterpriseUri = vscode.workspace.getConfiguration('github-enterprise').get<string>('uri')?.trim();
  if (enterpriseUri) {
    try {
      const origin = new URL(enterpriseUri.includes('://') ? enterpriseUri : `https://${enterpriseUri}`).origin;
      const host = new URL(origin).hostname.toLowerCase();
      if (host !== 'github.com') {
        adapters.push(
          new GitHubAdapter({
            id: 'github-enterprise',
            label: `GitHub Enterprise (${host})`,
            authProviderId: 'github-enterprise',
            webOrigin: origin,
            userAgent,
          }),
        );
      }
    } catch {
      // An invalid URI leaves only the github.com adapter.
    }
  }
  return adapters;
}
