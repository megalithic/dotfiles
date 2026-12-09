One stream of work at a glance beside the conversation: the steps left before it is ready for review, and whether the deploy environment runs the branch's latest commit.

## Panel

**Work status** (right panel, or ⌘K → "Work status") answers two questions at the top:

- **ready for review:** the branch's pull request on GitHub: `no PR yet`, `draft PR #n`, `PR #n open`, merged or closed, with the steps still open.
- **<env> on latest:** the branch head on GitHub against the sha the environment's version endpoint reports: `on latest`, `behind` with both short shas, `branch not pushed`, or `unknown` with the reason.

Below: the ordered **steps** from the status document (state, who acts, a note, links to `message <id>` cards, `#<conversation>` and https pages) with "updated <time> by #<conversation>"; **github** (branch, latest sha or "not pushed as of <time>" with the local head, the pull request with draft, CI and review as My PRs shows them); and the **environment** (the running sha and branch, and `mise run deploy --env <env> <full sha>`, copied on click). The panel never runs the deploy.

The GitHub and environment parts are asked live when the panel opens, when the status document's branch or deploy target changes, and on Refresh; never from the document, and never polled. A failure shows as an error in its own row, never as the last answer.

Invariants (keep them when changing the code):

- **An answer belongs to one target.** Every `live` answer carries `target` (the document's branch, env and version URL it read); the panel shows only an answer whose `target` equals the document's current one, so an older answer or one still in flight for a previous branch or environment never appears as current.
- **Unknown is never "not pushed".** A branch counts as not pushed only on a 404 for the branch while the repository itself is readable to `gh`; any other failure is an error.
- **The pull request is this repository's.** Pull requests from a fork's branch of the same name (`isCrossRepository`) are left out.
- **CI and review belong to the latest commit.** The branch and its pull request are two reads; when an open pull request's head differs from the branch's latest sha (`pullHead` is `stale`), the panel shows the pull request's sha and asks for a refresh instead of its CI and review.

## Actions

- `live` → `{at, target, branch?, head, pull, env}`, each part `{status: 'ok', value}`, `{status: 'missing', reason}` or `{status: 'error', reason}`. Read-only: `gh api repos/{owner}/{repo}/branches/<branch>` (a 404 is "not pushed", then `git rev-parse` of the local branch), `gh pr list --head <branch> --state all`, and one GET to `deploy.versionUrl`: https only, no credentials or cookies, no redirects, 8 s and 64 KiB at most; only `git_sha` and `git_branch` are read from its JSON and the body is never returned.
- `setStatus {headline?, ticket?, branch?, deploy?, steps?}` → the stored status. Each field given replaces the stored one, `null` clears it, a field left out stays. It is the only write, to the `work-status.status` document on the root conversation, and records the time and the calling conversation.
  - `headline`: 1–200 characters.
  - `ticket: {url, title?}`: an https URL.
  - `branch`: a plain git branch name (`[A-Za-z0-9._/-]`).
  - `deploy: {env, versionUrl}`: `env` is `staging`, `sandbox` or `construction` (never production); `versionUrl` an https URL answering `{"git_sha": …}`.
  - `steps: [{text, state, who, note?, links?}]`, at most 20: `state` is `done`, `doing`, `blocked`, `waiting` (on someone outside, such as Seth) or `todo`; `links` at most 6 of `message <id>`, `#<id>` or https URLs.

```js
await tools.action({ extension: 'work-status', action: 'setStatus', args: {
  headline: 'Feature X', ticket: { url: 'https://…', title: '…' }, branch: '…',
  deploy: { env: 'sandbox', versionUrl: 'https://…/api/version' },
  steps: [{ text: 'Open the PR', state: 'waiting', who: 'Seth', links: ['message 123'] }],
} })
```

Everything specific (repository, branch, URLs, ticket) comes at runtime from the document and the project's git remote; nothing of it is in this folder.

## Deploying

Versioned in dotfiles beside `spp-prs` and linked per file by `mise run update:dotfiles`. Tests: `bun test ./.ultimate/tests/work-status.test.ts` in dotfiles. Type-check with `node ~/code/oss/ultimate/scripts/check-extension.ts <this folder>`.
