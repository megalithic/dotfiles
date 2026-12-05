---
name: review-downgrade-check
description: Ask the Mac's local model whether a blocking review finding is a merge blocker before you downgrade, drop or waive it. Use every time a review lead or coordinator is about to move a blocker to non-blocking or reject it ("Reviews" in ~/.ultimate/AGENTS.md).
---

# Review downgrade check

A safety net, not a filter. On 23 labelled findings, run three times, this check kept every real blocker but also kept about a third of the non-blockers. So its "not a blocker" only allows a downgrade; it never makes one, and its "blocker" stops one.

## Steps

1. For each blocker you want to downgrade, write its input as JSON: the task as the user gave it, the finding as the reviewer wrote it, the `path` it cites and those lines as `code` (`git show <head>:<path>`, about 25 lines either side, with line numbers). Leaving out the path or code makes the check weaker.
2. Run it on this Mac, where the local model runs (llama.cpp on `127.0.0.1:18080`); no code leaves the machine:

   ```bash
   bun ~/.ultimate/skills/review-downgrade-check/check.ts < finding.json
   ```

   It prints `{"verdict": "may-downgrade" | "keep-blocker", "reason": "…"}` in about 3 s (it asks three times and keeps the blocker if any answer says so; the first call loads the model, up to a minute) and exits 0 only for `may-downgrade`.
3. Act on it:
   - `may-downgrade`: you may downgrade, with your own reason from the code. The model's reason is never yours.
   - `keep-blocker`: the finding stays blocking. If you still think it isn't one, it goes to Seth on the blocked-shipping card with both positions; you don't decide it.
   - The model down, slow or answering nonsense is `keep-blocker` (it fails closed).
4. Name the check in the verdict: `[downgraded] Title — why; local check: may-downgrade`.

`REVIEW_CHECK_URL`, `REVIEW_CHECK_MODEL`, `REVIEW_CHECK_SAMPLES` and `REVIEW_CHECK_TIMEOUT_MS` override the endpoint, model (`gemma4-26b`), samples (3) and timeout (120 s).
