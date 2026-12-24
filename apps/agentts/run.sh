#!/bin/sh
# AgentTS host executable v0 (Linear BRA-44) — build + tiered test run.
#
# TIERS (BRA-137 P0; Brandon's design, Nov 19). A 30-min suite on
# every change is a terrible design, so this script runs in tiers:
#
#   ./run.sh              Tier 1 (DEFAULT): the quick tier. With no
#                         selection flag this is the FULL tier-1
#                         (all 73 sections, ~90 min wall on a loaded
#                         VM) — the merge does not run it that way.
#                         The merge runs the CHANGE-SELECTED tier-1
#                         (BRA-155, <3-5 min): the always-run set
#                         (11 fast sections, broad quick coverage)
#                         plus the area tests for the code areas the
#                         change touches. Pass the changed files
#                         with --change-files, or the areas with
#                         --areas; the selection is computed by
#                         scripts/suite-inventory.ts from the
#                         file->area map and the section->area table
#                         in suite-inventory.json. A tier-1 PASS is
#                         NOT a full PASS — the final line says so
#                         (it names the selection mode).
#   ./run.sh --tier 2     Tier 2 (opt-in): broader integration + more
#                         e2e. For complex/risky changes. Everything
#                         except the bench alarms.
#   ./run.sh --tier 3     Tier 3 / full: everything, incl. bench
#   ./run.sh --full       alarms. Before a release or ~once a day,
#                         NOT on every change.
#   ./run.sh --only a,b   Run exactly sections a,b (forcing re-run),
#                         plus the gate + host build. Targets the
#                         unproven tail after a kill, or one area.
#   ./run.sh --areas a,b  Run the change-selected tier-1 for areas
#                         a,b (BRA-155): the always-run set plus
#                         those areas' tier-1 sections.
#   ./run.sh --change-files f,g
#                         Run the change-selected tier-1 for the
#                         changed files f,g (BRA-155): the areas the
#                         files map to, via the file->area map in
#                         scripts/suite-inventory.ts. This is what
#                         the merge runs.
#   ./run.sh --bash       Force the bash section loop (escape hatch
#                         when the engine is down; the default is the
#                         workflow driver, BRA-164).
#   ./run.sh --workflow   Force the workflow driver (the default).
#   ./run.sh --list       List sections with tiers + measured times.
#   ./run.sh --help       This help.
#
# VENDOR GATE (next-slices 2026-12-23 slice 2). Every run that
# builds or runs anything first checks the dquickts vendor tree —
# $DQUICKTS when set, else packages/durablets/vendor/dquickts —
# for its required pieces (libquickjs.a, quickjs.h declaring the
# BRA-42 JS_AbandonSuspended). An absent or incomplete tree is a
# named VENDOR REFUSED with the install hint, before the
# fingerprint, resume dir, scratch, or C host build — never a
# mid-build compiler/linker crash, and never silently bypassed
# by a warm host cache. --help/--list need no vendor tree.
#
# TARGETED TESTS — what to run for what you changed (before tier 1,
# or with --only). Obvious from the change; no guessing. The
# machine-readable version of this table is the file->area map in
# scripts/suite-inventory.ts (BRA-155): --change-files <files> runs
# exactly the areas the files map to, plus the always-run set.
#   fix for issue BRA-NNN        tests/test-braNNN.ts, then tier 1
#   workflows/library/<x>.ts     its test (improve-loop / bra117 /
#                                bra126 / rubric-review), then tier 1
#   src/host.ts, cli.ts,         tier 1 + the issue test (tier 1's
#   src/adapter.ts               sampled integration is the coverage)
#   src/checker.ts, extract.ts,  tier 1 + test-checker.ts (the gate)
#   src/gate.ts
#   workflows/README.md,         test-bra52.ts (manifest, 84 s — slow
#   workflows/library/           and narrow, so targeted, not tier 1)
#   worker/jobspec/decision-     test-bra89.ts (trap-code pin, 58 s —
#   model/adapter/exec-script    targeted, not tier 1)
#   packages/durablets/src/      tier 2 — an engine change is risky
#   durablets.c                  by definition, NOT a 10-15 min fix
#   run.sh, bench/               tier 2 + one full pass
#   new workflow file            its new test + tier 1
#
# END-TO-END BUDGET (Brandon, Nov 19): most minor bug fixes should
# land in main in 10-15 min from pickup — implement (~5 min) +
# targeted test (~1 min) + tier 1 (228 s wall measured Nov 19 —
# 221 s of sections + setup; the mock suite alone is 65 s, see
# below) + Meroki re-run (~1 min) + close + push (~2-3 min
# mechanical). That totals ~12.8-13.8 min: it fits with ~1.5-2 min
# of slack. The mock suite
# is the cost: it is the integration anchor (284 checks across every
# trap type + the first-run gate pipeline), so it stays in tier 1 by
# design; the 3-min tier-1 target is not reachable with it included.
# (A contended run took 128 s for the mock suite alone — the shared
# 1.5 CPUs punish parallel suite runs; do not run two suites at once.)
# What else breaks the budget:
# engine changes (tier 2 by design), slow issue tests that wait real
# time (bra67's cron wait, bra83's big sleep), and the GitHub
# approval card for the push (human-gated — landing waits on the
# card, not on the harness).
#
# RESUME (BRA-137). Long runs get SIGTERM-killed by runtime VM
# replacement (~117-min cycle; a 30-min run has ~26% kill odds), so
# a run must survive being killed: each section writes a marker on
# success and progress appends to JSONL, so re-invoking ./run.sh
# skips completed sections automatically. The default resume dir is
# keyed by a fingerprint of the tree; --resume-dir <dir> reuses an
# explicit dir but REFUSES to resume if the tree changed (resuming
# across a tree change would mix results from two trees, and
# unexplained concurrent modification (BRA-136) is live). Every
# attempt leaves an exit code (143 = SIGTERM, 137 = SIGKILL) + boot
# ID in the resume dir's progress.jsonl — the evidence killed runs
# never left before. Per-attempt logs use timestamped paths, never
# one path per run: braXXX-<tier>-attemptN-YYYYMMDD-HHMM.log.
#
# WORKFLOW DRIVER (BRA-164, DEFAULT). The suite runs through the
# run-tests workflow (workflows/library/run-tests.ts), not the bash
# section loop below: the engine owns the loop, retry, report, and
# resume; run.sh keeps only the leaf (`run.sh --bash --only <slug>`
# per section). The driver splits the tier into chunks of at most 32
# sections per workflow run (the drive cap is 50 suspensions; worst
# case per chunk is 32 sections + 10 retries + 1 inventory read =
# 43 rounds). One shared resume dir per tier for the leaf calls
# (ref/mock/host write workdirs under it and swap reads them).
# Deterministic runIds (run-tests-t<T>-c<i>) so a re-invocation
# re-drives a suspended run instead of submitting a fresh one. A
# section is retried only when it did not execute (no verdict in its
# output); a section whose tests ran and failed is recorded failed,
# never retried; a section passing only after retry is flagged
# FLAKY in the summary — file it, a flaky test is a real defect.
# Unlike the bash loop the driver runs ALL sections then reports
# (no fail-fast). The inventory lives in suite-inventory.json (one
# source for slug/tier/estimate/label); run.sh validates it against
# its section definitions at startup and fails loudly on drift.
# --bash is the escape hatch when the engine itself is down.
#
# Staging hygiene: this script never writes into the tree it runs
# from. If a package's node_modules is missing, the package is copied
# to scratch (source files only) and deps are installed there; the
# plugin dir is then pointed at with $AGENTTS_PLUGINS_DIR so
# Host.loadPlugin still finds the mock plugin engine. The C host
# build is cached under the resume base (keyed by durablets.c hash +
# dquickts pin), so a warm run pays no build.
set -u
cd "$(dirname "$0")"
SCRIPT_DIR=$(pwd)
BUN=/opt/hatch-image/bin/bun
# bra142 PATH defect (order-51 re-drive, BACKLOG heading 6909): tests
# spawn `bun` by bare name (Bun.spawnSync(["bun", ...]) in
# test-bra142.ts §E, line 569); the merge workflow's tier-1 environment
# does not carry bun's dir on PATH, so the lookup fails with ENOENT
# ("Executable not found in $PATH: bun") even though this script
# invokes bun by absolute path. Export it here so every subprocess
# this script spawns — including each `bun test` section process —
# inherits a PATH that resolves `bun`.
export PATH="/opt/hatch-image/bin:$PATH"

# --- /tmp hygiene (BACKLOG heading 9633): /tmp is a 512M tmpfs and
# run scratch (~49M per run) used to accumulate there until a run
# failed on a full /tmp (Dec 5: a full tier-1 failed with 18 sections
# never started; a second 98% reading threatened the next driver
# spawn). The merge driver / verify-fix / test-batching already pass
# TMPDIR explicitly (workDir/tmp); a direct run.sh invocation has no
# TMPDIR, so default it to the workspace overlay ($HOME/workspace/tmp
# — the same dir the resume base already uses) instead of /tmp. An
# explicitly set TMPDIR is honored unchanged. Exported so every
# subprocess this script spawns (bun, the C host build — cc writes
# its temp .s files under TMPDIR — the mock and durablets runners)
# uses the overlay too. If the overlay cannot be created, fall back
# to /tmp with a loud warning rather than refusing the run.
if [ -z "${TMPDIR:-}" ]; then
  TMPDIR="$HOME/workspace/tmp"
  if ! mkdir -p "$TMPDIR" 2>/dev/null; then
    echo "warning: cannot create workspace tmp overlay $TMPDIR — falling back to /tmp" >&2
    TMPDIR=/tmp
  fi
fi
export TMPDIR

# --- argument parsing ---
TIER=1
WORKFLOW=1
ONLY=""
AREAS=""
CHANGE_FILES=""
PHASE1=""
SELECTION=""
RESUME_DIR_ARG=""
LIST_ONLY=0
SHOW_HELP=0
while [ $# -gt 0 ]; do
  case "$1" in
    --tier) TIER="$2"; shift 2 ;;
    --tier=*) TIER="${1#--tier=}"; shift ;;
    --full) TIER=3; shift ;;
    --only) ONLY="$2"; shift 2 ;;
    --only=*) ONLY="${1#--only=}"; shift ;;
    --areas) AREAS="$2"; shift 2 ;;
    --areas=*) AREAS="${1#--areas=}"; shift ;;
    --change-files) CHANGE_FILES="$2"; shift 2 ;;
    --change-files=*) CHANGE_FILES="${1#--change-files=}"; shift ;;
    --phase1) PHASE1="$2"; shift 2 ;;
    --phase1=*) PHASE1="${1#--phase1=}"; shift ;;
    --resume-dir) RESUME_DIR_ARG="$2"; shift 2 ;;
    --resume-dir=*) RESUME_DIR_ARG="${1#--resume-dir=}"; shift ;;
    --bash) WORKFLOW=0; shift ;;
    --workflow) WORKFLOW=1; shift ;;
    --list) LIST_ONLY=1; shift ;;
    --help|-h) SHOW_HELP=1; shift ;;
    *) echo "unknown argument: $1 (see --help)" >&2; exit 2 ;;
  esac
done
case "$TIER" in
  1|2|3) ;;
  *) echo "--tier must be 1, 2, or 3 (got $TIER)" >&2; exit 2 ;;
esac

# --- two-phase tier-1 (D1) ---
# --phase1 is the full tier-1 only: it is refused with --only,
# --areas, or --change-files (those select a different section set),
# and unless --tier is 1 (two-phase is the tier-1 gate; tiers 2/3
# run complete). The merge driver computes the list once per merge
# (scripts/phase1-sections.ts) and passes it here.
if [ -n "$PHASE1" ]; then
  if [ "$TIER" != "1" ]; then
    echo "--phase1 is only valid with --tier 1 (got --tier $TIER)" >&2; exit 2
  fi
  if [ -n "$ONLY" ]; then
    echo "--phase1 cannot be combined with --only" >&2; exit 2
  fi
  if [ -n "$AREAS" ]; then
    echo "--phase1 cannot be combined with --areas" >&2; exit 2
  fi
  if [ -n "$CHANGE_FILES" ]; then
    echo "--phase1 cannot be combined with --change-files" >&2; exit 2
  fi
fi

# --- section inventory listing (--list/--help need no vendor) ---
# Times are wall-clock seconds from the Nov 19 timing run
# (~/workspace/tmp/tier-measure/timings.tsv); "—" = not timed
# individually (tier 2 by construction). Tier 1 must total ≤180 s
# warm; see the tier-1 budget check at the end of --list.
list_sections() {
  "$BUN" "$SCRIPT_DIR/scripts/suite-inventory.ts" list
}
if [ "$SHOW_HELP" -eq 1 ]; then
  sed -n '2,/^set -u/p' "$0" | sed -e '$d' -e 's/^# \?//'
  exit 0
fi
if [ "$LIST_ONLY" -eq 1 ]; then
  printf '%-14s %-4s %-4s %s %s\n' SECTION TIER SECS LABEL AREA
  list_sections
  echo
  echo "tier-1 timed total (numeric entries only): $(list_sections | awk '$2==1 && $3 ~ /^[0-9]+$/ {s+=$3} END {print s+0}')s — TBD entries not yet timed"
  exit 0
fi

# Locate the durablets core package (moved up: the vendor gate
# below resolves the default vendor tree from it, before anything
# is built or run):
#   working dir: ~/workspace/agentts-host -> ../agentts-repo/packages/durablets
#   staged:      ~/workspace/agentts-repo/apps/agentts -> ../../packages/durablets
if [ -d "$SCRIPT_DIR/../agentts-repo/packages/durablets" ]; then
  CORE="$SCRIPT_DIR/../agentts-repo/packages/durablets"
elif [ -d "$SCRIPT_DIR/../../packages/durablets" ]; then
  CORE="$SCRIPT_DIR/../../packages/durablets"
else
  echo "cannot locate the durablets core package from $SCRIPT_DIR" >&2
  exit 1
fi
# The DurableTS package dir the C host is built from (BRA-103): the
# host records a content hash of src/durablets.c in the engine version
# (BRA-71 G10), and it locates the package relative to its own file —
# which misses when this script copies the host sources to scratch
# (the scratch copy holds apps/agentts only, not packages/), so the
# version records durablets-unknown and the bra71 B3 check fails.
# This script is the only party that knows which durablets.c the
# binary was built from (make -C "$CORE" below), so export it: the
# host takes it as its first package-dir candidate. In place it is
# the same dir the host would resolve anyway, so export
# unconditionally — one way, not a scratch-only branch.
export AGENTTS_DURABLETS_DIR="$CORE"

# --- vendor gate (next-slices 2026-12-23 slice 2) ---
# The C host links libquickjs.a from the dquickts vendor tree:
# $DQUICKTS when set (re-vendor.sh proving a candidate tree, or an
# existing patched+built tree), else the Makefile default
# packages/durablets/vendor/dquickts (installed by re-vendor.sh;
# a fresh clone has none until it runs). Before this gate the
# absence surfaced only at the make step — after the inventory
# check, fingerprint, resume dir, and scratch were already
# created — an incomplete tree (libquickjs.a without quickjs.h)
# crashed mid-build on a raw compiler fatal, and a warm host
# cache bypassed the missing vendor entirely (a PASS with no
# engine tree present). Now: check the required pieces first,
# before the fingerprint/resume/scratch/build, and refuse named
# with the install hint. Nothing is built or run on refusal, so
# a refused attempt leaves no poisoned cache or resume state and
# a later valid run succeeds. The checks are stats + an 8-byte
# archive-magic read + one header grep, so the warm-cache fast
# path stays fast. tests/test-vendor-gate.ts pins this.
if [ -n "${DQUICKTS:-}" ]; then
  VENDOR_TREE="$DQUICKTS"
  VENDOR_SRC="the \$DQUICKTS override"
else
  VENDOR_TREE="$CORE/vendor/dquickts"
  VENDOR_SRC="the default vendored tree"
fi
vendor_refuse() {
  echo "VENDOR REFUSED: $1" >&2
  echo "  Install the vendored tree: (cd packages/durablets && ./re-vendor.sh <pinned-commit>) — the pin is in packages/durablets/UPKEEP.md; it installs packages/durablets/vendor/dquickts" >&2
  echo "  Or point at an existing patched + built tree: DQUICKTS=/path/to/dquickts ./run.sh ..." >&2
  echo "  See BUILDING.md at the repo root. Nothing was built or run." >&2
  exit 1
}
if [ ! -e "$VENDOR_TREE" ]; then
  vendor_refuse "dquickts vendor tree absent at $VENDOR_TREE ($VENDOR_SRC)"
fi
if [ ! -d "$VENDOR_TREE" ]; then
  vendor_refuse "dquickts vendor tree at $VENDOR_TREE ($VENDOR_SRC) is not a directory"
fi
VENDOR_MISSING=""
for piece in libquickjs.a quickjs.h; do
  if [ ! -f "$VENDOR_TREE/$piece" ] || [ ! -s "$VENDOR_TREE/$piece" ]; then
    VENDOR_MISSING="$VENDOR_MISSING $piece"
  fi
done
if [ -n "$VENDOR_MISSING" ]; then
  vendor_refuse "dquickts vendor tree at $VENDOR_TREE ($VENDOR_SRC) is incomplete — missing or empty:$VENDOR_MISSING"
fi
VENDOR_MAGIC=$(head -c 8 "$VENDOR_TREE/libquickjs.a" 2>/dev/null)
case "$VENDOR_MAGIC" in
  '!<arch>'|'!<thin>') ;;
  *) vendor_refuse "dquickts vendor tree at $VENDOR_TREE ($VENDOR_SRC) is incomplete — libquickjs.a is not a readable archive" ;;
esac
if ! grep -q "JS_AbandonSuspended" "$VENDOR_TREE/quickjs.h"; then
  vendor_refuse "dquickts vendor tree at $VENDOR_TREE ($VENDOR_SRC) is incomplete — quickjs.h does not declare JS_AbandonSuspended (the BRA-42 patch is missing)"
fi

# --- tree fingerprint (BRA-137: resume guard) ---
# sha256 over the files that can change test outcomes, plus the
# dquickts setting and the bun version. Fast (<1 s for ~600 files).
# A doc-only change does not alter it (docs are excluded), so a doc
# edit does not invalidate a resume.
# bench/recent-failures.json is excluded: it is a drive-conclusion
# record (the merge rewrites it at every drive's conclusion), not a
# test-outcome input — including it makes the resume refusal
# self-perpetuating (every drive's conclusion invalidates the next
# drive's resume).
fingerprint_tree() {
  {
    find "$SCRIPT_DIR/src" "$SCRIPT_DIR/workflows" "$SCRIPT_DIR/tests" "$SCRIPT_DIR/plugins" "$SCRIPT_DIR/scripts" "$SCRIPT_DIR/bench" "$SCRIPT_DIR/run.sh" "$SCRIPT_DIR/package.json" "$SCRIPT_DIR/bun.lock" "$SCRIPT_DIR/tsconfig.json" -type f ! -path "$SCRIPT_DIR/bench/recent-failures.json" -print0 2>/dev/null | sort -z | xargs -0 -r sha256sum
    echo "DQUICKTS=${DQUICKTS:-default}"
    "$BUN" --version
  } | sha256sum | cut -c1-16
}

# --- resume dir ---
# Computed once here and reused below (the fingerprint is the resume
# key AND the guard value; computing it twice would cost ~1 s each).
FP=$(fingerprint_tree)
RESUME_BASE="${AGENTTS_RUN_RESUME_BASE:-$HOME/workspace/tmp/agentts-run-resume}"
if [ -n "$RESUME_DIR_ARG" ]; then
  RESUME_DIR="$RESUME_DIR_ARG"
  if [ -f "$RESUME_DIR/fingerprint" ]; then
    STORED_FP=$(cat "$RESUME_DIR/fingerprint")
    if [ "$STORED_FP" != "$FP" ]; then
      echo "refusing to resume in $RESUME_DIR: tree fingerprint changed ($STORED_FP -> $FP) — resuming would mix results from two trees; use a fresh resume dir" >&2
      exit 1
    fi
  fi
else
  RESUME_DIR="$RESUME_BASE/$FP"
fi
mkdir -p "$RESUME_DIR/logs" "$RESUME_DIR/.done"
if [ ! -f "$RESUME_DIR/fingerprint" ]; then
  printf '%s\n' "$FP" > "$RESUME_DIR/fingerprint"
fi
# Boot identity for the per-attempt record: kernel boot_id (changes
# on VM replacement) + PID 1 start epoch.
BOOT_ID=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null || echo unknown)
PROC1_START=$(stat -c %Y /proc/1 2>/dev/null || echo unknown)
TS_NOW() { date -u +%Y-%m-%dT%H:%M:%SZ; }
jsonl() { printf '%s\n' "$1" >> "$RESUME_DIR/progress.jsonl"; }
# [R-failed-section-row] Every section outcome writes its own
# section row — success (rc 0, cause section-complete), failure
# (rc nonzero, cause failure, ok-so-far), killed mid-section
# (rc 143/130, cause interrupted, ok-so-far) — so "zero failed"
# reads off the journal instead of being inferred from missing
# rows. CURRENT_* names the in-flight section for the kill trap;
# empty outside a section, so a kill during build/setup writes
# no section row. Additive cause field; older rows parse as-is.
CURRENT_SLUG=""
CURRENT_LOG=""
CURRENT_START=0
record_section_row() { # slug ok elapsed rc cause
  jsonl "{\"event\":\"section\",\"section\":\"$1\",\"ok\":$2,\"elapsed_s\":$3,\"rc\":$4,\"cause\":\"$5\",\"ts\":\"$(TS_NOW)\"}"
}

# --- inventory check (BRA-164) ---
# suite-inventory.json is the single source for slug/tier/estimate/
# label; run.sh's section definitions must agree with it. Fail loud
# on drift — a section in one and not the other means the two drivers
# would run different suites. (Labels are not compared: the JSON
# carries the short label for --list, the section call the long label
# for the section header.)
"$BUN" "$SCRIPT_DIR/scripts/suite-inventory.ts" check || exit 1

# --areas / --change-files (BRA-155): compute the selected slugs
# via the inventory script and set ONLY to them, reusing the --only
# validation + section filter below (and the workflow driver's
# --only path). SELECTION names the mode for the PASS line. The
# three selection flags are mutually exclusive.
if [ -n "$AREAS" ] && [ -n "$CHANGE_FILES" ]; then
  echo "--areas and --change-files are mutually exclusive" >&2; exit 2
fi
if { [ -n "$AREAS" ] || [ -n "$CHANGE_FILES" ]; } && [ -n "$ONLY" ]; then
  echo "--areas/--change-files and --only are mutually exclusive" >&2; exit 2
fi
if [ -n "$AREAS" ]; then
  SELECTION="--areas $AREAS"
  SEL_JSON=$("$BUN" "$SCRIPT_DIR/scripts/suite-inventory.ts" sections --areas "$AREAS") || exit 1
  ONLY=$(printf '%s' "$SEL_JSON" | "$BUN" -e 'const a = JSON.parse(await new Response(Bun.stdin.stream()).text()); console.log(a.map((s) => s.slug).join(","));') || exit 1
fi
if [ -n "$CHANGE_FILES" ]; then
  SELECTION="--change-files $CHANGE_FILES"
  SEL_JSON=$("$BUN" "$SCRIPT_DIR/scripts/suite-inventory.ts" sections --change-files "$CHANGE_FILES") || exit 1
  ONLY=$(printf '%s' "$SEL_JSON" | "$BUN" -e 'const a = JSON.parse(await new Response(Bun.stdin.stream()).text()); console.log(a.map((s) => s.slug).join(","));') || exit 1
fi

# --only validation (BRA-164): a typo'd --only slug used to silently
# run 0 sections and PASS (every section call skipped as
# tier/selection). Validate up front so the failure is loud — the
# workflow driver also depends on it: an unknown slug must fail
# with no verdict, not pass with 0 OK.
if [ -n "$ONLY" ]; then
  "$BUN" "$SCRIPT_DIR/scripts/suite-inventory.ts" sections --only "$ONLY" >/dev/null || exit 1
fi

# --- counters (for the final summary) ---
RAN=0
SKIPPED_RESUME=0
SKIPPED_TIER=0
TOTAL_OK=0
RUN_START=$(date +%s)
RAN_SLUGS=""
SCRATCH=""

# --- section runner ---
# section <slug> <tier> <label> <cmd...>
# Skips (tier filter / resume marker), runs with output teed to the
# resume-dir log AND stdout, records a marker + JSONL on success,
# prints the tail and exits 1 on failure. Exit code is captured via
# a rc file because POSIX sh has no PIPESTATUS.
#
# Section-level rc137 retry (BACKLOG heading 12521, widened Dec 11):
# the section process itself can be SIGKILLed mid-section under
# load/memory pressure (bare `Killed` after passing checks, zero
# FAIL lines) — test-internal retry code never executes, and the
# workflow driver never retries a section that produced a verdict
# (OK lines), so the kill landed as an unrecovered failure. The
# leaf is the one place both drivers share, so the retry lives
# here: exactly once, only on rc 137 (128+SIGKILL), after a bounded
# memory-headroom wait. Every other rc — a real test failure (rc 1
# with FAIL lines), TERM/INT (143/130), any nonzero — is recorded
# failed and never retried, so wedges and real failures are not
# masked. The killed attempt writes its own failure row (rc 137,
# ok-so-far) before the retry and its log is preserved beside the
# retry log, so the kill stays named in progress; a passing retry
# writes the usual marker + rc 0 row (latest row governs resume).
SECTION_RC137_WAIT_BUDGET_S=3600
SECTION_RC137_RETRY_POLL_S=5
SECTION_RC137_MAX_ATTEMPTS=3
SECTION_RC137_RETRY1_STAGE1_FLOOR_KB=2097152
SECTION_RC137_RETRY1_STAGE1_DEADLINE_S=180
SECTION_RC137_RETRY1_STAGE2_FLOOR_KB=1048576
SECTION_RC137_RETRY1_STAGE2_DEADLINE_S=900
SECTION_RC137_RETRY2_STAGE1_FLOOR_KB=3145728
SECTION_RC137_RETRY2_STAGE1_DEADLINE_S=600
SECTION_RC137_RETRY2_STAGE2_FLOOR_KB=2097152
SECTION_RC137_RETRY2_STAGE2_DEADLINE_S=900
SECTION_RC137_RETRY2_STAGE3_FLOOR_KB=1048576
SECTION_RC137_RETRY2_STAGE3_DEADLINE_S=1800
SECTION_RC137_RETRY1_SUSTAIN_S=60
SECTION_RC137_RETRY2_SUSTAIN_S=120
SECTION_RC137_CUMULATIVE_WAIT_S=0
section_rc137_mem_available() {
  avail_kb=$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo 2>/dev/null || echo "")
  case "$avail_kb" in ''|*[!0-9]*) avail_kb=0 ;; esac
  echo "$avail_kb"
}
# One telemetry line per stage-wait termination, appended to the
# preserved attempt log (never stdout only, never $LOG — the next
# attempt's tee truncates $LOG and chunk re-runs overwrite stdout).
section_rc137_telemetry() { # slug attempt retry stage floor deadline wait outcome next preserved mem_start mem_end sustain
  echo "section $1 rc137 wait telemetry: ts=$(date -u +%Y-%m-%dT%H:%M:%SZ) attempt=$2 retry=$3 stage=$4 floor_kb=$5 stage_deadline_s=$6 wait_s=$7 sustain_s=${13} cumulative_wait_s=$SECTION_RC137_CUMULATIVE_WAIT_S mem_available_start_kb=${11} mem_available_end_kb=${12} outcome=$8 next_attempt=$9" >> "${10}"
}
section_rc137_refuse() { # slug attempt retry stage floor avail preserved reason
  refusal_line="section $1 rc137 retry refused: attempt $2 retry $3 stage $4 floor_kb=$5 mem_available_kb=$6 cumulative_wait_s=$SECTION_RC137_CUMULATIVE_WAIT_S budget_s=$SECTION_RC137_WAIT_BUDGET_S reason=$8 — not re-running below the final floor"
  echo "$refusal_line" >> "$7"
  echo "$refusal_line" >&2
}
# Staged headroom (Gate 0 Set 1, recurrence-raised bra122): never
# proceed below the final 1GiB floor. Recurrence raises the early
# floors (retry1 2GiB, retry2 3GiB->2GiB) and the floor must hold
# continuously for a sustain window (retry1 60s, retry2 120s; a
# dip below the floor resets the sustain clock) — floors already
# met at wait start no longer mean instant same-episode re-entry
# (bra122 rotation 77: wait_s=0 both retries, death at the
# identical point). Stage expiry (deadline covers wait+sustain)
# descends to the next stage; final-stage expiry or cumulative-
# budget exhaustion is a named refusal (return 137, no re-run)
# instead of retrying into known-insufficient memory.
section_rc137_wait() { # slug killed_attempt retry preserved_log
  wait_slug=$1; wait_attempt=$2; wait_retry=$3; wait_preserved=$4
  if [ "$wait_retry" -eq 1 ]; then
    wait_sustain=$SECTION_RC137_RETRY1_SUSTAIN_S
    wait_stage_count=2
    wait_stages="$SECTION_RC137_RETRY1_STAGE1_FLOOR_KB:$SECTION_RC137_RETRY1_STAGE1_DEADLINE_S $SECTION_RC137_RETRY1_STAGE2_FLOOR_KB:$SECTION_RC137_RETRY1_STAGE2_DEADLINE_S"
  else
    wait_sustain=$SECTION_RC137_RETRY2_SUSTAIN_S
    wait_stage_count=3
    wait_stages="$SECTION_RC137_RETRY2_STAGE1_FLOOR_KB:$SECTION_RC137_RETRY2_STAGE1_DEADLINE_S $SECTION_RC137_RETRY2_STAGE2_FLOOR_KB:$SECTION_RC137_RETRY2_STAGE2_DEADLINE_S $SECTION_RC137_RETRY2_STAGE3_FLOOR_KB:$SECTION_RC137_RETRY2_STAGE3_DEADLINE_S"
  fi
  wait_stage_i=0
  for wait_spec in $wait_stages; do
    wait_stage_i=$((wait_stage_i+1))
    wait_floor=${wait_spec%%:*}
    wait_deadline=${wait_spec##*:}
    wait_budget_remaining=$((SECTION_RC137_WAIT_BUDGET_S - SECTION_RC137_CUMULATIVE_WAIT_S))
    wait_mem_start=$(section_rc137_mem_available)
    if [ "$wait_budget_remaining" -le 0 ]; then
      section_rc137_telemetry "$wait_slug" "$wait_attempt" "$wait_retry" "$wait_stage_i" "$wait_floor" "$wait_deadline" 0 budget-exhaustion-refusal none "$wait_preserved" "$wait_mem_start" "$wait_mem_start" 0
      section_rc137_refuse "$wait_slug" "$wait_attempt" "$wait_retry" "$wait_stage_i" "$wait_floor" "$wait_mem_start" "$wait_preserved" budget-exhaustion
      return 137
    fi
    wait_effective=$wait_deadline
    wait_budget_binding=0
    if [ "$wait_budget_remaining" -lt "$wait_deadline" ]; then
      wait_effective=$wait_budget_remaining
      wait_budget_binding=1
    fi
    wait_start=$(date +%s)
    wait_sustain_start=""
    wait_sustain_elapsed=0
    while :; do
      avail_kb=$(section_rc137_mem_available)
      wait_now=$(date +%s)
      waited=$(( wait_now - wait_start ))
      if [ "$avail_kb" -ge "$wait_floor" ]; then
        if [ -z "$wait_sustain_start" ]; then wait_sustain_start=$wait_now; fi
        wait_sustain_elapsed=$(( wait_now - wait_sustain_start ))
      else
        wait_sustain_start=""
        wait_sustain_elapsed=0
      fi
      if [ "$avail_kb" -ge "$wait_floor" ] && [ "$wait_sustain_elapsed" -ge "$wait_sustain" ]; then
        SECTION_RC137_CUMULATIVE_WAIT_S=$((SECTION_RC137_CUMULATIVE_WAIT_S + waited))
        section_rc137_telemetry "$wait_slug" "$wait_attempt" "$wait_retry" "$wait_stage_i" "$wait_floor" "$wait_deadline" "$waited" floor-met "$((wait_attempt+1))" "$wait_preserved" "$wait_mem_start" "$avail_kb" "$wait_sustain_elapsed"
        echo "section $wait_slug rc137 retry: memory headroom ok (stage $wait_stage_i, MemAvailable ${avail_kb}kB >= ${wait_floor}kB sustained ${wait_sustain_elapsed}s)"
        return 0
      fi
      if [ "$waited" -ge "$wait_effective" ]; then
        SECTION_RC137_CUMULATIVE_WAIT_S=$((SECTION_RC137_CUMULATIVE_WAIT_S + waited))
        if [ "$wait_budget_binding" -eq 1 ] || [ "$SECTION_RC137_CUMULATIVE_WAIT_S" -ge "$SECTION_RC137_WAIT_BUDGET_S" ]; then
          section_rc137_telemetry "$wait_slug" "$wait_attempt" "$wait_retry" "$wait_stage_i" "$wait_floor" "$wait_deadline" "$waited" budget-exhaustion-refusal none "$wait_preserved" "$wait_mem_start" "$avail_kb" "$wait_sustain_elapsed"
          section_rc137_refuse "$wait_slug" "$wait_attempt" "$wait_retry" "$wait_stage_i" "$wait_floor" "$avail_kb" "$wait_preserved" budget-exhaustion
          return 137
        fi
        if [ "$wait_stage_i" -lt "$wait_stage_count" ]; then
          section_rc137_telemetry "$wait_slug" "$wait_attempt" "$wait_retry" "$wait_stage_i" "$wait_floor" "$wait_deadline" "$waited" stage-expired-descend "$((wait_attempt+1))" "$wait_preserved" "$wait_mem_start" "$avail_kb" "$wait_sustain_elapsed"
          echo "section $wait_slug rc137 retry: stage $wait_stage_i wait deadline ${wait_deadline}s expired (MemAvailable ${avail_kb}kB < ${wait_floor}kB) — descending to next stage"
          break
        fi
        section_rc137_telemetry "$wait_slug" "$wait_attempt" "$wait_retry" "$wait_stage_i" "$wait_floor" "$wait_deadline" "$waited" final-expiry-refusal none "$wait_preserved" "$wait_mem_start" "$avail_kb" "$wait_sustain_elapsed"
        section_rc137_refuse "$wait_slug" "$wait_attempt" "$wait_retry" "$wait_stage_i" "$wait_floor" "$avail_kb" "$wait_preserved" final-expiry
        return 137
      fi
      wait_sleep=$SECTION_RC137_RETRY_POLL_S
      wait_remaining=$((wait_effective - waited))
      if [ "$wait_remaining" -lt "$wait_sleep" ]; then wait_sleep=$wait_remaining; fi
      if [ "$wait_sleep" -lt 1 ]; then wait_sleep=1; fi
      sleep "$wait_sleep"
    done
  done
  return 137
}
section() {
  slug=$1; stier=$2; label=$3; shift 3
  # --only: run exactly the named sections, forcing re-run.
  if [ -n "$ONLY" ]; then
    case ",$ONLY," in
      *",$slug,"*) ;;
      *) SKIPPED_TIER=$((SKIPPED_TIER+1)); return 0 ;;
    esac
  elif [ "$stier" -gt "$TIER" ]; then
    SKIPPED_TIER=$((SKIPPED_TIER+1))
    return 0
  fi
  LOG="$RESUME_DIR/logs/$slug.log"
  MARK="$RESUME_DIR/.done/$slug"
  # Defect 18: a section is only "done" when BOTH halves of its
  # completion record exist — a non-empty marker (with a numeric
  # ok= line) AND a "section" journal row for the slug. The marker
  # is written before the journal row (below), so a kill in that
  # window leaves a 0-byte marker (or a complete marker with no
  # journal row) — and the old check, marker existence alone,
  # skipped a section that never completed (Quality's drive 2
  # skipped land-queue on a 0-byte marker with no journal row:
  # "SKIP land-queue (done, ? OK)"). A torn marker with a journal
  # row is also re-run, not repaired: the marker is the resume's
  # own completion record, a torn one means the resume state is
  # inconsistent, and re-running re-proves the section (a duplicate
  # agreeing journal row is deduped by the existing rule). A 0-byte
  # marker means "not done, re-run it". This matches the invariant
  # merge.ts already enforces (a resumed section needs its
  # progress.jsonl row + .done marker, both).
  if [ -z "$ONLY" ] && [ -f "$MARK" ]; then
    oks=$(sed -n 's/^ok=//p' "$MARK" | head -1)
    case "$oks" in ''|*[!0-9]*) oks="" ;; esac
    # [R-failed-section-row] The journal half must be a SUCCESS
    # row (rc 0): a failed/killed section now writes its own row,
    # and that row must never satisfy the completion record.
    if [ -n "$oks" ] && grep -q -E "\{\"event\":\"section\",\"section\":\"$slug\",\"ok\":[0-9]+,\"elapsed_s\":[0-9]+,\"rc\":0," "$RESUME_DIR/progress.jsonl" 2>/dev/null; then
      echo "--- $label ---"
      echo "SKIP $slug (done, $oks OK)"
      SKIPPED_RESUME=$((SKIPPED_RESUME+1))
      jsonl "{\"event\":\"skip\",\"section\":\"$slug\",\"ok\":$oks,\"ts\":\"$(TS_NOW)\"}"
      return 0
    fi
    # Incomplete completion record: the marker is 0 bytes, has no
    # (numeric) ok= line, or the journal holds no "section" row for
    # this slug — the section did not provably complete, so re-run
    # it instead of skipping it. The re-run overwrites the marker
    # and appends a fresh journal row.
    echo "note: $slug has no complete completion record (marker + journal row) — re-running instead of skipping (defect 18)"
  fi
  echo "--- $label ---"
  sec_start=$(date +%s)
  attempt=1
  SECTION_RC137_CUMULATIVE_WAIT_S=0
  while :; do
    # ref/mock/host feed the swap test, so their workdirs live in the
    # resume dir (not scratch) and are wiped on re-run: a skipped
    # section reuses its outputs, a re-run gets fresh state. The
    # rc137 retry is a re-run, so it wipes too.
    case "$slug" in
      ref) rm -rf "$REFDIR"; mkdir -p "$REFDIR" ;;
      mock) rm -rf "$MOCKDIR"; mkdir -p "$MOCKDIR" ;;
      host) rm -rf "$HOSTDIR"; mkdir -p "$HOSTDIR" ;;
    esac
    RCFILE="$SCRATCH/.rc-$slug"
    rm -f "$RCFILE"
    # The command runs in a subshell whose stdout+stderr feed tee;
    # the subshell records the command's exit code to $RCFILE.
    CURRENT_SLUG="$slug"; CURRENT_LOG="$LOG"; CURRENT_START="$sec_start"
    AGENTTS_SECTION_ATTEMPT=$attempt; export AGENTTS_SECTION_ATTEMPT
    { "$@" 2>&1; echo $? >"$RCFILE"; } | tee "$LOG"
    rc=$(cat "$RCFILE" 2>/dev/null || echo 1)
    if [ "$rc" -eq 137 ] && [ "$attempt" -lt "$SECTION_RC137_MAX_ATTEMPTS" ]; then
      oks=$(grep -c ' OK:' "$LOG" || true)
      record_section_row "$slug" "$oks" "$(( $(date +%s) - sec_start ))" 137 failure
      if [ "$attempt" -eq 1 ]; then
        mv "$LOG" "$RESUME_DIR/logs/$slug.rc137-attempt1.log" 2>/dev/null || true
      else
        { echo "--- rc137 attempt $attempt log ---"; cat "$LOG"; } >> "$RESUME_DIR/logs/$slug.rc137-attempt1.log" 2>/dev/null || true
      fi
      echo "section $slug SIGKILLed (rc=137, ok-so-far $oks, attempt $attempt of $SECTION_RC137_MAX_ATTEMPTS) — retrying after staged memory-headroom wait (retry $attempt, budget ${SECTION_RC137_WAIT_BUDGET_S}s)" >&2
      CURRENT_LOG="$RESUME_DIR/logs/$slug.rc137-attempt1.log"
      if ! section_rc137_wait "$slug" "$attempt" "$attempt" "$RESUME_DIR/logs/$slug.rc137-attempt1.log"; then
        exit 137
      fi
      attempt=$((attempt+1))
      continue
    fi
    break
  done
  CURRENT_SLUG=""; CURRENT_LOG=""; CURRENT_START=0
  sec_end=$(date +%s)
  elapsed=$((sec_end-sec_start))
  if [ "$rc" -ne 0 ]; then
    oks=$(grep -c ' OK:' "$LOG" || true)
    record_section_row "$slug" "$oks" "$elapsed" "$rc" failure
    echo "section $slug FAILED (rc=$rc, ${elapsed}s) — last 40 lines:" >&2
    tail -40 "$LOG" >&2
    exit 1
  fi
  # OK lines use the established marker " OK:" (the same pattern the
  # BRA-119 verification grepped for the 2702 baseline).
  oks=$(grep -c ' OK:' "$LOG" || true)
  TOTAL_OK=$((TOTAL_OK+oks))
  RAN=$((RAN+1))
  RAN_SLUGS="$RAN_SLUGS $slug"
  printf 'ok=%s\nelapsed_s=%s\nts=%s\n' "$oks" "$elapsed" "$(TS_NOW)" > "$MARK"
  record_section_row "$slug" "$oks" "$elapsed" 0 section-complete
}

