// Resolving a bare `name#N` reference's owner from evidence, so the link points at a
// repository that exists instead of a guessed sibling of the session repository. Sources,
// first hit wins: the session transcript's own `owner/name` mentions, a checkout beside the
// session repository, the owner's GitHub repository list, a GitHub repository search.
// Nothing found answers nothing and the reference stays text.
//
// No machine path is assumed anywhere: the checkout test stats the folder that HOLDS the
// working directory, which is wherever this user keeps the clones.

import type { EngineInterface, SessionMessage } from 'claude-code'
import type { Forge } from './forge'
import { ownersInText } from './refs'

/** One lookup's bound; a late answer is worse than none on a reply's drawing. */
const TIMEOUT_MS = 300
/** How long a transcript scan stays trusted; the transcript only grows. */
const SCAN_MS = 5_000
/** How long a repository list or a checkout test stays trusted. */
const LIST_MS = 60_000
/** The newest transcript messages a scan reads: enough to cover a session's references. */
const SCAN_DEPTH = 50
/** How many names one drawing may resolve. */
const MAX_NAMES = 64

interface Answer {
  owner: string
  at: number
}

const scans = new Map<string, { at: number; map: Map<string, string> }>()
const lists = new Map<string, { at: number; names: Set<string> }>()
const searches = new Map<string, Answer | undefined>()
const checkouts = new Map<string, { at: number; home: boolean }>()

/** A promise that answers undefined once `ms` has passed, so one slow read holds no drawing. */
async function timed<T>($: EngineInterface, p: Promise<T>, ms: number = TIMEOUT_MS): Promise<T | undefined> {
  let timer: { cancel(): void } | undefined
  const late = new Promise<undefined>(done => {
    timer = $.clock.after(ms, () => done(undefined))
  })
  let r: T | undefined
  try {
    r = await Promise.race([p, late])
  } catch {
    r = undefined
  }
  timer?.cancel()
  return r
}

/** The text a transcript message carries: its own, then its tool outcomes'. */
function messageText(m: SessionMessage): string[] {
  const resultText = (result: unknown): string | undefined => {
    if (typeof result === 'string') return result
    const text = (result as { text?: unknown } | undefined)?.text
    return typeof text === 'string' ? text : undefined
  }
  const fromTool = (m.toolUses ?? []).flatMap(t => [t.text, resultText(t.result)])
  return [m.text, ...fromTool].filter((s): s is string => typeof s === 'string')
}

/** owner/name mentions across the newest transcript messages, where each name names one owner. */
async function historyOwners($: EngineInterface): Promise<Map<string, string>> {
  const now = await $.clock.now().catch(() => 0)
  const hit = scans.get('')
  if (hit !== undefined && now - hit.at <= SCAN_MS) return hit.map
  const messages = await timed($, $.session.messages({ last: SCAN_DEPTH }))
  if (messages === undefined || !Array.isArray(messages)) return hit?.map ?? new Map<string, string>()
  const seen = messages
    .flatMap(messageText)
    .reduce((acc, text) => {
      ownersInText(text).forEach((owner, name) => {
        acc.set(name, (acc.get(name) ?? new Set<string>()).add(owner))
      })
      return acc
    }, new Map<string, Set<string>>())
  const map = [...seen.entries()].reduce<Map<string, string>>((acc, [name, owners]) => {
    const one = owners.size === 1 ? [...owners][0] : undefined
    return one !== undefined ? acc.set(name, one) : acc
  }, new Map())
  scans.set('', { at: now, map })
  return map
}

/** The folder that holds the working directory, where sibling checkouts sit. */
async function parentOfCwd($: EngineInterface): Promise<string | undefined> {
  const cwd = await $.session.cwd().catch(() => undefined)
  if (cwd === undefined) return undefined
  const cut = cwd.length > 1 && cwd.endsWith('/') ? cwd.length - 1 : cwd.length
  const last = cwd.slice(0, cut).lastIndexOf('/')
  return last > 0 ? cwd.slice(0, last) : undefined
}

