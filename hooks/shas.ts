// Adapted from baselane-sh/mods@4522510 plugins/sha-links/hooks/rules/sha-links.ts (MIT)
//
// Git commit SHAs become links to the commit page of the repository's
// GitHub or GitLab origin: in replies, and under the row of a Bash call that
// ran git. Display only; with no known origin everything stays plain.
// clickable-links change: the rule wrapper (baselane's engine.ts) is gone, and the
// rows are drawn by register.tsx (native links, or pressable ones in Apple Terminal).

import type { RenderInput } from 'claude-code'

import type { Forge } from './forge'
import { commitHref } from './forge'
import { linkTokens } from './marks'
import { outputTexts } from './output'
import { MAX_SCAN } from './urls'

// 7 to 40 lowercase hex digits holding a digit and a letter, not part of a
// longer word, path, URL, number (0x...), color (#...) or file name. A range
// (`a1b2c3d..e4f5a6b`) links both ends. Not one after a word that names a session ("its
// successor 80be81fa"): a session id has a SHA's shape. shortcut: only prose with such a word
// right before the id; a code span or any other phrasing is the git check's job (register.tsx).
// Matches "3f9e2a1" in "fixed in 3f9e2a1"; rejects "#a1b2c3d4", "deadbeef" and "its successor 80be81fa".
// Tester: https://regex101.com/?regex=%28%3F%3C%21%5B%5Cw%2F%3A%23%40%3D%3F%26-%5D%29%28%3F%3C%21%5Cw%5C.%29%28%3F%3C%21%5Cb%28%3F%3A%5BSs%5Dession%7C%5BSs%5Duccessor%7C%5BPp%5Dredecessor%7C%5BLl%5Dineage%7C%5BDd%5Driver%7C%5BAa%5Dgent%7C%5BTt%5Dask%7C%5BTt%5Dakeover%29s%3F%28%3F%3A%5Cs%2Bid%29%3F%5B%5Cs%3A%5D%2B%29%28%3F%3D%5B0-9a-f%5D%2A%5Ba-f%5D%29%28%3F%3D%5B0-9a-f%5D%2A%5Cd%29%5B0-9a-f%5D%7B7%2C40%7D%28%3F%21%5B%5Cw%2F-%5D%7C%5C.%5Cw%29&flags=g&testString=fixed%20in%203f9e2a1%0Anot%20%23a1b2c3d4%20or%20deadbeef%20or%20its%20successor%2080be81fa
const SHA = String.raw`(?<![\w/:#@=?&-])(?<!\w\.)(?<!\b(?:[Ss]ession|[Ss]uccessor|[Pp]redecessor|[Ll]ineage|[Dd]river|[Aa]gent|[Tt]ask|[Tt]akeover)s?(?:\s+id)?[\s:]+)(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}(?![\w/-]|\.\w)`
// The SHA pattern above, global, for matchAll and linkTokens: same matches
// ("3f9e2a1"), same rejects ("deadbeef").
// Tester: https://regex101.com/?regex=%28%3F%3C%21%5B%5Cw%2F%3A%23%40%3D%3F%26-%5D%29%28%3F%3C%21%5Cw%5C.%29%28%3F%3C%21%5Cb%28%3F%3A%5BSs%5Dession%7C%5BSs%5Duccessor%7C%5BPp%5Dredecessor%7C%5BLl%5Dineage%7C%5BDd%5Driver%7C%5BAa%5Dgent%7C%5BTt%5Dask%7C%5BTt%5Dakeover%29s%3F%28%3F%3A%5Cs%2Bid%29%3F%5B%5Cs%3A%5D%2B%29%28%3F%3D%5B0-9a-f%5D%2A%5Ba-f%5D%29%28%3F%3D%5B0-9a-f%5D%2A%5Cd%29%5B0-9a-f%5D%7B7%2C40%7D%28%3F%21%5B%5Cw%2F-%5D%7C%5C.%5Cw%29&flags=g&testString=fixed%20in%203f9e2a1%0Anot%20%23a1b2c3d4%20or%20deadbeef%20or%20its%20successor%2080be81fa
const SHA_GLOBAL = new RegExp(SHA, 'g')
// A shell command that runs git: matches "cd x && git log"; rejects "github".
// Tester: https://regex101.com/?regex=%28%5E%7C%5B%5Cs%3B%26%7C%28%60%5D%29git%28%5Cs%7C%24%29&flags=&testString=cd%20x%20%26%26%20git%20log%0Agithub
const GIT_COMMAND = /(^|[\s;&|(`])git(\s|$)/
// A diff's `index <blob>..<blob>` line names blobs, not commits.
// Matches "index 3f9e2a1..a1b2c3d 100644"; rejects "commit 3f9e2a1".
// Tester: https://regex101.com/?regex=%5Eindex%20%5B0-9a-f%5D%2B%28%2C%5B0-9a-f%5D%2B%29%2A%5C.%5C.%5B0-9a-f%5D%2B&flags=&testString=index%203f9e2a1..a1b2c3d%20100644%0Acommit%203f9e2a1
const BLOB_LINE = /^index [0-9a-f]+(,[0-9a-f]+)*\.\.[0-9a-f]+/
/** Characters of a SHA shown as a row's label. */
const LABEL = 12

/** Each SHA once, in the order first written. */
export const findShas = (text: string): string[] => [...new Set([...text.slice(0, MAX_SCAN).matchAll(SHA_GLOBAL)].map(match => match[0]))]

/**
 * The markdown with each SHA outside code and links made a commit link; unchanged without a forge.
 * `isCommit` says which SHAs name a commit of the repository (default: all): a hex word that does
 * not, such as a session id, stays text.
 */
export const linkifyShas = (markdown: string, forge: Forge | undefined, isCommit: (sha: string) => boolean = () => true): string => {
  if (forge === undefined || findShas(markdown).length === 0) return markdown
  return linkTokens(markdown, SHA_GLOBAL, sha => (isCommit(sha) ? commitHref(forge, sha) : undefined))
}

const commandOf = (input: unknown): string | undefined =>
  typeof input === 'object' && input !== null && 'command' in input && typeof input.command === 'string' ? input.command : undefined

/** The SHAs a git Bash call's output names (each once, first-written order; a diff's index-blob lines out). */
export const gitToolShas = (e: RenderInput<'ToolUse'>): string[] => {
  const command = commandOf(e.props.input)
  if (command === undefined || !GIT_COMMAND.test(command) || e.props.output === undefined) return []
  return findShas(
    outputTexts(e.props.output)
      .join('\n')
      .slice(0, MAX_SCAN)
      .split('\n')
      .filter(line => !BLOB_LINE.test(line))
      .join('\n'),
  )
}

/**
 * The commit links a git Bash call's output names, each `{ href, label }`; empty without a forge.
 * `isCommit` says which SHAs name a commit of the repository (default: all), as in linkifyShas:
 * a hex word that does not stay out of the rows.
 */
export const shaLinks = (e: RenderInput<'ToolUse'>, forge: Forge | undefined, isCommit: (sha: string) => boolean = () => true): { href: string; label: string }[] => {
  if (forge === undefined) return []
  return gitToolShas(e).flatMap(sha => {
    if (!isCommit(sha)) return []
    const href = commitHref(forge, sha)
    return href === undefined ? [] : [{ href, label: sha.slice(0, LABEL) }]
  })
}
