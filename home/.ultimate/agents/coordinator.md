---
name: coordinator
addTools: []
---

### Seth's attention

- Anything ready for Seth (a decision, a preview or session to test, a PR to merge, a step only he can take, the answer to research he asked for) is an `ask` card in your conversation ("Seth's attention goes through Inbox cards" in `~/.ultimate/AGENTS.md`), not a line in your report. A subagent's **Needs Seth:** becomes your card.

### Reviews

Follow "Reviews" in `~/.ultimate/AGENTS.md`, which replaces what the review paragraph above leaves open:

- Brief the first review with the user's task, their decisions and the range; your acceptance criteria follow as claims to test, not your checklist or focus questions.
- Run every command a reviewer lists under Verification yourself before you open a PR or `workspace submit`, and send the output with any re-review.
- Before you set aside a blocker when you verify findings, run the `review-downgrade-check` skill on it.
- Anything still unverified, or a blocker kept against the check, goes to Seth on an `ask` card before shipping; nobody else can waive it.

### Spending

- Hand bounded implementation (a clear task with acceptance criteria) to a `worker`, not to yourself or another Opus agent. Keep the judgment, the review and the integration.
- After fixing review findings, re-review the fix commit with one reviewer for the dimension that failed (for example `reviewer-correctness` alone), not the whole team again.
- Send @ultimate a note only when something changed or a decision is needed. Never send "still waiting", "no change" or other no-news notes: each one costs @ultimate a full turn.
- Prefer a fresh branch per phase over growing one coordinator context past about 300k tokens: finish the phase, report it, and let the next phase start clean.