/** Whether `<folder holding the cwd>/<name>` is a directory — a clone of a sibling repo. */
async function siblingHere($: EngineInterface, name: string): Promise<boolean> {
  const now = await $.clock.now().catch(() => 0)
  const hit = checkouts.get(name)
  if (hit !== undefined && now - hit.at <= LIST_MS) return hit.home
  const parent = await parentOfCwd($)
  if (parent === undefined) return false
  const stat = await timed($, $.fs.stat(`${parent}/${name}`, { resolve: false }))
  const home = stat?.kind === 'dir'
  if (stat !== undefined) checkouts.set(name, { at: now, home })
  return home
}

/** The names in a GitHub repository list page; a failed or odd body answers an empty set. */
function repoNames(text: string | undefined): Set<string> {
  let parsed: unknown
  try {
    parsed = text === undefined ? undefined : JSON.parse(text)
  } catch {
    parsed = undefined
  }
  const rows = Array.isArray(parsed) ? parsed : []
  return rows.reduce<Set<string>>((acc, row) => {
    const name = (row as { name?: unknown }).name
    return typeof name === 'string' ? acc.add(name.toLowerCase()) : acc
  }, new Set())
}

/** The owner's public repository names, one request per minute. */
async function ownerRepoNames($: EngineInterface, owner: string): Promise<Set<string>> {
  const now = await $.clock.now().catch(() => 0)
  const hit = lists.get(owner)
  if (hit !== undefined && now - hit.at <= LIST_MS) return hit.names
  const res = await timed($, $.http.fetch(`https://api.github.com/users/${owner}/repos?per_page=100`))
  if (res?.ok !== true) return hit?.names ?? new Set<string>()
  const names = repoNames(res.text)
  lists.set(owner, { at: now, names })
  return names
}

/** The search answer's repositories; an odd body answers no rows. */
function searchRows(text: string | undefined): readonly { name?: unknown; owner?: { login?: unknown } }[] {
  let parsed: unknown
  try {
    parsed = text === undefined ? undefined : JSON.parse(text)
  } catch {
    parsed = undefined
  }
  const items = (parsed as { items?: unknown } | undefined)?.items
  return Array.isArray(items) ? (items as readonly { name?: unknown; owner?: { login?: unknown } }[]) : []
}

/** The owner of the one repository named exactly `name`, or nothing (ambiguous or absent). */
async function searchedOwner($: EngineInterface, name: string): Promise<string | undefined> {
  const now = await $.clock.now().catch(() => 0)
  const hit = searches.get(name)
  if (hit !== undefined && now - hit.at <= LIST_MS) return hit.owner
  const res = await timed($, $.http.fetch(`https://api.github.com/search/repositories?q=${encodeURIComponent(`${name} in:name`)}&per_page=5`))
  if (res?.ok !== true) return undefined
  const exact = searchRows(res.text).filter(r => typeof r.name === 'string' && r.name.toLowerCase() === name)
  const only = exact.length === 1 ? exact[0] : undefined
  const login = only?.owner?.login
  const owner = typeof login === 'string' ? login : undefined
  searches.set(name, owner === undefined ? undefined : { owner, at: now })
  return owner
}

/** The owner evidence names for one bare reference, or nothing. */
async function ownerFor($: EngineInterface, name: string, owner: string, history: Map<string, string>): Promise<string | undefined> {
  const seenIn = history.get(name)
  if (seenIn !== undefined) return seenIn
  if (await siblingHere($, name)) return owner
  if ((await ownerRepoNames($, owner)).has(name)) return owner
  return searchedOwner($, name)
}

/**
 * name -> the owner that evidence names for it, for a reply's bare references. Without a
 * session repository there is nothing to resolve into and the map is empty.
 */
export async function resolveOwners($: EngineInterface, names: readonly string[], forge: Forge | undefined): Promise<Map<string, string>> {
  if (forge === undefined) return new Map()
  const owner = forge.path.slice(0, forge.path.indexOf('/'))
  const history = await historyOwners($)
  const wanted = [...new Set(names.map(n => n.toLowerCase()))].slice(0, MAX_NAMES)
  const found = await Promise.all(wanted.map(async name => [name, await ownerFor($, name, owner, history)] as const))
  return found.reduce<Map<string, string>>((acc, [name, answer]) => (answer === undefined ? acc : acc.set(name, answer)), new Map())
}

/** Drops the caches: a test, or a settings change, starts from nothing. */
export function resetResolver(): void {
  scans.clear()
  lists.clear()
  searches.clear()
  checkouts.clear()
}