# Changelog

## 0.1.8 — 2026-12-15

- Fix: a bare `name#123` reference no longer links to a guessed sibling of the session
  repository's owner (`X-Pose#43` in a haiggoh session linked `github.com/haiggoh/X-Pose` → 404).
  The owner now comes from evidence, first hit wins: an `owner/name` written elsewhere in the same
  reply, the session transcript's `owner/name` mentions, a checkout beside the working directory,
  the owner's GitHub repository list, then a GitHub repository search (one exact-name match only).
  A name nothing answers stays plain text — never a guessed URL. `owner/repo#123` was and stays
  exact. Sources are cached per session and every lookup is fail-open and time-bounded, so a slow
  read never holds a reply's drawing. `hooks/resolve.ts` is new; `refs.ts`/`pipeline.ts` thread a
  `LinkifyOptions.ownerOf` through; without `ownerOf` the old sibling guess still stands
  (back-compat, pinned by the existing tests).
- Tests: same-reply owner resolution, `ownerOf` hit and miss, ambiguous-name handling. Mutation-checked:
  dropping the in-text map turned the same-reply case red; restoring the fallback guess reproduced the
  404 (`haiggoh/hookify/issues/7128`) and turned the miss case red.

## 0.1.7 — 2026-12-14

- Fix: the `↗ <sha>` rows under a `git` Bash call no longer list what git printed unchecked. Each printed SHA
  is verified with `git cat-file --batch-check` first, so a log line or commit message naming a session id
  (`80be81fa`, a SHA's shape) gets no row instead of a 404 on GitHub. One git call per tool row (not per SHA),
  sharing the reply path's cache: a SHA a drawing already confirmed is not asked again, a miss is not re-asked
  inside its five seconds, answers are per working directory, and a git that cannot answer leaves the rows out
  and caches nothing. A diff's `index <blob>..<blob>` lines stay skipped and a non-git Bash call never asks git.
- Tests: `gitToolShas` covers the command gate and the blob-line filter; the mounted tool-row tests cover an
  unconfirmed SHA, git failing, the shared cache and a non-git call. Each new behaviour was mutation-checked
  (dropping the `isCommit` filter, wiring the rows to always-yes, and skipping the git ask each turned tests red).

## 0.1.6 — 2026-12-14

- Tests only, no behaviour change: cover what 0.1.5 shipped without a guard. A commit git confirmed is
  not asked of git twice inside its minute, a miss is not re-asked inside its five seconds, and commit
  answers are remembered per working directory instead of shared across repositories. Every session word
  the guard names (predecessor, lineage, agent, task, takeover included) is tested now, not only a few.
  Found by an independent validator review of the 0.1.5 diff; each new test was mutation-checked (the
  cache, the key and the word list each turned it red).

## 0.1.5 — 2026-12-14

- Fix: a session id such as `80be81fa` (8 hex digits, the shape of a short SHA) was linked as a commit and gave a
  404 on GitHub. A SHA in a reply now links only when `git cat-file --batch-check` finds it as a commit in the
  session's repository — one git call per reply, cached for a minute (a miss for five seconds). If git cannot
  answer, the SHAs stay text and nothing is cached. This covers code spans too.
- Also, with no git involved: a hex word right after session, successor, predecessor, lineage, driver, agent, task
  or takeover (optionally "id" or a colon) is never a SHA.
- Not changed: the `↗ <sha>` rows under a `git` Bash call still list what git printed, unchecked.
- README: the floor section now names `git` as the second external command (asked only inside a repository).

## 0.1.4 — 2026-12-13

- Dependency floor, mod edition: the plugin now declares and TESTS its floor contract. It has one door and it
  is not a shell command — `hooks/register.tsx` is a mod module that Claude Code loads and runs inside its own
  bundled runtime, so on an untouched Mac (no Command Line Tools, no Homebrew, no `node` on the shell's PATH)
  every feature works; the only command the mod ever executes outside the engine is macOS's own `open`.
- New `tests/test_doors.sh`: probes the engine door at the base floor (`floor-sandbox.sh macos --probe`, fresh
  HOME, curated `/bin`+`/usr/bin` PATH without node: `claude plugin test .` must come back WORKS) and guards
  the floor story (a hooks module growing a direct `node:`/`child_process` dependency fails the test).
- README gains "Requirements and floor": the feature table, the root-free routes (none needed), and the
  verdict — full compatibility at the floor: yes.
- `rtc-ship.json` declares `shell_floor` 3.2 with the door tests as the floor test command, so every release
  re-proves it. No code change; no vendored door kit (nothing shells out, so there is nothing to wrap).

## 0.1.3 — 2026-11-30

- Paths in tool output are clickable: every existing path a tool result names gets a `↗ <path>` row under it, next to
  the `↗ <url>` rows. Web links and paths are capped at five rows each, so a few URLs never crowd out the paths.
- Path rows under prompts and tool results answer a plain click in any fullscreen terminal (reveal, or open per
  `/clickable-links files`), not only in Apple Terminal.
- Lookups are lighter: concurrent lookups of one folder share a single listing, a listing that timed out is retried
  instead of cached as missing, and one row probes at most 256 paths (no more are ever drawn).

## 0.1.2 — 2026-11-28

- Paths in your prompts are clickable: every existing path a prompt names (typed, or a handover's launch prompt
  such as `read ~/.local/state/…/handoff.md first`) is listed as a `↗ <path>` link row under it. A prompt is drawn
  as plain text, so the links go under it rather than into it; a `file://` link typed into the prompt is left alone.

## 0.1.1 — 2026-11-26

- Marketplace description and the 🖱️ mark (README title, GitHub About) for the haiggoh catalog. No code change.

## 0.1.0 — 2026-11-26

First release.

- Web URLs, file and folder paths, GitHub/GitLab `#123`/`PR#`/`MR#`/`repo#`/`owner/repo#` references and commit SHAs
  in Claude's replies become links; `↗` link rows under tool results (URLs) and `git` Bash calls (commit SHAs).
- Plain click on a file selects it in Finder, on a folder opens it (fullscreen renderer, macOS); `/clickable-links
  files reveal|open` and `folders open|reveal` choose the action.
- Apple Terminal: a plain click also opens web links and the `↗` rows (Claude Code opens links only on Cmd-click, which
  Apple Terminal never passes through).
- `/clickable-links` walks through the settings in AskUserQuestion dialogs; typed shortcuts and `/clickable-links help`.
- Paths are looked up by walking down from trusted local roots only, never stat-ed from reply text; clicks run `open`
  with argument lists after a fresh lookup, never launch anything (scripts, apps, installers and folders with an
  extension, which may be bundles, are only revealed), and only on links the mod itself created from a verified path.
- Built from babarot/claude-linkify, pepperonas/path-links, kiankhooban/open-paths and baselane-sh/mods (MIT); see
  README › Credits.
