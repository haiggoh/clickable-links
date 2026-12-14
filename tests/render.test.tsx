// Hook-level tests: the plugin loaded by the engine's own test host, with a
// stand-in for the engine beneath it (pattern from pepperonas/path-links
// hooks/render.test.tsx, MIT).
import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine, FoundElement } from 'claude-code/testing'

import { prefsOf } from '../hooks/register'

// A neutral fake home folder: fixtures never name a real machine's paths.
const HOME = '/h/me'
const CWD = `${HOME}/src/shop`
const FILE = `${HOME}/notes/plan.md`
const DIR = `${HOME}/notes`
const ENGINE_KEY = 'engine'
const OUR_KEY = 'clickable-links'
// A roomy fullscreen terminal.
const COLUMNS = 120
const ROWS = 40
const VIEWPORT = { columns: COLUMNS, rows: ROWS }
// git's exit code for "fatal: not a git repository" and the like.
const GIT_FATAL = 128

// `commits` are the abbreviated SHAs the pretend repository knows; `gitAsks` the stdin of each git call (kept apart
// from `runs`, which holds the `open` calls); `gitFails` makes git exit non-zero.
type World = {
  files: Record<string, 'file' | 'dir'>
  runs: string[][]
  toasts: string[]
  listDirs: Record<string, number>
  failDirs: Record<string, boolean>
  commits: Set<string>
  gitAsks: string[]
  gitFails: boolean
  cwd: string
}

/** Children of a folder in the pretend file system, as `$.fs.list` names them. */
function children(world: World, dir: string) {
  const names = new Map<string, 'file' | 'dir'>()
  Object.entries(world.files).forEach(([p, kind]) => {
    const parts = p.split('/')
    parts.slice(1).forEach((name, i) => {
      const parent = parts.slice(0, i + 1).join('/') || '/'
      if (parent === dir) names.set(name, i + 1 === parts.length - 1 ? kind : 'dir')
    })
  })
  return [...names].map(([name, kind]) => ({ name, kind, size: 0, mtimeMs: 0, isLink: false }))
}

