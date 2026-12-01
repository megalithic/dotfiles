import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { promisify } from 'node:util'
import { defineExtension } from '@earendil-works/pi-durable'
import { originForProject, originsForProjects, ownerLogins, ownerVerifier } from './lib.ts'
import type { HubMap } from './lib.ts'

type Host = {
  projectRoot: string
  implement(
    api: { name: 'projects.names' },
    value: { names(roots: string[]): Promise<{ domain: string; origins: Record<string, string> } | undefined> },
  ): void
  access: {
    allow(rule: { origin: string; verify: ReturnType<typeof ownerVerifier> }): () => void
  }
}

const exec = promisify(execFile)
async function readOwner() {
  const args = ['status', '--json']
  const options = { timeout: 15000, maxBuffer: 1024 * 1024 }
  let output: string
  try {
    output = (await exec('/usr/local/bin/tailscale', args, options)).stdout
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    output = (await exec('tailscale', args, options)).stdout
  }
  return ownerLogins(output)
}

export default async function mess(host: Host) {
  const map = JSON.parse(await readFile(new URL('./hubs.json', import.meta.url), 'utf8')) as HubMap
  const origin = await originForProject(map, host.projectRoot, homedir(), hostname())
  if (origin) host.access.allow({ origin, verify: ownerVerifier(readOwner) })
  host.implement({ name: 'projects.names' }, {
    names: (roots) => originsForProjects(map, roots, homedir(), hostname()),
  })
  return defineExtension({ name: 'mess' })
}
