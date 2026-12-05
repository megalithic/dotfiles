import { onCleanup, Show } from 'solid-js'
import { actionRef, api, defineWebExtension, errorMessage, notify, type LinkRenderer } from '@/sdk/solid'

const Open = actionRef<{ url: string }, { action: string; url: string; ms: number }>('tidewave', 'open')

const LOOPBACK = /^(?:localhost|127\.0\.0\.1|\[::1\])$|\.localhost$/

/**
 * A loopback Tidewave page (`http://localhost:<port>/tidewave…`). Only on a page served from this machine: a viewer
 * over the tailnet would focus a tab on the hub's Mac, not theirs.
 */
export function isTidewave(href: string, page = location.hostname): boolean {
  const url = URL.parse(href)
  return (
    !!url &&
    LOOPBACK.test(page) &&
    url.protocol === 'http:' &&
    !!url.port &&
    LOOPBACK.test(url.hostname) &&
    (url.pathname === '/tidewave' || url.pathname.startsWith('/tidewave/'))
  )
}

/** Focus the port's Tidewave tab or open one, instead of a new browser tab per click. */
function open(href: string) {
  api.action(Open, { url: href }).catch((error: unknown) => {
    notify({ level: 'info', message: `Tidewave: ${errorMessage(error)}` })
    window.open(href, '_blank', 'noreferrer')
  })
}

/** Markdown links: the core link is a button behind an "Open external link?" dialog; this one is an anchor, so Clicks takes it. */
const TidewaveLink: LinkRenderer = (props) => (
  <Show when={isTidewave(props.href)} fallback={props.core}>
    <a class="link" href={props.href} title={`Focus or open Tidewave (${props.href})`}>
      {props.children}
    </a>
  </Show>
)

/** Every Tidewave anchor on the page (these links, Inbox card links): one capture listener, before any other handler. */
function Clicks() {
  const onClick = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button > 1) return
    const anchor = (event.target as Element | null)?.closest?.('a[href]')
    const href = anchor instanceof HTMLAnchorElement ? anchor.href : undefined
    if (!href || !isTidewave(href)) return
    event.preventDefault()
    event.stopPropagation()
    open(href)
  }
  document.addEventListener('click', onClick, true)
  document.addEventListener('auxclick', onClick, true)
  onCleanup(() => {
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('auxclick', onClick, true)
  })
  return null
}

export default defineWebExtension({ link: TidewaveLink, slots: { overlay: [Clicks] } })
