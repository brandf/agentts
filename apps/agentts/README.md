# AgentTS host executable v0 (Linear BRA-44)

The Layer 2 host: runs workflows end to end through the real DurableTS
engine (C host per run-slice, blob + JSON over process spawn), with a
disk blob store, a JSONL journal (the source of truth), a persisted run
registry, a run queue, plugin/adapter loading, the first-run gate
pipeline in the run path, and the JudgeFixLoop library workflow.

## Layout

```
src/
  host.ts            Host: dispatch, fork/join, registry, queue, CLI-facing API
                     (ported from the BRA-45 mock plugin — same dispatch /
                     fork-join / repair / gate / extraction logic, same
                     journal event shapes; disk store instead of memory)
  adapter.ts         Layer 3 seam: Adapter interface (answer job/exec/gate/
                     decide; sleep/cron/clock are host-owned)
  decision-model.ts  local decision model (deterministic, narrow — parses
                     scores/thresholds/counts out of the question)
  gate.ts            first-run type-check gate (structured diagnostics)
  checker.ts         M2 checker (BRA-29): class/empty contracts, wiring
                     (schema-level), layering import lint — runs in the
                     gate after extraction, before the cache write
  extract.ts         type extraction + content-hash cache (also walks
                     transitive relative imports, so library workflows
                     extract; depHash in the cache key)
  validate.ts        AJV validation against extracted schemas
  agentts.ts         the agentts module (verbatim copy of
                     packages/durablets/src/agentts.ts — the canonical
                     source stays there; see below)
  task-backend.ts    task-backend interface + Linear + local implementations
  cli.ts             `agentts` CLI: run / deliver-gate / status / queue /
                     sync-task / version / check (M2 checker, BRA-29)
workflows/
  library/           the standard library (reusable, supported)
    judge-fix-loop.ts  generic JudgeFixLoop<X, R> library (loop logic; the
                       trap-calling steps are caller-supplied — see below)
    improve-loop.ts  the improve-loop standard-library workflow
    hello.ts         the hello quickstart (canonical minimal workflow)
    worker.ts        the direct adapter's worker process (genuine rubric
                     scoring / fixing / aggregating over the real input)
  dogfood/           real consumers proving the engine (not reusable library)
    daily-ai-briefing.ts, workflow-bugfix-bra54.ts — the consumers
    briefing-worker.ts, briefing-prep.ts, briefing-prior-work.ts,
    bugfix-worker.ts — their worker + helper scripts
tests/
  run-host-suite.ts  the host suite (ported core suite + host-only tests)
  swap-test-host.ts  byte-identical comparison: reference vs mock vs host
  workflows/         ported core-suite workflows + host fixtures
plugins/             Layer 3 (BRA-68): one folder per environment
                     (mock, direct, muse, briefing); each holds its
                     adapter implementation next to its loadable seam.
                     See plugins/README.md.
run.sh               build the C host -> reference suite -> mock suite ->
                     host suite -> checker -> layering import lint ->
                     swap test; scratch deleted on success
package.json         typescript 5.9.3 (exact pin), ts-json-schema-generator
                     2.9.0, ajv 8.20.0 (same pins as the mock plugin)
```

## Run it

```sh
./run.sh
```

`run.sh` builds the core C host into a scratch dir and points all
suites at it via `$DURABLETS_HOST`. All run outputs live in a mkdtemp
scratch dir, never in this tree — except the bench suite, which
writes `baselines.json` and `ratchet.log` into `bench/` when it
ratchets (see `bench/README.md`); the scratch dir is deleted on
success and kept (path printed) on failure.

## The CLI

`src/cli.ts` is authoritative (`bun src/cli.ts --help`); the full
map is `docs/ARCHITECTURE.md` §11.

```sh
bun src/cli.ts run workflows/... [--input-file FILE | --input JSON] [--wait] --adapter direct --state-dir ./.agentts-state
bun src/cli.ts run workflows/... --adapter muse --state-dir ./.agentts-state
bun src/cli.ts result <runId> --state-dir ./.agentts-state
bun src/cli.ts check <workflow> [--json] --state-dir ./.agentts-state
bun src/cli.ts deliver-gate <runId> '{"answer":"yes"}' --state-dir ./.agentts-state
bun src/cli.ts deliver-result <runId> --state-dir ./.agentts-state
bun src/cli.ts deliveries [--json] --state-dir ./.agentts-state
bun src/cli.ts escalate '<json>' --state-dir ./.agentts-state
bun src/cli.ts watchdog [--stale-minutes N] [--json] --state-dir ./.agentts-state
bun src/cli.ts status <runId> --state-dir ./.agentts-state
bun src/cli.ts timeline <runId> --state-dir ./.agentts-state
bun src/cli.ts pool add <name> --limit N [--rate N --per 1h] [--workflow PATH] --state-dir ./.agentts-state
bun src/cli.ts pool list --state-dir ./.agentts-state
bun src/cli.ts webhook add <name> --run <workflow> [--event-type T] [--require id:string] [--secret-env HOST_VAR] --state-dir ./.agentts-state
bun src/cli.ts webhook deliver <name> '<payload-json>' --state-dir ./.agentts-state
bun src/cli.ts run <workflow> --deadline-in 30m --warn-before 5m --state-dir ./.agentts-state
bun src/cli.ts forecast check --state-dir ./.agentts-state
bun src/cli.ts worker status --namespace camwise --server http://127.0.0.1:18741
bun src/cli.ts state edit <runId> '{"plan":"revised"}' --state-dir ./.agentts-state  # held runs only; diff journaled, bound snapshot locals (bindRunState) refresh in place on resume
bun src/cli.ts replay <runId> [--workflow PATH] [--adapter NAME] --state-dir ./.agentts-state  # then queue run; recorded state edits honored, named in replay diff
bun src/cli.ts store search jatoba --tag wood --state-dir ./.agentts-state
bun src/cli.ts queue list --state-dir ./.agentts-state
bun src/cli.ts queue run --state-dir ./.agentts-state
bun src/cli.ts queue repair [--force] --state-dir ./.agentts-state
bun src/cli.ts sync-task BRA-44 <runId> --state-dir ./.agentts-state --backend linear
bun src/cli.ts admit --state-dir ./.agentts-state --backend linear --wip 3 [--map map.json] [--workflow workflows/...] [--dry-run]
bun src/cli.ts cost-model --state-dir ./.agentts-state
bun src/cli.ts profile <runId> --state-dir ./.agentts-state
bun src/cli.ts worker serve --state-dir ./.agentts-state [--port 18741] [--max-pool-size N] [--max-cpu-slots N] [--max-decisions-per-sec N] [--max-tokens-per-hour N]
bun src/cli.ts worker status [--server http://127.0.0.1:18741]
bun src/cli.ts worker get-job --worker-id W [--server URL]
bun src/cli.ts worker complete-job --job-id J --worker-id W (--result JSON | --result-file F | --error MSG) [--server URL]
bun src/cli.ts snapshot convert --state-dir DIR --run-id ID --dquickts TREE --new-sig-snap SNAP [--durablets-c PATH]
```

