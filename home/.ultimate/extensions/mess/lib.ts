import { realpath } from 'node:fs/promises'
import type { IncomingHttpHeaders } from 'node:http'
import { join } from 'node:path'

export type HubMap = {
  domain: string
  /**
   * Top-level `<name>.mess.sh` names. Caddy redirects one with a `hub` to that hub's canonical origin, and proxies
   * one with a `port` to that port of the machine's Tailscale Serve address (a service that is no hub). One with a
   * `to` redirects to another top-level name. Only Caddy reads `names`: no hub's origin comes from it.
   */
  names?: Record<string, { machine: string; hub: string } | { machine: string; port: number } | { to: string }>
  machines: Record<
    string,
    {
      alias?: string
      aliases?: string[]
      main?: string
      hubs: Record<string, { root: string; serve: number; aliases?: string[] }>
    }
  >
}

async function existingRoot(path: string) {
  try {
    return await realpath(path)
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return undefined
    throw error
  }
}

export async function originForProject(map: HubMap, projectRoot: string, home: string, hostname: string) {
  const project = await realpath(projectRoot)
  const machine = hostname.split('.')[0].toLowerCase()
  for (const [name, hub] of Object.entries(map.machines[machine]?.hubs ?? {})) {
    const root = hub.root === '~'
      ? home
      : hub.root.startsWith('~/') ? join(home, hub.root.slice(2)) : hub.root
    if ((await existingRoot(root)) === project) {
      return `https://${name}.${machine}.${map.domain}`
    }
  }
  return undefined
}

export async function originsForProjects(map: HubMap, roots: string[], home: string, hostname: string) {
  const origins: Record<string, string> = {}
  for (const root of roots) {
    const resolved = await existingRoot(root)
    const origin = resolved && (await originForProject(map, resolved, home, hostname))
    if (origin) origins[root] = origin
  }
  return { domain: map.domain, origins }
}

export function ownerLogins(output: string): string[] | undefined {
  const node = JSON.parse(output, (property: string, value: unknown, context?: { source?: string }) =>
    property === 'UserID' && typeof value === 'number' ? context?.source : value,
  ) as {
    Self?: { UserID?: string }
    User?: Record<string, { LoginName?: string }>
  }
  const login = node.Self?.UserID ? node.User?.[node.Self.UserID]?.LoginName : undefined
  return typeof login === 'string' && login ? [login] : undefined
}

export function ownerVerifier(readOwner: () => Promise<string[] | undefined>) {
  let owners: string[] | undefined
  let pending: Promise<string[] | undefined> | undefined
  return async ({ headers }: { headers: IncomingHttpHeaders }) => {
    const login = headers['tailscale-user-login']
    if (typeof login !== 'string') return undefined
    try {
      if (!owners) {
        pending ??= Promise.resolve().then(readOwner).finally(() => {
          pending = undefined
        })
        owners ??= await pending
      }
      return owners?.includes(login) ? { login } : undefined
    } catch {
      // Fail closed; the next request retries the owner lookup.
      return undefined
    }
  }
}
