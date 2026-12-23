import { describe, expect, it } from 'vitest';
import { parseRemoteUrl, selectRemoteRepo } from '../src/core/remote';

describe('parseRemoteUrl', () => {
  it.each([
    ['https://github.com/lifemote/soothsayer.git', 'github.com', 'lifemote', 'soothsayer'],
    ['https://github.com/lifemote/soothsayer', 'github.com', 'lifemote', 'soothsayer'],
    ['https://github.com/lifemote/soothsayer/', 'github.com', 'lifemote', 'soothsayer'],
    ['https://user:token@github.com/lifemote/soothsayer.git', 'github.com', 'lifemote', 'soothsayer'],
    ['http://GitHub.com/Owner/Repo.GIT', 'github.com', 'Owner', 'Repo'],
    ['git@github.com:lifemote/soothsayer.git', 'github.com', 'lifemote', 'soothsayer'],
    ['github.com:lifemote/soothsayer', 'github.com', 'lifemote', 'soothsayer'],
    ['ssh://git@github.com/lifemote/soothsayer.git', 'github.com', 'lifemote', 'soothsayer'],
    ['ssh://git@ghe.example.com:2222/team/app.git', 'ghe.example.com', 'team', 'app'],
    ['git://github.com/lifemote/soothsayer.git', 'github.com', 'lifemote', 'soothsayer'],
    ['https://ghe.example.com/team/my.repo.git', 'ghe.example.com', 'team', 'my.repo'],
  ])('parses %s', (url, host, owner, name) => {
    expect(parseRemoteUrl(url)).toEqual({ host, owner, name });
  });

  it.each([
    [''],
    ['/srv/git/repo.git'],
    ['./repo'],
    ['../other/repo.git'],
    ['C:/work/repo'],
    ['C:\\work\\repo'],
    ['file:///srv/git/owner/repo.git'],
    ['https://gitlab.com/group/subgroup/repo.git'],
    ['https://github.com/only-owner'],
  ])('rejects %s', (url) => {
    expect(parseRemoteUrl(url)).toBeUndefined();
  });
});

describe('selectRemoteRepo', () => {
  const isGitHub = (host: string) => host === 'github.com';

  it('prefers remotes in the given order', () => {
    const remotes = [
      { name: 'upstream', fetchUrl: 'https://github.com/upstream-owner/repo.git' },
      { name: 'origin', fetchUrl: 'git@github.com:me/repo.git' },
    ];
    expect(selectRemoteRepo(remotes, ['origin', 'upstream'], isGitHub)).toEqual({ host: 'github.com', owner: 'me', name: 'repo' });
    expect(selectRemoteRepo(remotes, ['upstream', 'origin'], isGitHub)?.owner).toBe('upstream-owner');
  });

  it('skips preferred remotes on unsupported hosts', () => {
    const remotes = [
      { name: 'origin', fetchUrl: 'https://gitlab.com/me/repo.git' },
      { name: 'mirror', fetchUrl: 'https://github.com/me/repo.git' },
    ];
    expect(selectRemoteRepo(remotes, ['origin'], isGitHub)?.host).toBe('github.com');
  });

  it('falls back to the push URL', () => {
    const remotes = [{ name: 'origin', fetchUrl: '/local/mirror.git', pushUrl: 'git@github.com:me/repo.git' }];
    expect(selectRemoteRepo(remotes, ['origin'], isGitHub)?.name).toBe('repo');
  });

  it('returns undefined when no remote is supported', () => {
    expect(selectRemoteRepo([{ name: 'origin', fetchUrl: 'https://gitlab.com/me/repo.git' }], ['origin'], isGitHub)).toBeUndefined();
    expect(selectRemoteRepo([], ['origin'], isGitHub)).toBeUndefined();
  });
});
