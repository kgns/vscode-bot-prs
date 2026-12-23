import type * as vscode from 'vscode';
import type { RepoFetchResult, RepoRef } from '../core/types';

/** Author filter used to build a host's web search link. */
export interface AuthorFilter {
  readonly login: string;
  readonly isBot: boolean;
}

/**
 * One code host (github.com, a GitHub Enterprise instance, and later GitLab
 * and others). Everything host-specific lives behind this interface: which
 * remotes it owns, how to sign in, how to list open pull requests and how to
 * link to them on the web. The rest of the extension only sees `RepoRef` and
 * `PullRequest` values.
 */
export interface HostAdapter extends vscode.Disposable {
  /** Stable id, e.g. `github` or `github-enterprise`. */
  readonly id: string;
  /** Name shown to the user, e.g. `GitHub` or `GitHub Enterprise (ghe.example.com)`. */
  readonly label: string;
  /** Fires when the user signs in or out, or changes the account this adapter uses. */
  readonly onDidChangeSession: vscode.Event<void>;

  /** Whether a git remote host (lowercase, without port) belongs to this adapter. */
  matches(host: string): boolean;

  /** Whether a session is available without prompting the user. */
  hasSession(): Promise<boolean>;

  /** Prompts the user to sign in. Resolves to `true` when a session is available afterwards. */
  signIn(): Promise<boolean>;

  /**
   * Lists the open pull requests by the given authors (normalized ids such as
   * `dependabot`) in each repository, keyed by `repoKey(ref)`. Every requested
   * repository gets a result; one the account can't read gets a failed result
   * instead of failing the whole call. Throws `SignInRequiredError` when there
   * is no usable session.
   */
  fetchBotPullRequests(
    repos: readonly RepoRef[],
    authors: readonly string[],
    signal: AbortSignal,
  ): Promise<Map<string, RepoFetchResult>>;

  /** Web page listing the repository's open pull requests by the given authors. */
  pullRequestsWebUrl(repo: RepoRef, authors: readonly AuthorFilter[]): string;
}

export class SignInRequiredError extends Error {
  constructor(readonly adapterId: string, message = 'Sign-in required') {
    super(message);
    this.name = 'SignInRequiredError';
  }
}
