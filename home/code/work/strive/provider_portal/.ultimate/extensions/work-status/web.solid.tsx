import { ArrowUpRightIcon, CheckIcon, CopyIcon, ListChecksIcon, RotateCwIcon } from '@lucide/solid'
import { createMemo, For, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Button } from '@/components/ui/button.solid.tsx'
import {
  actionRef,
  cn,
  defineWebExtension,
  docRef,
  events,
  formatAgo,
  keepLast,
  ROOT,
  switchConversation,
  useAction,
  useCopy,
  useDocOf,
  useNow,
} from '@/sdk/solid'
import { DOCUMENT, deployCommand, pullHead, runsLatest, target } from './lib.ts'
import type { Live, Pull, Status, Step } from './lib.ts'

const PANEL = 'work-status'
const LiveAction = actionRef<null, Live>('work-status', 'live')
const StatusDoc = docRef<Status>(DOCUMENT)

type Running = Extract<Live['env'], { status: 'ok' }>

const short = (sha: string) => sha.slice(0, 7)

function httpsUrl(value: string | undefined) {
  if (!value) return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.href : undefined
  } catch {
    return undefined
  }
}

function Message(props: { children: JSX.Element; error?: boolean }) {
  return (
    <p
      class={cn(
        'px-3 py-2 font-mono text-[11.5px] break-words',
        props.error ? 'text-error' : 'text-muted-foreground',
      )}
    >
      {props.children}
    </p>
  )
}

function Section(props: { label: string; children?: JSX.Element; right?: JSX.Element }) {
  return (
    <div class="flex h-8 items-center gap-2 border-y border-border/60 pr-1.5 pl-3">
      <span class="section-label">{props.label}</span>
      {props.children}
      <span class="ml-auto flex items-center">{props.right}</span>
    </div>
  )
}

function External(props: { href?: string; children: JSX.Element; class?: string; title?: string }) {
  return (
    <Show when={httpsUrl(props.href)} fallback={<span class={props.class}>{props.children}</span>}>
      {(href) => (
        <a
          class={cn('hover:underline', props.class)}
          href={href()}
          rel="noreferrer"
          target="_blank"
          title={props.title}
        >
          {props.children}
          <ArrowUpRightIcon class="ml-0.5 inline size-3 opacity-60" />
        </a>
      )}
    </Show>
  )
}

/** `message <id>` opens the card, `#<id>` the conversation, an https URL a new tab. */
function StepLink(props: { link: string }) {
  const message = () => /^message (\d+)$/.exec(props.link)?.[1]
  const conversation = () => /^#(\d+)$/.exec(props.link)?.[1]
  const open = (event: MouseEvent) => {
    event.preventDefault()
    if (message()) events.emit('messages:open', { message: Number(message()) })
    else if (conversation()) switchConversation(Number(conversation()) as never)
  }
  return (
    <Show
      when={message() || conversation()}
      fallback={
        <External class="text-link" href={props.link} title={props.link}>
          {new URL(props.link).host}
        </External>
      }
    >
      <a
        class="text-link hover:underline"
        href={message() ? `?message=${message()}` : `?conversation=${conversation()}`}
        onClick={open}
      >
        {props.link}
      </a>
    </Show>
  )
}

const stepState: Record<Step['state'], [string, string]> = {
  done: ['done', 'bg-success/12 text-success'],
  doing: ['doing', 'bg-brand/12 text-brand'],
  blocked: ['blocked', 'bg-error/12 text-error'],
  waiting: ['waiting', 'bg-warning/12 text-warning'],
  todo: ['todo', 'bg-muted text-muted-foreground'],
}

function StepRow(props: { step: Step; index: number }) {
  return (
    <li class="flex gap-2 px-3 py-1.5">
      <span class="w-4 shrink-0 pt-px text-right font-mono text-[11px] text-muted-foreground/60">
        {props.index + 1}
      </span>
      <div class="min-w-0 flex-1">
        <div class="flex min-w-0 items-baseline gap-2">
          <span
            class={cn(
              'shrink-0 rounded-sm px-1 font-mono text-[11px]',
              stepState[props.step.state][1],
            )}
          >
            {stepState[props.step.state][0]}
          </span>
          <span
            class={cn(
              'min-w-0 flex-1 text-[13px]',
              props.step.state === 'done' ? 'text-muted-foreground' : 'text-foreground',
            )}
          >
            {props.step.text}
          </span>
          <span class="shrink-0 font-mono text-[11px] text-muted-foreground">
            {props.step.who}
          </span>
        </div>
        <Show when={props.step.note || props.step.links?.length}>
          <div class="mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-2 text-[12px] text-muted-foreground">
            <Show when={props.step.note}>
              <span class="min-w-0">{props.step.note}</span>
            </Show>
            <For each={props.step.links ?? []} keyed={false}>
              {(link) => (
                <span class="font-mono text-[11px]">
                  <StepLink link={link()} />
                </span>
              )}
            </For>
          </div>
        </Show>
      </div>
    </li>
  )
}

