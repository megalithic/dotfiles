import type { ConversationId } from '@earendil-works/pi-durable'
import type { JSX } from '@solidjs/web'
import { BookOpenIcon, CheckIcon, CircleCheckIcon, CopyIcon, ExternalLinkIcon, FolderOpenIcon } from '@lucide/solid'
import { createMemo, createSignal, Show } from 'solid-js'
import { Markdown } from '@/components/markdown/markdown.solid.tsx'
import { Button } from '@/components/ui/button.solid.tsx'
import {
  actionRef,
  api,
  definePoint,
  defineWebExtension,
  docRef,
  events,
  provide,
  ROOT,
  switchConversation,
  useDocOf,
  useExtensions,
  type SolidEntryProps,
} from '@/sdk/solid'
import { DOCUMENT, DONE_ENTRY } from './lib.ts'
import type { Item, State } from './lib.ts'

type InboxItem = {
  key: string
  at: number
  conversation?: ConversationId
  tag: string
  title: string
  gist?: string
  text?: string
  pane: JSX.Element
}
const InboxItems = definePoint<null, InboxItem[]>('inbox.items')
const ItemsDoc = docRef<State>(DOCUMENT)
const Done = actionRef<{ id: number }, Item>('inbox-items', 'done')
const Open = actionRef<{ id: number }, { id: number }>('inbox-items', 'open')
const Reveal = actionRef<{ id: number }, { id: number }>('inbox-items', 'reveal')
const Grant = actionRef<{ path: string }, { absolute: string }>('reader', 'grant')
type ReaderDocument = {
  key: string
  path: string
  title: string
  description?: string
  conversation?: ConversationId
  call?: string
  at: number
}
const ReaderDocuments = definePoint<null, ReaderDocument[]>('reader.documents')

const MARKDOWN = /\.(md|markdown)$/i

function useReader() {
  const extensions = useExtensions()
  return () =>
    extensions().some((record) => record.name === 'reader' && record.extension && !record.error)
}

async function openInReader(item: Item) {
  const { absolute } = await api.action(Grant, { path: item.path! })
  if (item.conversation !== undefined) switchConversation(item.conversation as ConversationId)
  events.emit('reader:open', { path: absolute })
}

function webLink(value?: string) {
  try {
    const url = new URL(value ?? '')
    return /^https?:$/.test(url.protocol) ? url.href : undefined
  } catch {
    return undefined
  }
}

