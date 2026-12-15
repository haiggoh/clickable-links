// Adapted from babarot/claude-linkify@99f52f2 hooks/linkify.ts (MIT)
// Turns bare URLs and GitHub/GitLab references in markdown into markdown
// links, leaving code (fenced blocks, inline spans) and existing links alone.
//
// clickable-links changes: the session repository is a `Forge` (GitHub or
// GitLab, from baselane's forge.ts) instead of a GitHub `owner/repo` string;
// MR#123 is a merge/pull request; every href passes baselane's `linkable`.

import type { Forge } from './forge'
import { linkable } from './urls'

const FENCE = /^ {0,3}(`{3,}|~{3,})/

// What must not be touched on a line: inline code, markdown links and
// images, and autolinks. Each is copied through as written.
const PROTECTED = /(`+)[^`]*?\1|!?\[[^\]\n]*\]\([^)\n]*\)|<[a-z][a-z0-9+.-]*:[^>\s]*>/gi

// A bare URL, ASCII only so it stops at Japanese text that follows it
// ("https://example.comを"), or a reference: #123, owner/repo#123 or
// name#123, not preceded by a word character (so a&#123; and the repo in
// owner/repo#1 stay out) and not followed by one.
const TOKEN =
  /(https?:\/\/[A-Za-z0-9\-._~:/?#@!$&'()*+,;=%]+)|(^|[^A-Za-z0-9_/#&@.-])(?:([A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+)|([A-Za-z0-9][A-Za-z0-9._-]*))?#(\d+)(?![A-Za-z0-9_-])/g

// name#123 where the name says what kind of thing #123 is in the session
// repository, rather than naming another repository.
const KINDS: Record<string, 'pull' | 'issues'> = {
  pr: 'pull',
  pull: 'pull',
  mr: 'pull',
  issue: 'issues',
  issues: 'issues',
}

// Words written before #123 that are no repository's name; those stay text
// instead of linking to a repository that does not exist.
const NOT_REPOS = new Set([
  'case',
  'chapter',
  'fig',
  'figure',
  'id',
  'item',
  'line',
  'no',
  'number',
  'option',
  'page',
  'part',
  'phase',
  'round',
  'row',
  'section',
  'step',
  'task',
  'test',
  'ticket',
  'v',
  'version',
])

export type LinkifyOptions = {
  /** name#123 links to the repository `name` of the session repository's owner. */
  repoRefs: boolean
  /**
   * Answers the owner of a bare `name#123`'s repository from evidence (the reply,
   * the session, a checkout, GitHub). With `ownerOf` set, an unanswered name stays
   * text instead of guessing the session owner; without it, the old guess stands.
   */
  ownerOf?: (name: string) => string | undefined
}

