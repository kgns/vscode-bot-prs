import type { CheckState, PullRequest } from '../../core/types';

/** Search results per page (the GitHub maximum). */
export const PAGE_SIZE = 100;

export interface RepoName {
  readonly owner: string;
  readonly name: string;
}

export interface BotSearchRequest {
  /** Repositories to search. With `checkRepos`, each also gets a `repository` lookup. */
  readonly repos: readonly RepoName[];
  /** Normalized author ids, e.g. `dependabot`. */
  readonly authors: readonly string[];
  /**
   * Look each repository up as well. Search returns nothing for a repository
   * that doesn't exist or can't be read, so the lookup is what tells those
   * apart from a repository without bot pull requests. It also returns the
   * current name of a renamed repository.
   */
  readonly checkRepos: boolean;
  /** Cursor of the previous search page. */
  readonly after?: string;
}

export interface BuiltQuery {
  readonly query: string;
  readonly variables: Record<string, string | null>;
  /** Alias of each repository lookup, in request order. Empty without `checkRepos`. */
  readonly repoAliases: readonly string[];
}

export type RepoLookup =
  | { readonly ok: true; readonly nameWithOwner: string; readonly url: string }
  | { readonly ok: false; readonly error: string };

export interface SearchPullRequest extends PullRequest {
  /** `owner/name` of the repository, as GitHub spells it. */
  readonly repository: string;
}

export interface BotSearchResult {
  /** Lookup result per repository alias. */
  readonly repos: ReadonlyMap<string, RepoLookup>;
  readonly pullRequests: readonly SearchPullRequest[];
  readonly nextCursor?: string;
}

/** GitHub logins: letters, digits, `-`, `_` and `.`. Anything else could change the meaning of the search. */
const SAFE_LOGIN = /^[a-z0-9][a-z0-9._-]*$/i;

/**
 * Search string for open pull requests by any of the authors in any of the
 * repositories. GitHub combines repeated `author:` and repeated `repo:`
 * qualifiers with OR. Each author is searched both as an app (`app/name`,
 * which matches `name[bot]`) and as a user, because a configured name can be
 * either and a qualifier that matches nobody is ignored.
 */
export function buildSearchString(repos: readonly RepoName[], authors: readonly string[]): string {
  const authorQualifiers = authors.filter(isSafeLogin).flatMap((author) => [`author:app/${author}`, `author:${author}`]);
  const repoQualifiers = repos.filter(isSafeRepoName).map((repo) => `repo:${repo.owner}/${repo.name}`);
  return ['is:pr', 'is:open', ...authorQualifiers, ...repoQualifiers].join(' ');
}

export function isSafeLogin(login: string): boolean {
  return SAFE_LOGIN.test(login);
}

/** GitHub owner and repository names use letters, digits, `-`, `_` and `.` only. */
export function isSafeRepoName(repo: RepoName): boolean {
  return SAFE_NAME.test(repo.owner) && SAFE_NAME.test(repo.name);
}

const SAFE_NAME = /^[a-z0-9._-]+$/i;

const PULL_REQUEST_FIELDS = `fragment BotPrFields on PullRequest {
  number
  title
  url
  createdAt
  isDraft
  repository { nameWithOwner }
  author { __typename login }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}`;

/**
 * One GraphQL query with a search for the bot pull requests of all given
 * repositories and, optionally, a lookup of each repository. Owners, names
 * and the search string go in variables, never into the query text.
 */
export function buildBotSearchQuery(request: BotSearchRequest): BuiltQuery {
  const variables: Record<string, string | null> = {
    q: buildSearchString(request.repos, request.authors),
    after: request.after ?? null,
  };
  const declarations = ['$q: String!', '$after: String'];
  const selections: string[] = [];
  const repoAliases: string[] = [];

  if (request.checkRepos) {
    request.repos.forEach((repo, index) => {
      const alias = `r${index}`;
      repoAliases.push(alias);
      variables[`o${index}`] = repo.owner;
      variables[`n${index}`] = repo.name;
      declarations.push(`$o${index}: String!`, `$n${index}: String!`);
      selections.push(`  ${alias}: repository(owner: $o${index}, name: $n${index}) { nameWithOwner url }`);
    });
  }

  selections.push(`  search(type: ISSUE, query: $q, first: ${PAGE_SIZE}, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { ...BotPrFields }
  }`);

  const query = `query BotPullRequests(${declarations.join(', ')}) {
${selections.join('\n')}
}
${PULL_REQUEST_FIELDS}`;

  return { query, variables, repoAliases };
}

