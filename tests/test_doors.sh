#!/bin/sh
# test_doors.sh — the plugin's one door must probe WORKS or REASON at the base floor (never
# CRASH, never SILENT). clickable-links has no shell door: hooks/hooks.json declares
# hooks/register.tsx as a mod `module`, which Claude Code loads and runs inside its own
# bundled runtime (a native binary — no shell `node`, no CLT, no PATH interpreter; the mod's
# only external command is macOS's own `open`). The door probe therefore runs the ENGINE at
# the base floor (`claude plugin test .`): fresh HOME, curated /bin+/usr/bin PATH without
# node, stdin closed — the engine must load the module and pass its suite. (The audit's
# `node ./register.tsx` probe CRASHes there because it probes a runtime the mod never uses.)
# Run: sh tests/test_doors.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
fail=0
STEPS=$(mktemp)
ERR=$(mktemp)
trap 'rm -f "$STEPS" "$ERR"' EXIT
printf 'true\n' > "$STEPS"

CLAUDE=$(command -v claude 2>/dev/null || true)
if [ -z "$CLAUDE" ]; then
  # The door IS the engine; without claude nothing can assert it. Fail loudly, never skip.
  printf 'FAIL engine door: claude not on PATH (the suite itself runs `claude plugin test .`)\n'
  exit 1
fi

probe() { # <name> <cmd>
  name=$1; cmd=$2
  # stderr is kept: a sandbox refusal (e.g. the account is in the admin group while
  # Privileges is on) must name itself instead of showing as an empty FAIL
  out=$(floor-sandbox.sh macos "$STEPS" --probe "$cmd" 2>"$ERR" | tail -1)
  [ -n "$out" ] || out="no verdict — sandbox said: $(tail -1 "$ERR")"
  case $out in
    WORKS*) printf 'ok   %s: %s\n' "$name" "$out" ;;
    REASON*)
      # a REASON verdict must carry the reason text on the verdict line
      case $out in
        *needs*|*install*|*run\ *) printf 'ok   %s: %s\n' "$name" "$out" ;;
        *) printf 'FAIL %s: REASON without reason text: %s\n' "$name" "$out"; fail=1 ;;
      esac ;;
    *) printf 'FAIL %s: %s\n' "$name" "$out"; fail=1 ;;
  esac
}

probe engine-door "cd '$ROOT' && '$CLAUDE' plugin test ."

# Floor-story guard: a mod module must not grow a direct runtime dependency (a node: import
# or child_process) — the engine is the runtime; anything that shells out needs a real door
# added to this test and to the README "Requirements and floor" table.
GUARD=$(grep -R -n -E "from 'node:|require\('node:|child_process" "$ROOT/hooks" 2>/dev/null || true)
if [ -n "$GUARD" ]; then
  printf 'FAIL floor story: a hooks module imports node/child_process directly:\n%s\n' "$GUARD"
  fail=1
fi

if [ "$fail" -eq 0 ]; then
  echo "all doors WORKS/REASON at the base floor"
fi
exit "$fail"
