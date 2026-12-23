import type { RepoRef } from '../../core/types';
import type { AuthorFilter } from '../host';

/**
 * GraphQL endpoint for a GitHub web origin:
 * - `https://github.com` uses `https://api.github.com/graphql`
 * - GitHub Enterprise Cloud with data residency (`https://<sub>.ghe.com`) uses `https://api.<sub>.ghe.com/graphql`
 * - GitHub Enterprise Server uses `<origin>/api/graphql`
 */
export function graphqlEndpoint(webOrigin: string): string {
  const url = new URL(webOrigin);
  const host = url.hostname.toLowerCase();
  if (host === 'github.com') {
    return 'https://api.github.com/graphql';
  }
  if (host.endsWith('.ghe.com')) {
    return `${url.protocol}//api.${host}/graphql`;
  }
  return `${url.origin}/api/graphql`;
}

/** Pull request list on the web, filtered to open pull requests by the given authors. */
export function pullRequestsWebUrl(webOrigin: string, repo: RepoRef, authors: readonly AuthorFilter[]): string {
  const base = `${new URL(webOrigin).origin}/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/pulls`;
  if (authors.length === 0) {
    return base;
  }
  // GitHub combines repeated author: qualifiers with OR.
  const qualifiers = authors.map((author) => `author:${author.isBot ? `app/${author.login}` : author.login}`);
  return `${base}?q=${encodeURIComponent(`is:pr is:open ${qualifiers.join(' ')}`)}`;
}
