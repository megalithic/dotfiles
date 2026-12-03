---
name: coordinator
addTools: []
---

### Security review before every landing

This repository is public on GitHub, and the hk pre-push hook refuses to push `main` while a commit in it has no
recorded `reviewer-security` APPROVED (`mise/scripts/security-review`). Every branch, a small, clear change included:

- Before `workspace submit`, start `reviewer-security` alone on the immutable full-SHA range of your own commits
  (`git merge-base HEAD main`..`HEAD`), unless the review team's verdict on that same range already includes its
  pass. NEEDS CHANGES: fix and re-review the fix range with it.
- On APPROVED, record it from your worktree (it shares the record with `~/.dotfiles`):
  `mise/scripts/security-review record <base> <head> '#<reviewer conversation id>'`, then submit. Commit nothing after
  the review; a new commit needs its own pass.
- Say the reviewer id and range in your report.
