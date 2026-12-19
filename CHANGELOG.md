# Changelog

All notable changes to AgentTS and DurableTS. This file lists major
non-breaking changes and all breaking changes, with migration guidance
for old workflows. Minor tweaks and internal bug fixes are not listed.
Future releases append r2, r3, … sections incrementally as notable
changes land. The bar for notable: would an end-user developer of
AgentTS need or want to know about this change?

## Versioning

There are no version numbers: no semver, no version field, no versioned
release. A workflow's version is its content hash
([BRA-52](https://linear.app/brandf/issue/BRA-52/workflow-library) Q4:
the hash is the version), and a run pins the exact source it was
submitted with in the frozen closure plus the engine version
(`dquickts-<pin>+durablets-<hash>`). Releases below are named r0
(the MVP) and r1. The CLI reports `agentts-host 0.1.0` (v0) — that is the
host's own version string, not a release version.

## r2

Work landed since r1 (2026-11-19), shipping in the r2 release.

### Added

**Snapshot convert command (`agentts snapshot convert`, [BRA-134](https://linear.app/brandf/issue/BRA-134/production-snapshot-converter)).** A suspended run's snapshot is bound to the engine build that wrote it — an engine upgrade (a dquickts pin bump) strands every parked run, because the new engine cannot read the old snapshot format. This command converts the snapshot in place: `agentts snapshot convert --state-dir DIR --run-id ID --dquickts TREE --new-sig-snap SNAP [--durablets-c PATH]` validates the checkpoint up front (it must exist and be a base — a delta, or a completed run with no manifest, is refused), recompiles the snapshot's bytecode cells from their recorded sources with the new engine's compile helper, re-links the new code into the old snapshot (atoms, constant pool, suspended frame pcs), and rewrites the state dir under the new engine version + format identity (blob/slice/keyframe, manifest keyframeHash/baseSize, registry + queue entry). The new engine version and format identity are computed from the target tree's pin + durablets.c, never taken on faith; the opcode table is parsed from the target tree's quickjs-opcode.h at runtime. The byte converter is a TypeScript port of the BRA-115 strip-and-recompile prototype (which proved the algorithm end to end); the only engine-native operation is recompilation, isolated in the shipped compile helper (`packages/durablets/compile-helper.c`, built per target engine with one `cc` invocation). A snapshot already at the target version is reported as already-converted, not rewritten (a stale record is fixed, the snapshot bytes untouched). All 8 fault-matrix cases refuse loudly with exit 2, no output written and no state touched: eval/`new Function` pre-suspension, same-line identity ambiguity, source drift, delta checkpoint, unremappable pc, class-table mismatch, missing checkpoint, and a present-but-uncompilable file (a genuine syntax error with every recorded excerpt present — the compile error stands and the drift verdict does not fire). The e2e proves the converted run resumes under the new engine with the identical result (`{"verdict":"RIGHT","total":7}`), while the unconverted copy is refused by the BRA-132 format gate. (The test file is `tests/test-bra134.ts`, run.sh section + suite-inventory.json entry `bra134`.)

**Server auto-restart workflow (restartServer, [BRA-245](https://linear.app/brandf/issue/BRA-245/server-auto-restart)).** The machine stops — the production worker server goes down, the tick/heartbeat loop stops — and today the recovery is a person. This workflow makes it automatic: detect what is down, restart it, verify `/health` answers `ok:true`, report back. Detection: the health check fails (GET `/health` refused, or answers with `ok` not `true`) OR the tick is stale (last tick older than `staleMinutes`, default 15, with pending work — the watchdog's `needsRestart` shape: a dead tick with nothing pending needs no restart). Restart: the standing command (`bun src/cli.ts worker serve --state-dir <dir> --port <N>`, detached via nohup, log to `<runs-dir>/server-restart-N.log`), from the run input's server command / state dir / port, never hardcoded to production. Verify: a bounded poll of GET `/health` — 30 attempts one second apart (30s total); a restart that is not verified is reported as not-verified, never as up. One run makes at most one restart attempt per target; a down server that won't restart is reported as a failure, loudly — not looped silently. An already-up server is verified only, never restarted. The tick-stale case is governed by the same rule: when `/health` is OK but the tick is stale with pending work, the server is up, so no restart happens — restarting the server cannot revive the tick agent (the tick agent beats the server via POST `/tick-beat` and the server only records `tick/state.json`); the tick agent itself is restarted by its own watchdog cron, the report names that, and the Director + affected leads are notified. The trigger is a 15-minute cron invoking the CLI (installed by the lead, not by the workflow). The report returns delivery payloads for the launcher (the Director when a restart happened or failed or the tick is stale; one per affected lead when a restart happened or the tick is stale); a routine verified-up check emits no payload. Owner is required, never assumed from the launcher; cancel is check-then-act; dry-run plans and writes nothing. (The test file is `tests/test-bra245.ts`, run.sh section + suite-inventory.json entry `server-restart`.)

**VM-replacement recovery workflow (recoverVmReplacement, [BRA-246](https://linear.app/brandf/issue/BRA-246/vm-replacement-recovery)).** A VM replacement kills the production worker server mid-run: runs are stranded at "running" in the queue, journals stop mid-slice, the tick goes dead. This workflow makes the recovery automatic: detect the replacement, restart the server, name every interrupted run with its resume point, and tell the affected leads which of their runs resumed and which could not. Detection: a boot-id record at `<stateDir>/boot-id` — the kernel's boot id (`/proc/sys/kernel/random/boot_id`), written by this workflow on real runs; the first run with no record establishes it (not a replacement); a later run whose current boot id differs from the recorded one is a replacement; a corrupt recorded id refuses loudly. Restart: on a replacement the workflow restarts the server with 245's helpers and verifies `/health`; the boot-id record is updated on detection, before the restart, so a failed restart does not re-fire detection on the same boot. Resume: the workflow does NOT drive the queue itself and does NOT execute a full tier-1 inside an exec trap — it classifies each interrupted run (mirroring the engine's `classifyStrandedEntry` evidence: journal lifecycle, registry rc, snapshot blob) and names the resume dir + resume point; the launcher drives the resumes (suite runs via `run.sh --resume-dir` at the first unfinished tier-1 section, workflow runs via the queue drive from the blob). A run with no resume dir recorded is reported as could-not-resume and its lead notified, never silently dropped. The trigger is a systemd user unit delivered to `<stateDir>/vm-recovery.service` on real runs and enabled once by hand; the unit starts the server at boot, runs 246 via the CLI with the input file, then drives the queue. The report returns delivery payloads for the launcher (the Director when a replacement was detected or the trigger established; one per affected lead with their runs, resumed vs could-not-resume vs failed). Owner is required, never assumed from the launcher; cancel is check-then-act; dry-run writes nothing (not the boot-id record, not the unit file, and it does not start the server) but still computes the classification. (The test file is `tests/test-bra246.ts`, run.sh section + suite-inventory.json entry `vm-recovery`.)

**Push manifest + push workflow (pushToDev, [BRA-260](https://linear.app/brandf/issue/BRA-260/lbr-push-manifest-push-workflow)).** The land path's last step: merges land to the live tree, but the push to dev is still done by hand — twice so far (post-r1 push, skill-move push), by the same procedure, each time a person rebuilding the manifest, verifying files against origin, pushing, verifying via the GitHub API. This workflow makes it repeatable and machine-driven, under LBR's landing authorization — never under a per-push approval from Brandon. It rebuilds the push manifest from the dev baseline on every run (the queue entry's `copies` + `order` as the input, the file list from the merge report, the content from the live tree — one row per file with sha256, git blob sha, and status `to-push` / `already-on-dev`), verifies every file against origin before pushing (read from the live tree and hashed, copied into the checkout, re-read and re-hashed there — a mismatch refuses loudly, naming the file, and nothing is pushed), pushes the to-push files to origin's `dev` branch, and verifies what landed via the GitHub API (`gh api` first, `curl` with GH_TOKEN / GITHUB_TOKEN from the environment as fallback; the refs route when the remote is not github.com). A push the API can't confirm is reported as not-verified, never as landed. An interrupted push verifies what landed before retrying — if every file already matches dev, the workflow reports already-pushed (verified) instead of pushing twice. A held push (`run.holdPush`) reports the hold and stops. A blocked queue entry refuses with the failure named. The checkout is a git clone of brandf/agentts at `dev`, prepared by the launcher — the workflow never clones origin and never handles credentials. The queue file is never rewritten. Owner is required, never assumed from the launcher; cancel is check-then-act; dry-run plans and writes nothing. (The test file is `tests/test-bra260.ts`, run.sh section + suite-inventory.json entry `push`.)

**Dual-report verification workflow (dualReportVerdict, [BRA-256](https://linear.app/brandf/issue/BRA-256/qa-regression-verification-workflow-dual-report-verdicts)).** On Nov 20 a FAIL verdict sat unrouted ~5 hours because routing was a chat message. This workflow is the verdict route in the commit mechanism: it re-verifies a fixed item end to end — by driving the test-batching workflow in-run as a child run (one BatchChange per item, the item's tier-1 sections in a scratch tree containing the fix) — and dual-reports the verdict to the owning lead's chat AND to the Director in the same run, never only in QA's own chat. A FAIL names the failure + evidence in both payloads; an unable-to-verify item (the tree is absent, a suite is not a registered tier-1 section) is reported with the reason named, never dropped; an item with no owning lead goes to the Director, recorded. The workflow sends no messages — the report returns one delivery payload per recipient and the launcher delivers them. It never files a bug and never packages a handoff. Owner is required, never assumed from the launcher; cancel is check-then-act; dry-run plans and writes nothing. (The test file is `tests/test-bra256.ts`, run.sh section + suite-inventory.json entry `dual-report`.)

**Throughput report workflow (throughputReport, [BRA-247](https://linear.app/brandf/issue/BRA-247/throughput-reporting)).** The alarms' first half (CPU component 11 of 11): for one day, report the throughput numbers the Director's counting rule defines — a task counts when it is completed verified work (a done run naming the item in the window + a merge report with verdict "merged"), landings listed separately, nothing double-counted. Per queue item in the window: pickup-to-landed (the copy creation time — the copy's manifest `copiedAt`, falling back to the copy dir's mtime, earliest copy wins for a multi-copy item — to its landed time; the ledger's earliest startedAt is NOT the pickup, per the Director's Nov 22 ruling, because it drops the setup lag the standing latency keeps), verify time (the merge report's `suite.elapsedMs` — the tier-1 wall on the merged tree), close time (the land-to-close gap, recognized only as `closed <ISO timestamp>` in the queue notes, else unknown with the reason named), and build time (the sum of active wall over the item's done runs — wall minus gate-hold). Totals: items in window, tasks completed, landings, median pickup-to-landed, median verify time, done/failed run counts, the cost of a kill (failed runs' active wall and tokens; 0 when there are no failed runs, null when failed runs exist but none has a known wall time), skipped ledger lines, collected records, undated runs. Stalled steps are numbers, never silence: an item in status ready/blocked/paused unmoved for longer than `run.stalledAfterMs` (default 2h) is listed with its status named. The audit section carries one observation per workflow with done runs in the window — the audit's rule (median of the last 5 done runs, active wall) against the baselines file's threshold (baseline x 3.0), with the baseline status present/no-baseline. Machine-down is a verdict, not a guess: no new runs in the window AND the production server down (`run.serverUrl` `/health`) — a quiet window with the server up is a quiet window, named as one; no serverUrl means the check was skipped and logged. The workflow never restarts the server. Sources: the ledger tail (last 20 lines, byte-capped at 16KB, header `BTAIL <printed> <total>` so the report names tail incompleteness), the audit baselines file (missing is NO-BASELINE, corrupt is reported, never parsed past), the land queue file (48KB bound; missing is reported, invalid refuses the run; an entry whose only defect is an out-of-vocabulary status is skipped-with-reason and named, and a "pending_qa" entry is counted as pending and shown as awaiting QA), and the merge reports (caller-supplied, in time order; a report belongs to an item when its mergeId, normalized, contains the item's normalized issue key; last match wins; a missing or malformed report is missing-with-reason, never a refusal). The run→item join attributes build time and window membership (NOT pickup — pickup is the copy creation time): a run names an item when the runId's middle key equals the item's issue key after normalization (`run-bra210c-accept-real` names BRA-210c and NOT BRA-210 — one token, never a prefix). A missing source is reported with the reason named, never a refusal (except a corrupt queue or a structurally invalid queue entry, which refuses). Owner is required, never assumed from the launcher; cancel is check-then-act; dry-run plans and writes nothing. The daily brief optionally reads 247's report (`run.throughputReportPath`) and renders one Throughput card: present renders the section, absent renders without it, malformed records missing-with-reason and still renders; the read never blocks the brief. (The test file is `tests/test-bra247.ts`, run.sh section + suite-inventory.json entry `throughput-report`.)

**Bottleneck detection workflow (detectBottleneck, [BRA-248](https://linear.app/brandf/issue/BRA-248/bottleneck-detection)).** The alarms' second half (CPU component 11 of 11): watch the numbers 247 reports, identify the bottleneck, and file a P0 with numbers when a throughput stage of the machine is the bottleneck and the P0 bar is met. 248 reads the same sources 247 reads (the ledger tail, the audit baselines file, the land queue, the merge reports) PLUS 247's report — it re-derives the decomposition from the sources and cross-checks it against 247's report when one is supplied (a mismatch is logged, never fatal). Per item, pickup-to-landed decomposes into build (sum of active wall over the item's done runs), verify (the merge report's `suite.elapsedMs`), and queue-wait (the residual: pickup minus build minus verify, clamped at 0, the clamp logged). The bottleneck is the component with the largest MEDIAN share of pickup-to-landed across the decomposed items: a share of 0.5 or more names it; below 0.5 no single stage dominates ("none", reported, not filed); no complete decomposition means "unknown" (reported, not filed, the reason named). Machine-down overrides: no new runs in the window AND the production server down — the bottleneck IS the machine down, share 1.0, every item in the window blocked. Kinds: "machine-down", "merge" (merge bandwidth), "queue-wait" (the serial queue / LBR wait), "build" (build-stage slowness — the slowest workflow, by median active wall, is named in the filing), "none", "unknown". The P0 bar is Brandon's bar: ETA saving = bottleneck share x median pickup-to-landed x items blocked (wall-clock ms); expected saving = probability x ETA saving (expected value counts for speculative items); the P0 passes when expected saving beats the fix cost (`run.fixCostMs`, build + verification, one number; `run.fixProbability`, default 1). No fix cost supplied means the bar cannot be evaluated — reported, not filed, the reason named. A P0 without numbers is an opinion, not a filing. Filing: while the Linear free-plan limit holds, the goal's BACKLOG.md is the filing target — the entry carries its marker (`fleet-ops-p0: <bottleneck>/<date>`), title, priority P0, estimate in hours from the fix cost, code area, acceptance criteria, parent BRA-248, source + the numbers. 248 does not file a second P0 for the same bottleneck while the first is unanswered — "unanswered" means the filing is still present in BACKLOG.md with no `- **Resolved:**` line recorded under its entry (a human answers a P0 by adding that line under the entry; the filing itself says so). A filed P0 stops the pass until it is answered — 248 returns the filed/open P0 in its report; the workflow itself halts nothing — it reports the stop. 248 never fixes the bottleneck, never takes implementation work, never sits in the critical path of a build. Owner is required, never assumed from the launcher; cancel is check-then-act; dry-run plans and writes nothing. (The test file is `tests/test-bra248.ts`, run.sh section + suite-inventory.json entry `bottleneck-detect`.)

**Lead-loop skeleton (leadLoop).** The generic lead-loop skeleton every lead boots as its main entry point: one workflow (`workflows/library/lead-loop.ts`), configured per lead by a dispatch table in the run input (data, not code). Per iteration it checks cancel (check-then-act), progress-checks its submitted sub-runs pull-only, collects completed reports (bounded at 48KB), files first to BACKLOG.md in the same iteration, claims the next job for its owner from the launcher-supplied list, dispatches per the table via BRA-176 dispatch (whose switch is the single source of truth — the loop checks dispatch's resolution against the table and fails the job loudly on a mismatch, never invoking a workflow from the table directly), submits the routed run through the scheduler with `--adapter direct`, runs periodic work on cron, parks cheaply between jobs, and emits liveness to `<stateDir>/liveness/<loopId>.json` (also the loop's durable cross-shift state: a later run seeds its submitted-run map + collected-run set from it). Owner is required, never assumed from the launcher; a decide is surfaced, never answered; the loop never closes an issue, merges code, or decides acceptance. The loop runs until cancelled (`maxIterations` caps scratch/test runs). V0 claims from the launcher-supplied job list (the shared queue carries no claimable kind field — see the BACKLOG.md follow-up); the dead-owner drill's Director-side half is boot validation, not this build. (No Linear issue exists for this change while the workspace is at its free-plan issue limit; the test file is `tests/test-lead-loop.ts`, run.sh section + suite-inventory.json entry `lead-loop`.) **A dispatch fix rides with this build:** the loop is the first consumer that submits a routed run (BRA-176 tested routing only), and submitting flushed out a dispatch defect — every two-layer switch case built `runId + workDir` and omitted the target workflow's own required `<id>` field, so the CLI schema gate refused the routed input. This build fixes the two cases the loop exercises — dependency-mapping (`mappingId` added, `workDir` dropped) and worker-lifecycle (`lifecycleId` added) — plus the per-case project pick (`pickProject`: mapping's case picks the full project with `workDir` + `resumeDir`, every other two-layer case picks the base project without them) and the loop's `runId` injection (the task fields always carry `runId` = the submit run id, so the sub-workflow's cancel check looks its own queue entry up by it), with regression checks in `tests/test-bra176.ts` §C and the lead-loop test §C; the remaining cases (triage, breakdown, daily-feed, scheduler, merge, verify-fix, gc) carry the same defect class and are filed as a BACKLOG.md follow-up. **QA fix round (same build, before landing):** QA's verification found three blocking defects, all fixed here — (1) the liveness counters (`jobsCompleted`/`jobsPending`) and the report's `collected` list were per-run while `submitted` was cumulative, so after a cross-shift collection the file contradicted itself; the counters now come from the durable sets and `collected` seeds in as placeholders, so both lists and both counters are cumulative; (2) a job refused for no dispatch-table entry was never marked claimed, so it was re-claimed every iteration and starved later jobs — the refusal path now marks it claimed; (3) a cancelled sub-run was treated as still-running and stranded its job as pending with verdict 'completed' — cancellation is now terminal (job refused with the cancellation named, kind unblocks). Plus the Low: an untitled `fileFirst` item was skipped silently — it is now recorded with the reason named, in the job outcome and the report's notes. New §D cases D13 (cross-shift counters), D14 (continuation after refusal), D15 (cancelled sub-run); D8 extended (untitled fileFirst item + cumulative collected).

**Daily brief workflow (dailyBrief, [BRA-274](https://linear.app/brandf/issue/BRA-274/program-manager-daily-report-exec-brief-workflow)).** The daily report / exec brief workflow (CPU component 9 of 11): one workflow, three phases selected by `run.phase` — `prompt` (05:30), `aggregate` (06:30), `brief` (07:00), one phase per cron, the crons stay as triggers. The workflow sends no messages: the prompt phase returns one prompt payload per roster lead (target chat id from the roster; the message names the 06:00 deadline, the schema reminder, the reports-dir path, and the rule that a lead with nothing to say writes a short status and empty lists, never nothing) and the brief phase's report returns the delivery payload (dated HTML path + must-know line) for the launcher to send to main chat at 07:00. The aggregate derives decisions-needed (every `needs_pm`, roster order, attributed), must-know (Director-supplied `run.mustKnow`, then the program-manager report's optional `mustKnow`, then the first decision), risks (every `solutions[].problem`), per-lead sections (status + numbers with trend arrows vs the prior day), and the Director's own report (overall state from the goal notes, what changed from the ledger + status changes, what is next from the backlog + predictions) deterministically, and the brief renders the dated HTML exec brief from the aggregation with the Nov 21 template structure. A missing lead report is noted with the reason named and never blocks the brief; all lead-report fields except `lead` and `date` are optional (an absent optional field is empty, never invalid); a wrong shape on a present field is invalid and recorded missing-with-reason. The lead-report schema gains optional `mustKnow?: string`, used from the program-manager report only (a `mustKnow` on another lead's report is ignored and logged); the skill's daily-report schema section lists it as optional. Predictor-record scoring is out of this build — the aggregate reads the predictor record and logs it, but does not score predictions. Owner is required, never assumed from the launcher; cancel is check-then-act; dry-run writes nothing. (The test file is `tests/test-bra274.ts`, run.sh section + suite-inventory.json entry `daily-brief`.)

**Land queue workflow (landQueue, [BRA-261](https://linear.app/brandf/issue/BRA-261/land-queue-workflow)).** The landing queue (CPU component 10 of 11): one workflow, the queue file's single writer — it orders the landing queue from the queue file (ready first by `ready_at` ascending, then blocked, then paused, then landed as history; `order` reassigned 1..N, so the file on disk IS the ordered queue). A "ready" entry with a failed or missing verification transitions to "blocked" with the failure named in the notes; a blocked entry with a passing verification stays blocked until a caller sets status "ready" in an update — the workflow never promotes on its own, only demotes. Caller updates (`run.updates`) apply to matching entries by issue before ordering; an unknown issue refuses the run. `authorization` is the settled `MergeAuthorization` imported from merge.ts and validated when present. The workflow accepts both entry shapes the file carries (orders with `copies[]` + `parts[]`, and queue-managed orders with singular `copy`, no `parts`, flat `authorized_at`) and preserves every top-level key; it does not fabricate `parts` or convert `copy` to `copies`. Reads/writes go through exec traps in the dispatch pattern (base64 chunks + temp + rename + read-back); the queue-file read bound is 48KB (the live file is already 19,577 bytes) — a file over the bound is refused loudly, never truncated. Cancel is check-then-act; dry-run orders and writes nothing. (The test file is `tests/test-bra261.ts`, run.sh section + suite-inventory.json entry `land-queue`.)

**Land-queue rotation ("Unfiled: land-queue.json needs rotation before it hits the 48KB read bound (Low)").** The land-queue workflow now rotates landed entries as part of the run, so the queue file never needs a hand-operated rotation before it hits the 48KB read bound: when the file at read time is at or over 36KB (75% of the bound — the headroom covers one full merge cycle at the burst growth rate), the 5 most recent landed entries stay and all older landed entries move in full to a dated history file (`land-queue-rotated-<YYYYMMDDTHHMMSSZ>.json`, one file per rotation, named for the run's time), recorded in `updated`, a top-level `rotation` record (appended to a `rotations` array; an existing singular `rotation` seeds the array first), and the report's notes. The history file is written first, then the live file is re-read immediately before the live write — if the bytes differ, the whole run refuses loudly and writes nothing to the live file. A dry-run plans the rotation and names it in the notes, writing nothing. A file already over the bound still refuses before any rotation — the rotation does not rescue it.

**Rebase workflow (rebaseCopy, [BRA-262](https://linear.app/brandf/issue/BRA-262/rebase-workflow)).** Bring a copy onto the latest tree before merging — the step before the merge workflow, not a second merge path. The three-way diff comes from the merge workflow's own sparse-diff script; each copy-changed file is classified with `classifyMergeFile`; a conflict (both sides changed the file differently) refuses loudly before anything is written, the conflicting files named, the copy's manifest byte-identical. A clean rebase re-records the manifest against current live in-shell (live hashes, temp + rename, the `record-copy-manifest.sh` format) and verifies it by re-running the sparse diff (every entry must have base == live). A manifest already current reports rebased and writes nothing (idempotent re-run). A baselines change is not a rebase conflict; the merge refuses baselines at merge time. The rebase never writes live and never merges. Cancel is check-then-act; dry-run plans and writes nothing. (The test file is `tests/test-bra262.ts`, run.sh section + suite-inventory.json entry `rebase`.)

**Test-batching workflow (batchTests, [BRA-263](https://linear.app/brandf/issue/BRA-263/test-batching-workflow)).** Verify a stack of changes passes together without re-verifying each change from scratch. Each suite runs as the run.sh leaf (`run.sh --bash --only <slug>`), output to a per-suite log file, the verdict from the progress.jsonl section row; suites run sequentially, one at a time. Per-suite results are recorded incrementally (atomic write per suite to `<resumeDir>/batch-state.json`), so a resumed batch skips completed suites — a recorded failure is a completed suite, never re-run; retrying a failure is a new batchId. The report carries per-change results (change, suite, pass/fail, log path) plus the stack verdict: passed only when every suite of every change passed, failed naming the first failing change + suite. A failed change never rides a passing stack. The workflow does not edit the queue file; it returns per-change results for the caller (LBR) to apply. Cancel is check-then-act; dry-run plans and writes nothing. (The test file is `tests/test-bra263.ts`, run.sh section + suite-inventory.json entry `test-batching`.)

**Merge report carries the LBR authorization (merge.ts schema change).** The merge workflow's report now carries the LBR authorization in its schema: `MergeCopyInput` gains optional `authorization?: MergeAuthorization` (`authorizer`, `authorizedAt`, `channel`, `verificationSummary`, `expectedNewBaseline`, optional `note`), and `MergeReport` gains `authorization: MergeAuthorization | null`, carried verbatim from the input and null when absent — the field is present on every report, so a re-check reads it without guessing whether the workflow version knows about it. The record itself now proves the landing went through LBR first: the fallback and loop landings wrote the field post-hoc from the driver; the landing driver now passes the authorization as workflow input instead. A real merge without an authorization — or with a malformed one — refuses loudly before the diff step, before anything is written, with verdict `"failed"` and a note naming the missing or malformed authorization; a dry-run without one is fine, because LBR needs the dry-run plan to verify before authorizing. Validation is light: `authorizer` and `authorizedAt` must be non-empty strings, `channel` / `verificationSummary` / `expectedNewBaseline` must be strings (empty allowed), `note` when present must be a string; no date parsing — the field is a record, not a clock. No other merge behavior changes. (No Linear issue exists for this change while the workspace is at its free-plan issue limit; the record is the BACKLOG.md filing "merge record should carry the LBR authorization" at line 297. The test file is `tests/test-bra159.ts`, extended in place — no new test file, no new suite section, no run.sh or suite-inventory.json change.)

**Breakdown BACKLOG.md fallback.** When a Linear create is refused with the free-plan issue limit, the breakdown workflow now files the unfiled tasks to the goal's BACKLOG.md in the complete form (title, priority, estimate, code area, acceptance criteria, parent, source) and records the backlog md as the filing location in its report, instead of failing the acceptance on a platform limit. A non-limit refusal still fails loudly with nothing half-done. (Backlog-md fallback decision, Nov 21, 2026; filed in the goal's BACKLOG.md — no Linear issue exists for this change while the workspace is at its free-plan issue limit.)

**Workflow run ledger
([BRA-165](https://linear.app/brandf/issue/BRA-165/workflow-run-ledger-record-tokens-wall-clock-per-run-efficiency-measurement)).**
Every terminal run now leaves one record in
`<stateDir>/ledger/run-ledger.jsonl` with wall clock, trap/job
counts, and tokens as reported by workers — the per-run efficiency
numbers the dynamic scheduler and the audit build on. Tokens are
explicit unknown (`null`) when no trap reports any: the
complete-job payload carries no token counts and no adapter
reports them today, so the ledger never invents a number. The
scheduler can rank queued work by ledger cost
(`rankQueueByLedgerCost`); run ordering itself is unchanged.
Migration: none — the ledger is append-only and best-effort; a
ledger write failure never fails the run it measures.

**Workflow efficiency audit
([BRA-166](https://linear.app/brandf/issue/BRA-166/workflow-efficiency-audit-ratchet-per-workflow-baselines-tighten-only)).**
The bench's ratchet discipline now exists for workflows: `bun
src/workflow-audit.ts --state-dir <dir>` reads the run ledger and
checks each workflow's median active wall time and tokens per run
against its baseline, flags a confirmed regression with numbers, and
tightens baselines automatically on sustained improvement. Baselines
live with the ledger under `<stateDir>/ledger/` (wall time is
machine-dependent, so they are per state dir, not in the repo);
loosening needs a human decision with a recorded reason
(`workflow-audit.ts loosen <metric> <baseline> --reason "..."`).
Tokens stay explicit unknown until an adapter reports them — a
workflow with no token-reporting runs is reported UNKNOWN, never
scored as zero. Migration: none — the first audit seeds baselines
from the ledger's recorded runs.

**Merge workflow
([BRA-159](https://linear.app/brandf/issue/BRA-159/merge-workflow-encode-the-worker-per-copy-merge-as-a-workflow)).**
The worker-per-copy merge is now a workflow instead of a manual
procedure: given a worker copy and the claimed files, `mergeCopy`
(`workflows/library/merge.ts`) refuses loudly, writing nothing,
when a tier-1 is in flight, when the copy-time manifest
(`scripts/record-copy-manifest.sh`, recorded at copy time) is
missing, when the diff is not confined to the claimed files, when
any file conflicts three-way against the manifest base, or when
the baselines file differs; otherwise it applies the diff, verifies
the post-merge diff is empty except live-only files, typechecks,
and runs tier 1 with a fresh resume dir, reporting the counts
against the pre-merge baseline. Live-only files are preserved, the
baselines file is never merged from a copy, and host.ts conflicts
go to a human. A dry-run mode plans the merge without writing.
Migration: none — the manual merge procedure still works; the
workflow is the encoded form of it. The workflow applies the diff
but never decides acceptance: the PM reviews the merge report and
closes.

**Launch attribution + run visibility + run cancel
([BRA-211](https://linear.app/brandf/issue/BRA-211/launch-attribution-owner-and-progress-visibility)).**
A workflow run now records who launched it AND who owns it — two
fields, not one. `launchedBy` is provenance: the session that
submitted the run. `owner` is the session that executes and drives
it; only a job-looping session (a lead) can be an owner, and the
engine records the owner as given without validating lead-ness —
the launcher is responsible for naming a lead, and the Director
launches with owner set to the lead and never owns. `agentts run`
takes `--launched-by <session>` and `--owner <session>` (env
`$AGENTTS_LAUNCHED_BY` / `$AGENTTS_OWNER` as fallbacks; either
absent = legacy, nothing recorded), stored on the queue entry and
stamped on the run entry at start; run/call children and fork
branches inherit both from the parent. `agentts status <runId>`
shows both fields; `agentts runs [--owner <session>]
[--launched-by <session>] [--limit N] [--json]` lists runs
newest-first (default 50 rows, so the list stays under the ~60KB
exec-trap stdout cap even with hundreds of runs) — filtering by
owner is the primary query (the runs a lead drives), by launchedBy
the provenance query. Visibility is pull-only: no push path, no
long-poll progress watch. `agentts cancel <runId> [--reason R]
[--launched-by <session> | --owner <session>]` flips the queue
entry to `cancelled` and journals a `run-cancelled` event; the
driver never drives a cancelled run again. Cancel is
check-then-act: before advancing a run (each drive step), the
driver re-reads the run's cancelled flag from the live queue
(runQueue checks before the first slice, driveToCompletion checks
before each step); the run's state is the source of truth. A
cancel landing mid-drive wins over the drive's outcome, and a
cancelled run leaves no ledger entry. The owner OR the launcher
may cancel an attributed run; any other session is refused loudly,
naming both recorded sessions. A run with neither recorded takes
the legacy operator path. The CLI cancel also cancels the run's
queued/running worker server jobs best-effort; an unreachable
server is a warning, not a failure of the cancel. A
`run-cancelled` event makes `runStatusFromJournal` report
`cancelled`, sticky within its drive segment — a re-submitted
runId starts a fresh segment, so an old cancel does not stick to
the new run. Migration: none — existing runs have neither field
and behave exactly as before.
Scope line (BRA-211 comment 00830b48, BRA-160 comment 9801fe71):
this issue RECORDS the fields and resolves the pseudo-name; it
does NOT enforce routing — owner-routed dispatch (owner-preferred
job/exec, owner-only decide), owner failure/reassignment, and
dead-owner detection are the scheduler's job (BRA-160).
(`owner` dispatch resolution — a job targeting `owner` resolves to
the run's `owner` field, NOT `launchedBy`, and refuses loudly
when the run has no owner — is the second half of BRA-211 and
follows in the same issue, as tag + resolve only: no scheduler
filter, no worker-session presentation.)

**Breakdown workflow
([BRA-210](https://linear.app/brandf/issue/BRA-210/triage-breakdown-workflow-prioritize-backlog-sort-dependencies-break)).**
A feature issue now becomes filed, estimated tasks through a
workflow instead of a manual procedure: given a filed parent
issue and a split authored by the launcher (the PM lead, in
`run.plannedTasks` — the workflow files the split, it does not
invent estimates or code areas from prose), `breakdownIssue`
(`workflows/library/breakdown.ts`) validates the input purely,
reads the parent via the Linear CLI (a parent that is not filed
refuses as a wish), lists the parent's existing children for
idempotency, files each missing task in Linear with the parent's
full URL in the description and as a link attachment (never a
bare key), `parentId`, estimate, and priority, verifies every
filing by reading it back, rebuilds the parent's `## Breakdown`
section deterministically, and reports the filed task list with
Linear links. A dry-run plans without filing. A partial filing
is NOT rolled back — filed-so-far stays filed and a re-run picks
them up as already-filed. Owner is required in the run input
(launched by the Director with owner set to the PM lead; the
Director never owns); cancellation is check-then-act at the
driver level. Every Linear CLI output is bounded in-shell at
40KB, under the ~60KB exec-trap stdout cap. Migration: none —
the manual breakdown procedure still works; the workflow is
the encoded form of it. The workflow never closes an issue,
never merges, and never decides acceptance: the PM reviews the
report and closes.

**`owner` resolution at dispatch — tag + resolve only
([BRA-211](https://linear.app/brandf/issue/BRA-211/launch-attribution-owner-and-progress-visibility),
second half).** A job whose spec carries `target: "owner"` now
resolves at dispatch — in the Host's job-trap path, before the
adapter sees it — to the run's `owner` field (the session that
executes and drives the run, NOT `launchedBy`; there is no fallback
to `launchedBy`). The resolution is re-derived from the run on
every dispatch, journaled as `job-owner-resolved` (runId, trapId,
the resolved session), and rides the trap arg as `targetSession`,
so the enqueueing adapter stamps it on the Job record — the owner
tag on the shared queue, which BRA-160's enforcement reads. A run
with no `owner` recorded refuses an owner-targeted job loudly, and
any other target value is refused loudly (named targets belong to
BRA-50). An absent target means untargeted: today's behavior,
unchanged. `JobSpec` gains optional `target?: string` (the shape is
now `{ spec, input, target? }`); `Job` gains `target` (as requested)
and `targetSession` (resolved); `POST /enqueue` accepts both.
Dedup stays (trapId, spec). The direct adapter runs the job
in-process: the resolution is recorded in the journal, no dispatch
choice exists to enforce. Scope line (BRA-211 comment 00830b48,
BRA-160 comment 9801fe71): this issue RECORDS the fields and
resolves the pseudo-name; it does NOT enforce routing — owner-routed
dispatch (owner-preferred job/exec, owner-only decide), owner
failure/reassignment, and dead-owner detection are the scheduler's
job (BRA-160). Migration: none — jobs enqueued without a target
carry nulls and behave exactly as before.

**Triage workflow
([BRA-210](https://linear.app/brandf/issue/BRA-210/triage-breakdown-workflow-prioritize-backlog-sort-dependencies-break)).**
The backlog is now ranked by a workflow instead of by hand:
`triageBacklog` fetches the open list through the `linear` CLI
(`list_issues`), ranks it against the GOAL.md r2 order +
parallel-work map, and writes a dated ranked queue JSON + a stable
`ranked-queue.json` + a drift note for the PM (in the goal's hidden
files). The ranking is (bucket, GOAL.md position, Linear priority,
id): ready, gated-but-speculable (decision-gated — flagged, never
speculated), blocked (an open dependency), parked (won't-fix,
out-of-r2, or parallel-track). The drift note flags what the ranking
moved relative to GOAL.md — unslotted items, a higher-priority item
sitting below a lower-priority one, GOAL.md listing an item in flight
that Linear shows closed, and items with no code area in the
parallel-work map. The workflow proposes order; it never changes
order, never files to Linear, never closes an issue, never merges
code, and never decides acceptance — the PM decides. The run input
is two layers (`{ project, run, launchedBy?, owner }`); `owner` is
required and never assumed from the launcher. Cancellation is
check-then-act before the write step. Migration: none — the first
run writes the queue + drift note where dispatch reads them.

**Dependency mapping
([BRA-251](https://linear.app/brandf/issue/BRA-251/dependency-mapping-build-dependency-graph-from-the-triage-queue)).**
Triage's ranked queue is now persisted into the dependency graph the
scheduler reads, instead of being re-derived per run: `mapDependencies`
(`workflows/library/dependency-mapping.ts`) reads the queue JSON +
the GOAL.md release plan in a bun graph script
(`scripts/dependency-graph.ts`) and writes a dated dependency graph
JSON + a stable `dependency-graph.json` (in the goal's hidden files).
Nodes are the queue items with their rank; edges are `dependsOn` /
`blocks` from the items' lists plus derived `conflict` edges for
ready/gated items sharing a non-`unknown` codeArea (they cannot run
in parallel; `unknown` areas never conflict). The graph is a pure
function of the queue — `generatedAt` is the queue's `generatedAt`,
so the same queue yields the byte-identical graph — and a supplied
previous graph is diffed into edge-change counts in the report. The
graph itself never crosses a trap boundary (only a one-line summary
does). The workflow never touches Linear, never closes an issue,
never merges code, and never decides acceptance. Migration: none —
the first run writes the graph where the scheduler reads it.

**Daily queue feed workflow
([BRA-252](https://linear.app/brandf/issue/BRA-252/daily-queue-feed-publish-the-prioritized-queue-the-fleet-works-from-each-day)).**
The fleet's daily queue is now published by a workflow instead of
being re-derived by hand: `publishDailyFeed` reads the triage
ranked queue JSON + the dependency graph JSON + GOAL.md and writes
a dated daily feed JSON + a stable `daily-feed.json` (in the goal's
hidden files). The feed is the ready + gated-but-speculable queue
items in queue rank order, each carrying `conflictsWith` from the
graph's conflict edges; blocked and parked items are counted, never
fed. There is no cap — the scheduler applies quotas, not the feed.
A missing graph file refuses loudly, as does a graph from a
different triage run (triageId mismatch). Feed items whose GOAL.md
position disagrees with their rank carry a drift note, in triage's
categories, feed items only. The workflow never touches Linear, never
closes an issue, never merges code, and never decides acceptance —
the PM decides. The run input is two layers
(`{ project, run, launchedBy?, owner }`); `owner` is required and
never assumed from the launcher. Cancellation is check-then-act
before the write step. Migration: none — the first run writes the
feed where the scheduler reads it.

**Dynamic scheduler
([BRA-160](https://linear.app/brandf/issue/BRA-160/dynamic-scheduler)).**
The OS thread scheduler: `DispatchScheduler` now enforces the
owner tag on the shared queue — decide traps are owner-only (only
the owning lead's workers answer a decide for its run), job/exec
traps are owner-preferred (the owner claims them first; if the
owner is idle, other loopers may claim them — a slow owner never
stalls the pipeline), work-stealing takes from the deepest
other-owner queue (ties: oldest job's age, then owner id
lexically), and priority still dominates owner preference (an
Urgent job for a cold worker beats a Medium job for the warm
owner). A serial-commit lock makes jobs of a serial spec
(default `["merge"]`) takeable only while no job of that spec is
running. Dead-owner detection is exposed via GET `/owners` plus
the pure `detectDeadOwners` (lease expiry on the owner's claimed
jobs is the primary trigger, the Director's supervision check the
secondary; a missed daily report is a lagging signal, never the
trigger — the engine never reassigns by itself). Reassignment is
POST `/reassign-run` plus the `reassignRun` workflow
(`workflows/library/scheduler.ts`): it updates the run record in
the queue + registry and retags the run's queued + running jobs
in place, including any pending decide (named explicitly in the
response); a re-dispatch after reassignment adopts the deduped
job with the NEW tag even when the re-dispatching host still
carries the old one. The run input is two layers
(`{ project, run, launchedBy?, owner }`); `owner` is required and
never assumed from the launcher. Cancellation is check-then-act
before the reassign step. Known limit: reassignment is defined
for dead or unresponsive owners — a live Host that already loaded
the run's registry entry keeps resolving the old owner from its
in-memory copy until it reloads, while the server-side retag
still covers every already-enqueued job. Migration: none — a
queue with no owner tags selects exactly as v1 did.

**Long-lived workers
([BRA-213](https://linear.app/brandf/issue/BRA-213/long-lived-workers)).**
Workers are long-lived looping sub-agents owned by a lead: the
runner (`plugins/muse/worker-loop.ts`, script mode) presents a
stable worker id AND its owner session at every get-job (the
server records the owner — last presentation wins — and the
scheduler reads it for owner-routed dispatch; `get-job.ts` does
the same for the subagent leg, and `WORKER.md` carries the
long-lived standing instructions). Lifetime: idle timeout 30
minutes by default (`DEFAULT_WORKER_IDLE_TIMEOUT_MS`, overridable
per worker with `--idle-exit-ms`, explicit 0 disables it); clean
shutdown on lead close — the worker finishes its in-flight job,
completes it, then exits, and never claims another job
(get-job answers `{ job: null, closed: true }`, heartbeat answers
`{ closed: true }`, SIGTERM/SIGINT finish the job then exit).
The worker registry (`src/worker-registry.ts`, pure) derives
owner + spawned-at + last-seen + status (alive/idle/closed/dead;
dead is derived from silence, never self-reported) from the
server's worker store, exposed as GET `/workers` (optional
`?owner=` filter — the PM's unfiltered view), POST
`/register-worker` (a worker with no owner is refused, loudly),
and POST `/close-worker` (idempotent; wakes parked get-job
waiters). Closed records persist with status closed — removed
from the active pool, not deleted. The `manageWorkers` workflow
(`workflows/library/worker-lifecycle.ts`) is the lead-facing
surface over register/list/close (one entry, `run.operation`
selects). Workers are NOT persisted: no memory file, no chat
session, no durable identity; context dies with the worker. A
killed worker's leased job re-queues on lease expiry and
completes on another worker (maxAttempts 3, existing machinery).
The run input is two layers (`{ project, run, launchedBy?, owner
}`); `owner` is required and never assumed from the launcher.
Cancellation is check-then-act before the lifecycle step. Known
limits: the owner filter is a view, not a permission (the server
does not authenticate leads); registration is a record, not a
liveness proof; close does not cancel an in-flight job or release
its lease. Migration: none — existing worker-loop invocations
kill the process explicitly, so the new 30-minute idle default
changes nothing for them.

**Dispatch workflow
([BRA-176](https://linear.app/brandf/issue/BRA-176)).**
The router between the queue and the execution mechanism:
`dispatchTasks` (`workflows/library/dispatch.ts`) matches task
kinds to the workflows that run them. The switch key is the
task's triage tag (the bare workflow name, or admittance's
`workflow:<name>` label form); the switch is explicit, one case
per routable workflow (triage, breakdown, dependency-mapping,
daily-feed, scheduler, worker-lifecycle, merge, verify-fix, gc,
hello), and each case constructs that workflow's two-layer
run-input JSON from the task's fields. Dispatch MATCHES and HANDS
OFF: it writes the routing handoff JSON the scheduler consumes
(one entry per task naming the workflow + the run-input JSON +
the owner, atomic write + read-back) and never submits runs,
never calls sub-workflows in-run, never creates queue entries,
never enqueues jobs — the scheduler (BRA-160) owns
submission/assignment. Only READY tasks route; gated/blocked/
parked appear in `refused` with the reason named. Ownership
comes from the caller-supplied assignment only — a task with no
assignment refuses loudly, and an assignment naming a session
that is not in the project roster (not a looping session)
refuses loudly, never silently re-derived to the driving
session. Tasks process in input order, never re-sorted. The
handoff is written in base64 chunks (one small append trap per
chunk) so the routing table never crosses a trap boundary — the
trap cap is ~60KB, the single-argv cap ~128KB. The run input is
two layers (`{ project, run, launchedBy?, owner }`); `owner` is
required and never assumed from the launcher. Cancellation is
check-then-act before the write step, exactly as triage does.
Known limits: the case list covers only the workflows routable
from a task's fields (a workflow whose input cannot be
constructed refuses as needs-workflow); Linear backlog issues
are not routed (role-loop, unbuilt) — dispatch routes task kinds
only; kind is supplied per task by the caller (the ranked queue
carries no kind field — triage emitting one is a follow-up in
BACKLOG.md); the handoff names the workflow and dispatch does
not verify the workflow file exists (the scheduler refuses
loudly at submit time if it is absent). Migration: none — dispatch is a
new entry; nothing previously submitted runs through it.

**Garbage collection for finished runs
([BRA-178](https://linear.app/brandf/issue/BRA-178/garbage-collect-completed-workflows-after-30-days-unless-marked)).**
The `collectRuns` workflow (`workflows/library/gc.ts`) reclaims
finished runs after the retention window (`project.retentionDays`,
default 30 days from the ledger record's finishedAt — a cancelled
run, which leaves no ledger entry, is dated from its journal's
last wallTs): archive before delete to `<stateDir>/archive/<runId>/`
(the journal + run entry + a `run.json` with the queue entry +
ledger record + frozen hash), then delete the live queue entry +
journal + work dir (only when recorded in the run's input and
under the state dir) + per-run blobs, verify the paths are gone,
then append exactly one `collected` record to the append-only
ledger (the ledger itself is never deleted — the record names the
run, the archive path, and the reason; a second GC run appends no
duplicate). Only `done`, `failed`, and `cancelled` runs are
candidates; `queued`, `running`, and `held` are never collected,
at any age. A kept run (`agentts run --keep`, recorded as
`keep: true` on the queue entry, default false) is never
collected. Frozen closures are never deleted (shared,
content-addressed — two runs sharing one frozen hash prove it:
collect one, the other still resumes). A corrupt journal or queue
entry refuses the whole run, nothing deleted; a re-run over an
already-reclaimed run is a no-op. The run input is two layers
(`{ project, run, launchedBy?, owner }`); `owner` is required and
never assumed from the launcher. Cancellation is check-then-act
before any collection. Known limits: frozen closures are never
deleted; the human-mark verb (`queue keep`) is a follow-up; the
archive dir is the operator's to prune. Migration: none — a state
dir with no runs past retention collects nothing, and `agentts run`
without `--keep` submits exactly as before.

**Merge tier-1 resume ("Unfiled: merge tier-1 resume — a replacement-killed merge re-runs its full tier-1 instead of resuming from its journal (P0-leaning)").** A replacement-killed merge's re-drive now resumes its tier-1 from the journal instead of re-running it from section 1: the driver carries the resume dir AND the copy forward (input `carryForwardResume: true`), the workflow validates the carried-forward journal before the apply (a resumed section counts only when its `progress.jsonl` row + `.done` marker both exist), and the verified count is report data (`resumedSections`), never a note — a clean verified resumed run merges like a fresh one. The verdict rule is otherwise untouched (any note → "failed"); an unverified resume still fails exactly as before. Reconciliation is resumed + fresh == total, checked three ways (the summary line, the log aggregation, the journal). A missing/corrupt carried-forward journal, or a run.sh fingerprint refusal, falls back to a fresh tier-1, recorded as fresh in `resumeFallback` — data, never a note. A run that did not ask to carry a resume forward refuses a non-fresh resume dir loudly before anything is written. run.sh itself is untouched. A failed section in a resumed run is named in the report note with the run kind. Replay-robustness (fix round): the pre-check count and the first invocation's summary are pinned durably at the resume dir's top level (`resume-pre.json`, `resume-tier1-summary.json`, each with the journal lineage by sha256), so a re-executed workflow reports the counts from the invocation that did the work, not the replayed invocation's. (The test file is `tests/test-bra159.ts`, run.sh section + suite-inventory.json entry `bra159` — the merge workflow's suite, §C + §D; no new suite section.)

**Direct handler tests for the driver endpoints ([BRA-153](https://linear.app/brandf/issue/BRA-153/add-direct-handler-tests-for-the-driver-endpoints)).** The driver HTTP endpoints had e2e coverage (test-bra116.ts) but no unit-level handler tests — this is the unit layer: the six handler methods on `WorkerServer` (`driveQueue`, `deliverResult`, `queueList`, `deliveries`, `escalate`, `deliverGate`) are called directly, in-process, no HTTP, no mocks of the handlers themselves. Measured by branch-exercise count over the six handlers' 20 decision points (no coverage tooling exists in the repo, and file-level coverage of the 2,100-line `worker-server.ts` would drown the six handlers' ~200 lines of signal in noise): BEFORE 0/20, AFTER 20/20. The suite covers the 409 lock refusal, the 500s (child cannot write its repair report; invalid workers-config, which proves the child actually loads the config), the workers-config arg, the failed/done/idempotent deliveries (explicit and default `deliveredBy`, the non-terminal 400), the escalate validation branches including the host-throw branch (an empty kind passes the handler's check and the host throws), and the fork-suspended `deliverGate` 400 — a parent suspended at a fork, not a gate — which goes beyond test-bra116.ts's stated limitation that no deterministic workflow produces it. Two behaviors the suite pins down: `queue run` exits 1 whenever any queue entry is failed, so a child drive's exit code is not a run outcome; and `driveQueue`'s `failed` flag means "any queue entry failed", not "this drive failed". No production change was needed — `WorkerServer` is already exported and the six methods are called through a cast — so the diff is the test + inventory + run.sh + this entry. (The test file is `tests/test-bra153.ts`, run.sh section + suite-inventory.json entry `bra153`.)

**Shared merge-driver shape check (`apps/agentts/scripts/merge-driver-shape.ts`, defect 19).** The 211 re-drive driver inlined its own shape check and got it wrong: it required `applied == claimed`, so a carryForwardResume re-drive whose merge correctly reported applied == [] and alreadyApplied == [the 1 file] exited rc=1 on a merged run — a wrong check crying failure on a success, which would cause a needless re-drive next time. Future merge drivers import `checkMergeDriverShape(report, claimed, expectedSuite)` from this module instead of inlining their own check. The rule is a partition rule, not a two-shape whitelist: every claimed file appears exactly once across `applied` and `alreadyApplied`, regardless of drive mode — it accepts the fresh drive, the carryForwardResume re-drive, and the mix (some files applied fresh, some already applied), and it must not key on the drive mode (the 134 (b) fresh run proved a fresh drive can legitimately report alreadyApplied). The module also checks the verdict is "merged", the plan is clean (no conflicts, nothing refused, confinement confined), and the suite matches the driver's expected values (passed in as an argument, never hardcoded). The probe (`apps/agentts/scripts/probe-merge-driver-shape.ts`) runs six fixtures — the real 211 merge report as the re-drive fixture, a synthetic fresh drive, the mix, and three negatives (missing, overlap, extra file) — and exits 0 only if all hold. The fleet-ops skill's merge procedure now points drivers at the module. No tier-1 run is required for this task: the module is driver-side verification code, imported by no workflow or test, so it cannot affect the suite; the probe is the acceptance, and the next real merge's tier-1 is the integration proof. (No new suite section.)

**verify-fix aggregation counts section logs, and names failed sections (defect 6).** A failed tier-1 section leaves a log but no `.done` marker (run.sh exits 1 before the marker write and the progress row), so the old aggregation — `sectionsRan` from the marker count, per-section lines from the logs — threw ("aggregation lists N section logs but sectionsRan is M") instead of reporting the failure, and the merge aborted with no report (four observed instances: the first 247/248 merge, the resume acceptance run, the 260/256 completion drive, the 214 acceptance run). The aggregation now counts section logs for `sectionsRan` (a log exists for every section that ran, pass or fail; a marker exists only for a passing section), and verify-fix reads the tier-1 run's `failedSlugs` — from `report-tier1.json` in full mode, from the scoped runs' exit codes in scoped mode — and names them in a report note ("suite failed sections: <slugs>") with the verdict failed. The per-section count check stays as an internal-consistency guard; the marker/log correspondence is verified by the tier-1 journal recount, not the aggregation. For a failed tier-1, `summaryMatchesIndependent` is false as expected (the summary counts passing sections, the aggregation counts ran sections) — a symptom of the failure, not a new error. run.sh, run-tests.ts, and merge.ts are untouched (merge.ts already names failed sections via its own path, and the aggregation change flows to it through the shared `tier1AggregationScript` / `parseTier1Aggregation`). (The test file is `tests/test-bra-defect6.ts`, run directly with bun; the live probe drove verify-fix through the CLI against a copy with one deliberately failing section — the report named it and the verdict was failed, and a passing scoped run verified unchanged. No new suite section.)

**A fresh-dir merge run repaired by the engine no longer fails as an unverified resume (defect 7, M3).** The resume-pre pin is written only in the `carryForwardResume` branch of the step-5b pre-check, so a fresh-dir run sets `resumedPre = 0` and writes no pin. If that run is killed mid-tier-1, the engine repairs it by resuming from the snapshot blob — the workflow resumes at the tier-1 step with `resumedPre` still 0 (the pre-check does not re-run) — and the tier-1 completes clean, but the report carried `resumedSections: 0` with `skippedViaResume: 64`, so the verdict rule and the reconciliation both fired and the run failed as an unverified resume (observed in the 134 real run: 64 skipped via resume, 8 ran fresh, verdict "failed" on shape). When the full tier-1 ran, the report's `resumedSections` is now `max(resumedPre, skippedViaResume)` — the pin (`resumedPre`) when a pin exists (carryForwardResume), else the tier-1 summary's `skippedViaResume` (engine repair of a fresh-dir run, the M3 case); and the reconciliation's `skippedViaResume !== 0 && resumedPre === 0` line is removed (the post-run journal validation + the sectionsRan+skipped check already prove the skips are verified). The two numbers measure different things: `skippedViaResume` is the chunk-level count (chunks reused via their report.json), the pin is the journal-level count (sections the carried-forward journal already has, verified pre-run) — defect 6's re-drive is the proof (its tier-1 ran all 73 sections fresh, skippedViaResume 0, while the pin said 26), and max() does not double-count (when a pin exists, the skipped sections are a subset of the pinned sections). The pin, the pre-check, and `reconcileResumeCounts` are untouched; run.sh and the tier-1 are untouched. The post-run reconciliation is extracted into the pure helper `reconcileTier1Summary` (merge.ts). (The test file is `tests/test-bra-defect7.ts`, run directly with bun; the live probe drove a real fresh-dir merge, killed it mid-tier-1, and let the engine repair it — the repaired run's report carries verdict "merged" with `resumedSections` equal to the skipped count. No new suite section.)
**A failed chunk report no longer poisons the resume dir (defect 8, M4).** run.sh’s workflow driver reused a chunk’s report.json if the file existed, never reading whether it recorded a failure — a failed chunk was reused as "done" and the failed section was never re-executed (observed in the bra166 case, Nov 23: chunk-1’s report recorded ran 32 / passed 31 / failed 1, failedSlugs [‘bra166’], and every re-drive reused it and failed the same way). When the driver finds a chunk report that records a failure (failed > 0 or failedSlugs non-empty, or unparseable), it now logs the failed report (chunk index, ran/passed/failed, failedSlugs), removes the chunk’s report + sub-run state dir, and falls through to the fresh-drive branch (re-submit + re-execute). Deleting the report alone is not enough — the sub-run state (state/slices/, state/journals/, the queue.json "done" entry) replays the stored result without executing any leaf (re-drive 2, Nov 23) — so the whole chunk state goes. A report that records no failure is still reused; the passing path is unchanged. This is the code fix, not the manual resume-dir repair (deleting a chunk directory by hand still needs Landing’s authorization). (The test file is `tests/test-bra-defect8.ts`, run directly with bun; the leg drives the real run.sh workflow driver on a scoped tier-1 with a deliberately failing section, re-driven — the section is re-executed and the tier-1 completes; a passing chunk is still reused; an unparseable report is discarded and re-driven. No new suite section.)
**Load tolerance for bra166/bra178 as tier-1 sections (defect 21).** bra166 and bra178 kept failing tier-1s under load, and the recovery was a manual --only re-run — bra166 killed two merge tier-1s on the same wall-clock assertion (the Nov 23 resume acceptance run and the Nov 25 defect-7 merge, the ONLY failure bra166). bra166: the §B recovery window (last 5 ledger entries) still holds 2 slow runs, so its median is the LARGEST fast run — a single stalled fast run (~1s, observed twice in tier-1s under load) flips it above the threshold, and the audit fails the recovery. The fix accepts "confirmed-pass" as a valid recovery in the §B test: the audit's confirm-before-fail is the designed recovery detector — when the last 3 runs (all fast) are green, the breach was stale and the check passes as confirmed-pass. The assertion still discriminates (a genuinely slow recovery still fails: 2+ of the 3 fast runs slow makes the confirm median breach). Raising the latency multiple cannot fix this — measured: slow runs are ~1035ms in every case (quiet, CPU-loaded, and the failing tier-1; the 1000ms sleep dominates and the ~1s stall is a single event, not additive overhead), so the threshold would have to exceed a stalled fast run (~1036ms) and stay below a slow run (~1035ms) at once; the multiple stays 3.0 and the regression case (three slow runs fail the audit) is unchanged. bra178: the test-server startup deadline in `startServer()` is raised from 10s to 60s — the server typically comes up in ~0.4–1s (measured quiet: 356/361/1030ms; under CPU load: 799/894/901ms), but the 10s deadline expired once in a tier-1 (the 211 resumed run, Nov 24); the deadline is a liveness bound, so 60s buys 6x headroom over the observed failure at no cost when the server comes up fast, and a server that never comes up still fails. (The leg is a scoped tier-1 run under load — `run.sh --only bra166,bra178` — passing both sections with no manual re-run; the merge's tier-1 is the integration proof. No new suite section.)

**Program Management role process loop + interrupt protocol (PM loop, BACKLOG.md "Unfiled: Program Management role process loop workflow").** The first of the six role loops: the PM's daily work as a named configuration of the generic role-loop skeleton (`leadLoop`), not a new loop engine — a thread table as data (`workflows/library/role-loops.ts`, PM entry only) plus the PM boot skill (`docs/skills/program-management.md`). The daily chain is serial by data: triage writes the ranked queue, dependency mapping reads it and writes the graph, the daily queue feed reads both, the daily brief reads the reports — each step starts only when its predecessor's output is collected, and a step whose predecessor was refused or failed stalls for the lead to investigate rather than running on missing input (a new `waitsOn` on the loop job, checked against succeeded jobs, not mere termination). The hourly self-review runs in parallel as a lead job the loop records as due on the hour boundary and never dispatches to a worker. Release planning, backlog grooming, the scoping-doc procedure, and the close-check procedure stay out of the loop — on-demand, started when the situation calls for it, and the loop refuses a job for any of them. The interrupt protocol lands once, in the shared implementation: three levels (queued, interrupt, kill), every interrupt naming the order it countermands, checked at the job boundary after collect and before claim, with an ack contract (valid interrupts acked with the stop point and job state; invalid ones recorded unacked and the loop continues) and the interrupt count carried in the hourly report. Dispatch gains the missing `daily-brief` case (the workflow existed but no kind routed to it), plus the `triageId`/`linearBin` and `feedId` passthroughs the loop's routed runs need (the daily-feed case also drops `workDir` from the run, which its input forbids). (The test file is `tests/test-role-loop-pm.ts`, run.sh section + suite-inventory.json entry `role-loop-pm`, 290 checks.)

**Land-queue rotation is size-aware (defect 9).** The rotation only counted entries; it never measured bytes. `planRotation` keeps the 5 most recent landed entries and moves every older one — when the file holds ≤5 landed entries it moves 0, and the rotation step only noted it ("nothing moved") and wrote the file back unrotated, so the file kept growing on its entries' notes until it breached the 49,152-byte read bound (the live file reached 49,758 bytes with only 5 landed entries, and the land-queue workflow plus the throughput-report and bottleneck-detect sections refuse any run over the bound). After the count-based plan, the rotation now projects the live-file size and, while the projection is still at or above the 36,864-byte trigger, archives further landed entries — oldest first among the kept set, so the kept set stays the most recent — until the projection lands below the trigger. If even archiving all landed entries cannot get below the trigger (the bloat is in non-landed entries, the rotation record, or the file's top level), the run refuses loudly and writes nothing instead of writing the file back unrotated. The history file still archives the moved entries in full (nothing deleted); the rotation record still names what moved and why, with a "[size-aware: N additional...]" suffix on the report note when the size-aware step fires. The projection counts Unicode code points — the unit the read trap's `total` counts (Python `len()` on the decoded text), not UTF-16 units, so an emoji counts once — and serializes exactly as the persist step writes. The read bound and the trigger are unchanged (36,864 / 49,152); the re-read-or-refuse guard is unchanged; notes are never deleted or summarized in the live file; the entry-creation path is untouched (defect 10). (The leg is `tests/test-defect9-rotation.ts`, run directly with bun — a standalone test, not a tier-1 section: §A pure-unit checks on the new helpers plus §B CLI-driven cases — the acceptance (≤5 landed with oversized notes, 38,746 → 26,927 bytes), the count-based path unchanged, the refuse-loudly case, and a dry-run whose projected length equals the real run's written length exactly (26,927). `test-bra261.ts` re-run, passing. No new suite section; baseline stays 74 sections / 5,558 OK.)

**Landing role process loop + Landing skill (Landing loop, BACKLOG.md "Unfiled: Landing role process loop workflow").** The second of the six role loops: the Landing daily work as a named configuration of the generic role-loop skeleton (`leadLoop`), not a new loop engine — a thread table as data (`workflows/library/role-loops.ts`, LANDING_LOOP, after the PM entry) plus the Landing boot skill (`docs/skills/landing.md`). The daily landing chain is rebase + test batching in parallel (both chain heads, neither waiting on the other — the loop claims one job per iteration in input order, so "parallel" here is independence, not simultaneity) → land queue serial after both → push serial after the landing; each step consumes the previous step's output through launcher-supplied file paths, and a step whose predecessor was refused or failed stalls for the lead to investigate rather than running on missing input, while the independent head still proceeds. The release (BRA-264) and branch coordination + stale-path cleanup (BRA-265) stay out of the loop — on-demand, started when the situation calls for it, and the loop refuses a job for either. The interrupt protocol is wired in, not rebuilt: it landed once with the PM loop in the shared implementation (queued waits for a job boundary and the loop continues, interrupt finishes the current trap then stops with verdict `interrupted`, kill is emergency-only and the job re-queues on its lease, every interrupt naming the order it countermands, acks carrying the stop point + job state, an invalid interrupt recorded unacked and never applied). Dispatch gains the four missing cases — `rebase`, `test-batching`, `land-queue`, `push` — each in the daily-brief pattern (the workflows existed but no kind routed to them, so no Landing thread could ever fire): the ids default to the sub-run id, the run's workDir defaults to the task work dir, the run's resumeDir defaults to the fields', then the project's, then the task work dir's resume subdir, and the land-queue case sets no run workDir (its run input forbids it); the dispatch table's `parallel` flag is per-kind parallelism (rebase + test-batching parallel, land-queue + push sequential — the queue file is a single writer, the push writes the dev branch). The Landing skill states the role scope (Landing authorizes + sequences the landing, decides the verification strategy, drives the merge; it does not build, verify the build, own the backlog, or file BACKLOG.md entries), the loop vs on-demand split, the loop to kick off, the reporting cadence (hourly self-review + daily lead report by 6:00am PT + the stale-read check step), the communication protocol, the Director's expectations, the standing landing rules (landings go through Landing first with the authorization traveling in the handoff and carried in the merge report; a fresh re-drive needs a NEW authorization; a cancelled/killed run being resumed is NOT a new run; the driver must exist before Landing authorizes; the pre-flight title check; backup discipline; copy integrity), and supervision. README §1.36 documents the loop. (The test file is `tests/test-role-loop-landing.ts`, run.sh section + suite-inventory.json entry `role-loop-landing`, 238 checks, 141 ` OK:`.)
**Reads-map check: section-reads.json is regenerated at section-add time, and a check fails when an inventory section has no reads entry (BACKLOG.md "Unfiled: section-reads.json is not regenerated when a section is added, and no check fails when an inventory section has no reads entry").** Adding a section to suite-inventory.json used to leave section-reads.json stale — the new section had no reads entry, nothing failed at add time, and the preflight section failed at merge time against the stale map; regenerating the map then failed the hardcoded reader counts in the preflight test instead (26/30 → 27/31). The batch pre-flight gains a `check` subcommand (`bun scripts/preflight.ts check [--tree <dir>]`) that re-scans the tree and refuses loudly, naming the missing or stale sections, when any inventory section has no reads entry or any section's reads differ from the re-scan — a section added without regenerating the map cannot land. The preflight test's reader-count pins no longer carry fixed literals: the suite-inventory.json and run.sh reader counts derive from the fresh re-scan, and the overlap selection asserts all readers named by the map are selected, so regenerating the map after a section addition needs no test update. The nine filed instances (message-queue, declare, bad-merge-rollback, state-loss, lead-goes-dark, worker-quarantine, verification-dispute, main-breakage-revert, overlap) are all the same class and are covered by this mechanism; the possible tenth instance, worker-pool-down, is settled as NOT a current instance — no inventory entry, no test file, and no workflow file exist for it in live (verified by whole-tree grep), so there are no reads to check; it is covered prospectively, because the check and the derived counts are section-agnostic — when it lands as an inventory section, its landing regenerates the map and re-derives the counts with no test change. (The test file is `tests/test-preflight.ts`, run.sh section + suite-inventory.json entry `preflight`, extended in place with a §G for the `check` subcommand — no new suite section, no run.sh or suite-inventory.json change.)

**Triage reads its open list from BACKLOG.md (BACKLOG.md "Unfiled: triage reads its open list from frozen Linear and a Nov 20 GOAL.md order").** The triage workflow no longer fetches from Linear and no longer reads GOAL.md's r2 priority order as an input: the open list is the goal dir's BACKLOG.md — every "## Unfiled:" filing, open unless its body carries an explicit closure marker — and the settled order is BACKLOG.md's own file order, with priority never reordering (file position is the order; the PM re-orders through the re-triage record). Status is fail-open by design: a landed-but-unmarked filing stays open and is triaged, visibly, rather than silently disappearing. The closure vocabulary is the documented list — a **CLOSED / **LANDED / **MERGED bullet, a Closure bullet saying CLOSED, a Status line naming CLOSED/LANDED/FIXED, a Resolved line, a "closed as Done in Linear" sentence — case-sensitive, because lowercase "landed Nov" and "closed as accepted" in the real file are prose about other items. Two shapes were deliberately left out after measuring them against the real file: a free-text dated verb ("LANDED Nov ...") would false-close three filings that cite other items' landings (its genuine cases are already CLOSED bullets), and "CLOSED as accepted" closes nothing the CLOSED bullet doesn't already close (defect 3's own closure line is itself a CLOSED bullet). A dependency is open when another open filing carries the id as its subject (heading or Parent bullet), not on a passing mention; a filing's code area comes from its own Code area bullet, else "unknown" — never invented; files is always empty (BACKLOG filings carry no file list). The rank summary carries at most the first 50 drift entries plus the truncated total — the full list is in the drift-note file — because the full list on the real BACKLOG.md is already 266 entries / ~52KB, close to the ~60KB trap cap, and it grows with the file. Priority-vs-position drift is not emitted on this path: on BACKLOG.md scale it is noise (457 of 478 open filings would flag). GOAL.md is still read by one step only — step 3b uses its parallel-work map as the code-area vocabulary; the daily feed still reads GOAL.md's order, so the workflows do not share one order (re-pointing the daily feed is a separate decision). The Linear helpers (parseLinearIssues, linearListScript, parseFetchSummary, rankIssues) and the input's linearProject / linearBin / limit fields are retained — pinned by §C tests, and dispatch constructs triage inputs with them — but the workflow never invokes them; removing them is a follow-up. A missing BACKLOG.md, or one with no open filings, refuses the run. Measured on the real BACKLOG.md (Nov 29, 2026, dry-run against a copy — nothing written to the real file): 497 filings, 478 open / 19 closed; buckets 409 ready / 2 gated-but-speculable / 67 blocked / 0 parked; drift 252 unknown-code-area + 14 uncertain-status. (The test file is `tests/test-bra210a.ts`, extended in place — no new test file, no new suite section, no run.sh or suite-inventory.json change except the bra210a section description.)

**Overlap the next item's build with the current item's Quality/merge (BACKLOG.md "Unfiled: overlap the next item's build with the current item's Quality/merge — the landing pipeline is serial (High)").** The landing pipeline is serial — one landing at a time — but the next item's build no longer waits for the current item's Quality/merge to finish. The land-queue workflow now computes an overlap on every run, after ordering: when an entry is in Quality/merge (status `pending_qa` or `ready` — the trigger reads the entry's status, never a chat message), the next item in the caller-supplied settled order (`run.settledOrder`, never hardcoded, never guessed) becomes assignable for build when its claimed file list is disjoint from the current item's. The assignment is build-only (`assignableFor: "build"`): it names the next item for the launcher to build; it never writes the next item into the queue file and never spawns a builder. The landing stays serial. **Full form:** the overlapped item's tier-1 runs during the overlap — two tier-1 runs at once — bounded by the re-tiering already in live (BRA-155 fix round 2, order 32, BRA-155-FIX2-MERGE); the limited form (tier-1 deferred until the landing) is the measured fallback, not a code path, and the assignment carries `tier1DuringOverlap: true` with the re-tiering basis. The copy for the overlapped build is made fresh at build time — the assignment carries `copyFreshAsOf: run.now`. **Disjointness** is checked at assignment from the file lists: the entry's `files` first, then the run input's `claimedFiles` record (for the not-yet-queued next item, sourced from its brief). A missing list on either side is undeterminable — the overlap refuses and the build waits (refuse-then-wait); an absent list is never read as an empty change, and an empty present list is a determined empty change (disjoint). Overlapping files refuse with the shared files named, sorted, deduped. A next item already in the queue in any status is skipped to the following unstarted one; a current item not in the settled order, or a drained order, refuses with no next item. **Interrupt interaction:** an interrupted Quality/merge item yields no assignment on the next pass — the trigger reads the status on every pass, so the assignment is withdrawn the moment the entry leaves Quality/merge. **Conflict disposition:** `merge.ts` is untouched — the merge's conflict check (`classifyMergeFile`) is the safety mechanism, so a mid-build landing on the same files refuses the whole merge as a conflict; rebase first via BRA-262, re-queue from fresh live when rebase cannot apply; never hand-edit, never override the conflict check, never merge a conflicted copy. The computation never mutates the items — order and status unchanged. The report carries `overlap: { settledOrderSupplied, assignable, refused }` and its notes name each assignment and refusal (plus a note when no settled order was supplied); a refused report carries no overlap. README §1.33 documents the rule. (The test file is `tests/test-bra-overlap.ts`, run.sh section + suite-inventory.json entry `overlap`, 104 checks.)

**Self-improving microarchitecture proposer (BRA-161).** The run ledger (BRA-165) supplies per-run stage times and the efficiency audit (BRA-166) supplies the bottleneck calls, but nothing turned them into microarchitecture revisions. `bun src/microarchitecture.ts --state-dir <dir>` is the mechanism: it reads the ledger, runs the audit in-memory, and derives ordered revision proposals — a stage-split for a latency FAIL, a cache for a tokens FAIL, a dispatch-rule for a workflow with 2+ failed runs in the window — each carrying the predicted measured effect (before, after, delta, deltaPct, and the basis: the median returns to at most the audit threshold) and the measurement that closes it (the audit metric id, its baseline and threshold, the observation window, and the closesWhen condition the next audit must show), so a proposal is closed by measurement, never by assertion. The mechanism proposes; it never self-applies — there is no apply function in the module and no `apply` subcommand in the CLI, and proposals are written append-only to `<stateDir>/ledger/microarchitecture-proposals.jsonl` for the lead + Quality gate to dispose of. A proposal that removes or weakens a safety check is flagged by a scan of its change text (a weakening verb next to a safety noun) and stays out of the ready list for the lead to adjudicate as a design decision. The audit run inside the proposer is read-only: baselines are read, never saved — the audit step owns them. Migration: none — the first run derives proposals from the ledger's recorded runs; re-running over an unchanged bottleneck appends nothing (dedup by workflow + metric + kind + observed). (The test file is `tests/test-bra161.ts`, run.sh section + suite-inventory.json entry `bra161`.)

**Audit-driven workflow revisions as a standing loop (BRA-170).** The proposer (BRA-161) derives revision proposals and the audit (BRA-166) measures workflows, but nothing made the cycle routine. `bun src/microarchitecture-loop.ts --state-dir <dir>` is the loop: one data-gated cycle per day, invoked by a cron job (installed by the lead, not by the workflow — the same shape as the server-restart workflow's trigger). Each cycle runs the audit (which owns baselines), then the proposer, then decides the closure of every open proposal against the fresh audit — helped when the audit passes (or records 0 failed runs for a dispatch-rule), not-helped after 3 consecutive measured-open cycles (the lead adjudicates not-helped closes), unmeasured cycles not counting toward the bound — and records one cycle record per cycle in `<stateDir>/ledger/microarchitecture-loop.jsonl`. The closure is the lead-settled contract (BRA-161 review Note 5): a superseding appended line with the same proposalId in the same append-only proposals file, status "closed", outcome "helped" or "not-helped", plus the closing measurement; the file stays append-only, the read surface folds lines by proposalId with latest line wins, and there is no separate closure file. The loop applies closes via the BRA-161 close function (`closeProposal`); `closePending` survives only as the fallback for a snapshot whose module lacks the close function (asserted empty here). The loop never hand-rolls the close line. The loop never self-applies — there is no apply function in the module and no `apply` subcommand in the CLI — and never closes a proposal by assertion, only by the fresh audit's numbers. A cycle with fewer than 3 new done runs records "no new data" and audits nothing, so the audit never re-pushes identical observations. (The test file is `tests/test-bra170.ts`, run.sh section + suite-inventory.json entry `bra170`.)

**Deterministic concision score (morning-report rubric v0.3's replacement "deterministic concision score" was never built — BACKLOG.md "Unfiled: morning-report rubric v0.3's replacement \"deterministic concision score\" was never built").** The rubric's v0.3 change log retired the stem-presence mean as the gate's rubric leg and named its replacement — the deterministic concision score (length + number density + coverage, mean, threshold 0.8) — but no implementation existed anywhere: not in the repo, not in `~/workspace/rubric-validation/`, not in the briefing goal dir, and the daily-ai-briefing workflow's step 7 still judges with structural criteria only (no concision/length criterion at all). The scorer now exists as the canonical implementation in `workflows/library/concision.ts`: `calibrationMetrics` splits an edition into per-paper blocks (a paper counts only when its block carries an arXiv link), measures mean words/paper, mean number-bearing Key-findings bullets/paper, and mean subsections present out of five; `concisionScore` takes the mean of the three 0-1 components (length bands 300–500 = 1.0 down to >1200 = 0.25, density bands 1–3 = 1.0 down to >7 = 0.25, coverage = mean subsections / 5) with threshold 0.8 (`CONCISION_THRESHOLD`); rounding is half-even, matching the Python trial runner exactly (a mean can land on a .x5 boundary). The rubric's change log now names this module as canonical, and the trial runner's Python copy is documented as a port of it. Step 7 is deliberately untouched: its judgeFixLoop scores by first-word stem matching and cannot read prose, so a concision criterion there would false-negative — the concision score is a deterministic text measurement, not a judge criterion, and it reaches the gate as the rubric leg the trial runner scores, not as a step-7 criterion. The trial proves the flip Brandon's verdicts require: the Nov 20–22 trial editions score 1.00 (422.2 / 1.88, 349.4 / 1.62, 363.8 / 1.62 wpp/nbpp) and pass, while the Nov 20–22 cron editions score 0.58 (1323.0 / 5.29, 2003.5 / 7.0, 1745.7 / 6.14) and fail. (The test file is `tests/test-bra111-concision.ts`, run.sh section + suite-inventory.json entry `bra111-concision`, 50 checks; the six real editions are byte-identical fixtures under `tests/fixtures/bra111-concision/`.)
**Scheduler refused() no longer throws on a null run (BACKLOG.md "Unfiled: refused() null-run throw — scheduler.ts is a further instance of the filed class, NOT covered by the line-264 filing (scheduler)").** `reassignRun` read `input.run.bunPath` at the top of the entry and its `refused()` helper read `input.run.reassignId` / `targetRunId` / `newOwner`, so calling it with `{project: <valid>, run: null}` threw a TypeError before the "no run object" guard was ever reached — the fifth instance of the line-264 class (gc, triage, worker-lifecycle, dispatch). The fix follows the line-264 prescription: the run id fields are captured once via safe accessors before validation (`?? ""` when there is no run to read them from, the bottleneck-detect precedent), `refused()` uses the captured values, and the project/run null checks sit first. The scratch-dir mkdir also moved after validation, so a refused input writes nothing — the header's "validates purely" claim is now true for this workflow. A null run now returns a failed report naming the missing run object, with the ids as the honest empty. (The test is `tests/test-bra160.ts` §D, new cases W6/W6b, driven direct rather than through the CLI — the engine refuses run: null at submit, so the CLI path cannot reach `reassignRun`. No new suite section.)

**Lead-loop liveness-file rotation (BACKLOG.md "Unfiled: liveness-file rotation follow-up was never filed").** The liveness file grew one record per submitted sub-run and the seeding read travels through an exec trap with a ~60KB cap — a loop that submitted hundreds of sub-runs failed loudly at the seeding read (an unrotated 300-run file exceeds the cap), and the known limit said rotation was a follow-up. The loop now rotates at write time: when the projected live file reaches the rotation threshold (45KB, 75% of the cap — the land-queue precedent), the oldest collected runs rotate to one archive file per rotation (`<stateDir>/liveness/<loopId>.archive.<n>.json`, recorded in the file's `rotations` array and the report's notes); the live file retains the most recent 100 collected runs plus every pending run (a pending run's record is the only attribution the collect step has for it), and the collected-run and collected-job sets stay complete — so the claim skip and the re-collection guard survive rotation. The archive is written (chunked write + rename + read-back verify) before the live file, so a crash between them leaves the old live file intact plus an orphan archive. A file already over the trap cap when the loop starts still needs a manual reset (archive the file; the loop re-seeds fresh — already-collected jobs may re-submit once). A pre-rotation file parses with the collected jobs derived from its submitted runs and an empty rotations array.
Migration: none — the liveness file gains two fields (`collectedJobIds`, `rotations`); a loop that never rotates writes the same shape plus the two fields.
(The test file is `tests/test-lead-loop.ts` — §C rotation checks: the 300-run file exceeds the cap unrotated and seeds cleanly rotated, pending runs never rotate, the collected sets stay complete, a pre-rotation file parses, and the archive finalize script. No new suite section.)

**Lead-loop collected list stays cumulative — docstring corrected (BACKLOG.md "Unfiled: LeadLoopReport.collected docstring misdescribes the list — it is cumulative, not windowed").** The rotation build wrote "within the liveness retention window" on the report's `collected` docstring without windowing the list, so the interface promised a windowing the code does not perform. The list is cumulative by design — it holds a placeholder for every collected run, backed by the complete collected-run set — and windowing it is not available: the only window computable from the file (submitted-record presence) drops real prior-run collections the loop made but never submitted (the D8 shape), which the change-selected run proves (D8 run 2 falls from 4 collected to 1). So the docstring is corrected back to cumulative instead. The correction applies to the rotation build's text, which is now in live (item 7 landed as order 60): this landing edits the `collected` docstring in `lead-loop.ts` back to cumulative (the `submitted` docstring's retention-window wording stands — item 7 windowed `submitted` at the file level) and corrects README §1.22, which went half-stale when item 7 landed (the `submitted` list holds the retained submitted records while the `collected` list stays cumulative). The list itself is unchanged — this landing pins the agreed behaviour with a test. (The test file is `tests/test-lead-loop.ts`, extended in place with a §D16 case — a hand-seeded liveness file holds one retained collected run and one collected run with no submitted record; the report's collected list holds both placeholders, the liveness file's collectedRunIds still holds both, and jobsCompleted still counts both. No new suite section.)

**A rotated-out collected run no longer carries its runId as a jobId (BACKLOG.md heading "Unfiled: placeholder jobId fallback now fires routinely for rotated-out runs").**
The lead loop's liveness file kept the collected-run set (`collectedRunIds`) but no run→job map, so when a collected run's submitted record rotated out of the file, the seed had nothing to attribute its placeholder to and carried `jobId: runId` — the runId masquerading as a jobId in the report's collected list. Before rotation the fallback only fired on an inconsistent file; now that rotation has landed (order 60), it fires for every rotated-out prior run. The liveness file now carries `collectedJobs`, one `{runId, jobId, kind}` entry per collected run, written from the loop's own collected entries at every liveness write and read back at seed time (map first, then the submitted record when it is still there). A rotated-out run's placeholder now carries its real jobId; a file written before the map existed reads as an empty map and its placeholders carry an absent jobId (`""`), never the runId. The map is keyed by the same runIds as `collectedRunIds`, so it rotates exactly with the collected set and never grows beyond it — no new rotation behaviour is needed. The loop never reads archives (verified by grep: no archive read exists in the lead loop), so "the archive holds the record" is a dead end, not a recovery path. The live-collect fallback (`jobId: runId` for a run collected now with no submitted record, e.g. a directly-submitted scratch run) is intentionally untouched: there the runId is the only identifier, and the filing's bug is the prior-collected placeholder, where the real jobId is recoverable. (The test file is `tests/test-lead-loop.ts` — §C collectedJobs round-trip + old-file acceptance + malformed-map refusal, and the new D17 live case: a rotated-out run's placeholder carries the real jobId from the map and the map persists, and an old-format file's placeholder carries an absent jobId.)
Migration: none — old liveness files (no `collectedJobs` key) still parse; their placeholders carry an absent jobId instead of a misattributed one, and the map is written from the next liveness write on.

**Lead-loop end-to-end rotation test (BACKLOG.md "Unfiled: no end-to-end test drives the write-time rotation path").** The §C checks covered the rotation pure functions and the finalize script's text, but nothing executed `writeLiveness` with a rotating plan — the D1–D15 live runs never crossed the threshold — so the archive chunked write, the finalize exec, the archive-before-live ordering, and the second `buildLiveness` call were untested end-to-end. A new D18 live run seeds a 300-run liveness file (250 collected + 50 pending, ~64KB pretty — it seeds cleanly through the exec trap in this harness, just under the trap's recorded crash point) and drives one write past the threshold: the archive holds the oldest 223 collected runs in submit order, the live file is under the 45KB threshold with the complete collected-run and collected-job sets and the rotation audit trail, and the archive + live runs partition all 301 runs (300 seeded + the new submission) with no overlap and no loss.
(The test file is `tests/test-lead-loop.ts` — D18, 18 checks. No new suite section.)

**A liveness rotation after a manual reset no longer silently overwrites the old archive 1 (BACKLOG.md "Unfiled: archive numbering restarts after a manual reset; mv overwrites silently").**
The archive number came from the liveness file's `rotations` record (`rotations.length + 1`), but after a manual reset — the named recovery for an already-over-cap file — the record restarts at `[]`, so the next rotation wrote `<loopId>.archive.1.json` again and the finalize script's `mv` overwrote the old archive 1 without an existence check. Only attribution history was lost (the collected sets live in the live file), but the overwrite was silent and the lost history is not recoverable from anywhere (the archive holds the only copy of the rotated runs' records; the live file's `collectedJobIds` is a set, not a run→job map; rotated runs leave `submittedByRunId`). The archive number now comes from the max existing archive on disk (one `ls` before computing the path; a missing liveness dir lists as empty, number 1; gaps number after the max). The refuse path was not chosen: rotation runs inside an automated lead-loop pass, and a refusal throws and refuses the whole run — a narrow silent overwrite would become a stuck loop. Numbering from disk keeps rotation self-healing with no human in the loop, and the manual reset itself needs no record — the disk is the record at rotation time. The `rotations` record push is unchanged (it records the actual path). (The test file is `tests/test-lead-loop.ts` — 4 new §C checks pin `nextArchiveNumber` (no archives → 1; archive 1 exists → 2; gaps 1 and 3 → 4; other loops / the live file / non-numeric suffixes ignored) and the new §D case D19 pins the live path end to end: a seeded post-reset file with 150 collected runs and `rotations: []` plus an existing archive 1 on disk rotates 50 runs to `.archive.2.json` with archive 1's bytes unchanged.)
Migration: none — the archive numbering rule changes; existing archives are never renumbered, and a loop that never rotated after a reset writes the same paths as before.

**Short single-word acceptances pin the workflow level (BACKLOG.md "Unfiled: pin the short-single-word acceptance case one way or the other in test-bra142.ts").** The diagnosis fallback (second-batch item 5) gives a short-only acceptance a subject to compare against when its key term is meaningful, so a short single-word acceptance ("Fix") with unrelated evidence now fires the workflow level alongside work and rubric — ["work","workflow","rubric"] — consistent with the module's multi-level rule ("several can fire at once"). The behavior is now pinned deliberately in `tests/test-bra142.ts` §A (SHORT-SINGLE-WORD check, alongside the existing SINGLE-WORD check for "Report"): the workflow level fires because the evidence really is about a different subject, and the rubric level still fires because the criterion is a single uncheckable word. A stopword-first acceptance ("the fix") still gets no fallback and stays ["work","rubric"] (pinned by the existing NO-CONTENT-WORDS check). The empty-acceptance behavior is unchanged (pinned by the existing EMPTY-CRITERION check). (The test file is `tests/test-bra142.ts`, §A.)

**Fallback subject words are floored at 3 letters (BACKLOG.md "Unfiled: decide the 1–2-letter fallback floor").** The short-only fallback (from the diagnosis content words fix) returns the acceptance's short non-stopwords as subject words, including 1–2-letter words — but the workflow check is a substring match, so a 2-letter fallback word suppresses the signal whenever it appears inside any longer word: "Go to bed" against evidence about a good report never fired workflow, because "go" is a substring of "good". The fallback now admits only words of length ≥ 3: "Go to bed" keeps "bed" as its subject, so the workflow level fires on unrelated evidence, and the 3-letter acronyms the fallback was built for ("api") still count. (The test file is `tests/test-bra142.ts`, §A — two new checks pin the floor: the "Go to bed" case and the fallback-still-fires case.)

**A missing/unreadable seen file fails briefing discovery loudly (BACKLOG.md "Unfiled: briefing-worker readSeenIds fails open on a missing/unreadable seen file").** `readSeenIds` in `workflows/dogfood/briefing-worker.ts` swallowed every read error (`catch { return new Set(); }`), so a missing or unreadable seen file silently deduped nothing — every previously-seen paper was treated as fresh and could re-enter an edition. The read now throws naming the path, and `discover()` catches it and returns `ok:false` (same shape as the both-sources-failed branch), so the workflow's `!discovery.ok` throw fires with the path in it. A successful read of an existing-but-empty file is still legitimate (a first-ever run) and returns the empty set — only the READ error fails loudly. (The test file is `tests/test-bra174.ts`, §F — unit checks on `readSeenIds` for missing / directory / empty-file / IDs-file, plus a worker-CLI discover run with a bad seenPath.)

**Role-targeted traps (BACKLOG.md "Unfiled: role-targeted traps — a trap names a role, the runtime resolves it to a session (High)").** Cross-role workflows need to coordinate multiple roles, and a workflow that names specific sessions is not portable across fleets. A trap now names a handler slot, and the runtime resolves it in two hops: slot → role (bound by run-input overrides, with the fleet's standard slot→role map as the default — `landing-handler` → `landing`, `implementation-handler` → `implementation`, `quality-handler` → `quality`, `program-management-handler` → `program-management`, `fleet-ops-handler` → `fleet-ops`, `knowledge-handler` → `knowledge`, `director-handler` → `director`) → session (the roster `<stateDir>/lead-roster.json`, `[{lead, chat_id}]` — the fleet's existing lead-roster schema). The resolution lives in the enqueue path (`POST /enqueue` in `src/agentts-worker.ts`, `src/slot-resolution.ts`): a trap carrying `targetSlot` is resolved before the job is created, and an unbound slot, a missing roster entry, or a dead session (no alive/idle worker owned by it) refuses loudly at launch — returned to the caller and logged, never queued into the void. Only the coordinator and Director-launched workflows may enqueue a slot-targeted trap (`slotCaller: "coordinator" | "director-launched"` — Option A, ruled by the Director Nov 22); anything else refuses, naming the rule. A resolved trap is tagged `target=<slot>`, `targetSession=<session>`, defaults to priority 2 (high) when the caller supplies none — incident traps outrank the role's loop work, which is deferred, never dropped — and the response carries `targetSlot` + `role` + `targetSession`. Each role's boot step writes its session into the roster (`writeRosterEntry` — upsert by lead, temp + rename), so a reboot re-writes its entry and the roster is self-healing on boot; the roster-staleness watch is Fleet Ops' alarm check (30-minute bound, repair is the lead's boot re-write) and the coordinator-death watch is the Director's loop (5-minute liveness bound, the replacement is started as a job). The coordinator (`workflows/library/coordinator.ts`, `driveCoordinator`) is a Director-owned looping sub-agent (the BRA-213 pattern) driving cross-role workflows from the incident record — the durable state, so a replacement coordinator resumes from the record with no step re-run and no step missed; a refused step is terminal for that step and is carried in the record, not retried. A generic workflow names slots only and runs in a second fleet with zero role names and zero session IDs in the workflow file. Owner is required, never assumed from the launcher; cancel is check-then-act; dry-run plans and writes nothing. (No Linear issue exists for this change while the workspace is at its free-plan issue limit. The test file is `tests/test-role-targeted-traps.ts`, run.sh section + suite-inventory.json entry `role-targeted-traps`.)
**Main-breakage incident-response workflow (BACKLOG.md "Unfiled: main-breakage incident-response workflow — a broken main is handled by prose, not a workflow (High)").** A broken main is handled by prose, not a workflow: there is no mechanism that freezes the land queue, confirms the breakage, bisects to the offending change, fixes it, verifies it, lands it, measures time-to-green, and writes the post-mortem. There is now. A worker declares the breakage (`discovery`: who found it, what failed, the evidence), and the workflow (`workflows/library/main-breakage.ts`, `mainBreakage`) orchestrates the nine stages in the filing's sequence — freeze (Landing), confirm (Quality reproduces it), bisect (Landing), fix (Implementation, revert by default), verify (Quality, fresh tier-1), land (Landing, the normal chain), measure time-to-green (pure), post-mortem (Knowledge, follow-ups filed not noted), report to the Exec (returned at confirmation and at landing for the launcher to send) — with no hand-operated stage and no step missed. Each dispatch stage enqueues a slot-targeted trap to the responsible lead's handler slot (the role-targeted-traps mechanism, slot → role → session; the umbrella is a Director-launched workflow, so it enqueues with `slotCaller: "director-launched"` — Option A, ruled by the Director Nov 22); `measure` and `report` are pure and carry no slot. The incident record at `<stateDir>/incidents/<incidentId>.json` is the durable cross-shift state (a re-run resumes at the first unrecorded stage, never restarts); the freeze is applied first at declaration, the safe default, as a marker file `<stateDir>/land-queue-frozen.json` plus `frozen: true` in the record, lifted when the fix lands or when a false report is refused — and a second declaration while an incident is open is recorded against the OPEN incident (the `declarations` array), no second incident, no second freeze. The guardrails refuse loudly: no merge while red (the named, tested `mergeGuardScript` — wiring it into the merge workflow is a follow-up, not built here), no fix lands without a Quality PASS in the record, and the post-mortem is not skipped (the verdict is not `recovered` until its follow-ups are filed). A failed verification refuses the verify stage, resets the fix stage to pending, and leaves the incident open for a second fix attempt that resumes from the record. The workflow sends no messages, never merges, never closes, never decides acceptance. Owner is required, never assumed from the launcher; cancel is check-then-act; dry-run plans and writes nothing. (No Linear issue exists for this change while the workspace is at its free-plan issue limit. The test file is `tests/test-main-breakage.ts`, run.sh section + suite-inventory.json entry `main-breakage`.)

**Director loop (BACKLOG.md "Unfiled: Director loop as a lead workflow — every merge verified, every issue closed, every report read/judged/relayed by hand (High)").** The Director's loop is done by hand every hour — every merge verified, every issue closed, every report read and judged, every landing relayed, and the hourly exec report to Brandon written by hand — and it is the one loop that can never be a role loop: the six role loops share one generic skeleton (`lead-loop.ts`) that explicitly "holds no judgment — the lead session reads the reports and decides. Verdicts from sub-workflows are evidence, never acceptance, and the loop never closes an issue, never merges code, never decides acceptance", and the Director's loop IS the judgment. `workflows/library/director-loop.ts` encodes the loop as a standalone workflow in five steps, in order: verify — read the merge report from the delivery file (verdict, applied/planned, tier-1 counts, baselines; a failed verdict records the failure and claims no landing; a missing/unparseable delivery file refuses loudly); close — close the issues in Linear (`linear call-tool --name save_issue` to Done, one call per issue; the bin is input-carried so the drill points it at a stub and never touches real Linear; when Linear is unavailable the issue is file-first recorded, never skipped silently); read-judge — read each lead's hourly report file, extract the facts, and verify the Director's judgment against them (the Director decides in its session and carries the judgment in the input; a judgment citing a task id the report never mentions refuses the round, naming the uncited id; a report with no judgment is surfaced, never judged — the workflow never invents a judgment); relay — build the landing-report payload for the four leads and the judgment payloads; exec-report — build the hourly exec-report payload from the verified state as a full visible message for Brandon. The workflow sends no messages; it returns the payloads and the launcher sends them. The round record (`<stateDir>/director-loop/<roundId>.json`, atomic chunked-base64 write + rename + read-back, one per step) is the durable state: a re-run resumes at the first unrecorded step, never re-closes an issue, never restarts the sequence. The build also carries the hourly-report worker fix: a handoff's arrival is verified from the chat's turns (`verifyHandoffArrival`) — a handoff's arrival is a chat turn (its seq + timestamp), the handoff id matched as a token in the turn's text, the first turn carrying it governing; a handoff with no turn is "not arrived", never arrived with an invented timestamp. The recorded misread (Nov 25, ~08:27 PST): the report worker read Fleet Ops' 07:19 report and invented "07:00:09" for the 06:52 check handoff, claiming it "did arrive (07:00:09)" when the timestamp does not appear in Fleet Ops' report at all and the Director verified by grep that the handoff never arrived — the Nov 25 case is the §D replay, and it returns "not arrived". Cancel is check-then-act; dry-run plans and writes nothing. README §1.36 documents the workflow. (No Linear issue exists for this change while the workspace is at its free-plan issue limit. The test file is `tests/test-director-loop.ts`, run.sh section + suite-inventory.json entry `director-loop`.)

**Four-alarm check (BACKLOG.md "Unfiled: Fleet Ops four-alarm check as a lead workflow (Low, re-ranked High within the r3 loop-workflows batch)").** The Fleet Ops lead runs the four-alarm check by hand every 30 minutes — (1) build in flight, (2) next item briefed and ready, (3) any lead idle over 30 minutes waiting on a person, (4) time since the last landing vs the ~7h bar in waking hours, plus the server health check and the PID watch line. `workflows/library/four-alarm-check.ts` encodes the check as a standalone workflow in four steps, in order: read-state — read the land queue (48KB bound), the tick state, the ledger tail, the server health, the server PID, the boot id, and the previous PID-watch line; evaluate — evaluate the five alarms from the verified state (pure computation) + the PID classification + the parked determination; pid-watch — append the PID watch line (once — a re-run over a done pid-watch step appends nothing); report — build the check report + the Director message payload (on any trip) or the silent outcome (on all-clear). The workflow sends no messages; it returns the Director message payload and the launcher sends it. On any trip, the message is plain, specific, with the numbers and who blocks what; on a clean check, stay silent and append the PID watch line. The anti-noise rule: no landing and no build activity for over 12 hours is parked, not stalled — stay silent; if unsure, alarm. The workflow watches; it never restarts the server, recovers a VM, or files a P0. The launcher carries the lead chats, GOAL.md, and Linear state in the input; the workflow verifies from the carried state, never invents a turn, a landing, or a primed item. A down server is a trip (the server-down exception), not a refusal; a VM replacement that interrupted a build in flight is an exception the Director is messaged about; a routine replacement is verified silently. The PID-watch is the AUTHORITATIVE source for whether a VM replacement occurred; the /health jobs/workers counters do NOT count the merge driver. The check record (`<stateDir>/four-alarm-check/<checkId>.json`, atomic chunked-base64 write + rename + read-back, one per step) is the durable state: a re-run resumes at the first unrecorded step, never re-appends the PID line. The §D acceptance replays: the Nov 22 05:22 clean replay (all-clear, silent, PID 39464 unchanged), the Nov 21 01:56 alarm-2 state (Alarm 2 trips, the Director message names the PM + Implementation), a server-down case, a VM replacement that interrupted work, the cross-shift resume (never re-appends the PID line), and the guards (cancel, invalid input, dry-run). Cancel is check-then-act; dry-run plans and writes nothing. README §1.37 documents the workflow. (No Linear issue exists for this change while the workspace is at its free-plan issue limit. The test file is `tests/test-four-alarm-check.ts`, run.sh section + suite-inventory.json entry `four-alarm-check`.)

### Fixed

**A retry after a failed push now succeeds against the same checkout (BACKLOG.md "Unfiled: push retry after a failed push cannot succeed against the same checkout (Medium)").**
The already-pushed short-circuit compared only against origin/dev, never the checkout's local HEAD: when a push failed after the commit landed locally, a retry fetched (origin/dev unchanged), copied identical content, `git add` staged nothing, and `git commit` exited 1 ("nothing to commit") — the retry failed at the commit step instead of pushing the existing commit. When the commit step now finds nothing to commit, the workflow checks the local HEAD and reuses it — but only when HEAD is provably this push's own commit: exactly one commit ahead of the dev tip, a single-parent (non-merge) commit whose subject is this push's commit message ("Push \<pushId\> (\<queueIssue\>) to dev"), touching only manifest files whose HEAD blobs match the manifest. Anything else keeps the original commit refusal, naming why no local commit was reusable. A re-created checkout has no such commit, so the normal commit path runs instead. (The test file is `tests/test-bra260.ts` — the push section grows with the new D-260i case: commit-fail-then-retry, the first run's push rejected by the remote, the retry pushing the first run's commit; plus §C unit checks for the local-HEAD script, parser, and matcher.)

**A conflicted rebase report now carries the computed clean-files list (BACKLOG.md "Unfiled: rebase conflict path drops the computed clean-files list").**
The conflict branch of the rebase built its report with `rebasedFiles: []` while carrying `alreadyApplied` through, discarding exactly the files Landing most needs to see on the path where the landing stops. The report now carries the computed `rebasedFiles` alongside `alreadyApplied` and `conflicts`, and its refusal note says the listed clean files were not applied — the rebase never applies file contents, it only re-records the manifest, and on a conflict no re-record happens, so the list is the would-be-clean set, not a partial apply. The verdict stays `failed` and the copy's manifest stays byte-identical.
Migration: none — the report gains a field value on the conflict path; no behavior changes.
(The test file is `tests/test-bra262.ts` — the D-262b conflict case now also changes a clean file and pins `rebasedFiles`, plus a §C unit check that a failed report keeps its computed `rebasedFiles`.)

**A merge with a stale or corrupt resume dir now returns a failed MergeReport instead of throwing (BACKLOG.md heading "Unfiled: merge stale-resume-dir refusal throws instead of returning a failed merge report").**
The resume pre-check's non-carry-forward branches threw when the resume dir was not fresh — a valid journal with sections already in it, or a corrupt journal — so the driver/engine saw an exception and no MergeReport artifact existed for the re-check to read. Both branches now return a failed MergeReport (verdict `failed`, the reason named in the notes, the Landing authorization carried verbatim) built from the plan, which was already computed and clean at that point: the planned and already-applied lists, the live-only-preserved files, confinement, and `manifestCopiedAt` are all carried, and nothing is written to live. A fresh or empty resume dir is unchanged, and the carry-forward path (a valid journal with `carryForwardResume`) is unchanged. (The test file is `tests/test-bra159.ts` — §D cases V (stale dir) and W (corrupt journal).)
Migration: none — a merge that previously threw now reports `failed` with the same reason; a merge that previously succeeded is unaffected.

**Inline rubrics are now validated like file rubrics (BACKLOG.md "Unfiled: inline rubric passes through without shape validation (3 instances)").**
`resolveRubric` in presentations and improve-loop returned an inline rubric unchecked (`if (!("file" in rubric)) { return rubric; }`) while the file-reference path validated `criteria` as an array and `threshold` as a number and threw loudly — so a malformed inline rubric reached the judges as a rubric that was not there. Both `resolveRubric` implementations now validate inline rubrics with the same checks (one shared helper, `rubricShapeDefect` in a new `workflows/library/rubric-shape.ts` — the check is written once, not duplicated per module) and throw naming the defect; the file paths keep their existing "must be a JSON object" message byte-for-byte. The helper lives in its own module, deliberately not in `judge-fix-loop.ts`: that module's generic job definitions are pulled into the extraction closure of any workflow that imports it, and improve-loop.ts never calls `judgeFixLoop`, so importing the helper from there broke its extraction with "unresolved type parameter X/R" (verified: the copy's test-improve-loop.ts failed at the first section with exactly that error while the live tree passed; moving the helper to the neutral module fixed it). The third instance — the daily briefing's step-7 inline rubric, passed straight to `judgeFixLoop` with no validation — now goes through the same shared check before the loop. The threshold is validated as numeric only, matching the file path (a threshold of 80 is out of scale for 0–1 mean scores and the loop runs to its cap unconverged, rather than failing — range-checking would be a behaviour change beyond this filing). Element types are not checked, as the file path never checked them (string criteria in presentations and the briefing, `{name, description}` objects in improve-loop). (The test files are `tests/test-bra109.ts` and `tests/test-improve-loop.ts`, extended in place — each gains a malformed-inline-rubric case: criteria-not-an-array, threshold-not-a-number, and criteria-missing all fail loudly with the defect named.)

**The compile helper no longer rejects valid JS at exact file sizes (defect 15, BACKLOG.md "Unfiled: dquickts engine parser quirk — the compile helper rejects valid JS when a construct lands at an exact absolute byte offset (Medium)").**
The helper passed the source to the engine as a buffer of exactly `len` bytes, but the engine requires a zero-terminated input (`__JS_EvalInternal`: 'input' must be zero terminated, i.e. `input[input_len] = '\0'` — the host's `durablets.c` complies). At EOF the lexer read one heap byte past the end of the buffer and relied on it being NUL to return TOK_EOF; the byte it read was heap content whose value depends on the allocation size, so a valid file failed with "SyntaxError: unexpected character" at exactly 7,816 and 9,000 bytes and passed at 7,815, 8,999, and 9,001 bytes. The helper now allocates `len + 1` bytes and writes `buf[len] = '\0'`. The parser is unchanged — it follows its documented contract; the helper was the only caller violating it. The exact 7,816-byte and 9,000-byte bundles now compile (rc=0) to bytecode identical to the neighbouring sizes, and a genuine syntax error still fails (rc=1).
Migration: none — the helper's output is unchanged (the five sizes compile to byte-identical bytecode); the converter-side drift mitigation (defect 16) is unaffected.

**A fresh process no longer parks a healthy mid-suspension run as left-running (defect 17, BACKLOG.md "Registry race — the journal trap event lands before the parent's registry entry file is saved (~80ms), so a fresh process sees trap activity with no registry entry (Medium)").**
When a run suspends, the journal trap event lands ~80ms before the registry entry file is saved (ingestLog journals it when the slice exits; saveRunEntry runs after storeBlob — measured 82ms in the first-slice probe). A fresh process in that window saw trap activity with no registry entry, and the classifier (`classifyStrandedEntry`) treated any trap/fork event as registry loss — parking a healthy run as "left-running, needs human inspection". The classifier now narrows to dispatch events only (trap-dispatch / trap-dispatched / trap-result / trap-error): a dispatch happens on a later drive, after the suspension completed and the entry was saved, so a dispatch event with no registry entry really is registry loss. A plain "trap" or "fork" event with no registry entry is the suspend window — the run is re-queued and re-driven fresh, which is safe because the trap was never dispatched (a "fork" likewise: the children are spawned from the parent's registry entry, so none exist yet). A genuine registry loss with a dispatched trap is still left-running, and a corrupt entry file with no backup is still left-running (BRA-84, unchanged).
Migration: none — the repair verdict for runs outside the window is unchanged; runs parked as left-running by the old rule stay parked (a human inspects them, as before).

**A tier-1 resume no longer skips a section whose marker file is 0 bytes (defect 18, BACKLOG.md "Tier-1 resume skips a section whose marker file is 0 bytes (Medium)").**
`run.sh`'s resume skipped a section on marker existence alone (`.done/<slug>`), but the marker is written before the section's journal row — so a kill in that window leaves a 0-byte marker (or a complete marker with no journal row) and the resume skips a section that never completed. Quality's tier-1 drive 2 skipped land-queue exactly this way (a 0-byte marker, no journal row, "SKIP land-queue (done, ? OK)"); Quality caught it with a standalone re-run, but the resume logic was the defect. The skip now requires BOTH halves of the completion record: a non-empty marker (with a numeric `ok=` line) AND a `"section"` journal row for the slug in the resume dir's `progress.jsonl`. A 0-byte marker means "not done, re-run it"; a torn marker with a journal row is also re-run, not repaired (the marker is the resume's own completion record, and re-running re-proves the section). This matches the invariant the merge workflow already enforces (a resumed section needs its progress.jsonl row + .done marker, both). (The test file is `tests/test-bra246.ts` — the vm-recovery section grows with the new D-246l case: one section in each completion state, re-runs for the three incomplete states, skips for the complete ones.)

**A same-runId re-submit after completion no longer creates a silently undispatchable "queued" entry (defect 20, BACKLOG.md "Unfiled: a same-runId re-submit after completion creates a silently undispatchable \"queued\" entry — the submit succeeds, the entry can never run, and a driver reading the result by runId gets the OLD (completed) run's report").** `enqueue` (host.ts) refused a re-submit only when a queued/running/held entry with the same runId existed, so a re-submit after completion succeeded and the new "queued" entry was appended after the completed one — and every first-match lookup (`updateQueueEntry`'s drive flip, `result()`) finds the completed entry first, so the new entry never dispatched while `result()` returned the old report (the defect-7 probe: the queue held `run-defect7-probe | done` and `run-defect7-probe | queued`, the driver read verdict "merged" for a re-drive that never executed). `enqueue` now refuses a re-submit when a done/failed entry with the same runId exists (`HostRefusalError`, surfaced by the CLI as `REFUSED:`, naming the completed run and pointing at `carryForwardResume` or a fresh runId) — no queued entry is ever created, so a driver can never mistake the old report for a re-drive's outcome. A cancelled runId may still be re-submitted and starts fresh (cancelWorkflowRun's documented contract). (The test file is `tests/test-bra153.ts` — section G, 10 new checks; the section grows 50 → 60 ` OK:`.)
**The land queue has a validated entry-creation path (defect 23;
BACKLOG.md heading "Unfiled: the land-queue entry-creation path
allows an entry without an `issue` even though validateQueueEntry
requires one").** The queue's own validation always required a
non-empty `issue` on every entry — but there was no creation path
in the repo: entries were created by writing the queue JSON file
directly, so nothing validated a new entry at creation time. On
Nov 26 the Landing-loop entry (order 35) was created without an
`issue`, and the merge failed after the tree was already merged
(the throughput-report section failing 7 checks and the
bottleneck-detect section 3, both flagging "queue item 3 has no
issue string"). The land-queue workflow now takes `run.add`: each
addition is validated with `validateQueueEntry` (non-empty issue +
title + known status, unique issue) before it is appended — an
entry without an issue is refused at creation, the refusal naming
the missing issue, and the file is untouched. The input type is a
concrete named type (`LandQueueEntryAdd`, without the index
signature — the input-type extractor cannot validate `[key:
string]: unknown`), with `issue`, `title`, and `status` optional
on purpose so the workflow — not the schema gate — is the
enforcer and the refusal names the missing field. The title field
is not changed by this fix (defect 10 owns it): the creation path
refuses a title-less addition under the existing rule, while the
reader-side skip-with-reason for title-less entries already in
the file is defect 10's. (The test file is
`tests/test-bra261.ts`, run.sh section + suite-inventory.json
entry `land-queue`; the section grows 126 → 174 OK, measured by
a fresh `run.sh --only land-queue` in the copy: 1 section ran,
174 OK, 0 FAIL.)
Migration: none — `run.add` is optional; runs without it behave
exactly as before.

**Step 10b no longer writes the per-section record when the baseline comparison fails (defect 24, BACKLOG.md "Unfiled: step 10b writes the per-section record when the tier-1 passes even when the baseline comparison fails — a failed comparison's growth is laundered into the baseline").**
The record-write gate was `suite.allPassed` alone, so a merge whose tier-1 passed but whose baseline comparison failed still wrote its growth into the record — the next drive of the same change then saw no delta and passed with no declaration, and the correct declaration read as a regression (demonstrated by Quality's defect-22 verification: the H1 leg's scratch live record read bra158 83, sum 5,737, runId DEFECT22-LEG-H1). The gate is now `suite.allPassed && baseline.explained` (step 10b, `shouldWriteSectionBaselineRecord` in `workflows/library/merge.ts`): a failed comparison writes nothing, so a re-drive still measures the delta and still requires the declaration. A skipped comparison (no baseline given, or a missing/incomplete record) is explained by construction (`uncomparedBaseline` returns explained: true), so the bootstrap path still writes. The comparison itself is unchanged (H1's verdict is still "failed" as designed).
Migration: none — the report shape is unchanged; `tier1BaselineRecordUpdated` is false when the comparison fails, never a note.
(The test is the new step-10b gate checks in `tests/test-bra159.ts`, bra159 +6 checks, 275 → 281 ` OK:`; the leg is `~/tmp/defect24-leg/leg.ts`, run directly with bun — a standalone leg, not a tier-1 section: P1 the H1 shape leaves the record unchanged + the re-drive with the declaration merges, H1 a failed tier-1 leaves the record unchanged, X1 the H1 shape after a server restart leaves the record unchanged.)

**verify-fix no longer captures run.sh's full stdout through the
exec trap
([BRA-217](https://linear.app/brandf/issue/BRA-217/verify-fixts-captures-runsh-full-stdout-uncapped-trap-cap-risk-on-real)).**
The suite step carried run.sh's whole stdout as the summary line
(`summaryLine = r.stdout`). A full tier-1's stdout is megabytes —
far over the ~60KB exec-trap cap — so the workflow crashed the C
host on resume instead of verifying. The suite run now goes through
`suiteRunScript` / `scopedSuiteRunScript`, which redirect run.sh's
stdout to a file in-shell and return only the PASS summary line
(full runs) or a one-line exit marker (scoped runs): the merge
workflow's `tier1RunScript` pattern, applied in place in
verify-fix (merge already imports from verify-fix, so importing
its transport back would cycle). The bulk output stays on disk
under the work dir. The report's `summaryLine` is now actually the
driver's printed PASS line, as its contract always said.
Migration: none — the report shape is unchanged; a run with no
PASS line still fails loudly via the null summary.

**Large trap results no longer crash the C host on resume
([BRA-214](https://linear.app/brandf/issue/BRA-214/exec-trap-stdout-cap-60kb-crashes-the-c-host-on-large-outputs)).**
A trap result at or above the 64KB inline threshold is delivered to
the C host through a scratch file (the `agentts-file:<path>` marker,
BRA-171) — but a binary built before that support tried to
JSON-parse the marker itself and crashed on resume with
`SyntaxError: unexpected token: 'agentts'`, three retries, then
failure (QA's probe: 59,561 B passes, 64,111 B crashes). The C host
now prints its source hash (`durablets version` prints
`{"sourceHash": "<sha256(durablets.c + durablets.h)>",
"features": ["result-file"]}`, baked in by the Makefile), and the TS
host verifies it — lazily, once per Host, only before the first
file-backed delivery — failing loudly with a named BRA-214 error on
any mismatch, including "unknown" (a binary built without the flag).
Small results keep working on an old binary (they travel inline).
The 64KB inline threshold is intentional (half Linux's 128KB
MAX_ARG_STRLEN) and unchanged; a new explicit bound caps file-backed
results at 16MB, above which the delivery fails loudly naming the
limit before any file is written or resume spawned. The regression
test drives a large exec trap at 59,561 B and 64,111 B (QA's sizes),
66,000 B, 162,000 B (the real-tree manifest size) and 1,000,000 B,
plus a hostile stale-binary case and a cross-shift kill-and-resume
case. (The test file is `tests/test-bra214.ts`, run.sh section +
suite-inventory.json entry `bra214`.)
Migration: none — but after this lands, the checked-in binary in
`packages/durablets/out/durablets` is still the pre-fix build: a
large trap result on it now fails loudly instead of crashing, and
only starts working once the binary is rebuilt (`make -C
packages/durablets durablets`).

**Big arXiv list pages fetch over curl again
([BRA-174](https://linear.app/brandf/issue/BRA-174/bun-spawnsync-caps-stdout-at-1-mb-enobufs-big-arxiv-list-pages-always)).**
Bun's `spawnSync` caps captured stdout at ~1MB by default, so the
three big arXiv list pages (~1.58–1.7MB) always failed the
curl-first fetch with `ENOBUFS` and every discover relied on the Bun
fetch fallback — no redundancy on those pages, and two failed curl
attempts of latency each time. The spawn sites that can realistically
exceed the cap now pass `maxBuffer` 16MB: the briefing fetcher, the
host's run loop (workflow output plus fork-branch outcomes), both
exec adapters, the worker-queue sync client, the worker CLI spawn,
and the Linear client. The audit also recorded the sites that stay
uncapped because their output is bounded by construction (the engine
probe, the bundle build, the direct adapter's one-line worker
result, the bugfix worker's small command output).
Migration: none — discover's curl-first path works again for the
three biggest categories.

**Mock-mode briefing runs no longer need a judgments file
([BRA-162](https://linear.app/brandf/issue/BRA-162/mock-mode-briefing-run-without-judgmentspath-fails-at-the-judge-step)).**
The workflow passed `judgmentsPath` into the judge job even when no
verdicts file existed, and the trap JSON boundary rejects
`undefined` — so a mock run with no judgments file died at the judge
step. The judge job now omits the key when there is no path (the
conditional spread, as in the trial runner), and the mock adapter's
neutral-5 fixture carries the run. The direct-adapter path is
unchanged: with no verdicts at all the judge still fails loudly, and
a trial run that supplies recorded verdicts still uses them.
Migration: none — mock runs drop the fabricated judgments file;
trial runs are unaffected.

**A change-selected merge that adds checks to an existing section
no longer fails the per-section baseline comparison (defect 22,
BACKLOG.md "Unfiled: the per-section baseline comparison has no
expected-additions mechanism — a change-selected merge that adds
checks to an existing section fails the comparison").**
`compareSectionBaseline` (verify-fix.ts) had no way to declare
expected growth to an existing section — its only recognized growth
was a new section — so a change-selected merge whose change added
checks to an existing section failed with "UNEXPLAINED DELTA
(per-section)" and fell back to the full tier-1 (~1 hour). The
comparison now takes an optional fourth parameter,
`expectedAdditions: ExpectedSectionAddition[]`
(`{ slug, ok, note }`, verify-fix.ts), and a declared addition raises
the effective baseline for one named section by the declared amount:
the section matches when it equals its baseline plus the declared
addition, and the declared growth feeds `expectedOk` so the aggregate
delta check still holds. The merge input `MergeCopyInput` (merge.ts)
gains `expectedSectionAdditions`, passed by step 10's change-selected
branch; the full-tier-1 branch is unchanged. An addition naming a
section with no record entry is ignored (a new section's full ok
already counts in `expectedOk` — counting the declared addition too
would double-count it); an addition naming a section that did not run
is inert. The comparison is not weakened: growth beyond the declared
addition still fails, a regression still fails, an undeclared delta
still fails, and a cancelling pair still fails (the below/above lists
decide, not the totals). (The test file is `tests/test-bra158.ts` —
seven new unit tests on `compareSectionBaseline` (the demonstrated
shape bra158 67 → 69 with +2 declared, growth beyond the declaration,
undeclared growth, a regression with an addition, both growth kinds
together, a cancelling pair with additions in play, an addition for an
unrecorded slug ignored); the section grows 69 → 83 ` OK:`. The
acceptance leg drives real change-selected merges in a scratch
project — a declared addition merges, the same change with no
declaration fails, and a second merge after a server restart reads
the updated record. No new suite section; this build's own
change-selected merge is the acceptance.)

**A compile failure no longer masks the drift refusal in `snapshot convert` (defect 16, BACKLOG.md "Unfiled: bra134 fails D3 DRIFT — the converter's recompile loop lets a compile failure mask the drift refusal").**
The recompile loop compiled each source file before checking whether it matched what was recorded, so a compile-helper failure refused with the compile error even when the file had genuinely drifted — the D3 DRIFT test failed deterministically in the copy tier-1, where the working-directory path makes the drift bundle exactly 7,816 bytes and the engine parser quirk rejects it. On a helper failure the loop now checks the recorded excerpts against the file text first: an absent excerpt upgrades the refusal to the drift verdict (`source excerpt differs`), and a present-but-uncompilable file keeps the compile error (the drift verdict only replaces the compile error when the excerpt is absent). A valid file at an exact bad byte offset is retried with a padded recompile (a no-newline block comment shifts every construct's offset without changing any excerpt). The Nov 24 fix round put this handling in place; this change verifies it at the exact failing size (the drift bundle at 7,816 bytes refuses with the drift verdict, the e2e bundle at 7,816 bytes converts via the padded retry) and adds the missing fault-matrix case for a present-but-uncompilable file. The engine parser quirk itself is a separate item (defect 15). (The test file is `tests/test-bra134.ts` — the D3 fault matrix grows 7 → 8 cases with the new `uncompilable` case (a genuine syntax error appended past the last function, every excerpt present: exit 2, the refusal names `compile helper failed` and does NOT name drift, no output, no state touched); the section grows 95 → 102 ` OK:`.)

**A title-less land-queue entry no longer fails the
throughput-report and bottleneck-detect workflows (defect 10,
BACKLOG.md "Unfiled: a land-queue entry without a title fails the
throughput-report and bottleneck-detect tier-1 sections (Medium)").**
`validateQueueEntry` (land-queue.ts) required a non-empty title, and
the lenient queue read (`validateQueueFileForRead`, used by the
throughput-report and bottleneck-detect workflows) skipped-with-
reason only an entry whose only defect was an unknown status — so a
title-less entry in the live queue refused both workflows outright,
failing the D-247f/D-248g tier-1 sections (7 + 3 checks, Nov 23)
and the merge with them, even though the build was fine. The
lenient read now skips-with-reason an entry whose ONLY defect is a
missing title as well (a new `titleOnly` flag on
`validateQueueEntry`, alongside `unknownStatusOnly`): the entry is
excluded from the items, named in `skipped` with its reason, and
contributes no error. The skip is title-only, never a blanket skip
of malformed entries — a title-less entry with a second defect
(no issue, unknown status, and the rest) still refuses, and the
strict read (`validateQueueFile`, used by the land queue itself)
still refuses a title-less entry. The report notes now name each
skipped entry with its reason (previously they hardcoded "with
unknown status"). (The test files are `tests/test-bra261.ts` — nine
new unit tests on the lenient read — and `tests/test-bra247.ts` /
`tests/test-bra248.ts`, whose D-247f/D-248g live-queue cases now push
a title-less entry alongside the unknown-status one; the
throughput-report section grows 176 → 179 ` OK:` and the
bottleneck-detect section 133 → 134 ` OK:`. The acceptance leg
drives both workflows end to end against a scratch queue holding a
title-less entry — both pass — a queue holding a no-issue no-title
entry still refuses, and a second run after a server restart skips
the same entry with the same reason. This build rides the first
stack's combined merge; it has no merge of its own.)

**Fleet servers are no longer killable by a broad pattern match from unrelated work (defect 11, BACKLOG.md "Unfiled: fleet servers are killable by a broad pattern match from unrelated work — a stray pgrep kill took down a copy worker-server (Medium)").**
On Nov 23 a V2 design-loop worker's broad process-pattern kill (`pgrep -f "server.ts|remote-debugging-port"`) took out an AgentTS copy worker-server — the server's entry file was `src/worker-server.ts`, so its Bun cmdline matched the pattern. The probe for the brief's primary candidate, a distinct `process.title`, failed: Bun stores the title but applies it to neither comm nor cmdline, so `pgrep -f` still matches the original path. The fix renames the entry file to `src/agentts-worker.ts` (a real file, not a symlink): the cmdline now contains no `server.ts`, the Nov 23 pattern no longer lists the server (verified live in the test), and a hostile pattern matching the new name still lists it, so the probe is not vacuous. The server also writes `<stateDir>/server.pid` on start (`{ pid, port, stateDir, entry, startedAt }`) and removes it on a graceful stop; `readFleetServerPid(stateDir)` returns the PID only while the process is alive, so a stale file after a SIGKILL reads as null — the fleet's kill paths already kill by exact recorded PID (the only `pgrep` in repo source is a read-only guard in merge.ts; drivers kill via Subprocess objects), and the standing rule is now recorded: kill by exact recorded PIDs only, never a broad `pgrep -f`. (The test file is `tests/test-bra245.ts` — four new cases D-245j/k/l/m, 20 new checks; the section grows 127 → 147 ` OK:`. The acceptance leg drives a real server on scratch state dirs + throwaway ports: the Nov 23 pattern leaves it running, a hostile pattern lists it, and the defense holds across a restart.)

**A check that runs and writes nothing is now caught by a watchdog
(defect 12, BACKLOG.md "Unfiled: a check that runs and writes nothing
leaves its verdict unrecorded — the 17:22, 18:52, 20:52, 22:52, and
23:22 alarm checks have no per-run files").** The fleet-health alarm
check writes its verdict to a per-run file, but six checks ran and
wrote nothing (17:22, 18:52, 20:52, 22:52, 23:22 Nov 23; 19:22 Nov
24) — the job body never said, as a mandatory step, to write the
file, and "stay silent" was read as "do nothing." The fix is two
parts: a watchdog script (`apps/agentts/scripts/alarm-check-watchdog.ts`)
that checks, for each run that fired, whether its per-run file exists
under either filename pattern the writer uses (`alarm-check-*`,
current, and `fleet-ops-alarm-check-*`, Nov 23) and fails loudly
naming the missing runs (a run is missing only when the cron run
history says it fired, so an empty slot is never flagged; a file
under any other pattern does not count), and a cron amendment (applied
by the lead after the merge — the job body is runtime state, not a
repo file) making the per-run file write mandatory (written first,
updated with the verdict, read back to verify) and defining "stay
silent" as no chat message, never no file, with each run's first step
running the watchdog for the previous run. (The test file is
`tests/test-alarm-check-watchdog.ts`, run.sh section +
suite-inventory.json entry `alarm-check-watchdog`, 17 checks: the
pure check on fixture dirs, the CLI exit codes, and the real-record
probe read-only — the six missing instances detected, the 05:22/05:52
control present. The 05:22/05:52 checks are NOT missing-file
instances — their files exist under `alarm-check-*`.)

**A dead tick agent is now restarted whether or not there is
pending work (defect 13, BACKLOG.md "Unfiled: tick-agent watchdog
gap — a dead tick agent went unrestarted for ~5.7 days (High)").**
`checkWatchdog` (watchdog.ts) restarted a dead tick agent only when
there was pending work (`needsRestart = !alive && pendingCount >
0`), so a tick agent that died with an empty queue sat unrestarted
for ~5.7 days (Nov 18–23) while the `agentts-watchdog` cron fired
every 30 minutes and exited 0 — the death was invisible until work
arrived (the Nov 23 evening results, undelivered, finally tripped
it). The root cause was the gate, not the cron: the cron fired
every 30 minutes with no gaps (336 runs in the retained history,
all succeeded; the only restart in the window was the Nov 23 21:54
PST run), and the restart it triggered worked (the catch-up sweep
delivered both results) — no restart was ever attempted before
that because no run could exit 2 with an empty queue. The gate is
now `needsRestart = !alive`: the CLI exits 2 (and the cron spawns a
new tick agent) for any dead tick agent, and exits 0 only when the
tick agent is alive. A state dir that never ticked also exits 2 (a
queue with no driver needs one); a tick agent stale by less than
the 15-minute bound still exits 0. The watchdog still never drives
the queue, never flips a queue entry, never delivers a result,
never answers a gate, and never spawns a second tick agent while
one is alive. (The test file is `tests/test-tick-driver.ts` — §G,
21 new checks on the watchdog CLI against synthetic state dirs: a
stale tick (5.7 days) with an empty queue exits 2, dead with
pending work still exits 2, live with or without pending work
exits 0, never-ticked exits 2, stale under the bound exits 0, and
after a restart (a fresh server + standin on the stale dir) the
watchdog exits 0. The tick suite is tier 2, so this build adds no
tier-1 checks; the stack's merge driver declares 0 tier-1
additions for defect 13.)

**The workflows README manifest now lists `message-queue.ts` and `message-check.ts` (BACKLOG.md "Unfiled: message-queue.ts + message-check.ts missing from the workflows README manifest — bra52 check 3 fails on live").** Both files landed in live with no manifest row, so bra52 check 3 — every `.ts` file under `workflows/` must appear in §1 or §5 — failed on live. `message-check.ts` is a runnable workflow entry (default export `checkMessages`, passes `agentts check`) so it joins the §1 entries table with gate `check`; `message-queue.ts` is a library module of pure queue helpers (no default export) so it joins the §5 support-files table. `bun tests/test-bra52.ts` passes on every check except the separately-filed role-loops.ts coverage check (34 entries gated, 16 support files). No §1.33 prose subsection was added — the filing's acceptance is the rows, and the subsection is follow-up, not part of this fix.

**Named-agent routing (BRA-50).** A name is a persistent identity bound to one worker id, resolving to whatever session currently holds the agent (Design 1, registry-resolved names — the design doc is `docs/bra50-named-agent-designs.md`). The registration binding lives at POST /register-worker (an optional `name` binds the worker id; an unowned binding is refused 400, a name held by a live worker or a closed name is refused 409; a dead or closed holder's incarnation re-binds the name under the same name, last presentation wins moves the pointer; a name is released only by an explicit POST /close-name, and a closed name never resolves or re-binds — the record persists as history, like a closed worker). A job trap names an agent with the `targetName` field on the trap arg (`JobSpec` gains `targetName?: string`; `Job` gains `targetName` as requested); the host resolves it at enqueue through the registry (GET /names/:name) to the session that currently holds the agent and stamps it on the Job record as `targetSession` — after resolution the job is an ordinary owner-tagged job and every downstream rule applies unchanged. An unknown name or a closed name is refused loudly at enqueue and enqueues nothing; a dark name still resolves to its last-seen session (the job waits tagged to it, not silently re-routed), and GET /names/:name is the report that names it (name + last-seen session + silence duration + status). On reassign, a named job re-resolves its name and re-stamps its tag in place — the tag moves with the name, not with the run's new owner — and a name that no longer resolves is listed in the reassign response's `namesUnresolved` while its jobs fall back to the new owner. A decide-by-name is name-only, never stolen (the name-resolved tag composes with the owner-only decide). `target` and `targetName` together are refused — one dispatch target per job — and a named agent is `targetName`, never a `target` value. Migration: none — stores written by an older server backfill an empty names map, and untargeted jobs carry no name. (The test file is `tests/test-bra50.ts`, run.sh section + suite-inventory.json entry `bra50`.)

**A change-selected tier-1 now selects the section for a change to its own implementation file (BACKLOG.md "Unfiled: change-selected tier-1 never selects the message-queue section (or several other sections) for changes to their own implementation files").**
`sections --change-files` with `message-queue.ts`, `message-check.ts`, or `scripts/message-queue-poll.ts` returned only the always-run set with "no changed file maps to an area" — the `workflows/` prefix rule in `scripts/suite-inventory.ts` silently skipped every workflow file as docs, and `FILE_AREA_EXACT` had no entries for the implementation files, the helper scripts, or the test-support files and fixtures a section reads, so a section ran only when its test file changed. The rule is narrowed to genuine docs (`.md`, `docs/` — the only doc files under `workflows/` are `.md`); the table gains explicit entries for all twelve listed files (message-queue/message-check → lead-loop, preflight → merge, daily-feed-publish → feed, daily-ai-briefing/briefing-prep → briefing, scheduler-reassign → scheduler, scripts/worker-lifecycle → workers, triage-rank → triage, dependency-graph → deps, merge-driver-shape → merge) plus the same-sweep extras the new coverage check surfaced (the other dogfood files, the tier-1 helper scripts, the reads map itself, and the test-support files and fixtures a section reads — 41 entries in all, one stale entry removed: `tests/run-mock-suite.ts` moved under `plugins/`, already covered by the plugins rule). `suite-inventory.ts check` now also verifies that every file a section reads (per `section-reads.json`) maps to an area, and that every exact-table entry exists on disk — a file that maps to nothing is a check failure, not a silent always-run set. (The test file is `tests/test-change-selected.ts` — 49 checks: the listed files, the extras, docs still silent, an unregistered workflow file loud, and `check` green. This build adds no tier-1 section; the stack's merge driver declares 0 tier-1 additions for it.)
Migration: none — change-selected runs now select strictly more sections for these files; full tier-1 runs are unchanged.

**A capped improve-loop run no longer hides the minor/nit findings from the change report (BACKLOG.md heading "Unfiled: improve-loop drops minor/nit findings from the change report at the cap").**
On a capped (non-converged) run the report's `outstanding` listed only blocking/major findings, and `ChangeReport` had no field for the rest — the report claimed N findings outstanding while more existed. `ChangeReport` now carries `deferred: Finding[]`: the minor/nit findings from the last aggregate, drawn from the aggregate's `findings` plus the nits it filtered into `dropped` ("nit filtered: higher-severity findings present"), deduped by id. `outstanding` keeps its meaning (findings worth fixing, still unfixed); the summary now names the deferred count and ids instead of silently filtering them. The report is terminal output — nothing in `deferred` is fed back to the fix worker, so no rounds are wasted: the fix path is driven by `decideFix` on the aggregate, which only ever pursues blocking/major. `deferred` is empty on converged runs, where the report's "no fixes needed" is true as stated. (The test file is `tests/test-improve-loop.ts` — the stubborn 3-round-cap case now asserts the 3 deferred nits and the summary naming them.)

**Short-only acceptances now trigger the workflow-level diagnosis (BACKLOG.md "Unfiled: diagnosis content words drop ≤3-letter words, so short-only acceptances never trigger the workflow-level signal").** `diagnosePhaseReview` dropped every ≤3-letter word from the acceptance's subject words, so an acceptance with no long word ("Fix the API") had an empty subject list and the workflow level could never fire for it — the evidence was never compared against anything. The workflow check now falls back to the acceptance's short non-stopwords when it has no long content word, but only when its key term (first word, the same term the work branch uses) is itself meaningful: a stopword-first acceptance ("the fix") gets no fallback and keeps its pinned behavior (the rubric level covers it). The match is still the existing substring check, so evidence mentioning "api" in passing shares the subject and suppresses the signal. (The test file is `tests/test-bra142.ts`, §A — three new checks pin the fallback, the passing-mention suppression, and the empty-acceptance behavior.)

**The dead `deferredRecords` in plan-driven-work is removed (BACKLOG.md "Unfiled: plan-driven-work builds deferredRecords and never uses it (dead code)").** `plan-driven-work.ts` built a `PhaseRecord[]` for the deferred phases (`status: "deferred"`, `ok: true`, evidence "not executed in this run") and then never used it — the result already carries the deferred phase names in `deferred` and the executed records in `executed`, and the phase-review loop explicitly skips deferred phases ("no evidence to review"), so the records had no consumer anywhere. The identifier was born dead in the commit that introduced it, alongside a return that already carried `deferred`; deletion loses no information and changes no verdict — a deferred phase is still recorded as planned, not a failure. (The test file is `tests/test-bra117.ts` — the direct BRA-110 case now pins the exact partition of the approved plan into executed records plus deferred names.)

**The phase-review threshold is plumbed from the plan rubric (BACKLOG.md "Unfiled: plan-driven-work phase-review threshold hardcoded 0.8, not plumbed from input or the plan rubric").** `plan-driven-work.ts` passed `threshold: 0.8` literally to every phase-review child run, so a caller passing a plan rubric with threshold 0.9 got the plan loop judged at 0.9 but every phase review at 0.8. The threshold now comes from an explicit `phaseReviewThreshold` input when given, else the plan rubric's threshold — the plan loop and the phase reviews are judged at the same bar by default. (The test file is `tests/test-bra117.ts` — three new mock cases pin it: rubric 0.9 travels to the child-run inputs, rubric 0.7 flips the reviews from capped to converged at 0.70, and the explicit input wins over the rubric.)

**Test-batching validates duplicate suites within one change (BACKLOG.md "Unfiled: test-batching validates duplicate changeIds but not duplicate suites within one change").** `test-batching.ts` refused a duplicate `changeId` but checked each suite only for being a non-empty string, so a change listing the same suite twice passed validation and the main loop pushed the identical recorded result a second time (the `recorded` map short-circuits the second occurrence), double-counting the suite in the per-change list. Validation now refuses a duplicated suite within one change, naming the suite and the change — the same refuse shape as the duplicate-`changeId` precedent. The scope is per change: the same suite in two different changes is a different (changeId, suite) pair and still passes. (The test file is `tests/test-bra263.ts`, §C — two new checks pin the refusal and the per-change scope.)

**GC cancel check documented: it reads the project queue, not the swept queue (BACKLOG.md heading "Unfiled: GC cancel check reads project.stateDir while sweep/collect/finalize use the run's stateDir override").**
The filing reported `gc.ts:1272` as a bug — the cancel check reads `input.project.stateDir` while sweep, collect, ledger, and finalize use `input.run.stateDir ?? input.project.stateDir`. Investigation against the filed hard questions showed the check is correct as written, and the filing's premise is refuted: a run's queue entry lives in the queue of the state dir it was submitted into (`host.queuePath()` is `<stateDir>/queue.json` for the `--state-dir` the run was submitted with), and the launcher inlines the submission dir as `project.stateDir` — the swept dir (`run.stateDir`) holds the collected runs' entries and never this run's own entry, so a check reading the swept queue would refuse "no queue entry" whenever the dirs differ (the D1 case proves the entry lives in the project queue). The project dir owns the run's lifecycle; the swept dir owns the collected runs' data. The same shape exists in server-restart and vm-recovery with a documenting comment, and in triage, daily-feed, and dependency-mapping without one — all read `project.stateDir` for the cancel check. GC now carries the same documenting comment at the check site, the header step-2 wording and the `runId` field doc are clarified to name `project.stateDir`, and test D7c pins the distinction: a cancelled entry for the GC runId in the swept queue does not trigger the refusal (the old run is still collected). (The test file is `tests/test-bra178.ts` — the section grows with the new D7c case.)
Migration: none — no behavior change; the cancel check read `project.stateDir` before and still does.

**Message queue gains a production sender (BACKLOG.md "Unfiled: message queue has no production sender — no lead job can send a message yet").** The file-based message queue's poll side was wired into all six loops, but `sendMessage` had no caller in any lead job — the queue could carry no traffic. Each role's loop config now carries a `message-send` dispatch-table entry (parallel), and dispatch routes the `message-send` kind to the new thin workflow (`workflows/library/message-send.ts`), which reaches the file I/O through the new plain Bun script (`scripts/message-queue-send.ts`) via an exec trap — the same shape as the poll side (`message-check.ts` + `message-queue-poll.ts`). The first caller is the self-poll notify: on detecting a landing, the self-poll sends the notification through the send script (sender landing, recipient implementation, an explicit id derived from the runId), and the recipient lead's next poll picks it up. A duplicate explicit id is now refused, never silently overwritten: `sendMessage` throws naming the id + where the original sits (inbox/read), the send script exits 2 with error `duplicate-id`, and the workflow returns verdict failed — the sender sees the refusal synchronously; the poll never sees a duplicate, because the second send never lands. The create is atomic: the temp file is linked into place, so a concurrent send with the same id cannot overwrite the first. (The test file is `tests/test-message-queue.ts` — §C pins the duplicate-id refusal + the send script + the workflow helpers + the six dispatch entries + the dispatch case; §D drives the send workflow through the host and the self-poll notify end to end. Direct run 128 → 213 OK, +85. bra176 220 → 226, +6: dispatch registers `message-send` in ROUTABLE_WORKFLOWS, so the existing per-kind resolve + routing loops now cover it — 2 resolve checks + 4 routing checks; the test file gained only the 2-line `minimalFields` case.)

**Dry-run reports stop carrying completion-shaped fields (BACKLOG.md "Unfiled: dry-run reports carry completion-shaped fields (gc, vm-recovery, daily-brief)").** A dry-run report said work was done that never happened: gc passed the eligible runs as `collected`, so `buildGcReport` set `archived` to their count; vm-recovery returned the classified runs as `resumed`; daily-brief returned a `deliveryPayload` for a brief that was never written. The completion fields are now empty on dry-run (`collected` empty so `archived` is 0, `resumed` empty, no `deliveryPayload`), and the plan is carried under plan-shaped names instead (`planned` on the GC report, `plannedResumed` on the vm-recovery report, `plannedDelivery` on the daily-brief report). The verdict already said dry-run, but a reader counting without checking the verdict got a false count, so the fields themselves are now truthful. No production consumer read these fields from a dry-run report — only the three tests did, all updated — and throughput-report's dry-run totals are observations about the world, not claims this run did work, so they are unchanged. (The test files are `tests/test-bra178.ts` — D6 now asserts `collected` 0, `archived` 0, `planned` 1; `tests/test-bra246.ts` — D-246e now asserts `resumed` 0 and the planned run; `tests/test-bra274.ts` — D7 now asserts no `deliveryPayload` and the planned delivery.)

## r1

Work landed since r0 (2026-11-17), shipping in the r1 release. The r1 blockers tracked in
Linear carry the `r1-blocker` label.

### Breaking changes

**`host.result()` now derives status from durable state
([BRA-131](https://linear.app/brandf/issue/BRA-131/hostresult-reports-running-for-a-stepwise-driven-run-whose-journal)).**
`result()` used to derive status from the registry/finished map and
never consulted the journal, so a cancelled run — whose journal
carries a lifecycle `failed` event — still reported `running`. It now
consults the journal for a lifecycle `failed` event (and `cancelRun`
records `finished` on terminal rc), so a cancelled run reports
`failed` with the journal's real error.
Migration: if your automation polls `result` / `status` and treats
"running" after a cancel as "still going", it will now see `failed`.
No workflow source change is needed.

**A throw after an `all()` join now fails the run cleanly
([BRA-121](https://linear.app/brandf/issue/BRA-121/throwing-after-an-all-join-crashes-the-join-slice-instead-of-failing)).**
A workflow that collected `all()` outcomes and threw after inspecting
them used to crash the join slice — `C host crashed joining <runId>
3 times` — with no lifecycle `failed` event. The four join handlers
now print the exception and emit the lifecycle `failed` event, so the
run fails with the real error.
Migration: none needed — the same code now produces a clean failure.
If you added a `sleep(0)` after a join to work around the crash, you
can remove it.

**A cancelled run's lifecycle `failed` event now carries the error
([BRA-125](https://linear.app/brandf/issue/BRA-125/cancelled-run-journals-a-lifecycle-failed-event-with-no-error-emit)).**
The cancel handler emitted the `failed` event before printing the
exception, so the event had no `error` key at all. The order is
reversed: print first, then emit.
Migration: none. Consumers that read the failed event's `error`
field now get a value instead of nothing.

**Journals load lazily; `queue list` no longer reports a corrupt
journal ([BRA-98](https://linear.app/brandf/issue/BRA-98/host-eagerly-loads-all-journals-into-ram-at-construction-load-lazily)).**
The Host no longer parses every `.journal` file at construction; a
run's journal is parsed from disk on first access to that runId.
Corruption is still quarantined and warned about — but the discovery
moves from construction to first access.
Migration for operators: if you grepped `queue list` output for
`CORRUPT JOURNAL`, switch to `status <runId>` — corruption is
reported there, on first access. Run behavior is unchanged.

**Gate auto-answers are now loud
([BRA-119](https://linear.app/brandf/issue/BRA-119/gates-auto-answered-yes-by-default-silently-human-checkpoint-never-holds-without-gates)).**
Under the mock adapter (the default outside the production state
dir), a gate is still auto-answered `"yes"` by default — the default
is unchanged, because it is right for tests and unattended runs. But
an auto-answer is no longer silent: the drive logs
`GATE AUTO-ANSWERED` naming the run and trap, and the journal events
are marked `auto: true`.
Migration: for any run where the gate is a real human checkpoint,
pass `--gates hold` to BOTH `run` (submit) and `queue run` (drive) —
the two commands build separate Hosts, so a flag on only one does
nothing. The direct and muse adapters always hold.

**`JudgeFixLoopResult` gained `lastVerdicts`
([BRA-128](https://linear.app/brandf/issue/BRA-128/adding-a-field-to-judgefixloopresult-breaks-consumers-with-strict)).**
The shared result type now carries `lastVerdicts: JudgeVerdict[]` —
the final round's verdicts, including the open-ended feedback. If
you declared your own output type mirroring the loop result, add the
field: the C host writes the full runtime result and
`readResultFile` validates it against your declared schema with
`additionalProperties: false`, so a missing field rejects the result
with `must NOT have additional properties` and the CLI prints
`undefined` — even though the run itself converged.
Migration: add `lastVerdicts: JudgeVerdict[]` to your declared
output type. No run behavior changes.

**Engine upgrades and old snapshots
([BRA-115](https://linear.app/brandf/issue/BRA-115/snapshot-engine-migration-investigate-converter-support-strip-and),
[BRA-132](https://linear.app/brandf/issue/BRA-132/assertengineversion-refuses-resume-on-any-durabletsc-change-even-when)).**
Two different upgrades, two different answers. Upgrading AgentTS
alone — same dquickts engine — does not make old snapshots
unloadable: the snapshot format (SNAP_FORMAT_VERSION, BC_VERSION,
class table) and the registered native set are unchanged, so the
snapshot bytes still load. Before r1, `assertEngineVersion`
compared the full `dquickts-<pin>+durablets-<hash>` string, so a
release that changed durablets.c — r1 did, twice (BRA-121, BRA-125)
— still refused to resume a parked run, loudly, with an
`engine-version-mismatch` journal event. That refusal was the gate
being conservative, not snapshot incompatibility. Since r1 (BRA-132,
below) the gate compares the snapshot format identity instead — the
build signature read from the snapshot blob's header, the dquickts
pin, and the ordered host native names — so a release that changed
only durablets.c logic resumes parked runs; a dquickts pin change,
a native add, or a native rename still refuses loudly.
Upgrading to a release with a new dquickts engine is the case that
can actually break parked runs: if the new engine moves the
snapshot format, old snapshots won't load. Migration options:
- **Drain (works today):** keep the old host+engine pair alive
  until parked runs finish. This assumes the old engine can still
  run safely — it is the interim, not the migration.
- **Converter (proven by prototype, not yet shipped):** the
  strip-and-recompile converter reads the snapshot as data, never
  executes the old engine, and was proven end to end — a converted
  snapshot resumed on a BC_VERSION 8 engine and completed with the
  identical result (`{"verdict":"RIGHT","total":7}`). But there is
  no `agentts snapshot convert` command in the repo yet; the
  prototype lives outside the tree. Do not upgrade the engine with
  parked runs until the converter ships.
- **Start fresh:** lose the run.
If the upgrade is a security fix in the old engine, drain is not an
option — the converter is then the only migration, and it is not
yet available. A stopgap is backporting the fix to the old pin and
draining on the patched old build. Full write-up:
`docs/audits/snapshot-engine-migration.md`.

### Added

**Plan-driven-work template
([BRA-117](https://linear.app/brandf/issue/BRA-117/plan-driven-work-template-reusable-workflow-for-plan-review-execute),
[BRA-126](https://linear.app/brandf/issue/BRA-126/plan-driven-work-phase-review-should-diagnose-root-cause-level-work)).**
Brandon's 6-step loop (plan, review, execute, review, commit, push)
codified as a reusable workflow: a plan draft improved through a
JudgeFixLoop, a `gate` trap between plan and execution (the approved
plan is frozen, so the executed plan is byte-identical to the
approved one), dependency-wave execution, a per-phase review via the
phase-review child workflow, and — on any failing phase review — a
root-cause diagnosis naming the level(s): work, workflow, rubric,
each with a reason and a fix routing. The template asks the question
every time instead of depending on anyone remembering to.

**Rubric chain: `rubricReview`, the meta-rubric, and the
morning-report rubric file.** `rubricReview` judges a rubric against
the checked-in meta-rubric (`workflows/rubrics/meta-rubric.md` — 14
criteria with 0/5/10 anchors under four perspectives:
discrimination, clarity, usefulness, robustness) and improves it
through a JudgeFixLoop, with open-ended judge feedback (including
the adversarial probe: construct a bad artifact that would PASS this
rubric). The daily briefing now reads its rubric from
`workflows/rubrics/morning-report-rubric.md` at step 0 — edits take
effect the next morning with no code change. Note the honest limit:
round-1 scores are the measure; final convergence to 1.0 is not
evidence of quality (the v0 judges score by stem coverage).

**Driver HTTP endpoints
([BRA-116](https://linear.app/brandf/issue/BRA-116/driver-endpoints-on-the-worker-server-tick-agent-calls-http-instead-of)).**
The worker server now serves `queue run`, `deliver-result`,
`queue list`, `deliveries`, `escalate`, and `deliver-gate`, so the
tick agent drives over HTTP instead of spawning a fresh Bun process
per action. End to end per unit of work: ~2.3 s → ~0.7 s. Submit
stays CLI by design (~530 ms spawn is the floor).

**Production deliver proof
([BRA-110](https://linear.app/brandf/issue/BRA-110/production-deliver-half-prove-drivedeliver-end-to-end-bra-52-q3-prose)).**
Drive+deliver proven end to end: a real production run driven
through the queue delivers its result to the outbox exactly once
(double-delivery guard), including failed-run delivery and the
refusal contract.

**Journal retention monitor
([BRA-97](https://linear.app/brandf/issue/BRA-97/long-running-workflows-journal-grows-unboundedly-per-trap-no-retention)).**
A bench metric (`host_construct_ms.journals1m`) now watches host
construction against a 1M-event journal, and the retention design is
measured: a run writes ~188.9 B/event and ~6.0 events/trap, so a
100k-trap run writes ~113 MB for trivial payloads (~390 MB at 1 KB
payloads, ~3.1 GB at 10 KB). No retention or compaction is
implemented yet — that needs a decision first (see Known
limitations).

**PM triage step — a standing check for incoming untriaged tasks
(BRA-210 amendment).** The triage workflow gains a step that runs
on every PM loop pass: it checks BACKLOG.md for filings that
arrived since the last pass and triages them — dependencies mapped
against the backlog, code areas assigned from the GOAL.md
parallel-work map, ranks kept (never invented) — applying the
ripple rule (a newly placed P0 bumps the most recently filed
existing P0 to P1, recorded as a proposed re-rank, never applied
to the bumped filing's text), then writes the marker
(`- **Marker:** pm-triage: <slug>/<date>.`) on each triaged filing
and a dated entry to the re-triage record in the PM triage step
filing's own section, atomically. A filing is "untriaged" when it
is missing any of a dependency mapping, a code area, or a rank; a
second pass skips every marked filing. The exception: an untriaged
filing that disputes the settled order triggers a full re-triage
of the whole backlog. A missing BACKLOG.md skips the step with a
note — the triage verdict is unaffected. The report carries the
step's counts (`untriagedChecked`, `untriagedFound`,
`untriagedTriaged`, `untriagedSkipped`, `untriagedOrderChanged`,
`untriagedBumps`, `untriagedRecordPath`, `untriagedNote`). Also: a
null or absent run now yields a failed report, never a throw.

### Changed

**Tiered test runner with resume
([BRA-137](https://linear.app/brandf/issue/BRA-137/long-runsh-suite-runs-keep-getting-sigterm-killed-mid-flight)).**
`./run.sh` is now tier 1 by default (16 sections, measured 223–228 s)
instead of the full ~30 min suite: targeted tests for what changed
plus a sampled quick tier. `--tier 2` runs broader integration and
more e2e; `--full` / `--tier 3` runs everything including the bench.
A run survives being killed: each section writes a completion marker,
and re-invoking resumes the uncompleted tail (a kill costs the tail,
not the whole run). A tree-fingerprint guard refuses a resume across
a tree change. Per-attempt logs are written under a per-run resume
directory, and the PASS line names the tier and what was skipped, so
a tier-1 PASS can never read as a full PASS. Full suite, verified
both paths: 2678 OK, 94–95 ^PASS, bench ALL GREEN on 53 metrics.
See the usage skill (§10) for the tier table and the targeted-test
rules. No workflow change is needed; run `./run.sh --list` to see the
section inventory.

**Mock exec results are now marked as canned
([BRA-120](https://linear.app/brandf/issue/BRA-120/mock-adapter-silently-fakes-exec-success-warn-loudly-when-an-exec)).**
Under `--adapter mock`, any exec except `cat` (reads for real) and
`echo hi` still returns the canned `{stdout: "", exitCode: 0}` — but
now it logs `[mock] CANNED EXEC: command "..." was NOT run ...`
naming the command, and the journal marks the trap's dispatched and
result events `canned: true`, so a mock run can no longer pass
vacuously without saying so. Queued exec answers are delivered
as-is, unmarked. The mock still never runs a command.

**The tick agent ignores events for runs that aren't here
([BRA-133](https://linear.app/brandf/issue/BRA-133/tick-agent-receives-events-for-runs-that-do-not-exist-in-the)).**
A foreign host posting to the worker server could wake the tick
loop with events for runs that don't exist in the production
state dir. `ingestEvent` now runs the same run-existence check
deliver-result already does (queue entry, registry entry, or
journal) and a foreign runId gets the same 404 — the poster is
fire-and-forget, so the 404 can't break it, and it is the
diagnosable signal. One shared check, so the two sites cannot
drift.

**Briefing htmlPath now names the week file that exists
([BRA-123](https://linear.app/brandf/issue/BRA-123/daily-ai-briefing-returned-htmlpath-does-not-match-the-week-file-the)).**
The workflow returned `ai-briefings-week-<edition date>.html`, but
the builder names the weekly page by the Monday of the edition's
week — so for a Tuesday edition the returned path pointed at a file
that does not exist. The workflow now computes the week Monday
itself (UTC, so local time can't shift the weekday) and the print
and the returned path share one value, so they cannot disagree.

**Failed plan phases now show the command's stdout
([BRA-122](https://linear.app/brandf/issue/BRA-122/plan-driven-work-failed-command-phase-hides-stdout-only-stderr-is)).**
A command phase that failed used to report only its stderr, so a
command that explains its failure on stdout left no trace of why it
failed. The phase-failure error (and the commit step's) now carries
the stdout tail (last 2 KB, `...` when truncated) alongside the
stderr head, each labeled. The full streams were already in the run's
journal as the exec trap's events.

**Traps inside native-builtin callbacks are refused at extraction time
([BRA-129](https://linear.app/brandf/issue/BRA-129/traps-cant-suspend-inside-native-builtin-callbacks)).**
A trap called inside `Array.map`, `forEach`, `filter`, and twelve other
native-builtin callbacks used to fail mid-run with `TypeError: this call
cannot be suspended`, because the callback runs from C and dquickts
cannot suspend from it. The extractor now refuses the workflow at
first run, naming the callback and the fix (use a plain `for` loop or a
direct call instead). A thunk merely created inside a callback and
invoked later by `all()` still runs. Supporting suspension from inside
a native callback would need snapshot-format changes and is an engine
redesign, not a fix — this refusal is the behavior.

**Bundle validator no longer refuses import/export inside strings
([BRA-118](https://linear.app/brandf/issue/BRA-118/bundle-validator-false-positives-on-importexport-inside-string)).**
The check that refuses a bundle the C host would eval as a module
used to test the bundle text with line regexes, so a workflow
embedding a script, code sample, or doc text with `import` or
`export` at a line start was un-runnable. The check is now a real
parse (`Bun.Transpiler.scan`): only static import statements and
any exports refuse, with the refusal message unchanged. Dynamic
`import()` and `import.meta` were never refused and still aren't;
an unscannable bundle is refused loudly, never run.

**Driver bundle cache
([BRA-94](https://linear.app/brandf/issue/BRA-94/cache-the-driver-bundle-by-frozenhash-instead-of-rebuilding-per-run)).**
Bundles are cached on disk under `stateDir/bundles/<key>/`, keyed by
the frozen hash PLUS the input JSON baked into the driver PLUS the
engine and bundler versions (`bra94-v1`). `bundle_ms` 5.59 → 0.09 ms
(−98%); warm trivial end-to-end 62.7 → 52.5 ms. A driver with no key
(live-path or hand-written) is never cached and builds every time.
No action needed.

**Lazy journal loading
([BRA-98](https://linear.app/brandf/issue/BRA-98/host-eagerly-loads-all-journals-into-ram-at-construction-load-lazily)).**
Construction with a 1M-event journal: 374 ms → 6.5 ms (58×); +143 MB
RSS → +0.5 MB. First access to a run still pays the parse (~290 ms).
See also Breaking changes, above, for the `queue list` behavior
change.

**`notifyEvent` without curl
([BRA-96](https://linear.app/brandf/issue/BRA-96/notifyevent-spawns-a-curl-per-event-105ms)).**
Event notification is now a fire-and-forget in-process fetch instead
of a curl spawn per event. `notify_ms` 13.35 → 0.04 ms (−99.7%).
Same endpoint, payload, and 2 s bound; the submit CLI flushes
in-flight notifications before exiting, so delivery is preserved.

**Blob recipe audit
([BRA-95](https://linear.app/brandf/issue/BRA-95/blob-recipe-audit-which-of-the-3x-sha256-hashes-is-redundant)).**
The G4 blob copy now hashes the source once and reuses it in both
integrity checks (both checks stay — each is load-bearing for a
different half). ~0.85 ms saved per 500 KB copy. No behavior change.

**Parked runs now resume across AgentTS-only upgrades
([BRA-132](https://linear.app/brandf/issue/BRA-132/assertengineversion-refuses-resume-on-any-durabletsc-change-even-when)).**
The resume gate used to compare the full engine version
(`dquickts-<pin>+durablets-<hash>`), so any change to durablets.c —
even a logic-only bug fix that leaves the snapshot format untouched
— refused every parked run. It now compares the snapshot format
identity: the build signature read from the snapshot blob's header,
the dquickts pin, and the ordered host native names. A release that
changed only durablets.c logic resumes parked runs; a dquickts pin
change, a native add, or a native rename still refuses loudly with
an `engine-version-mismatch` journal event and the blob left on
disk. The full engine version is still recorded on every run for
provenance. Two limits to know: runs recorded before this change
carry no format identity, so they are gated on the blob-header
signature plus the recorded pin (a native rename in that window is
not caught); and durablets.c logic itself is not in the identity —
resuming under a native-behavior fix means the run continues under
the fixed behavior.

### Fixed

**Large trap results now deliver instead of failing the spawn
([BRA-171](https://linear.app/brandf/issue/BRA-171/engine-cannot-deliver-an-exec-trap-result-larger-than-128kb-e2big-on-resume)).**
A trap result whose JSON exceeded ~128KB failed the resume spawn with
`E2BIG: argument list too long`, so the run could not be resumed — the
bench section's result (~230KB from 217,671 bytes of stdout) was
undeliverable this way, which blocked a green tier-3 run through the
workflow driver. Results at or above 64KB now travel through a
scratch file (`agentts-file:<path>` on argv) that the C host reads;
small results still go inline, and the file is unlinked after the
resume. A missing or unreadable file fails loudly (named on stderr,
lifecycle `failed`) instead of resuming with a wrong result.
Migration: none — the same workflows now complete.

**Large job inputs now run instead of failing the spawn
([BRA-179](https://linear.app/brandf/issue/BRA-179/direct-adapter-cannot-spawn-a-worker-for-a-job-whose-input-exceeds)).**
A job whose input JSON exceeded ~128KB failed the worker spawn with
`E2BIG: argument list too long`, so the job could not run at all —
the first rubricReview run hit this with two full-page reference
examples (74KB + 71KB). Inputs at or above 64KB now travel through
a scratch file (`agentts-file:<path>` on argv) that the worker
script reads; small inputs still go inline, and the file is unlinked
after the spawn. The same cap applied at the two other sites on the
job-input path: the pool worker-loop's spawn and the muse adapter's
sync curl `--data` (large bodies now travel as `--data-binary
@<file>`). A missing or unreadable file fails loudly (named on
stderr) instead of running with an empty input.
Migration: none — the same workflows now run.

### Known limitations (not yet fixed)

**Traps cannot suspend inside native-builtin callbacks
([BRA-129](https://linear.app/brandf/issue/BRA-129/traps-cannot-suspend-from-inside-a-native-builtin-callback-arraymap)).**
A trap called from inside `Array.map` — and presumably `forEach` /
`filter` / `reduce` and any other C-implemented builtin that invokes
a JS callback — throws `TypeError: this call cannot be suspended`.
The workflow-side workaround is in-tree (`resolveReferences` uses a
plain `for` loop); the engine/extractor fix is still open.
Migration for workflow authors: use a plain `for` loop when the
callback calls a trap.

**Briefing parity not reached
([BRA-124](https://linear.app/brandf/issue/BRA-124/briefing-discovery-keyword-topic-scoring-misses-consequential-papers),
[BRA-111](https://linear.app/brandf/issue/BRA-111/briefing-live-cutover-run-daily-ai-briefing-in-parallel-on-the)).**
The Nov 18 trial vs the cron edition: 0/14 overlap. Keyword topic
scoring measures topic coverage; consequence is not visible to it,
so parity needs a semantic consequence signal — a design decision,
not a keyword tweak. The live briefing stays on the cron until
parity is shown and Brandon decides the switch. (Significance topic
+ arXiv API query fix kept; abstract enrichment reverted.)

**Journal growth is unbounded ([BRA-97](https://linear.app/brandf/issue/BRA-97/long-running-workflows-journal-grows-unboundedly-per-trap-no-retention)).**
No retention, compaction, or rotation exists yet. The monitor and
the measured design are in place; the policy decision is pending.

## r0 (MVP) — 2026-11-17

Public release: the repo flipped public under the MIT license
([BRA-91](https://linear.app/brandf/issue/BRA-91/mvp-release-license-public-repo-release-checklist)),
17/17 MVP blockers done. Suite at release: 1745 OK, bench gate
ALL GREEN on 43 metrics.

**What shipped.** The three layers (DurableTS core in C, AgentTS
host in TypeScript, one adapter per environment); a workflow is an
ordinary TypeScript function — one JSON-capable input in, one
JSON-capable output out. The first-run gate (type-check with pinned
TypeScript 5.9.3, JSON Schema extraction from trap contracts, M2
checker). Seven trap types — `job`, `exec`, `gate`, `sleep`, `cron`,
`decide`, `run` — plus the `all` / `any` / `race` combinators with
fail-fast and cancellation. Freeze by content hash
([BRA-71](https://linear.app/brandf/issue/BRA-71/g9-g10-run-integrity-across-time-frozen-workflow-copy-and-snapshot)):
a run executes and validates against the frozen copy, never the live
file; snapshots are same-engine-only. The worker pool (get-job /
complete-job loop, leases, heartbeats, idempotent re-queue) and the
queue + tick driver. Incremental snapshots
([BRA-90](https://linear.app/brandf/issue/BRA-90/investigate-incremental-snapshots-js-snapshot-basedelta-for-large-heap)):
a delta chain with periodic keyframes, cutting bytes written per
suspension. Sub-workflows as child runs
([BRA-105](https://linear.app/brandf/issue/BRA-105/sub-workflows-as-child-runs-agentts-runcall-on-top-of-trap-bra-52-q2)):
`run` / `call` on top of trap, own runId and journal per child. The
workflow library ([BRA-52](https://linear.app/brandf/issue/BRA-52/workflow-library)):
JudgeFixLoop, improve-loop, presentations
([BRA-109](https://linear.app/brandf/issue/BRA-109/presentations-library-workflow-bra-52-q1-google-slides-judgefixloop)),
decisionCascade, plus the daily-briefing and bug-fix dogfood
workflows. Inline one-shot workflows
([BRA-112](https://linear.app/brandf/issue/BRA-112/inline-one-shot-workflows-agentts-run-reads-the-workflow-from-stdin)):
`agentts run -` reads the workflow from stdin, materialized
content-addressed under `.agentts-scratch/inline/` in the cwd.
The robustness wave: atomic queue writes, torn-entry recovery,
corrupt-journal quarantine, journal check before re-dispatch. The
bench harness with a regression gate and a tighten-only ratchet.

**Honest limits at release.** No versioned release, no published
package, no hosted service. No long-lived C-host daemon: the host
spawns the C binary once per run-slice. No general reasoning in the
`decide` trap: the in-engine decision model is a narrow,
deterministic parser of the question text — a full agent is a `job`
trap, not a `decide` trap.
