/** Combined CI state of a pull request's latest commit. */
export type CheckState = 'success' | 'failure' | 'pending' | 'none';

/** A repository on a code host, as read from a git remote. */
export interface RepoRef {
  /** Host name without port, lowercased, e.g. `github.com`. */
  readonly host: string;
  readonly owner: string;
  readonly name: string;
}

/** An open pull request as returned by a host adapter. */
export interface PullRequest {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  /** ISO 8601 timestamp. */
  readonly createdAt: string;
  readonly isDraft: boolean;
  /** Login as the host reports it, e.g. `dependabot` or `dependabot[bot]`. */
  readonly authorLogin: string;
  /** Whether the host reports the author as an app or bot account rather than a user. */
  readonly authorIsBot: boolean;
  readonly checks: CheckState;
}

/** Result of fetching one repository's open bot pull requests. */
export type RepoFetchResult =
  | { readonly ok: true; readonly webUrl: string; readonly pullRequests: readonly PullRequest[] }
  | { readonly ok: false; readonly error: string };

/** A pull request that matched one of the configured authors. */
export interface BotPullRequest extends PullRequest {
  /** Normalized id of the configured author it matched, e.g. `dependabot`. */
  readonly bot: string;
}

export interface BotGroup {
  readonly bot: string;
  readonly pullRequests: readonly BotPullRequest[];
}

export function repoKey(ref: RepoRef): string {
  return `${ref.host}/${ref.owner}/${ref.name}`.toLowerCase();
}

export function repoFullName(ref: RepoRef): string {
  return `${ref.owner}/${ref.name}`;
}