# --- per-attempt record (BRA-137: killed runs must leave evidence) ---
# The EXIT trap records the run's exit code + boot ID; the TERM/INT
# traps record a kill (rc 143/130) before exiting, because a shell
# killed by a signal never runs its EXIT trap. A flag prevents a
# double record when the TERM handler exits through the EXIT trap.
# [R-run-end-row-names-cause] The row also names its cause at write
# time — section-chunk-complete (EXIT trap, rc 0), failure (EXIT
# trap, rc nonzero), interrupted (TERM/INT trap) — so rc counters
# read directly instead of mixing chunk completions with kills.
# Additive field: readers of older rows tolerate its absence.
RECORDED=0
record_attempt() {
  if [ "$RECORDED" -eq 1 ]; then return 0; fi
  RECORDED=1
  jsonl "{\"event\":\"run-end\",\"rc\":$1,\"cause\":\"$2\",\"boot\":\"$BOOT_ID\",\"proc1\":$PROC1_START,\"tier\":$TIER,\"ts\":\"$(TS_NOW)\"}"
}
cleanup() {
  rc=$?
  if [ $rc -eq 0 ]; then
    record_attempt "$rc" section-chunk-complete
  else
    record_attempt "$rc" failure
  fi
  if [ $rc -eq 0 ]; then
    [ -n "$SCRATCH" ] && rm -rf "$SCRATCH"
  else
    echo "scratch kept for inspection: $SCRATCH" >&2
  fi
  exit $rc
}
on_kill() {
  sig_rc=$1
  echo "run.sh killed (signal, rc=$sig_rc) — partial progress is in $RESUME_DIR (re-invoke ./run.sh to resume)" >&2
  # [R-failed-section-row] A section in flight at the kill writes
  # its own row (cause interrupted, distinct from failure) before
  # the run-end row; no section in flight, no section row.
  if [ -n "$CURRENT_SLUG" ]; then
    oks=$(grep -c ' OK:' "$CURRENT_LOG" 2>/dev/null || true)
    record_section_row "$CURRENT_SLUG" "$oks" "$(( $(date +%s) - CURRENT_START ))" "$sig_rc" interrupted
    CURRENT_SLUG=""; CURRENT_LOG=""; CURRENT_START=0
  fi
  record_attempt "$sig_rc" interrupted
  exit "$sig_rc"
}
trap cleanup EXIT
trap 'on_kill 143' TERM
trap 'on_kill 130' INT

# CORE was located above, before the vendor gate; AGENTTS_DURABLETS_DIR is already exported.
# Locate the mock plugin (its node_modules decide whether a scratch
# copy is needed; see below):
#   working dir: ~/workspace/agentts-host -> ../agentts-mock-plugin
#   staged:      ~/workspace/agentts-repo/apps/agentts -> plugins/mock
if [ -d "$SCRIPT_DIR/../agentts-mock-plugin" ]; then
  MOCK="$SCRIPT_DIR/../agentts-mock-plugin"
elif [ -d "$SCRIPT_DIR/../agentts-repo/apps/agentts/plugins/mock" ]; then
  MOCK="$SCRIPT_DIR/../agentts-repo/apps/agentts/plugins/mock"
elif [ -d "$SCRIPT_DIR/plugins/mock" ]; then
  MOCK="$SCRIPT_DIR/plugins/mock"
else
  echo "cannot locate the mock plugin from $SCRIPT_DIR" >&2
  exit 1
fi

SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/bra44.XXXXXX")
# ref/mock/host workdirs live in the resume dir (not scratch): the
# swap test compares their outputs, so a resumed run must find them
# where the killed run left them. The section runner wipes each on
# re-run, so a re-run gets fresh state and a skip reuses outputs.
REFDIR="$RESUME_DIR/work/ref"
MOCKDIR="$RESUME_DIR/work/mock"
HOSTDIR="$RESUME_DIR/work/host"
mkdir -p "$REFDIR" "$MOCKDIR" "$HOSTDIR"
echo "scratch: $SCRATCH"
echo "resume dir: $RESUME_DIR (tier $TIER)"
if [ -n "$ONLY" ]; then echo "only: $ONLY (forcing re-run)"; fi

# --- verbatim-copy sync gate (BRA-88: fail fast, before the build) ---
# agentts.ts is canonical at packages/durablets/src/agentts.ts (host
# and mock copies must be byte-identical to it); extract.ts is
# canonical at apps/agentts/src/extract.ts (mock copy byte-identical).
# Zero allow-list: no per-copy delta exists (agentts.ts has no imports;
# both extract.ts copies import only ./gate + node/ts libs), so any
# difference is drift. tests/test-bra88.ts is the authoritative spec
# of this rule (incl. a negative control); this gate just refuses to
# burn a C build + full run on a drifted tree.
for pair in "$CORE/src/agentts.ts:$SCRIPT_DIR/src/agentts.ts" "$CORE/src/agentts.ts:$MOCK/src/agentts.ts" "$SCRIPT_DIR/src/extract.ts:$MOCK/src/extract.ts"; do
  a="${pair%%:*}"; b="${pair#*:}"
  if ! cmp -s "$a" "$b"; then
    echo "BRA-88 verbatim-copy drift: $b differs from canonical $a — sync the copies, do not edit one alone" >&2
    exit 1
  fi
done
echo "verbatim-copy sync gate green (agentts.ts x3, extract.ts x2)"

# --- C host build (cached; BRA-137) ---
# Keyed by sha256(durablets.c) + the dquickts setting, under the
# resume base (NOT the per-fingerprint resume dir, so a doc-only
# tree change does not invalidate the build). The build is ~1.5 s,
# so the cache is about never paying it twice, not about speed.
HOST_KEY="$(sha256sum "$CORE/src/durablets.c" | cut -c1-16)-$(printf '%s' "${DQUICKTS:-default}" | sha256sum | cut -c1-8)"
HOST_CACHE="$RESUME_BASE/host-cache/$HOST_KEY"
if [ -x "$HOST_CACHE/durablets" ] && [ -f "$HOST_CACHE/key" ] && [ "$(cat "$HOST_CACHE/key")" = "$HOST_KEY" ]; then
  echo "using cached C host ($HOST_KEY)"
else
  echo "building the core C host..."
  mkdir -p "$HOST_CACHE"
  # DQUICKTS may be set by re-vendor.sh to prove a candidate engine tree;
  # unset means the production minimal tree (the Makefile default).
  make -C "$CORE" ${DQUICKTS:+DQUICKTS="$DQUICKTS"} OUT_DIR="$HOST_CACHE" durablets || exit 1
  printf '%s\n' "$HOST_KEY" > "$HOST_CACHE/key"
fi
export DURABLETS_HOST="$HOST_CACHE/durablets"

# Host source dir: run in place when its deps are already installed
# (the working dir), otherwise copy the sources to scratch and install
# there — never install node_modules into the tree this script runs from.
HOSTSRC="$SCRIPT_DIR"
if [ ! -d "$SCRIPT_DIR/node_modules" ]; then
  echo "host deps missing — copying host sources to scratch and installing there..."
  HOSTSRC="$SCRATCH/host-src"
  mkdir -p "$HOSTSRC"
  cp -r "$SCRIPT_DIR/src" "$SCRIPT_DIR/workflows" "$SCRIPT_DIR/tests" "$SCRIPT_DIR/package.json" "$SCRIPT_DIR/bun.lock" "$SCRIPT_DIR/tsconfig.json" "$HOSTSRC/"
  # The worker pool suite + muse adapter live partly under plugins/
  # (worker-loop.ts, jobspecs, the plugin seam) — copy that too.
  if [ -d "$SCRIPT_DIR/plugins" ]; then cp -r "$SCRIPT_DIR/plugins" "$HOSTSRC/"; fi
  (cd "$HOSTSRC" && "$BUN" install) || exit 1
fi

# Mock source dir: same rule — the working mock dir has node_modules;
# the staged tree must never gain them. (The mock plugin has no
# tsconfig.json; Bun strips types, so none is needed.)
MOCKSRC="$MOCK"
if [ ! -d "$MOCK/node_modules" ]; then
  echo "mock deps missing — copying mock sources to scratch and installing there..."
  MOCKSRC="$SCRATCH/mock-src"
  mkdir -p "$MOCKSRC"
  cp -r "$MOCK/src" "$MOCK/tests" "$MOCK/package.json" "$MOCK/bun.lock" "$MOCKSRC/"
  (cd "$MOCKSRC" && "$BUN" install) || exit 1
fi

# When the host runs from a scratch copy, point the plugin dir at the
# COPIED plugins (BRA-101), not the original tree: adapters import
# HOLD from ../../../src/adapter relative to their own file, so an
# adapter loaded from the original tree gets a different HOLD Symbol
# instance than the scratch host's — `answer === HOLD` is false and
# the host fails the gate (`answer is not an Object`). The scratch
# copy includes plugins/ wholesale (above), plus the src/ and
# workflows/ the adapters import, so the copied tree is complete for
# adapters. When the host runs in place, the original tree IS the
# host's tree, so point at it as before: from the staged tree that
# is ./plugins; from the working dir the staged mock plugin is the
# one Host.loadPlugin resolves, so export it too when it exists.
if [ "$HOSTSRC" != "$SCRIPT_DIR" ] && [ -d "$HOSTSRC/plugins" ]; then
  export AGENTTS_PLUGINS_DIR="$HOSTSRC/plugins"
elif [ -d "$SCRIPT_DIR/plugins" ]; then
  export AGENTTS_PLUGINS_DIR="$SCRIPT_DIR/plugins"
elif [ -d "$SCRIPT_DIR/../agentts-repo/apps/agentts/plugins" ]; then
  export AGENTTS_PLUGINS_DIR="$SCRIPT_DIR/../agentts-repo/apps/agentts/plugins"
fi

