# Bot PRs

Shows the open pull requests of Dependabot, Renovate and other bots in VS Code's Source Control view, for github.com and GitHub Enterprise.

## What it adds

- **Title bar count.** Each repository in the Source Control view gets an icon with its number of open bot pull requests (1 to 9, then "9+"), next to its other actions. Click it to jump to that repository's pull requests.
- **Bot Pull Requests view.** A section in the Source Control sidebar that lists the open bot pull requests, grouped by bot, with CI status (passed, failed, running), number and age. Click one to open it in the browser. With several repositories, the list is grouped by repository, most pull requests first, and repositories without any are hidden.
- **Current repository filter.** The filter button in the view's title narrows the list to the repository of the active editor.
- **Status bar count.** The count for the repository of the active editor.

## How it works

Repositories come from VS Code's built-in Git extension, so repositories nested inside workspace folders are included. A repository is shown when one of its remotes points to github.com or to the GitHub Enterprise host set in `github-enterprise.uri`.

Sign-in uses VS Code's built-in GitHub and GitHub Enterprise accounts. The extension asks for the `repo` scope so it can read private repositories.

Pull requests are found with GitHub search: one GraphQL request per 20 repositories asks for open pull requests by the configured authors and also looks each repository up, so a repository that doesn't exist or that the account can't read shows an error instead of zero. This runs every 5 minutes by default and only while the window is focused. Search results can lag a minute or so behind a newly opened pull request.

The list itself is only redrawn while it is on screen: when the Source Control view is closed or the section is collapsed, changes wait until it shows again. The status bar and title bar counts are always kept up to date.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `botPrs.authors` | `["dependabot", "renovate"]` | Authors to show, in group order. `dependabot`, `dependabot[bot]` and `app/dependabot` all work, and so do user accounts such as a self-hosted Renovate user. |
| `botPrs.includeDrafts` | `true` | Include draft pull requests. |
| `botPrs.refreshIntervalMinutes` | `5` | How often to check while the window is focused. |
| `botPrs.remotes` | `["origin", "upstream"]` | Remotes to read the repository from, in order of preference. |
| `botPrs.hideWhenZero` | `true` | Hide the title bar icon and status bar item when a repository has none. |
| `botPrs.titleIcon.enabled` | `true` | Show the title bar icon. |
| `botPrs.statusBar.enabled` | `true` | Show the status bar item. |

For GitHub Enterprise, set `github-enterprise.uri` to the instance URL, for example `https://github.example.com`.

## Development

```sh
npm install
npm run build      # bundle to dist/
npm run typecheck
npm test           # unit tests
npm run icons      # regenerate resources/count/*.svg
npx vsce package   # build a .vsix
```

Press F5 in VS Code to start an Extension Development Host with the extension loaded.

### Adding a host

Hosts are adapters that implement `HostAdapter` in `src/hosts/host.ts`: which remote hosts they own, how to sign in, how to list open pull requests and how to link to them. The GitHub adapter is in `src/hosts/github/`. A new host adds an adapter there and returns it from `createAdapters` in `src/extension.ts`. Remote URL parsing currently accepts `owner/repo` paths only, so hosts with nested groups such as GitLab also need `parseRemoteUrl` in `src/core/remote.ts` to accept them.

## Releasing

Pushing a tag such as `v0.1.0` that matches `package.json` runs `.github/workflows/release.yml`, which publishes to the Visual Studio Marketplace and Open VSX. Both registries are set up for trusted publishing from that workflow, so no tokens or secrets are needed: `vsce publish --oidc` and `ovsx publish --trusted-publishing` exchange the job's GitHub OIDC token for a short-lived publishing token.