`snapshot convert` (BRA-134) converts a suspended run's snapshot from
one dquickts engine build to another, so a parked run survives an
engine upgrade instead of being stranded. It validates the checkpoint
up front (it must exist and be a base), recompiles the snapshot's
bytecode cells from their recorded sources with the new engine's
compile helper, re-links the new code into the old snapshot, and
rewrites the state dir under the new engine version + format identity
(computed from the target tree + durablets.c, never taken on faith).
The compile helper zero-terminates the source it passes to the engine
(the engine requires `input[input_len] == '\0'`); without it, the lexer
read one heap byte past the end at EOF and valid files failed at exact
sizes (defect 15).
`--dquickts` is the target engine tree (its `VENDORED_FROM` pin,
`quickjs-opcode.h`, and `libquickjs.a`); `--new-sig-snap` is a snapshot
written by the new engine (its build signature + class table). A
snapshot already at the target version is reported as
already-converted, not rewritten. A converter refusal exits 2 with
`CONVERT REFUSED:` on stderr and no output written and no state
touched. On a compile-helper failure the recompile loop checks the
recorded excerpts against the file text first: an absent excerpt
upgrades the refusal to the drift verdict (`source excerpt differs`),
and a present-but-uncompilable file keeps the compile error (defect
16); a valid file at an exact bad byte offset is retried with a
padded recompile (a no-newline block comment shifts every construct's
offset without changing any excerpt). The underlying parser quirk —
the helper rejecting valid JS at exact absolute byte offsets — is a
separate item (defect 15) and is not fixed by this handling.

## Worker pool (BRA-48) + the Muse adapter

Job traps can run through a pool of workers instead of the direct
adapter's local processes: `--adapter muse` enqueues each job on the
get-job/complete-job queue (loopback HTTP, `src/agentts-worker.ts`)
and blocks until a worker completes it. Workers are Bun processes
running `plugins/muse/worker-loop.ts` (script mode — the proof leg)
or Muse subagents running `plugins/muse/get-job.ts` /
`complete-job.ts` in a loop per `plugins/muse/WORKER.md` (the true
leg). Each worker has its own per-worker workspace, never shared;
the scheduler prefers the warm specialist for a spec (affinity)
with an oldest-job fallback (`src/scheduler.ts` — the seam BRA-49
builds on). A crashed/timed-out worker's job re-queues (lease
expiry) and fails loudly at max attempts; cancel arrives via
`POST /cancel-job` (or `agentts worker cancel <jobId>`) and the run
resumes by throwing `JobCancelled` at the call site. File effects
return with the completion as full file contents (1MB cap) and are
never auto-applied. The adapter auto-starts the queue server when
none answers; `agentts worker serve` starts it explicitly. The
server's entry file is `src/agentts-worker.ts` (renamed from
`src/worker-server.ts`, defect 11): the old name matched the broad
`pgrep -f "server.ts"` pattern, so unrelated work on a shared VM
could kill a fleet server by pattern — the new name contains no
`server.ts`, and the Nov 23 pattern no longer lists it. On start
the server writes `<stateDir>/server.pid` (`{ pid, port, stateDir,
entry, startedAt }`); `readFleetServerPid(stateDir)` returns the PID
only while the process is alive, so a stale file after a SIGKILL
reads as null. Standing rule: kill a fleet server by exact recorded
PID only — never by a broad `pgrep -f`.
`tests/run-worker-pool-suite.ts` (run via `./run.sh`) proves it:
scheduler unit, JudgeFixLoop end to end (9 jobs, each delivered
once), crash re-queue, affinity across runs, cancel queued+running,
JSON boundary, file effects, malformed body.