const ci: Record<Pull['ci'], [string, string]> = {
  pass: ['ci pass', 'text-success'],
  fail: ['ci fail', 'text-error'],
  pending: ['ci pending', 'text-warning'],
  none: ['no ci', 'text-muted-foreground/60'],
}
const review: Record<Pull['review'], [string, string] | undefined> = {
  approved: ['approved', 'text-success'],
  changes: ['changes requested', 'text-error'],
  required: ['review required', 'text-muted-foreground'],
  none: undefined,
}

type Answer = { tone: 'good' | 'bad' | 'wait' | 'unknown'; text: string; detail?: string }
const tone = {
  good: 'text-success',
  bad: 'text-error',
  wait: 'text-warning',
  unknown: 'text-muted-foreground',
}

/** Ready for review means a pull request exists for the branch and is not a draft. */
function readyAnswer(live: Live | undefined, status: Readonly<Status> | null | undefined): Answer {
  const left = status?.steps.filter((step) => step.state !== 'done').length ?? 0
  const steps = left ? `${left} step${left === 1 ? '' : 's'} left` : undefined
  if (!live) return { tone: 'unknown', text: 'asking GitHub…' }
  if (live.pull.status !== 'ok')
    return { tone: 'unknown', text: 'unknown', detail: live.pull.reason }
  const pull = live.pull.value
  if (!pull) return { tone: 'wait', text: 'no PR yet', detail: steps }
  if (pull.state === 'merged') return { tone: 'good', text: `PR #${pull.number} merged` }
  if (pull.state === 'closed') return { tone: 'bad', text: `PR #${pull.number} closed`, detail: steps }
  if (pullHead(live) === 'stale')
    return { tone: 'unknown', text: `PR #${pull.number} at ${short(pull.head)}`, detail: 'the branch moved: refresh' }
  if (pull.draft) return { tone: 'wait', text: `draft PR #${pull.number}`, detail: steps }
  return { tone: 'good', text: `PR #${pull.number} open`, detail: steps }
}

function envAnswer(live: Live | undefined, status: Readonly<Status> | null | undefined): Answer {
  const env = status?.deploy?.env ?? 'sandbox'
  if (!live) return { tone: 'unknown', text: 'asking…' }
  if (live.env.status !== 'ok')
    return { tone: live.env.status === 'error' ? 'bad' : 'unknown', text: 'unknown', detail: live.env.reason }
  const running = live.env.value.sha
  if (live.head.status !== 'ok')
    return { tone: 'unknown', text: `runs ${short(running)}`, detail: `branch head unknown: ${live.head.reason}` }
  const latest = live.head.value.sha
  if (!latest) return { tone: 'wait', text: 'branch not pushed', detail: `${env} runs ${short(running)}` }
  return runsLatest(latest, running)
    ? { tone: 'good', text: `on latest ${short(latest)}` }
    : { tone: 'bad', text: `behind: runs ${short(running)}`, detail: `latest is ${short(latest)}` }
}

function AnswerLine(props: { label: string; answer: Answer }) {
  return (
    <div class="flex min-w-0 items-baseline gap-2 px-3 py-1">
      <span class="w-28 shrink-0 text-[12px] text-muted-foreground">{props.label}</span>
      <span class={cn('shrink-0 font-mono text-[12.5px]', tone[props.answer.tone])}>
        {props.answer.text}
      </span>
      <Show when={props.answer.detail}>
        <span class="min-w-0 truncate font-mono text-[11px] text-muted-foreground/75" title={props.answer.detail}>
          {props.answer.detail}
        </span>
      </Show>
    </div>
  )
}

