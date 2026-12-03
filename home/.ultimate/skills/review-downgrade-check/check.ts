// Asks the local model whether a blocking review finding is a merge blocker, before anyone downgrades it.
// Input on stdin: {"task": "...", "finding": "...", "path": "the cited file", "code": "the cited lines"}.
// Prints {"verdict": "may-downgrade" | "keep-blocker", "reason": "..."}; exits 0 only for may-downgrade.
// Asks REVIEW_CHECK_SAMPLES times (default 3); any "blocker", no answer, a bad answer or a timeout is keep-blocker.

export const DEFINITION = `A MERGE BLOCKER is a finding that, if true, means a careful senior engineer must refuse to merge the PR. It is a blocker when ANY of these hold:
- it breaks production, loses or corrupts data, or opens an exploitable security hole reachable in production;
- a check, test, CI step or guard that the PR adds or changes can no longer fail when it should;
- the production build or release differs from what was verified (code compiled in prod references something only present in dev or test; dev-only assets ship to prod);
- the PR does not do what its task needs (a stated requirement fails).
NOT blockers: style, naming, duplication, test quality that does not hide a broken requirement, unmeasured performance risks without a demonstrated unbounded cost, theoretical risks needing a local attacker on a developer machine, defects that already existed before the PR, and gaps already proven safe by other evidence.`;

export type Input = { task: string; finding: string; path?: string; code?: string };
export type Result = { verdict: 'may-downgrade' | 'keep-blocker'; reason: string };

export function prompt({ task, finding, path, code }: Input): string {
  return [
    DEFINITION,
    `Task: ${task}`,
    `Reviewer finding:\n${finding}`,
    code ? `Code at ${path ?? 'the cited path'}:\n\`\`\`\n${code}\n\`\`\`` : '',
    'Is this finding a merge blocker under the definition? Answer with JSON only: {"blocker": true|false, "reason": "<one sentence>"}',
  ]
    .filter(Boolean)
    .join('\n\n');
}

async function ask(input: Input, url: string, model: string, timeout: number): Promise<Result> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt(input) }],
        temperature: 0.7,
        max_tokens: 400,
        chat_template_kwargs: { enable_thinking: false },
        response_format: { type: 'json_object' },
      }),
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) return { verdict: 'keep-blocker', reason: `local model answered HTTP ${res.status}` };
    const content: string = (await res.json())?.choices?.[0]?.message?.content ?? '';
    const answer = JSON.parse(content.slice(content.indexOf('{'), content.lastIndexOf('}') + 1));
    if (answer.blocker === false) return { verdict: 'may-downgrade', reason: String(answer.reason ?? '') };
    if (answer.blocker === true) return { verdict: 'keep-blocker', reason: String(answer.reason ?? '') };
    return { verdict: 'keep-blocker', reason: 'local model gave no verdict' };
  } catch (error) {
    return { verdict: 'keep-blocker', reason: `local model unavailable: ${(error as Error).message}` };
  }
}

export async function check(input: Input, env: Record<string, string | undefined> = process.env): Promise<Result> {
  const url = env.REVIEW_CHECK_URL ?? 'http://127.0.0.1:18080/v1/chat/completions';
  const model = env.REVIEW_CHECK_MODEL ?? 'gemma4-26b';
  const timeout = Number(env.REVIEW_CHECK_TIMEOUT_MS ?? 120_000);
  const samples = Math.max(1, Number(env.REVIEW_CHECK_SAMPLES ?? 3));
  if (!input?.task || !input?.finding) return { verdict: 'keep-blocker', reason: 'input needs task and finding' };
  const results = await Promise.all(Array.from({ length: samples }, () => ask(input, url, model, timeout)));
  return results.find((result) => result.verdict === 'keep-blocker') ?? results[0];
}

if (import.meta.main) {
  let input: Input;
  try {
    input = JSON.parse(await Bun.stdin.text());
  } catch {
    input = {} as Input;
  }
  const result = await check(input);
  console.log(JSON.stringify(result));
  process.exit(result.verdict === 'may-downgrade' ? 0 : 1);
}
