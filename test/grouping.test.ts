import { describe, expect, it } from 'vitest';
import { authorDisplayName, matchAuthor, normalizeAuthor, normalizeAuthors } from '../src/core/authors';
import {
  countBucket,
  filterBotPullRequests,
  formatAge,
  formatAllReposSummary,
  formatBotSummary,
  groupByBot,
} from '../src/core/grouping';
import type { PullRequest } from '../src/core/types';

function pr(number: number, authorLogin: string, createdAt: string, extra: Partial<PullRequest> = {}): PullRequest {
  return {
    number,
    title: `PR ${number}`,
    url: `https://github.com/o/r/pull/${number}`,
    createdAt,
    isDraft: false,
    authorLogin,
    authorIsBot: true,
    checks: 'none',
    ...extra,
  };
}

describe('authors', () => {
  it('normalizes the different spellings of a bot', () => {
    expect(normalizeAuthor('dependabot')).toBe('dependabot');
    expect(normalizeAuthor('dependabot[bot]')).toBe('dependabot');
    expect(normalizeAuthor('app/dependabot')).toBe('dependabot');
    expect(normalizeAuthor('  Renovate[bot] ')).toBe('renovate');
  });

  it('dedupes configured authors and keeps their order', () => {
    expect(normalizeAuthors(['renovate', 'app/dependabot', 'dependabot[bot]', '', 'Renovate'])).toEqual(['renovate', 'dependabot']);
  });

  it('matches logins against configured authors', () => {
    expect(matchAuthor('dependabot[bot]', ['dependabot'])).toBe('dependabot');
    expect(matchAuthor('octocat', ['dependabot'])).toBeUndefined();
    expect(matchAuthor('dependabot-preview', ['dependabot'])).toBeUndefined();
  });

  it('capitalizes display names', () => {
    expect(authorDisplayName('dependabot')).toBe('Dependabot');
  });
});

describe('filterBotPullRequests', () => {
  const pullRequests = [
    pr(1, 'dependabot', '2026-12-01T00:00:00Z'),
    pr(2, 'octocat', '2026-12-02T00:00:00Z'),
    pr(3, 'renovate', '2026-12-03T00:00:00Z', { isDraft: true }),
    pr(4, 'dependabot', '2026-12-04T00:00:00Z'),
  ];

  it('keeps configured authors, newest first, tagged with their bot', () => {
    const result = filterBotPullRequests(pullRequests, { authors: ['dependabot', 'renovate'], includeDrafts: true });
    expect(result.map((p) => [p.number, p.bot])).toEqual([
      [4, 'dependabot'],
      [3, 'renovate'],
      [1, 'dependabot'],
    ]);
  });

  it('drops drafts when asked', () => {
    const result = filterBotPullRequests(pullRequests, { authors: ['dependabot', 'renovate'], includeDrafts: false });
    expect(result.map((p) => p.number)).toEqual([4, 1]);
  });

  it('returns nothing when no author is configured', () => {
    expect(filterBotPullRequests(pullRequests, { authors: [], includeDrafts: true })).toEqual([]);
  });
});

describe('groupByBot', () => {
  it('orders groups by the configured author order and puts unknown bots last', () => {
    const bots = filterBotPullRequests(
      [pr(1, 'renovate', '2026-12-01T00:00:00Z'), pr(2, 'dependabot', '2026-12-02T00:00:00Z'), pr(3, 'renovate', '2026-12-03T00:00:00Z')],
      { authors: ['dependabot', 'renovate'], includeDrafts: true },
    );
    const groups = groupByBot(bots, ['dependabot', 'renovate']);
    expect(groups.map((g) => [g.bot, g.pullRequests.map((p) => p.number)])).toEqual([
      ['dependabot', [2]],
      ['renovate', [3, 1]],
    ]);
    expect(formatBotSummary(groups)).toBe('Dependabot 1 · Renovate 2');
    expect(groupByBot(bots, ['renovate']).map((g) => g.bot)).toEqual(['renovate', 'dependabot']);
  });
});

describe('summaries and buckets', () => {
  it('formats the all-repositories summary', () => {
    expect(formatAllReposSummary(0, 0)).toBe('');
    expect(formatAllReposSummary(4, 1)).toBe('4 in 1 repo');
    expect(formatAllReposSummary(23, 9)).toBe('23 in 9 repos');
  });

  it('maps counts to title bar icons', () => {
    expect(countBucket(0)).toBe(0);
    expect(countBucket(7)).toBe(7);
    expect(countBucket(9)).toBe(9);
    expect(countBucket(10)).toBe(10);
    expect(countBucket(250)).toBe(10);
    expect(countBucket(-1)).toBe(0);
  });

  it('formats ages', () => {
    const now = new Date('2026-12-22T12:00:00Z');
    expect(formatAge('2026-12-22T11:15:00Z', now)).toBe('45m');
    expect(formatAge('2026-12-22T09:00:00Z', now)).toBe('3h');
    expect(formatAge('2026-12-10T12:00:00Z', now)).toBe('12d');
    expect(formatAge('2026-07-22T12:00:00Z', now)).toBe('5mo');
    expect(formatAge('2024-12-01T12:00:00Z', now)).toBe('2y');
    expect(formatAge('2026-12-22T12:05:00Z', now)).toBe('0m');
    expect(formatAge('not a date', now)).toBe('');
  });
});