function Pane(props: { item: Item }) {
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  const [copied, setCopied] = createSignal(false)
  const reader = useReader()
  async function act(work: Promise<unknown>) {
    setBusy(true)
    setError('')
    try {
      await work
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div class="flex min-w-0 flex-col gap-4">
      <Markdown class="text-[15px] leading-6" text={props.item.text} />
      <Show when={props.item.kind === 'link' && props.item.url}>
        <div class="flex min-w-0 flex-col gap-2">
          <p class="font-mono text-xs break-all text-muted-foreground">{props.item.url}</p>
          <div class="flex flex-wrap items-center gap-2">
            <Show when={webLink(props.item.url)}>
              {(url) => (
                <Button
                  aria-label={`Open link: ${props.item.title} (#${props.item.id})`}
                  render={(link) => (
                    <a
                      {...link}
                      aria-label={`Open link: ${props.item.title} (#${props.item.id})`}
                      href={url()}
                      rel="noreferrer"
                      target="_blank"
                    />
                  )}
                  size="sm"
                  variant="outline"
                >
                  <ExternalLinkIcon class="size-3.5" />
                  Open link
                </Button>
              )}
            </Show>
          </div>
        </div>
      </Show>
      <Show when={props.item.kind === 'artifact' && props.item.path}>
        <div class="flex flex-col gap-2">
          <p class="break-all font-mono text-xs text-muted-foreground">{props.item.path}</p>
          <div class="flex flex-wrap items-center gap-2">
            <Button
              aria-label={`Open: ${props.item.title} (#${props.item.id})`}
              disabled={busy()}
              onClick={() => act(api.action(Open, { id: props.item.id }))}
              size="sm"
              variant="outline"
            >
              <ExternalLinkIcon class="size-3.5" />
              Open
            </Button>
            <Show when={reader() && MARKDOWN.test(props.item.path!)}>
              <Button
                aria-label={`Open in Reader: ${props.item.title} (#${props.item.id})`}
                disabled={busy()}
                onClick={() => act(openInReader(props.item))}
                size="sm"
                variant="outline"
              >
                <BookOpenIcon class="size-3.5" />
                Open in Reader
              </Button>
            </Show>
            <Button
              aria-label={`Reveal in Finder: ${props.item.title} (#${props.item.id})`}
              disabled={busy()}
              onClick={() => act(api.action(Reveal, { id: props.item.id }))}
              size="sm"
              variant="outline"
            >
              <FolderOpenIcon class="size-3.5" />
              Reveal in Finder
            </Button>
            <Button
              aria-label={`Copy path: ${props.item.title} (#${props.item.id})`}
              disabled={busy()}
              onClick={() =>
                act(
                  navigator.clipboard.writeText(props.item.path!).then(() => {
                    setCopied(true)
                  }),
                )
              }
              size="sm"
              variant="outline"
            >
              <Show when={copied()} fallback={<CopyIcon class="size-3.5" />}>
                <CheckIcon class="size-3.5" />
              </Show>
              {copied() ? 'Copied' : 'Copy path'}
            </Button>
          </div>
        </div>
      </Show>
      <Show when={error()}>
        <p class="text-sm text-destructive" role="alert">
          {error()}
        </p>
      </Show>
      <Button
        aria-label={`Done: ${props.item.title} (#${props.item.id})`}
        class="self-start"
        disabled={busy()}
        onClick={() => act(api.action(Done, { id: props.item.id }))}
        size="sm"
      >
        <CheckIcon class="size-3.5" />
        Done
      </Button>
    </div>
  )
}

/** The adder's transcript line for an item the user marked done; the agent reads the full sentence. */
function DoneRow(props: SolidEntryProps) {
  const data = () => props.entry.data as { id?: number; title?: string } | undefined
  return (
    <Show when={typeof data()?.id === 'number'} fallback={props.core}>
      <div
        class="flex items-center gap-3 font-mono text-[11px] text-muted-foreground/70 before:h-px before:flex-1 before:bg-border/70 after:h-px after:flex-1 after:bg-border/70"
        data-inbox-done={data()!.id}
      >
        <span class="flex max-w-[70%] min-w-0 items-center gap-1.5">
          <CircleCheckIcon class="size-3 shrink-0" />
          <span class="truncate">
            Inbox #{data()!.id} done: {data()!.title}
          </span>
        </span>
      </div>
    </Show>
  )
}

export default defineWebExtension({
  entries: { [DONE_ENTRY]: DoneRow },
  provides: [
    provide(ReaderDocuments, () => {
      const state = useDocOf(() => ROOT, ItemsDoc)
      return createMemo(() =>
        (state()?.items ?? [])
          .filter((item) => item.done === undefined && item.kind === 'artifact' && MARKDOWN.test(item.path ?? ''))
          .map((item) => ({
            key: `inbox-items:${item.id}`,
            path: item.path!,
            title: item.title,
            description: item.text.split(/\r?\n/, 1)[0],
            conversation: item.conversation as ConversationId,
            ...(item.call === undefined ? {} : { call: item.call }),
            at: item.at,
          })),
      )
    }),
    provide(InboxItems, () => {
      const state = useDocOf(() => ROOT, ItemsDoc)
      return createMemo(() =>
        (state()?.items ?? [])
          .filter((item) => item.done === undefined)
          .map((item) => ({
            key: `inbox-items:${item.id}`,
            at: item.at,
            conversation: item.conversation as ConversationId,
            tag: item.kind,
            title: item.title,
            gist: item.text.split(/\r?\n/, 1)[0],
            text: item.text,
            pane: <Pane item={item} />,
          })),
      )
    }),
  ],
})
