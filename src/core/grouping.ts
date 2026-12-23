import { authorDisplayName, matchAuthor } from './authors';
import type { BotGroup, BotPullRequest, PullRequest } from './types';

export interface FilterOptions {
  /** Normalized author ids, in display order. */
  readonly authors: readonly string[];
  readonly includeDrafts: boolean;
}

/** Keeps the pull requests whose author is one of the configured authors, newest first. */
export function filterBotPullRequests(pullRequests: readonly PullRequest[], options: FilterOptions): BotPullRequest[] {
  const result: BotPullRequest[] = [];
  for (const pr of pullRequests) {
    if (pr.isDraft && !options.includeDrafts) {
      continue;
    }
    const bot = matchAuthor(pr.authorLogin, options.authors);
    if (bot) {
      result.push({ ...pr, bot });
    }
  }
  return result.sort(compareNewestFirst);
}

/** Groups pull requests by bot, in the order of `authors`. Bots without pull requests are left out. */
export function groupByBot(pullRequests: readonly BotPullRequest[], authors: readonly string[]): BotGroup[] {
  const groups = new Map<string, BotPullRequest[]>();
  for (const pr of pullRequests) {
    const list = groups.get(pr.bot);
    if (list) {
      list.push(pr);
    } else {
      groups.set(pr.bot, [pr]);
    }
  }
  const rank = (bot: string) => {
    const index = authors.indexOf(bot);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  };
  return [...groups.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([bot, list]) => ({ bot, pullRequests: list }));
}

/** "Dependabot 4 · Renovate 2" */
export function formatBotSummary(groups: readonly BotGroup[]): string {
  return groups.map((group) => `${authorDisplayName(group.bot)} ${group.pullRequests.length}`).join(' · ');
}

/** "23 in 9 repos", "4 in 1 repo" or "" when there is nothing open. */
export function formatAllReposSummary(total: number, repoCount: number): string {
  if (total === 0) {
    return '';
  }
  return `${total} in ${repoCount} ${repoCount === 1 ? 'repo' : 'repos'}`;
}

/** Maximum count that gets its own title bar icon; anything above uses the "9+" icon. */
export const MAX_COUNT_ICON = 9;

/** Index of the title bar icon for a count: 0 to 9, or 10 for "9+". */
export function countBucket(count: number): number {
  return Math.min(Math.max(0, Math.floor(count)), MAX_COUNT_ICON + 1);
}

/** Short age such as "45m", "3h", "12d", "5mo" or "2y". */
export function formatAge(createdAt: string, now: Date): string {
  const created = Date.parse(createdAt);
  if (Number.isNaN(created)) {
    return '';
  }
  const minutes = Math.max(0, Math.floor((now.getTime() - created) / 60_000));
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  if (days < 60) {
    return `${days}d`;
  }
  if (days < 365) {
    return `${Math.floor(days / 30)}mo`;
  }
  return `${Math.floor(days / 365)}y`;
}

function compareNewestFirst(a: PullRequest, b: PullRequest): number {
  return Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.number - a.number;
}
