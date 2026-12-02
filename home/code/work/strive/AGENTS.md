# Strive repos

These rules apply to every repo under `~/code/work/strive/` (provider_portal and the other work repos), for every agent.

## Seth's commits and pull requests never name the agent harness

This covers only work authored for Seth: his commits, branches, PRs, reviews and PR comments. How teammates attribute their own work is theirs: never flag tool or harness attribution in a review of someone else's PR.

- Commit messages, branch names, PR titles, PR descriptions and PR comments never mention Ultimate, Pi, Claude or any other agent or harness, agent or conversation numbers (`#18082`), or where the work was discussed ("screenshots in the Ultimate thread"). Write them as the engineer who did the work.
- Git already switches off Ultimate's `Ultimate-Conversation` trailer in these repos, and a pre-push check refuses any commit whose message contains the word "ultimate" (`~/.config/git/config.strive`). When it refuses, reword those commits and push again; never bypass it with `--no-verify`.
- Before `gh pr create` or `gh pr edit`, read the title and body once more for harness mentions.

## PR text gets to the point

No greeting, thanks, praise or friendly intro in PR bodies, reviews or comments. A PR body opens with what changed and why, then how it was verified. A review or review comment opens with the verdict and what blocks merge, then what is good to have, then the rest.

## PR titles say what the PR does

- Write the title by hand as one plain sentence that tells someone scanning the PR list what the whole PR does: the outcome, not the first commit's subject. Never use `gh pr create --fill`.
- PR titles carry no `type(scope):` prefix; the prefix stays on commits.
- When a PR's scope grows, retitle it with `gh pr edit <n> --title`.
- Examples of the sentence itself: "Serve the lat.md docs from a LiveView at /dev/docs", "Update dependencies to clear Hex security advisories".

## Screenshots go inline in the PR description

Show visual changes with screenshots in the PR description, attached with GitHub CLI's `--attach` (gh 2.99+). Never commit images to the repo or the PR branch, and never upload them to a public host (gists, buckets, image hosts).

- Reference each image by its local path in the body file, then attach the same file: gh uploads it to GitHub's private attachment storage, visible only to people with access to the repo, and rewrites the path to the uploaded URL.

  ```bash
  # body.md: ![The changed screen](./screenshot.png)
  gh pr create --base main --title "<what the whole PR does>" --body-file body.md --attach ./screenshot.png
  gh pr edit 123 --body-file body.md --attach ./screenshot.png   # an existing PR
  ```

- Alt text says what the image shows. Attachments the body doesn't reference are appended at the end.
- Screenshots come from dev data only: no PHI, real patient or provider records, or secrets on screen.

## Auth changes get Cloudflare's security audit before the PR opens

When a change touches authentication or authorization (login, sessions, tokens, MFA, OAuth, impersonation, roles, permissions or capabilities, API or webhook auth, password or credential handling), run a security review of its full commit range with Cloudflare's security-audit skill before opening the PR, and fix what it finds.

- Pi: load the `security-audit` skill.
- Ultimate: the skill lives in `~/.pi/agent/git/github.com/cloudflare/security-audit-skill/skills/security-audit/`. Read its `SKILL.md`, `ATTACK-CLASSES.md` and `WEB-PROTOCOL-AND-AUTH.md`, and apply its guidance mode (not the full audit workflow) to the `base..head` diff, through a reviewer you start with that range. In a repo whose review team has a `reviewer-security`, the review already does this.
- Say in the PR description that the security review ran and what it found, without naming the agent that ran it.