/** The engine beneath the plugin: draws a reply as a Markdown keyed ENGINE_KEY. */
function engine(on: On, platform: 'macos' | 'linux' = 'macos', terminal: string | undefined = undefined): World {
  const world: World = { files: { [FILE]: 'file', [DIR]: 'dir' }, runs: [], toasts: [], listDirs: {}, failDirs: {}, commits: new Set(), gitAsks: [], gitFails: false, cwd: CWD }
  mock.clock(on)
  mock.store(on)
  on('ui.render', ($, e) => {
    const { Markdown, Text } = $.ui.resolve(e)
    return e.component === 'AssistantMessage' ? <Markdown key={ENGINE_KEY} text={e.props.text} /> : <Text key={ENGINE_KEY}>row</Text>
  })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: world.cwd }))
  on('session.info', () => ({ value: { transcriptPath: `${HOME}/t.jsonl`, sysname: platform === 'macos' ? 'Darwin' : 'Linux', platform, isHosted: false } }))
  on('session.repo', () => ({ value: { root: CWD, remote: 'git@github.com:acme/web.git', internal: false, name: null } }))
  on('env.get', (_$, e) => ({ value: ({ HOME, TERM_PROGRAM: terminal } as Record<string, string | undefined>)[e.name] }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('fs.stat', (_$, e) => ({ value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, realPath: e.path } }))
  on('fs.list', (_$, e) => {
    world.listDirs[e.path] = (world.listDirs[e.path] ?? 0) + 1
    if (world.failDirs[e.path]) throw new Error('stalled mount')
    return { value: children(world, e.path) }
  })
  on('process.run', (_$, e) => {
    if (e.argv[0] === 'git') {
      // `git cat-file --batch-check`: one answer line per line asked, in order.
      expect(e.argv).toEqual(['git', 'cat-file', '--batch-check'])
      const asked = (e.init?.stdin ?? '').split('\n').filter(line => line !== '')
      world.gitAsks.push(...asked)
      const answers = asked.map(line => (world.commits.has(line.replace('^{commit}', '')) ? 'c0ffee00 commit 100' : `${line} missing`))
      const stdout = world.gitFails ? '' : `${answers.join('\n')}\n`
      return { value: { exitCode: world.gitFails ? GIT_FATAL : 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    world.runs.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.toast', (_$, e) => {
    world.toasts.push(e.text)
    return { value: undefined }
  })
  return world
}

type Surface = 'terminal' | 'desktop' | 'vscode'
type Drawn = { findAll: (q: { type: string }) => Promise<FoundElement[]> }
type Md = { key: string | undefined; text: unknown; pressableLinks: unknown }

// What a typed /clickable-links <args> in the fullscreen terminal sends.
const typed = (args: string) => ({
  command: OUR_KEY,
  args,
  origin: { kind: 'composer' as const },
  presentation: { isFullscreen: true, columns: VIEWPORT.columns },
})

const start = ($: Engine) => $.session.start({ cwd: CWD, surface: 'terminal', isInteractive: true })
const reply = ($: Engine, text: string, surface: Surface = 'terminal') =>
  $.ui.mount({ plugin: OUR_KEY, component: 'AssistantMessage', requestId: 'm1', props: { text, isFirstOfReply: true }, surface, viewport: VIEWPORT })
const markdowns = async (ui: Drawn): Promise<Md[]> =>
  (await ui.findAll({ type: 'Markdown' })).map(m => ({ key: m.key, text: m.props.text, pressableLinks: m.props.pressableLinks }))
/** Draw one reply, read its Markdown, and unmount it, so the next drawing may reuse the id. */
const drawOnce = async ($: Engine, text: string): Promise<Md> => {
  const ui = await reply($, text)
  const md = await firstMd(ui)
  await ui.unmount()
  return md
}
const firstMd = async (ui: Drawn): Promise<Md> => {
  const [md] = await markdowns(ui)
  if (md === undefined) throw new Error('no Markdown drawn')
  return md
}

test('on the terminal a reply naming a file is our own Markdown whose pressable links are all file:', async ($, on) => {
  engine(on)
  await start($)
  const md = await firstMd(await reply($, `See ${FILE} and https://a.dev`))
  expect(md.key).toBe(OUR_KEY)
  expect(md.text).toBe(`See [${FILE}](file://${FILE}) and [https://a.dev](https://a.dev)`)
  expect(md.pressableLinks).toEqual([`file://${FILE}`])
})

const OTHER_SURFACES: readonly Surface[] = ['desktop', 'vscode']
OTHER_SURFACES.forEach(surface => {
  test(`on ${surface} the rewritten text goes on to the engine, with no tree of our own`, async ($, on) => {
    engine(on)
    await start($)
    const md = await firstMd(await reply($, `See ${FILE}`, surface))
    expect(md.key).toBe(ENGINE_KEY)
    expect(md.text).toBe(`See [${FILE}](file://${FILE})`)
  })
})

test('off macOS the rewritten text goes on to the engine, with no click handler', async ($, on) => {
  engine(on, 'linux')
  await start($)
  const md = await firstMd(await reply($, `See ${FILE}`))
  expect(md.key).toBe(ENGINE_KEY)
  expect(md.text).toBe(`See [${FILE}](file://${FILE})`)
})

test('a reply with only a URL and a ref goes on to the engine, linked', async ($, on) => {
  engine(on)
  await start($)
  const md = await firstMd(await reply($, 'Closed by #9, see https://a.dev'))
  expect(md.key).toBe(ENGINE_KEY)
  expect(md.text).toBe('Closed by [#9](https://github.com/acme/web/issues/9), see [https://a.dev](https://a.dev)')
})

test('a plain click on a file reveals it in Finder; on a folder opens it', async ($, on) => {
  const world = engine(on)
  await start($)
  const ui = await reply($, `See ${FILE} in ${DIR}`)
  await ui.press({ key: OUR_KEY, link: { href: `file://${FILE}` } })
  await ui.press({ key: OUR_KEY, link: { href: `file://${DIR}/` } })
  expect(world.runs).toEqual([
    ['open', '-R', FILE],
    ['open', DIR],
  ])
})

test('a click on a file deleted since the drawing runs nothing and says so', async ($, on) => {
  const world = engine(on)
  await start($)
  const ui = await reply($, `See ${FILE}`)
  delete world.files[FILE]
  await ui.press({ key: OUR_KEY, link: { href: `file://${FILE}` } })
  expect(world.runs).toEqual([])
  expect(world.toasts).toEqual([`clickable-links: ${FILE} no longer exists`])
})

test('/clickable-links paths split is no longer accepted: the help is shown and paths stay whole', async ($, on) => {
  engine(on)
  await start($)
  const { text } = await $.command.run(typed('paths split'))
  expect((text ?? '').includes('paths whole|off')).toBe(true)
  expect((await drawOnce($, FILE)).pressableLinks).toEqual([`file://${FILE}`])
})

test('a split mode stored by an earlier version is read as whole', () => {
  expect(prefsOf({}, { mode: 'segments', codeBlocks: true, relative: true }).mode).toBe('file')
})

test('/clickable-links paths whole and off switch paths on and off', async ($, on) => {
  engine(on)
  await start($)
  await $.command.run(typed('paths off'))
  expect((await drawOnce($, FILE)).text).toBe(FILE)
  await $.command.run(typed('paths whole'))
  expect((await drawOnce($, FILE)).pressableLinks).toEqual([`file://${FILE}`])
})

test('a summary block is drawn as the engine draws it', async ($, on) => {
  engine(on)
  await start($)
  const ui = await $.ui.mount({ plugin: OUR_KEY, component: 'AssistantMessage', requestId: 'm2', props: { text: `See ${FILE}`, isFirstOfReply: true, isSummary: true }, surface: 'terminal' })
  const md = await firstMd(ui)
  expect([md.key, md.text]).toEqual([ENGINE_KEY, `See ${FILE}`])
})

test('URLs in a tool result are listed as links under the result', async ($, on) => {
  engine(on)
  await start($)
  const ui = await $.ui.mount({
    plugin: OUR_KEY,
    component: 'ToolResult',
    requestId: 't1',
    props: { tool_use_id: 't1', tool: 'Bash', output: { stdout: 'deployed to https://a.dev/x.', stderr: '' }, isErrored: false },
    surface: 'terminal',
  })
  expect((await ui.findAll({ type: 'Link' })).map(l => l.props.href)).toEqual(['https://a.dev/x'])
})

const prompt = ($: Engine, text: string) =>
  $.ui.mount({ plugin: OUR_KEY, component: 'UserMessage', requestId: 'u1', props: { text, origin: { kind: 'composer' }, isExpanded: true }, surface: 'terminal', viewport: VIEWPORT })

test('paths that exist in a prompt are listed as file links under it', async ($, on) => {
  engine(on)
  await start($)
  const ui = await prompt($, `Continue: read ${FILE} first, then ${HOME}/gone.md.`)
  const md = (await markdowns(ui)).find(m => m.key === `${OUR_KEY}-paths`)
  expect(md?.text).toBe(`↗ [${FILE}](file://${FILE})`)
  expect(md?.pressableLinks).toEqual([`file://${FILE}`])
})

test('a prompt naming no existing path is drawn as the engine draws it', async ($, on) => {
  engine(on)
  await start($)
  const ui = await prompt($, `read ${HOME}/gone.md`)
  expect((await markdowns(ui)).some(m => m.key === `${OUR_KEY}-paths`)).toBe(false)
})

test('SHAs printed by a git Bash call are listed as commit links under its row', async ($, on) => {
  const world = engine(on)
  world.commits.add('3f9e2a1')
  await start($)
  const ui = await $.ui.mount({
    plugin: OUR_KEY,
    component: 'ToolUse',
    requestId: 't2',
    props: {
      tool_use_id: 't2',
      tool: 'Bash',
      input: { command: 'git log --oneline -1' },
      output: { stdout: '3f9e2a1 fix things', stderr: '' },
      isRunning: false,
      isErrored: false,
      isInterrupted: false,
    },
    surface: 'terminal',
  })
  expect((await ui.findAll({ type: 'Link' })).map(l => l.props.href)).toEqual(['https://github.com/acme/web/commit/3f9e2a1'])
})

test('under a git Bash call a SHA the repository does not know gets no row, and git was asked for it', async ($, on) => {
  const world = engine(on)
  world.commits.add('3f9e2a1')
  await start($)
  expect(await gitRowOnce($, '3f9e2a1 fix things\n80be81fa is alive')).toEqual([COMMIT])
  expect(world.gitAsks).toEqual(['3f9e2a1^{commit}', '80be81fa^{commit}'])
})

test('when git cannot answer a git Bash call prints no rows, and the next drawing asks again', async ($, on) => {
  const world = engine(on)
  world.commits.add('3f9e2a1')
  world.gitFails = true
  await start($)
  expect(await gitRowOnce($, '3f9e2a1 fix things')).toEqual([])
  expect(world.gitAsks).toEqual(['3f9e2a1^{commit}'])
  world.gitFails = false
  expect(await gitRowOnce($, '3f9e2a1 fix things')).toEqual([COMMIT])
})

test('a SHA git confirmed is asked once for the tool rows too; the next drawing reuses the cache', async ($, on) => {
  const world = engine(on)
  world.commits.add('3f9e2a1')
  await start($)
  expect(await gitRowOnce($, '3f9e2a1 fix things')).toEqual([COMMIT])
  expect(await gitRowOnce($, '3f9e2a1 fix things')).toEqual([COMMIT])
  expect(world.gitAsks).toEqual(['3f9e2a1^{commit}'])
})

test('a hex word in a non-git Bash call is never asked of git and never linked', async ($, on) => {
  const world = engine(on)
  world.commits.add('3f9e2a1')
  await start($)
  expect(await gitRowOnce($, 'built 3f9e2a1 in 0.4s', 'npm run build')).toEqual([])
  expect(world.gitAsks).toEqual([])
})

test('in a reply only a SHA the repository knows links; a session id of the same shape stays text', async ($, on) => {
  const world = engine(on)
  world.commits.add('3f9e2a1')
  await start($)
  // `a1b2c3d4` in a code span is not preceded by a session word, so only git can tell it is no commit.
  const md = await drawOnce($, 'Fixed in 3f9e2a1; its successor 80be81fa is alive, and `a1b2c3d4` too, but 5e6f7a8b is no commit.')
  expect(md.text).toBe('Fixed in [3f9e2a1](https://github.com/acme/web/commit/3f9e2a1); its successor 80be81fa is alive, and `a1b2c3d4` too, but 5e6f7a8b is no commit.')
  // The word-guarded id is never asked; each other candidate once, in one git call.
  expect(world.gitAsks).toEqual(['3f9e2a1^{commit}', 'a1b2c3d4^{commit}', '5e6f7a8b^{commit}'])
})

test('when git cannot answer no SHA links, nothing is cached, and the next drawing asks again', async ($, on) => {
  const world = engine(on)
  world.commits.add('3f9e2a1')
  world.gitFails = true
  await start($)
  expect((await drawOnce($, 'Fixed in 3f9e2a1.')).text).toBe('Fixed in 3f9e2a1.')
  world.gitFails = false
  expect((await drawOnce($, 'Fixed in 3f9e2a1.')).text).toBe('Fixed in [3f9e2a1](https://github.com/acme/web/commit/3f9e2a1).')
})

// One git call per reply, cached per working directory: the same SHA drawn again inside its
// lifetime asks nothing, and a hit in one working directory is not a hit in another.
const COMMIT_HREF = 'https://github.com/acme/web/commit/3f9e2a1'

test('a SHA git confirmed is asked once within its lifetime; later drawings link it from the cache', async ($, on) => {
  const world = engine(on)
  world.commits.add('3f9e2a1')
  await start($)
  expect((await drawOnce($, 'Fixed in 3f9e2a1.')).text).toBe(`Fixed in [3f9e2a1](${COMMIT_HREF}).`)
  expect((await drawOnce($, 'Fixed in 3f9e2a1 again.')).text).toBe(`Fixed in [3f9e2a1](${COMMIT_HREF}) again.`)
  expect(world.gitAsks).toEqual(['3f9e2a1^{commit}'])
})

test('a SHA git did not confirm is not asked again while the miss is fresh', async ($, on) => {
  const world = engine(on)
  await start($)
  expect((await drawOnce($, 'Maybe 5e6f7a8b.')).text).toBe('Maybe 5e6f7a8b.')
  // git would now call it a commit, but the miss is cached: the SHA stays text and git is not asked again.
  world.commits.add('5e6f7a8b')
  expect((await drawOnce($, 'Maybe 5e6f7a8b.')).text).toBe('Maybe 5e6f7a8b.')
  expect(world.gitAsks).toEqual(['5e6f7a8b^{commit}'])
})

test('commit answers are remembered per working directory, not across repositories', async ($, on) => {
  const world = engine(on)
  world.commits.add('3f9e2a1')
  await start($)
  expect((await drawOnce($, 'Fixed in 3f9e2a1.')).text).toBe(`Fixed in [3f9e2a1](${COMMIT_HREF}).`)
  world.cwd = `${HOME}/src/other`
  expect((await drawOnce($, 'Fixed in 3f9e2a1.')).text).toBe(`Fixed in [3f9e2a1](${COMMIT_HREF}).`)
  world.cwd = CWD
  expect((await drawOnce($, 'Fixed in 3f9e2a1.')).text).toBe(`Fixed in [3f9e2a1](${COMMIT_HREF}).`)
  // The other working directory asked its own; the first one's answer was reused, not asked a third time.
  expect(world.gitAsks).toEqual(['3f9e2a1^{commit}', '3f9e2a1^{commit}'])
})

// Apple Terminal forwards Cmd+click as a plain click and Claude Code opens no link on a plain
// click there, so web links are ours to answer in that terminal (as Claude Code does for Ghostty).
const APPLE = 'Apple_Terminal'
const ISSUE = 'https://github.com/acme/web/issues/9'

test('in Apple Terminal a reply with only web links is our own row and its web links are pressable', async ($, on) => {
  engine(on, 'macos', APPLE)
  await start($)
  const md = await firstMd(await reply($, 'Closed by #9'))
  expect(md.key).toBe(OUR_KEY)
  expect(md.pressableLinks).toEqual([ISSUE])
})

test('in Apple Terminal a plain click on a web link opens it in the browser', async ($, on) => {
  const world = engine(on, 'macos', APPLE)
  await start($)
  const ui = await reply($, 'Closed by #9')
  await ui.press({ key: OUR_KEY, link: { href: ISSUE } })
  expect(world.runs).toEqual([['open', ISSUE]])
})

test('in any other terminal web links stay the engine\'s, even beside a file link', async ($, on) => {
  engine(on, 'macos', 'ghostty')
  await start($)
  const md = await firstMd(await reply($, `See ${FILE}, closed by #9`))
  expect(md.key).toBe(OUR_KEY)
  expect(md.pressableLinks).toEqual([`file://${FILE}`])
})

test('/clickable-links files open and folders reveal change what a plain click does', async ($, on) => {
  const world = engine(on)
  await start($)
  await $.command.run(typed('files open'))
  await $.command.run(typed('folders reveal'))
  const ui = await reply($, `See ${FILE} in ${DIR}`)
  await ui.press({ key: OUR_KEY, link: { href: `file://${FILE}` } })
  await ui.press({ key: OUR_KEY, link: { href: `file://${DIR}/` } })
  expect(world.runs).toEqual([
    ['open', FILE],
    ['open', '-R', DIR],
  ])
})

const DEPLOY = 'https://a.dev/x'
const COMMIT = 'https://github.com/acme/web/commit/3f9e2a1'
const resultRow = ($: Engine) =>
  $.ui.mount({
    plugin: OUR_KEY,
    component: 'ToolResult',
    requestId: 't3',
    props: { tool_use_id: 't3', tool: 'Bash', output: { stdout: `deployed to ${DEPLOY}.`, stderr: '' }, isErrored: false },
    surface: 'terminal',
    viewport: VIEWPORT,
  })
const gitRow = ($: Engine) =>
  $.ui.mount({
    plugin: OUR_KEY,
    component: 'ToolUse',
    requestId: 't4',
    props: {
      tool_use_id: 't4',
      tool: 'Bash',
      input: { command: 'git log --oneline -1' },
      output: { stdout: '3f9e2a1 fix things', stderr: '' },
      isRunning: false,
      isErrored: false,
      isInterrupted: false,
    },
    surface: 'terminal',
    viewport: VIEWPORT,
  })

/** One git tool row with this command and output: the link hrefs under it (unmounted, like drawOnce). */
const gitRowOnce = async ($: Engine, stdout: string, command = 'git log --oneline -1'): Promise<string[]> => {
  const ui = await gitRowOutput($, stdout, command)
  const hrefs = (await ui.findAll({ type: 'Link' })).map(l => l.props.href)
  await ui.unmount()
  return hrefs
}
const gitRowOutput = ($: Engine, stdout: string, command = 'git log --oneline -1') =>
  $.ui.mount({
    plugin: OUR_KEY,
    component: 'ToolUse',
    requestId: 't4',
    props: {
      tool_use_id: 't4',
      tool: 'Bash',
      input: { command },
      output: { stdout, stderr: '' },
      isRunning: false,
      isErrored: false,
      isInterrupted: false,
    },
    surface: 'terminal',
    viewport: VIEWPORT,
  })

test('in Apple Terminal the URL rows under a tool result open on a plain click', async ($, on) => {
  const world = engine(on, 'macos', APPLE)
  await start($)
  const ui = await resultRow($)
  const [md] = await markdowns(ui)
  expect(md?.pressableLinks).toEqual([DEPLOY])
  await ui.press({ key: `${OUR_KEY}-urls`, link: { href: DEPLOY } })
  expect(world.runs).toEqual([['open', DEPLOY]])
})

test('in Apple Terminal the commit rows under a git Bash call open on a plain click', async ($, on) => {
  const world = engine(on, 'macos', APPLE)
  world.commits.add('3f9e2a1')
  await start($)
  const ui = await gitRow($)
  const [md] = await markdowns(ui)
  expect(md?.pressableLinks).toEqual([COMMIT])
  await ui.press({ key: `${OUR_KEY}-shas`, link: { href: COMMIT } })
  expect(world.runs).toEqual([['open', COMMIT]])
})

test('in any other terminal the tool rows stay native links', async ($, on) => {
  const world = engine(on, 'macos', 'ghostty')
  world.commits.add('3f9e2a1')
  await start($)
  expect((await (await resultRow($)).findAll({ type: 'Link' })).map(l => l.props.href)).toEqual([DEPLOY])
  expect((await (await gitRow($)).findAll({ type: 'Link' })).map(l => l.props.href)).toEqual([COMMIT])
})

/** Answers the next `$.ui.ask` dialogs with these labels, in order; records each question asked. */
function answers(on: On, labels: string[]): string[] {
  const asked: string[] = []
  const queue = [...labels]
  on('tool.call', { tool: 'AskUserQuestion' }, (_$, e) => {
    const questions = e.questions
    const q = questions[0]?.question ?? ''
    asked.push(q)
    const label = queue.shift()
    if (label === undefined) return { deny: 'dismissed' }
    return { result: { questions, answers: { [q]: label } } } as never
  })
  return asked
}

// menu → File clicks → its choice → menu → Folder clicks → its choice → menu → Done: five dialogs.
const WALK_DIALOGS = 5

test('plain /clickable-links walks through the options and saves what is picked', async ($, on) => {
  const world = engine(on)
  const asked = answers(on, ['File clicks', 'Open in its app', 'Folder clicks', 'Reveal in its parent folder', 'Done'])
  await start($)
  const { text } = await $.command.run(typed(''))
  expect(asked.length).toBe(WALK_DIALOGS)
  expect((text ?? '').includes('files open · folders reveal')).toBe(true)
  const ui = await reply($, `See ${FILE} in ${DIR}`)
  await ui.press({ key: OUR_KEY, link: { href: `file://${FILE}` } })
  await ui.press({ key: OUR_KEY, link: { href: `file://${DIR}/` } })
  expect(world.runs).toEqual([
    ['open', FILE],
    ['open', '-R', DIR],
  ])
})

test('the walkthrough can turn path links off', async ($, on) => {
  engine(on)
  answers(on, ['Path links', 'Off', 'Done'])
  await start($)
  await $.command.run(typed(''))
  expect((await drawOnce($, FILE)).text).toBe(FILE)
})

test('dismissing the walkthrough changes nothing and still reports the settings', async ($, on) => {
  engine(on)
  answers(on, [])
  await start($)
  const { text } = await $.command.run(typed(''))
  expect((text ?? '').includes('paths whole · code blocks on · relative on · files reveal · folders open')).toBe(true)
})

test('/clickable-links help prints the command reference without asking anything', async ($, on) => {
  engine(on)
  const asked = answers(on, ['Done'])
  await start($)
  const { text } = await $.command.run(typed('help'))
  expect(asked.length).toBe(0)
  expect((text ?? '').includes('files reveal|open')).toBe(true)
})

test('a file link the model wrote itself is never pressable; only links the mod made from a verified path are', async ($, on) => {
  engine(on)
  await start($)
  const md = await firstMd(await reply($, `Open [the app](file://${DIR}/) or see ${FILE}`))
  expect(md.pressableLinks).toEqual([`file://${FILE}`])
})

test('a tool-row label keeps markdown characters literal', async ($, on) => {
  engine(on, 'macos', APPLE)
  await start($)
  const ui = await $.ui.mount({
    plugin: OUR_KEY,
    component: 'ToolResult',
    requestId: 't5',
    props: { tool_use_id: 't5', tool: 'Bash', output: { stdout: 'see https://a.dev/foo_bar_baz', stderr: '' }, isErrored: false },
    surface: 'terminal',
    viewport: VIEWPORT,
  })
  const [md] = await markdowns(ui)
  expect(md?.text).toBe('↗ [https://a.dev/foo\\_bar\\_baz](https://a.dev/foo_bar_baz)')
})

// Tool output: paths that exist there are listed under the row as file links, capped like the URL rows.
const pathRow = ($: Engine, stdout: string, id: string) =>
  $.ui.mount({
    plugin: OUR_KEY,
    component: 'ToolResult',
    requestId: id,
    props: { tool_use_id: id, tool: 'Bash', output: { stdout, stderr: '' }, isErrored: false },
    surface: 'terminal',
    viewport: VIEWPORT,
  })
const fileRow = async (ui: Drawn): Promise<Md | undefined> =>
  (await markdowns(ui)).find(m => m.key === `${OUR_KEY}-urls-files`)

test('paths that exist in a tool result are listed under it as file links', async ($, on) => {
  engine(on)
  await start($)
  const ui = await pathRow($, `wrote ${FILE} and https://a.dev/x.`, 't6')
  expect((await ui.findAll({ type: 'Link' })).map(l => l.props.href)).toEqual(['https://a.dev/x'])
  expect((await fileRow(ui))?.text).toBe(`↗ [${FILE}](file://${FILE})`)
})

test('in Apple Terminal the path rows under a tool result open on a plain click', async ($, on) => {
  const world = engine(on, 'macos', APPLE)
  await start($)
  const ui = await pathRow($, `wrote ${FILE}`, 't7')
  const md = (await markdowns(ui)).find(m => m.key === `${OUR_KEY}-urls`)
  expect(md?.pressableLinks).toEqual([`file://${FILE}`])
  await ui.press({ key: `${OUR_KEY}-urls`, link: { href: `file://${FILE}` } })
  expect(world.runs).toEqual([['open', '-R', FILE]])
})

test('a tool result naming no existing path gets no file row', async ($, on) => {
  engine(on)
  await start($)
  const ui = await pathRow($, `read ${HOME}/gone.md`, 't8')
  expect(await fileRow(ui)).toBeUndefined()
})

test('a file:// link already written in the tool output is not relinked', async ($, on) => {
  engine(on)
  await start($)
  const ui = await pathRow($, `open [x](file://${FILE})`, 't9')
  expect(await fileRow(ui)).toBeUndefined()
})

test('a tool result naming many existing paths lists five rows and counts the rest', async ($, on) => {
  const world = engine(on)
  await start($)
  const PATH_COUNT = 7
  const ROW_CAP = 5
  const many = Array.from({ length: PATH_COUNT }, (_, i) => `${HOME}/gen/file${i}.txt`)
  many.forEach(p => { world.files[p] = 'file' })
  const ui = await pathRow($, many.join('\n'), 't10')
  const md = await fileRow(ui)
  expect(((md?.text ?? '') as string).split('\n').length).toBe(ROW_CAP)
  expect(JSON.stringify(await ui.findAll({ type: 'Text' }))).toContain(`+${PATH_COUNT - ROW_CAP} more`)
})

test('with paths off a tool result gets no file rows', async ($, on) => {
  engine(on)
  await start($)
  await $.command.run(typed('paths off'))
  const ui = await pathRow($, `wrote ${FILE}`, 't11')
  expect(await fileRow(ui)).toBeUndefined()
})

test('a plain click on a prompt path row reveals the file', async ($, on) => {
  const world = engine(on)
  await start($)
  const ui = await prompt($, `read ${FILE} first`)
  await ui.press({ key: `${OUR_KEY}-paths`, link: { href: `file://${FILE}` } })
  expect(world.runs).toEqual([['open', '-R', FILE]])
})

test('a tool result naming more paths than one drawing may probe still links them all', async ($, on) => {
  const world = engine(on)
  await start($)
  // Tool rows render once, so the reply path's per-drawing probe cap must not apply: beyond it,
  // paths would never be looked up and never linked.
  const PROBE_COUNT = 70
  const ROW_CAP = 5
  const many = Array.from({ length: PROBE_COUNT }, (_, i) => `${HOME}/gen/f${i}.txt`)
  many.forEach(p => { world.files[p] = 'file' })
  const ui = await pathRow($, many.join('\n'), 't12')
  expect(JSON.stringify(await ui.findAll({ type: 'Text' }))).toContain(`+${PROBE_COUNT - ROW_CAP} more`)
})

test('in a non-Apple fullscreen terminal the file rows under a tool result are pressable too', async ($, on) => {
  const world = engine(on, 'macos', 'ghostty')
  await start($)
  const ui = await pathRow($, `wrote ${FILE}`, 't13')
  const md = await fileRow(ui)
  expect(md?.pressableLinks).toEqual([`file://${FILE}`])
  await ui.press({ key: `${OUR_KEY}-urls-files`, link: { href: `file://${FILE}` } })
  expect(world.runs).toEqual([['open', '-R', FILE]])
})

test('a bare file:// URL in the tool output is not turned into a row', async ($, on) => {
  engine(on)
  await start($)
  const ui = await pathRow($, `see file://${FILE} here`, 't14')
  expect(await fileRow(ui)).toBeUndefined()
})

test('probing many paths under one folder lists the folder once, not once per path', async ($, on) => {
  const world = engine(on)
  await start($)
  const PROBE_COUNT = 70
  const many = Array.from({ length: PROBE_COUNT }, (_, i) => `${HOME}/gen/f${i}.txt`)
  many.forEach(p => { world.files[p] = 'file' })
  await pathRow($, many.join('\n'), 't15')
  expect(world.listDirs[`${HOME}/gen`]).toBe(1)
})

test('web links and file paths under a tool result are each capped, not crowded out', async ($, on) => {
  engine(on)
  await start($)
  const URL_COUNT = 6
  const ROW_CAP = 5
  const FILE_COUNT = 2
  const urls = Array.from({ length: URL_COUNT }, (_, i) => `https://a.dev/u${i}`)
  const ui = await pathRow($, `${urls.join(' ')}\n${FILE} ${DIR}`, 't16')
  expect((await ui.findAll({ type: 'Link' })).map(l => l.props.href)).toEqual(urls.slice(0, ROW_CAP))
  expect((((await fileRow(ui))?.text ?? '') as string).split('\n').length).toBe(FILE_COUNT)
  expect(JSON.stringify(await ui.findAll({ type: 'Text' }))).toContain(`+${URL_COUNT - ROW_CAP} more`)
})

test('a prompt naming more paths than the probe cap still links them all', async ($, on) => {
  const world = engine(on)
  await start($)
  const PROBE_COUNT = 70
  const ROW_CAP = 5
  const many = Array.from({ length: PROBE_COUNT }, (_, i) => `${HOME}/gen/p${i}.txt`)
  many.forEach(p => { world.files[p] = 'file' })
  const ui = await prompt($, many.join('\n'))
  expect(JSON.stringify(await ui.findAll({ type: 'Text' }))).toContain(`+${PROBE_COUNT - ROW_CAP} more`)
})

test('a huge tool result still links its FIRST paths (the cache trim must not evict this batch)', async ($, on) => {
  const world = engine(on)
  await start($)
  const PROBE_COUNT = 2100 // above MAX_CACHE (2000): a blind trim drops this batch's earliest entries
  const many = Array.from({ length: PROBE_COUNT }, (_, i) => `${HOME}/gen/f${i}.txt`)
  many.forEach(p => { world.files[p] = 'file' })
  const ui = await pathRow($, many.join('\n'), 't19')
  // fileHrefs caps at 256, so the row count cannot show the eviction — the first path in the
  // output must be among the rows, though.
  expect((((await fileRow(ui))?.text ?? '') as string)).toContain(`${HOME}/gen/f0.txt`)
})

test('a tool result naming hundreds of paths probes no more than the rows could ever link', async ($, on) => {
  const world = engine(on)
  await start($)
  const PROBE_COUNT = 300
  const HREF_CAP = 256 // MAX_FILE_HREFS: links past it are never drawn
  const many = Array.from({ length: PROBE_COUNT }, (_, i) => `${HOME}/gen/d${i}/f.txt`)
  many.forEach(p => { world.files[p] = 'file' })
  await pathRow($, many.join('\n'), 't21')
  // One folder per path, so each probe that walks down lists its own folder once.
  const listed = Object.keys(world.listDirs).filter(d => d.startsWith(`${HOME}/gen/d`))
  expect(listed.length).toBe(HREF_CAP)
})

test('a listing that failed is not cached as missing: the next path under the folder still links', async ($, on) => {
  const world = engine(on)
  await start($)
  const SLOW = `${HOME}/slow`
  world.files[`${SLOW}/a.md`] = 'file'
  world.files[`${SLOW}/b.md`] = 'file'
  world.failDirs[SLOW] = true
  await (await pathRow($, `${SLOW}/a.md`, 't17')).unmount()
  world.failDirs[SLOW] = false
  const ui = await pathRow($, `${SLOW}/b.md`, 't18')
  expect((await fileRow(ui))?.text).toBe(`↗ [${SLOW}/b.md](file://${SLOW}/b.md)`)
  const LIST_CALLS = 2 // the failed listing was not cached: the folder was listed again
  expect(world.listDirs[SLOW]).toBe(LIST_CALLS)
})