function DeployCommand(props: { command: string }) {
  const { copied, copy } = useCopy()
  return (
    <Button
      aria-label="Copy the deploy command"
      class="mx-3 my-1.5 flex h-auto w-[calc(100%-1.5rem)] items-start justify-between gap-2 rounded border border-border/70 bg-muted/40 px-2 py-1.5 text-left font-mono text-[11.5px] font-normal break-all whitespace-normal text-foreground hover:bg-muted/70"
      onClick={() => copy(props.command)}
      size={null}
      title="Copy; the panel never runs it"
      variant={null}
    >
      <span>{props.command}</span>
      <span class="shrink-0 pt-px text-muted-foreground">
        <Show when={copied()} fallback={<CopyIcon class="size-3.5" />}>
          <CheckIcon class="size-3.5 text-success" />
        </Show>
      </span>
    </Button>
  )
}

function Row(props: { label: string; children: JSX.Element }) {
  return (
    <div class="flex min-w-0 items-baseline gap-2 px-3 py-0.5 font-mono text-[11.5px]">
      <span class="w-16 shrink-0 font-sans text-[12px] text-muted-foreground">{props.label}</span>
      <span class="min-w-0 break-all text-foreground">{props.children}</span>
    </div>
  )
}

function WorkStatus() {
  const status = useDocOf(() => ROOT, StatusDoc)
  // A new branch or deploy target in the document asks GitHub and the environment again.
  const current = () => target(status())
  const live = useAction(LiveAction, null, { onError: keepLast, on: current })
  const now = useNow(60_000)
  // An answer (or failure) for another branch or deploy target than the document names now is never shown as current.
  const value = createMemo(() => {
    const data = live.data()
    return data && data.target === current() ? data : undefined
  })
  const env = () => status()?.deploy?.env ?? 'sandbox'
  const latest = () => {
    const data = value()
    return data?.head.status === 'ok' ? data.head.value.sha : undefined
  }
  const command = () => {
    const sha = latest()
    const target = status()?.deploy?.env
    return sha && target ? deployCommand(target, sha) : undefined
  }
  const updated = () => {
    const doc = status()
    if (!doc?.updatedAt) return undefined
    const by = doc.updatedBy
    return `updated ${formatAgo(doc.updatedAt, now(), { ago: true })}${by?.conversation !== undefined ? ` by #${by.conversation}` : by?.source ? ` by ${by.source}` : ''}`
  }
  const done = () => status()?.steps.filter((step) => step.state === 'done').length ?? 0
  return (
    <div class="pb-4">
      <div class="flex h-8 items-center gap-2 border-b border-border/60 pr-1.5 pl-3">
        <span class="section-label">work status</span>
        <Show when={value()}>
          {(data) => (
            <span class="min-w-0 truncate font-mono text-[11px] text-muted-foreground/70">
              live {formatAgo(data().at, now(), { ago: true })}
            </span>
          )}
        </Show>
        <Button
          aria-label="Refresh Work status"
          class="ml-auto h-6 gap-1 px-1.5 font-mono text-[11px] font-normal text-muted-foreground pointer-coarse:h-8 [&_svg]:size-3"
          disabled={live.loading()}
          onClick={() => live.refetch()}
          size="xs"
          title="Ask GitHub and the environment again"
          type="button"
          variant="ghost"
        >
          <RotateCwIcon class={cn(live.loading() && 'animate-spin')} />
        </Button>
      </div>
      <Show when={status()?.headline || status()?.ticket}>
        <div class="flex min-w-0 flex-col gap-0.5 px-3 pt-2 pb-1">
          <Show when={status()?.headline}>
            <span class="text-[13px] text-foreground">{status()!.headline}</span>
          </Show>
          <Show when={status()?.ticket}>
            {(ticket) => (
              <External class="truncate text-[12px] text-link" href={ticket().url} title={ticket().url}>
                {ticket().title ?? 'ticket'}
              </External>
            )}
          </Show>
        </div>
      </Show>
      <div class="py-1.5">
        <AnswerLine answer={readyAnswer(value(), status())} label="ready for review" />
        <AnswerLine answer={envAnswer(value(), status())} label={`${env()} on latest`} />
      </div>
      <Show when={live.error()}>
        <Message error>
          refresh failed{value() ? ', showing the last answer' : ''}: {live.error()?.message}
        </Message>
      </Show>
      <Section label="steps">
        <Show when={status()?.steps.length}>
          <span class="font-mono text-[11px] text-muted-foreground/70">
            {done()}/{status()!.steps.length} done
          </span>
        </Show>
      </Section>
      <Show
        when={status()?.steps.length}
        fallback={
          <Message>
            No status yet: an agent writes it with the work-status setStatus action.
          </Message>
        }
      >
        <ol class="py-1">
          <For each={status()!.steps} keyed={false}>
            {(step, index) => <StepRow index={index} step={step()} />}
          </For>
        </ol>
      </Show>
      <Show when={updated()}>
        <p class="px-3 pt-0.5 font-mono text-[11px] text-muted-foreground/70">{updated()}</p>
      </Show>
      <Section label="github" />
      <Show when={value()} fallback={<Message>asking GitHub…</Message>}>
        {(data) => (
          <div class="py-1.5">
            <Row label="branch">{data().branch ?? '—'}</Row>
            <Row label="latest">
              <Show
                when={data().head.status === 'ok'}
                fallback={
                  <span class={data().head.status === 'error' ? 'text-error' : 'text-muted-foreground'}>
                    {(data().head as { reason: string }).reason}
                  </span>
                }
              >
                <Show
                  when={latest()}
                  fallback={
                    <span class="text-warning">
                      not pushed as of {formatAgo(data().at, now(), { ago: true })}
                      <Show when={(data().head as { value: { local?: string } }).value.local}>
                        {(local) => <span class="text-muted-foreground"> · local {short(local())}</span>}
                      </Show>
                    </span>
                  }
                >
                  <span title={latest() ?? undefined}>{latest()}</span>
                </Show>
              </Show>
            </Row>
            <Row label="pr">
              <Show
                when={data().pull.status === 'ok'}
                fallback={<span class="text-error">{(data().pull as { reason: string }).reason}</span>}
              >
                <Show
                  when={(data().pull as { value: Pull | null }).value}
                  fallback={<span class="text-muted-foreground">none for this branch</span>}
                >
                  {(pull) => (
                    <span class="flex min-w-0 flex-wrap gap-x-2">
                      <External class="text-foreground" href={pull().url} title={pull().title}>
                        #{pull().number}
                      </External>
                      <Show when={pull().state !== 'open'}>
                        <span class="text-muted-foreground">{pull().state}</span>
                      </Show>
                      <Show when={pull().draft}>
                        <span class="text-muted-foreground">draft</span>
                      </Show>
                      <Show
                        when={pullHead(data()) !== 'stale'}
                        fallback={
                          <span class="text-warning" title={pull().head}>
                            at {short(pull().head)}, not the latest: refresh
                          </span>
                        }
                      >
                        <External class={ci[pull().ci][1]} href={`${pull().url}/checks`}>
                          {ci[pull().ci][0]}
                        </External>
                        <Show when={review[pull().review]}>
                          {(tag) => <span class={tag()[1]}>{tag()[0]}</span>}
                        </Show>
                      </Show>
                    </span>
                  )}
                </Show>
              </Show>
            </Row>
          </div>
        )}
      </Show>
      <Section label={env()} />
      <Show when={value()} fallback={<Message>asking {env()}…</Message>}>
        {(data) => (
          <div class="py-1.5">
            <Row label="runs">
              <Show
                when={data().env.status === 'ok'}
                fallback={
                  <span class={data().env.status === 'error' ? 'text-error' : 'text-muted-foreground'}>
                    {(data().env as { reason: string }).reason}
                  </span>
                }
              >
                <span>
                  {(data().env as Running).value.sha}
                  <Show when={(data().env as Running).value.branch}>
                    {(branch) => <span class="text-muted-foreground"> · {branch()}</span>}
                  </Show>
                </span>
              </Show>
            </Row>
            <Show
              when={command()}
              fallback={
                <Message>
                  {status()?.deploy
                    ? 'No deploy command: the branch has no commit on GitHub.'
                    : 'No deploy command: the status document names no deploy target.'}
                </Message>
              }
            >
              {(text) => <DeployCommand command={text()} />}
            </Show>
          </div>
        )}
      </Show>
    </div>
  )
}

export default defineWebExtension({
  panels: [{ id: PANEL, title: 'Work status', icon: ListChecksIcon, component: WorkStatus, order: 24 }],
  commands: [
    {
      id: 'work-status.open',
      title: 'Work status: ready for review and deployed sha',
      run: (context) => context.openPanel(PANEL),
    },
  ],
})
