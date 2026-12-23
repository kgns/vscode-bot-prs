import { describe, expect, it } from 'vitest';
import {
  buildBotSearchQuery,
  buildSearchString,
  GraphQLResponseError,
  PAGE_SIZE,
  parseBotSearchResponse,
  toCheckState,
} from '../src/hosts/github/graphql';
import { graphqlEndpoint, pullRequestsWebUrl } from '../src/hosts/github/urls';

describe('buildSearchString', () => {
  it('searches every author as an app and as a user, in every repository', () => {
    expect(
      buildSearchString(
        [
          { owner: 'lifemote', name: 'soothsayer' },
          { owner: 'kgns', name: 'bot-prs' },
        ],
        ['dependabot', 'renovate'],
      ),
    ).toBe(
      'is:pr is:open author:app/dependabot author:dependabot author:app/renovate author:renovate repo:lifemote/soothsayer repo:kgns/bot-prs',
    );
  });

  it('leaves out names that could change the search', () => {
    expect(buildSearchString([{ owner: 'a b', name: 'c' }, { owner: 'o', name: 'r' }], ['bad author', 'x:y', 'ok-bot'])).toBe(
      'is:pr is:open author:app/ok-bot author:ok-bot repo:o/r',
    );
  });
});

describe('buildBotSearchQuery', () => {
  it('puts the search string, cursor, owners and names in variables', () => {
    const built = buildBotSearchQuery({
      repos: [
        { owner: 'lifemote', name: 'soothsayer' },
        { owner: 'kgns', name: 'bot-prs' },
      ],
      authors: ['dependabot'],
      checkRepos: true,
    });
    expect(built.repoAliases).toEqual(['r0', 'r1']);
    expect(built.variables).toEqual({
      q: 'is:pr is:open author:app/dependabot author:dependabot repo:lifemote/soothsayer repo:kgns/bot-prs',
      after: null,
      o0: 'lifemote',
      n0: 'soothsayer',
      o1: 'kgns',
      n1: 'bot-prs',
    });
    expect(built.query).not.toContain('lifemote');
    expect(built.query).toContain('r1: repository(owner: $o1, name: $n1) { nameWithOwner url }');
    expect(built.query).toContain(`search(type: ISSUE, query: $q, first: ${PAGE_SIZE}, after: $after)`);
    expect(built.query).toContain('fragment BotPrFields on PullRequest');
  });

  it('skips the repository lookups on later pages', () => {
    const built = buildBotSearchQuery({ repos: [{ owner: 'o', name: 'r' }], authors: ['dependabot'], checkRepos: false, after: 'Y3Vyc29y' });
    expect(built.repoAliases).toEqual([]);
    expect(built.variables).toEqual({ q: expect.any(String), after: 'Y3Vyc29y' });
    expect(built.query).not.toContain('repository(owner');
  });
});

describe('parseBotSearchResponse', () => {
  const node = (repo: string, number: number, login: string | null, typename: string, state: string | null, isDraft = false) => ({
    number,
    title: `PR ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    createdAt: '2026-12-20T10:00:00Z',
    isDraft,
    repository: { nameWithOwner: repo },
    author: login === null ? null : { __typename: typename, login },
    commits: { nodes: [{ commit: { statusCheckRollup: state === null ? null : { state } } }] },
  });

  it('maps pull requests, cursors and repository lookups', () => {
    const body = {
      data: {
        r0: { nameWithOwner: 'o/r', url: 'https://github.com/o/r' },
        r1: null,
        search: {
          pageInfo: { hasNextPage: true, endCursor: 'next' },
          nodes: [
            node('o/r', 1, 'dependabot', 'Bot', 'SUCCESS'),
            { ...node('o/r', 2, null, 'User', null, true), title: 'PR\r\n\r\n2 ' },
            {},
            null,
          ],
        },
      },
      errors: [{ type: 'NOT_FOUND', path: ['r1'], message: "Could not resolve to a Repository with the name 'o/gone'." }],
    };

    const result = parseBotSearchResponse(body, ['r0', 'r1']);

    expect(result.nextCursor).toBe('next');
    expect(result.repos.get('r0')).toEqual({ ok: true, nameWithOwner: 'o/r', url: 'https://github.com/o/r' });
    expect(result.repos.get('r1')).toEqual({ ok: false, error: "Could not resolve to a Repository with the name 'o/gone'." });
    expect(result.pullRequests).toEqual([
      {
        repository: 'o/r',
        number: 1,
        title: 'PR 1',
        url: 'https://github.com/o/r/pull/1',
        createdAt: '2026-12-20T10:00:00Z',
        isDraft: false,
        authorLogin: 'dependabot',
        authorIsBot: true,
        checks: 'success',
      },
      {
        repository: 'o/r',
        number: 2,
        title: 'PR 2',
        url: 'https://github.com/o/r/pull/2',
        createdAt: '2026-12-20T10:00:00Z',
        isDraft: true,
        authorLogin: 'ghost',
        authorIsBot: false,
        checks: 'none',
      },
    ]);
  });

  it('fails the whole response on errors that are not about a repository lookup', () => {
    expect(() => parseBotSearchResponse({ errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] }, ['r0'])).toThrow(
      GraphQLResponseError,
    );
    expect(() =>
      parseBotSearchResponse({ data: { search: null }, errors: [{ path: ['search'], message: 'Search timed out' }] }, ['r0']),
    ).toThrow('Search timed out');
    expect(() => parseBotSearchResponse({ data: null }, [])).toThrow('no search results');
  });

  it('maps check states', () => {
    expect(toCheckState('SUCCESS')).toBe('success');
    expect(toCheckState('FAILURE')).toBe('failure');
    expect(toCheckState('ERROR')).toBe('failure');
    expect(toCheckState('PENDING')).toBe('pending');
    expect(toCheckState('EXPECTED')).toBe('pending');
    expect(toCheckState(undefined)).toBe('none');
  });
});

describe('GitHub URLs', () => {
  it('finds the GraphQL endpoint', () => {
    expect(graphqlEndpoint('https://github.com')).toBe('https://api.github.com/graphql');
    expect(graphqlEndpoint('https://ghe.example.com')).toBe('https://ghe.example.com/api/graphql');
    expect(graphqlEndpoint('https://ghe.example.com:8443/')).toBe('https://ghe.example.com:8443/api/graphql');
    expect(graphqlEndpoint('https://acme.ghe.com')).toBe('https://api.acme.ghe.com/graphql');
  });

  it('links to the filtered pull request list', () => {
    const repo = { host: 'github.com', owner: 'lifemote', name: 'soothsayer' };
    expect(pullRequestsWebUrl('https://github.com', repo, [])).toBe('https://github.com/lifemote/soothsayer/pulls');
    expect(pullRequestsWebUrl('https://github.com', repo, [{ login: 'dependabot', isBot: true }])).toBe(
      `https://github.com/lifemote/soothsayer/pulls?q=${encodeURIComponent('is:pr is:open author:app/dependabot')}`,
    );
    expect(
      pullRequestsWebUrl('https://ghe.example.com', repo, [
        { login: 'dependabot', isBot: true },
        { login: 'renovate-bot', isBot: false },
      ]),
    ).toBe(
      `https://ghe.example.com/lifemote/soothsayer/pulls?q=${encodeURIComponent('is:pr is:open author:app/dependabot author:renovate-bot')}`,
    );
  });
});