The tick agent drives the queue (BRA-65/66: it picks up work and
delivers results through the worker server's driver endpoints), and
the watchdog supervises it (`bun src/cli.ts watchdog [--json]
--state-dir ./.agentts-state`, run by the `agentts-watchdog` cron
every 30 minutes; exit 0 healthy, 2 tick agent dead — restart it,
1 the watchdog itself errored). A tick agent is alive when its last
tick/beat in `tick/state.json` is within 15 minutes (a live agent
ticks every ~60s and beats every ~20s while acting). **A dead tick
agent is restarted whether or not there is pending work (defect
13):** the old gate restarted only a dead tick agent WITH pending
work, so a tick agent that died with an empty queue sat unrestarted
for ~5.7 days (Nov 18–23) while the watchdog fired every 30 minutes
and exited 0 — the death was invisible until work arrived. The
watchdog never drives the queue, never flips a queue entry, never
delivers a result, never answers a gate, and never spawns a second
tick agent while one is alive (a second concurrent tick returns
409). `tests/test-tick-driver.ts` §G proves the fix: a stale tick
(5.7 days) with an empty queue exits 2, dead with pending work
still exits 2, live with or without pending work exits 0,
never-ticked exits 2, stale under the 15-minute bound exits 0, and
after a restart the watchdog exits 0.

## Two-layer scheduling (BRA-49): admittance + dispatch

Layer 1 — admittance (`src/admittance.ts`, CLI `agentts admit`):
the Linear backlog is not the run queue. Admit in priority order
(Linear 1 urgent … 4 low, 0/absent = medium) under a WIP limit
(default 3): each admitted task maps to a library workflow — explicit
`--map` JSON `{ taskId: workflowPath }`, `--workflow` for one workflow
for all, or a `workflow:<name>` label on the task — and starts as a
run carrying the taskId. A task with no mapping is skipped as
`needs-workflow` (it needs AgentTS code written first), never admitted
to nothing. Admitting links task→runId through the task backend (a
`[agentts]` comment on Linear, a row in `task-runs.json` locally) and
enqueues the run in the host queue with the task's priority;
`agentts queue run` drives the queue. Admit never executes a run
itself. In-flight tasks (mirror links, queued runs, or — for Linear —
issues in an In Progress state) are never re-admitted; a terminal
link (done/failed/cancelled) frees the slot. `--dry-run` prints the
plan and writes nothing.

Layer 2 — dispatch (`src/scheduler.ts` `DispatchScheduler`, same
`Scheduler` interface as v0; `src/cost-model.ts`, `src/quotas.ts`):
the pool server picks, at dequeue time, by effective priority first
(base priority, improved one step per 5 min waited, capped at two
steps — the starvation guard), then affinity *inside* the tier (a
reserved/warm job never promotes out of its tier), then estimated
cost (shortest first). Quotas are enforced by the server around
selection: pool size, CPU slots, decision-model rate, tokens/hour.
A quota-blocked pick is excluded and selection re-runs, so one
blocked job never starves the queue behind it; exclusions are
journaled as `quota-blocked`, total blockage as `none-quota`.
The cost model records real actuals per call site — pool jobs by
assignedAt→completedAt (`job:<spec>`, `GET /cost-model`), in-engine
traps timed in-process into `cost-actuals.jsonl` and read back by
`agentts cost-model`. The same measurement is also journaled on each
trap-result event (BRA-57: journal format v2 stamps every event
with `wallTs` and carries `adapter`/`worker`/`wallMs` on
trap-results), so the profiler reads wall durations from the
journal; the cost log stays the scheduler's input. Unknown sites
have no estimate and sort as the tier average, never as zero. The host's in-engine decide path takes
the same decision-rate quota as an opt-in wait (`--max-decisions-per-sec`,
default unlimited; the window is 1s so the wait is at most ~1s);
token budgets live at pool dispatch from declared `tokensEst`,
because the local decision model consumes no tokens. The host run
queue (`queue.json`) also drives in priority order now, FIFO inside
a tier. `tests/test-scheduling.ts` (run via `./run.sh`) proves it:
admittance, dispatch, cost model, quotas, live server, CLI admit,
host cost actuals, queue priority order. A runId that already
completed (done/failed) cannot be re-submitted — `enqueue` refuses
it loudly (`HostRefusalError`, surfaced by the CLI as `REFUSED:`),
because the queue keeps the completed entry first, so a new entry
with the same runId would never dispatch and `result()` would
return the old report (defect 20). Re-drive with
`carryForwardResume`, or submit a fresh runId. A cancelled runId
may still be re-submitted and starts fresh.

## Registering workers for new job specs (BRA-56 fix)

```sh
bun src/cli.ts run workflows/... --adapter direct --workers-config workers.json
bun src/cli.ts run workflows/... --adapter mock --mock-answers answers.json
```

`--workers-config` is JSON `{ spec: workerScriptPath }` (paths
resolve against the cwd) and registers each spec on the direct
adapter; the muse worker loop reads the same file format.
`--mock-answers` is JSON `{ spec: cannedValue }` for the mock
adapter. Both fail loudly on a missing file or bad JSON. This
supersedes the per-workflow plugin workaround (`plugins/briefing`
still works and is untouched).

Exit codes: 0 done, 2 held at a gate, 1 error / refusal. State
defaults to `./.agentts-state` (or `$AGENTTS_STATE_DIR`).

State layout: `slices/` (transient .snap/.out/.log), `blobs/` (disk
blob store: latest keyframe copy + latest delta + checkpoint
manifest per run, keyframes content-addressed under
`blobs/keyframes/` — BRA-90), `journals/` (JSONL, source of truth),
`runs/` (persisted run entries), `cache/` (schema cache),
`queue.json`, `task-runs.json`.

```sh
bun src/cli.ts profile <runId> [--state-dir DIR] [--format text|html] [--journal FILE] [--out FILE]
```

`profile` is read-only: it reads `stateDir/journals/<run>.journal`
plus its branch journals (`<run>_fork-<n>_branch-<m>.journal`) and
prints a timeline with counters — per-trap-type counts, fork/join/
branch counts, gate holds, clock-advances, and per-trap results
(matched by trapId). `--journal FILE` profiles one journal file and
its siblings directly (used for the fixtures). `--format html` emits
a single self-contained page (no external URLs or scripts) that
renders from a `file://` open. See `src/profiler.ts` and
`tests/test-profiler.ts` (fixtures in `tests/fixtures/profiler/`).

## Decisions (hands-dirty, recorded)

- **Profiler time model (BRA-30, updated BRA-57): the timeline axis
  is event order, not time — but wall durations are real where the
  journal carries them.** Journal format v2 (BRA-57) stamps every
  event with `wallTs` and carries `adapter`/`worker`/`wallMs` on
  trap-results, so per-trap wall durations, total run wall time,
  and gate hold durations are real numbers (a trap's wallMs is its
  result event's measured field, else the wallTs difference; a
  gate's hold is result − gate-held). Older (v1) journals carry
  none of these fields and still report them as unknown, never
  invented. Virtual time is separate and real: `clock-advance`
  events carry from/to virtual timestamps, and a sleep/cron trap's
  virtual delta is the sum of the advances between its `trap` and
  `trap-result` (the advance is journaled while the trap is
  suspended). A 2h sleep advances the virtual clock 2h with ~0ms
  of wall time and is shown on the virtual track only, never as a
  2h stall.
- **The profiler is read-only and owns no scheduling.** It reads
  journals; it never dispatches, admits, or mutates runs (BRA-49
  owns the scheduler). `profile` does not construct a Host.
- **Cost actuals do not come from the journal (BRA-49).** The
  scheduler reads `cost-actuals.jsonl`, not the journal: the log is
  the scheduler's append-only input, the journal is the profiler's
  source of truth. Since BRA-57 the journal carries the same
  per-trap wall measurement (wallMs on trap-results), but neither is
  derived from the other — the cost model records wall time where it
  is actually observable (pool jobs by assignedAt→completedAt on the
  server, in-engine traps timed in-process into `cost-actuals.jsonl`).
- **Quotas are enforced at dispatch, not at the trap (BRA-49).**
  Pool size / CPU slots / decision rate / token budget are checked by
  the server around selection, with a blocked pick excluded and
  selection re-run; the scheduler itself stays pure. The host's
  in-engine decide path only takes the decision-rate quota as an
  opt-in wait, and token budgets only apply to pool jobs that declare
  `tokensEst` — the local decision model consumes no tokens, so there
  is no token meter to enforce in-engine.
- **Trap results are folded into the trap line.** The timeline shows
  one line per trap (`[#start→#end] type trapId arg => result`),
  with the `trap-result`/`trap-error` event itself omitted, so a
  31-trap run stays scannable; counters still cover every event.
  An error is a `trap-error` event or a result with a non-empty
  `error` string or `ok:false`.
- **Briefing phase order is what the journal says, not the brief.**
  The journal order is discover → 12 reads → must-read decide →
  render → 7 relates → JFL → write → html build; the task brief's
  paraphrase had must-read after relates, which the journal
  contradicts.

- **Every alarm-check run leaves a per-run file; a miss is caught by
  the watchdog (defect 12, BACKLOG.md "Unfiled: a check that runs and
  writes nothing leaves its verdict unrecorded — the 17:22, 18:52,
  20:52, 22:52, and 23:22 alarm checks have no per-run files").**
  The fleet-health alarm check's per-run file is the fallback record
  — six checks ran and wrote nothing (17:22, 18:52, 20:52, 22:52,
  23:22 Nov 23; 19:22 Nov 24) because the job body never said, as a
  mandatory step, to write the file, and "stay silent" was read as
  "do nothing." The guarantee is now: the file is written first
  (before the alarm checks, so an interrupted run still leaves one),
  updated with the verdict, and read back to verify — "stay silent"
  means no chat message to the Director, never no file. The watchdog
  (`apps/agentts/scripts/alarm-check-watchdog.ts`) checks, for each
  run that fired, whether its per-run file exists under either
  filename pattern the writer uses (`alarm-check-YYYY-MM-DD-HHMM.md`,
  current, and `fleet-ops-alarm-check-YYYY-MM-DD-HHMM.md`, Nov 23)
  and fails loudly naming the missing runs; a run is missing only
  when the cron run history says it fired, so an empty 30-min slot
  where no run fired is never flagged. Each check run's first step
  runs the watchdog for the previous run (the cron amendment is
  applied by the lead after the merge lands — the job body is runtime
  state, not a repo file).

## Decisions (hands-dirty, recorded) — host (BRA-44)

- **Host engine is a port of the mock engine, not a wrapper around
  it.** The mock plugin's blob store and journal are in-memory and its
  store is private — a wrapper cannot inject a blob for a cross-process
  gate resume, and the CLI must resume held gates across processes.
  The port keeps the mock's dispatch/fork-join/repair/gate/extraction
  logic and journal shapes; the swap test proves the port agrees
  byte-identically. gate/extract/validate/agentts are copied verbatim,
  not rewritten.
- **The agentts module is NOT moved.** The canonical source stays
  `packages/durablets/src/agentts.ts` (the durablets package's tests
  import it); the host carries a verbatim copy in `src/agentts.ts`,
  the same pattern the mock plugin uses. Moving it would break the
  core package for no v0 benefit.
- **Adapters load from `apps/agentts/plugins/<name>/src/adapter.ts`,
  every name through the same plugin seam (BRA-68 removed the last
  built-in fallback, `direct`; BRA-53 had removed `mock`).**
  `mock` loads from `plugins/mock/src/adapter.ts`: the plugin seam
  returns the same `MockAdapter` the Host constructor uses as its
  default (one implementation in `plugins/mock/src/mock-adapter.ts`,
  shared — the plugin file is the loadable module, not a second
  copy; see `plugins/README.md` for why the mock adapter appears
  twice). The loader also loads full plugin ENGINE classes
  (`<name>-plugin.ts`, mock first) for in-process use; see
  `Host.loadPlugin`.
- **sleep/cron/clock are host-owned, not adapter calls.** The clock is
  host state (virtual in tests, real wall time in production). The
  adapter answers job/exec/gate/decide only.
- **Gate answers live on the host, not the adapter.** The direct
  adapter holds every gate, so an answer queued in the adapter could
  never be delivered; the host's per-run gate queue is consulted
  before the adapter.
- **JudgeFixLoop is generic over the loop, concrete at the traps.**
  The library owns the loop logic (fan-out via `all`, reduce,
  decide cadence, convergence rule) and calls the traps itself
  with contracts parameterized by the item and rubric types
  (`JudgeInput<X, R>`, `FixInput<X, R>`, …). The caller supplies
  explicit type arguments (`judgeFixLoop<WorkItem, Rubric>(...)`);
  the extractor specializes the loop's inner trap sites per call
  site (BRA-106) — a generic function's type parameters are
  unresolved only where no concrete instantiation exists, and
  the pre-check rejects those loudly. The extractor walks
  transitive relative imports (new in the host's `extract.ts`;
  `depHash` in the cache key), so the library file's types
  resolve.
- **The local decision model is narrow by design.** It parses
  machine-readable signals out of the decide question (mean score vs
  threshold, misses vs threshold) and falls back to first-option at
  confidence 0.5 when there is no signal. It computes from the
  question content; it is not a general reasoner. The canonical
  Decision shape is `Decision` in the `agentts` module (BRA-47).
- **Real subagent judges are NOT in this build.** The direct adapter's
  job path spawns real worker PROCESSES (genuine computation over the
  real input — see `workflows/library/worker.ts`), not canned answers. True
  Muse-subagent judges need a caller that can spawn subagents (this
  build runs at depth 2 and cannot); the worker API is the seam they
  plug into (BRA-48/49 worker pool). The mock run proves the loop;
  the real run proves the worker path.
- **Task-backend mirroring is comments, not state changes.** Linear
  has no runId field; the link and status are recorded as `[agentts]`
  comments on the issue, and the local JSON mirror is the queryable
  record. v0 never changes issue state — closing issues is the
  coordinator's job.
- **TypeScript 5.9.3 exact pin kept** (same as the mock plugin). The
  host refuses to start a workflow when the compiler is unavailable
  or the wrong version (`HostRefusalError`, never a silent skip).
- **Queue is plugin-internal.** `queue.json` under the stateDir;
  Linear holds task→runId + mirrored status only, never the queue.
- **The stranded-run classifier narrows to dispatch events only
  (defect 17).** A plain "trap" or "fork" event with no registry
  entry is the suspend window, not registry loss: the journal event
  lands ~80ms before the registry entry is saved (ingestLog journals
  it when the slice exits; saveRunEntry runs after storeBlob), so a
  fresh process in that window sees trap activity with no registry
  entry for a healthy mid-suspension run. Only dispatch events
  (trap-dispatch / trap-dispatched / trap-result / trap-error) imply
  a saved registry — a dispatch happens on a later drive, after the
  suspension completed. The window itself remains observable (a
  fresh process still sees trap + no-registry in it); the classifier
  now reads it correctly (re-drive starts fresh, which is safe
  because the trap was never dispatched).

## Tier-1 re-tiering (BRA-155)

The live tier-1 is 73 sections / 5,459 OK and takes ~94 min wall on a
loaded VM — over the <3–5 min budget, and growing with every landing.
The re-tiering is a dynamic model, not a static assignment: tier 1 is
an always-run set (broad quick coverage) plus the area tests for the
code areas the change touches. The full tier-1 (all 73 sections) still
runs — when the runner or the engine changes, or when no selection is
given.

### The always-run set

11 sections, 41 s wall on the defect-21 merge tier-1 (a loaded VM):

- `bra124pool`, `bra111-runner` (briefing), `bra101`, `bra98`,
  `bra103`, `profiler`, `bra133` (core-plugin), `bra142`
  (core-checker), `bra96` (core-adapter), `layering` (core-lint),
  `bra125` (core-gate)

The slow anchors (mock 163 s, checker 110 s, land-queue 164 s,
bra159 212 s) are area tests, not always-run.

### The areas

Each tier-1 section belongs to exactly one area. The totals below are
the always-run set (41 s) plus the area's non-always-run sections,
wall-clock from the defect-21 merge tier-1 journal (a loaded VM — the
leg's quiet-VM measurements are the arbiter, not these). Every area
fits the <3–5 min budget except `lead-loop` (307 s, 7 s over on loaded
times) and `test-batching` (excluded, see below).

| area | sections | timed total |
| --- | --- | --- |
| core-plugin | mock, bra153 (+ 5 always-run) | 255 s |
| core-checker | checker, bra118 (+ bra142) | 183 s |
| core-gate | bra112, bra110, bra121, bra131 (+ bra125) | 181 s |
| core-adapter | bra94, bra119, bra120 (+ bra96) | 113 s |
| core-lint | bra88 (+ layering) | 75 s |
| core-exec | bra129, bra122 | 187 s |
| core-snapshot | bra132, bra134 | 224 s |
| core-trap | bra214, bra171 | 199 s |
| core-spawn | bra179, bra174 | 95 s |
| core-cli | bra138, bra140, bra141 | 175 s |
| core-direct | bra139, bra144, bra145, bra146, bra147 | 212 s |
| core-worker | bra143, bra164 | 191 s |
| dispatch | bra176, bra175, bra180 | 147 s |
| scheduler | bra160 | 214 s |
| workers | bra213 | 214 s |
| attribution | bra211a, bra211b | 207 s |
| triage | bra210a | 98 s |
| breakdown | bra210b, bra210c | 197 s |
| deps | bra251 | 166 s |
| feed | bra252 | 185 s |
| ledger | bra165 | 73 s |
| gc | bra178 | 290 s |
| merge | bra159 | 253 s |
| land-queue | land-queue | 205 s |
| rebase | rebase | 106 s |
| push | push | 111 s |
| lead-loop | lead-loop | 307 s |
| daily-brief | daily-brief | 258 s |
| briefing | bra162, bra123, bra130 (+ bra124pool, bra111-runner) | 174 s |
| throughput | throughput-report | 119 s |
| bottleneck | bottleneck-detect | 174 s |
| verify-fix | bra158, bra166, bra217 | 178 s |
| dual-report | dual-report | 94 s |
| server-restart | server-restart | 157 s |
| vm-recovery | vm-recovery | 170 s |
| test-batching | test-batching | excluded (860 s) |
| suite | (no tier-1 section) | full tier-1 |

`test-batching` is excluded from change-selected runs: its single
section takes 860 s, more than the whole budget. It still runs in the
full tier-1, and a change that would have selected it gets a loud note
naming the excluded section. `suite` is not a code area but the runner
itself (run.sh, suite-inventory.json, bench/, the engine): a change
there selects the full tier-1.

A tier-1 resume skips a section only when its completion record is
complete — BOTH a non-empty marker (`.done/<slug>`, with a numeric
`ok=` line) AND a `"section"` journal row for the slug in the resume
dir's `progress.jsonl` (defect 18). The marker is written before the
journal row, so a kill in that window leaves a 0-byte marker (or a
complete marker with no journal row) — and the old check, marker
existence alone, skipped a section that never completed (Quality's
drive 2 skipped land-queue on a 0-byte marker with no journal row).
A 0-byte marker means "not done, re-run it"; a torn marker with a
journal row is also re-run, not repaired (the marker is the resume's
own completion record, and re-running re-proves the section). This
matches the invariant the merge workflow already enforces (a resumed
section needs its progress.jsonl row + .done marker, both).

### The selection mechanism

- `suite-inventory.json` carries `area` + `alwaysRun` on every
  section (108 sections; `tier` unchanged). `scripts/suite-inventory.ts`
  defines the areas (`AREAS`), maps changed files to areas
  (`areasForFiles`: an exact file table, a section's `file` field,
  the `test-<slug>.ts` slug, prefix rules for plugins/bench/engine,
  docs map to nothing), and answers:
  `sections --areas a,b`, `sections --change-files f,g`,
  `areas --change-files f,g`. Unknown areas are a loud error; files
  that map to no area are named loudly and contribute nothing; a
  change touching no defined area runs the always-run set only, with
  a loud note.
- `run.sh --areas a,b` / `--change-files f,g` compute the selected
  slugs via the inventory script and set `--only` to them, reusing
  the existing `--only` validation and section filter. The PASS line
  names the selection mode (e.g. `PASS tier 1 (quick) --areas
  scheduler — ...`). `--tier 1` with no selection still runs all 73
  sections.
- `suite-inventory.ts check` validates the areas (every section's
  area defined, every area has ≥1 section, the always-run set
  non-empty) alongside the run.sh agreement check.

### The merge integration

The merge workflow (`workflows/library/merge.ts`) takes an optional
`tier1ChangedFiles` input. When present, its tier-1 step writes the
changed-files list to the work dir, computes the areas from the merged
tree's inventory script, and invokes run.sh with `--change-files`;
the report carries `tier1Areas` + `tier1ChangedFiles`. The baseline
comparison is then per-section (`compareSectionBaseline` in
`workflows/library/verify-fix.ts`) against the per-section record
`apps/agentts/bench/tier1-section-baselines.json`, which lives in live
only: the merge reads it from live and, after a tier-1 that passed,
writes the measured per-section ok counts back into live (merging
with the existing record — sections that did not run keep their old
entries). A change-selected merge whose change adds checks to an
existing section declares that growth as per-section expected
additions (`expectedSectionAdditions` in the merge input, one
`{ slug, ok, note }` per grown section, declared by the merge
driver): the comparison raises the effective baseline for the named
section by the declared amount, so the declared growth is explained
instead of an unexplained delta. An addition naming a section with
no record entry is ignored, and an undeclared above-baseline section
still fails the comparison. A failed tier-1 writes nothing. A failed
baseline comparison writes nothing either (defect 24): the record is
written only when the tier-1 passed AND the comparison is explained
(`suite.allPassed && baseline.explained`, step 10b's
`shouldWriteSectionBaselineRecord`), so a failed comparison's growth
is not laundered into the record and a re-drive of the same change
still measures the delta and still requires the declaration. A
skipped comparison (no baseline given, or a missing/incomplete
record) is explained by construction, so the bootstrap path still
writes. A missing or incomplete
record skips the per-section comparison (bootstrap) and the merge
writes the record from its own tier-1. A record-write failure is
recorded as data (`tier1BaselineRecordUpdated: false`), never a note.
The record is refused in the merge plan like `baselines.json` — a
copy-vs-live difference on it is never merged. Selection is
deterministic from the changed files, so a re-drive selects the same
set; the pin / `resumedSections` / resume contract is unchanged.

The queue readers (throughput-report, bottleneck-detect) read the
live land queue through the lenient read
(`validateQueueFileForRead` in `workflows/library/land-queue.ts`):
an entry whose ONLY defect is an out-of-vocabulary status or a
missing title is skipped-with-reason — excluded from the items,
named in `skipped` with its reason, and contributes no error — so a
title-less entry in the live queue never again fails the whole run
(defect 10: a title-less entry used to refuse both workflows
outright, failing the D-247f/D-248g tier-1 sections and the merge
with them). The skip is named on the report (the notes list each
skipped entry with its reason; throughput-report also rides each
skipped entry on the missing sources as `queue:<issue>`), never
silent. A title-less entry with a second defect still refuses, and
the land queue itself keeps the strict read (`validateQueueFile`) —
a title-less entry is still an error there.

## Program Management role process loop (§1.33)

The first of the six role loops (§1.33–§1.38, in role order: PM,
Implementation, Quality, Landing, Fleet Ops, Knowledge). The six
loops share one implementation — the generic role-loop skeleton
(`leadLoop`, `workflows/library/lead-loop.ts`) — and each role's loop
is a named configuration of it: a per-role thread table as data
(`workflows/library/role-loops.ts`, PM + Landing + Fleet Ops + Implementation + Quality + Knowledge entries so far) plus a
per-role boot skill (`docs/skills/program-management.md`). A loop
never re-implements a focused workflow; it calls into it.

### The PM threads

Daily serial chain, in order — each step reads the file the previous
step wrote, so the chain is serial by data, not by schedule:

- **Triage** — reads the incoming untriaged work and writes the
  ranked queue. The lead judges the ranking; workers fetch.
- **Dependency mapping** — reads the ranked queue and writes the
  dependency graph. Workers build the graph; the lead verifies the
  order.
- **Daily queue feed** — reads the queue and the graph and publishes
  the day's queue. Workers publish; the lead signs.
- **Daily brief** — reads the lead reports and the Director's state
  and aggregates the exec brief. Workers aggregate; the lead writes
  the must-know line and signs.

Hourly, in parallel with the chain: **self-review** — the lead's own
job, no worker. The loop records it as due on the hour boundary and
never dispatches it.

A chain step starts only when its predecessor's output is collected
(`waitsOn` on the loop job, checked against *succeeded* jobs, not
mere termination — a cancelled or failed predecessor stalls the
chain for the lead to investigate, rather than running on missing
input).

Out of the loop, on-demand — the loop never calls them: release
planning, backlog grooming sweep, the scoping-doc procedure, the
close-check procedure.

### The interrupt protocol

One implementation, in the shared skeleton, for all six loops. Three
levels, every interrupt naming the order it countermands:

- **queued** — a message for the next job boundary. Recorded, acked,
  the loop continues.
- **interrupt** — stop after the current job. The loop acks and exits
  with verdict `interrupted`: the current trap finished, no new job
  starts.
- **kill** — stop at the next job boundary and do not re-drive. The
  loop acks and exits `interrupted`, noting the job re-queues on its
  lease (the scheduler's existing lease-expiry machinery, not rebuilt
  here).

The check runs at the job boundary — after collect, before claim.
An invalid interrupt is recorded in the report's notes and never
acked; the loop continues. The hourly report carries the interrupt
count. The interrupt queue file is
`<stateDir>/interrupts/<loopId>.jsonl` (append-only); acks go to
`<stateDir>/interrupts/<loopId>.acks.jsonl`.

### Supervision

A thread whose sub-run is cancelled or refused is recorded in the
loop's report with the reason named, and the other threads keep
running. The loop records the dead thread; the lead re-queues it or
files it as a defect if the thread itself is broken. A loop run that
is interrupted mid-chain resumes from its liveness file
(`<stateDir>/liveness/<loopId>.json`): collected steps are not
re-run, the next step starts from the first uncollected job.

### Dispatch

The loop submits routed runs through the dispatch switch
(`workflows/library/dispatch.ts`), which is the single source of
truth for routing. The PM loop's kinds are `triage`,
`dependency-mapping`, `daily-feed`, and `daily-brief`; the
`daily-brief` case was added with this loop (the workflow existed
but no kind routed to it).

## Implementation role process loop (§1.34)

The fourth of the six role loops (§1.33–§1.38, in role order: PM,
Implementation, Quality, Landing, Fleet Ops, Knowledge). The six
loops share one implementation — the generic role-loop skeleton
(`leadLoop`, `workflows/library/lead-loop.ts`) — and each role's loop
is a named configuration of it: a per-role thread table as data
(`workflows/library/role-loops.ts`, IMPLEMENTATION_LOOP) plus a per-role
boot skill (`docs/skills/implementation.md`). A loop never re-implements a
focused workflow; it calls into it.

All three threads are lead jobs — there is no focused workflow for
"prime an item" or "verify a build", so no thread calls into dispatch
and the loop's dispatch table is empty. The workers the loop spawns
(the build worker, the fix-round worker, the driver-skeleton worker)
are spawned BY the lead's jobs, not loop threads.

### The Implementation threads

Three lead jobs, all independent (none consumes another's output),
all firing on the round cron:

- **Prime** — when the PM routes a scoping doc, the lead reads it in
  full, reads the code it touches, writes the implementation brief
  (the design, the approach, the tests), and spawns the worker (the
  copy, the brief, the report path). The priming is not complete until
  the worker is spawned and briefed. The loop primes the next item
  when the current item's tier-1 starts (the priming rule — prime NOW,
  in parallel with the tier-1, so the next batch is READY when the
  current tier-1 finishes).
- **Verify** — the lead verifies the worker's build from the raw
  artifacts under the current protocol (the manifest audit, the code
  read in full, the typecheck — NO section re-run, NO leg re-run) and
  hands it to Quality READY (with any flags). If Quality verifies NOT
  READY, the lead runs the fix round (an on-demand item, below).
  Verification is serial today (the bottleneck); the
  parallelize-Implementation-verification item lands in this step
  later — the thread's work is per-build (one build = one copy + one
  report), it carries no waitsOn, and it shares no state with the
  prime thread, so the parallelization lands by adding a verify kind
  + dispatch case without touching the prime or self-review threads.
- **Self-review** — the lead's own job: the hourly self-review to the
  Director (what was built, what was verified, what is blocked, what
  is next, why Implementation should not be fired). The loop records
  it as due, never dispatching it to a worker.

The round cadence is 2 hours by day (7am–7pm Pacific) and 4 hours by
night, seven days a week. The cron is evaluated in UTC, so the thread
cron carries the UTC hour list for that cadence (`0
1,3,7,11,15,17,19,21,23 * * *` — 15,17,19,21,23,1,3 UTC are
7,9,11,13,15,17,19 Pacific, every 2 hours by day; 3,7,11 UTC are
19,23,3 Pacific, every 4 hours by night). The day window shifts by
one hour at the daylight-saving boundary; the 2-hour / 4-hour cadence
itself is preserved.

Out of the loop, on-demand — the loop never calls them: the fix round
(when Quality verifies NOT READY — the lead verifies the finding from
the raw files, spawns a fix-round worker, re-verifies, and hands it
back to Quality) and the driver-skeleton preparation (during Quality's
final verification of a build — the driver + the additions table +
the report, prepared during that verification so the merge drives the
moment the stack is READY).

### The interrupt protocol

One implementation, in the shared skeleton, for all six loops (the
PM loop's §1.33 states it; this loop wires it in, it does not
rebuild it). Three levels, every interrupt naming the order it
countermands: **queued** (a message for the next job boundary —
recorded, acked, the loop continues), **interrupt** (stop after the
current job — the loop acks and exits with verdict `interrupted`),
**kill** (stop at the next job boundary and do not re-drive — the
loop acks and exits `interrupted`, noting the job re-queues on its
lease). The check runs at the job boundary — after collect, before
claim. An invalid interrupt is recorded in the report's notes and
never acked; the loop continues. The hourly report carries the
interrupt count. The interrupt queue file is
`<stateDir>/interrupts/<loopId>.jsonl` (append-only); acks go to
`<stateDir>/interrupts/<loopId>.acks.jsonl`.

### Supervision

A thread whose sub-run is cancelled or refused is recorded in the
loop's report with the reason named, and the other threads keep
running. The loop records the dead thread; the lead acts on it:
re-queue it, or file it as a defect if the thread itself is broken.
A loop run that is interrupted mid-round resumes from its liveness
file (`<stateDir>/liveness/<loopId>.json`): the collected steps are
not re-run, the lead jobs fire again once per loop run (they are
recorded as due, never dispatched), and the liveness record
(`periodicRunsDone`) is durable across runs. The build workers the
lead spawns are supervised by the lead's verify thread: a worker
whose report never lands is a blocked build, and the lead names it
in the hourly report.

### Dispatch

The loop calls into no focused workflow, so it adds no dispatch
cases and no `ROUTABLE_WORKFLOWS` entries — its dispatch table is
empty. The workers it spawns are spawned by the lead, not dispatched
by the loop. (`verify-fix` in the dispatch switch is the merge's
verify-fix workflow, not this loop's verify thread.)

## Quality role process loop (§1.35)

The fifth of the six role loops (§1.33–§1.38, in role order: PM,
Implementation, Quality, Landing, Fleet Ops, Knowledge). The six
loops share one implementation — the generic role-loop skeleton
(`leadLoop`, `workflows/library/lead-loop.ts`) — and each role's loop
is a named configuration of it: a per-role thread table as data
(`workflows/library/role-loops.ts`, QUALITY_LOOP) plus a per-role
boot skill (`docs/skills/quality.md`). A loop never re-implements a
focused workflow; it calls into it.

Both threads are lead jobs — Quality's work is judgment (reading
artifacts, verifying from the raw files, deciding READY or NOT
READY), and there is no focused workflow for "verify a build" or
"verify a batch", so no thread calls into dispatch and the loop's
dispatch table is empty. The section re-run is part of the verify
thread's lead work: Quality runs it as part of its independent
read, it is not a dispatched workflow.

### The Quality threads

Two lead jobs, both independent (neither consumes the other's
output), both firing on the round cron:

- **Verify-build** — every round. When Implementation has handed
  a build to Quality, Quality verifies it by the independent read
  and hands it back READY or NOT READY. The independent read is:
  grounding (the filing + the brief + the scoping doc read in
  full), the copy audit (the copy's manifest is authoritative, the
  diff is exactly the claimed files, the manifest's base is the
  rebased tree), the diffs read in full, the section re-run
  (Quality's own re-run — rc 0 / the section's OK count, in a
  fresh resume dir; journal + log agree), tsc NOT re-run by
  Quality (the Director's decision — Implementation's tsc stands,
  the copy's source did not change after it), the leg re-run where
  applicable. If the build is sound, Quality hands it back READY
  (with any flags / non-blocking observations). If not, Quality
  verifies NOT READY (with the finding, verified from the raw
  files — the finding names the defect, the file, the line).
  This is NOT Implementation's self-verify (manifest audit, code
  read, typecheck — without a section re-run, without a leg
  re-run): the two verifications are different, and the section
  re-run IS part of Quality's. The section re-run is Quality's
  own evidence, not a re-do of the lead's work — it proves the
  section passes in a fresh resume dir, independent of the
  worker's run.
- **Self-review** — the lead's own job: the hourly self-review to
  the Director (what was verified, what was NOT READY, what is
  blocked, what is next, why Quality should not be fired). The
  loop records it as due, never dispatching it to a worker.

The round cadence is 2 hours by day (7am–7pm Pacific) and 4 hours by
night, seven days a week. The cron is evaluated in UTC, so the thread
cron carries the UTC hour list for that cadence (`0
1,3,7,11,15,17,19,21,23 * * *` — 15,17,19,21,23,1,3 UTC are
7,9,11,13,15,17,19 Pacific, every 2 hours by day; 3,7,11 UTC are
19,23,3 Pacific, every 4 hours by night). The day window shifts by
one hour at the daylight-saving boundary; the 2-hour / 4-hour cadence
itself is preserved.

Out of the loop, on-demand — the loop never calls them: the batch
verification (when Landing drives the batch's full tier-1 and sends
Quality the result — Quality verifies the merge report + the tier-1
summary, read from the raw artifacts: the suite, the baseline, the
per-section additions; the verification is owed as a re-check and
does not sit while the landings move, so Landing sends the result
the moment it lands, the same turn) and the fix-round verification
(when Quality verifies NOT READY and Implementation runs the fix
round — Quality verifies the fix-round build by the independent
read and hands it back READY or NOT READY). The acceptance leg runs
once a day or before the dev branch merges into main, not per build.

### The interrupt protocol

One implementation, in the shared skeleton, for all six loops (the
PM loop's §1.33 states it; this loop wires it in, it does not
rebuild it). Three levels, every interrupt naming the order it
countermands: **queued** (a message for the next job boundary —
recorded, acked, the loop continues), **interrupt** (stop after the
current job — the loop acks and exits with verdict `interrupted`),
**kill** (stop at the next job boundary and do not re-drive — the
loop acks and exits `interrupted`, noting the job re-queues on its
lease). The check runs at the job boundary — after collect, before
claim. An invalid interrupt is recorded in the report's notes and
never acked; the loop continues. The hourly report carries the
interrupt count. The interrupt queue file is
`<stateDir>/interrupts/<loopId>.jsonl` (append-only); acks go to
`<stateDir>/interrupts/<loopId>.acks.jsonl`.

### Supervision

A thread whose sub-run is cancelled or refused is recorded in the
loop's report with the reason named, and the other threads keep
running. The loop records the dead thread; the lead acts on it:
re-queue it, or file it as a defect if the thread itself is broken.
A loop run that is interrupted mid-round resumes from its liveness
file (`<stateDir>/liveness/<loopId>.json`): the collected steps are
not re-run, the lead jobs fire again once per loop run (they are
recorded as due, never dispatched), and the liveness record
(`periodicRunsDone`) is durable across runs. A verification that
lands NOT READY is a finding, not a dead thread: Quality names the
defect, the file, and the line, and Implementation runs the fix
round — the loop does not re-queue a NOT READY verdict.

### Dispatch

The loop calls into no focused workflow, so it adds no dispatch
cases and no `ROUTABLE_WORKFLOWS` entries — its dispatch table is
empty. (`verify-fix` in the dispatch switch is the merge's
verify-fix workflow, not this loop's verify thread; `merge` is
Landing's workflow, not Quality's.)

## Landing role process loop (§1.36)

The second of the six role loops (§1.33–§1.38, in role order: PM,
Implementation, Quality, Landing, Fleet Ops, Knowledge). The six
loops share one implementation — the generic role-loop skeleton
(`leadLoop`, `workflows/library/lead-loop.ts`) — and each role's loop
is a named configuration of it: a per-role thread table as data
(`workflows/library/role-loops.ts`, LANDING_LOOP) plus a per-role
boot skill (`docs/skills/landing.md`). A loop never re-implements a
focused workflow; it calls into it.

### The Landing threads

Daily landing chain, in order — each step consumes the previous
step's output through launcher-supplied file paths, so the chain is
serial by data, not by schedule:

- **Rebase** — rebases each copy onto the latest tree and
  re-records its manifest. Workers run the rebase; the lead verifies
  the rebased tree.
- **Test batching** — batches and runs the higher-tier suites for
  each change. Workers run the batches; the lead verifies the batch
  results.

The two heads are independent (neither waits on the other) and run
in parallel — the loop claims one job per iteration in input order,
so "parallel" here is independence, not simultaneity. The chain
steps are serial after both heads:

- **Land queue** — orders the queue and authorizes the landing.
  Workers run the land-queue workflow and drive the merge for the
  authorized entry; the lead orders the queue and authorizes the
  landing — the authorization is Landing's own. Entries are created
  through the workflow, not by hand-editing the file: `run.add`
  carries each new entry, validated with the same rules the file
  validation enforces (non-empty issue + title + known status,
  unique issue) before it is appended — an entry without an issue
  is refused at creation, never written (defect 23; the Nov 26
  Landing-loop merge failed on an entry created without an issue,
  and the tier-1 failed after the tree was already merged).
- **Push** — pushes the manifest to dev. Workers push; the lead
  verifies the push landed in dev.

A chain step starts only when its predecessor's output is collected
(`waitsOn` on the loop job, checked against *succeeded* jobs, not
mere termination — a cancelled or failed predecessor stalls the
chain for the lead to investigate, rather than running on missing
input — while the independent head still proceeds). Landing has no
lead job: every thread calls into a focused workflow.

Out of the loop, on-demand — the loop never calls them: the release
(a release is tagged + branched at release boundaries, not daily)
and branch coordination + stale-path cleanup (periodic cleanup, not
daily).

### The interrupt protocol

One implementation, in the shared skeleton, for all six loops (the
PM loop's §1.33 states it; this loop wires it in, it does not
rebuild it). Three levels, every interrupt naming the order it
countermands: **queued** (a message for the next job boundary —
recorded, acked, the loop continues), **interrupt** (stop after the
current job — the loop acks and exits with verdict `interrupted`),
**kill** (stop at the next job boundary and do not re-drive — the
loop acks and exits `interrupted`, noting the job re-queues on its
lease). The check runs at the job boundary — after collect, before
claim. An invalid interrupt is recorded in the report's notes and
never acked; the loop continues. The hourly report carries the
interrupt count. The interrupt queue file is
`<stateDir>/interrupts/<loopId>.jsonl` (append-only); acks go to
`<stateDir>/interrupts/<loopId>.acks.jsonl`.

### Supervision

A thread whose sub-run is cancelled or refused is recorded in the
loop's report with the reason named, and the other threads keep
running. The loop records the dead thread; the lead re-queues it or
files it as a defect if the thread itself is broken. A loop run that
is interrupted mid-chain resumes from its liveness file
(`<stateDir>/liveness/<loopId>.json`): collected steps are not
re-run, the next step starts from the first uncollected job.

### Dispatch

The loop submits routed runs through the dispatch switch
(`workflows/library/dispatch.ts`), which is the single source of
truth for routing. The Landing loop's kinds are `rebase`,
`test-batching`, `land-queue`, and `push`; all four cases were added
with this loop (the workflows existed but no kind routed to them).
The dispatch table's `parallel` flag is per-kind parallelism, not
the thread grouping: `rebase` and `test-batching` are parallel (a
rebase works on the copy, a batch runs the suites — different
copies, no shared state), while `land-queue` and `push` are
sequential (the queue file is a single writer; the push writes the
dev branch — concurrent runs would race on either).
## Fleet Ops role process loop (§1.37)

The third of the six role loops (§1.33–§1.38, in role order: PM,
Implementation, Quality, Landing, Fleet Ops, Knowledge). The six
loops share one implementation — the generic role-loop skeleton
(`leadLoop`, `workflows/library/lead-loop.ts`) — and each role's loop
is a named configuration of it: a per-role thread table as data
(`workflows/library/role-loops.ts`, FLEET_OPS_LOOP) plus a per-role
boot skill (`docs/skills/fleet-ops.md`). A loop never re-implements a
focused workflow; it calls into it.

### The Fleet Ops threads

Round chain, in order — each step consumes the previous step's
output through launcher-supplied file paths, so the chain is
serial by data, not by schedule:

- **Throughput report** — reads the stage times, the queue, and
  the ledger, and writes the throughput report for the date.
  Workers run the throughput-report workflow; the lead names the
  bottleneck from the numbers in the hourly report.
- **Bottleneck detect** — cross-checks the throughput report,
  names the bottleneck from the numbers, evaluates the P0 bar,
  and files the fix when the bar passes. Workers run the
  bottleneck-detect workflow; the lead judges the bottleneck call
  and the fix.

A chain step starts only when its predecessor's output is collected
(`waitsOn` on the loop job, checked against *succeeded* jobs, not
mere termination — a cancelled or failed predecessor stalls the
chain for the lead to investigate, rather than running on missing
input).

The **self-review** runs in parallel with the chain: it is a lead
job — the lead writes the hourly self-review (the bottleneck + the
fix, the handoff-latency table, the VM-replacement verification,
the alarm status), and the loop records it as due, never dispatching
it to a worker.

The round cadence is 2 hours by day (7am–7pm Pacific) and 4 hours
by night, seven days a week. The cron is evaluated in UTC, so the
thread cron carries the UTC hour list for that cadence (`0
1,3,7,11,15,17,19,21,23 * * *` — 15,17,19,21,23,1,3 UTC are
7,9,11,13,15,17,19 Pacific, every 2 hours by day; 3,7,11 UTC are
19,23,3 Pacific, every 4 hours by night). The day window shifts by
one hour at the daylight-saving boundary; the 2-hour / 4-hour
cadence itself is preserved.

Out of the loop, on-demand — the loop never calls them: the
driver-skeleton preparation (prepared during Quality's final
verification of a build, not on the round cadence) and the
handoff-latency fix (driven by Alarm 5 when the handoff gap exceeds
5 minutes, not on the round cadence — the loop measures the gap
each round and carries the table, but the fix is driven by the
alarm).

### The interrupt protocol

One implementation, in the shared skeleton, for all six loops (the
PM loop's §1.33 states it; this loop wires it in, it does not
rebuild it). Three levels, every interrupt naming the order it
countermands: **queued** (a message for the next job boundary —
recorded, acked, the loop continues), **interrupt** (stop after the
current job — the loop acks and exits with verdict `interrupted`),
**kill** (stop at the next job boundary and do not re-drive — the
loop acks and exits `interrupted`, noting the job re-queues on its
lease). The check runs at the job boundary — after collect, before
claim. An invalid interrupt is recorded in the report's notes and
never acked; the loop continues. The hourly report carries the
interrupt count. The interrupt queue file is
`<stateDir>/interrupts/<loopId>.jsonl` (append-only); acks go to
`<stateDir>/interrupts/<loopId>.acks.jsonl`.

### Supervision

A thread whose sub-run is cancelled or refused is recorded in the
loop's report with the reason named, and the other threads keep
running — the parallel self-review still fires, and the chain
resumes from the last collected step. The loop records the dead
thread; the lead acts on it: re-queue it, or file it as a defect if
the thread itself is broken. A loop run that is interrupted
mid-chain resumes from its liveness file
(`<stateDir>/liveness/<loopId>.json`): collected steps are not
re-run, the next step starts from the first uncollected job.

### Dispatch

The loop submits routed runs through the dispatch switch
(`workflows/library/dispatch.ts`), which is the single source of
truth for routing. The Fleet Ops loop's kinds are
`throughput-report` and `bottleneck-detect`; both cases were added
with this loop (the workflows existed but no kind routed to them).
The dispatch table's `parallel` flag is per-kind parallelism, not
the thread grouping: both are sequential — the throughput report
writes one dated report file and the bottleneck run appends P0
filings to BACKLOG.md, both single-writer files two concurrent runs
would race on.
## Knowledge role process loop (§1.38)

The sixth of the six role loops (§1.33–§1.38, in role order: PM,
Implementation, Quality, Landing, Fleet Ops, Knowledge). The six
loops share one implementation — the generic role-loop skeleton
(`leadLoop`, `workflows/library/lead-loop.ts`) — and each role's loop
is a named configuration of it: a per-role thread table as data
(`workflows/library/role-loops.ts`, KNOWLEDGE_LOOP) plus a per-role
boot skill (`docs/skills/knowledge.md`). A loop never re-implements a
focused workflow; it calls into it.

Both threads are lead jobs — Knowledge's work is judgment + writing
(reading what landed, judging whether the docs reflect it, tracking
trends, writing the review), and there is no focused workflow for
"keep the knowledge current" or "review a landing", so no thread
calls into dispatch and the loop's dispatch table is empty. The
blind A/B rubric instrument is Knowledge's analytical tool, not a
loop thread: no focused workflow exists for it in the dispatch
table.

There is NO build-verification thread in this loop: Knowledge does
not verify builds (Quality is the sole verifier; Implementation
self-verifies first). The loop's check is the retroactive review
(does the documentation reflect what landed, do the trends hold).
No thread encodes a build-verification protocol (manifest audit,
code read, tsc, section re-run) — that protocol belongs to
Implementation's self-verify and Quality's independent read, not to
Knowledge.

### The Knowledge threads

Two lead jobs, both independent (neither consumes the other's
output), both firing on the round cron:

- **Keep-current** — every round. Knowledge maintains the project's
  memory: each round it checks whether the GOAL.md current-state
  lines, the BACKLOG.md record, and the design docs reflect the
  current state, and updates what drifted. When nothing drifted,
  the thread records that plainly and does not invent work.
- **Self-review** — the lead's own job: the hourly self-review to
  the Director (what was reviewed, what was learned, what is
  blocked, what is next, why Knowledge should not be fired). The
  loop records it as due, never dispatching it to a worker.

The round cadence is 2 hours by day (7am–7pm Pacific) and 4 hours by
night, seven days a week. The cron is evaluated in UTC, so the thread
cron carries the UTC hour list for that cadence (`0
1,3,7,11,15,17,19,21,23 * * *` — 15,17,19,21,23,1,3 UTC are
7,9,11,13,15,17,19 Pacific, every 2 hours by day; 3,7,11 UTC are
19,23,3 Pacific, every 4 hours by night). The day window shifts by
one hour at the daylight-saving boundary; the 2-hour / 4-hour cadence
itself is preserved.

Out of the loop, on-demand — the loop never calls them: the landing
review (when Landing notifies Knowledge at landing — Landing sends
the landing report the same turn as the landing report to the
Director, and Knowledge reviews what landed: documentation
follow-up, historical trends, analytical work; Knowledge is
retroactive, so the review waits for the landing and never gates
it) and the rubric instrument run (when the cutover decision calls
for it — the blind A/B rubric instrument is Knowledge's analytical
tool, run on the cutover's call, not on the round cadence).

### The interrupt protocol

One implementation, in the shared skeleton, for all six loops (the
PM loop's §1.33 states it; this loop wires it in, it does not
rebuild it). Three levels, every interrupt naming the order it
countermands: **queued** (a message for the next job boundary —
recorded, acked, the loop continues), **interrupt** (stop after the
current job — the loop acks and exits with verdict `interrupted`),
**kill** (stop at the next job boundary and do not re-drive — the
loop acks and exits `interrupted`, noting the job re-queues on its
lease). The check runs at the job boundary — after collect, before
claim. An invalid interrupt is recorded in the report's notes and
never acked; the loop continues. The hourly report carries the
interrupt count. The interrupt queue file is
`<stateDir>/interrupts/<loopId>.jsonl` (append-only); acks go to
`<stateDir>/interrupts/<loopId>.acks.jsonl`.

### Supervision

A thread whose sub-run is cancelled or refused is recorded in the
loop's report with the reason named, and the other threads keep
running. The loop records the dead thread; the lead acts on it:
re-queue it, or file it as a defect if the thread itself is broken.
A loop run that is interrupted mid-round resumes from its liveness
file (`<stateDir>/liveness/<loopId>.json`): the collected steps are
not re-run, the lead jobs fire again once per loop run (they are
recorded as due, never dispatched), and the liveness record
(`periodicRunsDone`) is durable across runs. A review that finds
the docs behind what landed is a finding, not a dead thread:
Knowledge names the drift, the file, and the line, and updates the
record — the loop does not re-queue a finding.

### Dispatch

The loop calls into no focused workflow: its dispatch table is
empty, and no Knowledge kind is routable. `verify-fix` is the
merge's workflow and `merge` is Landing's workflow — both are
routable, and neither is in this loop's table.
