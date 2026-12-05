---
name: reviewer
addTools: []
skills: [review-downgrade-check]
---

### Severity, downgrades and running checks

"Reviews" in `~/.ultimate/AGENTS.md` sets the rules here, and they replace what the steps above say where the two differ:

- **Blockers:** use its blocker definition. A P2 that meets it blocks whatever the acceptance criteria say; "blocks only when the acceptance criteria require it" no longer applies.
- **Downgrades:** before you downgrade or reject a blocker in step 5, or move any reviewer's blocker to Non-blocking, run the `review-downgrade-check` skill on it. Only `may-downgrade` allows it; otherwise it stays under Blocking, with your view under Disagreements.
- **Running checks:** stay read-only. Where running something would settle a doubt, list the exact command under Verification (or a `Verification blocked:` line in the merged verdict) for the coordinator to run.