// owner/name as written anywhere in the text (the label of an existing link included — it is
// still a true reference), used to resolve a bare name#N. Matches "stewberticus/adobe-mcp"
// in "see stewberticus/adobe-mcp#1"; rejects a bare "adobe-mcp#1" (no owner) and "a/b/c".
// Tester: https://regex101.com/?regex=%28%3F%3A%5E%7C%5B%5EA-Za-z0-9_%2F%23%26%40.-%5D%29%28%5BA-Za-z0-9%5D%5BA-Za-z0-9-%5D*%29%5C%2F%28%5BA-Za-z0-9%5D%5BA-Za-z0-9._-%5D*%29%28%3F%21%5BA-Za-z0-9_%2F-%5D%29&flags=g&testString=see%20stewberticus%2Fadobe-mcp%231
const QUALIFIED = /(?:^|[^A-Za-z0-9_/#&@.-])([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9][A-Za-z0-9._-]*)(?![A-Za-z0-9_/-])/g

/** Bare `name#123` names in `text`: not a kind, not a non-repo word, not a number. */
export function bareRefNames(text: string): string[] {
  const names = [...text.matchAll(TOKEN)].flatMap(m => {
    const name = m[3] === undefined ? m[4] : undefined
    if (name === undefined) return []
    const lower = name.toLowerCase()
    if (KINDS[lower] !== undefined || NOT_REPOS.has(lower) || /^\d+$/.test(name)) return []
    return [lower]
  })
  return [...new Set(names)]
}

/** name -> its owner, where the text names `owner/name` exactly once per name. */
export function ownersInText(text: string): Map<string, string> {
  const seen = [...text.matchAll(QUALIFIED)].reduce<Map<string, Set<string>>>((acc, m) => {
    const low = (m[2] ?? '').toLowerCase()
    const owners = acc.get(low) ?? new Set<string>()
    return acc.set(low, owners.add(m[1] ?? ''))
  }, new Map())
  const out = [...seen.entries()].reduce<Map<string, string>>((acc, [low, owners]) => {
    const only = owners.size === 1 ? [...owners][0] : undefined
    return only !== undefined ? acc.set(low, only) : acc
  }, new Map())
  return out
}

/** A URL without the punctuation that ends the sentence around it. */
function trimUrl(url: string): string {
  let end = url.length
  for (;;) {
    const last = url[end - 1] ?? ''
    if (/[.,;:!?'*]/.test(last)) {
      end--
      continue
    }
    if (last === ')') {
      const body = url.slice(0, end)
      if (body.split('(').length < body.split(')').length) {
        end--
        continue
      }
    }
    return url.slice(0, end)
  }
}

function link(text: string, href: string): string {
  const label = text.replace(/([\\*_~[\]])/g, '\\$1')
  const dest = /[()\s]/.test(href) ? `<${href}>` : href
  return `[${label}](${dest})`
}

/** The page of issue or pull request `num` in `path` on `forge`'s host. */
function pageOf(forge: Forge, path: string, kind: 'pull' | 'issues', num: string): string | null {
  const gitlab = forge.host === 'gitlab.com'
  const section = gitlab ? (kind === 'pull' ? '-/merge_requests' : '-/issues') : kind
  return linkable(`https://${forge.host}/${path}/${section}/${num}`) ?? null
}

/** Where a reference points, or null when it stays text. */
function resolveRef(
  qualified: string | undefined,
  name: string | undefined,
  num: string,
  forge: Forge | undefined,
  options: LinkifyOptions,
  seen: Map<string, string>,
): string | null {
  // owner/repo#123 names a GitHub repository wherever the session is.
  // /issues/<n> redirects to the pull request when the number is one.
  if (qualified !== undefined) return linkable(`https://github.com/${qualified}/issues/${num}`) ?? null
  if (forge === undefined) return null
  if (name === undefined) return pageOf(forge, forge.path, 'issues', num)
  const lower = name.toLowerCase()
  const kind = KINDS[lower]
  if (kind !== undefined) return pageOf(forge, forge.path, kind, num)
  if (!options.repoRefs || NOT_REPOS.has(lower) || /^\d+$/.test(name)) return null
  // A bare name resolves to the owner the reply itself names, else to what ownerOf
  // answers from evidence (session, checkout, GitHub). With ownerOf set but no
  // answer, the name stays text — never a guessed sibling URL.
  const owner = seen.get(lower) ?? options.ownerOf?.(lower)
  if (owner !== undefined) return pageOf(forge, `${owner}/${name}`, 'issues', num)
  if (options.ownerOf !== undefined) return null
  // A sibling repository: same owner (GitHub) or same group (GitLab).
  const parent = forge.path.slice(0, forge.path.lastIndexOf('/'))
  return pageOf(forge, `${parent}/${name}`, 'issues', num)
}

function linkifyPlain(text: string, forge: Forge | undefined, options: LinkifyOptions, seen: Map<string, string>): string {
  return text.replace(
    TOKEN,
    (
      whole,
      url: string | undefined,
      before: string,
      qualified: string | undefined,
      name: string | undefined,
      num: string,
    ) => {
      if (url !== undefined) {
        const trimmed = trimUrl(url)
        return link(trimmed, trimmed) + url.slice(trimmed.length)
      }
      const href = resolveRef(qualified, name, num, forge, options, seen)
      if (href === null) return whole
      return before + link(`${qualified ?? name ?? ''}#${num}`, href)
    },
  )
}

function linkifyLine(line: string, forge: Forge | undefined, options: LinkifyOptions, seen: Map<string, string>): string {
  let out = ''
  let last = 0
  for (const match of line.matchAll(PROTECTED)) {
    out += linkifyPlain(line.slice(last, match.index), forge, options, seen) + match[0]
    last = match.index + match[0].length
  }
  return out + linkifyPlain(line.slice(last), forge, options, seen)
}

/**
 * The markdown with bare URLs and issue references made links. `forge` is
 * the session repository, which #123, PR#123 and name#123 point into;
 * undefined leaves them as text.
 */
export function linkifyRefs(markdown: string, forge: Forge | undefined, options: LinkifyOptions = { repoRefs: true }): string {
  if (!markdown.includes('http') && !markdown.includes('#')) return markdown
  // owner/name pairs named in this reply resolve its bare name#N refs.
  const seen = ownersInText(markdown)
  let fence: string | null = null
  return markdown
    .split('\n')
    .map(line => {
      const marker = FENCE.exec(line)?.[1]
      if (fence !== null) {
        // A fence closes with the same character, at least as many times.
        if (marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length) fence = null
        return line
      }
      if (marker !== undefined) {
        fence = marker
        return line
      }
      // Indented code blocks are not told apart from nested list items,
      // which replies use far more; both are linkified.
      return linkifyLine(line, forge, options, seen)
    })
    .join('\n')
}