/** Error in a GraphQL response that isn't tied to a single repository. */
export class GraphQLResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GraphQLResponseError';
  }
}

interface GraphQLError {
  readonly message?: string;
  readonly type?: string;
  readonly path?: readonly (string | number)[];
}

/**
 * Reads a response of `buildBotSearchQuery`. Errors on a repository lookup
 * (for example `NOT_FOUND`, or `FORBIDDEN` for an organization that requires
 * SAML sign-in) fail only that repository. Any other error, including one on
 * the search, fails the whole response.
 */
export function parseBotSearchResponse(body: unknown, repoAliases: readonly string[]): BotSearchResult {
  const response = (body ?? {}) as { data?: Record<string, unknown> | null; errors?: readonly GraphQLError[] };
  const errors = Array.isArray(response.errors) ? response.errors : [];
  const errorsByAlias = new Map<string, string>();

  for (const error of errors) {
    const alias = typeof error.path?.[0] === 'string' ? error.path[0] : undefined;
    if (alias && repoAliases.includes(alias)) {
      if (!errorsByAlias.has(alias)) {
        errorsByAlias.set(alias, describeError(error));
      }
    } else {
      throw new GraphQLResponseError(describeError(error));
    }
  }

  const data = response.data;
  const search = data?.search as SearchNode | null | undefined;
  if (!data || !search) {
    throw new GraphQLResponseError('The response contained no search results');
  }

  const repos = new Map<string, RepoLookup>();
  for (const alias of repoAliases) {
    const repository = data[alias] as { nameWithOwner: string; url: string } | null | undefined;
    repos.set(
      alias,
      repository
        ? { ok: true, nameWithOwner: repository.nameWithOwner, url: repository.url }
        : { ok: false, error: errorsByAlias.get(alias) ?? 'Repository not found' },
    );
  }

  const pullRequests = (search.nodes ?? [])
    .filter((node): node is PullRequestNode => !!node && typeof node.number === 'number' && !!node.repository)
    .map(toPullRequest);
  const nextCursor = search.pageInfo?.hasNextPage ? search.pageInfo.endCursor ?? undefined : undefined;
  return { repos, pullRequests, nextCursor };
}

interface SearchNode {
  readonly pageInfo?: { readonly hasNextPage: boolean; readonly endCursor: string | null };
  /** Non-pull-request results come back as empty objects. */
  readonly nodes?: readonly (Partial<PullRequestNode> | null)[];
}

interface PullRequestNode {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly createdAt: string;
  readonly isDraft?: boolean;
  readonly repository: { readonly nameWithOwner: string };
  readonly author: { readonly __typename?: string; readonly login: string } | null;
  readonly commits?: {
    readonly nodes?: readonly ({ readonly commit?: { readonly statusCheckRollup?: { readonly state?: string } | null } } | null)[];
  };
}

function toPullRequest(node: PullRequestNode): SearchPullRequest {
  return {
    repository: node.repository.nameWithOwner,
    number: node.number,
    // Titles can contain line breaks; tree items and tooltips show them on one line.
    title: node.title.replace(/\s+/g, ' ').trim(),
    url: node.url,
    createdAt: node.createdAt,
    isDraft: node.isDraft === true,
    // GitHub returns a null author for deleted accounts and shows them as "ghost".
    authorLogin: node.author?.login ?? 'ghost',
    authorIsBot: node.author?.__typename === 'Bot',
    checks: toCheckState(node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state),
  };
}

export function toCheckState(state: string | undefined): CheckState {
  switch (state) {
    case 'SUCCESS':
      return 'success';
    case 'FAILURE':
    case 'ERROR':
      return 'failure';
    case 'PENDING':
    case 'EXPECTED':
      return 'pending';
    default:
      return 'none';
  }
}

function describeError(error: GraphQLError): string {
  return error.message?.trim() || error.type || 'Unknown GraphQL error';
}
