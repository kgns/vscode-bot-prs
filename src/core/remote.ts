import type { RepoRef } from './types';

/**
 * Parses a git remote URL into host, owner and repository name.
 *
 * Supports HTTPS (`https://host/owner/repo.git`), scp-like SSH
 * (`git@host:owner/repo.git`), and `ssh://` or `git://` URLs, with or without
 * credentials, ports, a `.git` suffix or a trailing slash. Returns `undefined`
 * for anything else, including local paths and URLs with more than two path
 * segments (GitLab subgroups are handled by a future GitLab adapter).
 */
export function parseRemoteUrl(remoteUrl: string): RepoRef | undefined {
  const url = remoteUrl.trim();
  if (!url) {
    return undefined;
  }

  let host: string;
  let path: string;

  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url);
  if (scheme) {
    const protocol = scheme[1].toLowerCase();
    if (!['https', 'http', 'ssh', 'git', 'git+ssh', 'ssh+git'].includes(protocol)) {
      return undefined;
    }
    let parsed: URL;
    try {
      parsed = new URL(url.replace(/^[^:]+:/, 'https:'));
    } catch {
      return undefined;
    }
    host = parsed.hostname;
    path = decodeURIComponent(parsed.pathname);
  } else {
    // scp-like syntax: [user@]host:path. A colon before any slash is required,
    // which rules out local paths such as /srv/repo.git or ./repo.
    const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(url);
    // A one-letter "host" is a Windows drive letter (C:/repo), not a host.
    if (!scp || scp[1].length < 2) {
      return undefined;
    }
    host = scp[1];
    path = scp[2];
  }

  const segments = path
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .split('/')
    .filter((segment) => segment.length > 0);

  if (segments.length !== 2 || !host) {
    return undefined;
  }

  const [owner, name] = segments;
  return { host: host.toLowerCase(), owner, name };
}

export interface RemoteInfo {
  readonly name: string;
  readonly fetchUrl?: string;
  readonly pushUrl?: string;
}

/**
 * Picks the repository a working copy belongs to: the first remote named in
 * `preferred` that points to a supported host, otherwise the first remote that
 * does. The fetch URL is tried before the push URL.
 */
export function selectRemoteRepo(
  remotes: readonly RemoteInfo[],
  preferred: readonly string[],
  isSupportedHost: (host: string) => boolean,
): RepoRef | undefined {
  const resolve = (remote: RemoteInfo): RepoRef | undefined => {
    for (const url of [remote.fetchUrl, remote.pushUrl]) {
      const ref = url ? parseRemoteUrl(url) : undefined;
      if (ref && isSupportedHost(ref.host)) {
        return ref;
      }
    }
    return undefined;
  };

  for (const name of preferred) {
    const remote = remotes.find((candidate) => candidate.name === name);
    const ref = remote && resolve(remote);
    if (ref) {
      return ref;
    }
  }
  for (const remote of remotes) {
    const ref = resolve(remote);
    if (ref) {
      return ref;
    }
  }
  return undefined;
}