# --- workflow driver (BRA-164) ---
# Runs the tier through the run-tests workflow (workflows/library/
# run-tests.ts) instead of the bash section loop below. The engine
# owns the loop, retry, report, and resume; run.sh keeps only the
# leaf (`run.sh --bash --only <slug>` per section). Chunks of at most
# CHUNK_SIZE sections per workflow run (drive cap is 50 suspensions;
# worst case per chunk is 32 sections + 10 retries + 1 inventory
# read = 43 rounds). One shared resume dir per tier for the leaf
# calls. Deterministic runIds (run-tests-t<T>-c<i>) so a re-invocation
# re-drives a suspended run instead of submitting a fresh one.
# AGENTTS_WORKER_SERVER points at a dead port so submit/completion
# events never reach the production worker server (BRA-133;
# notifyEvent is fire-and-forget and swallows the failure). Prints
# the same PASS summary shape as the bash loop and returns 0 iff
# every section passed. Unlike the bash loop it runs ALL sections
# then reports (no fail-fast); a section passing only after retry is
# flagged FLAKY in the summary — file it.
CHUNK_SIZE=32
run_workflow_driver() {
  export AGENTTS_WORKER_SERVER="http://127.0.0.1:9"
  WF_BASE="$RESUME_DIR/workflow/tier$TIER"
  WF_RESUME="$WF_BASE/resume"
  REPO_ROOT=$(cd "$SCRIPT_DIR/../.." 2>/dev/null && pwd || echo "$SCRIPT_DIR")
  mkdir -p "$WF_BASE"
  if [ -n "$ONLY" ]; then
    SECTIONS_JSON=$("$BUN" "$SCRIPT_DIR/scripts/suite-inventory.ts" sections --only "$ONLY") || return 1
  else
    SECTIONS_JSON=$("$BUN" "$SCRIPT_DIR/scripts/suite-inventory.ts" sections --tier "$TIER") || return 1
  fi
  # Split the sections into chunk files (sections-<i>.json); prints
  # "<chunk count> <section count> <phase-1 chunk count>". The split
  # is phase-aware (two-phase tier-1): with --phase1 the ordered
  # list is [preflight, the Phase 1 slugs in inventory order, the
  # rest in inventory order] and no chunk straddles the phase
  # boundary; the split validates the Phase 1 list (every slug must
  # be a tier-1 section, preflight must be in it) and pins it to
  # phase1.json, refusing loudly on drift or on a changed Phase 1
  # list for a resume dir.
  SPLIT_OUT=$(printf '%s' "$SECTIONS_JSON" | WF_BASE="$WF_BASE" CHUNK_SIZE="$CHUNK_SIZE" PHASE1="$PHASE1" "$BUN" "$SCRIPT_DIR/scripts/split-tier1-chunks.ts") || return 1
  CHUNK_COUNT=${SPLIT_OUT%% *}
  _REST=${SPLIT_OUT#* }
  TIER_SECTIONS=${_REST%% *}
  PHASE1_CHUNKS=${_REST##* }
  TOTAL_SECTIONS=$(list_sections | wc -l)
  SKIPPED_TIER=$((TOTAL_SECTIONS - TIER_SECTIONS))
  RAN_THIS_TIME=0
  REUSED_SECTIONS=0
  STOPPED=0
  DRIVEN_CHUNKS="$CHUNK_COUNT"
  i=0
  while [ "$i" -lt "$CHUNK_COUNT" ]; do
    CHUNK_DIR="$WF_BASE/chunk-$i"
    STATE_DIR="$CHUNK_DIR/state"
    RUNID="run-tests-t${TIER}-c${i}"
    REPORT="$CHUNK_DIR/report.json"
    INPUT="$CHUNK_DIR/input.json"
    mkdir -p "$CHUNK_DIR"
    # Section count of this chunk (from its sections file).
    CHUNK_SECTIONS=$(SECTIONS_FILE="$WF_BASE/sections-$i.json" "$BUN" -e 'const a = JSON.parse(await Bun.file(Bun.env.SECTIONS_FILE).text()); console.log(a.length);') || return 1
    # A chunk report that records a failure is NOT reused (defect 8,
    # M4): discard the failed chunk's report + sub-run state and
    # re-drive it. Deleting the report alone is not enough — the
    # sub-run state (state/slices/, state/journals/, the queue.json
    # "done" entry) replays the stored result without executing any
    # leaf (re-drive 2, Nov 23). An unparseable report is treated as
    # failed. The failure is logged before discarding; the section's
    # log and the tier-1 journal keep the primary evidence.
    if [ -f "$REPORT" ]; then
      REPORT_FAILED=$(REPORT="$REPORT" "$BUN" -e '
        try {
          const r = JSON.parse(await Bun.file(Bun.env.REPORT).text());
          const failed = Number(r.failed ?? 0);
          const slugs = Array.isArray(r.failedSlugs) ? r.failedSlugs : [];
          console.log(failed > 0 || slugs.length > 0 ? "1" : "0");
        } catch { console.log("1"); }
      ') || REPORT_FAILED=1
      if [ "$REPORT_FAILED" = "1" ]; then
        CHUNK_INDEX="$i" REPORT="$REPORT" "$BUN" -e '
          try {
            const r = JSON.parse(await Bun.file(Bun.env.REPORT).text());
            console.log("DISCARD failed chunk " + Bun.env.CHUNK_INDEX + " report (ran " + r.ran + ", passed " + r.passed + ", failed " + r.failed + ", failedSlugs " + JSON.stringify(r.failedSlugs) + ") — re-driving");
          } catch {
            console.log("DISCARD chunk " + Bun.env.CHUNK_INDEX + " report (unparseable) — re-driving");
          }
        ' || true
        rm -rf "$CHUNK_DIR/state" "$REPORT"
      fi
    fi
    if [ -f "$REPORT" ]; then
      # Chunk already driven by an earlier invocation; reuse its report.
      REUSED_SECTIONS=$((REUSED_SECTIONS + CHUNK_SECTIONS))
    else
      # Build the workflow input for this chunk.
      CHUNK_FILE="$WF_BASE/sections-$i.json" TIER="$TIER" REPO_ROOT="$REPO_ROOT" RUN_SH="$SCRIPT_DIR/run.sh" WF_RESUME="$WF_RESUME" CHUNK_INDEX="$i" CHUNK_COUNT="$CHUNK_COUNT" "$BUN" -e '
        const chunk = JSON.parse(await Bun.file(Bun.env.CHUNK_FILE).text());
        console.log(JSON.stringify({ tier: Number(Bun.env.TIER), sections: chunk, repoRoot: Bun.env.REPO_ROOT, runSh: Bun.env.RUN_SH, resumeDir: Bun.env.WF_RESUME, chunkIndex: Number(Bun.env.CHUNK_INDEX), chunkCount: Number(Bun.env.CHUNK_COUNT) }));
      ' > "$INPUT" || return 1
      if [ ! -f "$STATE_DIR/runs/$RUNID.json" ]; then
        "$BUN" "$HOSTSRC/src/cli.ts" run "$HOSTSRC/workflows/library/run-tests.ts" \
          --run-id "$RUNID" --input-file "$INPUT" \
          --state-dir "$STATE_DIR" --adapter direct --clock real --gates hold \
          || return 1
      fi
      "$BUN" "$HOSTSRC/src/cli.ts" queue run --state-dir "$STATE_DIR" --gates hold || return 1
      "$BUN" "$HOSTSRC/src/cli.ts" result "$RUNID" --state-dir "$STATE_DIR" > "$REPORT" || return 1
      RAN_THIS_TIME=$((RAN_THIS_TIME + CHUNK_SECTIONS))
    fi
    # Two-phase gate (D4): after a Phase 1 chunk's report is present
    # (reused or freshly driven), a failure in it stops the run — the
    # remaining chunks are not driven and Phase 2 is not started.
    # Reused reports are passing by construction (a failed chunk
    # report is discarded above and re-driven), so a reused report
    # never triggers the gate. A Phase 2 chunk failure does not stop
    # the run. An unparseable report stops it (the combiner would
    # fail on it anyway).
    if [ -n "$PHASE1" ] && [ "$i" -lt "$PHASE1_CHUNKS" ]; then
      CHUNK_FAILED=$(REPORT="$REPORT" "$BUN" -e '
        try {
          const r = JSON.parse(await Bun.file(Bun.env.REPORT).text());
          const failed = Number(r.failed ?? 0);
          const slugs = Array.isArray(r.failedSlugs) ? r.failedSlugs : [];
          console.log(failed > 0 || slugs.length > 0 ? "1" : "0");
        } catch { console.log("1"); }
      ') || CHUNK_FAILED=1
      if [ "$CHUNK_FAILED" = "1" ]; then
        STOPPED=1
        DRIVEN_CHUNKS=$((i + 1))
        break
      fi
    fi
    i=$((i+1))
  done
  # Combine the chunk reports and print the summary; the combiner
  # reads only the driven chunk reports (a stopped run has no Phase 2
  # chunk reports) and exits 1 iff any section failed (the summary
  # still prints first).
  WF_BASE="$WF_BASE" CHUNK_COUNT="$CHUNK_COUNT" DRIVEN_CHUNKS="$DRIVEN_CHUNKS" \
    PHASE1_CHUNKS="$PHASE1_CHUNKS" STOPPED="$STOPPED" TIER="$TIER" ONLY="$ONLY" \
    SELECTION="$SELECTION" \
    RAN_THIS_TIME="$RAN_THIS_TIME" REUSED_SECTIONS="$REUSED_SECTIONS" \
    SKIPPED_TIER="$SKIPPED_TIER" RUN_START_S="$RUN_START" RESUME_DIR="$RESUME_DIR" \
    "$BUN" "$SCRIPT_DIR/scripts/combine-tier1.ts"
}

# --- driver selection (BRA-164) ---
# Default is the workflow driver; --bash forces the bash loop (the
# escape hatch for engine-down debugging).
if [ "$WORKFLOW" -eq 1 ]; then
  run_workflow_driver
  exit $?
fi

# --- sections ---
# Tier assignments: 1 = quick tier (default), 2 = opt-in broad tier,
# 3 = full only. Times in list_sections() are measured Nov 19; "TBD"
# marks a tier-1 assignment whose timing had not landed when this
# file was written — confirm against timings.tsv before trusting it.
section ref 2 "reference suite (core plugin/driver.ts)" \
  env DURABLETS_WORKDIR="$REFDIR" "$BUN" "$CORE/plugin/driver.ts"
section mock 1 "mock suite" \
  env MOCK_WORKDIR="$MOCKDIR" "$BUN" "$MOCKSRC/tests/run-mock-suite.ts"
section host 2 "host suite" \
  env HOST_WORKDIR="$HOSTDIR" "$BUN" "$HOSTSRC/tests/run-host-suite.ts"
section improve 2 "improve-loop tests (standard library workflow)" \
  env IMPROVE_WORKDIR="$SCRATCH/improve-loop" "$BUN" "$HOSTSRC/tests/test-improve-loop.ts"
section profiler 1 "profiler tests (BRA-30)" \
  "$BUN" "$HOSTSRC/tests/test-profiler.ts" "$HOSTSRC/tests/fixtures/profiler" "$SCRATCH/profiler-out"
section checker 1 "checker tests (BRA-29)" \
  env AGENTTS_CORE_DIR="$CORE" "$BUN" "$HOSTSRC/tests/test-checker.ts" "$HOSTSRC"
section layering 1 "layering import lint (BRA-68: core + host never import Muse-specific APIs)" \
  "$BUN" "$HOSTSRC/src/cli.ts" check --layering "$CORE/src" "$HOSTSRC/src" "$HOSTSRC/workflows" "$HOSTSRC/plugins"
section swap 2 "swap test (reference vs mock vs host)" \
  "$BUN" "$HOSTSRC/tests/swap-test-host.ts" "$REFDIR" "$MOCKDIR" "$HOSTDIR"
section workerpool 2 "worker pool suite (BRA-48: subagent pool + muse adapter)" \
  env WORKER_POOL_WORKDIR="$SCRATCH/worker-pool" "$BUN" "$HOSTSRC/tests/run-worker-pool-suite.ts"
section scheduling 2 "scheduling suite (BRA-49: admittance + dispatch)" \
  env SCHEDULING_WORKDIR="$SCRATCH/scheduling" "$BUN" "$HOSTSRC/tests/test-scheduling.ts"
section tick 2 "tick driver suite (BRA-65/66: tick agent, long-poll get-job, watchdog)" \
  env TICK_WORKDIR="$SCRATCH/tick-driver" "$BUN" "$HOSTSRC/tests/test-tick-driver.ts"
section bra61 2 "stuck-worker suite (BRA-61: nudge, idempotency policy, cost-derived lease, journal surfacing)" \
  env BRA61_WORKDIR="$SCRATCH/bra61" "$BUN" "$HOSTSRC/tests/test-bra61.ts"
section bra75 2 "crash-recovery suite (BRA-75: journal check before re-dispatch, trapId enqueue dedupe, sleep remaining time)" \
  env BRA75_WORKDIR="$SCRATCH/bra75" "$BUN" "$HOSTSRC/tests/test-bra75.ts"
section bra72 2 "queue/driver integrity suite (BRA-72: stranded running repair, driver lock, concurrent-driver refusal)" \
  env BRA72_WORKDIR="$SCRATCH/bra72" "$BUN" "$HOSTSRC/tests/test-bra72.ts"
section bra77 2 "corrupt-state resilience suite (BRA-77: atomic queue writes, backup recovery, journal quarantine)" \
  env BRA77_WORKDIR="$SCRATCH/bra77" "$BUN" "$HOSTSRC/tests/test-bra77.ts"
section bra71 2 "run-integrity suite (BRA-71: frozen workflow copy, snapshot engine-version check)" \
  env BRA71_WORKDIR="$SCRATCH/bra71" "$BUN" "$HOSTSRC/tests/test-bra71.ts"
section bra74 2 "crash-resume suite (BRA-74: resume from last blob, durable sleep deadline, adapter timeout)" \
  env BRA74_WORKDIR="$SCRATCH/bra74" "$BUN" "$HOSTSRC/tests/test-bra74.ts"
section bra76 2 "smaller-robustness-gaps suite (BRA-76: atomic snapshot writes, corrupt worker-store recovery, explicit drive cap)" \
  env BRA76_WORKDIR="$SCRATCH/bra76" "$BUN" "$HOSTSRC/tests/test-bra76.ts"
section bra67 2 "fault-injection coverage suite (BRA-67: cron across restart, complete-job never lands, VM-replacement cold start, missing engine binary)" \
  env BRA67_WORKDIR="$SCRATCH/bra67" "$BUN" "$HOSTSRC/tests/test-bra67.ts"
section bra73 2 "journal-schema suite (BRA-73: trap site per call site + bundle pinned, run-start fields, trap-dispatch split, pool worker on trap-result)" \
  env BRA73_WORKDIR="$SCRATCH/bra73" "$BUN" "$HOSTSRC/tests/test-bra73.ts"
section bra47 2 "decision-cascade suite (BRA-47: Decision shape + decisionCascade, exec -> decide -> job -> gate, per-tier thresholds, full attempt history)" \
  env BRA47_WORKDIR="$SCRATCH/bra47" "$BUN" "$HOSTSRC/tests/test-bra47.ts"
section bra52 2 "workflow-library manifest suite (BRA-52: README inventory conformance — every entry exists, gates clean, every jobspec pairing served, admittance mapping)" \
  env BRA52_WORKDIR="$SCRATCH/bra52" "$BUN" "$HOSTSRC/tests/test-bra52.ts"
section bra82 2 "enqueue-race suite (BRA-82: concurrent submits all land, live lock blocks, stale lock breaks, mid-drive submits survive)" \
  env BRA82_WORKDIR="$SCRATCH/bra82" "$BUN" "$HOSTSRC/tests/test-bra82.ts"
section bra83 2 "atomic C snapshot writes suite (BRA-83: tmp+rename+fsync in save_snapshot and write_result_json)" \
  env BRA83_WORKDIR="$SCRATCH/bra83" "$BUN" "$HOSTSRC/tests/test-bra83.ts"
section bra84 2 "torn run-entry recovery suite (BRA-84: atomic run-entry writes + backup recovery, corrupt entry with no backup is loud and stays left-running)" \
  env BRA84_WORKDIR="$SCRATCH/bra84" "$BUN" "$HOSTSRC/tests/test-bra84.ts"
section bra85 2 "state-dir relocation suite (BRA-85: relative frozenPath + load-time rebase of registry snap/out/log + frozenPath, gate + exec, relative + legacy-absolute stored forms)" \
  env BRA85_WORKDIR="$SCRATCH/bra85" "$BUN" "$HOSTSRC/tests/test-bra85.ts"
section bra88 1 "verbatim-copy drift suite (BRA-88: sync check byte-identical incl. negative control, mock journals carry trap site, transitive imports extract identically under host and mock)" \
  env BRA88_WORKDIR="$SCRATCH/bra88" AGENTTS_CORE_DIR="$CORE" "$BUN" "$HOSTSRC/tests/test-bra88.ts"
section bra89 2 "trap-code pin suite (BRA-89: worker/jobspec/decision-model/adapter/exec-script hash pin + loud refusal on mid-run edit, pool jobspec snapshot)" \
  env BRA89_WORKDIR="$SCRATCH/bra89" "$BUN" "$HOSTSRC/tests/test-bra89.ts"
section bra101 1 "HOLD-identity suite (BRA-101: adapter HOLD is the host's HOLD under the scratch-copy path)" \
  "$BUN" "$HOSTSRC/tests/test-bra101.ts"
section bra103 1 "durablets-dir suite (BRA-103: \$AGENTTS_DURABLETS_DIR export pins the C source under the scratch-copy path)" \
  "$BUN" "$HOSTSRC/tests/test-bra103.ts"
section bra106 2 "generic-specialization suite (BRA-106: extractor specializes generic trap contracts per instantiation; JudgeFixLoop calls traps directly)" \
  env BRA106_WORKDIR="$SCRATCH/bra106" "$BUN" "$HOSTSRC/tests/test-bra106.ts"
section bra112 1 "stdin one-shot suite (BRA-112: agentts run - reads the workflow from stdin, materialized content-addressed to .agentts-scratch/inline/)" \
  env BRA112_WORKDIR="$SCRATCH/bra112" "$BUN" "$HOSTSRC/tests/test-bra112.ts"
section bra90 2 "incremental snapshots suite (BRA-90: hash-linked snapshot chain — keyframe + delta per checkpoint, interval/ratio rebase, torn/corrupt/wrong-hash/missing fault injection, shared-keyframe fork, measured write amplification, legacy migration, full-only interval 0)" \
  env BRA90_WORKDIR="$SCRATCH/bra90" "$BUN" "$HOSTSRC/tests/test-bra90.ts"
section bra105 2 "run/call suite (BRA-105: sub-workflows as child runs — value through the trap, sleep suspend/resume, loud throw, nested run/call, cancellation down the tree, freeze pinning, loud refusal, fresh-process gate resume)" \
  env BRA105_WORKDIR="$SCRATCH/bra105" "$BUN" "$HOSTSRC/tests/test-bra105.ts"
section bra109 2 "presentations suite (BRA-109: Google Slides + JudgeFixLoop — deck build, review loop improves the deck, stubborn cap, invalid inputs fail loudly, real workers)" \
  env BRA109_WORKDIR="$SCRATCH/bra109" "$BUN" "$HOSTSRC/tests/test-bra109.ts"
section bra116 2 "driver endpoints suite (BRA-116: tick agent drives over HTTP — endpoint behaviour + error cases, lock refusal both directions, server-restart driver survival + driver-kill repair (BRA-175), deliver-gate end to end)" \
  env BRA116_WORKDIR="$SCRATCH/bra116" "$BUN" "$HOSTSRC/tests/test-bra116.ts"
section bra117 2 "plan-driven-work suite (BRA-117: plan → review → execute → review template — direct BRA-110 plan proof with a held gate and frozen==executed, mock mirror, stubborn cap, invalid inputs fail loudly, failing phase stops the run)" \
  env BRA117_WORKDIR="$SCRATCH/bra117" "$BUN" "$HOSTSRC/tests/test-bra117.ts"
section bra110 1 "production deliver proof suite (BRA-110: tick-loop drive + deliver on the direct adapter with a real exec, double-delivery guard, failed-run delivery, deliver refusals, coordinator read-back)" \
  env BRA110_WORKDIR="$SCRATCH/bra110" "$BUN" "$HOSTSRC/tests/test-bra110.ts"
section bra111 2 "briefing live cutover suite (BRA-111: direct adapter fails loudly without a workers-config, drives briefing jobs with one through the queue, bad configs fail loudly, checked-in config maps all five specs)" \
  env BRA111_WORKDIR="$SCRATCH/bra111" "$BUN" "$HOSTSRC/tests/test-bra111.ts"
section bra124 2 "briefing judge suite (BRA-124: consequence-led ranking — combinedScore = consequence*10 + topicScore — with recorded LLM verdicts under the direct adapter and the pool judge in production; must-read agrees with the cron edition; no judgments / incomplete coverage / out-of-range consequence all fail loudly)" \
  "$BUN" "$HOSTSRC/tests/test-bra124.ts"
section bra124pool 1 "briefing pooling-supplement suite (BRA-124 remaining: abstract-informed pooling supplement — fetch selection over the real Nov 18 title-low set, supplement selection over the real abstract scores, the displacement finding that killed displacement, and consequence fairness; TPHC/Gemma NOT promoted is pinned as the known limit)" \
  "$BUN" "$HOSTSRC/tests/test-bra124-pool.ts"
section bra121 1 "join-slice failure reporting suite (BRA-121: a throw after an all()/any()/race() join fails cleanly with the real error journaled — no join-slice crash, no 3x retry; caught-after-join happy path still completes)" \
  env BRA121_WORKDIR="$SCRATCH/bra121" "$BUN" "$HOSTSRC/tests/test-bra121.ts"
section bra125 1 "cancelled-run failure reporting suite (BRA-125: a run that fails on cancel journals its lifecycle failed event with the real error — the cancel handler prints the exception before emitting, like run/resume)" \
  env BRA125_WORKDIR="$SCRATCH/bra125" "$BUN" "$HOSTSRC/tests/test-bra125.ts"
section bra131 1 "host-result failure derivation suite (BRA-131: result() for a stepwise-driven failure reports failed with the journal's real error — same host and fresh host — for a cancel-failure and a first-slice throw; a suspended run still reports running, an unknown runId still pending)" \
  env BRA131_WORKDIR="$SCRATCH/bra131" "$BUN" "$HOSTSRC/tests/test-bra131.ts"
section bra94 1 "driver-bundle cache suite (BRA-94: a second run of the same frozen workflow + input reuses the cached bundle — same bytes, one cache entry — while a changed input or workflow rebuilds; child runs share the cache; a fresh Host hits the disk cache)" \
  env BRA94_WORKDIR="$SCRATCH/bra94" "$BUN" "$HOSTSRC/tests/test-bra94.ts"
section bra95 2 "blob-recipe suite (BRA-95: the storeBlob recipe hashed src twice — the duplicate computation is gone, the tmp/dst checks stay; a stranded delta checkpoint's manifest hashes match the bytes on disk, the run resumes with the right result, and a truncated delta or keyframe still fails loudly)" \
  env BRA95_WORKDIR="$SCRATCH/bra95" "$BUN" "$HOSTSRC/tests/test-bra95.ts"
section bra96 1 "notifyEvent suite (BRA-96: notifyEvent POSTs via a fire-and-forget in-process fetch instead of a blocking curl spawn — same payload, dead port and slow server never block the drive, a child that notifies and exits immediately still delivers, onEvent sink still takes precedence)" \
  env BRA96_WORKDIR="$SCRATCH/bra96" "$BUN" "$HOSTSRC/tests/test-bra96.ts"
section bra119 1 "gate auto-answer + named signal/query suite (BRA-119 + signals/queries slice: gate({signal}) always holds, agentts query returns pending signal state, agentts signal validates name/options/payload with wrong-name/duplicate/bypass refusals named; BRA-119: the mock adapter's silent auto-\"yes\" is now loud — GATE AUTO-ANSWERED on stderr naming the run and trap, trap-dispatched and trap-result carry auto:true — while --gates hold on BOTH run and queue run holds until deliver-gate, and queued answers stay unmarked)" \
  env BRA119_WORKDIR="$SCRATCH/bra119" "$BUN" "$HOSTSRC/tests/test-bra119.ts"
section bra120 1 "mock exec canned warning suite (BRA-120: a canned exec logs CANNED EXEC naming the command and marks trap-dispatched/trap-result canned:true; cat and echo hi stay real and unmarked; queued answers unmarked)" \
  env BRA120_WORKDIR="$SCRATCH/bra120" "$BUN" "$HOSTSRC/tests/test-bra120.ts"
section fork-trap 1 "fork-from-trap suite (backlog slice 2: agentts fork <runId> --at-trap N branches a run at a trap boundary — journal seeded atomically before enqueue with recorded answers before N (root + completed pre-boundary branches), replay never re-dispatches seeded traps, judge-fix forks diverge/reproduce independently under fresh Hosts with the source untouched, clock reconstructed from replayed sleep/cron/clock, unknown/out-of-range/duplicate/missing-recorded/incomplete-combinator refusals named with nothing enqueued, tampered seed fails fork-divergence named, fork at 0/end and fork-of-fork, stranded fork repaired to queued)" \
  env FORK_TRAP_WORKDIR="$SCRATCH/fork-trap" "$BUN" "$HOSTSRC/tests/test-fork-trap.ts"
section trap-cache 1 "cross-run trap result cache suite (backlog slice 3, exec-dedup first: exec cache:true opt-in — second identical exec in fresh CLI processes over the same state dir hits <stateDir>/trap-cache, stdout repeats and the counter file does not move, journal trap-dispatched/trap-result name cacheHit+cacheKey; changed arg/cwd re-execute, no-cache re-executes with no entry, corrupt/tampered entry misses and overwrites never throws, nonzero exit and mock-canned answers store nothing)" \
  env TRAP_CACHE_WORKDIR="$SCRATCH/trap-cache" "$BUN" "$HOSTSRC/tests/test-trap-cache.ts"
section cost-budget 1 "run-level cost budget suite (backlog slice 4: --max-tokens/--max-wall-ms per-run cap enforced before each fresh trap dispatch — crossing dispatch refused named COST BUDGET PARKED with cap+usage, run parks held not failed, journal cost-budget-parked, query/budget show journal-derived usage cross-process, insufficient raise stays parked exit 2, sufficient raise re-queues and completes, wall cap refuses the second exec before it runs, garbage caps and negative tokensEst refused/fail named, unknown-cost job parks at cap, fork inherits cap with replay uncharged, --wait exits 2 naming the park)" \
  env COST_BUDGET_WORKDIR="$SCRATCH/cost-budget" "$BUN" "$HOSTSRC/tests/test-cost-budget.ts"
section parked-inbox 1 "parked-decision inbox suite (backlog slice 5: agentts inbox lists every held decision — human gate, named signal, cost-budget park, token-budget hold, child gate holding its parent — oldest-first with age + question/options/detail + exact resume verb, done/queued excluded, exit 2 while parked; inbox resume dispatches per kind through the validated path — off-options/wrong-shape/no-answer/caps-on-gate/answer-to-cost refusals named nothing queued, insufficient cost raise exit 2 still listed, held-child resume answers the child; inbox cancel cancels parked only, never resurrects; unknown/unrecognized holds listed never hidden; fresh CLI processes throughout, cross-shift by construction)" \
  env PARKED_INBOX_WORKDIR="$SCRATCH/parked-inbox" "$BUN" "$HOSTSRC/tests/test-parked-inbox.ts"
section replay-eval 1 "replay/eval suite (backlog slice 6: agentts replay re-executes a settled recorded run from trap 0 with fresh dispatches — same input, recorded frozen code or --workflow new prompt/code re-frozen + input-validated, --adapter new model; agentts replay diff scores per-trap same/type/arg/answer-changed/missing/extra named with hashes + first divergence + trap score + status/output, exit 0 identical 2 differs; identical replay reproduces the recorded trap sequence, failed recording replays identical and against the fix names failed -> done, branch traps scored by path, diff byte-identical cross-process, unknown/unsettled/duplicate/missing-workflow/bad-input/unknown-adapter/wrong-golden refusals named with nothing enqueued; replay-of-state-edit: recorded held-state edits honored at dispatch so an edited source replays identical with edited fields named honored and final state matching, unedited source matches unnamed, early-return new code names the edit NOT honored and overwriting new code diverges with fields named, driver SIGKILL cross-shift exactly one honored-edit marker, forged secret-named recorded edit refused named nothing enqueued)" \
  env REPLAY_EVAL_WORKDIR="$SCRATCH/replay-eval" "$BUN" "$HOSTSRC/tests/test-replay-eval.ts"
section chat-workflow 1 "workflow-from-chat suite (backlog slice 7: agentts from-chat compiles a structured chat instruction {title,steps:[exec|decide|gate|sleep]} deterministically — no LLM, no code/job step, strings JSON-escaped — to a content-addressed workflow under chat-workflows/<hash>.ts + manifest through the ordinary submit path; gated first run suspends at the chat-approve signal gate with no step dispatched, wrong-name/off-options refused named, approve records the hash approval and resumes through the step gate to done, same instruction then runs ungated same hash, reject fails named no step executed and re-gates, code/shell/unknown-field/dup-options/duplicate-as/tampered-source/corrupt-approval refusals named with nothing enqueued, hostile strings run as data, CLI from-chat/inbox/signal/result cross-process with real exec)" \
  env CHAT_WORKFLOW_WORKDIR="$SCRATCH/chat-workflow" "$BUN" "$HOSTSRC/tests/test-chat-workflow.ts"
section concurrency-group 1 "concurrency groups cancel-in-progress suite (backlog slice 8: agentts run --concurrency-group G [--cancel-in-progress] — with cancel-in-progress the submit atomically cancels every older queued/running/held run in G, named on stdout + victim cancelReason/supersededBy + superseder supersededRunIds + victim journal run-cancelled trigger concurrency-cancel-in-progress, superseded runs never execute, held victim leaves the inbox and refuses resume/signal, terminal runs untouched, chain does not rewrite older records; group without cancel-in-progress queues behind; cancel-in-progress without group / empty / newline / overlong / duplicated-flag / missing-value / duplicate-runId refusals named cancelling nothing; superseded runId re-submit lives, group naming is the authority over owner/launcher with both sides journaled; CLI cross-process with real exec)" \
  env CONCURRENCY_GROUP_WORKDIR="$SCRATCH/concurrency-group" "$BUN" "$HOSTSRC/tests/test-concurrency-group.ts"
section idempotency-key 1 "idempotency-key submit suite (backlog slice 9: agentts run --idempotency-key K — same key + same request returns the existing run named as an idempotent duplicate with its status, one queue entry, one execution, in any status incl. done/held/cancelled, explicit and auto runId, cross-launcher retry, concurrent same-key submits create one run under the queue lock, --wait duplicate returns the same result; same key + different input/cost-budget/group/explicit-runId/edited-workflow refused named as a conflict enqueueing nothing; empty/whitespace/newline/overlong/duplicated-flag/missing-value keys refused named; retrying a superseded key cancels nothing; CLI cross-process with real exec)" \
  env IDEMPOTENCY_KEY_WORKDIR="$SCRATCH/idempotency-key" "$BUN" "$HOSTSRC/tests/test-idempotency-key.ts"
section matrix 1 "matrix fanout suite (backlog slice 10: matrix(axes, fn, {maxParallel, failFast}) in agentts.ts all 3 copies — cartesian variant x prompt cells named deterministically in cell order, waves of at most maxParallel branches proven by journal fork childRuns, collect-all outcomes survive a failed cell, fail-fast returns bare cells or throws the first failure named with sibling cancelled in the join journal and later waves never forking, decide cells at maxParallel 1, nested matrix, combo mutation isolation, hostile axes/options/duplicates/over-cap refused named before any trap with counter untouched and zero forks; CLI submit/drive/result cross-process with real exec)" \
  env MATRIX_WORKDIR="$SCRATCH/matrix" "$BUN" "$HOSTSRC/tests/test-matrix.ts"
section automations 1 "event-bus automations suite (backlog slice 11: agentts automation add <name> --on done --run <wf> — a lifecycle event (run-submitted/workflow-completed/workflow-failed/gate-held/gate-answered/cost-budget-parked/timer-fired/run-cancelled) starts the rule workflow synchronously in the emitting process, no polling; done chain A->B->C in one queue-run pass, failed/cancelled/gate-held/submitted triggers, input {{runId}}/{{event}}/{{status}} substitution, deterministic triggered runId exactly-once, owner inherited + launchedBy automation:<rule>, provenance on query, fireCount/lastError/journal named; hostile creation (unknown/worker-pool event, bad/duplicate name, missing workflow, unknown placeholder, dup flag, missing value) refused named nothing written; no retro-fire, disable/enable/remove, self-trigger depth cap 8, runId collision + firing failure + corrupt store named without failing the source; CLI cross-process with real exec)" \
  env AUTOMATIONS_WORKDIR="$SCRATCH/automations" "$BUN" "$HOSTSRC/tests/test-automations.ts"
section assets 1 "asset-triggered runs + backfill suite (backlog slice 12: agentts asset add <name> --watch <data> --run <wf> [--every 1h] — a content-hash data change starts the workflow exactly once, detected cross-shift from the persisted baseline by asset check or the check queue run performs before driving (triggered run drives same pass), unchanged/same-bytes starts nothing, flip-back is a new sequenced change, placeholders + provenance on query, owner/launchedBy asset:<name>; explicit backfill [from,to) one deterministic named run per partition interval, re-run skips already-materialized, overlap starts only new; missed intervals backfill on check (missed=true) before the change; hostile creation/backfill (bad/dup name, missing/dir watch, garbage --every, unknown placeholder, unaligned/empty/over-cap range, disabled/no-interval backfill) refused named nothing started; deleted-file failure isolation + retry, runId collision named baseline put, disable/enable accumulated change, corrupt store named drive still completes, concurrent checks one run; CLI cross-process with real exec)" \
  env ASSETS_WORKDIR="$SCRATCH/assets" "$BUN" "$HOSTSRC/tests/test-assets.ts"
section child-policy 1 "child workflows with parent-close policy suite (backlog slice 13: run({workflow,input,parentClosePolicy}) starts a detached child as its own queued run returning a ChildHandle, parent may close first; terminate hard-cancels the child named (unstarted, gate-held, parent-failed, superseded), request-cancel delivers a catchable CancellationError at the child's next drive (cleanup exec runs, child done; uncaught ends cancelled; never-started cancelled outright named), abandon drives independently same queue-run; provenance + parent-close action on query parent+child, exactly-once deterministic childRunId across re-drives, nested abandon chain + depth cap 8 refused named, already-terminal child untouched, reconcile after simulated crash window cross-shift, garbage policy refused named via run() and direct trap() nothing started, sync+detached same child file coexist; CLI cross-process with real exec)" \
  env CHILD_POLICY_WORKDIR="$SCRATCH/child-policy" "$BUN" "$HOSTSRC/tests/test-child-policy.ts"
section schedules 1 "durable timers + schedules suite (backlog slice 14: agentts schedule add <name> --run <wf> (--at ISO|--in duration|--every duration) — persisted deadline in schedules.json starts the workflow exactly once on the first check at/after it (schedule check or the check queue run performs before driving, triggered run drives same pass), cross-shift after kills/downtime, no daemon; one-shot completes and refuses re-enable, --every epoch-aligned slots missed-fire oldest-first named missed, placeholders + provenance on query, owner/launchedBy schedule:<name>, timer-fired event on firing; hostile creation (bad/dup name, missing workflow, no/two timings, garbage/past/far deadline, unknown placeholder, dup flag) refused named nothing written; disable/enable accumulated firing, failure isolation + collision named state not advanced, corrupt store named drive still completes, concurrent checks one run; in-workflow sleep/cron driver SIGKILLed mid-wait wakes exactly once after restart past the deadline — exec after once, timer-fired journal once, timer-fired automation once, query pendingTimer overdue — hostile sleep/cron args refuse named TimerRefusal; CLI cross-process with real exec)" \
  env SCHEDULES_WORKDIR="$SCRATCH/schedules" "$BUN" "$HOSTSRC/tests/test-schedules.ts"
section streaming 1 "streaming trap output + subscribe suite (backlog slice 15: stream:true exec/job traps journal trap-progress events live while the trap runs via the stream runner — stdout/stderr lines for exec, agentts-progress protocol + stderr for direct job workers — agentts subscribe tails them as JSONL live, replays after terminal, resumes --after seq across processes with no loss/duplication, subscribe-terminal at settle, --timeout-ms exit 2 naming lastSeq; terminal stdout/stderr/exitCode/result byte-identical to batch incl. partial tail and failing exec, flood caps 512/truncated/dropped named with terminal exact, hostile stream args and subscribe flags refused named, forged/corrupt/partial journal lines named subscribe-corrupt never emitted, driver SIGKILLed mid-stream progress survives cross-shift and restart re-drives seq-monotonic at-least-once, mock canned zero progress; CLI cross-process with real exec)" \
  env STREAMING_WORKDIR="$SCRATCH/streaming" "$BUN" "$HOSTSRC/tests/test-streaming.ts"
section artifacts 1 "typed artifacts by name suite (backlog slice 16: putArtifact<T>({name,value}) publishes a typed output in <stateDir>/artifacts/ and getArtifact<T>({name}) consumes it by name from a later run/process/after restart — host-owned trap, every adapter; value validated against the producer type at put and the consumer type at get, drifted consumer refused named ArtifactTypeMismatch never delivered; versions monotonic + hash-chained, latest vs pinned get, retention prune named; missing/corrupt/tampered refused named on get/list/put, history never silently reset; CLI artifact list|get|put incl. untyped JSON a workflow get still type-checks, hostile flags refused named; driver SIGKILLed after put cross-shift, restart completes with exactly one version; mock round-trip; query + journal name the pass)" \
  env ARTIFACTS_WORKDIR="$SCRATCH/artifacts" "$BUN" "$HOSTSRC/tests/test-artifacts.ts"
section saga 1 "saga compensation hooks suite (backlog slice 17: saga(name, body) in agentts.ts all 3 copies — s.step({name,do,compensate}) registers rollback as steps succeed, compensateOnFailure registers before a partial step, s.onCompensate bare hooks; any throw incl. delivered CancellationError runs every compensation in exact reverse registration order then rethrows the original unchanged, failed step not compensated, success runs no undo; a throwing compensation never stops the rest and surfaces SagaError naming original + failures; nested sagas roll back inner then outer; host-owned marker trap journals saga-* transitions query lists, every adapter incl. mock; hostile bad/duplicate names, non-function hooks, garbage compensateOnFailure, register-after-close, direct-trap garbage markers refused named SagaRefusal refused steps never run; driver SIGKILLed mid-compensation cross-shift, restart replays steps + completed compensation exactly once and resumes rollback; CLI cross-process with real exec)" \
  env SAGA_WORKDIR="$SCRATCH/saga" "$BUN" "$HOSTSRC/tests/test-saga.ts"
section environments 1 "secrets + environments suite (backlog slice 18: agentts env add/list/remove named targets holding secret REFERENCES injected-name=host-var-name, values never accepted/stored; exec({environment,secrets}) injects env-only into the exec child, printed values masked ***, declared host vars stripped from every other child env, secret absent from journal+state-dir grep; protected target holds at a host-enforced gate on first use per run incl. mock --gates auto, garbage answer refused, denial refuses exec named, approval covers run no re-gate, inbox/query name it; hostile unknown env/undeclared secret/cache+stream combos/missing host var/direct-trap garbage/job-trap secrets refused named EnvironmentRefusal; driver SIGKILLed after secret exec cross-shift, restart completes exactly-once no re-gate; corrupt store fails closed)" \
  env ENVIRONMENTS_WORKDIR="$SCRATCH/environments" "$BUN" "$HOSTSRC/tests/test-environments.ts"
section versioning 1 "versioning patch + continue-as-new + search attributes suite (backlog slice 19: patched(changeId)/getVersion(id,min,max)/deprecatePatch in agentts.ts all 3 copies via one host-owned lifecycle trap — fresh run takes the new branch recorded as a journal version-marker, replay/fork of pre-patch history takes the old branch version -1 reproducing the recorded sequence, recorded marker inherited/seeded across forks, deprecate with a live old marker refused named; search attributes typed key-values at submit --search-attr key=value/key:=json and upsertSearchAttributes in-workflow (null deletes), agentts search --attr finds by exact/typed/list-contains/status, query lists attributes/markers; continueAsNew({input}) ends the run and starts a deterministic successor with fresh history on current code, attributes inherited+overridden, provenance both ways, chain drives in one queue run, trap-after-CAN and bad successor input/missing workflow refused named nothing enqueued; hostile ids/bounds/attrs/direct-trap garbage/CLI flags refused named; driver SIGKILLed after patched+upsert cross-shift, marker+attributes survive and search finds the run before restart; mock host-owned; next-slices 2026-12-23 slice 5 rollover: run-state document carried to successor getRunState + input across gen chain, spec.runState replace/clear, successor journal bounded fresh, old run closed named continued-as-new in status/timeline/query pointing at successor, hostile garbage spec/runState/direct-trap + successor-id collision + generation cap refused named no successor, SIGKILL mid-successor exactly one successor state intact old closed once, mock state carry; CLI cross-process with real exec)" \
  env VERSIONING_WORKDIR="$SCRATCH/versioning" "$BUN" "$HOSTSRC/tests/test-versioning.ts"
section namespaces 1 "namespaces per-project isolation suite (backlog slice 20: agentts namespace add/list/remove registry over namespaces.json, default implicit holding pre-slice-20 work, unregistered/garbage/dup refused named, remove held/default/unknown refused; --namespace NAME or the AGENTTS_NAMESPACE env var on every verb scopes runs/artifacts/environments/automation rules/schedules/assets/inbox/search/deliveries/watchdog to one project — another namespace's runId answers exactly like an unknown runId on query/result/status/runs/queue list/search/inbox/subscribe/budget/profile, cancel/inbox-cancel/deliver-gate/signal/fork/replay/queue-keep/budget-set refused cross-namespace with the run untouched, queue run drives only its namespace; gate+signal held decisions list/answer only at home; concurrency groups + idempotency keys per-namespace, cross-namespace runId collision generic naming no status/namespace; same artifact/environment/rule/schedule/asset name coexists per namespace with cross get/exec/fire refused and triggered runs stamped home; detached child/continue-as-new/fork inherit; from-chat approval per-namespace; hostile dup/missing/garbage --namespace and corrupt registry fail closed incl. default; driver SIGKILLed mid-exec cross-shift invisible/uncancellable cross-namespace and other-namespace drive does not repair it, restart at home finishes exactly once; mock leg; CLI cross-process with real exec)" \
  env NAMESPACES_WORKDIR="$SCRATCH/namespaces" "$BUN" "$HOSTSRC/tests/test-namespaces.ts"
section timeline 1 "plain-words run timeline suite (backlog slice 21, last of the sequence: the run timeline UI demoted to a plain-words CLI verb only — agentts timeline <runId> prints each step in recorded order with its duration, every retry/failure named incl. a command's non-zero exit + stderr, artifact/saga/branch/search-label/gate events in plain words, earlier attempts labelled history, gate wait named, rendering bounded at 200 entries with counts covering all; same records/namespace scoping/exit codes as status — another namespace's run reads exactly like unknown, failed run timeline exits 0, missing exits 1, corrupt queue degrades to named journal-only exit 1; hostile CLI flags/ids refused named, hostile records — newline-forging strings collapsed, orphan answers/unknown events/backwards clocks/corrupt lines named never crashed on; driver SIGKILLed mid-exec cross-shift, timeline shows the step unanswered with no invented outcome, restart finishes exactly once; mock leg; CLI cross-process with real exec)" \
  env TIMELINE_WORKDIR="$SCRATCH/timeline" "$BUN" "$HOSTSRC/tests/test-timeline.ts"
section pools 1 "concurrency pools + rate limits suite (next-slices slice 1: agentts pool add/list/remove/enable/disable over pools.json, --limit caps active running+held runs per pool, --rate/--per caps first starts per rolling window, --workflow binds a workflow type whose submits join automatically, run --pool joins explicitly; excess runs queue FIFO named poolWait/pool-wait journal, rate-capped start refused named with retryAt and stays queued, held runs occupy slots, disable pauses starts + refuses submits, remove refuses while live, corrupt store fails closed, pools per-namespace; driver SIGKILLed mid-exec cross-shift restart finishes exactly once without recounting the start and the persisted rate window still refuses the next start; mock leg; CLI cross-process with real exec)" \
  env POOLS_WORKDIR="$SCRATCH/pools" "$BUN" "$HOSTSRC/tests/test-pools.ts"
section webhooks 1 "webhook event triggers suite (next-slices slice 2: agentts webhook add/list/deliver/remove/enable/disable over webhooks.json + worker-server POST /webhook/<name> sharing Host.deliverWebhook — external payload validated (JSON object 64KiB cap, --event-type, --require typed fields incl. nested, workflow input type as final validator), HMAC-SHA256 signature over raw bytes keyed by --secret-env host var (value never stored, unset env fails closed), template input {{webhook}}/{{eventId}}/{{eventType}}/{{payload.<path>}} or payload-as-input; exactly once per event id (explicit/header/payload.id/payload-hash), duplicate delivery returns existing run named, same id + different payload conflicts named, bad payload/unknown/disabled/corrupt store refused named nothing started with lastError recorded, webhooks per-namespace; driver SIGKILLed mid-exec cross-shift restart finishes exactly once and redelivery still dedupes; mock leg; CLI + HTTP cross-process with real exec)" \
  env WEBHOOKS_WORKDIR="$SCRATCH/webhooks" "$BUN" "$HOSTSRC/tests/test-webhooks.ts"
section deadlines 1 "deadline-forecast alerts suite (next-slices slice 3: run --deadline/--deadline-in/--warn-before + agentts deadline/forecast/forecast check — ETA from profiler rates (median duration + trap rate of completed same-workflow runs, unknown named with no history, never invented), at-risk/forecast-miss/overdue alerts fire once per escalation pre-miss via journal deadline-alert + deadline-forecast event automation rules chain on + entry record + watchdog listing, checks before queue drives and on forecast check exit 2 at risk, settled reports beat/missed, garbage/terminal/cross-namespace refused named DeadlineRefusal; driver SIGKILLed mid-exec cross-shift deadline+alert survive and restart finishes exactly once; mock leg; CLI cross-process with real exec)" \
  env DEADLINES_WORKDIR="$SCRATCH/deadlines" "$BUN" "$HOSTSRC/tests/test-deadlines.ts"
section worker-namespaces 1 "worker-server namespace support suite (next-slices slice 4: every worker-server request selects its namespace via X-AgentTS-Namespace header / ?namespace= / body namespace — garbage/unregistered/conflicting refuse 400 named NamespaceRefusal, absent = default legacy; jobs stamped at enqueue and checked against the run's recorded namespace, /jobs + job-status scoped, cross-namespace see/cancel/heartbeat/complete answer exactly like an unknown jobId, trapId/worker-id/name reuse cross-namespace generic 409, get-job claims only its namespace's jobs, workers/names/owners/gates scoped, driver endpoints queue list/run + deliver-result/deliveries/deliver-gate/escalate/reassign/webhook/event/tick operate in the selected namespace only, dispatch quotas per namespace (pool/CPU/decision/token caps + live counts + persisted windows per project), corrupt registry fails closed incl. default; server SIGKILL/restart keeps scoping, driver SIGKILLed mid-exec cross-shift invisible/undriven cross-namespace and restart at home finishes; mock leg; CLI + HTTP cross-process with real exec)" \
  env WORKER_NAMESPACES_WORKDIR="$SCRATCH/worker-namespaces" "$BUN" "$HOSTSRC/tests/test-worker-namespaces.ts"
section namespace-auth 1 "namespace authentication suite (namespace-auth slice: namespace add --token-env/--token registers a per-namespace auth token stored only as a salted sha256 hash in namespaces.json, list names tokenRequired never the hash, short/unset/both-forms refused named without echoing the token, set-token on a tokenless namespace then required, rotation requires the current token and the old token dies, remove of a token namespace requires its token, default cannot take a token, malformed tokenHash fails closed incl. default; CLI submit/drive/result/query/cancel/watchdog in a token namespace require --namespace-token or the AGENTTS_NAMESPACE_TOKEN env var — missing/wrong/another namespace's token refuse named NamespaceAuthRefusal with nothing submitted or driven, tokenless + default namespaces unchanged back-compat; token plaintext absent from the whole state dir journal/queue/registry/jobs/logs grep and stripped from trap child env; worker server requires X-AgentTS-Namespace-Token header on every request selecting a token namespace — missing/wrong/cross-namespace/query-or-body token refuse 401 named, correct token drives health/enqueue/jobs/get-job/complete-job/queue-run end to end with the token threaded into the drive child via env never argv, CLI worker status honors it; server SIGKILL/restart keeps auth and a queued run drives after restart exactly once, driver SIGKILLed mid-exec restart refused tokenless and finishes with the token; mock leg; CLI + HTTP cross-process with real exec)" \
  env NAMESPACE_AUTH_WORKDIR="$SCRATCH/namespace-auth" "$BUN" "$HOSTSRC/tests/test-namespace-auth.ts"
section state-edit 1 "agent state-edit at gate suite (next-slices slice 5: workflow setRunState/getRunState publish a working document over the host-owned lifecycle trap, agentts state <runId> shows it + editability + edit history (exit 2 held), agentts state edit <runId> '<patch>' edits a HELD run before resume (value sets, null deletes, --by names the editor) with the diff journaled state-edited before/after per changed key and the resumed getRunState observing the edited document; second edit accumulates, edit after answer delivered / queued / running / done / cancelled / unknown refused named with status, malformed/secret-named (top+nested)/prototype/bad-key/oversize/key-cap/no-op patches refused named StateEditRefusal nothing journaled and no secret value in any state event, cross-namespace show/edit answer exactly like unknown, in-workflow hostile set + direct-trap garbage refused named, query runState/stateEdits + timeline keys-only + inbox edit hint; driver SIGKILLed mid-exec after edit+resume cross-shift edited state survives and restart finishes exactly once; mock leg; bound snapshot locals: bindRunState locals refreshed in place on gate/signal/mock/fork/replay resume with no getRunState re-read (plain copy stays snapshot value, local mutation never published, hostile bind + hostile patch + cross-namespace bound refusals, bound SIGKILL cross-shift exactly once, replay honors bound edit identical); CLI cross-process with real exec)" \
  env STATE_EDIT_WORKDIR="$SCRATCH/state-edit" "$BUN" "$HOSTSRC/tests/test-state-edit.ts"
section memory-store 1 "cross-thread store suite (next-slices slice 6: queryable long-term memory across runs — workflow storePut/storeGet/storeDelete/storeList/storeSearch over the host-owned lifecycle trap + agentts store put|get|delete|list|search over <stateDir>/store/<namespace>.json, latest put wins with monotonic revision + put provenance (run/when), text-terms/tag/key-prefix search, namespace-scoped (same key coexists per namespace, cross get/search/list/delete see nothing, namespace-remove counts entries), bad/traversal/secret-named (key + nested value)/prototype/oversize/bad-tag/filterless-search/garbage-flag refusals named StoreRefusal nothing written and no secret in the store file, in-workflow hostile + direct-trap garbage refused by helper and host, corrupt/hash-tampered store fails closed named on every verb never reset, parallel CLI puts lose nothing and same-key puts serialize to revision N under the queue lock, query/timeline name puts keys-only; driver SIGKILLed mid-exec after a put cross-shift entry survives and restart finishes exactly once revision still 1; mock leg; CLI cross-process with real exec)" \
  env MEMORY_STORE_WORKDIR="$SCRATCH/memory-store" "$BUN" "$HOSTSRC/tests/test-memory-store.ts"
section fanout 1 "dynamic fanout (Send) suite (next-slices slice 7, last of the sequence: fanout(items, branchFn | \"./child.ts\", {partialFailure, maxParallel, maxBranches, name, id}) in agentts.ts all 3 copies — branch count/inputs from runtime data (exec-printed plan), branches as parallel legs / synchronous child runs with results in input order, collect-errors (continue alias) outcomes survive a failed branch and fail-fast throws the first failure named with sibling cancelled in the join and later waves never forking, waves of at most maxParallel proven by journal forks, empty items is [] nothing spawned, host-owned marker trap journals fanout-begin/branch-ok/branch-failed/done/failed and query aggregates branch journals + timeline plain words, child-workflow literal pinned in the frozen closure + run site synthesized at extraction and non-literal workflow refused named, namespace inheritance (child storePut at home only, cross query like unknown), hostile non-array/oversize/over-cap/bad-policy/unknown-option/duplicate-ids/bad-id/id-throws/non-JSON items and direct-trap marker garbage refused named FanoutRefusal nothing spawned; driver SIGKILLed mid-fanout with branches overlapping cross-shift restart completes each branch exactly once no duplicate effects; mock leg; true-parallel collect branches via branch-worker processes proven by rendezvous overlap + maxParallel bound wave order, hostile garbage AGENTTS_BRANCH_WORKERS refused named nothing spawned, cap-1 sequential fallback; fail-fast/any/race/mock sequential named residual; CLI cross-process with real exec)" \
  env FANOUT_WORKDIR="$SCRATCH/fanout" "$BUN" "$HOSTSRC/tests/test-fanout.ts"
section tool-call 1 "agent tool-call trap suite (PM sequence 2026-12-23b slice 1: toolCall({tool, input, retry?, cache?, timeoutMs?}) host-owned durable trap in agentts.ts all 3 copies — operator registers tools per namespace via agentts tool add/list/remove over tools/<namespace>.json, host runs registered cmd with input JSON on stdin and stdout JSON is the output, every attempt journaled tool-call-attempt/done/failed, retry maxAttempts 1-5 with backoff re-runs on nonzero/timeout/non-JSON and exhaust throws ToolCallFailed named, cache:true cross-run result cache hit named cacheHit+cacheKey tool not re-run corrupt entry named miss, unknown tool/corrupt registry fail-closed/secret-named input keys/bad retry/bad timeout/direct-trap garbage refused named ToolCallRefusal nothing run, registry namespace-scoped; driver SIGKILLed after tool result journaled cross-shift restart completes exactly once tool not re-run; mock leg real tool host-owned; CLI cross-process with real exec)" \
  env TOOL_CALL_WORKDIR="$SCRATCH/tool-call" "$BUN" "$HOSTSRC/tests/test-tool-call.ts"
section handoff 1 "multi-agent handoff trap suite (PM sequence 2026-12-23b slice 2: handoff({to literal, agent?, context, returnChannel?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — context packet {handoffId=trapId, fromRunId, agent, context} to child workflow pinned in frozen closure, result returns over return channel {to, agent, childRunId, contextHash, result, returned}, handoff-begin/return/failed journaled exactly once hashes only, child gate holds parent answerable fresh-process, child failure HandoffFailed named, secret context/bad agent/bad channel/direct unknown-field/direct missing-child HandoffRefusal nothing started, non-literal to refused at extraction, namespace inheritance/invisibility; driver SIGKILLed while child in slow exec cross-shift restart resumes same child exactly once return proven; mock leg; CLI cross-process with real exec)" \
  env HANDOFF_WORKDIR="$SCRATCH/handoff" "$BUN" "$HOSTSRC/tests/test-handoff.ts"
section eval-harness 1 "eval harness trap suite (PM sequence 2026-12-23b slice 3: evalHarness({name, output, rubric, threshold, onFail?}) host-owned durable trap in agentts.ts all 3 copies — deterministic rubric checks contains/notContains/equals/regex/minLength/jsonField weighted mean, at/above threshold returns passed with per-criterion scores eval-scored journaled output hash only, below threshold parks held named eval-parked with scores inbox override/fail wrong answer refused named override resumes passed:false overridden:true fail throws EvalBelowThreshold onFail throw immediate, malformed rubric/threshold/regex/dup/secret/direct unknown-kind EvalRefusal nothing scored; park + fresh-process override then driver SIGKILLed cross-shift restart exactly once override journaled once; mock leg; CLI cross-process with real exec)" \
  env EVAL_HARNESS_WORKDIR="$SCRATCH/eval-harness" "$BUN" "$HOSTSRC/tests/test-eval-harness.ts"
section version-pinning 1 "prompt/version pinning suite (PM sequence 2026-12-23b slice 4: pinVersions({promptName, promptVersion, promptHash?, modelName, modelVersion}) host-owned durable trap in agentts.ts all 3 copies — version-pinned journaled, same-run drift and operator pin registry (agentts pin set/list/clear per namespace, corrupt fails closed) drift both refuse named VersionDriftRefusal journaled version-drift incl. registry moved while held at gate, no registry registryChecked:false named, malformed PinRefusal nothing journaled; driver SIGKILLed in slow exec cross-shift restart re-pins same versions exactly once; mock leg; CLI cross-process with real exec)" \
  env VERSION_PINNING_WORKDIR="$SCRATCH/version-pinning" "$BUN" "$HOSTSRC/tests/test-version-pinning.ts"
section structured-output 1 "structured output validation trap suite (PM sequence 2026-12-23b slice 5: structuredOutput({name, output, schema, repair?, onExhausted?}) host-owned durable trap in agentts.ts all 3 copies — AJV schema validation with bounded deterministic repair loop (strip code fence + parse JSON string, coerce numeric/boolean strings, fill defaults, drop unknown under additionalProperties false) structured-repair journaled issues+repairs, success structured-validated repaired output returned, exhausted parks held structured-parked with issues inbox accept/fail accept acceptedInvalid:true fail StructuredOutputInvalid onExhausted throw, invalid schema/any ref/secret/bad repair/direct garbage StructuredRefusal; park + fresh-process accept then SIGKILL cross-shift exactly once; mock leg; CLI cross-process with real exec)" \
  env STRUCTURED_OUTPUT_WORKDIR="$SCRATCH/structured-output" "$BUN" "$HOSTSRC/tests/test-structured-output.ts"
section context-compaction 1 "context compaction trap suite (PM sequence 2026-12-23b slice 6: compactContext({name, messages, maxChars?, keepLast?}) + retrieveContext({originalHash}) host-owned durable traps in agentts.ts all 3 copies — original stored content-addressed context/<namespace>/<hash>.json idempotent, extractive summary first-sentence role-prefixed capped plus kept tail verbatim, context-compacted journaled hash+sizes no content, exact retrieval in-workflow and via agentts context get/list namespace-scoped, bad role/empty/oversize/traversal/unknown hash/direct garbage ContextRefusal corrupt store fail-closed; SIGKILL cross-shift restart retrieves exact original exactly once; mock leg; CLI cross-process with real exec)" \
  env CONTEXT_COMPACTION_WORKDIR="$SCRATCH/context-compaction" "$BUN" "$HOSTSRC/tests/test-context-compaction.ts"
section sandbox-exec 1 "agent sandbox exec suite (PM sequence 2026-12-23b slice 7: sandboxExec({cmd, args?, cwd?, caps?, env?, allowPaths?}) host-owned durable trap in agentts.ts all 3 copies — cwd confined realpath-checked to sandbox/<namespace> root or allowPaths escape refused named SandboxRefusal, cmd bare PATH or absolute under usr/bin/bin/usr/local/bin, scrubbed env secret-named refused, caps wallMs/maxOutputBytes/maxMemoryMb ulimit trips throw SandboxCapExceeded naming cap journaled sandbox-cap, normal exits return stdout/stderr/exitCode sandbox-exec journaled args never journaled, stated limit process isolation not kernel sandbox; SIGKILL cross-shift restart exactly once; mock leg real command; CLI cross-process with real exec)" \
  env SANDBOX_EXEC_WORKDIR="$SCRATCH/sandbox-exec" "$BUN" "$HOSTSRC/tests/test-sandbox-exec.ts"
section model-call 1 "model-call trap suite (PM sequence 2026-12-23c slice 1: modelCall({provider, model, prompt, system?, temperature?, maxTokens?, retry?, cache?, timeoutMs?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — operator registers providers per namespace via agentts provider add/list/remove over providers/<namespace>.json, host runs registered cmd with {model, prompt, system?, temperature?, maxTokens?} JSON on stdin and stdout JSON {text, usage?{inputTokens, outputTokens}} is the result, every attempt journaled model-call-attempt/done/failed with usage (absent usage null named unknown, events carry no prompt request hash only), retry maxAttempts 1-5 with backoff re-runs on nonzero/timeout/non-JSON/garbage-output and exhaust throws ModelCallFailed named, cache:true cross-run result cache hit named cacheHit+cacheKey with cached usage provider not re-run corrupt entry named miss, unknown provider/corrupt registry fail-closed/secret-named field/bad temperature/bad maxTokens/empty prompt/bad model/bad retry/direct-trap garbage refused named ModelCallRefusal nothing run, registry namespace-scoped; driver SIGKILLed after model result journaled cross-shift restart completes exactly once provider not re-run; mock leg real provider host-owned; CLI cross-process with real exec)" \
  env MODEL_CALL_WORKDIR="$SCRATCH/model-call" "$BUN" "$HOSTSRC/tests/test-model-call.ts"
section guardrail 1 "guardrail trap suite (PM sequence 2026-12-23c slice 2: guardrail({text, rules:[{name, pattern, action block|redact, replacement?}], direction? input|output}) host-owned durable trap in agentts.ts all 3 copies extract x2 — named rules apply in order to the evolving text, redact replaces every match literal replacement default [REDACTED] returns text + redactions rule/count + checked names guardrail-redacted journaled rule+count+direction+hash matched content absent guardrail-checked journaled, block match throws GuardrailBlocked naming rule+direction guardrail-blocked journaled matches+sha256 only blocked text absent from result/throw/guardrail events/trap-dispatched, rules validate whole before any applies invalid regex/empty rules/duplicate rule/bad action/bad direction/secret-named field top+rule/block replacement/direct-trap garbage GuardrailRefusal nothing passes no partial redaction journaled, regex-safety caps pattern 512/text 32768/rules 32/replacement 64/result 131072 named refusals, timeline plain words; driver SIGKILLed after guardrail result journaled cross-shift restart completes exactly once events journaled once; mock leg identical; CLI cross-process with real exec)" \
  env GUARDRAIL_WORKDIR="$SCRATCH/guardrail" "$BUN" "$HOSTSRC/tests/test-guardrail.ts"
section grounded-answer 1 "grounded-answer trap suite (PM sequence 2026-12-23c slice 3: groundedAnswer({answer, sources:[{id, text?, title?}], claims:[{text, sourceIds}], minCitedRatio? default 1, onFail? park|throw}) host-owned durable trap in agentts.ts all 3 copies extract x2 — a claim is cited when it names at least one known source id, pass needs cited ratio >= minCitedRatio and no unknown source ids, returns answer + claims + citedRatio + sources ids + overridden + uncitedClaimIndexes + unknownSourceIds, grounded-answer-checked journaled counts + ratio + answer/claims hashes + source ids raw claim/source text absent, fail parks held grounded-answer-parked naming uncited claim indexes + unknown source ids (raw claim text absent from event/question/throw) inbox override resumes overridden:true grounded-answer-overridden / fail settles failed, onFail throw raises GroundedAnswerParked named, empty claims/sources/duplicate source id/ratio out of range/secret-named field top+source+claim/unknown field/bad onFail/direct-trap garbage GroundedAnswerRefusal nothing passes, timeline plain words; driver SIGKILLed after grounded-answer result journaled cross-shift restart completes exactly once events journaled once; mock leg identical; CLI cross-process with real exec)" \
  env GROUNDED_ANSWER_WORKDIR="$SCRATCH/grounded-answer" "$BUN" "$HOSTSRC/tests/test-grounded-answer.ts"
section approval-escalation 1 "approval-escalation trap suite (PM sequence 2026-12-23c slice 4: approvalEscalation({question, chain, escalateAfterMs, expiresAfterMs, onExpire? throw|reject}) host-owned durable trap in agentts.ts all 3 copies extract x2 — parks held approval-parked chain + current approver + question hash + requested/expiry/wake instants, inbox approve/reject for the current approver returns approved/approver/level/escalations/expired/rejected journaled approval-approved/-rejected, each escalateAfterMs interval unanswered escalates to the next chain name approval-escalated per level question re-aimed, queue run wake sweep re-drives held approvals past wakeAtMs so escalation/expiry fire across process exits with no daemon, at expiresAfterMs approval-expired journaled and ApprovalExpired thrown named (late queued answer discarded named) or onExpire reject returns expired:true, empty/duplicate/secret chain name/expiry not outliving first escalation/bad intervals/bad onExpire/secret-named field/unknown field/direct-trap garbage ApprovalRefusal nothing asked, timeline plain words; driver SIGKILLed after approval journaled cross-shift restart completes exactly once events journaled once; mock leg parks identically; CLI cross-process with real exec)" \
  env APPROVAL_ESCALATION_WORKDIR="$SCRATCH/approval-escalation" "$BUN" "$HOSTSRC/tests/test-approval-escalation.ts"
section trace-span 1 "trace-span trap suite (PM sequence 2026-12-23c slice 5: traceSpan({op start|end, name?, spanId?, parentSpanId?, status?, attributes?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — start opens a named span (host-minted deterministic spanId or explicit) journaled trace-span-started with parent/depth/flat attributes, end closes it ok|error journaled trace-span-ended with durationMs and merged attributes, parent must be a started unended span in the same run depth derived host-side timeline renders the span tree indented by depth, unknown parent/child of ended span/duplicate spanId/end unknown/double end/bad op/bad status/op-mismatched fields/secret-named field or attribute key/unknown field/non-flat attributes/direct-trap garbage TraceSpanRefusal nothing recorded; driver SIGKILLed with spans open cross-shift restart ends them exactly once started events journaled once; mock leg identical; CLI cross-process with real exec)" \
  env TRACE_SPAN_WORKDIR="$SCRATCH/trace-span" "$BUN" "$HOSTSRC/tests/test-trace-span.ts"
section feedback 1 "feedback trap suite (PM sequence 2026-12-23c slice 6: feedback({output, prompt?, minRating?, maxRating?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — parks held feedback-parked output hash + chars + scale raw output absent from feedback events, human answers via agentts feedback give --rating N --comment C --by NAME validated against the declared scale before anything queues wrong rating refused named run stays held, resume returns feedbackId/rating/comment/by/outputHash/scale journaled feedback-recorded against the output hash, agentts feedback list [--json] queries pending + recorded feedback from the run journal, give on non-parked/unknown run and list unknown refused named, bad scale/empty output/secret-named field/unknown field/queued garbage answer/direct-trap garbage FeedbackRefusal nothing recorded, timeline plain words; driver SIGKILLed after feedback recorded cross-shift restart completes exactly once events journaled once; mock leg parks identically; CLI cross-process with real exec)" \
  env FEEDBACK_WORKDIR="$SCRATCH/feedback" "$BUN" "$HOSTSRC/tests/test-feedback.ts"
section agent-plan 1 "agent-plan trap suite (PM sequence 2026-12-23c slice 7: agentPlan({op create|update|get, name?, planId?, steps?, stepId?, status?, note?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — create journals plan-created with steps pending|in_progress, update moves one step pending|in_progress|done|blocked|skipped journaled plan-updated from->to+note done/skipped terminal, get reads journal-derived state counts + complete, planId defaults to latest plan host-minted deterministic id when omitted, duplicate plan/step id/unknown plan/step/terminal or same-status update/bad op/status/initial status/op-mismatched fields/secret-named field top+step/unknown field/direct-trap garbage PlanRefusal nothing changed, timeline plain words; driver SIGKILLed after create+update cross-shift restart gets the same step states and completes the plan exactly once events journaled once; mock leg identical; CLI cross-process with real exec)" \
  env AGENT_PLAN_WORKDIR="$SCRATCH/agent-plan" "$BUN" "$HOSTSRC/tests/test-agent-plan.ts"
section retrieval 1 "retrieval trap suite (PM sequence 2026-12-23d slice 1: retrieve({retriever, query, topK?, minScore?, cache?, timeoutMs?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — agentts retriever add/list/remove registry per namespace corrupt fails closed, registered cmd gets {query, topK, minScore?} JSON stdin stdout {hits:[{id,score,text,title?,source?}]}, hits journaled retrieval-done with source ids+scores query hash only hit text absent, minScore filters host-side, cache:true cross-run hit named cacheHit retriever not re-run, unknown retriever/secret-named field/unknown field/bad topK/empty query/direct-trap garbage RetrievalRefusal nothing run, failing/garbage/duplicate-hit retriever RetrievalFailed named, timeline plain words; driver SIGKILLed after retrieval cross-shift restart returns same hits exactly once retriever run once events journaled once; mock leg identical; CLI cross-process with real exec)" \
  env RETRIEVAL_WORKDIR="$SCRATCH/retrieval" "$BUN" "$HOSTSRC/tests/test-retrieval.ts"
section memory-recall 1 "memory-recall trap suite (PM sequence 2026-12-23d slice 2: memoryRecall({op remember, key?, text, tags?} | {op recall, query, topK?, minScore?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — namespace-scoped memory store, remember journaled memory-remembered text hash+chars, recall ranks prior runs' memories by token overlap hits carry provenance memoryId/key/text/tags/score/source runId journaled memory-recalled hit ids+source runs+scores, agentts memory list [--json], no cross-namespace leak, duplicate key/bad op/empty text/query/bad tags/topK/op-mismatched fields/secret-named field/unknown field/direct-trap garbage MemoryRefusal nothing stored, timeline plain words; driver SIGKILLed after remember+recall cross-shift restart same hits exactly once memory stored once events journaled once; mock leg identical; CLI cross-process with real exec)" \
  env MEMORY_RECALL_WORKDIR="$SCRATCH/memory-recall" "$BUN" "$HOSTSRC/tests/test-memory-recall.ts"
section budget-alert 1 "budget-alert trap suite (PM sequence 2026-12-23d slice 3: budgetAlert({name?, costUsd?, tokens?, warnUsd?, capUsd?, warnTokens?, capTokens?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — cumulative monotonic spend per named budget, warn thresholds journal budget-alert once status warn, hard cap journals budget-parked parks held named agentts budget-alert give --raise-usd/--raise-tokens validated against parked spend before anything queues wrong raise refused named run stays held, resume status raised journaled budget-raised, agentts budget-alert list [--json] queries alerts/parks/raises, no cap/warn inverted/negative or decreasing spend/threshold drift self-raise/secret-named field/unknown field/queued garbage answer/direct-trap garbage BudgetRefusal nothing journaled, timeline plain words; driver SIGKILLed after warn alert cross-shift restart parks at cap exactly once alerts journaled once; mock leg parks identically; CLI cross-process with real exec)" \
  env BUDGET_ALERT_WORKDIR="$SCRATCH/budget-alert" "$BUN" "$HOSTSRC/tests/test-budget-alert.ts"
section checkpoint 1 "checkpoint trap suite (PM sequence 2026-12-23d slice 4: checkpoint({op save, name, state} | {op restore, name} | {op fork, name, as}) host-owned durable trap in agentts.ts all 3 copies extract x2 — namespace-scoped named state store, save journaled checkpoint-saved state hash+bytes state absent, restore returns exact state journaled checkpoint-restored with provenance, fork copies under new name journaled checkpoint-forked forkedFrom, agentts checkpoint list [--json], no cross-namespace restore, duplicate name/unknown checkpoint/bad op/name/op-mismatched fields/secret-named key in state/secret-named field/unknown field/direct-trap garbage CheckpointRefusal nothing stored, timeline plain words; driver SIGKILLed after save cross-shift restart restores exact state exactly once events journaled once; mock leg identical; CLI cross-process with real exec)" \
  env CHECKPOINT_WORKDIR="$SCRATCH/checkpoint" "$BUN" "$HOSTSRC/tests/test-checkpoint.ts"
section delegation 1 "delegation trap suite (PM sequence 2026-12-23d slice 5: delegate({role, task, context?, timeoutMs?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — agentts role add/list/remove registry per namespace corrupt fails closed, registered role cmd gets {task, context?} JSON stdin stdout {result}, handoff journaled delegation-begin/-return task/context/result hashes payloads absent, timeout kills role throws DelegationTimeout named journaled delegation-failed kind timeout, failing/garbage role DelegationFailed named, unknown role/empty task/secret context key/secret-named field/unknown field/direct-trap garbage DelegationRefusal nothing run, timeline plain words; driver SIGKILLed after delegation cross-shift restart same result exactly once role run once events journaled once; mock leg identical; CLI cross-process with real exec)" \
  env DELEGATION_WORKDIR="$SCRATCH/delegation" "$BUN" "$HOSTSRC/tests/test-delegation.ts"
section observation 1 "observation trap suite (PM sequence 2026-12-23d slice 6: observe({name, kind metric|event, value?, unit?, message?, attributes?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — metric/event journaled observation-recorded with fields+attributes, timeline plain words queryable, agentts observe list <runId> [--name] [--json] queries journal, metric without finite value/event without message/bad kind/name/unit/non-scalar or secret-named attributes/secret-named field/unknown field/direct-trap garbage ObservationRefusal nothing recorded; driver SIGKILLed after observations cross-shift restart records exactly once events journaled once; mock leg identical; CLI cross-process with real exec)" \
  env OBSERVATION_WORKDIR="$SCRATCH/observation" "$BUN" "$HOSTSRC/tests/test-observation.ts"
section retry-policy 1 "retry-policy trap suite (PM sequence 2026-12-23d slice 7: retryPolicy({name?, attempt, maxAttempts, baseBackoffMs?, jitterMs?, maxTotalDelayMs?, outcome, error?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — declarative exponential backoff + deterministic jitter slept host-side, every attempt journaled retry-attempt outcome/delay/reason, attempts bounded named retry-exhausted max-attempts/delay-budget, policy fixed per name attempts in sequence, agentts retry list [--json] queries attempts, drift/repeat/skip/attempt beyond max/bad bounds/outcome/secret-named field/unknown field/direct-trap garbage RetryRefusal nothing journaled, timeline plain words; driver SIGKILLed after first failed attempt cross-shift restart continues sequence exactly once attempts journaled once; mock leg identical; CLI cross-process with real exec)" \
  env RETRY_POLICY_WORKDIR="$SCRATCH/retry-policy" "$BUN" "$HOSTSRC/tests/test-retry-policy.ts"
section circuit-breaker 1 "circuit-breaker trap suite (PM sequence 2026-12-23e slice 1: circuitBreaker({key?, failureThreshold, cooldownMs, outcome check|failed|succeeded, error?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — per-key closed/open/half-open breaker, consecutive failures open at threshold journaled circuit-opened, open refuses named CircuitOpen journaled circuit-refused with retryAfterMs, cooldown elapsed half-opens one probe second check probe-in-flight refused, probe success closes failures reset probe failure re-opens, success resets count, keys independent, agentts circuit list [--key] [--json] queries decisions, drift/bad threshold/cooldown/outcome/error-mismatch/secret-named key+field/unknown field/direct-trap garbage CircuitRefusal nothing journaled, timeline plain words; driver SIGKILLed after breaker opens cross-shift restart state exact refused then probe closes exactly once decisions journaled once; mock leg identical; CLI cross-process with real exec)" \
  env CIRCUIT_BREAKER_WORKDIR="$SCRATCH/circuit-breaker" "$BUN" "$HOSTSRC/tests/test-circuit-breaker.ts"
section fallback-chain 1 "fallback-chain trap suite (PM sequence 2026-12-23e slice 2: fallbackChain({name?, chain, candidate, outcome failed|succeeded, error?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — ordered named fallbacks attempted in declared order, each failure journaled fallback-attempt with error next names following candidate, first success wins journaled fallback-won later candidates never attempted, last failure exhaustion named fallback-exhausted, chain fixed per name, agentts fallback list [--name] [--json] queries attempts, drift/skip/repeat/candidate-outside-chain/settled/duplicate-empty-oversized chain/bad outcome/error-mismatch/secret-named name+candidate+field/unknown field/direct-trap garbage FallbackRefusal nothing journaled, timeline plain words; driver SIGKILLed after two failed fallbacks cross-shift restart third candidate wins exactly once attempts journaled once; mock leg identical; CLI cross-process with real exec)" \
  env FALLBACK_CHAIN_WORKDIR="$SCRATCH/fallback-chain" "$BUN" "$HOSTSRC/tests/test-fallback-chain.ts"
section consensus-vote 1 "consensus-vote trap suite (PM sequence 2026-12-23e slice 3: consensusVote({name?, voters, quorum, voter, vote approve|reject, reason?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — N named voters each vote once any order, votes journaled consensus-vote with tally, approvals reaching quorum pass journaled consensus-decided later voters never vote, quorum unreachable parks named tie/no-quorum journaled consensus-parked, voters+quorum fixed per name, agentts consensus list [--name] [--json] queries votes, drift/repeat/outside-list/settled/duplicate-empty-oversized voters/quorum out of range/bad vote/oversized reason/secret-named name+voter+field/unknown field/direct-trap garbage ConsensusRefusal nothing journaled, timeline plain words; driver SIGKILLed after two votes cross-shift restart quorum passes exactly once votes journaled once; mock leg identical; CLI cross-process with real exec)" \
  env CONSENSUS_VOTE_WORKDIR="$SCRATCH/consensus-vote" "$BUN" "$HOSTSRC/tests/test-consensus-vote.ts"
section reflection 1 "reflection trap suite (PM sequence 2026-12-23e slice 4: reflection({name?, maxRounds, round, verdict accept|revise, critique?, score?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — bounded self-critique rounds exact sequence journaled reflection-round with critique/score, revise requires critique and continues, accept stops journaled reflection-accepted later rounds never run, revise on last round stops named max-rounds journaled reflection-exhausted, maxRounds fixed per name, agentts reflection list [--name] [--json] queries rounds, drift/repeat/skip/out-of-bound/settled/maxRounds out of range/bad verdict/revise-without-critique/oversized critique/score out of range/secret-named name+field/unknown field/direct-trap garbage ReflectionRefusal nothing journaled, timeline plain words; driver SIGKILLed after two rounds cross-shift restart third round accepts bound exact exactly once rounds journaled once; mock leg identical; CLI cross-process with real exec)" \
  env REFLECTION_WORKDIR="$SCRATCH/reflection" "$BUN" "$HOSTSRC/tests/test-reflection.ts"
section file-watch 1 "file-watch trap suite (PM sequence 2026-12-23e slice 5: fileWatch({name?, path, timeoutMs, pollMs?, expectedHash?, baselineHash?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — wait for named file change/hash within bound journaled file-watch-started with initial hash+deadline, expectedHash hash-matched, baseline/initial change, expiry timeout named journaled file-watch-timeout, pollMs sleep no busy-spin polls journaled, agentts file-watch list [--name] [--json] queries watches, bad path/directory/oversized/timeout-poll out of range/malformed+both hashes/secret-named name+field+path/unknown field/spec drift/direct-trap garbage FileWatchRefusal, timeline plain words; driver SIGKILLed mid-wait cross-shift restart resumes journaled deadline change-while-dead seen terminal exactly once; mock leg identical; CLI cross-process with real exec)" \
  env FILE_WATCH_WORKDIR="$SCRATCH/file-watch" "$BUN" "$HOSTSRC/tests/test-file-watch.ts"
section dependency-wait 1 "dependency-wait trap suite (PM sequence 2026-12-23e slice 6: dependencyWait({name?, dependencies, timeoutMs, pollMs?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — wait on named run/artifact states journaled dependency-wait-started with dependencies+deadline, run state default done / artifact version>=N, missing waited on, terminal-wrong run failed named, expiry timeout named journaled dependency-wait-timeout, pollMs sleep no busy-spin polls journaled, agentts dependency-wait list [--name] [--json] queries waits, empty/oversized/duplicate/self dependency/bad kind-runId-state-artifact/version/timeout-poll out of range/secret-named name+field+dependency/unknown field/spec drift/direct-trap garbage DependencyWaitRefusal, timeline plain words; cross-run producer done+artifact v2 satisfies, driver SIGKILLed mid-wait cross-shift restart resumes journaled deadline producer-while-dead seen terminal exactly once; mock leg identical; CLI cross-process)" \
  env DEPENDENCY_WAIT_WORKDIR="$SCRATCH/dependency-wait" "$BUN" "$HOSTSRC/tests/test-dependency-wait.ts"
section lineage 1 "lineage trap suite (PM sequence 2026-12-23e slice 7: lineage({name?, inputs, output, query?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — record input->output provenance edges journaled lineage-recorded per name per run, result queries transitive ancestors/descendants, query-only + idempotent re-record add no edges, cycle/self-loop refused named atomically nothing journaled, agentts lineage list [--name] [--node] [--json] queries records/node ancestry unknown node refused, duplicate/oversized/non-array inputs/bad node/secret-named name+field+node/unknown field/unknown query/direct-trap garbage LineageRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays edges exactly once then records on; mock leg identical; CLI cross-process)" \
  env LINEAGE_WORKDIR="$SCRATCH/lineage" "$BUN" "$HOSTSRC/tests/test-lineage.ts"
section lease 1 "lease trap suite (PM sequence 2026-12-23f slice 1: lease({name?, holder, action, ttlMs?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named lease acquire/renew/release/status journaled lease-acquired/-renewed/-released per name per run with expiry, holder conflict + renew/release by non-holder refused named, expired lease reclaimable named reclaimedFrom, agentts lease list [--name] [--json] queries leases, bad holder/action/ttl out of range/secret-named name+field+holder/unknown field/direct-trap garbage LeaseRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays acquire exactly once then renews/releases; mock leg identical; CLI cross-process)" \
  env LEASE_WORKDIR="$SCRATCH/lease" "$BUN" "$HOSTSRC/tests/test-lease.ts"
section barrier 1 "barrier trap suite (PM sequence 2026-12-23f slice 2: barrier({name?, parties, party, quorum?, timeoutMs?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — named parties arrive durably journaled barrier-arrived/-released/-timeout per name per run, release only at quorum/all, duplicate arrival idempotent, late arrival after release passes, arrival after deadline timeout named, agentts barrier list [--name] [--json] queries arrivals, parties/quorum/timeout drift, undeclared party, duplicate/oversized parties, bad quorum/timeout, secret-named name+field+party/unknown field/direct-trap garbage BarrierRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays arrivals exactly once then releases; mock leg identical; CLI cross-process)" \
  env BARRIER_WORKDIR="$SCRATCH/barrier" "$BUN" "$HOSTSRC/tests/test-barrier.ts"
section priority-queue 1 "priority-queue trap suite (PM sequence 2026-12-23f slice 3: priorityQueue({name?, op, item?, priority?, payload?, deliveryId?, maxDeliveries?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable enqueue with priority journaled priority-queue-enqueued/-dequeued/-acked/-nacked per name per run, dequeue highest-first FIFO within priority, ack settles, nack redelivers bounded by maxDeliveries then dead-letters named, empty dequeue named empty, agentts priority-queue list [--name] [--json] queries queue ops, duplicate live item, ack/nack unknown delivery, bad op/item/priority/maxDeliveries, oversized/secret payload, secret-named name+field+item/unknown field/direct-trap garbage PriorityQueueRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays enqueue/dequeue exactly once then acks; mock leg identical; CLI cross-process)" \
  env PRIORITY_QUEUE_WORKDIR="$SCRATCH/priority-queue" "$BUN" "$HOSTSRC/tests/test-priority-queue.ts"
section sampling 1 "sampling trap suite (PM sequence 2026-12-23f slice 4: sampling({name?, seed, items, count}) host-owned durable trap in agentts.ts all 3 copies extract x2 — deterministic seeded sampling journaled sampling-sampled per name per run (sha256-mulberry32-fisher-yates-v1), same seed+items+count same sample across calls/names/replay, without replacement, agentts sampling list [--name] [--json] queries samples, duplicate/empty/oversized items, count out of range, bad seed, secret-named name+field+item/unknown field/direct-trap garbage SamplingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays sample exactly once then samples on; mock leg identical; CLI cross-process)" \
  env SAMPLING_WORKDIR="$SCRATCH/sampling" "$BUN" "$HOSTSRC/tests/test-sampling.ts"
section diff 1 "diff trap suite (PM sequence 2026-12-23f slice 5: diff({name?, before, after, maxChanges?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — structured diff of two JSON values journaled diff-computed per name per run, added/removed/changed paths exact (objects sorted keys, arrays index-wise, type change is changed), identical named, agentts diff list [--name] [--json] queries diffs, oversized input/changes over maxChanges refused named, secret-named key in before/after, secret-named name+field/unknown field/bad maxChanges/direct-trap garbage DiffRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays diff exactly once then diffs on; mock leg identical; CLI cross-process)" \
  env DIFF_WORKDIR="$SCRATCH/diff" "$BUN" "$HOSTSRC/tests/test-diff.ts"
section assertion 1 "assertion trap suite (PM sequence 2026-12-23f slice 6: assertion({name?, condition, message?, detail?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — invariant assertion journaled assertion-passed/-parked/-overridden/-failed per name per run, pass continues, failure parks named held, agentts assertion override resumes with by/reason journaled, assertion fail settles AssertionFailure named replayed exactly, assertion list [--name] [--json] queries, wrong-verb/wrong-decision refused run stays held, non-boolean condition, oversized message/detail, secret-named name+field/unknown field/direct-trap garbage AssertionRefusal, timeline plain words; driver SIGKILLed while parked cross-shift override while dead resume exactly once; mock leg identical; CLI cross-process)" \
  env ASSERTION_WORKDIR="$SCRATCH/assertion" "$BUN" "$HOSTSRC/tests/test-assertion.ts"
section routing 1 "routing trap suite (PM sequence 2026-12-23f slice 7: routing({name?, input, rules, defaultTarget?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — deterministic first-match rule routing journaled routing-routed per name per run with target/matched rule/input hash, equals/notEquals/contains/gt/gte/lt/lte/exists on dotted field paths, default target named, no-match refused named nothing journaled, agentts routing list [--name] [--json] queries decisions, empty/oversized rules, bad target/field/op, secret-named key in input, secret-named name+field+target/unknown field/direct-trap garbage RoutingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays routing exactly once then routes on; mock leg identical; CLI cross-process)" \
  env ROUTING_WORKDIR="$SCRATCH/routing" "$BUN" "$HOSTSRC/tests/test-routing.ts"
section deduplication 1 "deduplication trap suite (PM sequence 2026-12-23g slice 1: deduplication({name?, item, window?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named seen-set journaled deduplication-seen/-duplicate per name per run, first occurrence passes, duplicates suppressed named, bounded window evicts oldest and an evicted item passes again, agentts deduplication list [--name] [--json] queries decisions, bad item/window, window drift, secret-named name+field+item/unknown field/direct-trap garbage DeduplicationRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays deduplication exactly once then dedupes on; mock leg identical; CLI cross-process)" \
  env DEDUPLICATION_WORKDIR="$SCRATCH/deduplication" "$BUN" "$HOSTSRC/tests/test-deduplication.ts"
section batching 1 "batching trap suite (PM sequence 2026-12-23g slice 2: batching({name?, op, item?, size?, maxAgeMs?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named batch accumulate journaled batching-added/-flushed/-status per name per run until size threshold flushes exactly once, age threshold flushes pending partial named on next add, manual partial flush named, empty flush refused named, agentts batching list [--name] [--json] queries adds/flushes, bad op/item/size/maxAgeMs, threshold drift, secret-named name+field+item/unknown field/direct-trap garbage BatchingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays add exactly once then flushes on; mock leg identical; CLI cross-process)" \
  env BATCHING_WORKDIR="$SCRATCH/batching" "$BUN" "$HOSTSRC/tests/test-batching.ts"
section aggregation 1 "aggregation trap suite (PM sequence 2026-12-23g slice 3: aggregation({name?, items}) host-owned durable trap in agentts.ts all 3 copies extract x2 — deterministic sum/count/min/max/avg over named numeric items journaled aggregation-computed per name per run with item names and items hash, min/max ties keep first item named, agentts aggregation list [--name] [--json] queries aggregates, empty/duplicate/oversized items, non-numeric/oversized values, secret-named name+field+item/unknown field/direct-trap garbage AggregationRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays aggregation exactly once then aggregates on; mock leg identical; CLI cross-process)" \
  env AGGREGATION_WORKDIR="$SCRATCH/aggregation" "$BUN" "$HOSTSRC/tests/test-aggregation.ts"
section ranking 1 "ranking trap suite (PM sequence 2026-12-23g slice 4: ranking({name?, items, limit?, order?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — deterministic score ranking journaled ranking-ranked per name per run, stable input-order tie-break with competition ranks, limit truncates after ranking, asc order exact, agentts ranking list [--name] [--json] queries rankings, empty/duplicate/oversized items, bad/oversized scores, bad limit/order, secret-named name+field+item/unknown field/direct-trap garbage RankingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays ranking exactly once then ranks on; mock leg identical; CLI cross-process)" \
  env RANKING_WORKDIR="$SCRATCH/ranking" "$BUN" "$HOSTSRC/tests/test-ranking.ts"
section join 1 "join trap suite (PM sequence 2026-12-23g slice 5: joinPairs({name?, side, key?, item?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named left/right arrivals journaled join-arrived/-joined/-closed/-status per name per run, joined pairs emit on key match exactly once, unmatched named at close, duplicate/already-joined/after-close/second-close refused named, agentts join list [--name] [--json] queries arrivals/pairs, bad side/key/item, secret-named name+field+key+item/unknown field/direct-trap garbage JoinRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays arrival exactly once then joins on; mock leg identical; CLI cross-process)" \
  env JOIN_WORKDIR="$SCRATCH/join" "$BUN" "$HOSTSRC/tests/test-join.ts"
section window-counter 1 "window-counter trap suite (PM sequence 2026-12-23g slice 6: windowCounter({name?, op?, limit, windowMs, mode?, amount?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named fixed/sliding window counts journaled window-counter-hit/-refused/-status per name per run with expiry, fixed window anchors at first hit and resets at boundary, sliding boundary hit expired, over-limit named allowed=false count unchanged, agentts window-counter list [--name] [--json] queries hits, bad op/mode/limit/windowMs/amount, config drift, secret-named name+field/unknown field/direct-trap garbage WindowCounterRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays hit exactly once then counts on; mock leg identical; CLI cross-process)" \
  env WINDOW_COUNTER_WORKDIR="$SCRATCH/window-counter" "$BUN" "$HOSTSRC/tests/test-window-counter.ts"
section semaphore 1 "semaphore trap suite (PM sequence 2026-12-23g slice 7: semaphore({name?, holder, action, permits?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named permits journaled semaphore-acquired/-released/-status per name per run, first acquire declares permits fixed per name, over-acquire refused named with holders, duplicate acquire and release by non-holder refused named, agentts semaphore list [--name] [--json] queries permits, bad holder/action/permits, permits drift, secret-named name+field+holder/unknown field/direct-trap garbage SemaphoreRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays acquire exactly once then releases/acquires on; mock leg identical; CLI cross-process)" \
  env SEMAPHORE_WORKDIR="$SCRATCH/semaphore" "$BUN" "$HOSTSRC/tests/test-semaphore.ts"
section cache 1 "cache trap suite (PM sequence 2026-12-23h slice 1: cache({name?, key, op, value?, ttlMs?, version?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named entries journaled cache-set/-hit/-miss/-expired/-invalidated/-status per name per run with TTL/version, expired boundary named, stale version refused, invalidate exact/missing refused named, agentts cache list [--name] [--json] queries entries, bad key/op/ttl/version, secret-named name+key+field+value/unknown field/direct-trap garbage CacheRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays set exactly once then caches on; mock leg identical; CLI cross-process)" \
  env CACHE_WORKDIR="$SCRATCH/cache" "$BUN" "$HOSTSRC/tests/test-cache.ts"
section pagination 1 "pagination trap suite (PM sequence 2026-12-23h slice 2: paginate({name?, op, items?, pageSize?, cursor?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named cursor journaled pagination-opened/-page/-status per name per run over ordered items, pages exactly once to exhausted, tampered/gap cursor refused named, re-open/next-before-open/exhausted refused named, agentts pagination list [--name] [--json] queries pages, bad op/items/pageSize, secret-named name+field/unknown field/direct-trap garbage PaginationRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays open exactly once then pages on; mock leg identical; CLI cross-process)" \
  env PAGINATION_WORKDIR="$SCRATCH/pagination" "$BUN" "$HOSTSRC/tests/test-pagination.ts"
section debounce 1 "debounce trap suite (PM sequence 2026-12-23h slice 3: debounce({name?, op, value?, quietMs?, maxWaitMs?, force?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named burst coalescing journaled debounce-pushed/-flushed/-status per name per run with quiet/max-wait bounds fixed per name, flush exactly once quiet/max-wait/forced named, late push auto-flushes prior burst, early/empty flush refused named, agentts debounce list [--name] [--json] queries bursts, bad op/value/bounds, config drift, secret-named name+field/unknown field/direct-trap garbage DebounceRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays push exactly once then bursts on; mock leg identical; CLI cross-process)" \
  env DEBOUNCE_WORKDIR="$SCRATCH/debounce" "$BUN" "$HOSTSRC/tests/test-debounce.ts"
section fencing 1 "fencing trap suite (PM sequence 2026-12-23h slice 4: fencing({name?, holder, op, token?, value?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — monotonic fencing tokens journaled fencing-acquired/-written/-released/-status per name per run, acquire supersedes with higher token, stale holder write/release refused named with current token+holder, future token and non-holder refused named, agentts fencing list [--name] [--json] queries tokens, bad holder/op/token/value, fields on wrong op, secret-named name+holder+field/unknown field/direct-trap garbage FencingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays acquire exactly once then tokens on; mock leg identical; CLI cross-process)" \
  env FENCING_WORKDIR="$SCRATCH/fencing" "$BUN" "$HOSTSRC/tests/test-fencing.ts"
section outbox 1 "outbox trap suite (PM sequence 2026-12-23h slice 5: outbox({name?, op, id?, payload?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named outbox journaled outbox-published/-acked/-pending/-duplicate/-status per name per run, unacked redelivered by pending, acked never republished refused named, duplicate unacked publish named already-published, payload conflict and ack unknown/double refused named, agentts outbox list [--name] [--json] queries messages, bad id/op/payload, fields on wrong op, secret-named name+id+field/unknown field/direct-trap garbage OutboxRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays publish exactly once then pending redelivers; mock leg identical; CLI cross-process)" \
  env OUTBOX_WORKDIR="$SCRATCH/outbox" "$BUN" "$HOSTSRC/tests/test-outbox.ts"
section feature-flag 1 "feature-flag trap suite (PM sequence 2026-12-23h slice 6: featureFlag({name?, op, flag?, rolloutPercent?, subject?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — namespace-scoped flags journaled feature-flag-defined/-checked/-status per name per run, deterministic rollout bucketing by scope+subject hash exact at boundary, unknown flag check and define drift refused named, agentts feature-flag list [--name] [--json] queries flags, bad flag/op/percent/subject, fields on wrong op, secret-named name+flag+subject+field/unknown field/direct-trap garbage FeatureFlagRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays define exactly once then checks on; mock leg identical; CLI cross-process)" \
  env FEATURE_FLAG_WORKDIR="$SCRATCH/feature-flag" "$BUN" "$HOSTSRC/tests/test-feature-flag.ts"
section schema-migration 1 "schema-migration trap suite (PM sequence 2026-12-23h slice 7: schemaMigration({name?, op, state?, fromVersion?, toVersion?, steps?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — versioned state migration chain journaled schema-migration-migrated/-status per name per run with migrated state + hash, declarative rename/set/drop steps exact, missing/backward step and version gap refused named, rename/drop missing key refused named, agentts schema-migration list [--name] [--json] queries chain, bad op/versions/steps, secret-named name+state+field/unknown field/direct-trap garbage SchemaMigrationRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays migration exactly once then chain on; mock leg identical; CLI cross-process)" \
  env SCHEMA_MIGRATION_WORKDIR="$SCRATCH/schema-migration" "$BUN" "$HOSTSRC/tests/test-schema-migration.ts"
section quota 1 "quota trap suite (PM sequence 2026-12-23i slice 1: quota({name?, op, limit?, amount?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named quota journaled quota-defined/-consumed/-refunded/-status per name per run, define drift, over-quota consume and over-refund refused named, agentts quota list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage QuotaRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env QUOTA_WORKDIR="$SCRATCH/quota" "$BUN" "$HOSTSRC/tests/test-quota.ts"
section snapshot-diff 1 "snapshot-diff trap suite (PM sequence 2026-12-23i slice 2: snapshotDiff({name?, op, snapshot?, state?, against?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named state snapshots journaled snapshot-diff-captured/-diffed/-status per name per run with state hash, added/removed/changed keys exact, duplicate-capture drift and unknown snapshot refused named, agentts snapshot-diff list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage SnapshotDiffRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env SNAPSHOT_DIFF_WORKDIR="$SCRATCH/snapshot-diff" "$BUN" "$HOSTSRC/tests/test-snapshot-diff.ts"
section vector-clock 1 "vector-clock trap suite (PM sequence 2026-12-23i slice 3: vectorClock({name?, op, node?, clock?, other?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named causal clock journaled vector-clock-ticked/-merged/-compared/-status per name per run, tick/merge elementwise exact, compare equal/before/after/concurrent exact, bad node/clock refused named, agentts vector-clock list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage VectorClockRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env VECTOR_CLOCK_WORKDIR="$SCRATCH/vector-clock" "$BUN" "$HOSTSRC/tests/test-vector-clock.ts"
section leader-election 1 "leader-election trap suite (PM sequence 2026-12-23i slice 4: leaderElection({name?, op, candidate?, term?, votes?, quorum?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — term/quorum election journaled leader-election-elected/-lost/-heartbeat/-status per name per run, stale term, split-brain same-term rival and non-leader heartbeat refused named, insufficient votes journaled lost, agentts leader-election list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage LeaderElectionRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env LEADER_ELECTION_WORKDIR="$SCRATCH/leader-election" "$BUN" "$HOSTSRC/tests/test-leader-election.ts"
section merkle-proof 1 "merkle-proof trap suite (PM sequence 2026-12-23i slice 5: merkleProof({name?, op, leaves?, leaf?, index?, proof?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — commit leaves to a sha256 root journaled merkle-proof-committed/-proved/-verified/-status per name per run, inclusion proof exact, commit drift, bad index and tampered verify refused named, agentts merkle-proof list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage MerkleProofRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env MERKLE_PROOF_WORKDIR="$SCRATCH/merkle-proof" "$BUN" "$HOSTSRC/tests/test-merkle-proof.ts"
section blackboard 1 "blackboard trap suite (PM sequence 2026-12-23i slice 6: blackboard({name?, op, id?, topic?, payload?, by?, result?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — multi-agent named board journaled blackboard-posted/-claimed/-resolved/-status per name per run, post/claim/resolve exactly once, duplicate post, double-claim and non-claimant resolve refused named, agentts blackboard list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage BlackboardRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env BLACKBOARD_WORKDIR="$SCRATCH/blackboard" "$BUN" "$HOSTSRC/tests/test-blackboard.ts"
section drift-detection 1 "drift-detection trap suite (PM sequence 2026-12-23i slice 7: driftDetection({name?, op, samples?, threshold?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — baseline distribution journaled drift-detection-baseline/-checked/-status per name per run, check mean shift in baseline stddevs exact at threshold, check before baseline and re-baseline drift refused named, agentts drift-detection list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage DriftDetectionRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env DRIFT_DETECTION_WORKDIR="$SCRATCH/drift-detection" "$BUN" "$HOSTSRC/tests/test-drift-detection.ts"
section bloom-filter 1 "bloom-filter trap suite (PM sequence 2026-12-23j slice 1: bloomFilter({name?, op, item?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named membership checks journaled bloom-filter-added/bloom-filter-checked/bloom-filter-status per name per run, maybe-present vs definite-absent exact, agentts bloom-filter list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage BloomFilterRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env BLOOM_FILTER_WORKDIR="$SCRATCH/bloom-filter" "$BUN" "$HOSTSRC/tests/test-bloom-filter.ts"
section hyperloglog 1 "hyperloglog trap suite (PM sequence 2026-12-23j slice 2: hyperLogLog({name?, op, item?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named cardinality estimation journaled hyperloglog-added/hyperloglog-estimated/hyperloglog-status per name per run, estimate exact from journaled registers, agentts hyperloglog list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage HyperLogLogRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env HYPERLOGLOG_WORKDIR="$SCRATCH/hyperloglog" "$BUN" "$HOSTSRC/tests/test-hyperloglog.ts"
section escrow 1 "escrow trap suite (PM sequence 2026-12-23j slice 3: escrow({name?, op, amount?, by?, to?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named escrow settlement journaled escrow-held/escrow-released/escrow-refunded/escrow-status per name per run, settlement exactly once, double-settle refused named, agentts escrow list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage EscrowRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env ESCROW_WORKDIR="$SCRATCH/escrow" "$BUN" "$HOSTSRC/tests/test-escrow.ts"
section auction 1 "auction trap suite (PM sequence 2026-12-23j slice 4: auction({name?, op, item?, reserve?, bidder?, amount?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named auctions journaled auction-opened/auction-bid/auction-closed/auction-status per name per run, winner exact at reserve, low/late bid refused named, agentts auction list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage AuctionRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env AUCTION_WORKDIR="$SCRATCH/auction" "$BUN" "$HOSTSRC/tests/test-auction.ts"
section invite 1 "invite trap suite (PM sequence 2026-12-23j slice 5: invite({name?, op, code?, by?, maxUses?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named invite redemption journaled invite-issued/invite-redeemed/invite-status per name per run, redemption bounded exact, exhausted refused named, agentts invite list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage InviteRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env INVITE_WORKDIR="$SCRATCH/invite" "$BUN" "$HOSTSRC/tests/test-invite.ts"
section streak 1 "streak trap suite (PM sequence 2026-12-23j slice 6: streak({name?, op, outcome?, threshold?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named failure streaks journaled streak-recorded/streak-status/streak-reset per name per run, alert exact at threshold, reset keeps totals, agentts streak list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage StreakRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env STREAK_WORKDIR="$SCRATCH/streak" "$BUN" "$HOSTSRC/tests/test-streak.ts"
section calibration 1 "calibration trap suite (PM sequence 2026-12-23j slice 7: calibration({name?, op, probability?, outcome?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named forecast calibration journaled calibration-recorded/calibration-status per name per run, Brier score and accuracy exact, agentts calibration list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage CalibrationRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env CALIBRATION_WORKDIR="$SCRATCH/calibration" "$BUN" "$HOSTSRC/tests/test-calibration.ts"
section count-min-sketch 1 "count-min-sketch trap suite (PM sequence 2026-12-23k slice 1: countMinSketch({name?, op, item?, count?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named frequency sketch journaled count-min-sketch-added/count-min-sketch-estimated/count-min-sketch-status per name per run, estimate exact, overestimate bounded named, agentts count-min-sketch list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage CountMinSketchRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env COUNT_MIN_SKETCH_WORKDIR="$SCRATCH/count-min-sketch" "$BUN" "$HOSTSRC/tests/test-count-min-sketch.ts"
section reservoir 1 "reservoir trap suite (PM sequence 2026-12-23k slice 2: reservoir({name?, op, item?, size?, seed?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named reservoir sampling journaled reservoir-added/reservoir-sampled/reservoir-status per name per run, seeded sample exact, agentts reservoir list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage ReservoirRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env RESERVOIR_WORKDIR="$SCRATCH/reservoir" "$BUN" "$HOSTSRC/tests/test-reservoir.ts"
section gossip 1 "gossip trap suite (PM sequence 2026-12-23k slice 3: gossip({name?, op, peer?, version?, value?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named peer state merge journaled gossip-merged/gossip-duplicate/gossip-status per name per run, version-wins exact, stale refused named, agentts gossip list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage GossipRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env GOSSIP_WORKDIR="$SCRATCH/gossip" "$BUN" "$HOSTSRC/tests/test-gossip.ts"
section anti-entropy 1 "anti-entropy trap suite (PM sequence 2026-12-23k slice 4: antiEntropy({name?, op, key?, version?, peer?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named digest compare and repair journaled anti-entropy-recorded/anti-entropy-compared/anti-entropy-repaired/anti-entropy-status per name per run, divergence exact, repair exact, agentts anti-entropy list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage AntiEntropyRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env ANTI_ENTROPY_WORKDIR="$SCRATCH/anti-entropy" "$BUN" "$HOSTSRC/tests/test-anti-entropy.ts"
section two-phase-commit 1 "two-phase-commit trap suite (PM sequence 2026-12-23k slice 5: twoPhaseCommit({name?, op, participant?, vote?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named two-phase commit decision journaled two-phase-commit-prepared/two-phase-commit-committed/two-phase-commit-aborted/two-phase-commit-status per name per run, decision exact, mixed decision refused named, agentts two-phase-commit list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage TwoPhaseCommitRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env TWO_PHASE_COMMIT_WORKDIR="$SCRATCH/two-phase-commit" "$BUN" "$HOSTSRC/tests/test-two-phase-commit.ts"
section log-replication 1 "log-replication trap suite (PM sequence 2026-12-23k slice 6: logReplication({name?, op, entry?, follower?, index?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named log append and replication journaled log-replication-appended/log-replication-replicated/log-replication-committed/log-replication-status per name per run, follower catch-up exact, gap refused named, agentts log-replication list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage LogReplicationRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env LOG_REPLICATION_WORKDIR="$SCRATCH/log-replication" "$BUN" "$HOSTSRC/tests/test-log-replication.ts"
section crdt-counter 1 "crdt-counter trap suite (PM sequence 2026-12-23k slice 7: crdtCounter({name?, op, replica?, amount?, counts?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named per-replica counter merge journaled crdt-counter-incremented/crdt-counter-merged/crdt-counter-status per name per run, merge exact, regression refused named, agentts crdt-counter list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage CrdtCounterRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env CRDT_COUNTER_WORKDIR="$SCRATCH/crdt-counter" "$BUN" "$HOSTSRC/tests/test-crdt-counter.ts"
section bulkhead 1 "bulkhead trap suite (PM sequence 2026-12-23l slice 1: bulkhead({name?, pool?, capacity?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named isolation pools, pool-full refusal named, pools independent journaled bulkhead-opened/bulkhead-acquired/bulkhead-released/bulkhead-status per name per run, exact, refused named, agentts bulkhead list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage BulkheadRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env BULKHEAD_WORKDIR="$SCRATCH/bulkhead" "$BUN" "$HOSTSRC/tests/test-bulkhead.ts"
section token-bucket 1 "token-bucket trap suite (PM sequence 2026-12-23l slice 2: tokenBucket({name?, capacity?, rate?, tokens?, ticks?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named refill/consume, over-consume refused named, time exact journaled token-bucket-opened/token-bucket-consumed/token-bucket-status per name per run, exact, refused named, agentts token-bucket list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage TokenBucketRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env TOKEN_BUCKET_WORKDIR="$SCRATCH/token-bucket" "$BUN" "$HOSTSRC/tests/test-token-bucket.ts"
section consistent-hash 1 "consistent-hash trap suite (PM sequence 2026-12-23l slice 3: consistentHash({name?, node?, key?, weight?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named ring add/remove/lookup, remap minimal exact journaled consistent-hash-added/consistent-hash-removed/consistent-hash-looked-up/consistent-hash-status per name per run, exact, refused named, agentts consistent-hash list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage ConsistentHashRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env CONSISTENT_HASH_WORKDIR="$SCRATCH/consistent-hash" "$BUN" "$HOSTSRC/tests/test-consistent-hash.ts"
section quorum-read 1 "quorum-read trap suite (PM sequence 2026-12-23l slice 4: quorumRead({name?, replica?, version?, data?, quorum?, minVersion?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named replica versions, quorum wins, stale quorum refused named journaled quorum-read-written/quorum-read-read/quorum-read-status per name per run, exact, refused named, agentts quorum-read list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage QuorumReadRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env QUORUM_READ_WORKDIR="$SCRATCH/quorum-read" "$BUN" "$HOSTSRC/tests/test-quorum-read.ts"
section shard-map 1 "shard-map trap suite (PM sequence 2026-12-23l slice 5: shardMap({name?, shard?, node?, nodes?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named shard assignment/rebalance, move plan exact, unassigned refused named journaled shard-map-assigned/shard-map-rebalanced/shard-map-status per name per run, exact, refused named, agentts shard-map list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage ShardMapRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env SHARD_MAP_WORKDIR="$SCRATCH/shard-map" "$BUN" "$HOSTSRC/tests/test-shard-map.ts"
section minhash 1 "minhash trap suite (PM sequence 2026-12-23l slice 6: minHash({name?, item?, signature?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named signature merge, similarity estimate bounded named journaled minhash-added/minhash-merged/minhash-estimated/minhash-status per name per run, exact, refused named, agentts minhash list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage MinHashRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env MINHASH_WORKDIR="$SCRATCH/minhash" "$BUN" "$HOSTSRC/tests/test-minhash.ts"
section t-digest 1 "t-digest trap suite (PM sequence 2026-12-23l slice 7: tDigest({name?, sample?, centroids?, permille?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named quantile sketch add/merge/quantile, error bounded named journaled t-digest-added/t-digest-merged/t-digest-quantile/t-digest-status per name per run, exact, refused named, agentts t-digest list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage TDigestRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env T_DIGEST_WORKDIR="$SCRATCH/t-digest" "$BUN" "$HOSTSRC/tests/test-t-digest.ts"
section ucb-bandit 1 "ucb-bandit trap suite (PM sequence 2026-12-23m slice 1: ucbBandit({name?, op, arm?, rewardMilli?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named arms pull/reward/choose, UCB1 score exact milli, unpulled arm first, unknown arm refused named journaled ucb-bandit-added/ucb-bandit-pulled/ucb-bandit-chosen/ucb-bandit-status per name per run, exact, refused named, agentts ucb-bandit list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage UcbBanditRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env UCB_BANDIT_WORKDIR="$SCRATCH/ucb-bandit" "$BUN" "$HOSTSRC/tests/test-ucb-bandit.ts"
section beam-search 1 "beam-search trap suite (PM sequence 2026-12-23m slice 2: beamSearch({name?, op, state?, score?, width?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named beam expand/prune, width bounded exact, duplicate state keeps best score journaled beam-search-expanded/beam-search-pruned/beam-search-status per name per run, exact, refused named, agentts beam-search list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage BeamSearchRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env BEAM_SEARCH_WORKDIR="$SCRATCH/beam-search" "$BUN" "$HOSTSRC/tests/test-beam-search.ts"
section union-find 1 "union-find trap suite (PM sequence 2026-12-23m slice 3: unionFind({name?, op, element?, other?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named disjoint sets union/find, union by rank and path compression exact, unknown element refused named journaled union-find-added/union-find-united/union-find-found/union-find-status per name per run, exact, refused named, agentts union-find list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage UnionFindRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env UNION_FIND_WORKDIR="$SCRATCH/union-find" "$BUN" "$HOSTSRC/tests/test-union-find.ts"
section inverted-index 1 "inverted-index trap suite (PM sequence 2026-12-23m slice 4: invertedIndex({name?, op, doc?, terms?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named postings add/search, AND-intersection exact, unknown term empty exact journaled inverted-index-added/inverted-index-searched/inverted-index-status per name per run, exact, refused named, agentts inverted-index list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage InvertedIndexRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env INVERTED_INDEX_WORKDIR="$SCRATCH/inverted-index" "$BUN" "$HOSTSRC/tests/test-inverted-index.ts"
section watermark 1 "watermark trap suite (PM sequence 2026-12-23m slice 5: watermark({name?, op, eventTime?, lateness?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named stream watermark observe/advance, monotonic exact, late event refused named journaled watermark-observed/watermark-advanced/watermark-held/watermark-status per name per run, exact, refused named, agentts watermark list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage WatermarkRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env WATERMARK_WORKDIR="$SCRATCH/watermark" "$BUN" "$HOSTSRC/tests/test-watermark.ts"
section mvcc 1 "mvcc trap suite (PM sequence 2026-12-23m slice 6: mvcc({name?, op, tx?, key?, data?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named versions begin/write/read/commit, snapshot isolation exact, write-write conflict refused named journaled mvcc-begun/mvcc-written/mvcc-read/mvcc-committed/mvcc-aborted/mvcc-status per name per run, exact, refused named, agentts mvcc list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage MvccRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env MVCC_WORKDIR="$SCRATCH/mvcc" "$BUN" "$HOSTSRC/tests/test-mvcc.ts"
section or-set 1 "or-set trap suite (PM sequence 2026-12-23m slice 7: orSet({name?, op, element?, replica?, entries?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named observed-remove set add/remove/merge, concurrent add wins exact, remove of unseen refused named journaled or-set-added/or-set-removed/or-set-merged/or-set-status per name per run, exact, refused named, agentts or-set list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage OrSetRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env OR_SET_WORKDIR="$SCRATCH/or-set" "$BUN" "$HOSTSRC/tests/test-or-set.ts"
section capability-attenuation 1 "capability-attenuation trap suite (PM sequence 2026-12-23n slice 1: capabilityAttenuation({name?, op, cap?, parent?, rights?, expiry?, depth?, right?, now?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named grant/attenuate/check/revoke, child rights a strict subset with expiry/depth bounds, widening or expired use refused named journaled capability-attenuation-granted/capability-attenuation-attenuated/capability-attenuation-checked/capability-attenuation-revoked/capability-attenuation-status per name per run, exact, refused named, agentts capability-attenuation list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage CapabilityAttenuationRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env CAPABILITY_ATTENUATION_WORKDIR="$SCRATCH/capability-attenuation" "$BUN" "$HOSTSRC/tests/test-capability-attenuation.ts"
section hash-chain-audit 1 "hash-chain-audit trap suite (PM sequence 2026-12-23n slice 2: hashChainAudit({name?, op, payload?, entries?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named append/verify/status, each record binds previous hash plus payload hash, tamper/gap/fork refused named journaled hash-chain-audit-appended/hash-chain-audit-verified/hash-chain-audit-status per name per run, exact, refused named, agentts hash-chain-audit list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage HashChainAuditRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env HASH_CHAIN_AUDIT_WORKDIR="$SCRATCH/hash-chain-audit" "$BUN" "$HOSTSRC/tests/test-hash-chain-audit.ts"
section policy-decision 1 "policy-decision trap suite (PM sequence 2026-12-23n slice 3: policyDecision({name?, op, rule?, effect?, action?, attr?, value?, obligations?, attrs?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named rule add/evaluate/status, deny-overrides with obligations exact, unknown attribute/action refused named journaled policy-decision-added/policy-decision-evaluated/policy-decision-status per name per run, exact, refused named, agentts policy-decision list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage PolicyDecisionRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env POLICY_DECISION_WORKDIR="$SCRATCH/policy-decision" "$BUN" "$HOSTSRC/tests/test-policy-decision.ts"
section edf-scheduler 1 "edf-scheduler trap suite (PM sequence 2026-12-23n slice 4: edfScheduler({name?, op, job?, deadline?, duration?, now?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named submit/complete/next/status, earliest-deadline-first with admission feasibility exact, infeasible/duplicate refused named journaled edf-scheduler-submitted/edf-scheduler-completed/edf-scheduler-next/edf-scheduler-status per name per run, exact, refused named, agentts edf-scheduler list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage EdfSchedulerRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env EDF_SCHEDULER_WORKDIR="$SCRATCH/edf-scheduler" "$BUN" "$HOSTSRC/tests/test-edf-scheduler.ts"
section weighted-fair-queue 1 "weighted-fair-queue trap suite (PM sequence 2026-12-23n slice 5: weightedFairQueue({name?, op, queue?, weight?, item?, size?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named enqueue/dequeue/status, virtual-finish ordering exact across weights, empty/unknown queue refused named journaled weighted-fair-queue-enqueued/weighted-fair-queue-dequeued/weighted-fair-queue-status per name per run, exact, refused named, agentts weighted-fair-queue list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage WeightedFairQueueRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env WEIGHTED_FAIR_QUEUE_WORKDIR="$SCRATCH/weighted-fair-queue" "$BUN" "$HOSTSRC/tests/test-weighted-fair-queue.ts"
section a-star-planner 1 "a-star-planner trap suite (PM sequence 2026-12-23n slice 6: aStarPlanner({name?, op, edges?, heuristic?, start?, goal?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named plan/status over bounded graph edges plus admissible heuristic values, optimal path/cost exact, unreachable/inadmissible refused named journaled a-star-planner-planned/a-star-planner-status per name per run, exact, refused named, agentts a-star-planner list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage AStarPlannerRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env A_STAR_PLANNER_WORKDIR="$SCRATCH/a-star-planner" "$BUN" "$HOSTSRC/tests/test-a-star-planner.ts"
section topological-plan 1 "topological-plan trap suite (PM sequence 2026-12-23n slice 7: topologicalPlan({name?, op, from?, to?, node?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-edge/plan/status, deterministic dependency order exact, cycle/self-edge/unknown refused named with cycle members journaled topological-plan-edge-added/topological-plan-planned/topological-plan-status per name per run, exact, refused named, agentts topological-plan list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage TopologicalPlanRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env TOPOLOGICAL_PLAN_WORKDIR="$SCRATCH/topological-plan" "$BUN" "$HOSTSRC/tests/test-topological-plan.ts"
section knapsack 1 "knapsack trap suite (PM sequence 2026-12-23o slice 1: knapsack({name?, op, item?, weight?, value?, capacity?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-item/select/status, exact 0/1 knapsack max-value subset under a hard capacity, duplicate/non-positive/over-bound refused named journaled knapsack-item-added/knapsack-selected/knapsack-status per name per run, exact, refused named, agentts knapsack list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage KnapsackRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env KNAPSACK_WORKDIR="$SCRATCH/knapsack" "$BUN" "$HOSTSRC/tests/test-knapsack.ts"
section stable-matching 1 "stable-matching trap suite (PM sequence 2026-12-23o slice 2: stableMatching({name?, op, agent?, receiver?, prefs?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named propose/rank/match/status, Gale-Shapley agent-to-task assignment exact with no blocking pair, incomplete/duplicate preference lists refused named journaled stable-matching-proposed/stable-matching-ranked/stable-matching-matched/stable-matching-status per name per run, exact, refused named, agentts stable-matching list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage StableMatchingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env STABLE_MATCHING_WORKDIR="$SCRATCH/stable-matching" "$BUN" "$HOSTSRC/tests/test-stable-matching.ts"
section aho-corasick 1 "aho-corasick trap suite (PM sequence 2026-12-23o slice 3: ahoCorasick({name?, op, pattern?, text?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-pattern/scan/status, multi-pattern guardrail scan reports every match with offsets exact including overlaps, duplicate/empty pattern refused named journaled aho-corasick-pattern-added/aho-corasick-scanned/aho-corasick-status per name per run, exact, refused named, agentts aho-corasick list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage AhoCorasickRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env AHO_CORASICK_WORKDIR="$SCRATCH/aho-corasick" "$BUN" "$HOSTSRC/tests/test-aho-corasick.ts"
section trie 1 "trie trap suite (PM sequence 2026-12-23o slice 4: trie({name?, op, term?, prefix?, limit?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named insert/complete/status, prefix completion over tool/command vocabulary exact in lexicographic order with bounded limit, empty prefix/term refused named journaled trie-inserted/trie-completed/trie-status per name per run, exact, refused named, agentts trie list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage TrieRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env TRIE_WORKDIR="$SCRATCH/trie" "$BUN" "$HOSTSRC/tests/test-trie.ts"
section viterbi 1 "viterbi trap suite (PM sequence 2026-12-23o slice 5: viterbi({name?, op, states?, symbols?, observations?, startScores?, transitionScores?, emissionScores?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named decode/status over bounded states/observations with milli log-scores, most-likely state path exact, unknown observation/ragged rows refused named journaled viterbi-decoded/viterbi-status per name per run, exact, refused named, agentts viterbi list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage ViterbiRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env VITERBI_WORKDIR="$SCRATCH/viterbi" "$BUN" "$HOSTSRC/tests/test-viterbi.ts"
section pagerank 1 "pagerank trap suite (PM sequence 2026-12-23o slice 6: pageRank({name?, op, from?, to?, node?, dampingMilli?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-edge/rank/status, damped iteration to exact milli ranks over a bounded graph, self-edge/unknown node refused named journaled pagerank-edge-added/pagerank-ranked/pagerank-status per name per run, exact, refused named, agentts pagerank list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage PageRankRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env PAGERANK_WORKDIR="$SCRATCH/pagerank" "$BUN" "$HOSTSRC/tests/test-pagerank.ts"
section singleflight 1 "singleflight trap suite (PM sequence 2026-12-23o slice 7: singleflight({name?, op, call?, caller?, result?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named begin/complete/status, concurrent identical calls coalesce to one leader with waiters named exact, duplicate leader/complete-without-begin refused named journaled singleflight-begun/singleflight-waiter-joined/singleflight-completed/singleflight-status per name per run, exact, refused named, agentts singleflight list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage SingleflightRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env SINGLEFLIGHT_WORKDIR="$SCRATCH/singleflight" "$BUN" "$HOSTSRC/tests/test-singleflight.ts"
section edit-distance 1 "edit-distance trap suite (PM sequence 2026-12-23p slice 1: editDistance({name?, op, term?, query?, limit?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-term/nearest/status, Levenshtein nearest vocabulary terms exact so a mistyped tool/command name is corrected not guessed, duplicate term/nearest-empty refused named journaled edit-distance-term-added/edit-distance-nearest/edit-distance-status per name per run, exact, refused named, agentts edit-distance list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage EditDistanceRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env EDIT_DISTANCE_WORKDIR="$SCRATCH/edit-distance" "$BUN" "$HOSTSRC/tests/test-edit-distance.ts"
section interval-scheduling 1 "interval-scheduling trap suite (PM sequence 2026-12-23p slice 2: intervalScheduling({name?, op, task?, start?, end?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-interval/select/status, greedy-by-finish maximum set of non-overlapping tasks exact so the most work packs into a window, duplicate task/start-not-before-end refused named journaled interval-scheduling-interval-added/interval-scheduling-selected/interval-scheduling-status per name per run, exact, refused named, agentts interval-scheduling list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage IntervalSchedulingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env INTERVAL_SCHEDULING_WORKDIR="$SCRATCH/interval-scheduling" "$BUN" "$HOSTSRC/tests/test-interval-scheduling.ts"
section huffman 1 "huffman trap suite (PM sequence 2026-12-23p slice 3: huffman({name?, op, symbol?, freq?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-symbol/build/status, optimal prefix codes over a bounded symbol/frequency table exact with deterministic tie-break, duplicate symbol/build-under-two refused named journaled huffman-symbol-added/huffman-built/huffman-status per name per run, exact, refused named, agentts huffman list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage HuffmanRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env HUFFMAN_WORKDIR="$SCRATCH/huffman" "$BUN" "$HOSTSRC/tests/test-huffman.ts"
section kruskal 1 "kruskal trap suite (PM sequence 2026-12-23p slice 4: kruskal({name?, op, from?, to?, weight?, node?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-edge/span/status, minimum spanning tree over a bounded weighted graph exact so every node connects at least total cost, self-edge/duplicate/disconnected refused named journaled kruskal-edge-added/kruskal-spanned/kruskal-status per name per run, exact, refused named, agentts kruskal list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage KruskalRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env KRUSKAL_WORKDIR="$SCRATCH/kruskal" "$BUN" "$HOSTSRC/tests/test-kruskal.ts"
section k-means 1 "k-means trap suite (PM sequence 2026-12-23p slice 5: kMeans({name?, op, point?, x?, y?, k?, iterations?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-point/cluster/status, deterministic Lloyd clustering over bounded milli-coordinate points exact so observations group reproducibly, duplicate point/k-over-count refused named journaled k-means-point-added/k-means-clustered/k-means-status per name per run, exact, refused named, agentts k-means list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage KMeansRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env K_MEANS_WORKDIR="$SCRATCH/k-means" "$BUN" "$HOSTSRC/tests/test-k-means.ts"
section naive-bayes 1 "naive-bayes trap suite (PM sequence 2026-12-23p slice 6: naiveBayes({name?, op, label?, features?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named train/classify/status, Laplace-smoothed milli log-scores over labeled feature examples exact so intent classifies from labeled history, duplicate example/classify-untrained refused named journaled naive-bayes-trained/naive-bayes-classified/naive-bayes-status per name per run, exact, refused named, agentts naive-bayes list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage NaiveBayesRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env NAIVE_BAYES_WORKDIR="$SCRATCH/naive-bayes" "$BUN" "$HOSTSRC/tests/test-naive-bayes.ts"
section kalman-filter 1 "kalman-filter trap suite (PM sequence 2026-12-23p slice 7: kalmanFilter({name?, op, estimate?, covariance?, measurement?, processNoise?, measurementNoise?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/update/status, scalar milli estimate/covariance tracking exact so a noisy metric is smoothed not chased, reconfigure/update-before-configure refused named journaled kalman-filter-configured/kalman-filter-updated/kalman-filter-status per name per run, exact, refused named, agentts kalman-filter list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage KalmanFilterRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env KALMAN_FILTER_WORKDIR="$SCRATCH/kalman-filter" "$BUN" "$HOSTSRC/tests/test-kalman-filter.ts"
section dijkstra 1 "dijkstra trap suite (PM sequence 2026-12-23q slice 1: dijkstra({name?, op, from?, to?, weight?, source?, target?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-edge/route/status, shortest directed path over a bounded weighted graph exact so every hop routes at least total cost, self-edge/duplicate/unknown/unreachable refused named journaled dijkstra-edge-added/dijkstra-routed/dijkstra-status per name per run, exact, refused named, agentts dijkstra list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage DijkstraRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env DIJKSTRA_WORKDIR="$SCRATCH/dijkstra" "$BUN" "$HOSTSRC/tests/test-dijkstra.ts"
section fenwick-tree 1 "fenwick-tree trap suite (PM sequence 2026-12-23q slice 2: fenwickTree({name?, op, size?, index?, delta?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/add/prefix/status, bounded point updates and prefix sums exact so running counters stay queryable without rescanning history, reconfigure/add-before-configure/index-out-of-range refused named journaled fenwick-tree-configured/fenwick-tree-added/fenwick-tree-prefixed/fenwick-tree-status per name per run, exact, refused named, agentts fenwick-tree list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage FenwickTreeRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env FENWICK_TREE_WORKDIR="$SCRATCH/fenwick-tree" "$BUN" "$HOSTSRC/tests/test-fenwick-tree.ts"
section kmp 1 "kmp trap suite (PM sequence 2026-12-23q slice 3: kmp({name?, op, pattern?, text?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/scan/status, Knuth-Morris-Pratt scan reports every pattern offset exact including overlaps so every occurrence is found in one pass, reconfigure/scan-before-configure/bad-charset refused named journaled kmp-configured/kmp-scanned/kmp-status per name per run, exact, refused named, agentts kmp list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage KmpRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env KMP_WORKDIR="$SCRATCH/kmp" "$BUN" "$HOSTSRC/tests/test-kmp.ts"
section lcs 1 "lcs trap suite (PM sequence 2026-12-23q slice 4: lcs({name?, op, first?, second?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/compute/status, longest common subsequence of two bounded strings exact with deterministic tie-break so two sequences diff by their shared spine, reconfigure/compute-before-configure/bad-charset refused named journaled lcs-configured/lcs-computed/lcs-status per name per run, exact, refused named, agentts lcs list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage LcsRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env LCS_WORKDIR="$SCRATCH/lcs" "$BUN" "$HOSTSRC/tests/test-lcs.ts"
section convex-hull 1 "convex-hull trap suite (PM sequence 2026-12-23q slice 5: convexHull({name?, op, point?, x?, y?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-point/hull/status, monotone-chain hull over bounded integer points exact so a point cloud is bounded by its extreme set, duplicate point/coordinates/hull-under-three refused named journaled convex-hull-point-added/convex-hull-hulled/convex-hull-status per name per run, exact, refused named, agentts convex-hull list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage ConvexHullRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env CONVEX_HULL_WORKDIR="$SCRATCH/convex-hull" "$BUN" "$HOSTSRC/tests/test-convex-hull.ts"
section matrix-chain 1 "matrix-chain trap suite (PM sequence 2026-12-23q slice 6: matrixChain({name?, op, matrix?, rows?, cols?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-matrix/optimize/status, optimal parenthesization cost over a bounded compatible chain exact so a transform chain runs at least total work, duplicate/incompatible/optimize-under-two refused named journaled matrix-chain-matrix-added/matrix-chain-optimized/matrix-chain-status per name per run, exact, refused named, agentts matrix-chain list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage MatrixChainRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env MATRIX_CHAIN_WORKDIR="$SCRATCH/matrix-chain" "$BUN" "$HOSTSRC/tests/test-matrix-chain.ts"
section bipartite-matching 1 "bipartite-matching trap suite (PM sequence 2026-12-23q slice 7: bipartiteMatching({name?, op, left?, right?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-edge/match/status, maximum bipartite matching exact so workers assign to tasks one-to-one at maximum coverage, duplicate edge/match-over-empty refused named journaled bipartite-matching-edge-added/bipartite-matching-matched/bipartite-matching-status per name per run, exact, refused named, agentts bipartite-matching list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage BipartiteMatchingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env BIPARTITE_MATCHING_WORKDIR="$SCRATCH/bipartite-matching" "$BUN" "$HOSTSRC/tests/test-bipartite-matching.ts"
section bellman-ford 1 "bellman-ford trap suite (PM sequence 2026-12-23r slice 1: bellmanFord({name?, op, from?, to?, weight?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-edge/route/status, shortest directed path with negative edges exact so hops that pay back still route at least total cost, negative-cycle/self-edge/duplicate/unknown/unreachable refused named, refused named journaled bellman-ford-edge-added/bellman-ford-routed/bellman-ford-status per name per run, exact, refused named, agentts bellman-ford list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage BellmanFordRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env BELLMAN_FORD_WORKDIR="$SCRATCH/bellman-ford" "$BUN" "$HOSTSRC/tests/test-bellman-ford.ts"
section segment-tree 1 "segment-tree trap suite (PM sequence 2026-12-23r slice 2: segmentTree({name?, op, size?, index?, value?, lo?, hi?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/update/range/status, bounded point updates and range sum/min/max exact so any window aggregate answers in log time instead of rescanning history, reconfigure/update-or-range-before-configure/out-of-bounds refused named, refused named journaled segment-tree-configured/segment-tree-updated/segment-tree-ranged/segment-tree-status per name per run, exact, refused named, agentts segment-tree list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage SegmentTreeRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env SEGMENT_TREE_WORKDIR="$SCRATCH/segment-tree" "$BUN" "$HOSTSRC/tests/test-segment-tree.ts"
section rabin-karp 1 "rabin-karp trap suite (PM sequence 2026-12-23r slice 3: rabinKarp({name?, op, pattern?, text?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/scan/status, rolling-hash scan reports every pattern offset exact including overlaps with hash collisions verified not reported so every occurrence is found with a rolling window, reconfigure/scan-before-configure/bad-charset refused named, refused named journaled rabin-karp-configured/rabin-karp-scanned/rabin-karp-status per name per run, exact, refused named, agentts rabin-karp list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage RabinKarpRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env RABIN_KARP_WORKDIR="$SCRATCH/rabin-karp" "$BUN" "$HOSTSRC/tests/test-rabin-karp.ts"
section suffix-array 1 "suffix-array trap suite (PM sequence 2026-12-23r slice 4: suffixArray({name?, op, text?, pattern?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/search/status, suffix array and LCP exact for a bounded string with substring occurrence offsets exact so a corpus is indexed once and every substring hit is found, reconfigure/search-before-configure/bad-charset refused named, refused named journaled suffix-array-configured/suffix-array-searched/suffix-array-status per name per run, exact, refused named, agentts suffix-array list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage SuffixArrayRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env SUFFIX_ARRAY_WORKDIR="$SCRATCH/suffix-array" "$BUN" "$HOSTSRC/tests/test-suffix-array.ts"
section tarjan-scc 1 "tarjan-scc trap suite (PM sequence 2026-12-23r slice 5: tarjanScc({name?, op, from?, to?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-edge/components/status, strongly connected components exact in deterministic order so mutually-reachable clusters in a dependency graph are found instead of guessed, self-edge/duplicate/components-over-empty refused named, refused named journaled tarjan-scc-edge-added/tarjan-scc-componented/tarjan-scc-status per name per run, exact, refused named, agentts tarjan-scc list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage TarjanSccRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env TARJAN_SCC_WORKDIR="$SCRATCH/tarjan-scc" "$BUN" "$HOSTSRC/tests/test-tarjan-scc.ts"
section max-flow 1 "max-flow trap suite (PM sequence 2026-12-23r slice 6: maxFlow({name?, op, from?, to?, capacity?, source?, sink?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-edge/flow/status, maximum source-sink flow exact deterministic (Edmonds-Karp) with min-cut capacity equal to flow so a pipeline saturates at its true bottleneck, self-edge/duplicate/unknown/same-source-sink refused named, refused named journaled max-flow-edge-added/max-flow-flowed/max-flow-status per name per run, exact, refused named, agentts max-flow list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage MaxFlowRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env MAX_FLOW_WORKDIR="$SCRATCH/max-flow" "$BUN" "$HOSTSRC/tests/test-max-flow.ts"
section assignment 1 "assignment trap suite (PM sequence 2026-12-23r slice 7: assignment({name?, op, worker?, task?, cost?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-cost/assign/status, minimum-cost perfect assignment exact deterministic (bounded exact DP over subsets) so workers assign to tasks at least total cost instead of greedy, duplicate-cell/assign-over-empty/incomplete-matrix refused named, refused named journaled assignment-cost-added/assignment-assigned/assignment-status per name per run, exact, refused named, agentts assignment list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage AssignmentRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env ASSIGNMENT_WORKDIR="$SCRATCH/assignment" "$BUN" "$HOSTSRC/tests/test-assignment.ts"
section floyd-warshall 1 "floyd-warshall trap suite (PM sequence 2026-12-23s slice 1: floydWarshall({name?, op, from?, to?, weight?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-edge/all-pairs/status, all-pairs shortest paths + next-hop exact deterministic so an agent plans multi-hop routing from any start instead of re-running single-source searches, negative cycle / self-edge / duplicate / unknown refused named, refused named journaled floyd-warshall-edge-added/floyd-warshall-all-pairs/floyd-warshall-status per name per run, exact, refused named, agentts floyd-warshall list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage FloydWarshallRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env FLOYD_WARSHALL_WORKDIR="$SCRATCH/floyd-warshall" "$BUN" "$HOSTSRC/tests/test-floyd-warshall.ts"
section welford 1 "welford trap suite (PM sequence 2026-12-23s slice 2: welford({name?, op, value?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named observe/stats/status, online count/mean/variance exact deterministic so an agent tracks metric drift in O(1) memory instead of storing every sample, non-finite / stats-over-empty refused named, refused named journaled welford-observed/welford-stats/welford-status per name per run, exact, refused named, agentts welford list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage WelfordRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env WELFORD_WORKDIR="$SCRATCH/welford" "$BUN" "$HOSTSRC/tests/test-welford.ts"
section linear-regression 1 "linear-regression trap suite (PM sequence 2026-12-23s slice 3: linearRegression({name?, op, x?, y?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-point/fit/predict/status, least-squares slope/intercept/R² exact deterministic so an agent forecasts trend/cost from observations instead of eyeballing, degenerate x-variance / predict-before-fit / duplicate point refused named, refused named journaled linear-regression-point-added/linear-regression-fitted/linear-regression-predicted/linear-regression-status per name per run, exact, refused named, agentts linear-regression list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage LinearRegressionRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env LINEAR_REGRESSION_WORKDIR="$SCRATCH/linear-regression" "$BUN" "$HOSTSRC/tests/test-linear-regression.ts"
section decision-tree 1 "decision-tree trap suite (PM sequence 2026-12-23s slice 4: decisionTree({name?, op, features?, label?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-example/train/classify/status, ID3 entropy split exact deterministic bounded depth so an agent learns an interpretable routing/classification rule from labelled cases, inconsistent labels / classify-before-train / unknown feature value refused named, refused named journaled decision-tree-example-added/decision-tree-trained/decision-tree-classified/decision-tree-status per name per run, exact, refused named, agentts decision-tree list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage DecisionTreeRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env DECISION_TREE_WORKDIR="$SCRATCH/decision-tree" "$BUN" "$HOSTSRC/tests/test-decision-tree.ts"
section min-cost-flow 1 "min-cost-flow trap suite (PM sequence 2026-12-23s slice 5: minCostFlow({name?, op, from?, to?, capacity?, cost?, source?, sink?, amount?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-edge/flow/status, minimum-cost flow of requested amount exact deterministic (successive shortest augmenting path) so an agent saturates a pipeline at least total cost, infeasible amount / self-edge / duplicate / unknown / same-source-sink refused named, refused named journaled min-cost-flow-edge-added/min-cost-flow-flowed/min-cost-flow-status per name per run, exact, refused named, agentts min-cost-flow list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage MinCostFlowRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env MIN_COST_FLOW_WORKDIR="$SCRATCH/min-cost-flow" "$BUN" "$HOSTSRC/tests/test-min-cost-flow.ts"
section longest-increasing-subsequence 1 "longest-increasing-subsequence trap suite (PM sequence 2026-12-23s slice 6: longestIncreasingSubsequence({name?, op, values?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/lis/status, LIS length + one exact deterministic subsequence (patience/tails with reconstruction) so an agent finds the longest improving run in a metric sequence, reconfigure / before-configure / empty refused named, refused named journaled longest-increasing-subsequence-configured/longest-increasing-subsequence-lis/longest-increasing-subsequence-status per name per run, exact, refused named, agentts longest-increasing-subsequence list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage LongestIncreasingSubsequenceRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env LONGEST_INCREASING_SUBSEQUENCE_WORKDIR="$SCRATCH/longest-increasing-subsequence" "$BUN" "$HOSTSRC/tests/test-longest-increasing-subsequence.ts"
section closest-pair 1 "closest-pair trap suite (PM sequence 2026-12-23s slice 7: closestPair({name?, op, id?, x?, y?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-point/closest/status, closest pair exact deterministic bounded points so an agent finds nearest duplicates/collisions in embedding/coordinate sets, duplicate point / closest-over-<2 refused named, refused named journaled closest-pair-point-added/closest-pair-closest/closest-pair-status per name per run, exact, refused named, agentts closest-pair list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage ClosestPairRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env CLOSEST_PAIR_WORKDIR="$SCRATCH/closest-pair" "$BUN" "$HOSTSRC/tests/test-closest-pair.ts"
section traveling-salesman 1 "traveling-salesman trap suite (PM sequence 2026-12-23t slice 1: travelingSalesman({name?, op, cities?, distances?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/tour/status, exact optimal tour (bounded permutation search, lexicographic tie-break) so an agent routes visits at provably least total distance instead of greedy nearest-neighbour, reconfigure / tour-before-configure / asymmetric distances / duplicate city refused named, refused named journaled traveling-salesman-configured/traveling-salesman-tour/traveling-salesman-status per name per run, exact, refused named, agentts traveling-salesman list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage TravelingSalesmanRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env TRAVELING_SALESMAN_WORKDIR="$SCRATCH/traveling-salesman" "$BUN" "$HOSTSRC/tests/test-traveling-salesman.ts"
section k-nearest-neighbors 1 "k-nearest-neighbors trap suite (PM sequence 2026-12-23t slice 2: kNearestNeighbors({name?, op, id?, label?, x?, y?, k?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-example/classify/status, exact k-NN vote with deterministic neighbour order so an agent classifies a case from labelled precedents instead of guessing, duplicate id / classify-over-empty / k-exceeds-examples refused named, refused named journaled k-nearest-neighbors-example-added/k-nearest-neighbors-classified/k-nearest-neighbors-status per name per run, exact, refused named, agentts k-nearest-neighbors list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage KNearestNeighborsRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env K_NEAREST_NEIGHBORS_WORKDIR="$SCRATCH/k-nearest-neighbors" "$BUN" "$HOSTSRC/tests/test-k-nearest-neighbors.ts"
section dbscan 1 "dbscan trap suite (PM sequence 2026-12-23t slice 3: dbscan({name?, op, id?, x?, y?, eps?, minPts?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-point/cluster/status, density clustering exact deterministic bounded points so an agent finds dense groups and noise in coordinate/embedding sets instead of eyeballing, duplicate point / cluster-over-empty / bad eps/minPts refused named, refused named journaled dbscan-point-added/dbscan-clustered/dbscan-status per name per run, exact, refused named, agentts dbscan list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage DbscanRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env DBSCAN_WORKDIR="$SCRATCH/dbscan" "$BUN" "$HOSTSRC/tests/test-dbscan.ts"
section exponential-smoothing 1 "exponential-smoothing trap suite (PM sequence 2026-12-23t slice 4: exponentialSmoothing({name?, op, value?, alpha?, horizon?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named observe/forecast/status, single exponential smoothing level+flat forecast exact deterministic so an agent forecasts a metric next values with recency weighting instead of a flat average, forecast-over-empty / bad alpha/horizon refused named, refused named journaled exponential-smoothing-observed/exponential-smoothing-forecast/exponential-smoothing-status per name per run, exact, refused named, agentts exponential-smoothing list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage ExponentialSmoothingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env EXPONENTIAL_SMOOTHING_WORKDIR="$SCRATCH/exponential-smoothing" "$BUN" "$HOSTSRC/tests/test-exponential-smoothing.ts"
section markov-chain 1 "markov-chain trap suite (PM sequence 2026-12-23t slice 5: markovChain({name?, op, from?, to?, count?, state?, steps?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-transition/predict/status, n-step state distribution exact deterministic so an agent predicts where a stateful process lands instead of assuming it stays put, duplicate transition / unknown state / predict-over-empty refused named, refused named journaled markov-chain-transition-added/markov-chain-predicted/markov-chain-status per name per run, exact, refused named, agentts markov-chain list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage MarkovChainRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env MARKOV_CHAIN_WORKDIR="$SCRATCH/markov-chain" "$BUN" "$HOSTSRC/tests/test-markov-chain.ts"
section gradient-descent 1 "gradient-descent trap suite (PM sequence 2026-12-23t slice 6: gradientDescent({name?, op, a?, b?, c?, x0?, lr?, steps?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/minimize/status, bounded gradient descent on a convex quadratic exact deterministic so an agent tunes a parameter to its optimum instead of trial-and-error, unstable learning rate / non-convex / minimize-before-configure / reconfigure refused named, refused named journaled gradient-descent-configured/gradient-descent-minimized/gradient-descent-status per name per run, exact, refused named, agentts gradient-descent list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage GradientDescentRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env GRADIENT_DESCENT_WORKDIR="$SCRATCH/gradient-descent" "$BUN" "$HOSTSRC/tests/test-gradient-descent.ts"
section graph-coloring 1 "graph-coloring trap suite (PM sequence 2026-12-23t slice 7: graphColoring({name?, op, from?, to?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-edge/color/status, exact chromatic number + coloring (bounded backtracking) so an agent assigns conflict-free slots/channels with provably fewest resources, self-edge / duplicate edge / color-over-empty refused named, refused named journaled graph-coloring-edge-added/graph-coloring-colored/graph-coloring-status per name per run, exact, refused named, agentts graph-coloring list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage GraphColoringRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env GRAPH_COLORING_WORKDIR="$SCRATCH/graph-coloring" "$BUN" "$HOSTSRC/tests/test-graph-coloring.ts"
section perceptron 1 "perceptron trap suite (PM sequence 2026-12-23u slice 1: perceptron({name?, op, id?, label?, x?, y?, epochs?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-example/train/classify/status, exact deterministic perceptron (bounded epochs, fixed order) so an agent learns a linear separator from labelled cases, inconsistent/non-separable within epoch bound / classify-before-train / duplicate id refused named, refused named journaled perceptron-example-added/perceptron-trained/perceptron-classified/perceptron-status per name per run, exact, refused named, agentts perceptron list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage PerceptronRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env PERCEPTRON_WORKDIR="$SCRATCH/perceptron" "$BUN" "$HOSTSRC/tests/test-perceptron.ts"
section logistic-regression 1 "logistic-regression trap suite (PM sequence 2026-12-23u slice 2: logisticRegression({name?, op, id?, label?, x?, y?, lr?, epochs?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-example/train/predict/status, bounded deterministic gradient descent on log-loss so an agent gets calibrated probabilities instead of hard guesses, predict-before-train / duplicate id / bad learning-rate/epochs refused named, refused named journaled logistic-regression-example-added/logistic-regression-trained/logistic-regression-predicted/logistic-regression-status per name per run, exact, refused named, agentts logistic-regression list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage LogisticRegressionRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env LOGISTIC_REGRESSION_WORKDIR="$SCRATCH/logistic-regression" "$BUN" "$HOSTSRC/tests/test-logistic-regression.ts"
section principal-component 1 "principal-component trap suite (PM sequence 2026-12-23u slice 3: principalComponent({name?, op, id?, x?, y?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-point/compute/status, exact covariance + power-iteration first component (deterministic sign convention) so an agent reduces embedding dimensions along max variance, compute-over-<2 / duplicate point / zero-variance refused named, refused named journaled principal-component-point-added/principal-component-computed/principal-component-status per name per run, exact, refused named, agentts principal-component list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage PrincipalComponentRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env PRINCIPAL_COMPONENT_WORKDIR="$SCRATCH/principal-component" "$BUN" "$HOSTSRC/tests/test-principal-component.ts"
section dynamic-time-warping 1 "dynamic-time-warping trap suite (PM sequence 2026-12-23u slice 4: dynamicTimeWarping({name?, op, a?, b?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/distance/status, exact DTW distance + alignment cost so an agent compares time series with phase shifts instead of naive point-wise distance, reconfigure / distance-before-configure / empty series refused named, refused named journaled dynamic-time-warping-configured/dynamic-time-warping-computed/dynamic-time-warping-status per name per run, exact, refused named, agentts dynamic-time-warping list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage DynamicTimeWarpingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env DYNAMIC_TIME_WARPING_WORKDIR="$SCRATCH/dynamic-time-warping" "$BUN" "$HOSTSRC/tests/test-dynamic-time-warping.ts"
section monte-carlo 1 "monte-carlo trap suite (PM sequence 2026-12-23u slice 5: monteCarlo({name?, op, seed?, samples?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/estimate/status, seeded deterministic Monte Carlo estimate with exact reproducible value so an agent estimates intractable quantities reproducibly, reconfigure / estimate-before-configure / bad sample count refused named, refused named journaled monte-carlo-configured/monte-carlo-estimated/monte-carlo-status per name per run, exact, refused named, agentts monte-carlo list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage MonteCarloRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env MONTE_CARLO_WORKDIR="$SCRATCH/monte-carlo" "$BUN" "$HOSTSRC/tests/test-monte-carlo.ts"
section simulated-annealing 1 "simulated-annealing trap suite (PM sequence 2026-12-23u slice 6: simulatedAnnealing({name?, op, seed?, start?, t0?, t1?, steps?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/optimize/status, seeded deterministic annealing on a bounded discrete objective so an agent escapes local optima reproducibly, reconfigure / optimize-before-configure / bad temperature schedule refused named, refused named journaled simulated-annealing-configured/simulated-annealing-optimized/simulated-annealing-status per name per run, exact, refused named, agentts simulated-annealing list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage SimulatedAnnealingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env SIMULATED_ANNEALING_WORKDIR="$SCRATCH/simulated-annealing" "$BUN" "$HOSTSRC/tests/test-simulated-annealing.ts"
section prim-mst 1 "prim-mst trap suite (PM sequence 2026-12-23u slice 7: primMst({name?, op, from?, to?, weight?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-edge/tree/status, exact minimum spanning tree (Prim, deterministic tie-break) so an agent connects all nodes at least total cost, self-edge / duplicate edge / disconnected graph refused named, refused named journaled prim-mst-edge-added/prim-mst-spanned/prim-mst-status per name per run, exact, refused named, agentts prim-mst list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage PrimMstRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env PRIM_MST_WORKDIR="$SCRATCH/prim-mst" "$BUN" "$HOSTSRC/tests/test-prim-mst.ts"
section random-forest 1 "random-forest trap suite (PM sequence 2026-12-23v slice 1: randomForest({name?, op, id?, label?, x?, y?, seed?, trees?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-example/train/classify/status, seeded deterministic bootstrap ensemble of bounded decision stumps so an agent gets robust classification with vote share, classify-before-train / duplicate id / bad tree count refused named, refused named journaled random-forest-example-added/random-forest-trained/random-forest-classified/random-forest-status per name per run, exact, refused named, agentts random-forest list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage RandomForestRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env RANDOM_FOREST_WORKDIR="$SCRATCH/random-forest" "$BUN" "$HOSTSRC/tests/test-random-forest.ts"
section support-vector 1 "support-vector trap suite (PM sequence 2026-12-23v slice 2: supportVector({name?, op, id?, label?, x?, y?, epochs?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-example/train/classify/status, bounded deterministic margin classifier (fixed-order subgradient, exact scaled weights) so an agent separates cases with maximum-margin robustness, classify-before-train / duplicate id / non-separable refused named, refused named journaled support-vector-example-added/support-vector-trained/support-vector-classified/support-vector-status per name per run, exact, refused named, agentts support-vector list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage SupportVectorRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env SUPPORT_VECTOR_WORKDIR="$SCRATCH/support-vector" "$BUN" "$HOSTSRC/tests/test-support-vector.ts"
section adaboost 1 "adaboost trap suite (PM sequence 2026-12-23v slice 3: adaboost({name?, op, id?, label?, x?, y?, rounds?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-example/train/classify/status, deterministic weighted-stump boosting with exact alphas/weights so an agent turns weak heuristics into a strong classifier, classify-before-train / duplicate id / perfect-or-random stump refused named, refused named journaled adaboost-example-added/adaboost-trained/adaboost-classified/adaboost-status per name per run, exact, refused named, agentts adaboost list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage AdaboostRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env ADABOOST_WORKDIR="$SCRATCH/adaboost" "$BUN" "$HOSTSRC/tests/test-adaboost.ts"
section hidden-markov 1 "hidden-markov trap suite (PM sequence 2026-12-23v slice 4: hiddenMarkov({name?, op, states?, symbols?, start?, trans?, emit?, sequence?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/decode/status, exact Viterbi decode over bounded states/observations so an agent infers the likeliest hidden regime sequence from noisy signals, reconfigure / decode-before-configure / unknown observation refused named, refused named journaled hidden-markov-configured/hidden-markov-decoded/hidden-markov-status per name per run, exact, refused named, agentts hidden-markov list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage HiddenMarkovRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env HIDDEN_MARKOV_WORKDIR="$SCRATCH/hidden-markov" "$BUN" "$HOSTSRC/tests/test-hidden-markov.ts"
section q-learning 1 "q-learning trap suite (PM sequence 2026-12-23v slice 5: qLearning({name?, op, states?, actions?, alpha?, gamma?, state?, action?, reward?, nextState?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/update/policy/status, bounded deterministic tabular Q-learning with exact scaled Q values so an agent learns which action pays in each state, update-before-configure / unknown state-action / bad alpha-gamma refused named, refused named journaled q-learning-configured/q-learning-updated/q-learning-policy/q-learning-status per name per run, exact, refused named, agentts q-learning list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage QLearningRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env Q_LEARNING_WORKDIR="$SCRATCH/q-learning" "$BUN" "$HOSTSRC/tests/test-q-learning.ts"
section thompson-sampling 1 "thompson-sampling trap suite (PM sequence 2026-12-23v slice 6: thompsonSampling({name?, op, arm?, outcome?, seed?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-arm/record/sample/status, seeded deterministic Beta-posterior sampling so an agent balances explore/exploit with reproducible choices, sample-before-arms / duplicate arm / unknown arm refused named, refused named journaled thompson-sampling-arm-added/thompson-sampling-recorded/thompson-sampling-sampled/thompson-sampling-status per name per run, exact, refused named, agentts thompson-sampling list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage ThompsonSamplingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env THOMPSON_SAMPLING_WORKDIR="$SCRATCH/thompson-sampling" "$BUN" "$HOSTSRC/tests/test-thompson-sampling.ts"
section fourier-transform 1 "fourier-transform trap suite (PM sequence 2026-12-23v slice 7: fourierTransform({name?, op, series?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/transform/status, exact bounded DFT magnitude/phase (scaled integers) so an agent finds dominant periodicities in a metric series, reconfigure / transform-before-configure / empty series refused named, refused named journaled fourier-transform-configured/fourier-transform-transformed/fourier-transform-status per name per run, exact, refused named, agentts fourier-transform list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage FourierTransformRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env FOURIER_TRANSFORM_WORKDIR="$SCRATCH/fourier-transform" "$BUN" "$HOSTSRC/tests/test-fourier-transform.ts"
section genetic-algorithm 1 "genetic-algorithm trap suite (PM sequence 2026-12-23w slice 1: geneticAlgorithm({name?, op, seed?, population?, generations?, weights?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/evolve/status, seeded deterministic evolution (elite + top-half crossover/mutation, exact fitness) over a bounded weighted-bit objective so an agent searches a combinatorial config space reproducibly instead of random trial, reconfigure / evolve-before-configure / bad population-generations-weights refused named, refused named journaled genetic-algorithm-configured/genetic-algorithm-evolved/genetic-algorithm-status per name per run, exact, refused named, agentts genetic-algorithm list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage GeneticAlgorithmRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env GENETIC_ALGORITHM_WORKDIR="$SCRATCH/genetic-algorithm" "$BUN" "$HOSTSRC/tests/test-genetic-algorithm.ts"
section alpha-beta-search 1 "alpha-beta-search trap suite (PM sequence 2026-12-23w slice 2: alphaBetaSearch({name?, op, depth?, values?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/search/status, exact minimax with alpha-beta pruning over a bounded binary game tree (value, best first move, leaves visited) so an agent plans against an adversary without expanding pruned branches, reconfigure / search-before-configure / leaves-not-2^depth refused named, refused named journaled alpha-beta-search-configured/alpha-beta-search-searched/alpha-beta-search-status per name per run, exact, refused named, agentts alpha-beta-search list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage AlphaBetaSearchRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env ALPHA_BETA_SEARCH_WORKDIR="$SCRATCH/alpha-beta-search" "$BUN" "$HOSTSRC/tests/test-alpha-beta-search.ts"
section autocorrelation 1 "autocorrelation trap suite (PM sequence 2026-12-23w slice 3: autocorrelation({name?, op, series?, maxLag?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/compute/status, exact normalized autocorrelation per lag (scaled integers) + dominant lag so an agent finds the true repeat period of a metric series, reconfigure / compute-before-configure / constant-series / bad max-lag refused named, refused named journaled autocorrelation-configured/autocorrelation-computed/autocorrelation-status per name per run, exact, refused named, agentts autocorrelation list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage AutocorrelationRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env AUTOCORRELATION_WORKDIR="$SCRATCH/autocorrelation" "$BUN" "$HOSTSRC/tests/test-autocorrelation.ts"
section ridge-regression 1 "ridge-regression trap suite (PM sequence 2026-12-23w slice 4: ridgeRegression({name?, op, id?, x?, y?, lambda?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-example/train/predict/status, closed-form L2-regularized linear fit (exact scaled slope/intercept) so an agent gets a stable predictor from few noisy points instead of an overfit line, predict-before-train / duplicate id / singular-or-bad-lambda refused named, refused named journaled ridge-regression-example-added/ridge-regression-trained/ridge-regression-predicted/ridge-regression-status per name per run, exact, refused named, agentts ridge-regression list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage RidgeRegressionRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env RIDGE_REGRESSION_WORKDIR="$SCRATCH/ridge-regression" "$BUN" "$HOSTSRC/tests/test-ridge-regression.ts"
section set-cover 1 "set-cover trap suite (PM sequence 2026-12-23w slice 5: setCover({name?, op, id?, elements?, universe?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-set/cover/status, exact minimum set cover (bounded subsets, lex tie-break) so an agent picks the fewest tools/capabilities covering a requirement set, cover-over-empty / duplicate set / uncoverable refused named, refused named journaled set-cover-set-added/set-cover-covered/set-cover-status per name per run, exact, refused named, agentts set-cover list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage SetCoverRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env SET_COVER_WORKDIR="$SCRATCH/set-cover" "$BUN" "$HOSTSRC/tests/test-set-cover.ts"
section articulation-points 1 "articulation-points trap suite (PM sequence 2026-12-23w slice 6: articulationPoints({name?, op, from?, to?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-edge/compute/status, exact DFS lowlink articulation points so an agent finds single points of failure in a dependency graph before relying on it, self-edge / duplicate edge / compute-over-empty refused named, refused named journaled articulation-points-edge-added/articulation-points-computed/articulation-points-status per name per run, exact, refused named, agentts articulation-points list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage ArticulationPointsRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env ARTICULATION_POINTS_WORKDIR="$SCRATCH/articulation-points" "$BUN" "$HOSTSRC/tests/test-articulation-points.ts"
section roc-auc 1 "roc-auc trap suite (PM sequence 2026-12-23w slice 7: rocAuc({name?, op, id?, label?, score?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-example/compute/status, exact Mann-Whitney ROC AUC (ties half, scaled integer) so an agent judges classifier ranking quality instead of raw accuracy, compute-over-empty / single-class / duplicate id / bad label-score refused named, refused named journaled roc-auc-example-added/roc-auc-computed/roc-auc-status per name per run, exact, refused named, agentts roc-auc list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage RocAucRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env ROC_AUC_WORKDIR="$SCRATCH/roc-auc" "$BUN" "$HOSTSRC/tests/test-roc-auc.ts"
section cross-validation 1 "cross-validation trap suite (PM sequence 2026-12-23x slice 1: crossValidation({name?, op, id?, value?, folds?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-example/evaluate/status, exact deterministic k-fold mean squared error (scaled integer, fold = index mod k, train-mean predictor) so an agent estimates generalization honestly instead of trusting training fit, evaluate-over-empty / duplicate id / bad folds refused named, refused named journaled cross-validation-example-added/cross-validation-evaluated/cross-validation-status per name per run, exact, refused named, agentts cross-validation list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage CrossValidationRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env CROSS_VALIDATION_WORKDIR="$SCRATCH/cross-validation" "$BUN" "$HOSTSRC/tests/test-cross-validation.ts"
section confusion-matrix 1 "confusion-matrix trap suite (PM sequence 2026-12-23x slice 2: confusionMatrix({name?, op, id?, actual?, predicted?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named add-example/compute/status, exact TP/FP/TN/FN + precision/recall/F1 (scaled integers) so an agent sees which error class dominates instead of one accuracy number, compute-over-empty / duplicate id / bad label refused named, refused named journaled confusion-matrix-example-added/confusion-matrix-computed/confusion-matrix-status per name per run, exact, refused named, agentts confusion-matrix list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage ConfusionMatrixRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env CONFUSION_MATRIX_WORKDIR="$SCRATCH/confusion-matrix" "$BUN" "$HOSTSRC/tests/test-confusion-matrix.ts"
section boyer-moore-majority 1 "boyer-moore-majority trap suite (PM sequence 2026-12-23x slice 3: boyerMooreMajority({name?, op, votes?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/compute/status, exact majority vote (candidate + verification count, strict > n/2) so an agent finds consensus among many sampled answers in O(1) memory, reconfigure / compute-before-configure / empty votes refused named, refused named journaled boyer-moore-majority-configured/boyer-moore-majority-computed/boyer-moore-majority-status per name per run, exact, refused named, agentts boyer-moore-majority list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage BoyerMooreMajorityRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env BOYER_MOORE_MAJORITY_WORKDIR="$SCRATCH/boyer-moore-majority" "$BUN" "$HOSTSRC/tests/test-boyer-moore-majority.ts"
section max-subarray 1 "max-subarray trap suite (PM sequence 2026-12-23x slice 4: maxSubarray({name?, op, series?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/compute/status, exact Kadane maximum subarray (sum + start/end indices, earliest tie-break) so an agent finds the best contiguous window in a metric series, reconfigure / compute-before-configure / empty series refused named, refused named journaled max-subarray-configured/max-subarray-computed/max-subarray-status per name per run, exact, refused named, agentts max-subarray list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage MaxSubarrayRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env MAX_SUBARRAY_WORKDIR="$SCRATCH/max-subarray" "$BUN" "$HOSTSRC/tests/test-max-subarray.ts"
section manacher-palindrome 1 "manacher-palindrome trap suite (PM sequence 2026-12-23x slice 5: manacherPalindrome({name?, op, text?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/compute/status, exact longest palindromic substring (Manacher radii, earliest tie-break) so an agent finds mirrored structure in text/sequences in linear time, reconfigure / compute-before-configure / empty text refused named, refused named journaled manacher-palindrome-configured/manacher-palindrome-computed/manacher-palindrome-status per name per run, exact, refused named, agentts manacher-palindrome list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage ManacherPalindromeRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env MANACHER_PALINDROME_WORKDIR="$SCRATCH/manacher-palindrome" "$BUN" "$HOSTSRC/tests/test-manacher-palindrome.ts"
section range-minimum-query 1 "range-minimum-query trap suite (PM sequence 2026-12-23x slice 6: rangeMinimumQuery({name?, op, series?, lo?, hi?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact sparse-table RMQ (value + earliest index) so an agent answers many window-minimum queries over a metric series in O(1), reconfigure / query-before-configure / bad range refused named, refused named journaled range-minimum-query-configured/range-minimum-query-queried/range-minimum-query-status per name per run, exact, refused named, agentts range-minimum-query list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage RangeMinimumQueryRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env RANGE_MINIMUM_QUERY_WORKDIR="$SCRATCH/range-minimum-query" "$BUN" "$HOSTSRC/tests/test-range-minimum-query.ts"
section linear-programming 1 "linear-programming trap suite (PM sequence 2026-12-23x slice 7: linearProgramming({name?, op, cx?, cy?, constraints?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/solve/status, exact bounded 2-variable LP optimum over constraint vertices (scaled integers, infeasible/unbounded refused named) so an agent allocates two scarce resources optimally instead of guessing, reconfigure / solve-before-configure / bad constraint refused named, refused named journaled linear-programming-configured/linear-programming-solved/linear-programming-status per name per run, exact, refused named, agentts linear-programming list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage LinearProgrammingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env LINEAR_PROGRAMMING_WORKDIR="$SCRATCH/linear-programming" "$BUN" "$HOSTSRC/tests/test-linear-programming.ts"
section binary-heap 1 "binary-heap trap suite (PM sequence 2026-12-23y slice 1: binaryHeap({name?, op, values?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/extract/status, exact min-heap extraction order (value + earliest-index tie-break, heap invariant journaled) so an agent drains a priority frontier deterministically instead of re-sorting, reconfigure / extract-before-configure / empty heap refused named, refused named journaled binary-heap-configured/binary-heap-extracted/binary-heap-status per name per run, exact, refused named, agentts binary-heap list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage BinaryHeapRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env BINARY_HEAP_WORKDIR="$SCRATCH/binary-heap" "$BUN" "$HOSTSRC/tests/test-binary-heap.ts"
section skip-list 1 "skip-list trap suite (PM sequence 2026-12-23y slice 2: skipList({name?, op, keys?, key?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/search/status, exact deterministic-level skip-list search (found value or named absent, levels derived from key hash) so an agent gets ordered lookup with predictable structure instead of linear scans, reconfigure / search-before-configure / duplicate key refused named, refused named journaled skip-list-configured/skip-list-searched/skip-list-status per name per run, exact, refused named, agentts skip-list list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage SkipListRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env SKIP_LIST_WORKDIR="$SCRATCH/skip-list" "$BUN" "$HOSTSRC/tests/test-skip-list.ts"
section treap 1 "treap trap suite (PM sequence 2026-12-23y slice 3: treap({name?, op, keys?, key?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/search/status, exact deterministic-priority treap (BST order + heap priority, inorder exact) so an agent keeps an ordered set balanced without a database, reconfigure / search-before-configure / duplicate key refused named, refused named journaled treap-configured/treap-searched/treap-status per name per run, exact, refused named, agentts treap list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage TreapRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env TREAP_WORKDIR="$SCRATCH/treap" "$BUN" "$HOSTSRC/tests/test-treap.ts"
section binary-lifting-lca 1 "binary-lifting-lca trap suite (PM sequence 2026-12-23y slice 4: binaryLiftingLca({name?, op, parents?, a?, b?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact lowest-common-ancestor via binary lifting (depth + ancestor table) so an agent answers hierarchy/lineage questions in log time instead of walking parents, reconfigure / query-before-configure / unknown node refused named, refused named journaled binary-lifting-lca-configured/binary-lifting-lca-queried/binary-lifting-lca-status per name per run, exact, refused named, agentts binary-lifting-lca list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage BinaryLiftingLcaRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env BINARY_LIFTING_LCA_WORKDIR="$SCRATCH/binary-lifting-lca" "$BUN" "$HOSTSRC/tests/test-binary-lifting-lca.ts"
section eulerian-path 1 "eulerian-path trap suite (PM sequence 2026-12-23y slice 5: eulerianPath({name?, op, edges?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/compute/status, exact Eulerian trail (Hierholzer, deterministic edge order, disconnected/odd-degree refused named) so an agent routes one pass over every edge instead of backtracking blindly, reconfigure / compute-before-configure / no-trail refused named, refused named journaled eulerian-path-configured/eulerian-path-computed/eulerian-path-status per name per run, exact, refused named, agentts eulerian-path list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage EulerianPathRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env EULERIAN_PATH_WORKDIR="$SCRATCH/eulerian-path" "$BUN" "$HOSTSRC/tests/test-eulerian-path.ts"
section bridges 1 "bridges trap suite (PM sequence 2026-12-23y slice 6: bridges({name?, op, edges?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/compute/status, exact bridge edges via DFS lowlink (sorted edge list) so an agent finds single points of failure in a dependency graph before cutting them, reconfigure / compute-before-configure / self-loop refused named, refused named journaled bridges-configured/bridges-computed/bridges-status per name per run, exact, refused named, agentts bridges list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage BridgesRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env BRIDGES_WORKDIR="$SCRATCH/bridges" "$BUN" "$HOSTSRC/tests/test-bridges.ts"
section chinese-remainder 1 "chinese-remainder trap suite (PM sequence 2026-12-23y slice 7: chineseRemainder({name?, op, residues?, moduli?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/solve/status, exact CRT solution (smallest non-negative x + combined modulus, non-coprime moduli refused named) so an agent reconciles periodic schedules/congruences instead of brute force, reconfigure / solve-before-configure / bad modulus refused named, refused named journaled chinese-remainder-configured/chinese-remainder-solved/chinese-remainder-status per name per run, exact, refused named, agentts chinese-remainder list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage ChineseRemainderRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env CHINESE_REMAINDER_WORKDIR="$SCRATCH/chinese-remainder" "$BUN" "$HOSTSRC/tests/test-chinese-remainder.ts"
section miller-rabin 1 "miller-rabin trap suite (PM sequence 2026-12-23z slice 1: millerRabin({name?, op, candidates?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/compute/status, exact deterministic primality verdicts for configured candidates (strong pseudoprimes 561/2047 caught composite, primes named) so an agent validates prime parameters instead of trusting probable-prime guesses, reconfigure / compute-before-configure / bad candidate refused named, refused named journaled miller-rabin-configured/miller-rabin-computed/miller-rabin-status per name per run, exact, refused named, agentts miller-rabin list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage MillerRabinRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env MILLER_RABIN_WORKDIR="$SCRATCH/miller-rabin" "$BUN" "$HOSTSRC/tests/test-miller-rabin.ts"
section extended-euclid 1 "extended-euclid trap suite (PM sequence 2026-12-23z slice 2: extendedEuclid({name?, op, a?, b?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/solve/status, exact gcd + Bezout coefficients (a*x+b*y=gcd identity journaled) so an agent gets modular arithmetic foundations exact, reconfigure / solve-before-configure / zero input refused named, refused named journaled extended-euclid-configured/extended-euclid-solved/extended-euclid-status per name per run, exact, refused named, agentts extended-euclid list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage ExtendedEuclidRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env EXTENDED_EUCLID_WORKDIR="$SCRATCH/extended-euclid" "$BUN" "$HOSTSRC/tests/test-extended-euclid.ts"
section modular-inverse 1 "modular-inverse trap suite (PM sequence 2026-12-23z slice 3: modularInverse({name?, op, a?, modulus?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/solve/status, exact inverse of a mod m when coprime (a*inv mod m = 1 journaled), non-coprime refused named, reconfigure / solve-before-configure refused named, refused named journaled modular-inverse-configured/modular-inverse-solved/modular-inverse-status per name per run, exact, refused named, agentts modular-inverse list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage ModularInverseRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env MODULAR_INVERSE_WORKDIR="$SCRATCH/modular-inverse" "$BUN" "$HOSTSRC/tests/test-modular-inverse.ts"
section sieve 1 "sieve trap suite (PM sequence 2026-12-23z slice 4: sieve({name?, op, limit?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/compute/status, exact prime list/count/sum up to configured limit (Sieve of Eratosthenes) so an agent enumerates primes deterministically, reconfigure / compute-before-configure / bad limit refused named, refused named journaled sieve-configured/sieve-computed/sieve-status per name per run, exact, refused named, agentts sieve list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage SieveRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env SIEVE_WORKDIR="$SCRATCH/sieve" "$BUN" "$HOSTSRC/tests/test-sieve.ts"
section z-algorithm 1 "z-algorithm trap suite (PM sequence 2026-12-23z slice 5: zAlgorithm({name?, op, text?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/compute/status, exact Z-array for configured text so an agent finds pattern occurrences in linear time, reconfigure / compute-before-configure / empty text refused named, refused named journaled z-algorithm-configured/z-algorithm-computed/z-algorithm-status per name per run, exact, refused named, agentts z-algorithm list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage ZAlgorithmRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env Z_ALGORITHM_WORKDIR="$SCRATCH/z-algorithm" "$BUN" "$HOSTSRC/tests/test-z-algorithm.ts"
section avl-tree 1 "avl-tree trap suite (PM sequence 2026-12-23z slice 6: avlTree({name?, op, keys?, key?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/search/status, exact balanced BST from inserted keys (rotations, inorder + root/height journaled, search hit/miss exact) so an agent keeps ordered lookup balanced, reconfigure / search-before-configure / duplicate key refused named, refused named journaled avl-tree-configured/avl-tree-searched/avl-tree-status per name per run, exact, refused named, agentts avl-tree list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage AvlTreeRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env AVL_TREE_WORKDIR="$SCRATCH/avl-tree" "$BUN" "$HOSTSRC/tests/test-avl-tree.ts"
section cuckoo-hashing 1 "cuckoo-hashing trap suite (PM sequence 2026-12-23z slice 7: cuckooHashing({name?, op, keys?, size?, key?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/search/status, exact two-table cuckoo placement with bounded eviction chain (placement journaled, search hit/miss exact, cycle/overflow refused named) so an agent gets worst-case O(1) lookup, reconfigure / search-before-configure / duplicate key refused named, refused named journaled cuckoo-hashing-configured/cuckoo-hashing-searched/cuckoo-hashing-status per name per run, exact, refused named, agentts cuckoo-hashing list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage CuckooHashingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env CUCKOO_HASHING_WORKDIR="$SCRATCH/cuckoo-hashing" "$BUN" "$HOSTSRC/tests/test-cuckoo-hashing.ts"
section shamir-secret-sharing 1 "shamir-secret-sharing trap suite (PM sequence 2026-12-24a slice 1: shamirSecretSharing({name?, op, secret?, threshold?, count?, coefficients?, shares?, values?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/recover/status, exact threshold recovery over a prime field (shares journaled, any k of n recover the secret exactly, k-1 / duplicate / tampered share refused named) so an agent splits credentials without a single point of compromise, reconfigure / recover-before-configure refused named, refused named journaled shamir-secret-sharing-configured/shamir-secret-sharing-recovered/shamir-secret-sharing-status per name per run, exact, refused named, agentts shamir-secret-sharing list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage ShamirSecretSharingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env SHAMIR_SECRET_SHARING_WORKDIR="$SCRATCH/shamir-secret-sharing" "$BUN" "$HOSTSRC/tests/test-shamir-secret-sharing.ts"
section hamming-code 1 "hamming-code trap suite (PM sequence 2026-12-24a slice 2: hammingCode({name?, op, data?, received?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/decode/status, exact Hamming(7,4) encode + single-bit error correction (codeword/syndrome journaled, corrected data exact, double-error/bad codeword refused named) so an agent transmits state over noisy channels recoverably, reconfigure / decode-before-configure refused named, refused named journaled hamming-code-configured/hamming-code-decoded/hamming-code-status per name per run, exact, refused named, agentts hamming-code list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage HammingCodeRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env HAMMING_CODE_WORKDIR="$SCRATCH/hamming-code" "$BUN" "$HOSTSRC/tests/test-hamming-code.ts"
section crc32 1 "crc32 trap suite (PM sequence 2026-12-24a slice 3: crc32({name?, op, payload?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/verify/status, exact CRC-32 (IEEE) checksum of configured payload (known test vector pinned, "123456789" -> 0xCBF43926), mismatch/empty payload refused named, so an agent verifies artifact integrity deterministically, reconfigure / verify-before-configure refused named, refused named journaled crc32-configured/crc32-verified/crc32-status per name per run, exact, refused named, agentts crc32 list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage Crc32Refusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env CRC32_WORKDIR="$SCRATCH/crc32" "$BUN" "$HOSTSRC/tests/test-crc32.ts"
section burrows-wheeler 1 "burrows-wheeler trap suite (PM sequence 2026-12-24a slice 4: burrowsWheeler({name?, op, text?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/invert/status, exact BWT + inverse round-trip for configured text (transform + primary index journaled, inverse reconstructs original exactly, empty/oversize text refused named) so an agent compresses/indexes logs reversibly, reconfigure / invert-before-configure refused named, refused named journaled burrows-wheeler-configured/burrows-wheeler-inverted/burrows-wheeler-status per name per run, exact, refused named, agentts burrows-wheeler list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage BurrowsWheelerRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env BURROWS_WHEELER_WORKDIR="$SCRATCH/burrows-wheeler" "$BUN" "$HOSTSRC/tests/test-burrows-wheeler.ts"
section alias-method 1 "alias-method trap suite (PM sequence 2026-12-24a slice 5: aliasMethod({name?, op, weights?, seed?, count?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/draw/status, exact Vose alias table for configured weights (probability/alias tables journaled, seeded draws exact and distribution-faithful, zero/negative weight refused named) so an agent samples weighted choices in O(1) reproducibly, reconfigure / draw-before-configure refused named, refused named journaled alias-method-configured/alias-method-drawn/alias-method-status per name per run, exact, refused named, agentts alias-method list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage AliasMethodRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env ALIAS_METHOD_WORKDIR="$SCRATCH/alias-method" "$BUN" "$HOSTSRC/tests/test-alias-method.ts"
section space-saving 1 "space-saving trap suite (PM sequence 2026-12-24a slice 6: spaceSaving({name?, op, events?, counters?, k?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact SpaceSaving heavy-hitters over a configured stream with bounded counters (top-k + error bounds journaled, true heavy hitters retained, bad k/stream refused named) so an agent finds dominant events in unbounded streams with bounded memory, reconfigure / query-before-configure refused named, refused named journaled space-saving-configured/space-saving-queried/space-saving-status per name per run, exact, refused named, agentts space-saving list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage SpaceSavingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env SPACE_SAVING_WORKDIR="$SCRATCH/space-saving" "$BUN" "$HOSTSRC/tests/test-space-saving.ts"
section rendezvous-hashing 1 "rendezvous-hashing trap suite (PM sequence 2026-12-24a slice 7: rendezvousHashing({name?, op, nodes?, keys?, without?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/assign/status, exact highest-random-weight node selection for configured keys/nodes (assignments journaled, removing a node remaps only its keys, duplicate node/empty set refused named) so an agent shards work with minimal reshuffle, reconfigure / assign-before-configure refused named, refused named journaled rendezvous-hashing-configured/rendezvous-hashing-assigned/rendezvous-hashing-status per name per run, exact, refused named, agentts rendezvous-hashing list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage RendezvousHashingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env RENDEZVOUS_HASHING_WORKDIR="$SCRATCH/rendezvous-hashing" "$BUN" "$HOSTSRC/tests/test-rendezvous-hashing.ts"
section reed-solomon 1 "reed-solomon trap suite (PM sequence 2026-12-24b slice 1: reedSolomon({name?, op, data?, parity?, shards?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/recover/status, exact erasure recovery over GF(256) (data+parity shards journaled, any k of n shards recover payload exactly, too-few/corrupt/duplicate shard refused named) so an agent survives shard loss without full replication, reconfigure / recover-before-configure refused named, refused named journaled reed-solomon-configured/reed-solomon-recovered/reed-solomon-status per name per run, exact, refused named, agentts reed-solomon list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage ReedSolomonRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env REED_SOLOMON_WORKDIR="$SCRATCH/reed-solomon" "$BUN" "$HOSTSRC/tests/test-reed-solomon.ts"
section arithmetic-coding 1 "arithmetic-coding trap suite (PM sequence 2026-12-24b slice 2: arithmeticCoding({name?, op, text?, probs?, code?, chars?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/decode/status, exact arithmetic coding of configured text under configured symbol probabilities (interval/code journaled, decode reconstructs exactly, bad probabilities/empty text refused named) so an agent compresses journal payloads near entropy, reconfigure / decode-before-configure refused named, refused named journaled arithmetic-coding-configured/arithmetic-coding-decoded/arithmetic-coding-status per name per run, exact, refused named, agentts arithmetic-coding list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage ArithmeticCodingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env ARITHMETIC_CODING_WORKDIR="$SCRATCH/arithmetic-coding" "$BUN" "$HOSTSRC/tests/test-arithmetic-coding.ts"
section b-tree 1 "b-tree trap suite (PM sequence 2026-12-24b slice 3: bTree({name?, op, degree?, keys?, probe?, lo?, hi?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact B-tree (min degree pinned) insert/search/range over configured keys (tree shape journaled, range results exact sorted, duplicate/missing/bad degree refused named) so an agent indexes durable records with bounded fanout, reconfigure / query-before-configure refused named, refused named journaled b-tree-configured/b-tree-queried/b-tree-status per name per run, exact, refused named, agentts b-tree list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage BTreeRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env B_TREE_WORKDIR="$SCRATCH/b-tree" "$BUN" "$HOSTSRC/tests/test-b-tree.ts"
section red-black-tree 1 "red-black-tree trap suite (PM sequence 2026-12-24b slice 4: redBlackTree({name?, op, keys?, probe?, lo?, hi?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact red-black insert with rotations/recoloring (root/colors/black-height journaled, inorder exact, duplicate/missing refused named) so an agent keeps ordered state balanced under churn, reconfigure / query-before-configure refused named, refused named journaled red-black-tree-configured/red-black-tree-queried/red-black-tree-status per name per run, exact, refused named, agentts red-black-tree list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage RedBlackTreeRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env RED_BLACK_TREE_WORKDIR="$SCRATCH/red-black-tree" "$BUN" "$HOSTSRC/tests/test-red-black-tree.ts"
section pairing-heap 1 "pairing-heap trap suite (PM sequence 2026-12-24b slice 5: pairingHeap({name?, op, entries?, decreases?, takes?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/extract/status, exact pairing-heap meld/insert/extract-min sequence (extraction order journaled, decrease-key exact, extract-empty/duplicate refused named) so an agent schedules by priority with cheap melds, reconfigure / extract-before-configure refused named, refused named journaled pairing-heap-configured/pairing-heap-extracted/pairing-heap-status per name per run, exact, refused named, agentts pairing-heap list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage PairingHeapRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env PAIRING_HEAP_WORKDIR="$SCRATCH/pairing-heap" "$BUN" "$HOSTSRC/tests/test-pairing-heap.ts"
section suffix-automaton 1 "suffix-automaton trap suite (PM sequence 2026-12-24b slice 6: suffixAutomaton({name?, op, text?, pattern?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact SAM built from configured text (state/transition counts journaled, substring + occurrence queries exact, empty text/pattern refused named) so an agent answers substring questions over logs in linear time, reconfigure / query-before-configure refused named, refused named journaled suffix-automaton-configured/suffix-automaton-queried/suffix-automaton-status per name per run, exact, refused named, agentts suffix-automaton list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage SuffixAutomatonRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env SUFFIX_AUTOMATON_WORKDIR="$SCRATCH/suffix-automaton" "$BUN" "$HOSTSRC/tests/test-suffix-automaton.ts"
section wavelet-tree 1 "wavelet-tree trap suite (PM sequence 2026-12-24b slice 7: waveletTree({name?, op, values?, lo?, hi?, k?, target?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact wavelet tree over configured sequence (levels journaled, kth-in-range + count-in-range exact, bad range/k refused named) so an agent answers order statistics over event streams fast, reconfigure / query-before-configure refused named, refused named journaled wavelet-tree-configured/wavelet-tree-queried/wavelet-tree-status per name per run, exact, refused named, agentts wavelet-tree list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage WaveletTreeRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env WAVELET_TREE_WORKDIR="$SCRATCH/wavelet-tree" "$BUN" "$HOSTSRC/tests/test-wavelet-tree.ts"
section fibonacci-heap 1 "fibonacci-heap trap suite (PM sequence 2026-12-24c slice 1: fibonacciHeap({name?, op, entries?, decreases?, takes?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/extract/status, exact Fibonacci heap over configured entries (roots/root journaled, decrease-key + extract-min sequence exact, duplicate/bad decrease/extract-too-many refused named) so an agent reprioritizes queued work with cheap decrease-key, reconfigure / extract-before-configure refused named, refused named journaled fibonacci-heap-configured/fibonacci-heap-extracted/fibonacci-heap-status per name per run, exact, refused named, agentts fibonacci-heap list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage FibonacciHeapRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env FIBONACCI_HEAP_WORKDIR="$SCRATCH/fibonacci-heap" "$BUN" "$HOSTSRC/tests/test-fibonacci-heap.ts"
section splay-tree 1 "splay-tree trap suite (PM sequence 2026-12-24c slice 2: splayTree({name?, op, keys?, target?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact splay tree over configured keys (root/preorder/inorder journaled, access splays target to root exact, duplicate/missing refused named) so an agent keeps hot keys at the root of ordered state, reconfigure / query-before-configure refused named, refused named journaled splay-tree-configured/splay-tree-queried/splay-tree-status per name per run, exact, refused named, agentts splay-tree list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage SplayTreeRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env SPLAY_TREE_WORKDIR="$SCRATCH/splay-tree" "$BUN" "$HOSTSRC/tests/test-splay-tree.ts"
section kd-tree 1 "kd-tree trap suite (PM sequence 2026-12-24c slice 3: kdTree({name?, op, points?, x?, y?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact kd-tree over configured points (root/preorder journaled, nearest-neighbor + visited count exact, duplicate/bad point refused named) so an agent finds the nearest site/tool/resource in space fast, reconfigure / query-before-configure refused named, refused named journaled kd-tree-configured/kd-tree-queried/kd-tree-status per name per run, exact, refused named, agentts kd-tree list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage KdTreeRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env KD_TREE_WORKDIR="$SCRATCH/kd-tree" "$BUN" "$HOSTSRC/tests/test-kd-tree.ts"
section byte-pair-encoding 1 "byte-pair-encoding trap suite (PM sequence 2026-12-24c slice 4: bytePairEncoding({name?, op, text?, merges?, word?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/encode/status, exact BPE merges learned from configured text (merges/vocab journaled, encode exact tokens, empty text/bad merges/unknown char refused named) so an agent budgets tokens with the real tokenizer merges, reconfigure / encode-before-configure refused named, refused named journaled byte-pair-encoding-configured/byte-pair-encoding-encoded/byte-pair-encoding-status per name per run, exact, refused named, agentts byte-pair-encoding list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage BytePairEncodingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env BYTE_PAIR_ENCODING_WORKDIR="$SCRATCH/byte-pair-encoding" "$BUN" "$HOSTSRC/tests/test-byte-pair-encoding.ts"
section fm-index 1 "fm-index trap suite (PM sequence 2026-12-24c slice 5: fmIndex({name?, op, text?, pattern?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact FM-index over configured text (BWT/suffix-array/C-table journaled, backward-search interval + occurrence positions exact, empty text/pattern refused named) so an agent counts and locates log patterns without scanning, reconfigure / query-before-configure refused named, refused named journaled fm-index-configured/fm-index-queried/fm-index-status per name per run, exact, refused named, agentts fm-index list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage FmIndexRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env FM_INDEX_WORKDIR="$SCRATCH/fm-index" "$BUN" "$HOSTSRC/tests/test-fm-index.ts"
section geohash 1 "geohash trap suite (PM sequence 2026-12-24c slice 6: geohash({name?, op, lat?, lon?, precision?, direction?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact geohash cell for configured lat/lon/precision (hash/bounds/center journaled, neighbor cell exact, out-of-range lat/lon/precision/bad direction refused named) so an agent buckets locations into shared prefix cells, reconfigure / query-before-configure refused named, refused named journaled geohash-configured/geohash-queried/geohash-status per name per run, exact, refused named, agentts geohash list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage GeohashRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env GEOHASH_WORKDIR="$SCRATCH/geohash" "$BUN" "$HOSTSRC/tests/test-geohash.ts"
section lamport-clock 1 "lamport-clock trap suite (PM sequence 2026-12-24c slice 7: lamportClock({name?, op, nodes?, events?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact Lamport clocks over configured nodes/events (per-node clocks + event history journaled, receive-without-send/unknown node refused named) so an agent orders distributed events causally without wall clocks, reconfigure / query-before-configure refused named, refused named journaled lamport-clock-configured/lamport-clock-queried/lamport-clock-status per name per run, exact, refused named, agentts lamport-clock list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage LamportClockRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env LAMPORT_CLOCK_WORKDIR="$SCRATCH/lamport-clock" "$BUN" "$HOSTSRC/tests/test-lamport-clock.ts"
section interval-tree 1 "interval-tree trap suite (PM sequence 2026-12-24d slice 1: intervalTree({name?, op, intervals?, point?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact interval tree over configured intervals (root/preorder max-end journaled, point query hits + visited exact, duplicate/bad interval/bad point refused named) so an agent finds overlapping reservations/windows without scanning every interval, reconfigure / query-before-configure refused named, refused named journaled interval-tree-configured/interval-tree-queried/interval-tree-status per name per run, exact, refused named, agentts interval-tree list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage IntervalTreeRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env INTERVAL_TREE_WORKDIR="$SCRATCH/interval-tree" "$BUN" "$HOSTSRC/tests/test-interval-tree.ts"
section radix-tree 1 "radix-tree trap suite (PM sequence 2026-12-24d slice 2: radixTree({name?, op, keys?, prefix?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact compressed radix tree over configured keys (edges journaled, prefix matches exact, duplicate/bad key/unknown prefix refused named) so an agent routes by key prefix with compressed edges, reconfigure / query-before-configure refused named, refused named journaled radix-tree-configured/radix-tree-queried/radix-tree-status per name per run, exact, refused named, agentts radix-tree list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage RadixTreeRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env RADIX_TREE_WORKDIR="$SCRATCH/radix-tree" "$BUN" "$HOSTSRC/tests/test-radix-tree.ts"
section cartesian-tree 1 "cartesian-tree trap suite (PM sequence 2026-12-24d slice 3: cartesianTree({name?, op, values?, target?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact min-heap cartesian tree over configured values (root/preorder/inorder journaled, target path/depth exact, duplicate/bad values/unknown target refused named) so an agent gets RMQ structure from a series in one pass, reconfigure / query-before-configure refused named, refused named journaled cartesian-tree-configured/cartesian-tree-queried/cartesian-tree-status per name per run, exact, refused named, agentts cartesian-tree list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage CartesianTreeRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env CARTESIAN_TREE_WORKDIR="$SCRATCH/cartesian-tree" "$BUN" "$HOSTSRC/tests/test-cartesian-tree.ts"
section binomial-heap 1 "binomial-heap trap suite (PM sequence 2026-12-24d slice 4: binomialHeap({name?, op, entries?, takes?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact binomial heap over configured entries (sorted/roots/orders journaled, extract-min sequence + remaining forest exact, duplicate/bad entry/takes-too-many refused named) so an agent merges priority queues by linking equal-order trees, reconfigure / query-before-configure refused named, refused named journaled binomial-heap-configured/binomial-heap-queried/binomial-heap-status per name per run, exact, refused named, agentts binomial-heap list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage BinomialHeapRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env BINOMIAL_HEAP_WORKDIR="$SCRATCH/binomial-heap" "$BUN" "$HOSTSRC/tests/test-binomial-heap.ts"
section quotient-filter 1 "quotient-filter trap suite (PM sequence 2026-12-24d slice 5: quotientFilter({name?, op, items?, probe?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact quotient filter over configured items (quotient:remainder slots journaled, probe present/absent exact, duplicate/bad item/probe refused named) so an agent tests set membership in bounded slots before expensive lookups, reconfigure / query-before-configure refused named, refused named journaled quotient-filter-configured/quotient-filter-queried/quotient-filter-status per name per run, exact, refused named, agentts quotient-filter list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage QuotientFilterRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env QUOTIENT_FILTER_WORKDIR="$SCRATCH/quotient-filter" "$BUN" "$HOSTSRC/tests/test-quotient-filter.ts"
section rope 1 "rope trap suite (PM sequence 2026-12-24d slice 6: rope({name?, op, chunks?, start?, end?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact balanced rope over configured chunks (lengths/root weight journaled, range substring + leaves touched exact, bad chunk/bad range refused named) so an agent edits long documents by chunk without copying the whole text, reconfigure / query-before-configure refused named, refused named journaled rope-configured/rope-queried/rope-status per name per run, exact, refused named, agentts rope list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage RopeRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env ROPE_WORKDIR="$SCRATCH/rope" "$BUN" "$HOSTSRC/tests/test-rope.ts"
section delta-encoding 1 "delta-encoding trap suite (PM sequence 2026-12-24d slice 7: deltaEncoding({name?, op, values?, index?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact delta + zigzag-varint encoding of configured values (deltas/bytes journaled, prefix reconstruction exact, bad values/bad index refused named) so an agent stores metric series compactly and rebuilds any prefix, reconfigure / query-before-configure refused named, refused named journaled delta-encoding-configured/delta-encoding-queried/delta-encoding-status per name per run, exact, refused named, agentts delta-encoding list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage DeltaEncodingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env DELTA_ENCODING_WORKDIR="$SCRATCH/delta-encoding" "$BUN" "$HOSTSRC/tests/test-delta-encoding.ts"
section run-length-encoding 1 "run-length-encoding trap suite (PM sequence 2026-12-24e slice 1: runLengthEncoding({name?, op, text?, index?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact run-length encoding of configured text (runs/encoded journaled, run span exact, bad text/bad index refused named) so an agent compresses repetitive logs and locates any run, reconfigure / query-before-configure refused named, refused named journaled run-length-encoding-configured/run-length-encoding-queried/run-length-encoding-status per name per run, exact, refused named, agentts run-length-encoding list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage RunLengthEncodingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env RUN_LENGTH_ENCODING_WORKDIR="$SCRATCH/run-length-encoding" "$BUN" "$HOSTSRC/tests/test-run-length-encoding.ts"
section lzw-compression 1 "lzw-compression trap suite (PM sequence 2026-12-24e slice 2: lzwCompression({name?, op, text?, index?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact LZW compression of configured text (codes/dictionary journaled, code entry exact, bad text/bad index refused named) so an agent compresses repeated substrings into dictionary codes, reconfigure / query-before-configure refused named, refused named journaled lzw-compression-configured/lzw-compression-queried/lzw-compression-status per name per run, exact, refused named, agentts lzw-compression list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage LzwCompressionRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env LZW_COMPRESSION_WORKDIR="$SCRATCH/lzw-compression" "$BUN" "$HOSTSRC/tests/test-lzw-compression.ts"
section b-plus-tree 1 "b-plus-tree trap suite (PM sequence 2026-12-24e slice 3: bPlusTree({name?, op, keys?, probe?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact B+ tree leaves over configured keys (leaves/separators journaled, probe leaf/position exact, duplicate/bad keys/bad probe refused named) so an agent routes key lookups through separators to one leaf, reconfigure / query-before-configure refused named, refused named journaled b-plus-tree-configured/b-plus-tree-queried/b-plus-tree-status per name per run, exact, refused named, agentts b-plus-tree list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage BPlusTreeRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env B_PLUS_TREE_WORKDIR="$SCRATCH/b-plus-tree" "$BUN" "$HOSTSRC/tests/test-b-plus-tree.ts"
section ternary-search-tree 1 "ternary-search-tree trap suite (PM sequence 2026-12-24e slice 4: ternarySearchTree({name?, op, words?, word?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact ternary search tree over configured words (nodes journaled, word path/steps exact, duplicate/bad word refused named) so an agent searches a word set with shared prefixes in few comparisons, reconfigure / query-before-configure refused named, refused named journaled ternary-search-tree-configured/ternary-search-tree-queried/ternary-search-tree-status per name per run, exact, refused named, agentts ternary-search-tree list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage TernarySearchTreeRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env TERNARY_SEARCH_TREE_WORKDIR="$SCRATCH/ternary-search-tree" "$BUN" "$HOSTSRC/tests/test-ternary-search-tree.ts"
section robin-hood-hashing 1 "robin-hood-hashing trap suite (PM sequence 2026-12-24e slice 5: robinHoodHashing({name?, op, keys?, capacity?, probe?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact robin-hood hash table over configured keys (slots/distances journaled, probe slot/probes exact, duplicate/bad keys/bad capacity/bad probe refused named) so an agent keeps hash lookups short by stealing from the rich, reconfigure / query-before-configure refused named, refused named journaled robin-hood-hashing-configured/robin-hood-hashing-queried/robin-hood-hashing-status per name per run, exact, refused named, agentts robin-hood-hashing list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage RobinHoodHashingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env ROBIN_HOOD_HASHING_WORKDIR="$SCRATCH/robin-hood-hashing" "$BUN" "$HOSTSRC/tests/test-robin-hood-hashing.ts"
section linear-probing 1 "linear-probing trap suite (PM sequence 2026-12-24e slice 6: linearProbing({name?, op, keys?, capacity?, probe?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact linear-probing hash table over configured keys (table/insert probes journaled, probe slot/probes exact, duplicate/bad keys/bad capacity/bad probe refused named) so an agent measures clustering before choosing a table size, reconfigure / query-before-configure refused named, refused named journaled linear-probing-configured/linear-probing-queried/linear-probing-status per name per run, exact, refused named, agentts linear-probing list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage LinearProbingRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env LINEAR_PROBING_WORKDIR="$SCRATCH/linear-probing" "$BUN" "$HOSTSRC/tests/test-linear-probing.ts"
section persistent-array 1 "persistent-array trap suite (PM sequence 2026-12-24e slice 7: persistentArray({name?, op, values?, updates?, version?, index?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact persistent array versions over configured values+updates (snapshots/copies journaled, version/index value exact, bad values/bad updates/bad version/bad index refused named) so an agent reads any historical version without copying the whole array, reconfigure / query-before-configure refused named, refused named journaled persistent-array-configured/persistent-array-queried/persistent-array-status per name per run, exact, refused named, agentts persistent-array list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage PersistentArrayRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env PERSISTENT_ARRAY_WORKDIR="$SCRATCH/persistent-array" "$BUN" "$HOSTSRC/tests/test-persistent-array.ts"
section counting-bloom-filter 1 "counting-bloom-filter trap suite (PM sequence 2026-12-24f slice 1: countingBloomFilter({name?, op, items?, size?, hashes?, item?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact counting bloom filter over configured items (counters journaled, item count estimate exact, bad items/bad size/bad hashes/bad item refused named) so an agent tracks how often tools/files recur before spending a lookup, reconfigure / query-before-configure refused named, refused named journaled counting-bloom-filter-configured/counting-bloom-filter-queried/counting-bloom-filter-status per name per run, exact, refused named, agentts counting-bloom-filter list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage CountingBloomFilterRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env COUNTING_BLOOM_FILTER_WORKDIR="$SCRATCH/counting-bloom-filter" "$BUN" "$HOSTSRC/tests/test-counting-bloom-filter.ts"
section hilbert-curve 1 "hilbert-curve trap suite (PM sequence 2026-12-24f slice 2: hilbertCurve({name?, op, order?, x?, y?}) host-owned durable trap in agentts.ts all 3 copies extract x2 — durable named configure/query/status, exact Hilbert curve over configured order (cells/path journaled, point distance exact, bad order/bad x/bad y refused named) so an agent buckets 2D sites into locality-preserving 1D keys, reconfigure / query-before-configure refused named, refused named journaled hilbert-curve-configured/hilbert-curve-queried/hilbert-curve-status per name per run, exact, refused named, agentts hilbert-curve list [--name] [--json] queries records, secret-named name+field/unknown field/direct-trap garbage HilbertCurveRefusal, timeline plain words; driver SIGKILLed at gate cross-shift restart replays exactly once then on; mock leg identical; CLI cross-process)" \
  env HILBERT_CURVE_WORKDIR="$SCRATCH/hilbert-curve" "$BUN" "$HOSTSRC/tests/test-hilbert-curve.ts"
section bra118 1 "bundle validator string-literal suite (BRA-118: import/export inside strings and comments no longer refused — the check is a real parse (Bun.Transpiler.scan) that refuses only static import statements and any exports; a genuine top-level import is still refused loudly)" \
  env BRA118_WORKDIR="$SCRATCH/bra118" "$BUN" "$HOSTSRC/tests/test-bra118.ts"
section bra129 1 "traps in native callbacks suite (BRA-129: a trap inside a native-builtin callback (map/forEach/filter/...) is refused at extraction time naming the callback and the fix — a plain for loop or direct call instead; thunks merely created inside a callback and invoked later by all() still run)" \
  env BRA129_WORKDIR="$SCRATCH/bra129" "$BUN" "$HOSTSRC/tests/test-bra129.ts"
section bra122 1 "failed phase stdout suite (BRA-122: a failed command phase's error carries the stdout tail (last 2 KB) and stderr head (first 300 chars), each labeled, instead of stderr-only with a (no stderr) fallback; the commit step gets the same treatment; the run's lifecycle-failed journal event carries the message)" \
  env BRA122_WORKDIR="$SCRATCH/bra122" "$BUN" "$HOSTSRC/tests/test-bra122.ts"
section bra123 1 "briefing htmlPath week-Monday suite (BRA-123: the briefing workflow's returned htmlPath names the week file by its Monday, not the edition date — weekMonday computes it, one shared const for the week-page print and the return; a CLI mock run for a Nov 18 edition returns the Nov 16 file, and the real builder writes exactly that file)" \
  env BRA123_WORKDIR="$SCRATCH/bra123" "$BUN" "$HOSTSRC/tests/test-bra123.ts"
section bra133 1 "foreign event rejection suite (BRA-133: an event naming a run this state dir has never seen gets the same 404 as deliver-result — one shared runExists check — and never wakes the tick loop; a legit run's event is accepted and wakes it; no-runId events pass through)" \
  env BRA133_WORKDIR="$SCRATCH/bra133" "$BUN" "$HOSTSRC/tests/test-bra133.ts"
section bra142 1 "workflow-library pure-function unit suite (BRA-142: direct in-process unit tests — diagnosePhaseReview, decideLocal, resolveTextBlob/resolveTextRubric, planWaves/splitExecuted, and the worker's judge/fix/aggregate scoring called directly through its process entry point)" \
  env BRA142_WORKDIR="$SCRATCH/bra142" "$BUN" "$HOSTSRC/tests/test-bra142.ts"
section bra138 1 "plan-driven-work CLI e2e suite (BRA-138: the BRA-110 plan through the CLI on direct — submit, gate hold, deliver-gate approve, execute, result — with frozen == executed proven from the journal; the Host-API proof stays in test-bra117)" \
  env BRA138_WORKDIR="$SCRATCH/bra138" "$BUN" "$HOSTSRC/tests/test-bra138.ts"
section bra139 1 "run/call CLI+direct e2e suite (BRA-139: the bra105 parent fixtures through the CLI on direct — value through the trap, sleep-resume on the real clock, loud throw, two-level nesting — with run-child events and child lifecycles from the journal)" \
  env BRA139_WORKDIR="$SCRATCH/bra139" "$BUN" "$HOSTSRC/tests/test-bra139.ts"
section bra140 1 "improve-loop CLI+direct e2e suite (BRA-140: the INTEGRATION-TEST.md procedure automated — submit, queue run, result, --wait, converging 2 rounds + 3 changes, stubborn 3-round cap at 0.8, pending result prints status; the fixture's outDir and rubric path are resolved to scratch first so no write lands in the tree)" \
  env BRA140_WORKDIR="$SCRATCH/bra140" "$BUN" "$HOSTSRC/tests/test-bra140.ts"
section bra141 1 "rubricReview CLI+direct e2e suite (BRA-141: the rubric-review probe through the CLI on direct — weak review 0 -> 1.0 in 2 loops with full verdict shape, meta review 1.0 in 1 loop with all 10s; the mid control and loud-failure cases stay in test-rubric-review)" \
  env BRA141_WORKDIR="$SCRATCH/bra141" "$BUN" "$HOSTSRC/tests/test-bra141.ts"
section bra143 1 "bugfix worker direct suite (BRA-143: the bugfix worker runs for real on the direct adapter — reproduce builds a runnable copy + the real C host + runs the real CLI, post-fix signature 5 loops / converged / mean 0.85, simulated false — via the Host API and via the CLI; the worker needed four repairs to get there: plugins/ in the copy, --input-file, --wait, and whole-stdout JSON parsing)" \
  env BRA143_WORKDIR="$SCRATCH/bra143" "$BUN" "$HOSTSRC/tests/test-bra143.ts"
section bra144 1 "any/race CLI+direct suite (BRA-144: any() returns the first success and race() the first settler through the CLI on direct with real sleep traps; the losing branches never run — the marker file stays empty; sequential driver, so the first branch is always the first settler — true time-based racing needs the real scheduler (M3))" \
  env BRA144_WORKDIR="$SCRATCH/bra144" "$BUN" "$HOSTSRC/tests/test-bra144.ts"
section bra145 1 "validation refusal CLI+direct suite (BRA-145: a bad input is refused at submit with the exact text and no queue entry; a bad trap output fails the run with a ValidationError naming the trap, the attempt, the path, and the failure, journaled once — both through agentts run on direct)" \
  env BRA145_WORKDIR="$SCRATCH/bra145" "$BUN" "$HOSTSRC/tests/test-bra145.ts"
section bra146 1 "unextractable generic CLI refusal suite (BRA-146: agentts run on direct refuses a never-called generic, an inferred call, and conflicting instantiations of one spec, each with the exact cause and no queue entry; the same instantiation twice checks green)" \
  env BRA146_WORKDIR="$SCRATCH/bra146" "$BUN" "$HOSTSRC/tests/test-bra146.ts"
section bra147 1 "bundle cache CLI suite (BRA-147: bundle-cache reuse across separate CLI processes — the second process leaves the cached bundle's mtime, inode, and sha unchanged and pins a byte-identical copy; a different input misses and adds one entry, with no cross-talk)" \
  env BRA147_WORKDIR="$SCRATCH/bra147" "$BUN" "$HOSTSRC/tests/test-bra147.ts"
section bra164 1 "run-tests workflow driver suite (BRA-164: inventory check passes, agentts check passes on run-tests.ts, parseSectionOutput unit checks, a live 2-section chunk via the CLI, and a bogus-slug retry probe)" \
  env BRA164_WORKDIR="$SCRATCH/bra164" "$BUN" "$HOSTSRC/tests/test-bra164.ts"
section bra130 1 "briefing must-read consequence-led suite (BRA-130: Nov 18 regression — KRC beats LoopZip on the issue's own values while the old rankScore picks LoopZip; one consequence point cannot be overturned by numbers/fullText; tiebreaks numbers/fullText/id; unjudged reads throw; CLI mock run must-read 2611.90001; decide trap + threshold 50 gone)" \
  env BRA130_WORKDIR="$SCRATCH/bra130" "$BUN" "$HOSTSRC/tests/test-bra130.ts"
section bra132 1 "snapshot format identity gate suite (BRA-132: resume compares the snapshot format identity — blob-header build signature + dquickts pin + ordered host native names — not the full engine version; a logic-only durablets.c change resumes, a pin change / native rename / native add still refuse, legacy no-identity runs proceed on signature+pin, the override hook still refuses)" \
  env BRA132_WORKDIR="$SCRATCH/bra132" "$BUN" "$HOSTSRC/tests/test-bra132.ts"
section bra158 1 "fix verification workflow suite (BRA-158: the verify-fix workflow encodes Meroki's manual verify loop — fresh-host direct re-run, tier-1 log greps never the runner's summary, diff confinement, baseline comparison with deltas explained, verify report; it never closes issues, merges code, or decides acceptance; a false pass is not diagnosed, same limit as BRA-126)" \
  env BRA158_WORKDIR="$SCRATCH/bra158" "$BUN" "$HOSTSRC/tests/test-bra158.ts"
section bra211a 1 "launch-attribution suite (BRA-211a: run attribution + visibility + cancel — submit records launchedBy (provenance) and owner (the driving session) on the queue entry and the run entry at start, run/call children and fork branches inherit both; agentts status shows both, agentts runs [--owner S] [--launched-by S] lists runs newest-first with a default 50-row bound under the ~60KB trap cap, agentts cancel flips the entry to cancelled and journals run-cancelled; cancel is check-then-act — the driver re-reads the run's cancelled flag before the first slice and before each drive step, so a mid-drive cancel stops the drive at the next step boundary; the owner OR the launcher may cancel an attributed run, unattributed runs take the legacy operator path, and the CLI also cancels the run's server jobs best-effort)" \
  env BRA211A_WORKDIR="$SCRATCH/bra211a" "$BUN" "$HOSTSRC/tests/test-bra211a.ts"
section bra211b 1 "owner-resolution suite (BRA-211b: a job whose spec carries target owner resolves at dispatch in the Host's job-trap path to the run's owner field — not launchedBy, no fallback, refuse loudly with no owner or a named target — journals job-owner-resolved and rides the trap arg as targetSession so the enqueueing adapter stamps it on the Job record as the owner tag; JobSpec gains optional target, Job gains target + targetSession, enqueue accepts both; the direct adapter records the resolution in the journal and runs in-process; tests assert the tag, never routing — enforcement is BRA-160)" \
  env BRA211B_WORKDIR="$SCRATCH/bra211b" "$BUN" "$HOSTSRC/tests/test-bra211b.ts"
section bra217 1 "verify-fix suite-step trap cap suite (BRA-217: verify-fix no longer hauls run.sh's full stdout through the exec trap — a full tier-1's stdout is megabytes, far over the ~60KB cap, and the old summaryLine = r.stdout crashed the C host on resume; the suite run now goes through suiteRunScript / scopedSuiteRunScript, which redirect run.sh's stdout to a file in-shell and return only the PASS summary line (full runs) or a one-line exit marker (scoped runs), the merge tier1RunScript pattern applied in place; the bulk output stays on disk under the work dir)" \
  env BRA217_WORKDIR="$SCRATCH/bra217" "$BUN" "$HOSTSRC/tests/test-bra217.ts"
section bra159 1 "merge workflow suite (BRA-159: the merge workflow encodes the worker-per-copy merge — copy-time manifest base, three-way classification, baselines never merged, host.ts conflicts to a human, fresh tier-1 after the apply with log-grep counts vs the PASS line; it applies the diff but never decides acceptance; a live modification or deletion the copy never touched is preserved, not a failure — the step-7 fix)" \
  env BRA159_WORKDIR="$SCRATCH/bra159" "$BUN" "$HOSTSRC/tests/test-bra159.ts"
section preflight 1 "batch pre-flight suite (overlap identification + change-selected run against the rebased tree + drive-time tree-vs-live diff + drive-time expected-additions check)" \
  env PREFLIGHT_WORKDIR="$SCRATCH/preflight" "$BUN" "$HOSTSRC/tests/test-preflight.ts"
section message-queue 1 "file-based message queue suite (the queue replaces the platform handoff as the primary path for lead-to-lead communication — one JSON file per message in the shared directory, the receiving lead's loop polls it on its @hourly message-check periodic; the format, send, poll, workflow, configs, dispatch, drill, down-lead hold, loop run, and fallback trigger; the platform handoff stays as a fallback, used only when the queue is unavailable)" \
  env MESSAGEQUEUE_WORKDIR="$SCRATCH/message-queue" "$BUN" "$HOSTSRC/tests/test-message-queue.ts"
section two-phase 1 "two-phase tier-1 suite (two-phase tier-1: the Phase 1 set — change-selected + overlap readers + recently-failed in the last 7 days, preflight first — is computed by scripts/phase1-sections.ts, run.sh --phase1 stops the tier-1 after a Phase 1 chunk failure and reports phase stopped-phase1 with Phase 2 not started, and the merge workflow's tier-1 reconciliation accounts for a failed section's log OK lines; the phase-aware split and the combiner live in scripts/split-tier1-chunks.ts and scripts/combine-tier1.ts)" \
  env TWOPHASE_WORKDIR="$SCRATCH/two-phase" "$BUN" "$HOSTSRC/tests/test-two-phase-tier1.ts"
section bra210a 1 "triage workflow suite (BRA-210a: the triage workflow ranks the Linear backlog from Linear + GOAL.md — the fetch trap redirects the full list_issues JSON to a file and returns only a FETCHED line, the bun rank script reads it + GOAL.md from disk and writes a dated ranked queue JSON + a stable ranked-queue.json + a drift note atomically, the report carries the drift list; it proposes order and never changes it, never files, never closes; owner is required and never assumed from the launcher; cancel is check-then-act before the write step)" \
  env BRA210A_WORKDIR="$SCRATCH/bra210a" "$BUN" "$HOSTSRC/tests/test-bra210a.ts"
section bra210b 1 "breakdown workflow suite (BRA-210b: the breakdown workflow turns a filed feature issue into filed, estimated tasks with acceptance criteria and code areas — the split is supplied in the run input by the PM lead, never invented; it files each task file-first in Linear with the parent's full URL, verifies each filing by reading it back, updates the parent's Breakdown section deterministically, and is idempotent on re-run after a partial filing — a partial filing is NOT rolled back; a dry-run plans without filing; a parent that is not filed refuses as a wish; tests run only against a stub linear CLI, never the real project)" \
  env BRA210B_WORKDIR="$SCRATCH/bra210b" "$BUN" "$HOSTSRC/tests/test-bra210b.ts"
section bra210c 1 "breakdown BACKLOG.md fallback suite (BRA-210c: when a Linear create is refused with the free-plan issue limit, the breakdown workflow files the unfiled remainder to the goal's BACKLOG.md in the complete form and records the backlog md as the filing location — the verdict stays broken-down and the deviation is noted; a non-limit refusal still fails loudly with nothing half-done; a dry-run writes nothing to BACKLOG.md; a re-run finds the entry and writes nothing new; a limit refusal with no backlogPath stays loud; tests run only against a stub linear CLI, never the real project)" \
  env BRA210C_WORKDIR="$SCRATCH/bra210c" "$BUN" "$HOSTSRC/tests/test-bra210c.ts"
section lead-loop 1 "lead-loop suite (no BRA number — unfiled while the Linear limit holds: the generic lead-loop skeleton every lead boots as its main entry point — claim the next job for its owner from the launcher-supplied list, dispatch it per the table via BRA-176 dispatch whose switch is the single source of truth, submit the routed run through the scheduler with --adapter direct, progress-check the owned runs pull-only, collect completed reports, file first to BACKLOG.md in the same iteration, run periodic work on cron, park cheaply between jobs, and emit liveness to <stateDir>/liveness/<loopId>.json; owner is required and never assumed from the launcher; cancel is check-then-act before advancing; a decide is surfaced, never answered; the loop never closes an issue, merges code, or decides acceptance)" \
  env LEADLOOP_WORKDIR="$SCRATCH/lead-loop" "$BUN" "$HOSTSRC/tests/test-lead-loop.ts"
section role-loop-pm 1 "role-loop-pm suite (the PM role process loop — the first of the six role loops: the PM loop is a named configuration of the lead-loop skeleton (its thread table in workflows/library/role-loops.ts as PM_LOOP, its boot skill in docs/skills/program-management.md) — the daily serial chain triage → dependency mapping → daily queue feed → daily brief, with the hourly self-review parallel to the chain as a lead job that fires from the loop on the hour boundary and is never dispatched; the chain serializes through waitsOn (each step consumes the previous step's output through launcher-supplied file paths) and a predecessor must have SUCCEEDED (a cancelled predecessor stalls the chain for the lead, the next step never runs on missing input); BRA-249, BRA-250, the scoping-doc procedure, and the close-check procedure are on-demand OUT of the loop (a job of each kind is refused); the interrupt protocol lives once in the shared implementation (queued waits for a job boundary and the loop continues, interrupt finishes the current trap then stops with verdict interrupted, kill is emergency-only and the job re-queues on its lease, every interrupt names the order it countermands, acks carry the stop point + job state, an invalid interrupt is recorded unacked and never applied); tests run only against a stub linear CLI, never the real project)" \
  env ROLELOOPPM_WORKDIR="$SCRATCH/role-loop-pm" "$BUN" "$HOSTSRC/tests/test-role-loop-pm.ts"
section role-loop-landing 1 "role-loop-landing suite (the Landing role process loop — the second of the six role loops: the Landing loop is a named configuration of the lead-loop skeleton (its thread table in workflows/library/role-loops.ts as LANDING_LOOP, its boot skill in docs/skills/landing.md) — the daily landing chain rebase + test batching in parallel → land queue serial after both → push serial after the landing, with the release (BRA-264) and branch coordination + stale-path cleanup (BRA-265) on-demand OUT of the loop (a job of each kind is refused); the chain serializes through waitsOn (each step consumes the previous step's output through launcher-supplied file paths) and a predecessor must have SUCCEEDED (a cancelled predecessor stalls the chain for the lead, the next step never runs on missing input, while the independent head still proceeds); the interrupt protocol lives once in the shared implementation (queued waits for a job boundary and the loop continues, interrupt finishes the current trap then stops with verdict interrupted, kill is emergency-only and the job re-queues on its lease, every interrupt names the order it countermands, acks carry the stop point + job state, an invalid interrupt is recorded unacked and never applied); tests run only against scratch trees, never the live tree or a real remote)" \
  env ROLELOOPLANDING_WORKDIR="$SCRATCH/role-loop-landing" "$BUN" "$HOSTSRC/tests/test-role-loop-landing.ts"
section role-loop-fleet-ops 1 "role-loop-fleet-ops suite (the Fleet Ops role process loop — the third of the six role loops: the Fleet Ops loop is a named configuration of the lead-loop skeleton (its thread table in workflows/library/role-loops.ts as FLEET_OPS_LOOP, its boot skill in docs/skills/fleet-ops.md) — the round serial chain throughput-report → bottleneck-detect, with the hourly self-review parallel to the chain as a lead job that fires from the loop on the round cron (2 hours by day, 4 hours by night, Pacific) and is never dispatched; the chain serializes through waitsOn (the bottleneck step cross-checks the report the throughput step wrote) and a predecessor must have SUCCEEDED (a cancelled predecessor stalls the chain for the lead, the next step never runs on missing input); the driver-skeleton preparation and the handoff-latency fix are on-demand OUT of the loop (a job of each kind is refused); the interrupt protocol lives once in the shared implementation (queued waits for a job boundary and the loop continues, interrupt finishes the current trap then stops with verdict interrupted, kill is emergency-only and the job re-queues on its lease, every interrupt names the order it countermands, acks carry the stop point + job state, an invalid interrupt is recorded unacked and never applied); tests run only against scratch trees, never the live tree or the real goal hidden files)" \
  env ROLELOOPFLEETOPS_WORKDIR="$SCRATCH/role-loop-fleet-ops" "$BUN" "$HOSTSRC/tests/test-role-loop-fleet-ops.ts"
section role-loop-implementation 1 "role-loop-implementation suite (the Implementation role process loop — the fourth of the six role loops: the Implementation loop is a named configuration of the lead-loop skeleton (its thread table in workflows/library/role-loops.ts as IMPLEMENTATION_LOOP, its boot skill in docs/skills/implementation.md) — three lead jobs, all independent, all firing on the round cron (2 hours by day, 4 hours by night, Pacific): prime (read the scoping doc + the code, write the brief, spawn the worker), verify (run the mechanical checks from the raw artifacts — manifest audit, typecheck, tier-1 counts, NO section re-run, NO leg re-run — spawn a reviewing worker per build to read the diff in full, judge its review, coordinate the bounce capped at two rounds, and hand it to Quality READY), and self-review (the hourly self-review, the lead's own job); the loop calls into no focused workflow, so its dispatch table is empty and it never dispatches — the workers it spawns are spawned by the lead's jobs, not loop threads; the fix round and the driver-skeleton preparation are on-demand OUT of the loop (a job of each kind is refused); the interrupt protocol lives once in the shared implementation (queued waits for a job boundary and the loop continues, interrupt finishes the current trap then stops with verdict interrupted, kill is emergency-only and the job re-queues on its lease, every interrupt names the order it countermands, acks carry the stop point + job state, an invalid interrupt is recorded unacked and never applied); tests run only against scratch trees, never the live tree or the real goal hidden files)" \
  env ROLELOOPIMPLEMENTATION_WORKDIR="$SCRATCH/role-loop-implementation" "$BUN" "$HOSTSRC/tests/test-role-loop-implementation.ts"
section role-loop-quality 1 "role-loop-quality suite (the Quality role process loop — the fifth of the six role loops: the Quality loop is a named configuration of the lead-loop skeleton (its thread table in workflows/library/role-loops.ts as QUALITY_LOOP, its boot skill in docs/skills/quality.md) — two lead jobs, both independent, both firing on the round cron (2 hours by day, 4 hours by night, Pacific): verify-build (verify Implementation's builds by the independent read — grounding, copy audit, diffs read in full, the section re-run by a verification worker per build in a fresh resume dir whose evidence the lead reviews, tsc NOT re-run by Quality — and hand them back READY or NOT READY) and self-review (the hourly self-review, the lead's own job); the loop calls into no focused workflow, so its dispatch table is empty and it never dispatches — the section re-run is done by a verification worker the lead spawns per build, not a dispatched workflow; the batch verification and the fix-round verification are on-demand OUT of the loop (a job of each kind is refused); the interrupt protocol lives once in the shared implementation (queued waits for a job boundary and the loop continues, interrupt finishes the current trap then stops with verdict interrupted, kill is emergency-only and the job re-queues on its lease, every interrupt names the order it countermands, acks carry the stop point + job state, an invalid interrupt is recorded unacked and never applied); tests run only against scratch trees, never the live tree or the real goal hidden files)" \
  env ROLELOOPQUALITY_WORKDIR="$SCRATCH/role-loop-quality" "$BUN" "$HOSTSRC/tests/test-role-loop-quality.ts"
section role-loop-knowledge 1 "role-loop-knowledge suite (the Knowledge role process loop — the sixth of the six role loops: the Knowledge loop is a named configuration of the lead-loop skeleton (its thread table in workflows/library/role-loops.ts as KNOWLEDGE_LOOP, its boot skill in docs/skills/knowledge.md) — two lead jobs, both independent, both firing on the round cron (2 hours by day, 4 hours by night, Pacific): keep-current (maintain the project's memory each round — check whether the GOAL.md current-state lines, the BACKLOG.md record, and the design docs reflect the current state, and update what drifted) and self-review (the hourly self-review, the lead's own job); the loop calls into no focused workflow, so its dispatch table is empty and it never dispatches — the blind A/B rubric instrument is Knowledge's analytical tool, not a dispatched workflow; there is NO build-verification thread in this loop (Knowledge does not verify builds — Quality is the sole verifier; Implementation self-verifies first); the landing review and the rubric instrument run are on-demand OUT of the loop (a job of each kind is refused); Knowledge is retroactive — it reviews after the landing, never before, and never gates it; the interrupt protocol lives once in the shared implementation (queued waits for a job boundary and the loop continues, interrupt finishes the current trap then stops with verdict interrupted, kill is emergency-only and the job re-queues on its lease, every interrupt names the order it countermands, acks carry the stop point + job state, an invalid interrupt is recorded unacked and never applied); tests run only against scratch trees, never the live tree or the real goal hidden files)" \
  env ROLELOOPKNOWLEDGE_WORKDIR="$SCRATCH/role-loop-knowledge" "$BUN" "$HOSTSRC/tests/test-role-loop-knowledge.ts"
section daily-brief 1 "daily-brief suite (BRA-274: the daily brief workflow runs the 05:30 prompt / 06:30 aggregate / 07:00 brief phases — one phase per cron, crons stay as triggers; it sends no messages, the prompt payloads and the 07:00 delivery payload return in the report for the launcher; the aggregate derives decisions-needed (every needs_pm, roster order, attributed), must-know (Director-supplied run.mustKnow, then the PM report's optional mustKnow, then the first decision), risks (every solutions[].problem), per-lead sections (status + numbers with trend arrows vs the prior day) and the Director's own report (overall state from the goal notes, what changed from the ledger + status changes, what is next from the backlog + predictions) deterministically, and renders the dated HTML brief from the aggregation with the Nov 21 template structure; a missing lead report is noted with the reason named and never blocks the brief; all lead-report fields except lead and date are optional — an absent optional field is empty, never invalid; a wrong shape on a present field is invalid and recorded missing-with-reason; the brief phase validates the aggregation's date before rendering and refuses loudly on a missing or wrong-date aggregation; the predictor record is read and logged, never scored; owner is required, never assumed from the launcher; cancel is check-then-act before any read or write; dry-run writes nothing)" \
  env BRA274_WORKDIR="$SCRATCH/daily-brief" "$BUN" "$HOSTSRC/tests/test-bra274.ts"
section land-queue 1 "land-queue suite (BRA-261: the land queue workflow is the file's single writer — it orders the landing queue from the queue file (ready first by ready_at ascending, then blocked, then paused, then landed as history; order reassigned 1..N), demotes a ready entry whose verification failed or is missing to blocked with the failure named in the notes, never promotes on its own, applies caller updates by issue before ordering (an unknown issue refuses the run), reads/writes via exec traps in the dispatch pattern (base64 chunks + temp + rename + read-back, never trap stdout, never Buffer), and carries the settled MergeAuthorization from merge.ts verbatim; cancel is check-then-act before any read or write; a null/absent run is refused, never dereferenced; dry-run orders and writes nothing, the file byte-identical after)" \
  env BRA261_WORKDIR="$SCRATCH/land-queue" "$BUN" "$HOSTSRC/tests/test-bra261.ts"
section overlap 1 "overlap suite (r3 speed batch: the land queue's overlap trigger — when a land-queue entry enters Quality/merge (status pending_qa or ready), the next item in the settled order becomes assignable for build when its claimed file list is disjoint from the current item's; the trigger reads the settled order from the run input, never a hardcoded next item; a missing file list is undeterminable and refuses the overlap (refuse-then-wait); overlapping files refuse with the shared files named; the assignment is build-only with the tier-1 running during the overlap (the full form, bounded by the re-tiering in live) and the copy fresh as of the run's now; the landing stays serial and merge.ts is untouched — the merge's conflict check refuses a mid-build landing on the same files; an interrupted Quality/merge item yields no assignment on the next pass)" \
  env BRAOVERLAP_WORKDIR="$SCRATCH/overlap" "$BUN" "$HOSTSRC/tests/test-bra-overlap.ts"
section rebase 1 "rebase suite (BRA-262: the rebase workflow brings a copy onto the latest tree before merging — the three-way diff comes from the merge workflow's own sparse-diff script, each copy-changed file is classified with classifyMergeFile, a conflict (both sides changed the file differently) refuses loudly before anything is written with the conflicting files named and the copy's manifest byte-identical, a clean rebase re-records the manifest against current live in-shell (live hashes, temp + rename, the record-copy-manifest.sh format) and verifies it by re-running the sparse diff (every entry must have base == live), a manifest already current reports rebased and writes nothing, a baselines change is not a rebase conflict; the rebase never writes live and never merges; cancel is check-then-act before any read or write; dry-run plans and writes nothing)" \
  env BRA262_WORKDIR="$SCRATCH/rebase" "$BUN" "$HOSTSRC/tests/test-bra262.ts"
section test-batching 1 "test-batching suite (BRA-263: the test-batching workflow verifies a stack of changes passes together without re-verifying each change from scratch — it runs the named higher-tier suites per change, batched, and reports per change (change, suite, pass/fail, log path) plus the stack verdict (all passed, or the failing change + suite named); a failed change never rides a passing stack; per-suite results are recorded incrementally (atomic write per suite) so a resumed batch skips completed suites; the workflow does not edit the queue file, it returns per-change results for the caller to apply; cancel is check-then-act before any run; dry-run plans and writes nothing)" \
  env BRA263_WORKDIR="$SCRATCH/test-batching" "$BUN" "$HOSTSRC/tests/test-bra263.ts"
section bra251 1 "dependency mapping suite (BRA-251: the dependency-mapping workflow persists triage's ranked queue into the dependency graph the scheduler reads — nodes are the queue items with their rank, edges are dependsOn/blocks from the items' lists plus derived conflict edges for ready/gated items sharing a non-unknown codeArea; the graph is a pure function of the queue, so the same queue yields the byte-identical graph; a bun graph script reads the queue + GOAL.md from disk and writes a dated graph JSON + a stable dependency-graph.json atomically, returning only a one-line summary — the graph itself never crosses a trap boundary; owner is required and never assumed from the launcher; cancel is check-then-act before the write step)" \
  env BRA251_WORKDIR="$SCRATCH/bra251" "$BUN" "$HOSTSRC/tests/test-bra251.ts"
section bra252 1 "daily queue feed suite (BRA-252: the daily-feed workflow publishes the prioritized queue the fleet works from each day, derived from the triage ranked queue + the dependency graph + GOAL.md — ready + gated-but-speculable items in queue rank order, each carrying conflictsWith from the graph's conflict edges; blocked/parked are counted, never fed; a missing graph refuses loudly; the graph's triageId must match the queue's; feed items whose GOAL.md position disagrees with their rank carry a drift note in triage's categories, feed items only; tests use a hand-built graph fixture, never Worker C's output)" \
  env BRA252_WORKDIR="$SCRATCH/bra252" "$BUN" "$HOSTSRC/tests/test-bra252.ts"
section bra160 1 "dynamic scheduler suite (BRA-160: the OS thread scheduler — owner-routed dispatch in DispatchScheduler (shared queue with an owner tag: decide owner-only, job/exec owner-preferred with work-stealing from the deepest other-owner queue, priority dominating owner preference, serial-commit lock on spec merge), dead-owner detection via GET /owners + pure detectDeadOwners (lease expiry primary, Director supervision secondary, Director-settled), reassignment via POST /reassign-run + the reassignRun workflow (retags queued + running jobs in place, including any pending decide, and updates the queue + registry run records; deduped jobs carry the NEW tag on re-dispatch — 2611dee1); owner required, never assumed from the launcher; cancel is check-then-act before the reassign step)" \
  env BRA160_WORKDIR="$SCRATCH/bra160" "$BUN" "$HOSTSRC/tests/test-bra160.ts"
section bra213 1 "long-lived workers suite (BRA-213: workers are long-lived looping sub-agents owned by a lead — stable worker id + owner session presented at get-job (the server records the owner, last presentation wins), idle timeout 30 minutes by default with a lead override, clean shutdown on lead close (finish the in-flight job, then exit; a closed worker never claims another job), the worker registry via GET /workers + POST /register-worker + POST /close-worker (owner + spawned-at + last-seen + status alive/idle/closed/dead, dead derived never self-reported; a worker with no owner is refused at registration); the manageWorkers workflow (register/list/close); NOT persisted — no memory file, no chat session; a killed worker's leased job re-queues on lease expiry and completes on another worker — the kill test proves it; owner required, never assumed from the launcher; cancel is check-then-act before the lifecycle step)" \
  env BRA213_WORKDIR="$SCRATCH/bra213" "$BUN" "$HOSTSRC/tests/test-bra213.ts"
section bra214 1 "large trap result suite (BRA-214: a trap result at or above the 64KB inline threshold travels file-backed (agentts-file: marker, BRA-171) and must not crash the C host on resume — the crash was a stale pre-BRA-171 binary JSON-parsing the marker (SyntaxError: unexpected token: 'agentts'); the C host now prints its source hash via durablets version (Makefile bakes sha256(durablets.c + durablets.h)), and the TS host verifies it once per Host before the first file-backed delivery, failing loudly with a named BRA-214 error on any mismatch (including unknown — a binary built without the flag); the 64KB inline threshold is intentional (half Linux's 128KB MAX_ARG_STRLEN) and stays; a new explicit bound caps file-backed results at 16MB, above which the delivery fails loudly naming the limit before any file is written or resume spawned; the regression test drives a large exec trap at 59,561 B and 64,111 B (Quality's sizes), 66,000 B, 162,000 B (real-manifest size) and 1,000,000 B, plus a hostile stale-binary case and a cross-shift kill-and-resume case)" \
  env BRA214_WORKDIR="$SCRATCH/bra214" "$BUN" "$HOSTSRC/tests/test-bra214.ts"
section bra176 1 "dispatch suite (BRA-176: the dispatch workflow matches task kinds to the workflows that run them — an explicit switch on the task's triage tag (bare name or workflow:<name> label) builds each routed run's two-layer input from the task's fields and writes the routing handoff JSON the scheduler consumes (atomic write + read-back, in base64 chunks so the routing table never crosses a trap boundary); it never submits runs, never calls sub-workflows in-run, never creates queue entries — the §D no-submit check proves the queue byte-identical and no jobs enqueued; only READY tasks route (gated/blocked/parked refuse with the reason named), every routed task carries a caller-supplied assignment whose owner must be a looping session per the roster, tasks process in input order, never re-sorted; owner required, never assumed from the launcher; cancel is check-then-act before the write step)" \
  env BRA176_WORKDIR="$SCRATCH/bra176" "$BUN" "$HOSTSRC/tests/test-bra176.ts"
section bra178 1 "garbage collection suite (BRA-178: GC reclaims finished runs after the retention window (project.retentionDays, default 30 days from the ledger record's finishedAt) — archive before delete to <stateDir>/archive/<runId>/ (journal + run entry + run.json with the queue entry + ledger record + frozen hash), then delete the live queue entry + journal + work dir + per-run blobs, verify the paths are gone, then append exactly one collected record to the append-only ledger (never delete a ledger line); kept runs (agentts run --keep) are never collected, queued/running/held runs never, at any age; frozen closures are never deleted (shared, content-addressed); idempotent — a second run reclaims nothing and appends no duplicate collected record; a corrupt journal or queue entry refuses the whole run, nothing deleted; owner required, never assumed from the launcher; cancel is check-then-act before any collection)" \
  env BRA178_WORKDIR="$SCRATCH/bra178" "$BUN" "$HOSTSRC/tests/test-bra178.ts"
section throughput-report 1 "throughput report suite (BRA-247: the throughput-report workflow reads the run ledger tail, the audit baselines file, the land queue and the merge reports, and reports tasks completed, landings, median pickup-to-landed, median verify time, the cost of a kill and the stalled steps for one day — the Director's counting rule: a task counts when it is completed verified work, landings listed separately, nothing double-counted; verify time is the merge report's suite.elapsedMs; pickup is the copy creation time (the copy's manifest copiedAt, else the copy dir mtime; earliest copy wins); the run-to-item join attributes build time and window membership when the runId's middle key equals the issue key after normalization; a close time counts only as closed <ISO> in the queue notes; a missing source is reported with the reason named, never a refusal; an entry whose only defect is an unknown status is skipped-with-reason and named, and a pending_qa entry is counted as pending and shown as awaiting Quality; the ledger tail is byte-capped and reports printed/total; owner required, never assumed from the launcher; cancel is check-then-act before any read or write; dry-run plans and writes nothing)" \
  env BRA247_WORKDIR="$SCRATCH/throughput-report" "$BUN" "$HOSTSRC/tests/test-bra247.ts"
section bottleneck-detect 1 "bottleneck detection suite (BRA-248: the bottleneck-detect workflow re-derives 247's decomposition from the same sources, cross-checks it against 247's report when one is supplied, identifies the bottleneck as the component with the largest median share of pickup-to-landed (machine-down overrides at share 1.0, below 0.5 no single stage dominates, no complete decomposition means unknown), evaluates Brandon's P0 bar (expected ETA saving = probability x share x median pickup-to-landed x items blocked must beat the fix cost), and files a P0 with numbers to BACKLOG.md only when a throughput stage of the machine is the bottleneck and the bar passes — never a second filing while the first is unanswered; a bottleneck that is not a stage, or that fails the bar, is reported, not filed; owner required, never assumed from the launcher; cancel is check-then-act before any read or write; dry-run plans and writes nothing)" \
  env BRA248_WORKDIR="$SCRATCH/bottleneck-detect" "$BUN" "$HOSTSRC/tests/test-bra248.ts"
section server-restart 1 "server auto-restart suite (BRA-245: the server-restart workflow detects a down worker server or a dead tick with pending work, restarts the server once with the standing command, and verifies /health answers ok:true within 30 attempts one second apart — a restart that is not verified is reported as not-verified, never as up; an already-up server is verified only, never restarted; a stale tick with the server up is reported with the tick agent's restart named as the watchdog cron's job, never a server restart; one run makes at most one restart attempt; the trigger is a 15-minute cron invoking the CLI; owner required, never assumed from the launcher; cancel is check-then-act before any read or write; dry-run plans and writes nothing)" \
  env BRA245_WORKDIR="$SCRATCH/server-restart" "$BUN" "$HOSTSRC/tests/test-bra245.ts"
section vm-recovery 1 "VM-replacement recovery suite (BRA-246: the vm-recovery workflow detects a VM replacement from the boot-id record it writes itself (first run establishes the record, never a replacement), restarts the server with 245's helpers and verifies /health, then classifies every queue entry stranded at running by mirroring the engine's classifyStrandedEntry evidence (journal lifecycle, registry rc, snapshot blob) and names the resume dir + resume point per run — suite runs resume via run.sh --resume-dir at the first unfinished tier-1 section, workflow runs via the queue drive from the blob; a run with no resume dir recorded is could-not-resume with the reason named, never silently dropped; the trigger is a systemd user unit delivered to the state dir and enabled once by hand; the workflow never drives the resumes itself; owner required, never assumed from the launcher; cancel is check-then-act before any read or write; dry-run plans and writes nothing)" \
  env BRA246_WORKDIR="$SCRATCH/vm-recovery" "$BUN" "$HOSTSRC/tests/test-bra246.ts"
section push 1 "push manifest + push suite (BRA-260: the push workflow rebuilds the push manifest from the dev baseline, verifies every file against origin, pushes to dev, verifies what landed via the GitHub API, and reports back with the commit — under Landing's landing authorization, never a per-push Brandon approval; a file that doesn't match origin refuses loudly and nothing is pushed; a push the API can't confirm is reported as not-verified, never as landed; an interrupted push verifies what landed before retrying, never blind-retry; a held push reports the hold and stops; the queue file is never rewritten; owner required, never assumed from the launcher; cancel is check-then-act before any read or write; dry-run plans and writes nothing)" \
  env BRA260_WORKDIR="$SCRATCH/push" "$BUN" "$HOSTSRC/tests/test-bra260.ts"
section dual-report 1 "dual-report verification suite (BRA-256: the dual-report workflow re-verifies a fixed item end to end by driving the test-batching workflow in-run as a child run, and dual-reports the verdict to the owning lead's chat AND to the Director in the same run — never only in Quality's own chat; a FAIL names the failure + evidence in both payloads; an unable-to-verify item is reported with the reason named, never dropped; an item with no owning lead goes to the Director, recorded; the workflow never files a bug and never packages a handoff; owner required, never assumed from the launcher; cancel is check-then-act before any read or write; dry-run plans and writes nothing)" \
  env BRA256_WORKDIR="$SCRATCH/dual-report" "$BUN" "$HOSTSRC/tests/test-bra256.ts"
section bra175 1 "queue-drive self-deadlock suite (BRA-175: POST /queue/run drove the queue with a Host inside the server process, so the muse adapter's sync calls to its own server — /health, /enqueue, /job-status — timed out against the blocked event loop; the server now drives the queue in a child process, so its loop stays free and the pool path works as the CLI path does; a muse run driven only through POST /queue/run completes with a live pool verdict)" \
  env BRA175_WORKDIR="$SCRATCH/bra175" "$BUN" "$HOSTSRC/tests/test-bra175.ts"
section bra180 1 "workers-config queue-drive suite (BRA-180: BRA-175 moved the queue drive into a child process but driveQueue spawned it with --workers-config and no --adapter, so makeHost defaulted the child to mock and refused the config — every drive on a --workers-config server failed before runQueue ever ran; the child now carries --adapter direct, and a direct run driven only through POST /queue/run on a --workers-config server completes with the worker script's live result)" \
  env BRA180_WORKDIR="$SCRATCH/bra180" "$BUN" "$HOSTSRC/tests/test-bra180.ts"
section bra171 1 "E2BIG trap-result delivery suite (BRA-171: a trap result whose JSON exceeds Linux's 128KB single-argv cap failed the resume spawn with E2BIG, so the run could not be resumed — the bench section's ~230KB result was undeliverable; results at or above 64KB now travel through a scratch file the C host reads, small results stay inline, both deliver paths covered, a missing file fails loudly)" \
  env BRA171_WORKDIR="$SCRATCH/bra171" "$BUN" "$HOSTSRC/tests/test-bra171.ts"
section bra179 1 "E2BIG job-input spawn suite (BRA-179: a job input whose JSON exceeds Linux's 128KB single-argv cap failed the worker spawn with E2BIG — the direct adapter and the pool worker-loop both passed the payload inline, and the muse adapter's sync curl --data did too; inputs at or above 64KB now travel through a scratch file with the agentts-file: marker, small inputs stay inline, all three worker scripts plus the pool fixtures read the marker, a missing file fails loudly; the two-full-page judge job that broke the first rubricReview run now completes)" \
  env BRA179_WORKDIR="$SCRATCH/bra179" "$BUN" "$HOSTSRC/tests/test-bra179.ts"
section bra174 1 "spawnSync stdout cap suite (BRA-174: Bun/Node spawnSync caps captured stdout at ~1MB by default, so anything larger failed the spawn with ENOBUFS — the three big arXiv list pages always failed fetchText's curl-first path and every discover relied on the Bun fetch fallback; the spawn sites that can realistically exceed the cap now pass maxBuffer 16MB, with the per-site audit in tests/test-bra174.ts)" \
  env BRA174_WORKDIR="$SCRATCH/bra174" "$BUN" "$HOSTSRC/tests/test-bra174.ts"
section bra111-runner 1 "trial-runner seen-state suite (BRA-111: briefing-prep copied the seen list from a hardcoded live path, so a trial could only dedupe against the frozen pre-cron state by swapping the live file out — a crash mid-run would leave the frozen state in place and corrupt every later cron dedupe; prep now takes an optional seen source, threaded through BriefingInput.seenSourcePath, and the cron path omits it and behaves byte-identically)" \
  "$BUN" "$HOSTSRC/tests/test-bra111-runner.ts"
section bra111-concision 1 "deterministic concision score suite (morning-report rubric v0.3's recorded score — the gate's rubric leg: the mean of length, number-density, and subsection-coverage, threshold 0.8 — was named as the replacement for the retired stem-presence mean but no concisionScore implementation existed; the scorer now lives in workflows/library/concision.ts and this suite pins its band boundaries plus the real Nov 20-22 editions, byte-identical fixtures: trials 1.00 pass, crons 0.58 fail)" \
  "$BUN" "$HOSTSRC/tests/test-bra111-concision.ts"
section bra166 1 "workflow efficiency audit suite (BRA-166: the bench had a tighten-only ratchet for the C-host suite, but no equivalent existed for workflows — a workflow could get slower or more token-hungry across releases and nothing flagged it; the audit reads the BRA-165 ledger, keeps per-workflow baselines (median active wall clock + tokens per run) under <stateDir>/ledger/, flags a confirmed regression with numbers, tightens baselines automatically on sustained improvement, and loosens only by a human decision with a recorded reason; tokens stay explicit unknown until an adapter reports them)" \
  env BRA166_WORKDIR="$SCRATCH/bra166" "$BUN" "$HOSTSRC/tests/test-bra166.ts"
section bra50 1 "named-agent routing suite (BRA-50: a name is a persistent identity bound to one worker id, resolving to whatever session currently holds the agent — the registration binding at POST /register-worker, the targetName trap-arg field resolved by the host at enqueue to targetSession, and the reassign rewrite re-resolving the name in place; an unknown or closed name refuses loudly at enqueue, a dark name still resolves to its last-seen session and is named in the GET /names/:name report, and a decide-by-name is name-only, never stolen)" \
  env BRA50_WORKDIR="$SCRATCH/bra50" "$BUN" "$HOSTSRC/tests/test-bra50.ts"
section bra161 1 "self-improving microarchitecture suite (BRA-161: the run ledger (BRA-165) supplies per-run stage times and the efficiency audit (BRA-166) supplies the bottleneck calls, but nothing turned them into microarchitecture revisions — the proposer reads the ledger, runs the audit in-memory, and derives ordered revision proposals (stage-split for a latency FAIL, cache for a tokens FAIL, dispatch-rule for failing runs), each carrying the predicted measured effect and the measurement that closes it; a proposal that removes or weakens a safety check is flagged and stays out of the ready list; the mechanism never self-applies — proposals are written append-only to <stateDir>/ledger/microarchitecture-proposals.jsonl for the lead + Quality gate to dispose of, and the audit's baselines file is read, never saved, by the proposer)" \
  env BRA161_WORKDIR="$SCRATCH/bra161" "$BUN" "$HOSTSRC/tests/test-bra161.ts"
section bra170 1 "audit-driven workflow revisions as a standing loop suite (BRA-170: the proposer (BRA-161) derives revision proposals and the audit (BRA-166) measures workflows, but nothing made the cycle routine — the loop runs one data-gated cycle per day (cron invoking the CLI), audits, proposes, and closes each open proposal against the fresh audit (helped when the audit passes, not-helped after 3 consecutive open cycles, unmeasured cycles not counting); the closure is the contract's superseding appended line in the proposals file (same proposalId, status closed, outcome helped/not-helped, plus the closing measurement), applied via the BRA-161 close function (`closeProposal`); `closePending` is only the fallback for a snapshot lacking the close function — the loop never hand-rolls the close line and never self-applies; the loop file holds cycle records only)" \
  env BRA170_WORKDIR="$SCRATCH/bra170" "$BUN" "$HOSTSRC/tests/test-bra170.ts"
section bra162 1 "mock-mode briefing without judgmentsPath suite (BRA-162: the workflow passed judgmentsPath into the judge job even when no verdicts file existed, and the trap JSON boundary rejects undefined — a mock run with no judgments file died at the judge step; the judge job now omits the key when absent and the mock adapter's neutral-5 fixture carries the run; the with-judgments trial run selects identically)" \
  env BRA162_WORKDIR="$SCRATCH/bra162" "$BUN" "$HOSTSRC/tests/test-bra162.ts"
section bra165 1 "workflow run ledger suite (BRA-165: the cost model records per-call-site wall-time actuals and tier timings are recorded per run.sh section, but nothing aggregates per-run totals and nothing records tokens anywhere — a terminal run now leaves one record in <stateDir>/ledger/run-ledger.jsonl with wall clock, trap/job counts, and tokens as reported (explicit null when none report: the complete-job payload carries no token counts and no adapter reports them today); the scheduler can rank queued work by ledger cost via rankQueueByLedgerCost)" \
  env BRA165_WORKDIR="$SCRATCH/bra165" "$BUN" "$HOSTSRC/tests/test-bra165.ts"
section bra169 1 "per-workflow token budget suite (BRA-169: the global quota caps tokens per hour across the pool, but nothing caps what ONE workflow may spend on a single run — a budget is recorded per workflow (seeded from the BRA-166 audit tokens threshold, or by hand with a reason) in <stateDir>/ledger/workflow-token-budgets.json, and Host.enqueue checks it at dispatch against the expected cost (caller estimate, else the BRA-165 ledger median): over budget the run holds (not splittable), splits (splittable, pieceCount named), or escalates (>3x budget, the audit multiple); a workflow with no recorded budget is refused once enforcement is armed, never defaulted to unlimited; an unknown expected cost holds — unknown is never zero; a held run is released by releaseBudgetHold only when it fits)" \
  env BRA169_WORKDIR="$SCRATCH/bra169" "$BUN" "$HOSTSRC/tests/test-bra169.ts"
section bra126 2 "phase-review diagnosis suite (BRA-126: a failing phase review diagnoses its root-cause level itself — work / workflow / rubric, possibly several at once — with a reason and a fix routing per level, carried into the template result; a three-level failure is named as all three; a converged review gets no diagnosis)" \
  env BRA126_WORKDIR="$SCRATCH/bra126" "$BUN" "$HOSTSRC/tests/test-bra126.ts"
section bra98 1 "lazy journal loading suite (BRA-98: construction loads no journals — a corrupt line is not discovered until the run is first accessed, first access loads + quarantines, append works for loaded and unloaded runs, underscore run ids load correctly)" \
  env BRA98_WORKDIR="$SCRATCH/bra98" "$BUN" "$HOSTSRC/tests/test-bra98.ts"
section rubric 2 "rubric-review suite (rubric-rubric: rubricReview library workflow — TextRubric inline/file resolution, three-judge + fix loop carrying open-ended feedback, reference-examples enforcement, negative-control weak rubric scores 0 then converges, meta-rubric self-scores 1.0)" \
  env RUBRIC_REVIEW_WORKDIR="$SCRATCH/rubric-review" "$BUN" "$HOSTSRC/tests/test-rubric-review.ts"
section bra134 1 "snapshot convert suite (BRA-134: agentts snapshot convert converts a suspended run's snapshot from one dquickts engine build to another by strip-and-recompile — the old snapshot's bytecode cells are recompiled from their recorded sources with the new engine's compile helper, re-linked into the old snapshot (atoms, cpool, frame pcs), and the state dir rewritten under the new engine version + format identity — so the run resumes under the new engine with the same result; a snapshot already at the target version is reported as already-converted, not rewritten; all 7 fault-matrix cases refuse loudly with exit 2, no output, no state touched; the e2e proves the converted run resumes with the identical result (RIGHT/7) while the unconverted copy is refused by the BRA-132 format gate)" \
  env BRA134_WORKDIR="$SCRATCH/bra134" "$BUN" "$HOSTSRC/tests/test-bra134.ts"
section bra153 1 "direct handler tests suite (BRA-153: direct in-process handler tests for the six driver endpoints — driveQueue, deliverResult, queueList, deliveries, escalate, deliverGate — measured by branch-exercise count over their 20 decision points, 0/20 before, 20/20 after; covers the 409 lock refusal, the 500s, workers-config loading, failed/done/idempotent deliveries, the escalate host-throw branch, and the fork-suspended deliverGate 400 the e2e said no deterministic workflow produces)" \
  env BRA153_WORKDIR="$SCRATCH/bra153" "$BUN" "$HOSTSRC/tests/test-bra153.ts"
section alarm-check-watchdog 1 "alarm-check watchdog suite (defect 12: the fleet-health alarm check writes its verdict to a per-run file, but six checks ran and wrote nothing — 17:22, 18:52, 20:52, 22:52, 23:22 Nov 23 and 19:22 Nov 24 — and a missing file was only caught if someone looked for it; the watchdog script checks, for each run that fired, whether its per-run file exists under either filename pattern the writer uses — alarm-check-* and fleet-ops-alarm-check-* — and fails loudly naming the missing runs; a run is missing only when the cron run history says it fired, so an empty 30-min slot where no run fired is never flagged; the test proves the pure check on fixture dirs, the CLI exit codes, and the real-record probe read-only — the six missing instances detected, the 05:22/05:52 control present)" \
  env ALARMCHECKWATCHDOG_WORKDIR="$SCRATCH/alarm-check-watchdog" "$BUN" "$HOSTSRC/tests/test-alarm-check-watchdog.ts"
section role-targeted-traps 1 "role-targeted traps suite (no Linear issue exists for this change while the workspace is at its free-plan issue limit; the filing is BACKLOG.md heading 'Unfiled: role-targeted traps — a trap names a role, the runtime resolves it to a session (High)': a trap names a handler slot, the enqueue path resolves it in two hops — slot to role via run-input overrides with the fleet's standard slot-to-role map as the default, then role to session via the roster <stateDir>/lead-roster.json, live-checked against the worker registry — and refuses loudly at launch on an unbound slot, a missing roster entry, or a dead session; only the coordinator or a Director-launched workflow may enqueue a slot-targeted trap (Option A, Director Nov 22); incident traps default to priority 2 (high) and outrank the role's loop work, which is deferred, never dropped; the coordinator is a Director-owned looping sub-agent driving cross-role workflows from the incident record (replaceable — a new coordinator resumes from the record with no step re-run and no step missed); the roster-staleness watch is Fleet Ops' alarm check (30-minute bound, repair is the lead's boot re-write) and the coordinator-death watch is the Director's loop (5-minute bound, the replacement is started as a job); a generic workflow names slots only and runs in a second fleet with zero role names and zero session IDs in the workflow file; owner is required and never assumed from the launcher; cancel is check-then-act before any step; dry-run plans and writes nothing)" \
  env ROLETRAPS_WORKDIR="$SCRATCH/role-targeted-traps" "$BUN" "$HOSTSRC/tests/test-role-targeted-traps.ts"
section main-breakage 1 "main-breakage incident-response suite (no Linear issue exists for this change while the workspace is at its free-plan issue limit; the filing is BACKLOG.md heading 'Unfiled: main-breakage incident-response workflow — a broken main is handled by prose, not a workflow (High)': a worker discovers main is broken from a prior change that got through without passing the tests, and the main-breakage workflow orchestrates the nine stages — freeze the land queue (Landing), confirm the breakage (Quality reproduces it), bisect to the offending change (Landing), fix (Implementation, revert by default), verify (Quality, fresh tier-1), land (Landing, normal chain), measure time-to-green (Fleet Ops), post-mortem (Knowledge, follow-ups filed not noted), report to the Exec (Director, the same turn the breakage is confirmed) — with no hand-operated stage and no step missed; each dispatch stage enqueues a slot-targeted trap to the responsible lead's handler slot (the role-targeted-traps mechanism, slot → role → session; the umbrella is a Director-launched workflow, so it enqueues with slotCaller director-launched — Option A, Director Nov 22); the incident record at <stateDir>/incidents/<incidentId>.json is the durable cross-shift state (a re-run resumes at the first unrecorded stage, never restarts); the freeze is applied first at declaration (the safe default) via a marker file <stateDir>/land-queue-frozen.json + frozen: true in the record, lifted when the fix lands or when a false report is refused; the guardrails refuse loudly (no merge while red, no fix lands without a Quality PASS, the post-mortem is not skipped — the verdict is not recovered until its follow-ups are filed); the workflow sends no messages, it returns the Exec-report payload at confirmation and the landing-report payload at landing for the launcher to send; owner is required and never assumed from the launcher; cancel is check-then-act before any step; dry-run plans and writes nothing)" \
  env MAINBREAKAGE_WORKDIR="$SCRATCH/main-breakage" "$BUN" "$HOSTSRC/tests/test-main-breakage.ts"
section director-loop 1 "director-loop suite (BACKLOG.md heading 749 'Unfiled: Director loop as a lead workflow — every merge verified, every issue closed, every report read/judged/relayed by hand (High)': a standalone lead workflow encoding the Director's loop — verify the merge report from the delivery file, close the issues in Linear (save_issue to Done; file-first when Linear is unavailable), read and judge the leads' hourly reports (the Director decides in its session and carries the judgment in the input; the workflow never invents a judgment — a report with no judgment is surfaced, never judged here), relay the landing report to four leads and the judgment payloads, and deliver the hourly exec report to Brandon as a full visible message; every handoff arrival it claims is verified from the chat's turns by verifyHandoffArrival, never from a report's prose, never with an invented timestamp (the Nov 25 misread case — Fleet Ops' 07:19 report inventing 'did arrive (07:00:09)' for the 06:52 check handoff — is the replay); the round record persists across a replacement; cancel is check-then-act; dry-run plans and writes nothing)" \
  env DIRECTORLOOP_WORKDIR="$SCRATCH/director-loop" "$BUN" "$HOSTSRC/tests/test-director-loop.ts"
section four-alarm-check 1 "four-alarm-check suite (BACKLOG.md heading 616 'Unfiled: Fleet Ops four-alarm check as a lead workflow (Low, re-ranked High within the r3 loop-workflows batch)': a standalone lead workflow encoding the Fleet Ops lead's hand-run four-alarm check — (1) build in flight, (2) next item briefed and ready, (3) any lead idle over 30 minutes waiting on a person, (4) time since the last landing vs the ~7h bar in waking hours, plus the server health check and the PID watch line appended to server-pid-watch.txt; on any trip, message the Director at once with the numbers and who blocks what; on a clean check, stay silent and append the PID watch line; the anti-noise rule — no landing and no build activity for over 12 hours is parked, not stalled; if unsure, alarm; the workflow watches, it never restarts the server, recovers a VM, or files a P0; the launcher carries the lead chats, GOAL.md, and Linear state in the input — the workflow verifies from the carried state, never invents a turn, a landing, or a primed item; a down server is a trip (the server-down exception), not a refusal; a VM replacement that interrupted a build in flight is an exception the Director is messaged about; the check record persists across a replacement and a re-run resumes at the first unrecorded step, never re-appends the PID line; cancel is check-then-act; dry-run plans and writes nothing)" \
  env FOURALARMCHECK_WORKDIR="$SCRATCH/four-alarm-check" "$BUN" "$HOSTSRC/tests/test-four-alarm-check.ts"
# No WORKDIR is passed: the test's workdir must live under the
# workspace overlay ($HOME/workspace/tmp), not under $SCRATCH — its
# mid-run degrade check mounts a full tmpfs over /tmp in a private
# namespace, and a $SCRATCH path under an explicit /tmp TMPDIR would
# be hidden there. The test mkdtemps under the overlay itself and
# removes its workdir when done.
section tmp-hygiene 1 "/tmp hygiene suite (BACKLOG.md heading 9633 'Unfiled: /tmp hygiene — the tier-1 runner / merge driver cleans scratch on success, or runs use a workspace overlay (High)': /tmp is a 512M tmpfs and the runner's bra44.* scratch (~49M per run) accumulated there until a full /tmp failed a full tier-1 (Dec 5: 18 sections never started) and a second 98% reading threatened the next driver spawn; a direct run.sh invocation with no TMPDIR now defaults it to the workspace overlay ($HOME/workspace/tmp, the same dir the resume base already uses) instead of /tmp, exported so bun, the C host build, and the mock/durablets runners inherit it — an explicitly set TMPDIR is honored unchanged; the runner already cleans its scratch on success and keeps + names it on failure (its EXIT trap), and the test pins that half too; the mid-run degrade check replays the cascade in a private mount namespace with /tmp 100% full and the run still passes)" \
  "$BUN" "$HOSTSRC/tests/test-tmp-hygiene.ts"
section drive-watcher 1 "drive-watcher suite (BACKLOG.md heading 9594 'Unfiled: drive-watcher workflow — alarm the Director when the queue says running but no live process is advancing the drive (High)': one poll names unrecorded deliveries (trigger verification + record + relay in the trigger turn) and stale running drives (queue running, no ps line naming runId/resumeDir, progress.jsonl stale or absent); watcher state is the cross-shift record — a restart never double-fires a delivery; recorded delivery hostile case and dry-run-records-nothing pinned; thin workflow + poll script, cadence is the launcher's)" \
  env DRIVEWATCHER_WORKDIR="$SCRATCH/drive-watcher" "$BUN" "$HOSTSRC/tests/test-drive-watcher.ts"
section vendor-gate 1 "vendor dquickts absence gate suite (next-slices 2026-12-23 slice 2: an absent or incomplete dquickts vendor tree — default packages/durablets/vendor/dquickts or the \$DQUICKTS override — is a named VENDOR REFUSED with the re-vendor/DQUICKTS install hint at the first-run gate, before the fingerprint, resume dir, scratch, or C host build; hostile nonexistent/empty-dir/file-not-dir/lib-only/header-only/unpatched-header/garbage-archive/empty-lib trees each refuse named with the missing piece, nothing built or run and no resume/scratch state created, a seeded warm host cache does not bypass the gate, --help/--list need no vendor, the Makefile check-engine refuses the same way; cross-shift the refusal is byte-identical across fresh processes and a subsequent valid \$DQUICKTS run on the same resume base passes — no poisoned state from the refused attempt)" \
  env VENDOR_GATE_WORKDIR="$SCRATCH/vendor-gate" "$BUN" "$HOSTSRC/tests/test-vendor-gate.ts"
section trap-timeouts 1 "agent heartbeat + timeout taxonomy suite (next-slices 2026-12-23 slice 3: per-trap timeouts {scheduleToStartMs,startToCloseMs,heartbeatMs} on job/exec/decide — schedule-to-start queued->dispatch and start-to-close dispatch->settle settle as catchable TrapTimeout throws naming the kind (process adapters kill at the bound, host measures every attempt), heartbeat max progress-signal gap miss PARKS the run held named (queue heartbeatPark + journal trap-timeout parked + inbox heartbeat-timeout + query/status/timeline plain words) with the attempt answer discarded, inbox resume re-queues a fresh attempt; heartbeat in time does not park, synchronous child park holds the parent, hostile 0/negative/non-finite/string/unknown-option/empty/non-object/over-cap/gate-trap/wrapper bounds refused named TrapTimeoutRefusal nothing dispatched; driver SIGKILLed while parked cross-shift still parked named and resume completes exactly once; mock leg; CLI cross-process with real exec)" \
  env TRAP_TIMEOUTS_WORKDIR="$SCRATCH/trap-timeouts" "$BUN" "$HOSTSRC/tests/test-trap-timeouts.ts"
section visibility-query 1 "search attributes / visibility query suite (next-slices 2026-12-23 slice 4: agentts search over indexed run fields — --status/--workflow (basename/suffix/full path)/--min-cost/--max-cost (recorded journal token cost; unknown cost excluded by any cost bound, never 0, --max-cost 0 finds only recorded-0)/--older-than/--younger-than (age from recorded enqueuedAt) ANDed with slice-19 --attr predicates, namespace-scoped no cross-leak, rows carry workflow/enqueuedAt/ageMs/costTokens, empty result explicit rc 0; hostile unknown flag/field, malformed/negative/exponent cost, unitless/garbage age, duplicated flags, conflicting cost/age bounds, bad status, empty workflow refused named VisibilityQueryRefusal nothing returned-as-match, host-direct refusals identical; driver SIGKILLed mid-exec cross-shift fresh-process query over durable queue+journal returns same matches, restart completes exactly once; CLI cross-process with real exec)" \
  env VISIBILITY_QUERY_WORKDIR="$SCRATCH/visibility-query" "$BUN" "$HOSTSRC/tests/test-visibility-query.ts"
section durability 1 "durability modes suite (next-slices 2026-12-23 slice 6: per-run sync/async tradeoff named at submit --durability — sync default unchanged (journal written as it happens, fsync at suspension/terminal, driver SIGKILL loses no recorded step, exactly-once restart), async batches journal appends in driver memory (flush at batch bound/terminal/cancel/graceful shutdown, suspension fsyncs deferred) surviving clean exit with every record present; async SIGKILL loses the unflushed tail observably and recovery restarts from input reusing recorded trap answers, re-running unrecorded steps, named durability-recovery in journal/status/timeline/query, torn tail quarantined named never corrupt silently; mode recorded on queue entry, query/status/timeline plain words, inherited by detached+sync children/forks/replays/continue-as-new successors; hostile garbage/unknown/duplicated/missing mode and flag on wrong verbs refused named nothing enqueued, idempotency key + different mode conflicts; mock leg; CLI cross-process with real exec)" \
  env DURABILITY_WORKDIR="$SCRATCH/durability" "$BUN" "$HOSTSRC/tests/test-durability.ts"
section workflow-refs 1 "reusable versioned workflows suite (next-slices 2026-12-23 slice 7: publish under an immutable pinned ref name@version — source snapshot content-addressed in the registry (default <state-dir>/workflow-refs, shared --registry-dir across repos), declared input/output JSON schemas become the typed contract checked at submit (mismatch refused named nothing enqueued) and at settle (output mismatch settles failed named + journal event, never silent done), absent declared schemas the extracted entry contract applies; submit by agentts run --ref and in-workflow run({workflow:\"ref:name@version\"}) sync/detached/fanout children resolve the recorded registry, snapshot bytes hash-verified before anything runs; bare name/@latest unpinned refused named at CLI/host/extraction, unknown name/version, garbage/traversal/bad-version, duplicated/missing flags, wrong-verb flags, garbage/oversize/uncompilable schemas refused named nothing enqueued/written; identical re-publish idempotent, different source/schemas under same tag refused immutable; namespace-scoped registries; driver SIGKILL mid-exec cross-shift registry survives and restart completes exactly once; corrupt manifest + tampered snapshot fail closed named; idempotency key same-ref duplicate / different-version conflict; CLI cross-process with real exec)" \
  env WORKFLOW_REFS_WORKDIR="$SCRATCH/workflow-refs" "$BUN" "$HOSTSRC/tests/test-workflow-refs.ts"

# --- bench (tier 3 only; BRA-93) ---
# Benchmark regression alarms (bench/check.sh runs the suite itself).
# On a resumed run (any section was skipped via markers) the bench
# runs with --no-ratchet: observations from a resumed pass mix two
# process lifetimes and must not ratchet baselines. A fresh full run
# records history (plain form) so green runs count toward the ratchet.
if [ "$TIER" -ge 3 ] && [ -z "$ONLY" ]; then
  if [ "$SKIPPED_RESUME" -gt 0 ]; then
    section bench 3 "benchmark regression alarms (BRA-93)" \
      "$SCRIPT_DIR/bench/check.sh" --reps 5 --no-ratchet
  else
    section bench 3 "benchmark regression alarms (BRA-93)" \
      "$SCRIPT_DIR/bench/check.sh" --reps 5
  fi
elif [ -n "$ONLY" ]; then
  case ",$ONLY," in
    *",bench,"*)
      section bench 3 "benchmark regression alarms (BRA-93)" \
        "$SCRIPT_DIR/bench/check.sh" --reps 5 --no-ratchet
      ;;
  esac
else
  # Bench is tier 3 only; count it as tier-skipped so the summary is honest.
  SKIPPED_TIER=$((SKIPPED_TIER+1))
fi

# --- summary ---
# The final line names the tier and what was skipped, so a tier-1
# PASS can never be mistaken for a full PASS.
RUN_END=$(date +%s)
RUN_ELAPSED=$((RUN_END-RUN_START))
echo
case "$TIER" in
  1) TIER_NAME="tier 1 (quick)" ;;
  2) TIER_NAME="tier 2 (broad)" ;;
  3) TIER_NAME="tier 3 (full)" ;;
esac
if [ -n "$SELECTION" ]; then TIER_NAME="$TIER_NAME $SELECTION";
elif [ -n "$ONLY" ]; then TIER_NAME="$TIER_NAME --only $ONLY"; fi
echo "PASS $TIER_NAME — $RAN sections ran, $TOTAL_OK OK, ${RUN_ELAPSED}s; skipped $SKIPPED_RESUME via resume, $SKIPPED_TIER by tier/selection"
if [ "$TIER" -lt 3 ] && [ -z "$ONLY" ]; then
  echo "NOTE: tier $TIER is not the full suite — run './run.sh --tier 2' for broad coverage, './run.sh --full' before a release or ~once a day"
fi
echo "resume dir: $RESUME_DIR (progress.jsonl + logs/ + .done/)"
