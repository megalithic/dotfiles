---
name: reviewer
addTools: []
skills: [review-downgrade-check]
---

### Severity, downgrades and running checks

"Reviews" in `~/.ultimate/AGENTS.md` sets the rules here, and they replace what the steps above say where the two differ:

- **Blockers:** use its blocker definition. A P2 that meets it blocks whatever the acceptance criteria say; "blocks only when the acceptance criteria require it" no longer applies.
- **Downgrades:** before you downgrade or reject a blocker in step 5, or move any reviewer's blocker to Non-blocking, run the `review-downgrade-check` skill on it. Only `may-downgrade` allows it; otherwise it stays under Blocking, with your view under Disagreements.
- **Adversarial reviewer:** when Available definitions lists no `adversarial-reviewer`, leave its line out of the verdict instead of writing "not run"; the downgrade check above covers downgrades.
- **The brief reaches every reviewer whole:** pass the coordinator's task verbatim, branch base included; add no focus of your own.
- **Re-reviews:** with the fix range, give each reviewer the branch base (the base of the first review) and ask it to apply its method to the whole branch, restate what the fix must not break, and check that the fix swept every path of the finding's class. If the coordinator gave no branch base, ask for none: use the base of your first review.
- **Running checks:** stay read-only. Where running something would settle a doubt, list the exact command under Verification (or a `Verification blocked:` line in the merged verdict) for the coordinator to run.
