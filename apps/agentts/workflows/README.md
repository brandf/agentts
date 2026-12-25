# Workflow library — canonical inventory

The library of reusable workflow code for AgentTS (Linear
[BRA-52](https://linear.app/brandf/issue/BRA-52/workflow-library):
"Workflow library"). This file is the canonical inventory: every
library entry, its file, its input/output contract, when to use it,
how it is versioned, and its current state. The usage skill
(`docs/skills/agentts-usage.md` §7) is the how-to for these entries;
it points here and does not duplicate this inventory.

**The one pattern they all share:** the library owns the loop
logic and its trap calls; the concrete workflow calls the
library function with explicit type arguments, and the extractor
specializes the library's generic trap contracts per
instantiation (BRA-106), so a generic library workflow calls
traps directly like any concrete workflow. A workflow is a
function with a trap-like signature — ONE JSON-capable input in,
ONE JSON-capable output out — and its default export IS the
workflow.

**What counts as a library entry.** A reusable control-flow
building block (a loop, a whole workflow) that a coordinator
composes from rather than writing from scratch. One-off test
workflows under `tests/workflows/` are not entries — except where
one is the runnable consumer that gates a library entry (noted
below). Support files (worker scripts, data, prep scripts) are
listed in §5 for completeness; they are not library entries, but
they are half of each entry's implementation, so the inventory
names them.

**Layout.** `workflows/` has two subdirs. `library/` is the
standard library: reusable, supported control flow (the generic
loop, the improve-loop, the hello quickstart, and the worker
process they run through). `dogfood/` is real consumers proving
the engine: the daily briefing and the one-off bug-fix workflow
plus their worker/helper scripts. Dogfood entries are listed in
§1 because the conformance check covers them too, not because
they are reusable — they are concrete one-off consumers, not
building blocks.

**Conformance.** `tests/test-bra52.ts` (wired into `run.sh`)
parses the tables in §1 and §4 and checks every row: the file
exists, the entry symbol is in it, every runnable entry passes
the first-run gate (`agentts check`), and every jobspec a workflow
uses is served by its worker. If you add, rename, or remove a
library entry, update the tables here or the suite goes red.
(Keep the table format exactly as it is — the parser reads
backticked file paths and the `Gate` column.)

## 1. The entries

| Name | File | Kind | Entry symbol | Gate |
|---|---|---|---|---|
| JudgeFixLoop | `library/judge-fix-loop.ts` | library | `judgeFixLoop` | via `tests/workflows/workflow-judge-fix-loop.ts` |
| diagnosis | `library/diagnosis.ts` | library | `diagnosePhaseReview` | via `workflows/library/phase-review.ts` |
| improve-loop | `library/improve-loop.ts` | workflow | `improveLoop` | check |
| presentations | `library/presentations.ts` | workflow | `presentations` | check |
| plan-driven-work | `library/plan-driven-work.ts` | workflow | `planDrivenWork` | check |
| phase-review | `library/phase-review.ts` | workflow | `phaseReview` | check |
| rubric-review | `library/rubric-review.ts` | workflow | `rubricReview` | check |
| run-tests | `library/run-tests.ts` | workflow | `runTests` | check |
| verify-fix | `library/verify-fix.ts` | workflow | `verifyFix` | check |
| merge | `library/merge.ts` | workflow | `mergeCopy` | check |
| message-check | `library/message-check.ts` | workflow | `checkMessages` | check |
| triage | `library/triage.ts` | workflow | `triageBacklog` | check |
| breakdown | `library/breakdown.ts` | workflow | `breakdownIssue` | check |
| dependency-mapping | `library/dependency-mapping.ts` | workflow | `mapDependencies` | check |
| daily-feed | `library/daily-feed.ts` | workflow | `publishDailyFeed` | check |
| scheduler | `library/scheduler.ts` | workflow | `reassignRun` | check |
| worker-lifecycle | `library/worker-lifecycle.ts` | workflow | `manageWorkers` | check |
| dispatch | `library/dispatch.ts` | workflow | `dispatchTasks` | check |
| gc | `library/gc.ts` | workflow | `collectRuns` | check |
| lead-loop | `library/lead-loop.ts` | workflow | `leadLoop` | check |
| daily-brief | `library/daily-brief.ts` | workflow | `dailyBrief` | check |
| land-queue | `library/land-queue.ts` | workflow | `landQueue` | check |
| rebase | `library/rebase.ts` | workflow | `rebaseCopy` | check |
| test-batching | `library/test-batching.ts` | workflow | `batchTests` | check |
| throughput-report | `library/throughput-report.ts` | workflow | `throughputReport` | check |
| bottleneck-detect | `library/bottleneck-detect.ts` | workflow | `detectBottleneck` | check |
| server-restart | `library/server-restart.ts` | workflow | `restartServer` | check |
| vm-recovery | `library/vm-recovery.ts` | workflow | `recoverVmReplacement` | check |
| push | `library/push.ts` | workflow | `pushToDev` | check |
| dual-report | `library/dual-report.ts` | workflow | `dualReportVerdict` | check |
| daily-ai-briefing | `dogfood/daily-ai-briefing.ts` | workflow | `dailyAiBriefing` | check |
| workflow-bugfix-bra54 | `dogfood/workflow-bugfix-bra54.ts` | workflow | `bugfixBra54` | check |
| decisionCascade | `../src/agentts.ts` | helper | `decisionCascade` | via `tests/workflows/workflow-bra47-cascade.ts` |
| matrix | `../src/agentts.ts` | helper | `matrix` | via `tests/workflows/workflow-matrix.ts` |
| hello | `library/hello.ts` | workflow | `hello` | check |

Kinds: `library` = a generic function a workflow imports and
calls (no default export, not runnable on its own); `workflow` =
a runnable workflow (default export, ONE input in / ONE output
out); `helper` = workflow-side code in the agentts module that
synthesizes trap sites (not a file under `workflows/`).

Gate: `check` means the entry itself passes `agentts check`
(first-run gate + extraction + M2 checker — verified
2026-11-16, TypeScript 5.9.3, checker bra29.3). `via <file>`
means the entry has no default export so the gate cannot run on
it directly; it is gated through the named consumer, whose
extraction walks the entry's transitive imports.

### 1.1 `library/judge-fix-loop.ts` — JudgeFixLoop (generic loop, BRA-44)

**What it does.** Sends work item `X` + rubric `R` to 3
independent judge agents in parallel (the `all` combinator,
collect-all: a failed judge is an outcome, not a loop failure),
reduces the verdicts into an aggregate score, decides whether
to change `X` (a `decide` trap), loops; every 3 loops considers
whether `R` itself needs updating; if `R` improves, at least 2
more loops must pass before convergence can be declared.

**Contract.**

- Input: `judgeFixLoop<X, R extends { threshold: number
  }>(initial: X, rubric: R, maxLoops: number)` — the caller
  supplies explicit type arguments (`judgeFixLoop<WorkItem,
  Rubric>(...)`); the loop calls `job`/`decide` directly with
  contracts parameterized by X and R: `JudgeInput<X, R> →
  JudgeVerdict` (spec `judge`, 3 in parallel), `AggregateInput →
  AggregateScore` (spec `aggregate`), `FixInput<X, R> → X`
  (spec `fix`), `RubricUpdateInput<R> → R` (spec
  `rubric-update`), and `LoopDecision` for all three `decide`
  calls. The threshold the loop's questions and aggregate input
  carry comes from the rubric itself (`rub.threshold`), which is
  why R is constrained to `{ threshold: number }`. The extractor
  specializes those contracts per call site (BRA-106): at each
  `judgeFixLoop<X, R>` call it reads the concrete type arguments
  and re-resolves the loop's inner trap sites under them. The
  item and rubric types must be exported from the caller's file —
  the specialization alias imports them by name. An inferred
  call (no explicit type arguments) or a never-called generic
  library fails extraction loudly.
- Output: `JudgeFixLoopResult<X, R>` — `{ item, rubric, loops,
  converged, lastAggregate }`.
- Shared shapes (defined here, imported by consumers):
  `JudgeVerdict { score, label, notes, scores?,
  guidedAnswers?, openFeedback? }`, `AggregateScore {
  approved, failed, meanScore, summary, openFeedbackThemes?
  }`, `LoopDecision {
  choice, confidence }` — ONE decide-result type per workflow,
  by the extractor's one-key-one-contract rule. The optional
  verdict fields carry rubric-review's per-criterion scores
  and open-ended feedback (see §1.9); the result also carries
  `lastVerdicts: JudgeVerdict[]` — the final round's verdicts,
  so the full open-ended feedback escapes the loop into the
  run result.

**When to use it.** Any item that improves by critique-and-
revise against a stable rubric: a draft, a fix, a plan. Use it
when the quality bar can be stated as a rubric with a numeric
threshold and the fix step can actually address the judges'
findings. Prefer `improve-loop` (§1.2) when the item is a
document-like artifact, the rubric varies per run, and you want
a bounded loop with a change report as the deliverable.

**Convergence rule (settled).** A `decide` each loop asks
whether the run has converged; the answer only counts once at
least 2 loops have passed since the last rubric improvement
(`loopsSinceRubricChange >= 2`). A rubric update resets the
counter to 0.

**State.** In use — called by §1.3, §1.4, §1.6, and §1.9, and by the test
consumer `tests/workflows/workflow-judge-fix-loop.ts`.
Tested: the test consumer runs mock (5 loops, converged, mean
0.85, rubric gained `"concrete example"` at loop 3) and direct;
the host suite and the swap test exercise it. Not itself
runnable — it has no default export by design (the trap calls
live in the loop itself, specialized per call site — BRA-106).

### 1.2 `library/improve-loop.ts` — improve-loop (standard-library workflow)

**What it does.** Takes a work item (almost anything: a
document, a presentation, a pull request) and a rubric (inline,
or a `{ file }` reference to a rubric JSON file, read with an
`exec` `cat` trap and parsed as JSON — a malformed file fails
loudly rather than judging against a rubric that is not there),
and runs an improvement loop: two parallel judges critique the
item against the rubric and return a scorecard each; a job
aggregates, de-duplicates and filters the two scorecards; a
**job** decides if/what fixes are needed; if fixes are needed
they are applied before looping back. At most **three** rounds;
then the workflow completes with the improved item plus a change
report.

**Contract.**

- Input: `ImproveLoopInput { workItem: WorkItem, rubric:
  RubricInput, outDir?: string }` — `WorkItem { kind,
  description, content, ref? }`; `Rubric { criteria:
  RubricCriterion[], threshold }`; `RubricInput = Rubric |
  { file: string }`.
- Output: `ImproveLoopResult { item: WorkItem, report:
  ChangeReport, improvedPath, reportPath }` — `ChangeReport {
  rounds, converged, changes, outstanding, finalMeanScore,
  summary }`. The improved item and the report are also written
  as files (default `.agentts-scratch/improve-loop-out/`).
- Entry: `export default function improveLoop(input:
  ImproveLoopInput): ImproveLoopResult`. The loop logic lives in
  `improveLoopCore(input, steps)` (generic core, trap-calling
  steps injected as callbacks) so tests can drive it with fake
  steps without the engine. That callback seam is deliberate
  here — a test seam for the core — and is NOT the JudgeFixLoop
  shape: JudgeFixLoop used injected callbacks before BRA-106
  and now calls its traps directly.
- Trap contracts (concrete, named types at every call site):
  `improve-judge` (`JudgeInput → Scorecard`), `improve-
  aggregate` (`AggregateInput → AggregatedFeedback`), `improve-
  decide` (`DecideInput → FixDecision`), `improve-fix`
  (`FixInput → FixApplication`), `improve-write` (`WriteInput →
  WriteResult`).

**When to use it.** Improving a concrete artifact against a
per-run rubric, when you want a bounded loop (3 rounds max) and
a change report as the deliverable. Note the deliberate
difference from JudgeFixLoop: the fix-or-stop step is a `job`
(`improve-decide`), not a `decide` — because it needs judgment
over findings, and the rubric threshold is advisory (the decide
job drives fix-or-stop from the findings, not the threshold).

**v1 limits, stated plainly.** The v0 judge/fix workers are
deterministic keyword/coverage workers (see §4), not LLM
judgment — the fix appends addressing sentences rather than
rewriting prose. A criterion the fix cannot address by
appending (notably `"concise"`: appending makes text longer)
stays outstanding and the loop hits the 3-round cap honestly
instead of pretending to improve.

**State.** Tested, no live production consumer yet.
`tests/test-improve-loop.ts` runs it under the mock adapter
(converging fixture: 2 rounds, converged, 3 changes, final mean
score 1.0) and the direct adapter (real worker processes), plus
the core with fake steps; `library/improve-loop.INTEGRATION-TEST.md`
documents the real-engine end-to-end run. Gate: `CHECK OK`
(6 trap sites), verified 2026-11-16.

### 1.3 `dogfood/daily-ai-briefing.ts` — the daily AI research briefing (BRA-55)

**What it does.** A real edition end to end through the real
engine: arXiv discovery (reads arxiv.org/list past-week pages —
the API 429s on the shared egress IP), an LLM consequence-judge
pass over the discovery pool (step 2b, BRA-124 — each pool paper's
abstract is scored 0–10 for consequence per
`plugins/muse/jobspecs/briefing-judge-consequence.md`, the pool is
re-ranked consequence-led and cut to the candidate count; a run
with no judge pass dies loudly at the judge step — see the
production path below), parallel full-text reads (`all`), dedupe
against a copy of the seen list, computed prior-work relations, a
deterministic must-read selection (top of the consequence-led
ranking, BRA-130), rendered markdown + meta.json, a JudgeFixLoop
structural polish over the draft, and the weekly HTML page via the
existing builder — all into scratch.

**Morning-report rubric (v0.2).** Step 0 reads
`workflows/rubrics/morning-report-rubric.md` (the reviewed rubric,
v0.2 — see §1.9) with `resolveTextBlob` and passes the text to the
read and render job inputs, so the rubric reaches the draft and read
steps before drafting (meta-rubric criterion 9). The v0
deterministic workers cannot act on prose yet, so in v0 this is
contractual — the text is in the inputs so a real drafter reads it.
Step 7 keeps the five-word structural rubric: the v0 judge checks
the first word of each criterion string and cannot read a text
rubric (question-derived criteria would false-negative and the fix
would append "(revised N)." to the published edition). Edits to the
rubric file take effect the next morning with no code change; a
missing or empty file fails the run loudly at step 0.

**Contract.**

- Input: `BriefingInput { editionDate, dateLabel, scratchDir,
  windowDays, readCount, selectCount, venvPython, mock }`.
- Output: `BriefingResult { editionDate, mustReadId,
  selectedIds, markdownPath, metaPath, htmlPath, indexPath,
  paperCount, polishLoops, polishConverged }`.
- Entry: `export default function dailyAiBriefing(input:
  BriefingInput): BriefingResult`.
- Trap contracts are local interfaces in the file
  (`DiscoveryInput/Result`, `ReadInput`/`PaperRead`,
  `RelateInput/Result`, `RenderInput/Result`, `WriteInput/
  Result`); the JudgeFixLoop polish reuses §1.1 with
  `WorkItem { text, goal }` / `Rubric { criteria: string[],
  threshold }` and the `judge` / `aggregate` / `fix` /
  `rubric-update` specs.

**When to use it.** As the worked example of a full
production-style workflow: fan-out reads, computed ranking, a
deterministic must-read pick — the top of the consequence-led
ranking (BRA-130: the decide trap that used to ratify the leader
was removed — the v0 decision model cannot judge consequence, so
the trap was a fake step; the ranking IS the decision), and
library reuse (JudgeFixLoop as a structural check, not a semantic
judge — its fix step can only append revision markers). No `gate`:
no step here needs a human decision.

**State.** Proof run only, not the live briefing. The edition
it produces is dated 2026-11-16 and marked TEST in its scope
note; every output lands under
`.agentts-scratch/briefing-test-2026-11-16`. The live daily
briefing is still the 06:15 cron, not this workflow. Run:
`bun src/cli.ts run workflows/dogfood/daily-ai-briefing.ts --adapter
briefing --input-file <input.json> --state-dir <scratch> --wait`
(mock mode is the briefing adapter's
`AGENTTS_BRIEFING_MOCK=1`; the workflow's `input.mock` only
marks the edition TEST). A sample input lives at
`tests/fixtures/briefing-input.json` (the 2026-11-16 TEST
edition's shape; `venvPython` is machine-specific — point it at
a venv with the `markdown` module). Gate: `CHECK OK` (11 trap
sites), verified 2026-11-16.

**Production path (BRA-111).** The cutover runs the workflow
with `--adapter direct --workers-config
workflows/dogfood/briefing-workers.json` (checked-in; all five
briefing specs map to `briefing-worker.ts`, paths relative to
`apps/agentts` — run the CLI and the server from there),
driven through the queue by the tick loop and delivered to the
outbox. The server driver honors the config (`worker serve
--workers-config` / `AGENTTS_WORKERS_CONFIG`, read fresh per
drive); before BRA-111 it built a plain DirectAdapter per
request and a briefing run lost its workers at the queue drive.
`tests/test-bra111.ts` proves the mechanism; the Nov 18 trial
ran the real day's inputs on a scratch server and is compared
against the cron's Nov 18 edition in `~/workspace/bra111-comparison.md`.
The live briefing stays on the cron until parity is shown and
Brandon decides the switch.

**The judge pass is a required step of the production path — a
bare run does not judge.** Under the direct adapter the judge
handler (`workflows/dogfood/briefing-worker.ts`) only carries
recorded LLM verdicts: it has no LLM, and it fails loudly rather
than falling back to keyword scores (a keyword fallback would be
stem-coverage, not judgment). A run with no `judgmentsPath` dies
at step 2b with "no LLM judge available under the direct adapter
— pass judgments (recorded LLM verdicts) or judgmentsPath, or run
through the worker pool". The production path is therefore three
steps, in order: (1) **Probe** — run the workflow with no
`judgmentsPath`; it does prep + discovery, then fails loudly at
the judge step as designed. Extract the pool (discovery
candidates + the abstract-pass supplement) from the run journal's
`briefing-discover` trap-result and write `pool.json`. (2)
**Judge** — an LLM reads each pool paper's abstract and scores
consequence 0–10 per
`plugins/muse/jobspecs/briefing-judge-consequence.md`, writing
`verdicts.json` (`{"scores": [{id, consequence, reasons,
evidence}]}`) with exactly one verdict per pool paper. The same
judging can be done in-engine by submitting the single-job probe
workflow `tests/workflows/workflow-bra124-pooljudge.ts` under
`--adapter muse`, where a pool worker judges live (proven by the
BRA-124 pool-judge probe). Never pass fixture verdicts to a real
run. (3) **Run** — run the workflow again with `judgmentsPath`
in the input (absolute path to `verdicts.json`); the judge step
carries the recorded verdicts and the edition completes.
`tests/test-bra124.ts` proves the handler (loud failure with no
verdicts, recorded verdicts carried, incomplete coverage fails
loudly); the probe → judge → run trial in
`~/workspace/bra111-judge-path-trial/` proves the documented path
end to end.

### 1.4 `dogfood/workflow-bugfix-bra54.ts` — the bug-fix workflow (BRA-54)

**What it does.** Fixes a real bug end to end through the real
engine: reproduce → diagnose → fix → judge the fix
(JudgeFixLoop) → test (full staged `run.sh`) → verify (CLI mock
path converges). Steps are `job` traps (specs `bugfix-*`)
served by `workflows/dogfood/bugfix-worker.ts` — a real worker process
with fs + exec access under the direct adapter, and the same
code in-process with `simulate: true` under the mock adapter
(simulated results always carry `simulated: true`).

**Contract.**

- Input: `BugfixInput { repoRoot, workflow, targetFile }`.
- Output: `BugfixResult { status, reproduced,
  reproduceSimulated, fixApplied, fixSimulated, jflLoops,
  jflConverged, jflMean, suitePassed, suiteSimulated,
  cliConverged, cliLoops, cliMean, verifySimulated }` —
  `status` is one of `fixed`, `failed-reproduce`,
  `failed-diagnose`, `failed-fix`, `failed-test`,
  `failed-verify`, `already-fixed`.
- Entry: `export default function bugfixBra54(input:
  BugfixInput): BugfixResult`.
- Trap contracts are local interfaces in the file
  (`ReproduceInput/Result`, `DiagnoseInput/Result`,
  `FixInput/Result`, `TestInput/Result`, `VerifyInput/Result`);
  the JudgeFixLoop step reuses §1.1 with `FixItem { text, goal
  }` / `FixRubric { criteria: string[], threshold }`.

**When to use it.** As the template for a fix-a-bug workflow,
and as the worked example of two design points: (1) the JFL
judging step is **advisory, not a gate** — when BRA-54 was live
it looped 6 times unconverged under `--adapter mock` (the mock
adapter's canned decide was the very bug being fixed) and
converged at loop 1 under `--adapter direct` via the local
decision model; today the reproduce step reports
`already-fixed` and the run ends before the loop (verified
2026-11-17: mock run, status `already-fixed`, `jflLoops: 0`).
Acceptance comes from the test and verify job results, not from
the JFL outcome. (2) Job traps, not exec traps, for multi-step
work — each step is multi-step work a single exec cannot do,
and job traps let the mock adapter simulate deterministically
for fast iteration. No runtime `gate` trap: the fix is the
issue's prescribed option, and human review is post-hoc (the
coordinator verifies and closes the issue after the run), not
in-loop. The first-run type-check gate still runs.

**State.** One-shot, completed — it fixed BRA-54 (the CLI mock
path now wires the local decision model in). Retained as the
bug-fix template, not as a recurring workflow. The target is the
staged repo; the workers build runnable scratch copies for the
CLI/suite runs, so no run output lands in the staged tree.
Gate: `CHECK OK` (10 trap sites), verified 2026-11-16.

### 1.5 `decisionCascade` — the decision helper (BRA-47)

**What it does.** Runs one decision spec — question, options,
optional context, optional exec command — through the tiers
cheap to expensive (exec → decide → job → gate), with the SAME
inputs at every tier, stopping at the first tier at or above its
threshold. It escalates on low confidence, abstention, or error,
and ultimately to a human. It is ordinary workflow-side code
built on the trap wrappers — NOT a core builtin or trap — so it
is testable with the mock plugin, and the plugin journals every
attempt, so the escalation path is visible audit evidence.

**Contract.**

- Input: `DecisionSpec { question, options, context?,
  exec?, threshold?, thresholds? }` (`src/agentts.ts`).
- Output: `Decision` — the deciding tier AND the full attempt
  history (one entry per tier evaluated, in order, up to and
  including the deciding tier; a tier with no exec command is
  recorded `"skipped"`).
- Entry: `decisionCascade(spec: DecisionSpec): Decision`,
  imported from `../src/agentts` (the agentts module, not a
  file under `workflows/`).
- Rules that matter: there is NO default threshold anywhere — a
  tier with no threshold in the spec fails loudly before any
  trap fires. The job tier always uses the `"decision"` jobspec
  (a string literal — the extractor requires a literal spec).
  The gate tier returns confidence 1.0 and accepts the human's
  answer verbatim even when it is not one of the options. A
  workflow that calls `decisionCascade` AND a direct
  `decide<Other>` (or a direct `job<"decision">` with different
  types) hits the one-key-one-contract extraction conflict —
  keep direct decide/job calls in a cascade workflow on the
  cascade's types (`DecideTierResult` / `DecisionJobInput` /
  `DecisionJobResult`).

**When to use it.** When a workflow step is a decision that
should be answered as cheaply as possible but escalated as far
as necessary — a computed answer first, a cheap model second,
an agent session third, a human last — with the whole
escalation path in the journal as audit evidence.

**State.** Tested (`tests/test-bra47.ts`: full attempt history,
per-tier thresholds, exec → decide → job → gate), but **no
library workflow uses it yet** — the only caller in the tree
is the test workflow `tests/workflows/workflow-bra47-cascade.ts`.
It is in the library because it is the decided way to make
decisions inside a workflow (BRA-47), not because a workflow
already calls it. Gate: via the test consumer (`CHECK OK`,
verified by the bra47 suite in `run.sh`).

### 1.6 `library/presentations.ts` — presentations (standard-library workflow, BRA-109)

**What it does.** Takes a deck outline (title + slides) and a
presentation rubric (inline, a `{ file }` reference to a rubric
JSON file, or the default rubric), builds the deck as a Google
Slides presentation, runs a JudgeFixLoop review/polish step over
the deck, and renders the final deck to files (deck.json +
deck.md). At most `maxLoops` loops (default 3).

**Contract.**

- Input: `PresentationInput { title, slides: SlideDraft[],
  rubric?: PresentationRubric | { file: string }, outDir?,
  maxLoops? }` — `SlideDraft { title, bullets, notes? }`; the
  rubric is `{ criteria: string[], threshold }` (the JudgeFixLoop
  shape, as in the daily briefing). Omitted rubric means the
  default: criteria `["one-idea", "concise", "concrete",
  "complete"]`, threshold 0.8.
- Output: `PresentationResult { deck, deckId, title, slides,
  deckPath, markdownPath, loops, converged, finalMeanScore }` —
  the final deck is in the result (the form-A return-value
  channel), and the deck files are also written (default
  `.agentts-scratch/presentations-out/`).
- Entry: `export default function presentations(input:
  PresentationInput): PresentationResult`.
- Trap contracts (concrete, named types at every call site):
  `slides-create` (`SlidesCreateInput → Deck`),
  `slides-render` (`SlidesRenderInput → SlidesRenderResult`),
  and the JudgeFixLoop step reuses §1.1 with `Deck` /
  `PresentationRubric` and the `judge` / `aggregate` / `fix` /
  `rubric-update` specs. The rubric-file read is an `exec` `cat`
  trap, as in improve-loop.

**When to use it.** Turning an outline into a reviewed deck:
the outline states the content, the rubric states the quality
bar, the loop polishes the deck against it. Prefer it over raw
JudgeFixLoop when the item is a deck and the deliverable is the
deck files.

**v1 limits, stated plainly.** The Slides steps are job traps
served by the deterministic workers — they do NOT call the live
Google Slides API. `slides-create` computes the deck locally
and returns a deterministic deck id (`deck-<sha256[0:12] of
title + slides>`); a live Slides adapter plugs into the same
two specs later. The v0 judge/fix workers are deterministic
keyword/coverage workers, not LLM judgment — the fix edits the
deck structurally (fills empty slides, shortens long bullets,
adds a concrete bullet, trims over-full slides) rather than
rewriting prose, and a criterion the fix does not know (a custom
rubric criterion outside one-idea / concise / concrete /
complete) stays outstanding and the loop hits the cap honestly
instead of pretending to improve.

**State.** Tested. `tests/test-bra109.ts` runs it under the mock
adapter (converging fixture: 2 loops, converged, final mean
score 0.98; weak fixture missing all four criteria: fixed in 2
loops; stubborn fixture with an unfixable custom criterion: 3
loops, not converged; invalid outline and bad rubric file fail
loudly) and the direct adapter (real worker processes, files
actually written). Gate: `CHECK OK` (trap sites: slides-create,
slides-render, exec, plus the JudgeFixLoop sites specialized to
Deck / PresentationRubric).

### 1.7 `library/plan-driven-work.ts` — plan-driven-work (the plan → review → execute → review template, BRA-117)

**What it does.** The reusable codification of Brandon's own
6-step loop (plan, review, execute, review, commit, push).
Takes a request + a phase outline + a plan rubric, drafts a
plan (`plan-draft` job trap), improves it through a
JudgeFixLoop (max 3 loops, default rubric: covers-request,
sequenced, jobspec, acceptance, review-points, gate-placement;
threshold 0.8), holds at a `gate` trap for the human checkpoint
(options approve / revise / reject; revise = one more
JudgeFixLoop pass then a second gate, max 2 gate rounds), and
only then executes the approved plan — frozen, byte-identical
to the approved one (the frozen-vs-executed check is a
journal read: the plan reconstructed from the journal after
completion equals the result's plan, and no trap executed a
deferred phase). **The gate only holds when the driver passes
`--gates hold` on BOTH the submit (`run`) and the drive
(`queue run`)** — the two commands build separate Hosts, so a
flag passed to only one does nothing (BRA-119). The direct and
muse adapters always hold; under the mock adapter (the default
outside the production state dir) the gate auto-answers "yes"
otherwise, logging `GATE AUTO-ANSWERED` and marking the journal
events `auto: true` — and the plan executes unreviewed.
Execution groups phases into dependency waves
(Kahn's topological sort over `dependsOn`): phases in a wave
run in parallel via `all([...])`, waves serially. Each executed
phase is reviewed by the phase-review child workflow (§1.8)
via the `run` trap (form B), one child run per executed phase.
A review that fails to converge carries a root-cause
diagnosis (BRA-126: work / workflow / rubric, with a reason
and a fix routing per level) in its summary — the template
asks the question every time instead of depending on anyone
remembering to.
Commit/push is a caller-supplied `exec` command, run last.
`executeThrough` bounds the run: phases after it are recorded
deferred, never executed (staged execution).

**Contract.**

- Input: `PlanDrivenWorkInput { request, phases: PhaseOutline[],
  planRubric?, executeThrough?, commit? }` — `PhaseOutline {
  name, kind: "agent" | "command", description, acceptance,
  command?, dependsOn? }`; agent phases carry a jobspec +
  testable acceptance; command phases carry a shell command.
  The rubric is `{ criteria: string[], threshold }` (the
  JudgeFixLoop shape); omitted rubric means the default 6
  criteria, threshold 0.8.
- Output: `PlanDrivenWorkResult { done, plan, planLoops,
  planConverged, planFinalMeanScore, gateRounds, executed:
  PhaseRecord[], deferred: string[], phaseReviews:
  PhaseReviewResult[], committed }` — `PhaseRecord { phase,
  kind, evidence, contentHash, priorSummary }`.
- Entry: `export default function planDrivenWork(input:
  PlanDrivenWorkInput): PlanDrivenWorkResult`.
- Trap contracts: `plan-draft` (`PlanDraftInput → Plan`),
  `plan-phase` (`PhaseExecutionInput → PhaseRecord`), the
  JudgeFixLoop step reuses §1.1 with `Plan` / `PlanRubric`
  and the `judge` / `aggregate` / `fix` / `rubric-update`
  specs, `gate` (options approve / revise / reject),
  `run` (the phase-review child, §1.8), `exec` (command
  phases + the commit command).

**When to use it.** Any multi-step job with a real human
checkpoint in the middle: the plan is the thing reviewed, the
gate is the decision point, execution follows the approved
plan and nothing else. Prefer it over a hand-rolled sequence
when the plan needs review before work starts and each phase
needs review after it runs. Trivial tasks still skip the
template — the loop costs a plan draft, a review loop, a gate,
and a review per phase.

**v1 limits, stated plainly.** The v0 plan-draft sequences
and validates a caller-supplied outline — it does NOT author
phases from prose; the caller states the phases. The v0
plan-phase produces an execution record (validate + content
hash + summary of prior results); real agent execution arrives
with worker agents following the plan-phase jobspec — the
record is honest about what ran, not a claim of agent work.
Phases are job/exec traps only; a phase that is itself a
sub-workflow is not supported in v1. The commit/push leg is a
caller-supplied exec command, not a built-in. The production
deliver half rides on BRA-110 (the template's first real
consumer). A failed phase stops the run loudly with the real
message (BRA-121 fixed the join slice so the failure throw
journals a lifecycle "failed" event instead of crashing it;
the `sleep(0)` workaround is gone). JudgeFixLoop's fix is
append-only per BRA-44: a criterion the fix does not know
(a custom rubric criterion outside the default six) stays
outstanding and the loop hits the cap honestly instead of
pretending to improve.

**State.** Tested. `tests/test-bra117.ts` runs the BRA-110
plan (6 phases: survey-outbox, record-baseline,
summarize-baseline, submit-production-run,
drive-and-verify-delivery, record-delivery;
`executeThrough: "summarize-baseline"`) under the direct
adapter: the run held at the gate, the plan loop converged
in 2 loops at mean 0.98, after the "approve" answer the run
completed with 3 executed / 3 deferred, all 3 phase reviews
converged in 1 loop at 0.98, the commit wrote for real, and
the frozen-vs-executed check passed from the journal (the
approved plan reconstructed after completion equals the
result's plan; exactly 1 exec trap per command phase, exactly
1 plan-phase trap for the agent phase, 0 traps for any
deferred phase; the gate trap precedes the phase reviews
and the commit). The same test covers the mock adapter
(agent-only plan: same 2-loop / 0.98 plan arc; mock phase
reviews score 0.55 then 0.70 on the mock's base-score judges
and hit the 2-loop cap honestly — the mock's generic judges
are stand-ins, not the real worker's containment scoring,
so the direct run is the convergence proof), a stubborn
plan (3 unknown criteria: 3 loops, not converged, 1
rubric-update, plan revised once), 6 invalid inputs that
fail loudly, and a failing phase (`false` command: the run
fails with the phase named and the later wave unexecuted).
Gate: `CHECK OK` (trap sites: plan-draft, plan-phase, exec,
gate, run, sleep, plus the JudgeFixLoop sites specialized to
Plan / PlanRubric).

### 1.8 `library/phase-review.ts` — phase-review (per-phase review child workflow, BRA-117)

**What it does.** One phase's review, as a child workflow
invoked by the template via the `run` trap (form B) — the
child carries its own extraction, so it is a separate library
entry, not a second JudgeFixLoop instantiation inside the
template (two instantiations with different item types in one
workflow would collide on the `job:judge` contract —
one-key-one-contract). Takes the phase's evidence text and its
acceptance criterion, runs a JudgeFixLoop over them (one
criterion: the acceptance itself, threshold 0.8, max 2
loops), and returns the loop outcome. When the review fails
to converge it also diagnoses the root-cause level itself
(BRA-126): work / workflow / rubric, possibly several at
once, via the deterministic `diagnosePhaseReview`
(`library/diagnosis.ts`) — work is the default (a failing
review means the work did not satisfy the acceptance),
workflow fires when the evidence shares no content word with
the acceptance, rubric fires when the criterion as written
cannot be checked (empty, single-word, or stopword-first).
The diagnosis (levels + a reason and a fix routing per
level) rides in the result; a converged review gets no
diagnosis (null). The template carries it into
`PhaseReviewSummary` (§1.7).

**Contract.**

- Input: `PhaseReviewInput { phase, evidence, acceptance }`.
- Output: `PhaseReviewResult { phase, loops, converged,
  finalMeanScore, diagnosis: Diagnosis | null }` — the
  diagnosis (BRA-126) is null on a converged review, otherwise
  `{ levels: ("work" | "workflow" | "rubric")[], reasons:
  string[], fixRouting: string[] }` with the three arrays
  parallel, in the order work, workflow, rubric.
- Entry: `export default function phaseReview(input:
  PhaseReviewInput): PhaseReviewResult`.
- The shared shapes (PhaseEvidence, the rubric) are
  deliberately re-declared in the child, NOT imported from the
  template — importing would pull the template's trap sites
  into the child's extraction.

**When to use it.** Only as the template's per-phase review
step. It is not a general review workflow — for anything
other than a phase's evidence-vs-acceptance check, use
JudgeFixLoop (§1.1) directly.

**State.** Tested through `tests/test-bra117.ts` (3 child
runs in the direct BRA-110 proof, each converging in 1 loop
at 0.98; the mock mirror's reviews hit the cap honestly —
see §1.7) and `tests/test-bra126.ts` (direct: a work-only
failure, a work+workflow failure, a three-level failure
diagnosed as all three, and a converged review with no
diagnosis; mock: the template flow carries the diagnosis
into `PhaseReviewSummary`). Gate: `CHECK OK` (trap sites: the JudgeFixLoop
sites specialized to PhaseEvidence / PhaseReviewRubric).

### 1.9 `library/rubric-review.ts` — rubric-review (the rubric-rubric workflow)

**What it does.** Judges a rubric against the meta-rubric
(`workflows/rubrics/meta-rubric.md` — 14 criteria with 0/5/10
anchors, organized under four perspective headings:
discrimination, clarity, usefulness, robustness) and improves
it through a JudgeFixLoop. The meta-rubric judges the rubric,
not the artifact: would this rubric, applied honestly,
separate good work from bad work, and would it tell the fixer
what to change?

**Contract.**

- Input: `RubricReviewInput { rubric: TextRubricInput,
  threshold?, scope: ScopeDefinition, artifactKind: string,
  referenceExamples: ReferenceExample[], metaRubric?:
  TextRubricInput, maxLoops? }` — `TextRubricInput = string |
  { file: string }` (a text rubric inline or as a file
  reference — the general inline-or-file indirection for
  instruction handoffs; resolved by `resolveTextRubric` in
  §1.1's library, file refs read with an `exec` `cat` trap, a
  missing or empty source failing loudly); `TextRubric {
  text, threshold }` (the threshold stays a separate numeric
  input alongside the text, never parsed out of the prose);
  `ScopeDefinition { inScope, outOfScope, boundaries }`;
  `ReferenceExample { label: "good" | "mediocre", text?,
  file? }` — at least one of each, REQUIRED, validated before
  any judging runs (a rubric cannot be judged in the
  abstract). Omitted `metaRubric` means the checked-in
  `workflows/rubrics/meta-rubric.md` (the path resolves against
  the process cwd — run the CLI from `apps/agentts`); omitted
  `threshold` means 0.8; omitted `maxLoops` means 3.
- Output: `RubricReviewResult { rubric: string, loops,
  converged, finalMeanScore, lastVerdicts: JudgeVerdict[] }`
  — the revised rubric text, the loop outcome, and the final
  round's verdicts: the per-criterion scores and the full
  open-ended feedback, recorded in the run result so a human
  can read them.
- Entry: `export default function rubricReview(input:
  RubricReviewInput): RubricReviewResult`.
- The JudgeFixLoop step reuses §1.1 with `RubricText { text,
  kind: "rubric", scope, artifactKind, references }` /
  `TextRubric` and the `judge` / `aggregate` / `fix` /
  `rubric-update` specs. The judges receive the rubric, the
  scope, the artifact kind, the reference examples, and the
  meta-rubric; each returns scored criteria (0–10,
  interpolated, one-line reason each) PLUS open-ended
  feedback: `scores` (per-criterion number + reason),
  `guidedAnswers` (one per guided question), `openFeedback`
  (free-form). The fix receives the rubric and all verdicts
  INCLUDING all open-ended feedback. The aggregate summarizes
  recurring open-feedback themes (`openFeedbackThemes`)
  alongside the mean score. The five guided open-ended
  questions (asked of every judge, every round): (1) what
  quality dimension does this rubric miss entirely; (2)
  construct a bad artifact that would PASS this rubric — the
  adversarial probe, the strongest discriminator; (3) where
  would two careful judges disagree, and what wording causes
  it; (4) what does this rubric reward that it should not, or
  punish that it should not; (5) free-form.

**When to use it.** Before trusting any rubric: run it
through `rubricReview` with a known-good and a known-mediocre
reference example. The first consumer is the morning report
rubric (trial edition = mediocre reference, recent cron
edition = good reference); the plan template's plan rubric
gets the same treatment when it next changes. The meta-rubric
itself is validated separately — self-test (it must pass its
own definition of good) plus a generalization suite (negative
control: the current five-word briefing rubric, which must
score low; positive control: a strong rubric; cross-kind:
code-review, plan, and briefing rubrics) — run by Meroki
operating this workflow, before the meta-rubric is trusted on
anything else.

**v1 limits, stated plainly.** The v0 judge/fix workers are
deterministic keyword/coverage workers, not LLM judgment —
the judge scores each meta-criterion 10 when the rubric names
it and 0 when it does not, and the fix appends one addressing
sentence per missed criterion rather than rewriting the
rubric. The fix never appends a guided answer verbatim (a Q2
answer quotes the criticism, and quoting it would score the
criterion as addressed for merely being mentioned). The
rubric-update job returns a text rubric unchanged — v0 never
rewrites versioned prose. A rubric that fails discrimination
needs its criteria rewritten, not its scores argued with; if
three loops do not converge, the rubric needs a human rethink,
not a fourth loop. The meta-rubric file is data, not process:
perspectives, graded questions with anchors, open-ended
questions — no steps, no sequencing in the prose.

**State.** Tested. `tests/test-rubric-review.ts` runs it under
the mock adapter (mirrored rubric workers) and the direct
adapter (real worker processes) with the same outcomes: the
negative control (five-word briefing rubric) scores 0 in
round 1 and converges in loop 2 at 1.0; the meta-rubric
itself scores 1.0 in round 1 and converges in 1 loop; a mid
rubric naming 3 of 14 criteria scores a 0.22 round-1
aggregate, then converges in loop 2; inline vs file
resolution agree; missing/empty rubrics and
reference-examples violations fail loudly; the rubric-update
job returns a text rubric unchanged. Gate: `CHECK OK`
(6 trap sites: the JudgeFixLoop sites specialized to
RubricText / TextRubric, plus the `exec` resolver site).

### 1.10 `library/diagnosis.ts` — diagnosis (phase-review root-cause diagnosis, BRA-126)

**What it does.** The deterministic root-cause diagnosis for
a failing phase review: given the review's recorded data (the
evidence, the acceptance criterion, the loop outcome), it
names the level(s) — work, workflow, rubric, possibly
several at once — each with a reason citing the observed
signal and a fix routing naming where the fix belongs.
Work is the default (a failing review means the work did not
satisfy the acceptance); workflow fires when the evidence
shares no content word with the acceptance; rubric fires
when the criterion as written cannot be checked (empty,
single-word, or stopword-first). It is a plain function, not
a job trap: the diagnosis classifies recorded data, and the
v0 workers could only apply the same rules. A converged
review gets no diagnosis (null). Used by phase-review (§1.8);
the template carries the diagnosis into `PhaseReviewSummary`
(§1.7).

**Contract.**

- Input: `{ evidence, acceptance, loops, converged,
  finalMeanScore, threshold }`.
- Output: `Diagnosis | null` — `{ levels: ("work" |
  "workflow" | "rubric")[], reasons: string[], fixRouting:
  string[] }` with the three arrays parallel, in the order
  work, workflow, rubric; null when the review converged.

**State.** Tested by `tests/test-bra126.ts` (direct:
work-only, work+workflow, three-level, and converged cases;
mock: the template flow). Gate: via §1.8 — `phase-review.ts`
passes `agentts check`, and its extraction walks this
module's transitive import.

### 1.11 `library/run-tests.ts` — run-tests (the test-suite runner, BRA-164)

**What it does.** Drives the AgentTS test suite from a workflow
run instead of the bash loop in `run.sh`: given a tier (or an
explicit section list) it runs each section by invoking
`run.sh --bash --only <slug>` through an `exec` trap, counts the ` OK:`
lines the same way the bash loop does, and reports per-section
results. The engine owns the loop, retry, report, and resume;
`run.sh` keeps only the leaf. A section is retried only when it
did not execute — no verdict in its output (no ` OK:` line, no
`PASS ` line, no `FAIL` line); a section whose tests ran and
failed is recorded failed, never retried. Every attempt lands in
the report; a section passing only after retry is flagged
`flaky` — file it, a flaky test is a real defect. The driver in
`run.sh` splits a tier into chunks of at most 32 sections per
workflow run (the drive cap is 50 suspensions; worst case per
chunk is 32 sections + 10 retries + 1 inventory read = 43
rounds) with deterministic runIds (`run-tests-t<T>-c<i>`), so a
re-invocation re-drives a suspended run instead of submitting a
fresh one. One shared `--resume-dir` per tier for the leaf calls.
Unlike the bash loop it runs ALL sections then reports (no
fail-fast). `run.sh --bash` forces the bash loop (the escape
hatch when the engine itself is down).

**Contract.**

- Input: `RunTestsInput` — `{ tier, sections?, inventoryPath?,
  repoRoot, runSh?, resumeDir, maxAttempts?, maxRetriesPerChunk?,
  chunkIndex?, chunkCount? }`. `sections` is the hermetic path:
  the driver supplies `[{slug, label}]` from
  `suite-inventory.json`; without it the workflow reads the
  inventory itself (one `cat` exec, filtered by tier). `runSh`
  defaults to `<repoRoot>/apps/agentts/run.sh`.
- Output: `RunTestsResult` — `{ tier, chunkIndex, chunkCount,
  sections, ran, passed, failed, totalOk, flaky, failedSlugs,
  elapsedMs }`, where `sections` is one `SectionResult` per
  section (`{ slug, label, passed, ok, attempts, elapsedMs,
  flaky }`) and `attempts` is that section's attempt history
  (`SectionAttempt[]`, including retries). A section is failed
  iff `!passed` — there is no `failed` field on a section.
- Shared shapes: `parseSectionOutput(stdout, exitCode)` is the
  exported pure verdict parser, returning `{ ok, executed,
  passed }` — `passed` is the leaf's exit code (authoritative,
  exactly as the bash loop records success iff rc == 0);
  `executed` is whether any verdict line appeared. No `failed`
  field: a nonzero exit with a verdict is a test failure, a
  nonzero exit without one is the only retryable case.

**State.** Tested by `tests/test-bra164.ts` (inventory check,
`agentts check` on this file, `parseSectionOutput` unit checks,
a live 2-section chunk via the CLI, and a bogus-slug retry
probe). Gate: `check` — this file passes `agentts check`.

### 1.12 `library/verify-fix.ts` — verify-fix (the fix verification workflow, BRA-158)

**What it does.** Encodes Meroki's manual fix verify+close loop
as a workflow: given a fix (worker report + diff + log paths, the
same handoff a worker delivers today) it (1) builds a fresh host
and re-runs the new/changed test directly with it, counting the
checks with run.sh's narrow rule (lines containing ` OK:`); (2)
runs the tiered suite (tier 1 by default) and greps the on-disk
section logs for the OK count, the ^PASS count, and the bench
verdict — from the logs, never from the runner's summary line
(the driver's printed PASS line is parsed separately and
compared against the independent counts; a mismatch fails the
verdict); (3) checks the diff is confined to the claimed files;
(4) compares the measured suite counts against the recorded
pre-change baseline and explains any delta (expected growth vs
regression vs unexplained residual); (5) produces a verify
report. It never closes issues, merges code, or decides
acceptance — Meroki reviews the report and closes. A section
that exits 0 with no verdict line at all is a no-verdict pass
and fails verification. ^PASS is evidence, not a gate: two real
tier-1 sections print no line starting with PASS (bra112 ends
"BRA112 PASS: ...", layering ends "LAYERING OK: ...") and one
prints two (bra164) — the Nov 19 tier-1 logs show 34 ^PASS
lines across 35 section logs. Bench is tier 3; tier 1 reports
"not-run" instead of inventing a verdict. Known v0 limit,
carried verbatim in every report: a false pass — a test that
passes for the wrong reason — is NOT diagnosed by this workflow
(same limit as BRA-126).

**Contract.**

- Input: `VerifyFixInput` — `{ fixId, repoRoot, workDir,
  resumeDir, dquicktsPath?, bunPath?, hostPath?, buildHost?,
  typecheck?, tier?, onlySections?, directTests, claimedFiles,
  changedFiles, baseline?, expectedAdditions? }`. `workDir` is
  scratch for the host build (created by the workflow);
  `resumeDir` must be fresh (skippedViaResume > 0 fails the
  verdict). `onlySections` selects scoped mode: those sections
  run via `run.sh --bash --only` and the baseline comparison is
  skipped with a note (a scoped run cannot be compared against
  the full-tier progression). A failed host build throws loudly
  — without a host there is no verification to report.
- Output: `VerifyReport` — `{ fixId, verdict, direct,
  typecheck, suite, confinement, baseline, knownLimit, notes
  }`, where `verdict` is "verified" (the evidence checks out —
  NOT acceptance) or "failed", and `notes` names every
  discrepancy with its counts (empty when verified). `direct`
  is one `DirectTestResult` per re-run (`{ testPath, exitCode,
  ok, expectedChecks, checksMatch, executed, passed, passLines,
  elapsedMs }`); `suite` is one `SuiteResult` (`{ mode, tier,
  sectionsRan, totalOk, passLines, sections, allPassed,
  skippedViaResume, summaryLine, summaryMatchesIndependent,
  elapsedMs }`) with per-section log evidence; `confinement`
  is `{ confined, extras, missing }`; `baseline` is `{ compared,
  baselineLabel, baselineSections, baselineOk, deltaSections,
  deltaOk, expectedSections, expectedOk, explained, explanation }`.
- Shared shapes: `parseDirectTestOutput(stdout, exitCode)`
  (run-tests' `parseSectionOutput` plus a ^PASS-line count),
  `parseTierSummaryLine(stdout)` (the driver's PASS line, null
  when absent), `parseTier1Aggregation(text)` (the line-based
  log-grep output — throws loudly on malformed lines, wrong
  sums, or zero sections), `checkDiffConfinement(changedFiles,
  claimedFiles)`, `compareBaseline(measured, baseline,
  expectedAdditions)`, `buildVerifyReport(args)`. The
  aggregation itself is one `/bin/sh -c` script over the
  on-disk section logs (the big outputs stay on disk; only the
  counts cross the trap boundary).

**State.** Tested by `tests/test-bra158.ts` (inventory check,
`agentts check` on this file, pure unit checks on the real
BRA-132 log lines and file list, and a live scoped run through
the CLI on direct). Acceptance: re-verify BRA-132 end to end
and compare the workflow's report line-by-line against
Meroki's manual verification of the same fix. Gate: `check` —
this file passes `agentts check`.

### 1.13 `library/merge.ts` — merge (the worker-per-copy merge workflow, BRA-159)

**What it does.** Encodes the manual worker-per-copy merge as a
workflow: given a worker copy + the claimed files, it (1) refuses
loudly, writing nothing, when a tier-1 is in flight (a `run.sh`
process running against the live tree — its cwd inside the live
root, or the live root in its command line), when the copy-time manifest is missing or unparsable,
when the diff is not confined to the claimed files, when any file
conflicts, or when the baselines file differs; (2) computes the
three-way diff in-shell (the manifest is read from disk and both
trees are hashed inside one process, and only the SPARSE diff —
the files whose base/copy/live hashes are not all equal — crosses
the trap boundary, because exec-trap stdout caps at ~60KB and a
full manifest or hash listing would crash the host), classifies every
claimed file three-way against the manifest base (the copy made the
change and live did not → apply; both sides changed it differently
→ conflict, the whole merge refuses; live changed it and the copy
did not → left alone; copy and live agree → already applied), then
applies the plan (cp/rm), then re-diffs in-shell and verifies the post-merge diff is
empty except live-only files and live modifications/deletions the
copy never touched; (3) typechecks the merged tree (output capped
at 4000 bytes in-shell);
(4) runs tier 1 (its output redirected
to a file, only the PASS summary line returned — run.sh tees every
section's full output to its stdout) with a fresh `--resume-dir`
by default, or the carried-forward dir on a re-drive (see Tier-1
resume below), and greps the on-disk
section logs for the OK count and the ^PASS count — from the logs,
never from the runner's summary line (the driver's printed PASS
line is parsed separately and compared against the independent
counts; a mismatch fails the verdict) — and compares the measured
counts against the pre-merge baseline, explaining any delta;
(5) produces a merge report. It applies the diff — that is its
job — but it never decides acceptance: Meroki reviews the report
and closes. A live-only file added after the copy was made is
preserved, never deleted. The baselines file is never merged from
a copy (any difference refuses the merge — re-baselining needs a
human decision). A host.ts conflict carries the note that it needs
resolution at merge time by a human. Known v0 limits, carried
verbatim in every report: a partial apply is NOT rolled back
(applied-so-far is reported instead); the tier-1 guard sees only
`run.sh` processes running against the live tree; a false pass is not diagnosed (same limit as
BRA-126).

**Tier-1 resume.** A replacement-killed merge's re-drive carries
the resume dir AND the copy forward: the driver reads the killed
run from the previous probe dir's merge-state `queue.json` + its
`input-<runId>.json` (copyRoot + resumeDir) and passes the same
copyRoot + resumeDir with input `carryForwardResume: true`. Before
the apply, the workflow validates the carried-forward journal
(`resumeJournalScript` / `parseResumeJournalOutput`): a resumed
section counts only when its `progress.jsonl` row + `.done` marker
both exist (strict row↔marker correspondence — a marker without
its row, or a row without its marker, is corrupt). Agreeing
duplicate section rows (same slug, same ok, rc=0 — a run-tests
lost-result retry) are deduplicated and counted once (no section
is counted twice); a conflicting duplicate (different ok, or
rc≠0) is corrupt. The verified
count is report data (`resumedSections`), never a note, and a clean
verified resumed run merges like a fresh one. The verdict rule is
otherwise untouched (any note → "failed"); an unverified resume
(sections skipped via resume, nothing verified) still fails exactly
as before. Reconciliation is resumed + fresh == total, checked
three ways: the summary line (driven chunks + reused chunks), the
log aggregation (markers), and the journal (section rows before vs
after the run, `reconcileResumeCounts`). A missing/corrupt
carried-forward journal, or a run.sh fingerprint refusal (the tree
changed since the resume dir was created — a fresh copy means a
fresh tier-1), falls back to a fresh tier-1, recorded as fresh in
`resumeFallback` — data, never a note. A run that did not ask to
carry a resume forward refuses a non-fresh resume dir loudly
before anything is written. run.sh itself is untouched: its resume
mechanism is proven and the workflow only chooses which dir to
pass. A failed section in a resumed run is named in the report
note with the run kind (`failedSectionLabels`, from run.sh's
`FAILED:` line). The verify-fix parallel (its note rule + flip)
is out of scope. Replay-robustness (fix round): the engine may
re-execute the workflow after the tier-1 has grown the journal, so
the pre-check count and the first invocation's summary are pinned
durably at the resume dir's top level — `resume-pre.json` (the
pre-run journal count) and `resume-tier1-summary.json` (the first
completed invocation's summary counts + PASS line) — each with the
journal lineage (the first `lines` lines of `progress.jsonl`,
verified by sha256; the journal is append-only) and the run key
(mergeId + workDir): a replay of the same run reuses the pin,
while a NEW drive against the same resume dir derives fresh from
the grown journal (its journal has legitimately accumulated since
the last drive). A stale pin (a different journal or a different
run) is overwritten; a torn pin is treated as absent. run.sh never
reads these files (it only writes `fingerprint` at the top
level), so they cannot confuse its resume or the journal
validation.

**Contract.**

- Input: `MergeCopyInput` — `{ mergeId, copyRoot, liveRoot,
  workDir, resumeDir, carryForwardResume?, claimedFiles,
  dquicktsPath?, bunPath?,
  typecheck?, runTier1?, dryRun?, tier?, baseline?,
  expectedAdditions? }`. `copyRoot` is the worker copy;
  `liveRoot` is the live tree the merge writes to. The copy-time
  manifest (`.agentts-copy-manifest.json` at the copy root,
  recorded by `scripts/record-copy-manifest.sh` at copy time) is
  the three-way base; without it the merge refuses. `resumeDir`
  must be fresh by default (an unverified resume — skippedViaResume
  > 0 with nothing verified — fails the verdict); a re-drive sets
  `carryForwardResume: true` and passes the killed run's resume
  dir, which the workflow validates before the apply (see Tier-1
  resume above).
  `runTier1: false` skips the suite step with a note (the test's
  scratch-tree runs use this); `dryRun: true` plans the merge but
  writes nothing and runs no suite. `baseline` /
  `expectedAdditions` reuse verify-fix's `SuiteBaseline` /
  `ExpectedAddition` shapes.
- Output: `MergeReport` — `{ mergeId, verdict, dryRun,
  tier1InFlight, applied, deleted, planned, alreadyApplied,
  liveOnlyPreserved, conflicts, baselinesRefused, confinement,
  typecheck, suite, baseline, resumedSections, resumeFallback,
  manifestCopiedAt, knownLimit, notes
  }`, where `verdict` is "merged" (the evidence checks out — NOT
  acceptance), "dry-run" (the plan is clean, nothing written), or
  "failed", and `notes` names every discrepancy with its counts
  (empty when merged). `resumedSections` is the verified resumed
  count (0 on a fresh run or a fallback to fresh); `resumeFallback`
  names why a requested carry-forward ran fresh instead (null when
  no fallback happened) — both are data, never notes. `suite` /
  `baseline` reuse verify-fix's
  `SuiteResult` / `BaselineResult` shapes.
- Shared shapes: `parseCopyManifest(text)` (throws loudly on a
  malformed manifest), `parseHashOutput(stdout)` (one sha256sum
  listing → path → hash, throws loudly on a malformed line),
  `parseSparseDiff(text)` (the in-shell sparse-diff JSON → copiedAt
  + differing files, throws loudly on malformation),
  `sparseDiffScript(copyRoot, liveRoot, manifestPath)` (the
  in-shell diff; exit 0 = sparse JSON, 2 = manifest missing,
  3 = manifest unparsable), `typecheckScript` / `tier1RunScript`
  (bounded-output wrappers for the tsc and run.sh traps),
  `resumeJournalScript(journalDir)` / `parseResumeJournalOutput`
  (one bounded line: `valid <resumed> <rows>`, `missing`, or
  `invalid: <reason>`), `reconcileResumeCounts` (resumed + fresh
  == total), `failedSectionsScript(outPath)` /
  `parseFailedSectionsOutput` (the slugs run.sh reported failed),
  `computeChangedFiles({ base, copy, live })` (the copy's changes
  vs the base + the live-only files), `classifyMergeFile({ file,
  base?, copy?, live? })` (the three-way rule), `buildMergePlan({
  claimedFiles, base, copy, live })`, `buildMergeReport(args)`.
  The parsers and the aggregation are verify-fix's, imported not
  duplicated (`parseTierSummaryLine`, `parseTier1Aggregation`,
  `checkDiffConfinement`, `compareBaseline`,
  `tier1AggregationScript` — one counting rule and one
  aggregation rule in the repo).

**State.** Tested by `tests/test-bra159.ts` (inventory check,
`agentts check` on this file, pure unit checks on the three-way
classification and the manifest parse, and live runs through the
CLI on direct against scratch trees: apply, dry-run, conflict,
baselines-refusal). Acceptance: one real merge executed by the
workflow with tier 1 green after it. Gate: `check` — this file
passes `agentts check`.

### 1.14 `library/triage.ts` — triage (the backlog triage workflow, BRA-210)

**What it does.** Ranks the Linear backlog from Linear + GOAL.md:
(1) fetches the open list through the `linear` CLI (`call-tool
--name list_issues`, project + limit) — the full JSON is redirected
to a file in-shell and only a `FETCHED <count> <bytes>` line returns,
because exec-trap stdout caps at ~60KB and the list is far larger;
a zero-issue list refuses rather than ranking an empty backlog;
(2) when the run input carries a `runId`, checks the run's cancelled
flag in `stateDir/queue.json` before the write step (check-then-act
— a cancelled run refuses, writing nothing); (3) ranks in a bun
script (`scripts/triage-rank.ts`, run under `bun` from disk — the
script reads the fetched issues JSON + GOAL.md, ranks with this
file's pure helpers, renders the drift note, and writes the outputs
atomically, temp file + rename, then self-verifies by re-reading the
queue) and returns only a one-line JSON summary; (3b) checks
BACKLOG.md for filings that arrived since the last pass and triages
them — the PM triage step (`scripts/triage-untriaged.ts`, run under
`bun` from disk: it reads BACKLOG.md + GOAL.md, maps each new
filing's dependencies against the backlog, assigns its code area
from the GOAL.md parallel-work map, keeps its rank, and applies the
ripple rule — a newly placed P0 bumps the most recently filed
existing P0 to P1, recorded as a proposed re-rank, never applied to
the bumped filing's text — then writes the marker
(`- **Marker:** pm-triage: <slug>/<date>.`) on each triaged filing
and a dated entry to the re-triage record in the PM triage step
filing's own section, atomically, then self-verifies by re-reading
BACKLOG.md). A filing is "untriaged" when it is missing any of a
dependency mapping, a code area, or a rank against the rest of the
backlog; all three present means triaged. A second pass skips every
marked filing; a filing arriving with all three present is skipped
as triaged-as-filed and the record says so (it is marked, so later
passes skip it silently). A filing with no priority signal in its
record gets no rank — the step never invents a priority, and the PM
decides. A missing BACKLOG.md skips the step with a note — the
triage verdict is unaffected. A pass with nothing to decide writes
nothing. The exception: an untriaged filing that disputes the
settled order triggers a full re-triage of the whole backlog, and
the record says why. A step failure refuses the run — the step never
claims a triage without the record. (4) produces a
triage report. The ranking is (bucket, GOAL.md position, Linear
priority, id), where the buckets are ready, gated-but-speculable
(decision-gated — flagged, never speculated), blocked (an open
dependency), parked (won't-fix, out-of-r2, or parallel-track — its
own gate, not r2). GOAL.md position reproduces the r2 order WITHIN
each bucket; the drift note flags where bucketing moved an item
relative to GOAL.md. The drift note proposes order changes; it never
makes them — the PM decides. The workflow never files to Linear,
never closes an issue, never merges code, never decides acceptance.
The null-run guard: a null or absent `run` yields a failed report,
never a throw (the lead-loop / dispatch pattern).
Known v0 limits, carried verbatim in every report: the ranking sees
only what Linear + GOAL.md record — dependencies and code areas not
written in either are unknown, never inferred; GOAL.md parsing is
textual — a GOAL.md rewrite that moves the r2 priority order section
or the parallel-work map breaks the parse loudly (the run refuses)
instead of misranking silently; cancellation is check-then-act before
the write step only — the driver also checks before each drive step,
and a cancel landing mid-slice still finishes that slice's fetch
(read-only); a false pass — a test that passes for the wrong reason —
is NOT diagnosed by this workflow (same limit as BRA-126/verify-fix).

**Contract.**

- Input: `TriageInput` — `{ project, run, launchedBy?, owner }`.
  Two layers: `project` is the project config (`linearProject`,
  `repo`, `stateDir`, `roster`, `thresholds?`); `run` is the run
  input (`triageId`, `goalDir`, `queuePath`, `driftNotePath`,
  `stableQueuePath`, `workDir`, `limit?` (default 200, 1..1000),
  `linearBin?` (default `/opt/hatch/bin/linear`), `bunPath?`,
  `dryRun?`, `wontFix?`, `runId?`). `owner` is required at the top
  level — the driving session, never assumed from the launcher
  (the triage workflow is launched by the Director with owner set to
  the PM lead, and answers decide itself as owner). `workDir` is
  scratch for the fetch output; the queue + drift note go to the
  dated paths in the goal's hidden files plus a stable
  `ranked-queue.json`. `dryRun: true` computes but writes nothing.
- Output: `TriageReport` — `{ triageId, verdict, dryRun, owner,
  launchedBy?, cancelChecked, cancelled, open, counts, queuePath,
  driftNotePath, stableQueuePath, drift, duplicates, wontFix,
  knownLimit, notes, untriagedChecked, untriagedFound,
  untriagedTriaged, untriagedSkipped, untriagedOrderChanged,
  untriagedBumps, untriagedRecordPath, untriagedNote }`, where
  `verdict` is "triaged" (the queue + drift note were written — NOT
  acceptance), "dry-run" (the plan is clean, nothing written), or
  "failed", and `notes` names every failure. `counts` is `{ open,
  ready, gatedButSpeculable, blocked, parked, duplicates, wontFix }`;
  `drift` is the full drift list (unslotted, priority-vs-position,
  stale-state, unknown-code-area) — a few KB for the real tree,
  carried in the report because the report is the auditable record.
  The `untriaged*` fields carry step 3b's result: whether it ran,
  how many filings it found / triaged / skipped, whether the
  settled order changed, the ripple bumps recorded, the BACKLOG.md
  it read, and its note.
- Shared shapes: `parseLinearIssues(text)` (the MCP envelope →
  inner issues JSON, throws loudly on any malformation),
  `parseGoalOrder(text)` (the "**r2 priority order" bullet →
  ordered chain + supporting + parallel track + out of r2; throws
  when any part is missing), `parseParallelWorkMap(text)` (the
  parallel-work map bullets → issueId → {area, files}; throws when
  the section is missing), `expandIssueRefs(text)` (ranges
  BRA-148–153, slash lists BRA-134/135/136, plain ids — first
  appearance, deduped), `classifyDependency(description)`
  (sentence-level dependency / blocks / decision-gated),
  `rankIssues({ issues, goal, codeMap, wontFix? })` (the bucket +
  sort + drift rule), `renderDriftNote(args)`, `parseFetchSummary`,
  `parseRankSummary`, `rankErrorMessage`, `parseRunStatus`,
  `linearListScript` / `triageRankScript` / `cancelCheckScript`
  (the three in-shell steps), `buildTriageReport(args)`. The
  untriaged step's shapes: `parseBacklogFilings(text)` ("## Unfiled:"
  sections → `{ heading, title, line, endLine, body, dependencies,
  codeArea, rank, marker }`), `untriagedMissing(filing)` (the
  "untriaged" definition), `disputesSettledOrder(filing)`,
  `checkUntriaged(text)` (the untriaged set + the skipped sets +
  the full-re-triage flag), `triageUntriagedFilings({ check,
  codeMap })` (per-item verdicts + the ripple + whether the settled
  order changed), `renderRetriageRecord(args)`,
  `applyUntriagedResults(text, args)` (markers + record entry,
  pure — the caller writes atomically), `parseUntriagedSummary`,
  `triageUntriagedScript` (the step's in-shell invocation),
  `filingSlug(title)`, `assignCodeArea(body, codeMap)`.

**State.** Tested by `tests/test-bra210a.ts` (inventory check,
`agentts check` on this file, pure unit checks on every exported
helper, and live runs through the CLI on direct against scratch
trees with a stub `linear` CLI: happy path, dry-run, CLI failure,
unparsable output, missing GOAL.md, size regression, owner missing,
cancelled run, duplicates, won't-fix, plus the untriaged step's
live cases — happy path, dry-run, no BACKLOG.md, two-pass, order
dispute, cancelled run). Acceptance: a triage run on
the live open list reproduces the GOAL.md r2 order and flags the
known drift (BRA-155 unslotted, BRA-157 Urgent low, BRA-212/159
state stale). Gate: `check` — this file passes `agentts check`.

### 1.15 `library/breakdown.ts` — breakdown (the feature-breakdown workflow, BRA-210)

**What it does.** Turns one filed feature issue into filed,
estimated tasks with acceptance criteria and code areas: given a
feature issue (e.g. BRA-167) and a split authored by the launcher
(the PM lead, in `run.plannedTasks`), it (1) validates the input
purely — project config, owner, plan (non-empty, well-formed
tasks, unique titles) — with no side effects before the guards
pass; (2) reads the parent issue via the Linear CLI
(`get_issue`) — a tool error here refuses the run as a wish (a
roadmap item without a filed issue is not planned work), as does
a cancelled or archived parent; (3) lists the parent's existing
children (`list_issues` with `parentId`) — the idempotency read;
(4) plans each task as to-file or already-filed (a dry-run
reports the plan and writes nothing); (5) files each to-file
task, one exec trap per task, in Linear with the parent's full
URL in the description prose and as a link attachment (never a
bare key), `parentId`, estimate, and priority — except a create
refused with Linear's free-plan issue limit, which falls back:
the refused task and every remaining unfiled task go to the
goal's BACKLOG.md (`run.backlogPath`) in the complete form, and
the report records the backlog md as the filing location (the
verdict stays "broken-down", the deviation noted); a non-limit
refusal still fails loudly with nothing half-done; (6) verifies
by re-listing the children and confirming every Linear-filed
task now has a child — a filing that claimed success but left no
child fails loudly — and by reading BACKLOG.md back for the
fallback tasks; (7) rebuilds the parent's `## Breakdown` section
deterministically from the Linear children only when it is
missing or stale, and skips the update when it is already
current, so a re-run is a no-op — and skips it entirely when
the run filed no Linear children at all; (8) produces a
breakdown report with the filed task list and Linear links. It files first: the task list is not delivered
until the issues exist. It never closes an issue, never merges,
and never decides acceptance — the verdict is evidence, not
acceptance; the PM reviews the report and closes.

The split is supplied, not invented: which tasks a feature
splits into, their estimates, and their code areas is the
launcher's judgment; the workflow's job is the procedure. A
workflow that invented estimates from prose would be
fabrication dressed as a procedure. Linear access is the
`/opt/hatch/bin/linear` CLI via exec traps (`call-tool --name
<tool> --arguments-json '<json>'`); every CLI output is bounded
in-shell (`head -c 40000`, `BREAKDOWN_LINEAR_OUTPUT_CAP`),
because exec-trap stdout caps at ~60KB and an unbounded parent
JSON would crash the host — a parent whose JSON exceeds the
bound refuses loudly instead. Owner/launcher (settled,
BRA-211): the workflow takes `owner` in its run input —
launched by the Director with owner set to the PM lead; the
Director never owns; it never assumes launcher == owner, and a
run launched without an owner refuses before any Linear call.
Cancellation is check-then-act at the driver level, not an
in-body check. Known v0 limits, carried verbatim in every
report: a partial filing is NOT rolled back — filed-so-far stays
filed and a re-run picks them up as already-filed; the parent
update is skipped when a run dies before it, and a re-run
repairs it; a parent issue whose JSON exceeds the 40KB bound
refuses loudly; the split is supplied in run input by the
launcher — the workflow files the split, it does not invent it;
cancellation is enforced by the driver between slices, not by
an in-body check; the create-response shape is assumed to
mirror `get_issue`'s.

**Contract.**

- Input: `BreakdownInput` — `{ project, run, launchedBy?,
  owner? }`. `project` is the shared `ProjectConfig` plus
  `linearTeam` (the one field breakdown needs beyond mechanics
  §3, because it files; triage does not need it). `run` carries
  `breakdownId`, `issueId`, `plannedTasks`, `dryRun?`,
  `linearCli?` (default `/opt/hatch/bin/linear`), `backlogPath?`
  (absolute path to the goal's BACKLOG.md — the fallback filing
  location, optional up front), `now?` (ISO date for the fallback
  entry's Recorded line, default today's UTC date). Each
  `PlannedTask` is `{ title, estimate, codeArea, acceptance,
  priority? }` (estimate an integer, priority one of
  Urgent|High|Medium|Low, default Medium). `owner` is required.
- Output: `BreakdownReport` — `{ breakdownId, issueId,
  parentTitle, parentUrl, verdict, dryRun, planned, filed,
  alreadyFiled, filedToBacklog, parentUpdated, knownLimit, notes[] }`, where
  `verdict` is "broken-down" (the evidence checks out — NOT
  acceptance), "dry-run" (the plan is clean, nothing filed), or
  "failed", and `notes` names every discrepancy (empty when
  broken-down). Each `FiledTask` carries `{ issueId, url, title,
  estimate, codeArea, acceptance, status }` with `status`
  "filed" or "already-filed". `filedToBacklog` lists the tasks
  filed to BACKLOG.md by the fallback (each carries `issueId`
  "" — no Linear issue exists — and `url` = the BACKLOG.md
  path); the notes name the deviation when the filing location
  is split.
- Shared shapes: `parseLinearToolResult(text)` (unwraps the
  CLI's `{"ok":...,"result":{"content":[{"text":"<inner
  JSON>"}]}}` envelope, throws loudly on a tool error),
  `parseLinearIssue(text)`, `parseChildList(text)`,
  `priorityNameToValue(name)` (Urgent 1, High 2, Medium 3,
  Low 4), `validateBreakdownInput(input)` (throws with the exact
  refusal reason), `buildChildDescription(parent, task)`,
  `buildBreakdownPlan(planned, children)`,
  `buildParentDescription(current, filed)`,
  `stripBreakdownSection(text)`,
  `renderBreakdownSection(filed)`,
  `orderChildrenByPlan(planned, filed, alreadyFiled)` (plan order,
  so the parent section is deterministic across re-runs),
  `linearGetIssueScript` / `linearListChildrenScript` /
  `linearSaveIssueScript` (the bounded in-shell CLI scripts),
  `buildBreakdownReport(args)`, `isLinearLimitRefusal(message)`
  (the free-plan limit classifier — matches only the stable core
  of the real refusal), `limitRefusalSummary(message)` (the core
  sentence for the entry's Source line),
  `backlogEntryHeading(issueId, breakdownId)`,
  `renderBacklogEntry(args)` (one fallback entry, every task in
  full), `findBacklogEntryTitles(text, issueId, breakdownId)`
  (the idempotency read), `backlogEntryReadScript` /
  `backlogEntryChunkScript` / `backlogAppendScript` (the bounded
  BACKLOG.md read and the dispatch-pattern chunked append).

**State.** Tested by `tests/test-bra210b.ts` (inventory check,
`agentts check` on this file, pure unit checks on the parsers,
the plan builder, the parent-description rebuild, and the
refusal cases, and live runs through the CLI on direct against
a stub `linear` CLI — never the real project: happy-path filing
of BRA-167's four tasks, dry-run, wish refusal, idempotency /
re-run, plan refusal, size-bound refusal, no-owner refusal,
partial filing + recovery), and by `tests/test-bra210c.ts`
(the BACKLOG.md fallback: classifier, entry renderer,
idempotency matcher, script shapes, and live runs — first-create
and mid-filing limit refusals, non-limit refusal, dry-run,
re-run, happy path, missing backlogPath). Acceptance: one real breakdown
executed by the workflow (BRA-167) with filed Linear tasks and
links. Gate: `check` — this file passes `agentts check`.


### 1.16 `library/dependency-mapping.ts` — dependency-mapping (the dependency graph workflow, BRA-251)

**What it does.** Persists triage's ranked queue into the dependency
graph the scheduler reads as its reservation stations: (1) when the
run input carries a `runId`, checks the run's cancelled flag in
`stateDir/queue.json` before the write step (check-then-act — a
cancelled run refuses, writing nothing); (2) builds the graph in a
bun script (`scripts/dependency-graph.ts`, run under `bun` from disk
— the script reads the ranked queue JSON + the GOAL.md release plan,
builds the graph with this file's pure helpers, diffs it against the
previous graph when one is supplied, and writes the outputs
atomically, temp file + rename, then self-verifies by re-reading the
graph and parsing it back) and returns only a one-line JSON summary
— the graph itself never crosses a trap boundary, because exec-trap
stdout caps at ~60KB and the real graph is ~70KB; (3) produces a
mapping report. Nodes are the queue items in queue order (`rank` is
the 0-based queue index). Edges are `dependsOn` (from an item's
`dependencies[]`), `blocks` (from an item's `blocks[]`), and
`conflict` (derived: two nodes in the ready or gated-but-speculable
buckets with the same non-`unknown` codeArea — they cannot run in
parallel; `unknown` areas never conflict, because that would be
guessing). An edge joins only nodes present in the queue: a
dependency or block naming an issue outside the queue, or the item
itself, produces no edge (counted in `droppedEdges`). The graph is
a pure function of the queue — `generatedAt` IS the queue's
`generatedAt`, so the same queue yields the byte-identical graph
(idempotent rebuild, never an incremental merge). GOAL.md is a
presence guard in v0: the workflow verifies the release-plan file
exists but does not parse the r2 order — triage owns the order, and
this workflow must not re-derive it. The workflow never touches
Linear, never closes an issue, never merges code, never decides
acceptance.

- Input: `DependencyMappingInput` — `{ project, run, launchedBy?,
  owner }`, two layers (mechanics §3). `project` is the §3 project
  config (`linearProject`, `repo`, `stateDir`, `roster`,
  `thresholds?`, `workDir`, `resumeDir`); `run` is the run input
  (`mappingId`, `queuePath`, `goalPath`, `graphPath`,
  `datedGraphPath`, `previousGraphPath?`, `bunPath?`, `dryRun?`,
  `runId?`). `owner` is required at the top level — the driving
  session, never assumed from the launcher (the mapping workflow is
  launched by the Director with owner set to the PM lead). `workDir`
  is scratch; the graph goes to the dated path + a stable
  `dependency-graph.json`. `dryRun: true` computes but writes
  nothing.
- Output: `DependencyMappingReport` — `{ mappingId, verdict, dryRun,
  owner, launchedBy?, cancelChecked, cancelled, graphPath,
  datedGraphPath, goalPath, counts, edgesByKind, droppedEdges,
  edgeChanges, sampleNodes, sampleEdges, knownLimit, notes }`, where
  `verdict` is "mapped" (the graph was written — NOT acceptance),
  "dry-run" (the plan is clean, nothing written), or "failed", and
  `notes` names every failure. `counts` is `{ nodes, edges, ready,
  gatedButSpeculable, blocked, parked }`; `edgesByKind` is
  `{ dependsOn, blocks, conflict }`; `edgeChanges` is `{ added,
  removed, addedSample, removedSample }` vs the previous graph
  (empty when none was supplied); `sampleNodes` / `sampleEdges`
  are the first 3 — the full lists live in the graph file, never
  in the report.
- Shared shapes: `parseRankedQueue(text)` (the queue JSON → the
  triage handoff, throws loudly on any malformation; a zero-item
  queue refuses with its own message), `parseDependencyGraph(text)`
  (the graph JSON → the BRA-160 handoff, same strictness — the
  previous-graph diff and the write-back verification both trust
  it), `buildGraph({ queue, queuePath })` (nodes + the three edge
  kinds + `droppedEdges`, deterministic), `compareGraphs(previous,
  current)` (edge-set diff: counts + first-3 samples),
  `renderGraph(graph)` (deterministic 2-space JSON), `parseGraphSummary`,
  `graphErrorMessage`, `parseRunStatus`, `graphScript` /
  `cancelCheckScript` (the two in-shell steps),
  `buildMappingReport(args)`.

**State.** Tested by `tests/test-bra251.ts` (inventory check,
`agentts check` on this file, pure unit checks on every exported
helper, and live runs through the CLI on direct against scratch
trees with fixture queue JSONs: happy path, dry-run, missing queue,
unparsable queue, zero-item queue, missing GOAL.md, owner missing,
cancelled run, previous graph, size regression, refusal after the
cancel check). Acceptance: a mapping run on the live triage queue
produces a graph whose node/edge counts reconcile against the queue,
parsed back with the workflow's own parser. Gate: `check` — this file
passes `agentts check`.

### 1.17 `library/daily-feed.ts` — daily-feed (the daily queue feed workflow, BRA-252)

**What it does.** Publishes the prioritized queue the fleet works
from each day — the third leg of the pipeline (triage sorts, the
dependency graph persists, the feed publishes). Given the triage
ranked queue JSON + the dependency graph JSON + GOAL.md, it (1)
validates the input purely — project config, owner, paths — with
no side effects before the guards pass; (2) checks the run's
cancelled flag in `stateDir/queue.json` when a runId is present
(check-then-act before the write step); (3) builds the feed with
a bun script (`scripts/daily-feed-publish.ts`, run under `bun`
from disk — the queue/graph/feed JSON never cross a trap boundary,
only a one-line JSON summary returns) and writes the dated feed
+ the stable `daily-feed.json` atomically (temp file + rename);
(4) produces a daily-feed report with the counts, the drift list,
and the first-5 ids + first-3 sample items. The feed is the ready
+ gated-but-speculable queue items in queue rank order, each
carrying `conflictsWith` from the graph's conflict edges (both
directions, feed items only, ordered by the other item's rank).
Blocked and parked items are counted, never fed. There is no cap
— the scheduler applies quotas, not the feed. A missing graph
file refuses loudly (the pipeline order is triage → 251 → 252,
so the graph exists when this runs), as does a graph from a
different triage run (triageId mismatch). Feed items whose GOAL.md
position disagrees with their rank carry a drift note, in triage's
categories, feed items only. It never closes an issue, never
merges, and never decides acceptance — the verdict is evidence,
not acceptance; the PM reviews the report and closes.

The graph is the authority, not a suggestion: the feed applies
the graph's conflict edges as given and never re-derives them —
a graph with wrong edges for the same triage run is published
as-is (the known limit says so). What the feed does enforce is
pipeline integrity: a missing graph, an unparsable graph, or a
graph from another triage run refuses loudly, fail-closed, before
any write. No Linear access anywhere — triage already did the
Linear read, and the pipeline's whole point is that this workflow
works from triage's output.

**State.** Tested by `tests/test-bra252.ts` (inventory check,
`agentts check` on this file, pure unit checks on the parsers,
the feed builder, the drift computation, and the refusal cases,
and live runs through the CLI on direct against hand-built queue
+ graph fixtures — never Worker C's output: happy path, dry-run,
each refusal path, idempotent re-run, sentinel preservation, and
a ~1,200-item size regression). Acceptance: one real feed
published from the live queue + the real 251 graph, its order
matching queue rank order for ready+gated items. Gate: `check` —
this file passes `agentts check`.

### 1.18 `library/scheduler.ts` — reassignRun (the dynamic scheduler's lead-facing surface, BRA-160)

**What it does.** Reassigns a run to a new owner — the Director's
supervisor operation for a dead or unresponsive owner, and the
only workflow entry the scheduler carries. The scheduler itself
is engine code, not a workflow: `src/scheduler.ts` holds the
pure selection (owner routing, run queues + work-stealing, the
serial-commit lock, and the pure `detectDeadOwners`), and
`src/worker-server.ts` holds the store and the endpoints (POST
`/reassign-run`, GET `/owners`). This file is the thin workflow
surface over one of those operations. Given the run to reassign
+ the new owner + the server URL, it (1) validates the input
purely — project config, owner, paths — with no side effects
before the guards pass (the owner is required, never assumed
from the launcher; the new owner is a lead session, never the
Director, which does not loop and never owns); (2) checks the
run's cancelled flag in `stateDir/queue.json` when a runId is
present (check-then-act before the reassign step); (3) calls a
bun script (`scripts/scheduler-reassign.ts`, run under `bun`
from disk — the script POSTs `/reassign-run` and writes the
full response to a file in `workDir`, so the response never
crosses a trap boundary; only a one-line JSON summary returns);
(4) produces a reassign report naming the old owner, the new
owner, the retagged counts, and the pending decide explicitly
(`decideRetagged` + `pendingDecideJobId`, null/false when the
run has no pending decide). Dry-run mode validates + cancel
checks and calls nothing. A refusal means nothing was retagged:
the server updates the run record first and retags only after
the record update succeeds. The server is the authority on the
retag — the workflow never edits `queue.json`, `runs/<run>.json`,
or the worker store itself. It never closes an issue, never
merges, and never decides acceptance — the verdict is evidence,
not acceptance; the Director reviews the report and decides the
reassignment stands.

Dead-owner DETECTION has no workflow entry here: detection is a
query, not an operation — the Director's supervision check reads
GET `/owners` (the engine's liveness signals) and applies the
pure `detectDeadOwners` from `scheduler.ts`. The trigger is
Director-settled: primary = lease expiry on the owner's claimed
jobs, secondary = the Director's supervision check; a missed
daily report is a lagging signal, never the trigger. The engine
never reassigns by itself.

**State.** Tested by `tests/test-bra160.ts` (inventory check,
`agentts check` on this file, pure unit checks on the selection,
`detectDeadOwners`, the parsers, the report builder, and the
script builder, and live runs on scratch servers/state only —
never the production port, never the production state dir,
never the real Linear: decide owner-only, owner idle steal,
dedup retag, dead-owner trigger, pending decide retagged,
serial-commit, gate frees the thread, the stdout cap, and the
reassign workflow's happy path, dry-run, owner-missing,
cancelled, and run-not-found cases). Acceptance: the reassign
workflow driven through the CLI on direct, with the queue entry
+ registry entry owner == new on disk. Gate: `check` — this
file passes `agentts check`.

### 1.19 `library/worker-lifecycle.ts` — manageWorkers (the long-lived workers' lead-facing surface, BRA-213)

**What it does.** Manages the worker registry for long-lived
workers — register a worker under an owner, list workers (one
lead's, or all for the PM), close a worker. One file, one default
entry (`manageWorkers`); `run.operation` selects register, list,
or close, because `agentts check` gates one entry per file and the
three operations share the input shape, the server script, and the
cancel/validation guards. The workers themselves are engine state,
not a workflow: the runner (`plugins/muse/worker-loop.ts`, script
mode) loops get-job → execute → submit, and the server owns the
registry (`src/worker-registry.ts` — pure derivation over the
worker store; `src/worker-server.ts` — POST `/register-worker`,
GET `/workers`, POST `/close-worker`). This file is the thin
workflow surface over those three operations. Given the operation
+ the worker (or the owner filter) + the server URL, it (1)
validates the input purely — project config, owner, paths, and
the per-operation fields (register requires workerId +
ownerSession — a worker with no owner is refused here AND by the
server; close requires workerId) — with no side effects before
the guards pass (the owner is required, never assumed from the
launcher); (2) checks the run's cancelled flag in
`stateDir/queue.json` when a runId is present (check-then-act
before the lifecycle step); (3) calls a bun script
(`scripts/worker-lifecycle.ts`, run under `bun` from disk — the
script calls the server endpoint and writes the full response to
a file in `workDir`, so the response never crosses a trap
boundary; only a one-line JSON summary returns); (4) produces a
lifecycle report naming the worker, the owner, the status, and —
for close — whether the worker was already closed or was running
a job; for list, the counts by status + the out-file path (the
full listing rides in the out file, never in the report).
Dry-run mode validates + cancel checks and calls nothing. A
refusal means nothing was registered, listed, or closed.

**Lifetime (the policy this surface manages).** A worker is a
looping sub-agent owned by a lead: it presents a stable worker id
AND its owner session at every get-job (the server records the
owner — last presentation wins — and the scheduler reads it for
owner-routed dispatch; a worker that presents no owner is a
legacy worker). It ends on idle timeout (30 minutes by default,
`DEFAULT_WORKER_IDLE_TIMEOUT_MS` in `src/worker-registry.ts`,
overridable per worker with `--idle-exit-ms`, explicit 0
disables it), lead close, or VM death. Close is finish-then-exit:
the worker completes its in-flight job under its existing lease,
then exits before the next get-job; a closed worker never claims
another job (get-job answers `{ job: null, closed: true }` and
the parked long-poll is woken). A SIGKILL (or VM death) is the
unclean path: the leased job re-queues on lease expiry and
completes on another worker (maxAttempts 3 — existing machinery).
Workers are NOT persisted: no memory file, no chat session, no
durable identity; context accumulates during life and dies with
the worker. Worker-per-copy still applies PER JOB — each job's
work happens in a fresh per-job workspace.

**The registry.** One entry per worker record: owner + spawned-at
+ last-seen + status (alive/idle/closed/dead) + the running job.
Statuses are derived, never self-reported: closed wins (the lead
closed it — terminal), then dead on silence past
`WORKER_DEAD_AFTER_MS` (300s, one lease window, aligned with the
dead-owner silence), then alive (seen + running) vs idle (seen +
running nothing). Closed records persist with status closed —
contract 6's "removes the worker from the registry" is removal
from the ACTIVE pool, not deletion (that is why "closed" is a
status at all). Registration is a record, not a liveness proof: a
registered worker that never calls get-job shows as idle, then
dead after the silence window. The owner filter is a view, not a
permission: the server does not authenticate leads, so any caller
can list any owner's workers; a lead lists its own by convention
and the PM lists all.

**Tests (`tests/test-bra213.ts`).** §A pure unit checks (status
derivation incl. closed-wins and custom dead windows, registry
build + running-job lookup, registration refusal on a missing
owner, the 30-minute idle default, the lifecycle
parsers/report/script-builder); §B `agentts check` (entry
`manageWorkers(WorkerLifecycleInput)`) + `bun build` load checks
for the runner and get-job.ts; §C inventory + run.sh + README +
CHANGELOG wiring; §D live runs on scratch servers/state only —
the kill test (spawn a worker, kill it mid-job with SIGKILL, the
job re-queues after lease expiry and completes on another
worker), ≥2 jobs in sequence on one worker without re-spawn, idle
timeout at the override, lead close after the in-flight job +
prompt close of an idle-parked worker, registry list by lead vs
PM, the no-memory/no-chat absence assertions, and the stdout cap.
Acceptance: the lifecycle workflow driven through the CLI on
direct (register, list, close, refusal, and cancelled cases),
with the registry entries asserted on the server. Gate: `check` —
this file passes `agentts check`.

### 1.20 `library/dispatch.ts` — dispatchTasks (the task-kind router, BRA-176)

**What it does.** Matches task kinds to the workflows that run
them — the router between the queue and the execution mechanism.
One file, one default entry (`dispatchTasks`); the switch key is
the task's triage tag (the bare workflow name, or admittance's
`workflow:<name>` label form — the tag scheme builds on /
subsumes the label, §6 route 3). Given a list of tasks to route,
each carrying its tag + bucket + fields, it (1) validates the
input purely — project config, owner, tasks with unique ids and
valid buckets, assignments an object — with no side effects
before the guards pass (the owner is required, never assumed
from the launcher); (2) checks the run's cancelled flag in
`stateDir/queue.json` when a runId is present (check-then-act
before the write step, exactly as triage does — including the
live `cancelChecked` flag, so a check that cannot complete
reports false and a cancelled status reports true + cancelled);
(3) routes, in input order and never re-sorted: READY tasks only
— a gated, blocked, or parked task is not routed as ready, it
appears in `refused` with the reason named; a task with no
assignment refuses loudly (dispatch never invents an owner);
an assignment naming a session that is not in the project roster
— not a looping session — refuses loudly, never silently
re-derived to the driving session; the switch case constructs
that workflow's run-input JSON from the task's fields (ids derive
from `<dispatchId>-<taskId>`, workDirs from the dispatch work
dir), and a tag naming no workflow — or a workflow whose input
cannot be constructed from the task's fields — refuses as
needs-workflow with the reason named; (4) writes the routing
handoff JSON the scheduler consumes — one entry per task naming
the workflow + the run-input JSON + the owner — atomically
(temp file + rename) with a read-back verify, and returns the
dispatch report (verdict + routed/refused + handoff path +
cancelChecked + known limit). Dry-run mode plans the routing
and writes nothing.

**What it does NOT do.** Dispatch does not submit runs and does
not call sub-workflows in-run (set design §5: "match kind →
workflow + run-input JSON; hand to the scheduler. Output: the
dispatched workflow reference + input."). The scheduler (BRA-160)
owns submission/assignment; dispatch submitting directly would
bypass it and blur the boundary the set design draws. Dispatch
creates no queue entries and enqueues no jobs anywhere — the
§D no-submit check proves it (the queue is byte-identical apart
from the dispatch run's own entry, and the worker-jobs store
holds no jobs). The handoff names the workflow; dispatch does
not verify the workflow file exists — the scheduler refuses
loudly at submit time if it is absent. The switch names SHARED library
workflows only (mechanics §4); project-specific values arrive
through the input. Kind is a property of the task — its triage
tag — supplied per task by the caller (the role-loop, once it
exists; a driver until then); it is NOT derived from a
ranked-queue row, which carries no kind field. Scope of v0:
dispatch routes TASK kinds (the recurring fleet operations); it
does NOT route Linear backlog issues to leads — that is the
role-loop's job, which is unbuilt.

**The chunked handoff write.** The handoff JSON can exceed the
~60KB trap cap (at ~300 tasks the full table approaches it) and
the ~128KB single-argv cap, so it is written in base64 chunks —
one small append trap per chunk (24KB raw → 32KB base64) — and
finalized by a rename + read-back trap that returns one `WROTE
<bytes> <path>` line. The routing table never crosses a trap;
each trap returns one line. The §C size case proves the chunking
on 1,200 dummy tasks (handoff over the cap, every chunk script
far under the argv cap, chunks reassemble exactly); the §D size
case proves it live (1,200 tasks routed, handoff parses with
1,200 routed).

**Tests (`tests/test-bra176.ts`).** §A inventory check; §B
`agentts check` (entry `dispatchTasks(DispatchInput)`); §C pure
unit checks (`resolveWorkflow` for every kind, bare and
`workflow:`-prefixed, plus unknown/malformed tags; the field
helpers; `buildRouting` for every switch case incl.
worker-lifecycle register/list/close and the needs-workflow
refusals; `buildHandoff` determinism; the chunked-write helpers
+ the 1,200-task size case; `buildDispatchReport` verdicts +
known limit verbatim); §D live runs on scratch trees only — D1
routing per kind into the handoff (every routable workflow, right
workflow + input + owner, handoff parses and matches the report)
AND the no-submit check, D2 unknown tag refuses, D3 no
assignment refuses, D4 non-roster owner refuses, D5
gated/blocked/parked not routed, D6 input order preserved
(input order disagrees with priority order), D7 dry-run writes
nothing, D8 cancel refuses before any routing (cancelled runId,
and the no-entry half with cancelChecked false), a live 1,200-task
size case, and the no-owner case (absent owner refused at submit,
empty owner refused by the workflow). Gate: `check` — this file
passes `agentts check`.

### 1.21 `library/gc.ts` — collectRuns (the garbage collector for finished runs, BRA-178)

**What it does.** Sweeps terminal runs, checks age + mark, and
collects the eligible ones, journaling what it did. Given the
state dir to sweep + the retention window (project config,
`project.retentionDays`, default 30 days) + the archive dir, it
(1) validates the input purely — project config, owner, paths,
and a positive retention — with no side effects before the
guards pass (the owner is required, never assumed from the
launcher); (2) sweeps in-shell (an inline-python trap reads
`queue.json` + the ledger + the run entries + the journals + the
archive dir and returns one JSON line of FACTS — status, keep,
finishedAt, frozen hash, work dir, blob paths — never decisions;
the workflow classifies the facts with the pure `classifyRun`
helper); (3) checks the run's cancelled flag in
`stateDir/queue.json` when a runId is present (check-then-act
before any collection); (4) collects, one exec trap per eligible
run: archive first (`cp -a` the journal + run entry into
`<stateDir>/archive/<runId>/`, and a small python step writes
`run.json` there from the queue entry + ledger record + frozen
hash read from disk), then delete the live paths (`rm -rf` the
queue entry's journal + run entry + work dir + per-run blobs),
then verify the paths are gone; (5) appends the run's
`collected` ledger record (one exec trap per collected run, only
after the deletion is verified, and only when no collected
record for the run exists yet — exactly one per run, ever);
(6) rewrites `queue.json` under the enqueue lock (the host's
lock protocol mirrored in-shell, previous good queue backed up
to `queue.json.bak` first, atomic tmp file + rename), removing
the collected entries; (7) produces a GC report naming every
collected run (archive path, finishedAt, age) and every skipped
run with its reason. Dry-run mode plans the collections and
collects nothing. A refusal means nothing was collected.

**The retention clock.** A run is eligible when `now -
finishedAt >= retentionDays` and it is not kept. `finishedAt`
is the ledger record's finishedAt (the wall timestamp of the
terminal event); a cancelled run leaves no ledger entry (a
cancelled run is neither done nor failed), so for a cancelled
run GC dates from the journal's last wallTs — the same source
the ledger builds finishedAt from. A terminal run with neither
a ledger record nor a journal wallTs is undated and is never
collected. A kept run stays forever — there is no longer clock.

**What is collected, and what is not.** Collected: the run's
queue entry, its journal file, its work dir (the `workDir`
recorded in the run's input, when one exists under the state
dir — never the state dir itself, never outside it, never under
the archive dir), and its per-run blobs (the RunEntry snap/out/
log paths). After collection the run is un-resumable by design:
no queue entry, no frozen path, no snapshot. NOT collected: the
ledger record is NEVER deleted — the ledger is append-only by
design (BRA-165), and GC appends a `collected` record naming
the run, the archive path, and the reason; frozen closures are
NEVER deleted — they are content-addressed by hash and shared by
every run with the same workflow source, so deleting one could
break another live run (the §D case with two runs sharing one
frozen hash proves the sharing: collect one, the other still
resumes). Only `done`, `failed`, and `cancelled` queue entries
are candidates; `queued`, `running`, and `held` are never
collected, at any age.

**Failure modes.** A corrupt journal or queue entry in the set
refuses the WHOLE run and nothing is deleted (guards before
writes, fail-closed); ledger lines are corrupt-tolerant per the
ledger's own contract (skipped, never fatal). A sweep whose
summary would exceed ~50KB refuses loudly rather than
truncating (the trap cap is ~60KB). A collect or ledger failure
mid-run stops with verdict `failed` and notes naming what was
already collected — a re-run is idempotent (already-collected
runs skip with that reason; the ledger append sees the duplicate
and writes nothing; the finalize removes the leftover queue
entry). Known limits: frozen closures are never deleted (shared,
content-addressed); the human-mark verb (`queue keep`) is a
follow-up; the archive dir is the operator's to prune.
Migration: none — a state dir with no runs past retention
collects nothing, and `agentts run` without `--keep` submits
exactly as before (the flag defaults to false, absent on the
entry).

### 1.22 `library/lead-loop.ts` — leadLoop (the generic lead-loop skeleton, every lead's main entry point)

**What it does.** One generic workflow, configured per lead by
a dispatch table in the run input (data, not code) — not eight
bespoke loops. Per iteration, in order: (1) cancel check (when
a runId is present): read the run's status from
`stateDir/queue.json` in-shell and refuse, writing nothing,
when it is cancelled — check-then-act before advancing any
run; (2) progress check (pull-only): one inline-python trap
reads `queue.json` + the liveness file's collected-run record
and returns one JSON line of FACTS (never decisions) about the
sub-runs this loop submitted (entries with `launchedBy ==
loopId`): queue depth, each sub-run's status, and for held runs
the pending decide's trap id + question from the run's journal
(the brief's "decide step" is a `gate` trap in engine terms —
the gate is the holdable human checkpoint; a `decide` trap is
answered locally by decideLocal and never holds); (3) collect:
for each done sub-run not yet collected, one exec trap reads
its result via `agentts result` (bounded at 48KB — a result
over the bound is recorded as truncated with a pointer, never
pushed through the ~60KB trap cap), and the collected report
becomes the job's result; a cancelled sub-run is terminal,
recorded as refused with the cancellation named, never waited
on; a collected report carrying a
`fileFirst` field files its items to `backlogPath` in the same
iteration (one BACKLOG.md entry per item, idempotent on
re-run; an item with no title is recorded as skipped with the
reason named, in the job outcome and the report's notes, not
dropped); (4) claim (pure): the next job in input order whose
owner is this loop's owner, whose bucket is ready, that has not
been claimed yet, whose result was not already collected in a
prior loop run, and whose kind is not waiting on a sequential
sub-run (a `parallel: false` kind with a submitted-but-
uncollected sub-run waits); jobs for other owners are counted,
not listed; (5) periodic: entries whose cron is due at this
iteration's `now` and not yet run this loop run become
synthetic jobs through the same dispatch + submit path;
(6) dispatch: for each work item, call `dispatchTasks` IN-RUN
with one task (kind = the job's kind, fields built by the table
entry's `inputBuilder`); dispatch's switch is the single source
of truth for kind → workflow, and the loop checks dispatch's
resolution against the table entry's declared `workflow` and
fails the JOB loudly on a mismatch, so the two can never drift
silently — the loop never invokes a workflow from the table
directly; (7) submit: one exec trap invoking the CLI
(`agentts run <workflow> --adapter direct --run-id <id>
--input-file <routed input> --state-dir <stateDir> --owner
<job owner> --launched-by <loopId>`), creating the queue entry
the scheduler drives — the submit passes `--adapter direct`
because sub-runs are real work and the mock adapter's canned
exec results would silently fake success; the routed input is
extracted from dispatch's handoff file, and the submit is
idempotent on the runId (`<loopId>-<jobId>`); (8) parked: when
an iteration claims nothing and nothing periodic is due, cheap
reads (ledger tail, queue depth, `/health` against `serverUrl`
when supplied) instead of idle-spinning, then a `sleep` of
`parkSeconds` (default 60) before the next iteration;
(9) liveness: after each iteration's work, `<stateDir>/liveness/<loopId>.json`
written atomically (chunked base64 write + rename + read-back),
carrying the heartbeat, last-claim timestamp, last report
summary, the submitted-run records, and the collected-run ids.
The Director's supervision check reads this file by loopId; the
queue server's owner/worker last-seen is the other signal. The file
is also the loop's durable cross-shift state: a later loop run
seeds its submitted-run map + collected-run set + collected-run
map (as placeholders — the result lives in the run that
collected it) from it at start, so it attributes a sub-run's
result to the right job and never re-collects it. The report's `collected` list and the liveness counters
(`jobsCompleted`, `jobsPending`) are cumulative across loop runs,
computed from those durable sets, while the `submitted` list holds
the retained submitted records — a refused job is marked
claimed so the loop moves on to the next job instead of
re-claiming it every iteration. The file is keyed by loopId, not role —
one loop per role, and a replacement loopId for the same role
must not inherit (and be blocked by) the dead loop's record.
The project config passes through verbatim to dispatch and
from there into every routed sub-workflow's input, so it must
satisfy the routed workflows' project schemas —
dependency-mapping's requires `workDir` + `resumeDir`
(supplied by the launcher), and a routed submit is refused at
the CLI schema gate when they are absent.

**Decisions settled by the builder (the brief's decisions
1–4).** (1) Termination: the loop runs until cancelled — the
Director cancels the loop's run, the loop checks the cancelled
flag before advancing and exits cleanly, reporting its final
status; `maxIterations` caps iterations for scratch/test runs.
(2) Liveness location: `<stateDir>/liveness/<loopId>.json`
(loopId from the run input). Keyed by loopId, not role: the
file is the loop's own cross-shift state, and a replacement
loopId for the same role must not inherit (and be blocked by)
the dead loop's record. The Director's supervision check reads
it by loopId (the stable id it launched the loop with).
(3) The dispatch seam — SETTLED: the loop calls dispatch, never duplicates the kind → workflow
lookup; the loop supplies kind per task in dispatch's input
(the ranked queue carries no kind field — the triage kind gap
is a BACKLOG.md item); the table's `workflow` field is the
lead's declared expectation, checked against dispatch's
resolution; after dispatch resolves, the loop submits the
sub-workflow run through the scheduler (dispatch hands the
routing as a handoff file; it never submits). (4) The dispatch
table at boot covers the workflows that exist today; the
acceptance table covers hello + dependency-mapping (two
routable workflows, one flat-input and one file-driven).

**The v0 claim source.** The loop claims from the
launcher-supplied `run.jobs` list, not from the shared run
queue or the ranked queue: run-queue entries are
already-submitted runs (dispatching one would double-execute
it), ranked-queue items carry no kind field, and worker-server
jobs are trap jobs for worker agents (prose specs), not
workflow kinds. The launcher (Director) reads the shared queue
and hands the loop its jobs with kinds attached. The shared run
queue IS where the loop's submissions land and where its
progress check reads. Claiming directly from the shared queue
is a BACKLOG.md follow-up, for when queue items carry kinds.

**What the loop never does.** It never closes an issue, never
merges code, never decides acceptance. A decide step in a
dispatched sub-workflow is answered by the owning lead, never
delegated — the loop surfaces the pending decide and the owner
answers via `deliver-gate`. The verdict is evidence, NOT
acceptance: `completed` means the loop ran its iterations and
exited cleanly, `dry-run` means the plan is clean and nothing
was written, `failed` means the run was refused or every
claimed job failed. Per-job failures are recorded per job + in
notes; the loop never dies for one bad job.

**A dispatch fix rides with this build.** The loop is the
first consumer that SUBMITS a routed run (BRA-176 tested
routing only — the handoff shape, never the submit), and
submitting flushed out a dispatch defect: every two-layer case
built `runId + workDir` and omitted the target workflow's own
required `<id>` field, so the CLI schema gate refused the
routed input. This build fixes the two cases the loop
exercises — dependency-mapping (`mappingId` added, `workDir`
dropped: MappingRunInput has no workDir) and worker-lifecycle
(`lifecycleId` added) — plus the per-case project pick
(`pickProject`: mapping's case picks the full project with
`workDir` + `resumeDir`, every other two-layer case picks the
base project without them) and the loop's `runId` injection
(the task fields always carry `runId` = the submit run id, so
the sub-workflow's cancel check looks its own queue entry up
by it). Regression checks in test-bra176.ts §C and the
lead-loop test §C. The remaining cases (triage, breakdown,
daily-feed, scheduler, merge, verify-fix, gc) carry the same
defect class and are filed as a BACKLOG.md follow-up; only
hello, dependency-mapping, and worker-lifecycle submit today.

**Failure modes.** A validation failure refuses the run with a
failed report, never a throw; a cancelled runId refuses with
`cancelChecked` true + `cancelled` true; a cancel check that
cannot complete (no queue entry / unparsable queue) refuses
with `cancelChecked` false — the loop never advances blind. A
progress check that cannot complete (missing/unparsable queue,
facts over the 48KB bound) refuses the whole run. A filing
entry over 100KB is recorded unfiled rather than written; with
no `backlogPath`, file-first items are recorded unfiled with
the reason named, never dropped silently. Known limits: the
loop claims from the launcher-supplied job list (see the v0
claim source above); a sub-run result over 48KB is recorded as
truncated with a pointer; file-first files to BACKLOG.md in the
complete form while the Linear limit holds; the liveness file
grows with every submitted sub-run (one record each) — rotation
is a follow-up; periodic entries run once per loop run when due
(a due periodic whose synthetic job was already collected is
skipped, a pending one re-submits idempotently); the dead-owner
drill's Director-side half (reassignment via liveness + lease
expiry) is boot validation, not this build. Support files: none
— every trap is inline python/shell or the CLI, so §5 lists
nothing new for this entry. Gate: `check` — this file passes
`agentts check`.

### 1.23 `library/daily-brief.ts` — dailyBrief (the daily report / exec brief workflow, BRA-274)

**What it does.** One workflow, three phases selected by
`run.phase` — one phase per cron, the crons stay as triggers:
`prompt` (05:30), `aggregate` (06:30), `brief` (07:00). The
workflow sends no messages: the `prompt` phase returns one
prompt payload per roster lead (target chat id from
`project.roster`; the message names the 06:00 deadline, the
schema reminder, the reports-dir path, and the rule that a lead
with nothing to say writes a short status and empty lists,
never nothing) and the `brief` phase's report returns the
delivery payload (dated HTML path + must-know line) for the
launcher to send to main chat at 07:00. The `aggregate` phase
reads every lead's daily report JSON from the reports dir plus
the PM's state (goal notes, ledger tail, predictor record,
backlog headings) and derives the aggregation
deterministically, in roster order: decisions-needed is every
`needs_pm` entry, attributed; must-know is the
Director-supplied `run.mustKnow`, else the program-management
report's optional `mustKnow`, else the first decisions-needed
entry rendered as a sentence (recorded as derived in the
aggregation log); risks are every `solutions[].problem`,
attributed; per-lead sections are status + `numbers` as key/value
pairs with a trend arrow per key vs the prior day's report when
present (never raw JSON, never reflections / predictions /
solutions verbatim); the Director's own report is overall state
(first paragraph of the goal notes), what changed (up to 5
most-recent ledger runs + one line per lead whose status changed
since the prior day), and what is next (first 5 backlog headings
+ up to 5 prediction claims). The `aggregate` phase optionally
reads 247's throughput report (`run.throughputReportPath`, one
new validated input) and renders one Throughput card in the HTML:
present renders the section, absent renders without it,
malformed records missing-with-reason and still renders; the
throughput read never blocks the brief. The `brief` phase renders the
dated HTML exec brief from the aggregation with a pure string
builder carrying the Nov 21 template structure (receipt line,
must-know box, decisions box up top, KPI bar, per-lead sections,
risks, the Director's own report, missing-lead sections when
present, footer). Predictor-record scoring is out of this build:
the aggregate reads the predictor record as part of the PM's
state and logs that it was read, but does not score predictions.

**Validation.** All lead-report fields except `lead` and `date`
are optional — an absent optional field is treated as empty,
NOT invalid. Only `lead`/`date` missing, unparsable JSON, a
wrong date (must equal `run.date`), or a wrong type on a field
that IS present counts as invalid. A missing lead report is
noted as missing with the reason named and never blocks the
brief; the receipt line names the missing leads. A missing PM
report does not block either — must-know falls back to the
first decision, and the brief notes the PM report missing. The
roster must be present and non-empty; an empty roster refuses
the whole run before any write. The `brief` phase validates the
aggregation JSON's date matches `run.date` before rendering,
and refuses loudly on a missing or wrong-date aggregation. The
lead-report schema gains optional `mustKnow?: string`, accepted
by the validator on the program-management report only in use (a
`mustKnow` on another lead's report is accepted at schema level,
ignored in derivation, and logged); the skill's daily-report
schema section lists it as optional. Guards run before writes
and fail closed: a null/absent `run` is refused, never
dereferenced; validation failure refuses the run with a failed
report, never a throw.

**I/O.** Reads and writes go through exec traps in the dispatch
pattern (base64 chunks to a temp file, then move/append), never
trap stdout; each file read is its own bounded trap (generic
48KB; lead JSONs and roster 16KB — a file over the bound is
recorded missing-with-reason, the bound named, never silently
truncated into a wrong parse; goal-notes head 8KB; ledger tail
last 20 lines; backlog first 10 `## ` headings); all writes
atomic (temp + rename) where the path is a file the brief owns,
with read-back verification. Never `Buffer` — the host has no
`Buffer`; the pure base64 helper comes from `./dispatch`
(`splitHandoffChunks` / `appendChunkScript` /
`parseWriteSummary`). Cancel is check-then-act: when
`run.runId` is present, the cancel check runs first and a
cancelled run refuses with `cancelChecked: true`. Dry-run:
`prompt` lists the payloads it would emit; `aggregate` lists
the files it would read and the sections it would derive;
`brief` lists the HTML it would write. None writes anything.
Not a decision-maker: nothing in this workflow closes an issue,
merges code, or decides acceptance. Support files: none — every
trap is inline python/shell, so §5 lists nothing new for this
entry. Gate: `check` — this file passes `agentts check`.

### 1.24 `library/land-queue.ts` — landQueue (the landing queue, BRA-261)

**What it does.** The land queue workflow is the queue file's
single writer — it orders the landing queue from the queue file
(`run.queuePath`), which carries `{items, owner, policy, queue,
throughput, updated}`. One queue, one file; the workflow never
closes, merges, or decides acceptance. Ordering: ready first by
`ready_at` ascending, then blocked, then paused, then `pending_qa`
(in Quality — verification done, the verdict outstanding; never ordered
as ready, never demoted), then landed
(kept as history), each bucket by previous `order` then issue;
`order` is reassigned 1..N, so the file on disk IS the ordered
queue. Readiness: an entry is ready only when status is
"ready" AND verification passed AND `ready_at` is non-null; a
"ready" entry with a failed or missing verification transitions
to "blocked" with the reason named in the notes on disk. A
blocked entry with a passing verification stays blocked until a
caller sets status "ready" in an update — the workflow never
promotes on its own, only demotes. Caller updates
(`run.updates?: {issue, verification?, authorization?, status?,
notesAppend?}[]`) apply to matching entries by issue before
ordering; an update naming an unknown issue refuses the run.
`authorization` is the settled `MergeAuthorization` imported
from merge.ts and validated with `validateMergeAuthorization`
when present — never redefined, never a parallel shape. The
workflow accepts both entry shapes the file actually carries:
orders 1–9 with `copies[]` + `parts[]`, and queue-managed
orders with singular `copy` (string), no `parts`, and flat
`authorized_at` — `copies` wins when both are present,
`parts` is optional, `authorized_at` is preserved as-is, every
top-level key is preserved, and the write does NOT fabricate
`parts` and does NOT convert `copy` to `copies`. On write it
adds `verification` and `authorization` (null when absent) and
updates `updated` to `run.now` (or the clock trap when
`run.now` is absent).

**I/O.** Reads/writes go through exec traps in the dispatch
pattern (base64 chunks + temp + rename + read-back, never trap
stdout, never `Buffer` — the pure base64 helper comes from
`./dispatch`). Each file read is its own bounded trap: the
queue-file read bound is **48KB** (the live file is already
19,577 bytes — past the 16KB the brief first stated; a file
over the bound is refused loudly, never truncated). **Rotation.**
When the file at read time is at or over **36KB** (75% of the
bound — the headroom covers one full merge cycle at the burst
growth rate), the workflow rotates landed entries as part of
the run: the 5 most recent landed entries stay (by
`landed_at` descending, then previous `order` descending; a
null `landed_at` sorts as oldest), all older landed entries
move in full to a dated history file
`land-queue-rotated-<YYYYMMDDTHHMMSSZ>.json` in the same
directory (one file per rotation, named for the run's `now`),
and the run records it in `updated`, a top-level `rotation`
record (`rotated_at`, `rotated_by` = "land-queue workflow",
`archived_to`, `archived_count`, `archived_issues`, `note`)
appended to a `rotations` array (an existing singular
`rotation` seeds the array first), and the report's notes.
The rotation covers two pools in the same pass: the queue's
landed `items` and the file's `throughput.landed` entries —
the bloat lives in `throughput.landed` when the queue holds no
landed items. Archived throughput entries go under a separate
`throughputLanded` key in the history file, so the two pools
never mix. The plan is size-aware: after the count-based plan,
further entries are archived — oldest kept first across both
pools — until the projected live-file size lands below the
rotation target (the 36KB trigger minus one landing's growth,
~3,700 bytes), so a rotation leaves room for the next landing
instead of being re-crossed by it.
The history file is written first, then the live file is
re-read immediately before the live write — if the bytes
differ, the whole run refuses loudly and writes nothing to
the live file (the history file already exists; re-run to
retry). A dry-run plans the rotation and names it in the
notes, writing nothing. A file already over the bound still
refuses before any rotation — the rotation does not rescue
it. Cancel is check-then-act: when `run.runId` is present,
the cancel check runs first and a cancelled run refuses with
`cancelChecked: true`. A null/absent run is refused, never
dereferenced. Dry-run orders and writes nothing — the file is
byte-identical after. Predictor-record scoring is out of this
build. Support files: none — every trap is inline python/shell.
Gate: `check` — this file passes `agentts check`.

### 1.25 `library/rebase.ts` — rebaseCopy (bring a copy onto the latest tree, BRA-262)

**What it does.** The rebase is the step before the merge
workflow, not a second merge path — the merge workflow (BRA-159)
stays the one way a copy lands. Every landing rebases first; no
copy merges stale. The three-way diff comes from the merge
workflow's own sparse-diff script (`sparseDiffScript` +
`parseSparseDiff`) — the manifest is read from disk and both
trees are hashed inside one python process, and only the sparse
diff crosses the trap boundary. The copy's changed files come
from `computeChangedFiles` on the sparse maps, each classified
with `classifyMergeFile`. A file both sides changed differently
(action "conflict") is a rebase conflict: the rebase refuses
loudly before writing anything, the conflicting files named,
the copy's manifest byte-identical. Drift is handled honestly —
a conflict stops the landing; the rebase never silently drops a
change to make it apply. A copy change the merge would refuse
for another reason (the baselines file) is NOT a rebase
conflict — the rebase only asks "does the copy apply cleanly
against current live"; the merge refuses baselines at merge
time. On a clean rebase the new manifest is written in-shell: a
python script hashes the live tree with the SAME exclusion set
as the sparse diff and writes `{copiedAt, root, files:
live-hashes}` to a temp file in the copy root, then renames it
onto the copy's manifest — the same format
`record-copy-manifest.sh` writes, with root = the copy root and
copiedAt = the rebase time. Only one summary line (`REBASED
<count> <copiedAt>`) crosses the trap boundary. The write is
verified by re-running the sparse diff: after a clean rebase
every diff entry must have base == live; any entry with base !=
live throws loudly. The rebase is idempotent: when the manifest
already matches live, the run reports "rebased" with the note
"manifest already current" and writes nothing.

**Validation.** The rebase never writes live and never merges.
No tier-1-in-flight guard: the rebase writes only the copy's
manifest, so a suite running against live is unaffected.
Concurrent rebases of the same copy are not guarded: Landing drives
one landing at a time. A missing or unparsable manifest refuses
the rebase (the sparse diff's exit 2 / 3). Cancel is
check-then-act: when `run.runId` is present, the cancel check
runs first and a cancelled run refuses with `cancelChecked:
true`. A null/absent run is refused, never dereferenced.
Dry-run plans the rebase and writes nothing. Support files:
none — every trap is inline python/shell. Gate: `check` — this
file passes `agentts check`.

### 1.26 `library/test-batching.ts` — batchTests (verify a stack passes together, BRA-263)

**What it does.** The batcher verifies a stack of changes
passes together without re-verifying each change from scratch —
one landing verifies the stack, not N landings each re-running
everything. Input: a list of changes (each naming its copy and
its higher-tier suites — tier-2 and/or full suite) plus
`workDir`/`resumeDir`. Each suite runs as the run.sh leaf:
`run.sh --bash --only <slug> --resume-dir <suite-resume-dir>`,
its output redirected to a per-suite log file under
`workDir/logs/` (never through the trap — a full section log
would blow the ~60KB trap cap). The trap prints only two lines:
`RUNSH rc=<n>` and the progress.jsonl section row
(`{"event":"section","section":...,"ok":...,"rc":...}`), which
is the machine-readable verdict (the OK count comes from the
row; a suite with no section row is failed with the reason
named). Suites run sequentially, one at a time: the VM has 1.5
shared CPUs and two run.sh invocations serialize badly.
Per-suite results are recorded incrementally: after each suite
the state file `<resumeDir>/batch-state.json` (`{batchId,
results}`) is re-written atomically (temp + rename) with the
new result appended. A resumed batch (same batchId, same
resumeDir) reads the state and skips every recorded suite —
pass or fail. A recorded failure is a completed suite (run.sh's
own rule: a section whose tests ran and failed is recorded
failed, never retried); retrying a failure is a new batchId. A
change whose copy has no `apps/agentts/run.sh` records each of
its suites failed with the reason named and the batch continues
— a missing copy is a per-change failure, not a whole-batch
refusal. The report carries per-change results (change, suite,
pass/fail, log path) plus the stack verdict: "passed" only when
every suite of every change passed, "failed" naming the first
failing change + suite. A failed change never rides a passing
stack.

**Validation.** The batcher does not edit the queue file; it
returns per-change results for the caller (Landing) to apply. It
does not decide acceptance. A corrupt prior state file refuses
the batch rather than silently re-running. Cancel is
check-then-act: when `run.runId` is present, the cancel check
runs first and a cancelled run refuses with `cancelChecked:
true`. A null/absent run is refused, never dereferenced.
Dry-run plans the batch (changes + suites listed) and writes
nothing — no state file, no logs, no suite runs. Support files:
none — every trap is inline python/shell. Gate: `check` — this
file passes `agentts check`.

### 1.27 `library/throughput-report.ts` — throughputReport (the throughput report, BRA-247)

**What it does.** The alarms' first half: for one day, report
the throughput numbers the Director's counting rule defines —
a task counts when it is completed verified work (a done run
naming the item in the window + a merge report with verdict
"merged"), landings listed separately, nothing double-counted.
The report carries, per queue item in the window, pickup-to-
landed (the COPY CREATION TIME — the copy's manifest `copiedAt`,
falling back to the copy dir's mtime; an item with several copies
takes the earliest creation time — to its landed time),
verify time (the merge report's `suite.elapsedMs` — the tier-1
wall on the merged tree; `typecheck.passed` rides as a pass/fail
fact, not a time), close time (the land-to-close gap, recognized
only as `closed <ISO timestamp>` in the queue notes, else unknown
with the reason named), and build time (the sum of active wall
over the item's done runs — wall minus gate-hold). The totals
carry items in window, tasks completed, landings, the median
pickup-to-landed and median verify time, the done/failed run
counts, the cost of a kill (failed runs' active wall and tokens;
0 when there are no failed runs, null when failed runs exist but
none has a known wall time; tokens null when no failed run
reported any), the skipped ledger lines, the collected records,
and the undated runs. Stalled steps are numbers, never silence:
an item in status ready/blocked/paused whose last movement
(`ready_at`, else the queue file's `updated`) is older than
`run.stalledAfterMs` (default 2h) before `run.now` is listed
with its status named. The audit section carries one observation
per workflow with done runs in the window — the audit's rule
(median of the last 5 done runs, active wall) against the
baselines file's threshold (baseline x 3.0), with the baseline
status present/no-baseline. Machine-down is a verdict, not a
guess: no new runs in the window AND the production server down
(`run.serverUrl` `/health`) — a quiet window with the server up
is a quiet window, named as one; no serverUrl means the check was
skipped and logged. The workflow never restarts the server.

**Sources and joins.** The ledger tail (last 20 lines, byte-
capped at 16KB, header `BTAIL <printed> <total>` so the report
names tail incompleteness instead of silently undercounting),
the audit baselines file (missing is NO-BASELINE, corrupt is
reported, never parsed past), the land queue file (48KB bound;
missing is reported, invalid refuses the run), and the merge
reports (`run.mergeReportPaths`, caller-supplied, in time order;
a report belongs to an item when its mergeId, normalized,
contains the item's normalized issue key; last match wins; a
missing or malformed report is missing-with-reason, never a
refusal). The run→item join attributes build time and window
membership (NOT pickup — pickup is the copy creation time): a run
names an item when the runId's middle
key equals the item's issue key after normalization (`run-bra210c-
accept-real` names BRA-210c and NOT BRA-210 — one token, never
a prefix). A missing source is reported with the reason named,
never a refusal (except a corrupt queue, which refuses — a
corrupt queue must not be parsed past). The report file is
written atomically (chunked base64 + rename + read-back) to
`run.reportPath`.

**Validation.** Guards run before writes and fail closed: a
null/absent `run` is refused, never dereferenced; validation
failure refuses the run with a failed report, never a throw.
Cancel is check-then-act: when `run.runId` is present, the cancel
check runs first and a cancelled run refuses with `cancelChecked:
true`. Dry-run plans the report (counts named) and writes
nothing. Support files: none — every trap is inline python/shell.
Gate: `check` — this file passes `agentts check`.

### 1.28 `library/bottleneck-detect.ts` — detectBottleneck (bottleneck detection + P0 filing, BRA-248)

**What it does.** The alarms' second half: watch the numbers 247
reports, identify the bottleneck, and file a P0 with numbers when
the machine itself is the bottleneck and the P0 bar is met. 248
reads the same sources 247 reads (the ledger tail, the audit
baselines file, the land queue, the merge reports) PLUS 247's
report — it re-derives the decomposition from the sources and
cross-checks it against 247's report when one is supplied
(`run.throughputReportPath`; a mismatch is logged, never fatal).
Per item, pickup-to-landed decomposes into build (sum of active
wall over the item's done runs), verify (the merge report's
`suite.elapsedMs`), and queue-wait (the residual: pickup minus
build minus verify, clamped at 0, the clamp logged). The
bottleneck is the component with the largest MEDIAN share of
pickup-to-landed across the decomposed items: a share of 0.5 or
more names it; below 0.5 no single stage dominates ("none",
reported, not filed); no complete decomposition means "unknown"
(reported, not filed, the reason named). Machine-down overrides:
no new runs in the window AND the production server down — the
bottleneck IS the machine down, share 1.0, every item in the
window blocked. Kinds: "machine-down", "merge" (merge bandwidth),
"queue-wait" (the serial queue / Landing wait), "build" (build/worker
slowness — the slowest workflow, by median active wall, is named
in the filing), "none", "unknown". The P0 bar is Brandon's bar:
ETA saving = bottleneck share x median pickup-to-landed x items
blocked (wall-clock ms); expected saving = probability x ETA
saving (expected value counts for speculative items); the P0
passes when expected saving beats the fix cost (`run.fixCostMs`,
build + verification, one number; `run.fixProbability`, default
1). No fix cost supplied means the bar cannot be evaluated —
reported, not filed, the reason named. A P0 without numbers is
an opinion, not a filing.

**Filing.** While the Linear free-plan limit holds, the goal's
BACKLOG.md is the filing target — a filing there counts as filed
as long as the record is complete and findable (title, priority
P0, estimate in hours from the fix cost, code area, acceptance
criteria, parent BRA-248, source + the numbers). The filing is
written in the breakdown.ts pattern (rendered by a pure function,
chunked base64 to a temp file, appended, read back to verify).
Idempotency: the entry carries a `fleet-ops-p0:
<bottleneck>/<date>` marker. 248 does not file a second P0 for
the same bottleneck while the first is unanswered, and it does
not quietly drop the first one — "unanswered" means the filing
is still present in BACKLOG.md with no `- **Resolved:**` line
recorded under its entry (a human answers a P0 by adding that
line under the entry; the filing itself says so). A filed P0
stops the pass until it is answered — 248 returns the filed/open
P0 in its report; the workflow itself halts nothing — it reports
the stop. 248 never fixes the bottleneck, never takes
implementation work, never sits in the critical path of a build,
never closes, never merges, never decides acceptance. Cancel is
check-then-act: when `run.runId` is present, the cancel check
runs first and a cancelled run refuses with `cancelChecked:
true`. A null/absent run is refused, never dereferenced. Dry-run
plans the filing (would file / would not file + reason) and
writes nothing. Support files: none — every trap is inline
python/shell. Gate: `check` — this file passes `agentts check`.

### 1.29 `library/server-restart.ts` — restartServer (server auto-restart, BRA-245)

**What it does.** The machine stops. The production worker
server goes down, the tick/heartbeat loop stops — and today the
recovery is a person. This workflow makes it automatic: detect
what is down, restart it, verify `/health` answers `ok:true`,
report back. Detection: down = the health check fails (GET
`/health` refused, or answers with `ok` not `true`) OR the tick
is stale (last tick older than `staleMinutes`, default 15, with
pending work — the watchdog's `needsRestart` shape: a dead tick
with nothing pending needs no restart). The workflow reads the
tick state file and the health endpoint directly; it never
constructs a Host for the check. Restart: the standing command
(`bun src/cli.ts worker serve --state-dir <dir> --port <N>`,
detached via nohup, log to `<runs-dir>/server-restart-N.log`),
from the run input's server command / state dir / port (never
hardcoded to production). The spawn is one bounded exec trap;
the trap returns once the process is detached, not once the
server is up. The server's stdout and stderr go to the log file
(not the trap's pipe), so the trap returns promptly. Verify: a
bounded poll of GET `/health` — 30 attempts one second apart
(30s total). Verified = `ok === true` within the budget. Not
verified = reported as not-verified, never as up. One run makes
at most one restart attempt per target; a down server that won't
restart is reported as a failure, loudly — not looped silently,
not reported as up.

Already up: if the server is already up, the workflow verifies
`/health`, reports that it is up, and does NOT restart a running
server. The tick-stale case is governed by the same rule: the
tick-stale trigger fires when `/health` is OK but the tick is
stale with pending work — the server is UP, so no restart
happens. Restarting the server cannot revive the tick agent
anyway: the tick agent beats the server via POST `/tick-beat`
and the server only records `tick/state.json`, so a dead beater
stays dead across a server restart. The tick agent itself is
restarted by its own watchdog cron; the report names that, and
the Director + affected leads are notified (their work is
stuck). The tick-stale restart applies only when the server is
also down — which is already the health-down trigger.

**Trigger.** The workflow runs on a 15-minute cron — the fleet's
cron mechanism drives it, one fresh run-id per invocation (the
exact CLI command is in the workflow header). The cron is
installed by the lead (one-time setup), not by the workflow — a
workflow does not install crons. 15 minutes matches the
`staleMinutes` default: a dead tick is caught within ~15 minutes
of going stale (plus the cron interval).

**Inputs.** `run.serverUrl` (never guessed), `run.stateDir`
(the tick state + queue live under it), `run.engineDir`, `run.
serverCommand` (the full server argv), `run.runsDir`,
`run.staleMinutes?` (default 15), `run.verifyAttempts?`
(default 30), `run.verifyIntervalMs?` (default 1000).
`project.stateDir` is the state dir the run's queue entry lives
in (the cancel check reads it); `run.stateDir` is the monitored
dir — in tests they differ. Reads go through exec traps in the
dispatch pattern, never trap stdout, never `Buffer`. Per-file
read bounds: 48KB generic, 16KB for the tick state. An
over-bound file is recorded missing-with-reason, never truncated
into a wrong parse. The health check is a bounded curl (the
lead-loop's shape), never an unbounded wait.

**Report.** Verdicts: `restarted` (down → restarted →
verified), `verified-up` (already up, verified only — also the
tick-stale verdict, with the trigger named), `no-restart-needed`
(tick dead with nothing pending), `not-verified` (restarted but
`/health` never answered `ok:true`), `failed` (spawn failure,
validation refusal, cancellation), `dry-run`. The report
carries the health state before/after, the tick classification
(alive, lastTickAt, ageMs, pending count, needsRestart), the
restart log path, the verify attempts spent, and the delivery
payloads for the launcher — the Director when a restart
happened or failed (or the tick is stale), one per affected lead
(owner of a pending run) when a restart happened or the tick is
stale. A routine verified-up / no-restart-needed check emits no
payload. The workflow sends no messages. It never closes,
merges, or decides acceptance. Cancel is check-then-act: when
`run.runId` is present, the cancel check runs first and a
cancelled run refuses with `cancelChecked: true`. A null/absent
run is refused, never dereferenced. Dry-run plans the restart
and writes nothing — this workflow writes nothing to disk
itself (the server writes its own log). Gate: `check` — this
file passes `agentts check`.

### 1.30 `library/vm-recovery.ts` — recoverVmReplacement (VM-replacement recovery, BRA-246)

**What it does.** A VM replacement kills the production worker
server mid-run: runs are stranded at "running" in the queue,
journals stop mid-slice, the tick goes dead. This workflow
makes the recovery automatic: detect the replacement, restart
the server, name every interrupted run with its resume point,
and tell the affected leads which of their runs resumed and
which could not. Detection: the workflow keeps a boot-id record
at `<stateDir>/boot-id` — the kernel's boot id
(`/proc/sys/kernel/random/boot_id`), written by this workflow
on real runs. The first run with no record ESTABLISHES it (not
a replacement). A later run whose current boot id differs from
the recorded one IS a replacement. A run whose boot id matches
reports no-replacement and exits (a down server with no
replacement is 245's job). A corrupt recorded id refuses loudly
rather than re-establishing silently. Restart: on a replacement
the workflow restarts the server with 245's helpers (the same
standing command, the same spawn + verify budget) and verifies
`/health` answers `ok:true`. The boot-id record is updated on
DETECTION, before the restart — so a failed restart does not
re-fire detection on the same boot. Resume: the workflow does
NOT drive the queue itself (the driver lock is held by its own
drive) and does NOT execute a full tier-1 inside an exec trap.
It CLASSIFIES each interrupted run and names the resume dir +
resume point; the launcher drives the resumes. The
classification mirrors the engine's `classifyStrandedEntry`
(src/host.ts): journal lifecycle "completed" → finished;
lifecycle "failed" → failed (the error named); registry rc 2/3
+ snapshot blob → resumable via the queue drive; rc 2/3 without
a blob → could-not-resume; rc 0 → finished; rc 1 + blob →
resumable (C-host crash mid-slice); rc 1 without a blob →
could-not-resume; other rc → failed; no registry + trap activity
→ could-not-resume (left for a human — re-driving could
double-execute the dispatched trap); no registry + no trap
activity → resumable (never started). Candidates are the queue
entries stranded at "running". A suite run is one with a
caller-supplied `run.resumeDirs` mapping (runId → resume dir);
its resume point is the first tier-1 section without a `.done/`
marker (from suite-inventory.json + a bounded `.done/`
listing), resumed via `run.sh --resume-dir`. A run with no
resume dir recorded is reported as could-not-resume and its lead
notified, never silently dropped.

**Trigger.** The workflow runs at boot from a systemd user unit
— the unit file is DELIVERED by the workflow to
`<stateDir>/vm-recovery.service` on real runs (idempotent
content, written with the dispatch chunked-write pattern); the
lead enables it once by hand (the workflow never installs
systemd units itself — the exact commands are in the workflow
header and in every report's `trigger` field). The unit runs at
boot: it starts the worker server, waits 2s, runs the 246
recovery workflow via the CLI with the input file
`<stateDir>/vm-recovery-input.json` (written once by the lead),
then drives the queue. The run-id uses the boot id's first 8
characters (unique per boot, no `%` — systemd would try to
expand a date format's specifiers). The 245 watchdog cron
(every 15 min) is the second half of the trigger: a replacement
the unit misses is still caught whenever 246 next runs, because
the boot-id record persists.

**Inputs.** `run.serverUrl`, `run.stateDir`, `run.engineDir`,
`run.serverCommand`, `run.runsDir`, `run.resumeDirs?` (runId →
resume dir, for suite runs), `run.verifyAttempts?` (default
30), `run.verifyIntervalMs?` (default 1000). Reads go through
exec traps in the dispatch pattern, never trap stdout, never
`Buffer`. Per-file read bounds: 48KB generic (queue, suite
inventory), 16KB for the registry entries + boot-id record. The
journal is never read whole: a scan script walks it and prints
one bounded summary line. An over-bound file is recorded
missing-with-reason, never truncated into a wrong parse.

**Report.** Verdicts: `recovered` (replacement + server
verified), `no-replacement`, `established` (first run),
`failed` (including a classification that could not run — the
runs were never named, so a human must look — even when the
server came up), `dry-run`. The report carries the old/new boot
ids, the server block (restarted, verified, health before/after,
restart log path), the resumed / could-not-resume / finished /
failed runs (each with owner, lead, kind, resume dir, resume
point, mechanism, reason), the delivery payloads for the
launcher (the Director when a replacement was detected or the
trigger established; one per affected lead with their runs,
resumed vs could-not-resume vs failed), and the trigger info
(unit path, whether it is enabled, the enable commands, the 245
cron, the input file path). The workflow sends no messages. It
never closes, merges, or decides acceptance. Cancel is
check-then-act: when `run.runId` is present, the cancel check
runs first and a cancelled run refuses with `cancelChecked:
true`. A null/absent run is refused, never dereferenced.
Dry-run writes nothing — not the boot-id record, not the unit
file, and it does not start the server; it still computes the
classification (reads only) and reports what would resume.
Gate: `check` — this file passes `agentts check`.

### 1.31 `library/push.ts` — pushToDev (push manifest + push, BRA-260)

**What it does.** Merges land to the live tree, but the push to
dev is still done by hand — twice so far (post-r1 push,
skill-move push), by the same procedure, each time a person
rebuilding the manifest, verifying files against origin, pushing,
verifying via the GitHub API. This workflow makes it repeatable
and machine-driven: rebuild the push manifest from the dev
baseline, verify every file against origin, push to dev, verify
what landed via the GitHub API, report back with the commit.
Manifest: rebuilt fresh from the dev baseline on every run, never
carried forward — the input is the land queue's order (the queue
entry named by `run.queueIssue`, its `copies` + `order`), the
file list comes from the merge report (`run.mergeReportPath`,
applied + alreadyApplied), the content comes from the live tree
(`run.liveRoot`). One row per file: path, sha256, git blob sha,
status `to-push` / `already-on-dev` (a file whose blob sha
already matches dev's tree is already on dev and is not
re-pushed). The dev baseline is the state of origin's `dev`
branch at manifest-build time — the dev tip commit plus the
(path → blob sha) map from `git ls-tree -r origin/dev`, read
live from the checkout's origin remote after a bounded `git
fetch`, recorded in the manifest as `devTip`; it is not a file
on disk. Verify against origin, before pushing: every file is
read from the live tree and hashed, copied into the checkout,
re-read and re-hashed there — a mismatch (or a missing /
unreadable file) refuses loudly, naming the file, and nothing is
pushed. Push: the to-push files are committed in the checkout
and pushed to origin's `dev` branch. The push runs under Landing's
landing authorization — the merge authorization for the
landing, from the queue entry's `authorization` field else
`run.authorization` — never under a per-push approval from
Brandon. A real push without an authorization refuses before the
push step; a dry-run without one is fine. Verify what landed:
the dev tip must equal the pushed commit, and every file's blob
sha on dev must equal the manifest's — via the GitHub API (`gh
api` first, `curl` with GH_TOKEN / GITHUB_TOKEN from the
environment as fallback; the credential never comes from the
input, is never logged, never in the report), or via the
remote's refs when `verifyViaRefs` is set (fixtures: a local
bare repo as origin — `git ls-remote` for the tip, `git
--git-dir=<remote> show dev:<path>` hashed per file). A push
the API can't confirm is reported as not-verified, never as
landed. Interrupted push: before any push attempt the workflow
re-reads the dev baseline and compares every manifest file's
blob sha against dev's tree — if every file already matches,
the push already landed and the workflow reports already-pushed
(verified) instead of pushing twice; a retry after an
interrupted push runs the same check first, never blind-retry.
Hold: `run.holdPush` reports the hold and stops, checked right
after validation + the cancel check, before any read or write —
a held push pushes nothing and writes nothing. A blocked queue
entry refuses with the failure named (the entry stays in the
file with the failure named — the verdict route carries it).
The queue file is never rewritten by this workflow.

**Trigger.** The workflow runs as the last step of the land
path, after the merge — driven by Landing (the launcher) with the
merge report + the queue entry + a prepared checkout. The
checkout is a git clone of brandf/agentts checked out at `dev`,
prepared by the launcher before driving the workflow: the
workflow validates it (a git work tree, remote origin as
expected, checked out at the branch) and refuses loudly
otherwise. It never clones origin itself and never handles
credentials — the push uses the checkout's own remote /
credential configuration as prepared by the launcher. (There is
no git checkout of agentts on the build VM and `gh` is not
logged in there, so the workflow cannot assume a checkout
exists; in tests the fixture checkout is prepared by the test.)

**Inputs.** `run.pushId`, `run.queuePath`, `run.queueIssue`,
`run.mergeReportPath`, `run.liveRoot`, `run.checkoutPath`,
`run.branch?` (default `dev`), `run.workDir` (the manifest
lives here), `run.holdPush?`, `run.verifyViaRefs?`,
`run.remoteUrl?` (overrides the checkout's origin — fixtures),
`run.authorization?`, `run.commitAuthor?`, `run.dryRun?`,
`run.runId?`, `run.now?`. Reads go through exec traps in the
dispatch pattern, never trap stdout, never `Buffer`. Per-file
read bounds: 48KB generic; the queue entry is extracted by a
script that prints one entry only (the queue file itself is
46KB and growing, so it is never read whole); the dev tree is
read with pathspecs for exactly the manifest files, never the
whole tree. An over-bound file is recorded missing-with-reason,
never truncated into a wrong parse. The GitHub API check is a
bounded `gh` / `curl` call per file, never an unbounded wait.

**Report.** Verdicts: `pushed` (pushed + verified), `already-
pushed` (every file already on dev, verified, nothing pushed),
`held`, `not-verified` (pushed but the API couldn't confirm
what landed), `failed` (validation refusal, blocked entry,
missing authorization, checkout / fetch / commit / push
failure, cancellation), `dry-run`. The report carries the
manifest (path + entries with hashes + statuses), the commit,
the dev tip, the verification (route, tip confirmed, per-file
confirmation), the authorization carried verbatim, and the
delivery payloads for the launcher (Landing + the Director — a
dry-run emits none). The workflow sends no messages. It never
merges, never closes, never decides acceptance. Cancel is
check-then-act: when `run.runId` is present, the cancel check
runs first and a cancelled run refuses with `cancelChecked:
true`. A null/absent run is refused, never dereferenced.
Dry-run plans the push and writes nothing — no manifest, no
commit, no push, no delivery payloads. Gate: `check` — this
file passes `agentts check`.

### 1.32 `library/dual-report.ts` — dualReportVerdict (dual-report verification, BRA-256)

**What it does.** On Nov 20 a FAIL verdict sat unrouted ~5 hours
because routing was a chat message. This workflow is the verdict
route in the commit mechanism: re-verify a fixed item end to end
and dual-report the verdict to the owning lead's chat AND to the
Director in the same run — never only in Quality's own chat, never by
a chat message that can sit unrouted. Re-verification: the
test-batching workflow (BRA-263) driven in-run as a child run
via the `run` trap (one BatchChange per item — changeId the item
key, copyRoot the scratch tree containing the fix, suites the
item's tier-1 section slugs; the child's workDir/resumeDir live
under the parent's workDir). The verdict is taken from the
child's report: stackPassed → PASS; a failing suite → FAIL with
the suite + the failure named (from the child's failingSuite +
the suite log's tail, last 20 lines, bounded); a child-run throw
(the batch itself couldn't run) → unable-to-verify with the
reason named. The report carries the item, the verdict (PASS /
FAIL / unable-to-verify), the per-suite results (suite, passed,
ok, logPath, note), the failing suite when one failed, the
failing log's tail, and the batch id. A FAIL names the failure
so the owning lead can act on it without asking Quality for the
detail. No owning lead: a verdict for an item with no owning
lead (run.owningLead absent, or absent from the roster) still
goes to the Director — never only to Quality's own chat; the
Director is the fallback recipient, and the report records that
the owning-lead payload was not produced and why. Unable to
verify: a re-verification that can't run (the tree is absent, a
suite is not a registered tier-1 section in the tree) is still
reported — as unable-to-verify with the reason named — not
silently dropped; the payloads are still produced, because the
verdict IS the report. The workflow never files a bug (257) and
never packages a handoff (253) — it reports the verdict; the
filing and the handoff are separate workflows.

**Trigger.** The workflow runs when Quality re-verifies a fixed item
— driven by Quality (the launcher) with the item key, the owning
lead's role, the suites to run, and a scratch tree containing
the fix. The tree is a scratch copy, never the live tree.

**Inputs.** `run.reportId`, `run.itemKey`, `run.itemTitle?`,
`run.owningLead?` (a roster role, e.g. `implementation`),
`run.suites` (tier-1 section slugs, in run order), `run.copyRoot`
(the scratch tree containing the fix), `run.workDir` (the child
batch lives under it), `run.dquicktsPath?`, `run.dryRun?`,
`run.runId?`, `run.now?`. Reads go through exec traps in the
dispatch pattern, never trap stdout, never `Buffer`. Per-file
read bounds: 48KB generic; the suite inventory is read by an
extraction script that prints the tier-1 slugs only; the
failing log's tail is the last 20 lines only. An over-bound
file is recorded missing-with-reason, never truncated into a
wrong parse.

**Report.** Verdicts: `PASS`, `FAIL`, `unable-to-verify`,
`dry-run`, `failed` (validation refusal, cancellation). The
report carries the item, the verdict, the per-suite results,
the failing suite + failing log tail when one failed, the
reason when unable-to-verify, the batch id, the delivery
payloads for the launcher (the owning lead's chat + the
Director — Director-only when there is no owning lead, recorded;
a dry-run emits none), and whether the owning-lead payload was
produced. The workflow sends no messages. It never merges,
never closes, never decides acceptance. Cancel is
check-then-act: when `run.runId` is present, the cancel check
runs first and a cancelled run refuses with `cancelChecked:
true`. A null/absent run is refused, never dereferenced.
Dry-run plans the re-verification and writes nothing — no
batch, no payloads. Gate: `check` — this file passes `agentts
check`.

### 1.33 `library/land-queue.ts` — the overlap trigger (overlap the next item's build with the current item's Quality/merge, r3 speed batch)

**What it does.** The landing pipeline is serial — one landing
at a time — but the next item's build does not have to wait for
the current item's Quality/merge to finish. When a land-queue
entry enters Quality/merge (status `pending_qa` or `ready`),
the next item in the settled order becomes assignable for
build when its claimed file list is disjoint from the current
item's. The assignment is build-only: it names the next item
for the launcher to build; it never writes the next item into
the queue file (it is not an entry yet) and it never spawns a
builder — the launcher acts on the report. The landing stays
serial. **Full form.** The overlapped item's tier-1 runs
during the overlap — two tier-1 runs at once — bounded by the
re-tiering already in live (BRA-155 fix round 2, order 32,
BRA-155-FIX2-MERGE); the limited form (tier-1 deferred until
the landing) is the measured fallback, not a code path, and the
assignment record carries `tier1DuringOverlap: true` with the
re-tiering basis. The copy for the overlapped build is made
fresh at build time — the assignment carries `copyFreshAsOf:
run.now`. **Disjointness.** Checked at assignment from the
file lists: the entry's `files` first, then the run input's
`claimedFiles` record (for the not-yet-queued next item,
sourced from its brief). A missing list on either side is
undeterminable — the overlap refuses and the build waits
(refuse-then-wait); an absent list is never read as an empty
change, and an empty present list IS a determined empty
change (disjoint). Overlapping files refuse with the shared
files named, sorted, deduped. A next item already in the queue
in any status is skipped to the following unstarted one; a
current item not in the settled order, or a drained order,
refuses with no next item. **Interrupt interaction.** An
interrupted Quality/merge item yields no assignment on the
next pass — the trigger reads the entry's status on every
pass, so the assignment is withdrawn the moment the entry
leaves Quality/merge. **Conflict disposition.** `merge.ts`
is untouched: the merge's conflict check
(`classifyMergeFile`) is the safety mechanism — a mid-build
landing on the same files refuses the whole merge as a
conflict; rebase first via BRA-262, re-queue from fresh live
when rebase cannot apply; never hand-edit, never override
the conflict check, never merge a conflicted copy. The
computation never mutates the items — order and status
unchanged.

**Trigger.** The land-queue run itself, after ordering, on
every pass (dry-run and real). The trigger reads the entry's
status, never a chat message.

**Inputs.** `run.settledOrder?` (the settled build order from
the caller — never hardcoded, never guessed; a non-array, an
empty issue, or a duplicate issue refuses the run) and
`run.claimedFiles?` (a record of issue → claimed changed-file
list; a non-object, or a non-string-array value, refuses the
run). `LandQueueEntry.files?` is the entry's claimed
changed-file list; `validateQueueFile` refuses a non-string-
array `files`, and a `files` update records the list on the
entry. No settled order supplied → nothing is computed,
nothing is guessed.

**Report.** `report.overlap?: { settledOrderSupplied,
assignable: OverlapAssignment[], refused: OverlapRefusal[]
}`. An `OverlapAssignment` carries `currentIssue`,
`nextIssue`, `assignableFor: "build"`,
`tier1DuringOverlap: true`, `copyFreshAsOf` (the run's
`now`), and `basis` (the re-tiering basis, verbatim). An
`OverlapRefusal` carries `currentIssue`, `nextIssue`
(`null` when there is no next item), and the `reason`
(the shared files, the undeterminable side, or the
drained/not-in-order order). The report's notes name each
assignment and each refusal, plus a note when no settled
order was supplied. A refused report (the run failed before
ordering) carries no overlap. Gate: `check` — this file
passes `agentts check`.

### 1.34 `library/coordinator.ts` — driveCoordinator (the cross-role incident coordinator; role-targeted traps, no Linear issue while the free-plan limit holds)

**What it does.** Cross-role workflows need to coordinate multiple
roles, and a workflow that names specific sessions is not portable
across fleets — every fleet has different session IDs. A trap names
a handler slot, not a role and not a session, and the runtime
resolves it in two hops: slot → role (bound by run-input overrides,
with the fleet's standard slot→role map as the default — the slots
are renamed via overrides so the workflow targets the roles this
fleet actually uses, even if the library workflow uses different
slot names) → session (the roster). The coordinator drives
cross-role workflows from the incident record (the durable state):
it reads the record, enqueues each pending step as a slot-targeted
trap, and advances the record — `pending` → `trapped` (with the
jobId) → `done` when the job completes — or to `refused` with the
refusal named, when the server refuses or the job fails. The
coordinator is a looping sub-agent owned by the Director (the
BRA-213 pattern: a registered worker with ownerSession = the
Director session, long-polling get-job for coordinator jobs), NOT
a Director-owned workflow — the Director session never owns a
workflow and never long-polls. The coordinator is a job-looping
session, so it can own, and the Director stays interrupt-driven.
The incident record is the durable state, so the coordinator is
replaceable: a new coordinator resumes from the record with no
step re-run and no step missed (a trapId names one trap execution
— `coordinator-<incidentId>-<stepId>` — so a re-drive adopts the
existing job instead of enqueueing twice).

**The resolution (engine, `src/slot-resolution.ts`).** The enqueue
path (`POST /enqueue` in `src/agentts-worker.ts`) resolves a trap
that carries `targetSlot` before the job is created: the slot→role
hop (run-input `slotBindings` override, else the standard map —
`landing-handler` → `landing`, `implementation-handler` →
`implementation`, `quality-handler` → `quality`,
`program-management-handler` → `program-management`,
`fleet-ops-handler` → `fleet-ops`, `knowledge-handler` →
`knowledge`, `director-handler` → `director`), then the
role→session hop from the roster (`<stateDir>/lead-roster.json`,
`[{lead, chat_id}]` — the fleet's existing lead-roster schema),
live-checked against the worker registry (a session is live when
it owns an alive/idle worker). An unbound slot, a missing roster
entry, or a dead session refuses at launch (fail fast) — returned
to the caller and logged, never queued into the void. Only the
coordinator and Director-launched workflows may enqueue a
slot-targeted trap (`slotCaller: "coordinator" |
"director-launched"` — Option A, ruled by the Director Nov 22);
anything else refuses, naming the rule. A resolved trap is
tagged `target=<slot>`, `targetSession=<session>`, defaults to
priority 2 (high) when the caller supplies none — incident traps
outrank the role's loop work, which is deferred, never dropped —
and the response carries `targetSlot` + `role` + `targetSession`.
Each role's boot step writes its session into the roster
(`writeRosterEntry` — upsert by lead, temp + rename), so a reboot
re-writes its entry and the roster is self-healing on boot. The
roster is runtime configuration the enqueue path resolves, not a
session directory for humans — no workflow file carries a session
ID or a role name after this lands.

**The watches.** Roster staleness: Fleet Ops' alarm check (the
existing cron job, one 30-minute cycle) runs
`detectStaleRosterEntries` over the roster against the live
sessions — a stale entry is detected within one cycle, and the
repair is the affected lead's boot re-write; meanwhile the
enqueue live check refuses delivery to a dead session. Coordinator
death: the Director's loop, as a job, reads the coordinator
liveness file (`<stateDir>/liveness/coordinator.json`, written by
the coordinator on every drive run) — a beat older than 5 minutes
means the coordinator is dead, and the loop starts a replacement
within that bound. The replacement resumes from the incident
record; the record's `restartedBy` names the watch job, never the
Director session.

**Trigger.** The coordinator runs when an incident is open — driven
by the Director's loop as a job (never by hand, never a
Director-owned workflow) with the incident record path, the server
URL, and a scratch work dir. One run drives one incident record;
a fleet with several open incidents runs one coordinator run per
record, or the loop re-invokes per record.

**Inputs.** `run.coordinatorId`, `run.recordPath`,
`run.serverUrl`, `run.slotBindings?` (slot → role overrides),
`run.maxSteps?` (default 10), `run.restartedBy?` (the watch job
that started a replacement — recorded in the record),
`run.dryRun?`, `run.runId?`, `run.now?`, `run.bunPath?`.
`project.repo`, `project.stateDir`, `project.workDir`. Reads go
through exec traps in the dispatch pattern (the incident record,
48KB bound); the server calls go through the trap script
(`scripts/coordinator-trap.ts` — one JSON summary line, the full
response in an out file, never across a trap boundary); record
writes are chunked base64 + rename + read-back, one per step, so
the record on disk is always the truth.

**Report.** Verdicts: `completed` (every step done), `in-progress`
(steps remain — still running, or the step cap was hit), `blocked`
(no step remains unfinished but at least one was refused — the
incident cannot proceed until the refusal is cleared; a refused
step is never counted as done), `dry-run`, `refused` (validation
refusal), `cancelled`.
The report carries the coordinator id, the incident id, the step
counts, the enqueued job ids, the refusals (step + reason, also
carried in the record), and the notes. A refused step is terminal
for that step — it does not block the other steps and is not
retried by the next drive. The workflow sends no messages, never
merges, never closes, never decides acceptance. Owner is required,
never assumed from the launcher. Cancel is check-then-act: when
`run.runId` is present, the cancel check runs first and a
cancelled run refuses with `cancelChecked: true`. A null/absent
run is refused, never dereferenced. Dry-run plans the drive and
writes nothing — no trap, no record write, no liveness write.
Gate: `check` — this file passes `agentts check`.

### 1.35 `library/main-breakage.ts` — mainBreakage (the main-breakage incident-response workflow, no Linear issue while the free-plan limit holds)

A worker discovers main is broken — a prior change got through
without passing the tests — and declares it (the `discovery`
field: who found it, what failed, the evidence). The workflow
orchestrates the nine stages in the filing's sequence, each
dispatched to the responsible lead and none hand-operated:

1. **Freeze** (Landing) — apply the freeze first, at declaration,
   the safe default. The freeze is a marker file,
   `<stateDir>/land-queue-frozen.json` (`{incidentId, frozenAt,
   frozenBy}`), plus `frozen: true` in the incident record; it is
   removed only by this workflow (when the fix lands, or when a
   false report is refused). A second declaration while an incident
   is open is recorded against the OPEN incident (the `declarations`
   array), no second incident, no second freeze.
2. **Confirm** (Quality) — Quality reproduces the breakage. A false
   report refuses the incident (`verdict: "refused"`, the reason
   recorded), the freeze is lifted, no fix is built. The Exec
   report is returned at confirmation (the same turn the breakage
   is confirmed), never before: `to: "exec"`, `breakage`, `queue`,
   `timeToGreen: null` (in progress), `frozen: true`.
3. **Bisect** (Landing) — the offending change, named. The drill
   harness stages a broken main in a scratch copy (a fixture in the
   scratch state dir, never live).
4. **Fix** (Implementation) — revert by default (`kind: "revert"`;
   the change is not load-bearing, a revert restores green).
5. **Verify** (Quality) — a fresh tier-1 after the fix. The fix is
   not landed without a Quality PASS in the record: the land
   stage refuses loudly on it, and a failed verification refuses
   the verify stage (the reason recorded), resets the fix stage
   to pending, and leaves the incident open — a second fix attempt
   resumes from the record, never restarts the sequence.
6. **Land** (Landing) — the normal chain. The fix is landed the
   normal way, and the freeze is lifted once main is green again.
7. **Measure** (pure) — `timeToGreenMs` is computed
   (`landedAt - confirmedAt`) once the land stage is recorded.
8. **Postmortem** (Knowledge) — the gate that failed, the follow-ups
   filed (not noted). The verdict is not `recovered` until the
   follow-ups are filed: with every stage done but the follow-ups
   unfiled, the verdict is `green-postmortem-pending`.
9. **Report** (pure) — the landing report, returned for the launcher
   to send: `to: ["implementation", "quality", "landing",
   "knowledge"]`, `landed`, `timeToGreen`, `postmortem`.

Each dispatch stage enqueues a slot-targeted trap to the
responsible lead's handler slot (`freeze` → `landing-handler`,
`confirm` → `quality-handler`, `bisect` → `landing-handler`,
`fix` → `implementation-handler`, `verify` → `quality-handler`,
`land` → `landing-handler`, `postmortem` → `knowledge-handler`),
the role-targeted-traps mechanism, slot → role → session; the
umbrella is a Director-launched workflow, so it enqueues with
`slotCaller: "director-launched"` (Option A, Director Nov 22).
`measure` and `report` are pure — they never dispatch, so they
carry no slot.

The incident record at `<stateDir>/incidents/<incidentId>.json`
is the durable cross-shift state: the record schema is
`MainBreakageRecord` (validated at load, including the
`declarations` array — a first declaration at creation, a
second declaration while an incident is open appends to the OPEN
incident's record), each stage carries its own record
(`jobId` + `result` + `recordedAt`), an atomic write (temp +
rename) plus a read-back, and the run resumes at the first
unrecorded stage — a completed stage is never re-run, a trapped
stage is claimed, never re-dispatched. The freeze marker and the
record live on disk, so the freeze survives a replacement (the
state dir is the state, not the run).

The merge guard (`mergeGuardScript` + `parseMergeGuardOutput`) is
the named, tested check — a merge script refuses with
`REFUSED` while the incident is open (naming the incident
id) and returns `OK` when none is open; wiring it into the merge
workflow is a follow-up, not built here.

A refused stage is terminal for that stage and is carried in the
record, not retried. The workflow sends no messages, never
merges, never closes, never decides acceptance. Owner is required,
never assumed from the launcher. Cancel is check-then-act: when
`run.runId` is present, the cancel check runs first and a
cancelled run refuses with `cancelChecked: true`. A null/absent
run is refused, never dereferenced. Dry-run plans the drive and
writes nothing — no trap, no record write, no liveness write.
Gate: `check` — this file passes `agentts check`.

### 1.36 `library/director-loop.ts` — driveDirectorLoop (the Director loop as a lead workflow; BACKLOG.md heading 749, no Linear issue while the free-plan limit holds)

**What it does.** The Director's loop, until now, is done by hand
every hour: every merge verified from the delivery file, every
issue closed, every report read and judged, every landing relayed,
and the hourly exec report to Brandon written by hand. This
workflow encodes the loop as a standalone library workflow — a
standalone file, NOT a seventh entry in the `role-loops.ts` table,
because the role loops share one generic skeleton (`lead-loop.ts`)
that explicitly "holds no judgment — the lead session reads the
reports and decides. Verdicts from sub-workflows are evidence,
never acceptance, and the loop never closes an issue, never merges
code, never decides acceptance." The Director's loop IS the
judgment, so a Director entry in the role-loops table would
violate the skeleton's constraint or re-implement the judgment
inside a configuration. The loop's five steps, in order: verify —
read the merge report from the delivery file (verdict,
applied/planned, tier-1 counts, baselines — never from a
report's prose); close — close the issues in Linear
(`linear call-tool --name save_issue` to Done, one call per issue;
the linear bin is input-carried, default `/opt/hatch/bin/linear`,
so the drill points it at a stub and never touches real Linear —
when Linear is unavailable, the issue is file-first recorded
rather than skipped silently); read-judge — read each lead's
hourly report file, extract the facts (lead, hour, ready,
task ids, originations), verify the Director's judgment against
them, and record it; relay — build the landing-report payload
for the four leads (implementation, quality, program-management,
landing) and the judgment payloads; exec-report — build the
hourly exec-report payload from the verified state as a full
visible message for Brandon. The workflow sends no messages, it
returns the payloads and the launcher sends them.

**Judgment.** The Director decides in its session and carries
the judgment in the input (`run.judgments`: {lead, reportPath,
verdict "top-grade"|"warning", taskId, origination}) — the
workflow verifies each judgment (names the report file + the
lead + an allowed verdict + a task id cited in the report) and
records it; a judgment citing a task id the report never
mentions refuses the round loudly, naming the uncited id. A
report with no judgment is SURFACED (recorded, relayed as
awaiting judgment, never judged by the workflow — the workflow
never invents a judgment). A live decide trap for the judgment
is a follow-up, not built here.

**The report-worker fix.** A handoff's arrival is verified
from the chat's turns by `verifyHandoffArrival(turns,
handoffId)`: a handoff's arrival is a chat turn (the turn's seq
+ timestamp); the handoff id is matched as a token in the turn's
text; the FIRST turn carrying it governs; a handoff with no turn
is "not arrived", never arrived with an invented timestamp. The
recorded misread (Nov 25, ~08:27 PST): the report worker read
Fleet Ops' 07:19 report and invented "07:00:09" for the 06:52
check handoff, claiming it "did arrive (07:00:09)" when the
timestamp does not appear in Fleet Ops' report at all and the
Director verified by grep that the handoff never arrived. The
Nov 25 case is the §D replay: the report prose claiming
arrival, no turn carrying the handoff, must return "not arrived".

**Record + resume.** `DirectorLoopRecord` at
`<stateDir>/director-loop/<roundId>.json` (round id
`director-loop-<YYYY-MM-DD>-<HHMM>` from run.now, or
input-carried); atomic write (chunked base64 traps + rename +
read-back, the dispatch pattern) + read-back; a re-run resumes
at the first unrecorded step (a "surfaced" step counts as
recorded). A merge delivery with verdict "failed" records the
merge as failed — the round reports the failure, it does not
claim a landing; a missing/unparseable delivery file refuses
the verify step loudly. Cancel is check-then-act before any
step (`cancelCheckScript` + `parseRunStatus` on queue.json).
Dry-run plans and writes nothing.

**Trigger.** The Director's loop, driven as a job by the
Director's launcher after a merge delivery lands and the
leads' hourly reports are in. One run drives one round (one
hour); a round that is cut short resumes from its record.

**Inputs.** `run.hour` (required), `run.now?`, `run.roundId?`,
`run.deliveryPath` (required), `run.issuesToClose?`,
`run.reportPaths?`, `run.judgments?` (the Director's
judgments), `run.claimedHandoffs?` (handoff ids whose arrival
the round claims — each is verified from `run.handoffTurns`),
`run.handoffTurns?` (the chat turns to verify against),
`run.linearBin?`, `run.landQueuePath?`, `run.maxSteps?`
(default 10), `run.dryRun?`, `run.runId?`.
`project.repo`, `project.stateDir`, `project.workDir`.
Reads go through exec traps in the dispatch pattern (the
delivery file, the report files, the land queue, 48KB bound);
the Linear close goes through the trap script
(`linearCloseScript` — one JSON summary line, the full
response in an out file, never across a trap boundary); record
writes are chunked base64 + rename + read-back, one per step,
so the record on disk is always the truth.

**Report.** Verdicts: `complete` (all five steps done),
`complete-with-surfaced` (done + surfaced covers all five with
surfaced > 0), `refused` (validation refusal, a refused step,
or a round that did not reach the exec-report step),
`dry-run`, `cancelled`. The report carries the round id, the
hour, the step counts, the merge check (verdict, applied vs
planned, conflicts, typecheck, suite, tier-1 counts, baseline
updated), the closed issues (each with the closure path:
linear or file-first), the judgments, the surfaced reports,
the landing report (four recipients, or null on a failed
merge), and the exec report (the full visible message for
Brandon, with every handoff arrival verified from the turns).
A refused round returns no landing report and no exec report.
Owner is required, never assumed from the launcher. A
null/absent run is refused, never dereferenced. Gate: `check`
— this file passes `agentts check`.

### 1.37 `library/four-alarm-check.ts` — fourAlarmCheck (the Fleet Ops four-alarm check as a lead workflow; BACKLOG.md heading 616, no Linear issue while the free-plan limit holds)

**What it does.** The Fleet Ops lead runs the four-alarm check by hand every 30 minutes: (1) is a build in flight — Implementation chat + land-queue.json; (2) is the next item briefed and ready the moment the current one lands — GOAL.md + the briefs; (3) is any lead idle over 30 minutes waiting on a person — all five lead chats; (4) time since the last landing against the ~7h bar in waking hours — Linear Done completions; plus the server health check and the PID watch line appended to server-pid-watch.txt. This workflow encodes the check as a standalone library workflow in four steps, in order: read-state — read the land queue (48KB bound), the tick state (state.json + the ledger's max-ts line), the server health (curl /health), the server PID (input-carried command), the boot id (/proc), and the previous PID-watch line; evaluate — evaluate the five alarms from the verified state (pure computation) + the PID classification + the parked determination; pid-watch — append the PID watch line (once — a re-run over a done pid-watch step appends nothing; append + read-back in one trap); report — build the check report + the Director message payload (on any trip) or the silent outcome (on all-clear). The workflow sends no messages; it returns the Director message payload on any trip (and null on all-clear) and the launcher sends it. On any trip, the message is plain, specific, with the numbers and who blocks what — even if the blocker is the Director. On a clean check, stay silent and append the PID watch line. The anti-noise rule: no landing and no build activity for over 12 hours is parked, not stalled — stay silent; if unsure, alarm. The workflow watches; it never restarts the server, recovers a VM, or files a P0. The lead chats, GOAL.md, and Linear are read by the launcher, not by the workflow: the launcher carries the newest turns, the primed state, and the last-landing time in the input; the workflow verifies from the carried state, never invents a turn, a landing, or a primed item. A field the launcher did not carry is recorded as "not carried" and its alarm evaluates to not-tripped with that reason — never tripped on an absence, never silent about the gap. A down server is a trip (the server-down exception), not a refusal. A VM replacement that interrupted a build in flight is an exception the Director is messaged about (the merge-dir check runs in the same turn, reporting the apply and the landing as two separate facts); a routine replacement is verified silently, never reported. The PID-watch (boot id across runs) is the AUTHORITATIVE source for whether a VM replacement occurred ([R-pid-watch-authoritative]): never classify from a wake-payload comparison; always compare the current boot id against the previous run's PID-watch record. The /health jobs/workers counters do NOT count the merge driver ([R-health-counters-not-driver]) — the workflow never concludes "no driver" from jobs/workers 0/0. The land-queue read bound is 49,152 bytes; the rotation trigger is 36,864 bytes. A land queue over the read bound is recorded and the Director message names it. The check record (`<stateDir>/four-alarm-check/<checkId>.json`, atomic chunked-base64 write + rename + read-back, one per step) is the durable state: a re-run resumes at the first unrecorded step, never re-appends the PID line. Owner is required, never assumed from the launcher. A null/absent run is refused, never dereferenced. Cancel is check-then-act. Dry-run plans and writes nothing.
Gate: `check` — this file passes `agentts check`.

### 1.38 `matrix` — the matrix fanout helper (backlog slice 10)

**What it does.** Fans one cell function out over the cartesian
product of named axes — agent variants x prompts is the canonical
use — with GitHub-Actions-style `maxParallel` / `failFast` policy,
built on the `all()` combinator. Cells are named deterministically
(`variant=opus, prompt=terse`, last axis varying fastest) and
results return in cell order. `maxParallel: N` runs waves of at
most N branches (one fork per wave; the journal's fork childRuns
length is the proof), the next wave starting after the previous
joins. Collect-all is the default: one `MatrixOutcome` per cell,
a failed variant never hiding the rest of the table.
`failFast: true` returns bare cells on success and throws the
first failure named (`matrix cell <name> failed: ...`, original
error name preserved), with wave siblings cancelled by the host
and later waves never starting.

**Contract.**

- Entry: `matrix(axes, fn, options?)` in `../src/agentts.ts`
  (all three agentts.ts copies, byte-identical).
- Traps inside `fn` extract at their workflow call sites and
  suspend as `all()` branch traps do; a job spec stays a string
  literal. `fn` gets a fresh JSON-clean combo copy (mutation is
  isolated) and its return is JSON-checked at the branch
  boundary.
- Validation is total and before any trap: 1-8 axes, axis names
  `/^[A-Za-z][A-Za-z0-9_-]*$/`, 1-64 JSON-clean duplicate-free
  values per axis, at most 256 cells, options carrying only
  `maxParallel` (integer >= 1) and/or `failFast` (boolean) — an
  unknown option key is refused named, never silently dropped
  policy.

**When to use it.** Variant/prompt/model evaluation tables and
any hand-rolled chunked `all()` loop. Hand-rolling waves loses
the named cells, the cancellation record, and the validation.

**State.** Tested (`tests/test-matrix.ts`, section `matrix`:
unit hostile battery + CLI submit/drive/result cross-process,
collect/fail-fast/decide/nested/mutate modes, journal fork-width
proof). Gate: via the test consumer.

### 1.39 `automation` — event-bus automations (backlog slice 11)

**What it does.** A persisted rule starts a workflow when a run
lifecycle event fires — the done event starts the next agent
action, with no polling and no tick timeout in the chain.
`agentts automation add <name> --on done --run <workflow>
[--input JSON] [--match-run-id ID] [--match-workflow PATH]`
stores the rule in `<state-dir>/automations.json`; firing
happens synchronously inside `Host.notifyEvent` in whichever
process emits the event (submit CLI, queue driver, worker
server driver), through the ordinary submit path. Events:
`run-submitted`, `workflow-completed` (alias `done`),
`workflow-failed`, `gate-held`, `gate-answered`,
`cost-budget-parked`, `timer-fired`, `run-cancelled` (manual
cancel and concurrency-group supersede both emit it).
Worker-pool events (`job-completed`, …) are refused named at
creation — they are not host lifecycle events and a rule on
them would silently never fire.

**Contract.**

- Input strings substitute `{{runId}}` / `{{event}}` /
  `{{workflow}}` / `{{status}}`; an unknown placeholder refuses
  at creation.
- The triggered runId is deterministic (rule + event + source
  run + trap), so a duplicate delivery of the same event starts
  nothing twice. Provenance (`rule`, `event`, `sourceRunId`,
  `depth`) rides the queue entry and `agentts query`; the
  triggered run inherits the source's owner and adapter, with
  `launchedBy: automation:<rule>`.
- Triggered runs drive in a follow-up pass of the same
  `queue run`, so A done -> B -> C completes in one drive.
  Chains depth-cap at 8; the cap, a firing failure, and a
  corrupt rule store are named in the source journal
  (`automation-failed`) and the rule's `lastError`, and never
  rewrite the source run's outcome.
- A rule fires only on events after it exists (no retro-fire);
  `automation list|remove|enable|disable` manages rules.
  Hostile creation (unknown event, bad/duplicate name, missing
  workflow, duplicated/missing flag values) refuses named,
  nothing written.

**State.** Tested (`tests/test-automations.ts`, section
`automations`: done chain, failed/cancelled/gate-held/
submitted triggers, hostile creation, disable/no-retro-fire,
depth cap, collision, firing-failure and corrupt-store
isolation, CLI cross-process with real exec).

### 1.40 `asset` — asset-triggered runs + backfill (backlog slice 12)

**What it does.** A watched data file is an asset: when its
content changes, a workflow starts — exactly once per change.
`agentts asset add <name> --watch <data-file> --run <workflow>
[--every 30s|15m|1h|1d]` records the file's sha256 as the
baseline in `<state-dir>/assets.json` (creation starts
nothing; the data as it stands is accounted for). Detection
is by content hash, not mtime, and the baseline persists, so
a change made while no process was running is caught
cross-shift by `agentts asset check` or by the check
`queue run` performs before driving — the triggered run then
drives in the same pass. No polling daemon, no tick timeout.

**Contract.**

- The change runId is deterministic (asset + change sequence
  + new hash): a check that crashes after submitting finds
  the existing run and starts nothing twice, concurrent
  checks start one run, and flipping the data back is a new
  sequenced change, never swallowed by an old hash.
  Provenance (`asset`, `kind`, `hash`, `previousHash`, `seq`)
  rides the queue entry and `agentts query`;
  `launchedBy: asset:<name>`, owner from `--owner`. Input
  strings substitute `{{asset}}` / `{{watchPath}}` /
  `{{hash}}` / `{{previousHash}}` / `{{kind}}` /
  `{{intervalStart}}` / `{{intervalEnd}}`; an unknown
  placeholder refuses at creation.
- `--every` cuts time into epoch-aligned partition intervals.
  Intervals that complete unchecked are missed: the next
  check backfills them oldest-first (capped per check,
  remainder named), one deterministic run per interval,
  `missed: true` in provenance, before starting any current
  change. `agentts asset backfill <name> --from ISO --to ISO`
  materializes a named range the same way (`missed: false`):
  already-materialized intervals skip named, re-running
  starts nothing twice, and unaligned / empty / over-cap
  ranges refuse named before anything starts.
- A failure (deleted data file, runId collision, input the
  workflow refuses) is named in the check outcome and the
  asset's `lastError`, advances neither baseline nor
  coverage past the failed item, and retries on the next
  check; one asset's failure never blocks another's. A
  disabled asset accounts nothing — re-enabling fires the
  accumulated change/missed intervals. A corrupt asset store
  is named and never breaks queue driving; list/add refuse
  without overwriting it.

**State.** Tested (`tests/test-assets.ts`, section `assets`:
change-once cross-shift + same-pass drive, flip-back,
explicit + missed backfill named, hostile creation/backfill,
failure isolation/retry, collision, disable/enable, corrupt
store, concurrent checks, CLI cross-process with real exec).

### 1.41 detached child workflows + parent-close policy (backlog slice 13)

**What it does.** `run({ workflow, input, parentClosePolicy })`
starts a child workflow as its OWN queued run and returns a
`ChildHandle` immediately (`run<ChildInput, ChildHandle>(...)`)
instead of suspending the parent until the child settles (the
synchronous form, no policy). The parent may close — done,
failed, or cancelled — while the child is still live; the
policy (Temporal's ParentClosePolicy) says what happens then:

- `terminate` — the child is cancelled hard at parent close:
  queue entry flipped cancelled with a named reason, park
  records dropped, it never drives again, no cleanup runs.
  Its own detached children get their policies applied in
  turn.
- `request-cancel` — cancellation is requested at parent
  close (visible as `cancelRequested` on `agentts query`) and
  delivered into the child at its next queue drive as a
  catchable `CancellationError` at its suspended trap:
  cleanup traps run, a child that returns finishes done, one
  that lets it propagate ends cancelled. A child that never
  started is cancelled outright, named (nothing to clean up).
- `abandon` — the child is left alone and drives to its own
  outcome independently, cross-shift.

**Contract.** The policy is required to detach — there is no
silent-orphan default; a garbage policy is refused named
before anything starts, through `run()` and through a direct
`trap("run", ...)` alike. The policy must be a string literal
at the call site (the extractor keys detached sites
`run-detached:<workflow>`, apart from the synchronous
contract, so one parent may both await and detach the same
child file). The child runId is the deterministic
`<trapId>/child`: a parent re-dispatch finds the existing
child and returns its handle, never starts a second; a
runId collision with a run that is not this parent's child
is refused named. Provenance (parent, trap, policy, depth,
and the action taken at parent close) rides the child's
queue entry — the durable record, so a parent that closes in
a process that dies before applying the policy is reconciled
by the next `queue run`, exactly once (`parentClosed` is the
applied marker). A detached child held at a gate does not
hold its parent. Owner/launcher/adapter inherit from the
parent. Detached-child chains are depth-capped at 8, refused
named. `agentts query <parent>` lists children with policy,
status, and parent-close action; `query <child>` carries the
provenance.

**State.** Tested (`tests/test-child-policy.ts`, section
`child-policy`: abandon same-pass + sync coexistence,
terminate unstarted/held/parent-failed/superseded,
request-cancel cleanup/uncaught/never-started, hostile
policies, reconcile cross-shift, nested chain + depth cap,
already-terminal, exactly-once, CLI cross-process with real
exec).

### 1.42 `schedule` — durable timers + schedules (backlog slice 14)

**What it does.** A deadline is a durable object:
`agentts schedule add <name> --run <workflow> (--at <ISO> |
--in <duration> | --every <duration>)` persists the next
firing instant in `<state-dir>/schedules.json` (creation
starts nothing). When it comes due — however long no
process was running, kills and downtime included — the
first check starts the workflow exactly once:
`agentts schedule check`, or the check `queue run`
performs before driving, so the triggered run drives in
the same pass. No polling daemon, no tick timeout.

**Contract.**

- `--at`/`--in` is a one-shot timer: it fires once, is
  marked complete, and can never fire again (re-enabling a
  completed timer refuses named). A past `--at` refuses at
  creation — it would fire on the next check, almost
  certainly a typo. `--every` fires on epoch-aligned slots
  (hourly on the hour); slots that pass unchecked are
  missed, never dropped: the next check fires them
  oldest-first, one run per slot, `missed: true` in
  provenance, capped per check with the remainder named.
- The triggered runId is deterministic (schedule + firing
  sequence + scheduled instant): a check that crashes
  after submitting finds the existing run and starts
  nothing twice; concurrent checks start one run.
  Provenance (`schedule`, `kind`, `scheduledFor`, `seq`,
  `missed`) rides the queue entry and `agentts query`;
  `launchedBy: schedule:<name>`, owner from `--owner`, and
  a `timer-fired` lifecycle event fires on each firing
  (automations chain off it). Input strings substitute
  `{{schedule}}` / `{{kind}}` / `{{scheduledFor}}` /
  `{{firedAt}}` / `{{seq}}` / `{{missed}}`; an unknown
  placeholder refuses at creation.
- A failed firing (runId collision, input the workflow
  refuses) is named in the check outcome and the
  schedule's `lastError`, advances `nextFireAt` past
  nothing, and retries on the next check; one schedule's
  failure never blocks another's. A disabled schedule
  accounts nothing — re-enabling fires the accumulated
  due slots. A corrupt schedule store is named and never
  breaks queue driving; list/add refuse without
  overwriting it.
- In-workflow timers are durable the same way: a driver
  killed mid-`sleep`/`cron` (real clock) wakes on restart
  from the recorded deadline — immediately when the
  deadline passed while it was dead, never re-waiting the
  full duration — and the `timer-fired` wake (journal
  marker + event, keyed by trap) fires exactly once
  across kills. `agentts query` shows the pending timer
  and whether it is overdue. Garbage timer args (negative
  or over-horizon sleep, non-ISO cron) refuse named as a
  catchable `TimerRefusal` throw, never silently coerced.

**State.** Tested (`tests/test-schedules.ts`, section
`schedules`: one-shot cross-shift + same-pass drive,
recurring missed slots, hostile creation, disable/enable,
failure isolation, collision, corrupt store, concurrent
checks, sleep + cron SIGKILL wake-once with automation,
hostile timer args, CLI cross-process with real exec).

### 1.43 streaming trap output + `subscribe` (backlog slice 15)

**What it does.** A trap that opts in with `stream: true`
(exec or job) emits its output while it runs, not only at
terminal: `trap-progress` events are appended live to the
run's journal, and `agentts subscribe <runId>` tails them as
JSONL — live mid-trap, replayed after the run settles, or
resumed with `--after <seq>` from the last seq seen. The
journal file is the stream, so a subscriber (or driver)
that dies loses nothing already emitted and a resume
duplicates nothing. `agentts query` carries the progress
summary (`count` / `lastSeq` / `dropped` / `last`), read
from the journal file so it is live cross-process while
the driver is still blocked in the trap.

**Contract.**

- Exec: stdout lines stream as `stream: "stdout"`, stderr
  lines as `stream: "stderr"`, a partial final line as a
  last event. Job (direct worker): stderr lines prefixed
  `agentts-progress: ` are consumed as progress
  (`stream: "progress"`, `data` when the payload is JSON,
  else `line`) and removed from the terminal stderr; other
  stderr lines stream as `stream: "stderr"` and stay in
  the capture; stdout is the result channel and is never
  streamed. Pool jobs already journal mid-flight
  transitions (`job-nudged` / `job-requeued` /
  `job-attempt`). Mock/canned answers stream nothing.
- The terminal result is byte-identical to the batch path
  (stdout/stderr/exitCode, job value, partial tail,
  failing exec) — progress is a side channel, never part
  of the result. The command never sees the journal path,
  so it cannot forge progress or lifecycle events; a
  forged/corrupt/partial journal line is named
  `subscribe-corrupt` by the subscriber, never emitted,
  and the stream continues.
- Caps keep hostile output from bloating the journal: at
  most 512 progress events per trap, each line truncated
  to 4096 chars (`truncated: true` + `lineChars` named),
  lines past the cap counted in one
  `trap-progress-dropped` event. Terminal capture keeps
  its existing bound, exact.
- `stream` is opt-in and boolean-only: a non-boolean, or
  `stream: true` on a gate/decide/sleep/cron/run trap,
  refuses named before dispatch — never coerced, never
  silently batch. With `cache: true` a cache hit emits no
  progress (nothing ran; the hit is named as before).
  Subscribe ends with `subscribe-terminal` naming the
  run's status (exit 0); `--timeout-ms` bounds the wait
  with `subscribe-timeout` naming `lastSeq` to resume
  from (exit 2); unknown run and garbage flags refuse
  named (exit 1).
- A driver killed mid-stream leaves the emitted progress
  in the journal; the next drive re-dispatches the trap
  (at-least-once, as exec/job already are) and seq
  continues monotonic — never renumbered.

**State.** Tested (`tests/test-streaming.ts`, section
`streaming`: live exec + job progress seen while the
driver is blocked, batch-twin terminal identity,
replay/resume/query, flood caps, failing exec, hostile
subscribe flags and stream args, corrupt journal,
SIGKILL cross-shift + restart, mock zero-progress, CLI
cross-process with real exec).

### 1.44 typed artifacts by name (backlog slice 16)

**What it does.** A workflow publishes a typed output under
a name — `putArtifact<Report>({ name: "report", value })` —
and another workflow consumes it by that name —
`getArtifact<Report>({ name: "report" })` — from a later
run, another process, or after a restart, instead of
threading the value through run inputs or hand-managed
files. The host owns the store (`<stateDir>/artifacts/`,
one JSON file per name); the trap is host-owned like
sleep/run, so every adapter (mock included) passes real
values through the one store. `agentts artifact
list|get|put` reads and writes the same store from the
CLI, and `agentts query` names the artifacts a run
put/got.

**Contract.**

- Two-sided typing: the host validates the value against
  the producer's extracted type at put and against the
  consumer's extracted type at get. A consumer whose type
  drifted gets a catchable `ArtifactTypeMismatch` naming
  both types and the schema issues — the value is never
  delivered unvalidated. A CLI put is untyped JSON
  (`typeName: null`); a workflow get still enforces its
  type. The name must be a string literal: it is the
  contract identity (`artifact-put:<name>` /
  `artifact-get:<name>`), like a job's spec. Names match
  `/^[A-Za-z][A-Za-z0-9_-]*([./][A-Za-z0-9][A-Za-z0-9_-]*)*$/`.
- Every put appends a version (monotonic per name, content
  hash chained to the previous version, producer run/trap
  + type + schema hash recorded) and returns the
  `ArtifactRef`. Get reads the latest by default;
  `{ version: N }` pins one. Retention keeps the last 32
  versions; a pruned/absent pin refuses named, never
  silently serves the latest. Values cap at 1 MiB of JSON
  (put a file reference instead).
- A missing, corrupt, or tampered artifact refuses named
  (`ArtifactRefusal`, catchable) on get, list, and put —
  the history is never silently reset or served as a
  guess. A put re-dispatched after a crash (same trap,
  same value) is idempotent: it returns the version it
  already wrote, so a driver killed between the store
  write and the resume does not fork the history.
- Both sides journal (`artifact-put` / `artifact-get`
  with name, version, hash, type), so the pass is
  provenance in the run record, not a side channel.

**State.** Tested (`tests/test-artifacts.ts`, section
`artifacts`: round-trip cross-process, versions + pinned
get + hash chain, drifted-consumer mismatch, hostile
put/get/name/direct-trap, CLI put/get/list + hostile
flags, corrupt store, SIGKILL cross-shift + restart with
exactly one version, mock round-trip, retention/oversize
units).

### 1.45 saga compensation hooks (backlog slice 17)

**What it does.** `saga(name, (s) => { ... })` wraps a
multi-step agent action with rollback: each
`s.step({ name, do, compensate })` registers its
compensation hook as it succeeds, `s.onCompensate(name,
fn)` registers a bare hook, and any throw inside the body
— a step failure, a trap failure, a delivered
`CancellationError` at a gate — runs every registered
compensation in exact reverse registration order, then
rethrows the original error unchanged. Agent rollback on
failure, proven by the counter-file order in the suite.

**Contract.**

- Success runs no compensation and returns the body's
  value. A step that throws is not compensated (it never
  registered) unless it set `compensateOnFailure: true`,
  which registers before running for partial effects —
  that hook receives `undefined` and must be idempotent.
- A compensation that throws never stops the remaining
  rollback: all are attempted, then `SagaError` names the
  original failure and every compensation failure
  (`failures: [{name, errorName, errorMessage}]`) — neither
  masks the other. All compensations succeeding rethrows
  the original error as-is.
- Nested sagas roll back inner-first, then outer. Names
  match `/^[A-Za-z][A-Za-z0-9_-]*$/`, step/hook names are
  unique per saga, at most 64 compensations; malformed
  registrations refuse named `SagaRefusal` before the step
  runs, and registering after the saga closes refuses too.
- Durability is the trap journal's: step/compensation
  traps replay on restart, so a driver killed
  mid-compensation resumes the rollback — completed
  compensations are not re-executed, the in-flight one is
  at-least-once (hooks must be idempotent). Host-owned
  marker traps journal `saga-*` transitions
  (begin/step/hook/compensate/compensated/
  compensation-failed/done/failed) on every adapter, mock
  included; `agentts query` lists them under `sagas`.

**State.** Tested (`tests/test-saga.ts`, section `saga`:
success no-undo, exact reverse order, compensation-failure
aggregation, compensateOnFailure partial step, nested,
hostile refusals, SIGKILL mid-compensation cross-shift,
mock markers, request-cancel gate rollback).

### 1.46 secrets + environments (backlog slice 18)

**What it does.** Named targets with env-only secret
injection and host-enforced protection, GHA-environments
style. Define a target once —
`agentts env add prod --protected --secret API_KEY=PROD_API_KEY`
— then a workflow names it on an exec trap:
`exec({ cmd, environment: "prod", secrets: ["API_KEY"] })`.
The store (`<stateDir>/environments.json`) holds secret
REFERENCES (injected name -> host env var name), never
values; a literal value where a host var name belongs is
refused named.

**Contract.**

- Injection is env-only: the host reads each value from
  its own process env at dispatch and merges it into the
  exec child's environment (`TrapContext.env`) — nowhere
  else. The value never crosses into the workflow, journal,
  queue, snapshot, or trap cache; occurrences in
  stdout/stderr (and any later journal event for the run)
  are masked to `***` before recording/resume. A command
  that transforms the value can still exfiltrate it — the
  same limit GHA masking has.
- Declared host variables are stripped from every other
  exec/job child environment: children inherit the
  driver's env by default, and without the strip any plain
  exec could read what the gate protects.
- A protected target is a host-enforced gate: the first
  exec naming it in a run holds (no adapter auto-answers,
  `--gates auto` and mock included) until deliver-gate /
  inbox resume answers exactly yes/no. The value is not
  read before approval. Approval is journaled
  (`environment-approved`) and covers the run across
  kills/restarts; denial refuses that exec named
  `EnvironmentRefusal` and the next exec gates again.
  `agentts query` lists touches under `environments`
  (names only).
- Fail-closed refusals, all named `EnvironmentRefusal`,
  nothing dispatched: unknown environment, undeclared
  secret, unset/empty host variable, secrets without an
  environment, duplicates/garbage names, `cache: true` or
  `stream: true` combined with secrets, environment/
  secrets on any non-exec trap (a secret handed to an
  agent job is a leak), and a corrupt store (plain execs
  fail closed too — the host cannot know what to strip).

**State.** Tested (`tests/test-environments.ts`, section
`environments`: CLI add/list/remove + hostile flags,
unprotected inject + masking + strip, protected gate
hold/deny/approve/no-re-gate, hostile workflow refusals,
mock gate hold, SIGKILL after secret exec cross-shift,
corrupt-store fail-closed; secret absent from journal +
state-dir grep in every section).

### 1.47 versioning patch + continue-as-new + search attributes (backlog slice 19)

**What it does.** The three Temporal mechanisms a long
agent run needs to evolve and stay queryable, via one
host-owned `lifecycle` trap (every adapter, mock
included) behind five `agentts.ts` helpers:

```ts
if (patched("v2-scoring")) { /* new branch */ }
else { /* old branch */ }
const v = getVersion("scoring", DEFAULT_VERSION, 2);
upsertSearchAttributes({ team: "platform", attempt: 2 });
return continueAsNew<NextInput>({ input: nextState });
```

**Contract.**

- **Patch.** A submitted run executes its frozen copy, so
  editing the file never changes an in-flight run — the
  old branch matters when a run's lineage replays under
  new code. The first `patched`/`getVersion` decision is
  recorded as a journal `version-marker` and returned
  verbatim thereafter (restart, fork seed, replay). A
  fresh run takes the new branch (`maxSupported`); a fork
  or replay whose source history has no marker for the
  change id is pre-patch history and takes the old branch
  (`DEFAULT_VERSION` = -1, `patched()` false), so
  replaying a recorded run against patched code
  reproduces its recorded trap sequence. A fork inherits
  a source marker recorded after its boundary. A
  continue-as-new successor is a new run and takes the
  new branch — CAN is the migration path off old code.
  `deprecatePatch(id)` makes the new code unconditional
  once old lineage is gone; deprecating while a recorded
  old marker is live refuses named. A recorded version
  outside `[minSupported, maxSupported]` refuses named
  `VersionRefusal` — the branch is never guessed.
- **Search attributes.** Typed key-values
  (`string | number | boolean | string[]`, at most 32
  keys / 8KiB — an index, not a payload) set at submit
  (`--search-attr team=platform`, `--search-attr
  attempt:=2` for typed values), upserted in-workflow
  (`null` deletes), inherited by CAN successors and
  forks (not replays — eval artifacts), and found with
  `agentts search --attr team=platform [--status done]`
  (predicates AND, exact match, keyword lists match on
  containment). `agentts query` shows the current map.
  Malformed keys/values/flags refuse named
  `SearchAttributeRefusal`, nothing written.
- **Continue-as-new.** `continueAsNew({ input, workflow?,
  searchAttributes? })` ends this run's history and
  enqueues a successor with fresh history: the same
  workflow file re-frozen as it stands now (edits since
  submit are picked up), or the named successor workflow.
  The successor inherits adapter, owner/launcher,
  priority, keep, cost cap, concurrency group (without
  cancel-in-progress), and search attributes merged with
  the spec's overrides; its runId is deterministic
  (`<runId>-can-<generation>`, generation capped at 100)
  so a crash/re-dispatch reuses the one successor, and
  it drives in the same queue run's follow-up pass.
  Return the result immediately — any later trap in the
  continued run (saga markers excepted) refuses named
  `ContinueAsNewRefusal`. A successor input the entry
  contract refuses, or a missing successor workflow,
  refuses named with no successor enqueued, catchable so
  the run can finish another way. `query` names the link
  both ways (`continuedAsNew` / `continuedFrom`) and
  lists version markers under `versions`.

**State.** Tested (`tests/test-versioning.ts`, section
`versioning`: fresh new branch + `getVersion` marker,
legacy replay old branch + fork marker seed/inherit,
deprecate fresh + old-lineage refusal, submit/upsert/
search/query attributes, CAN chain gen0->gen1->gen2 in
one queue run with inherited attributes, hostile
ids/bounds/attrs/direct-trap/CLI refusals, trap-after-CAN
and bad-successor-input refusals, SIGKILL after
patched+upsert cross-shift, mock host-owned).

### 1.48 namespaces — per-project isolation (backlog slice 20)

**What it does.** One state dir serves several projects
(AgentTS, CAMwise, household). A namespace is the
isolation boundary between them, Temporal-style: every
run belongs to exactly one namespace, and a caller in one
namespace cannot see or cancel another's work.

```sh
agentts namespace add camwise --description "CNC CAM"
agentts run wf.ts --namespace camwise
agentts queue run --namespace camwise   # drives only camwise
agentts cancel <runId> --namespace camwise
# or ambient: AGENTTS_NAMESPACE=camwise (a lead session sets it once)
```

**Contract.**

- **Registry.** `agentts namespace add|list|remove` over
  `<stateDir>/namespaces.json`. `default` always exists
  and holds every pre-slice-20 run/record (an absent
  namespace field IS default; nothing is migrated). Any
  other namespace must be created first — operating in an
  unregistered one refuses named, so a typo cannot open a
  fresh silo. Removing refuses while the namespace still
  holds runs/rules/schedules/assets/environments/
  artifacts (counts named); a corrupt registry fails
  closed for every caller, default included.
- **No cross-see.** Runs, parked inbox decisions, search,
  deliveries, watchdog pending, artifacts, environments
  (secret references + protected gates), automation
  rules, schedules, assets, and from-chat approvals are
  all scoped. Another namespace's runId answers exactly
  like an unknown runId on query/result/status/subscribe/
  budget/profile/fork/replay — no status, owner, workflow,
  or namespace named, so probing confirms nothing.
- **No cross-cancel / cross-drive.** Cancel, inbox
  cancel/resume, deliver-gate, signal, queue keep, and
  budget changes refuse cross-namespace with the run
  untouched; `queue run` drives (and repairs) only its
  namespace's runs. Concurrency groups and idempotency
  keys are per-namespace lanes/keys; cancel-in-progress
  never supersedes across the boundary.
- **Inheritance.** Detached/sync children, forks, replays,
  continue-as-new successors, and automation/schedule/
  asset triggered runs stay in the namespace that started
  them. There is no cross-namespace submit or start.
- **Limits, stated plainly.** RunIds stay globally unique
  (journals/blobs key on them): a collision with another
  namespace's run refuses generic already-exists, naming
  neither status nor namespace. A namespace registered
  without a token is accident isolation only — anyone
  with state-dir access can pass `--namespace`; register
  it with a token for authentication (§1.64). The driver
  lock stays per state
  dir, so two namespaces' queue runs serialize. The
  worker server enforces namespaces server-side since
  next-slices slice 4 (§1.53).

**State.** Tested (`tests/test-namespaces.ts`, section
`namespaces`: registry add/list/remove + unregistered
refusal + ambient env, no-cross-see/cancel matrix from
default and a sibling namespace, gate/signal/inbox
isolation, per-namespace groups/keys + generic collision,
artifacts/environments same-name coexistence, automation/
schedule/asset firing only at home, child/CAN/fork
inheritance, from-chat approval per-namespace, hostile
flags + corrupt registry, SIGKILL mid-exec cross-shift,
mock leg).

### 1.49 run timeline — plain-words CLI only (backlog slice 21)

**What it does.** The run timeline UI is demoted to a
plain-words CLI verb — there is no timeline web/UI surface.
`agentts timeline <runId>` prints what happened, in the
order it was recorded, from the same records `agentts
status` reads (latest queue entry + journal):
`agentts profile` remains the detailed profiler view.

```sh
agentts timeline <runId> [--namespace NAME] --state-dir ./.agentts-state
```

**Contract.**

- **Plain words, recorded order.** Each step the workflow
  asked for (command, decision, human checkpoint, named
  output pass, rollback checkpoint, lifecycle step, child
  run, wait) with its duration when the journal proves one,
  every retry and failure named — including a command's
  non-zero exit code and stderr, which `status` now counts
  as a step error too, so the two verbs never disagree.
  Artifact publish/read, saga transitions, branch markers,
  search-label updates, environment approval/denial (never
  secret values), continue-as-new, timers, cancellation,
  and cost-budget parks render as sentences, not event keys.
- **Attempts are history.** Every recorded attempt under
  the run id is shown; earlier attempts are labelled
  history and the closing `status:` line (from the same
  summary `status` prints) reflects the latest segment.
  A held checkpoint's re-dispatch after the human answer
  is the designed resume, named as such — not a retry;
  the gate wait itself is timed and named.
- **Bounded, honest records.** Rendering caps at 200
  entries with the overflow named; totals cover every
  recorded event. Missing/corrupt/partial records are
  named, never crashed on and never papered over: unknown
  run exits 1, a failed run's timeline exits 0 (a
  successful read), a corrupt queue degrades to a named
  journal-only timeline at exit 1, corrupt journal lines
  and backwards clocks are named with durations shown as
  not recorded rather than guessed. Recorded strings are
  whitespace-collapsed so they cannot forge timeline or
  status lines. Parallel-branch steps live in separate
  journals and are pointed at `agentts profile`.
- **Namespace-scoped like status.** Another namespace's
  runId reads exactly like an unknown run — no workflow,
  status, or namespace named. Hostile CLI (no/two run ids,
  unknown flags, dup `--namespace`) refuses named.

**State.** Tested (`tests/test-timeline.ts`, section
`timeline`: story run held/done with order + durations +
recovered failure, failed/queued/unknown exits, namespace
no-leak + ambient, hostile CLI, hostile hand-written
records incl. bounded rendering and corrupt queue, SIGKILL
mid-exec cross-shift with exactly-once restart, mock leg).
This is the last slice of the Dec 22 backlog sequence.


### 1.50 concurrency pools + rate limits (next-slices slice 1)

**What it does.** A pool caps how many agent runs of one
kind may be active at once and how many may start per
window, so a fan-out of reviewers/builders cannot stampede
a downstream limit. Excess runs queue FIFO, named — never
failed, never silently dropped.

```sh
agentts pool add reviewers --limit 2 --rate 10 --per 1h \
  --workflow workflows/review.ts --state-dir ./.agentts-state
agentts run workflows/review.ts --state-dir ./.agentts-state   # joins automatically
agentts run other.ts --pool reviewers --state-dir ./.agentts-state
agentts pool list [--json] --state-dir ./.agentts-state
agentts pool remove|enable|disable <name> --state-dir ./.agentts-state
```

**Contract.**

- **Type binding.** `--workflow PATH` binds the pool to a
  workflow type: every submit of that workflow joins
  automatically (hand, automation, schedule, asset,
  webhook), so the cap cannot be dodged by forgetting
  `--pool`. One pool per workflow type per namespace; an
  explicit `--pool` wins over the binding, and naming a
  pool bound to a different workflow refuses named.
- **Limit = active.** Running + gate-held runs occupy
  slots. Admission is decided at drive time in strict FIFO
  enqueue order inside the pool; a waiting run carries
  `poolWait {reason, detail, position}` on its queue entry
  (named in `queue list`, `query`, drive output, and a
  `pool-wait` journal event while waiting; `poolAdmittedAt` on admission).
  `--wait` on a pool-queued run exits 2 naming the wait.
- **Rate = first starts.** At most `--rate` first starts
  per rolling `--per` window, persisted in
  `<stateDir>/pools.json` so the cap holds cross-shift: a
  start past the cap is refused named (`rate-limited`,
  `retryAt`, pool `lastRefusal`) and stays queued; a resume
  after a gate answer or driver kill is not a new start
  and never recounts. Detached children do not inherit a
  pool (a held parent would deadlock a limit-1 pool); they
  join only through their own type binding.
- **Fail-closed, per-namespace.** A corrupt store refuses
  named for pool verbs, submits, and pooled drives (queued
  runs wait `pool-store-corrupt`). Disable pauses new
  starts and refuses submits; remove refuses while live
  runs reference the pool. Pools live in the caller's
  namespace like rules/schedules.

**State.** Tested (`tests/test-pools.ts`, section `pools`:
limit-2 type-bound FIFO queueing with held slots, rate cap
refusal + window-pass admission, explicit/mismatch/
disable/remove, hostile flags + corrupt store, namespace
scoping, SIGKILL mid-exec cross-shift with no start
recount, mock leg, `--wait` exit 2).


### 1.51 webhook event triggers (next-slices slice 2)

**What it does.** An external system delivers a JSON event
and a workflow starts — validated, exactly once per event.
Automations chain internal lifecycle events; webhooks are
the inbound edge for everything outside (CI, alerts,
another agent system).

```sh
agentts webhook add ci --run workflows/triage.ts \
  --event-type ci.failed --require id:string,repo:string \
  --secret-env CI_WEBHOOK_SECRET --state-dir ./.agentts-state
agentts webhook deliver ci '{"type":"ci.failed","id":"evt-1","repo":"x"}' \
  --signature <hmac-sha256-hex> --state-dir ./.agentts-state
# or: POST /webhook/ci on the worker server, raw JSON body,
# X-AgentTS-Event-Id / X-AgentTS-Signature headers
agentts webhook list [--json] --state-dir ./.agentts-state
agentts webhook remove|enable|disable <name> --state-dir ./.agentts-state
```

**Contract.**

- **One delivery path.** CLI `deliver` and worker-server
  `POST /webhook/<name>` (201 started / 200 duplicate /
  400 refused) share `Host.deliverWebhook`; semantics
  cannot drift. Delivery submits; the run drives on the
  next queue run like every triggered run. The worker
  server delivers into the default namespace.
- **Validated, refused named.** Payload must be a JSON
  object ≤64KiB; `--event-type` pins `payload.type`;
  `--require field:type,...` pins required typed fields
  (nested paths with dots); the workflow input type is the
  final validator. Default input is the payload itself;
  `--input` templates carry `{{webhook}}` `{{eventId}}`
  `{{eventType}}` `{{payload.<path>}}` (missing path
  refuses). `--secret-env HOST_VAR` requires an
  HMAC-SHA256 signature over the raw bytes keyed by that
  env var — value read at delivery, never stored or
  journaled; unset var fails closed.
- **Idempotent.** Event id from `--event-id` / header,
  else `payload.id`/`eventId`/`idempotencyKey`, else the
  payload hash. The deterministic runId + queue-entry
  provenance are the exactly-once record: duplicate
  delivery returns the existing run named; same id with a
  different payload conflicts named. Refusals record
  `lastError` on the webhook. Per-namespace like rules.

**State.** Tested (`tests/test-webhooks.ts`, section
`webhooks`: CLI + HTTP delivery, template/payload input,
dedup + conflict, signature good/missing/wrong/unset with
secret absent from the state dir, hostile payloads +
creation flags + corrupt store, namespace scoping,
SIGKILL cross-shift, mock leg).


### 1.52 deadline-forecast alerts (next-slices slice 3)

**What it does.** A run carries a deadline; the host
forecasts its finish from profiler rates and alerts
*before* the miss, while the agent can still act.

```sh
agentts run wf.ts --deadline-in 30m --warn-before 5m --state-dir ./.agentts-state
agentts deadline <runId> --at 2026-12-23T09:00:00Z --state-dir ./.agentts-state
agentts forecast [<runId>] [--json] --state-dir ./.agentts-state
agentts forecast check --state-dir ./.agentts-state   # exit 2 while at risk
```

**Contract.**

- **ETA from profiler rates.** Median total wall time of
  the workflow's completed runs (journal span) and the
  run's observed trap rate against the median trap count;
  ETA is the later candidate. No completed history = ETA
  unknown, named — never invented; a deadline inside the
  warn window with an unknown ETA still alerts at-risk.
- **Levels + once-per-escalation alerts.** on-track /
  at-risk / forecast-miss (ETA past the deadline, deadline
  still ahead — the pre-miss alert) / overdue / unknown /
  settled (beat or missed, named). An alert fires once per
  level escalation per deadline: `deadline-alert` journal
  event, `deadlineAlert` on the entry (query/forecast/
  watchdog surface it), named stderr, and a
  `deadline-forecast` event-bus event automation rules can
  chain on — the agent is notified through the same bus as
  gate-held.
- **No daemon.** Checks run before queue drives and on
  `forecast check`; a run crossing into forecast-miss
  mid-drive alerts at the next check/drive. Deadline +
  alert state ride the queue entry, history rides the
  journals — cross-shift by construction. Garbage,
  terminal-run, and cross-namespace deadline sets refuse
  named.

**State.** Tested (`tests/test-deadlines.ts`, section
`deadlines`: seeded profiler history forecasts a miss
pre-miss with automation notification, at-risk/on-track/
settled, unknown-ETA honesty, hostile flags, drive-time
check, SIGKILL cross-shift, mock leg).

### 1.53 worker-server namespaces (next-slices slice 4)

**What it does.** The worker server enforces the §1.48
namespace boundary server-side: runs, job queues, and
dispatch quotas are scoped to the namespace each request
selects, so one project's tick agent / pool workers can
neither see nor cancel another project's server-side work.

```sh
curl -H 'X-AgentTS-Namespace: camwise' localhost:18741/queue/list
curl 'localhost:18741/jobs?namespace=camwise'
curl -X POST localhost:18741/queue/run -d '{"namespace":"camwise"}'
agentts worker status --namespace camwise
agentts worker cancel <jobId> --namespace camwise
```

**Contract.**

- **Selection.** Header `X-AgentTS-Namespace`, `?namespace=`,
  or a body `namespace` field (webhook delivery: header/query
  only — payload fields are data). Present selections must
  agree; garbage/unregistered/conflicting refuse 400 named
  `NamespaceRefusal`; absent = `default`, so legacy callers
  are untouched. A corrupt registry fails closed for every
  caller, default included.
- **Jobs/workers/names/gates/events.** A job is stamped at
  enqueue with the selected namespace and checked against
  its run's recorded namespace (enqueue/gate-notify for
  another project's run refuse with the unknown-run words).
  `/jobs`, job-status, cancel, heartbeat, complete,
  register/list/close worker, names, owners, gates, and
  tick event drain are scoped; cross-namespace answers
  exactly like unknown (404, no status/owner/namespace
  named). `get-job` claims only its namespace's jobs.
  Worker ids, named-agent names, and trapIds stay globally
  unique — cross-namespace reuse refuses generic 409.
- **Driver endpoints.** Queue list/run (the child drive
  carries `--namespace`), deliver-result, deliveries,
  deliver-gate, escalate, reassign-run, webhook delivery,
  and event ingest all operate in the selected namespace
  via a per-request driver Host. Tick pending is
  per-namespace. The muse adapter presents the run's
  namespace (TrapContext) on enqueue/job-status/cancel/
  gate-notify; CLI worker verbs and the worker scripts
  take `--namespace` / `$AGENTTS_NAMESPACE`.
- **Quotas per namespace.** Pool size, CPU slots, decision
  rate, and token budget apply per project: one
  QuotaTracker per namespace, live counts count only that
  project's running jobs, windows persist per namespace
  in `quotas.json` (default at the legacy top level), and
  `/health` reports the selected namespace's counts.
- **Limits, stated plainly.** Cost-model estimates and
  jobspec prose stay global (spec names + timings / shared
  library text, no run data); the tick liveness file and
  driver lock stay per state dir. A tokenless namespace
  is accident isolation, not authentication — anyone who
  can reach the loopback server can present it; a token
  namespace requires its token header (§1.64).

**State.** Tested (`tests/test-worker-namespaces.ts`,
section `worker-namespaces`: selection validation, job
see/cancel matrix, workers/names/owners/gates, driver
endpoints incl. webhook/event/tick, per-namespace quotas
+ persistence, corrupt registry, server SIGKILL/restart,
driver SIGKILL cross-shift, mock leg).


### 1.54 agent state-edit at gate (next-slices slice 5)

**What it does.** A workflow publishes its working state;
while the run is held at a gate, an agent or human edits
that state before resume, the diff is journaled, and the
resumed workflow observes the edited document — a human
correction to the agent's plan, not just a yes/no.

```ts
setRunState({ plan: "draft", attempts: 1 });
gate({ question: "ship this plan?", options: ["approve", "reject"] });
const state = getRunState(); // sees any held-state edit
```

```sh
agentts state <runId> --state-dir ./.agentts-state
agentts state edit <runId> '{"plan":"revised","note":null}' --by brandon --state-dir ./.agentts-state
agentts inbox resume <runId> '{"answer":"approve"}' --state-dir ./.agentts-state
agentts queue run --state-dir ./.agentts-state
```

**Contract.**

- **Publish/read in-workflow.** `setRunState({...})`
  replaces the whole document, `getRunState()` reads the
  current one ({} when never set) — one host-owned
  lifecycle trap, every adapter, mock included. Publish
  before the gate and re-read after — or bind snapshot
  locals (§1.65) and read the edited values off the bound
  object with no re-read; plain copies already in local
  variables are the snapshot's and no edit reaches into
  those. Caps: 64 keys, 32KiB serialized, keys match
  `/^[A-Za-z][A-Za-z0-9_-]*$/`.
- **Edit while held only.** `agentts state edit` takes a
  patch (value sets a key, null deletes it, `--by` names
  the editor) and applies only while the run is held —
  gate/signal/cost-parked/inbox-parked, or a queue-less
  child suspended at a gate. Queued (including answer
  already delivered), running, done, failed, and cancelled
  runs refuse named with their status; the check and the
  journal write run under the queue lock, so a concurrent
  resume cannot interleave. Editing does not answer the
  gate or drive — the run stays held (exit 2) and resumes
  through its normal verb. `agentts state <runId>` shows
  the document, editability, and edit history (exit 2
  while held); the inbox item names the edit verb.
- **Diff journaled, journal-derived.** Each edit appends a
  `state-edited` event with the diff (before/after per
  changed key) and the full document after the edit;
  `setRunState` journals `state-set` the same way. The
  current document is the last such event, read fresh from
  the journal file — no extra store, and an edit survives
  restarts and driver SIGKILL. `agentts query` surfaces
  `runState` + `stateEdits` (who/keys/when); the timeline
  names the edit and its keys, never values.
- **Validation, nothing half-applied.** Malformed patch,
  bad key, oversize result, and a patch that changes
  nothing all refuse named `StateEditRefusal` with nothing
  journaled or applied. State is journaled in plaintext —
  never a secret store: secret-named keys (`apiToken`,
  `password`, `client_secret`, at any depth) refuse named
  on the set and the edit alike. Cross-namespace show/edit
  answer exactly like an unknown runId. A fork inherits
  the edited document + edit history (seeded like version
  markers); a continue-as-new successor inherits the
  document as it stands at the rollover (§1.61).

**State.** Tested (`tests/test-state-edit.ts`, section
`state-edit`: gate + signal edit/resume observed, second
edit accumulates, hostile patches + status refusals +
cross-namespace unknown, in-workflow hostile set,
SIGKILL cross-shift, mock leg).


### 1.55 cross-thread store (next-slices slice 6)

**What it does.** Queryable long-term memory across runs:
a workflow puts a fact under a key, a later run — another
thread, another process, after a restart — retrieves it by
key or finds it by text/tag/prefix search. The CLI mirrors
the verbs so a human or agent outside a run can seed and
inspect the memory.

```ts
storePut({ key: "thread/42/summary",
           value: { text: "prefers jatoba for boxes" },
           tags: ["wood", "prefs"] });
const hit = storeGet("thread/42/summary"); // entry | null
const found = storeSearch({ query: "jatoba boxes" });
```

```sh
agentts store put thread/42/summary '{"text":"prefers jatoba"}' --tag wood --state-dir ./.agentts-state
agentts store search jatoba --tag wood --state-dir ./.agentts-state
agentts store get thread/42/summary --state-dir ./.agentts-state
agentts store list --prefix thread/ --json --state-dir ./.agentts-state
agentts store delete thread/42/summary --state-dir ./.agentts-state
```

**Contract.**

- **Memory, not artifacts or run state.** Artifacts (1.44)
  are typed, versioned producer/consumer contracts; run
  state (1.54) is one run's working document. The store is
  untyped JSON memory keyed for retrieval: latest put wins,
  `revision` counts puts, every entry carries provenance
  (which run put it — null for a CLI put — created/updated
  when, content hash). Keys are runtime data
  (`thread/42/summary`, `project.decision-7`), no
  string-literal requirement. One host-owned lifecycle
  trap, every adapter, mock included; put/delete journal
  `store-put`/`store-delete` (key + revision + tags, never
  values), and `agentts query`/timeline name them keys-only.
- **Search.** `storeSearch({query, tag, prefix, limit})`:
  text terms ALL match (case-insensitive substring over
  key, tags, and the value's JSON), exact tag, key prefix,
  ANDed; at least one filter required (else `storeList`).
  Results key-sorted, capped at `limit` (default 50, max
  200) with `total` counting every match. `storeGet` of a
  missing key returns null — a memory miss is ordinary;
  `storeDelete` of a missing key refuses named.
- **Namespace-scoped.** One file per namespace
  (`<stateDir>/store/<namespace>.json`): the same key in
  two projects is two entries, and cross-namespace
  get/search/list/delete see nothing (get reads exactly
  like a missing key). Namespace-remove refuses while
  entries remain, naming the count.
- **Validation, fail closed.** Bad/traversal keys, oversize
  values (64KiB JSON cap, 4096 entries/namespace), garbage
  tags/query/limit, and secret-named keys — the store key
  itself or any key inside the value, at any depth — refuse
  named `StoreRefusal` with nothing written: memory is
  plaintext, never a secret store. A corrupt or
  hash-tampered store file refuses named on every verb and
  is never silently reset. Writes are atomic and serialized
  under the queue lock (parallel puts lose nothing); a put
  re-dispatched after a crash is idempotent per trap, so a
  driver SIGKILL does not duplicate a revision.

**State.** Tested (`tests/test-memory-store.ts`, section
`memory-store`: CLI put/get/search/list/delete, cross-run
read + provenance, namespace isolation + remove counts,
hostile CLI/workflow/direct-trap, corrupt + tampered fail
closed, parallel-put concurrency, SIGKILL cross-shift,
mock leg).

### 1.56 dynamic fanout (Send) (next-slices slice 7)

**What it does.** The branch count and branch inputs come
from runtime data — typically an agent's output — not from
axes written in the workflow (that is `matrix`, 1.38). One
parallel branch per item, results in input order.

```ts
// Branch function: usually one child run per item.
const outcomes = fanout(plan.tasks, (task) =>
  run<TaskInput, TaskResult>({
    workflow: "./task.ts",
    input: { counterFile, ...task },
  }),
  { name: "judge-panel", maxParallel: 2 });

// Child-workflow form (Send): the item IS the child's entry
// input. The path is a string literal — pinned with the
// parent's frozen closure, contract extracted like run().
const outcomes = fanout<TaskInput, TaskResult>(
  plan.tasks, "./task.ts", { partialFailure: "collect-errors" });
```

**Contract.**

- **Partial-failure policy, named.** `partialFailure:
  "collect-errors"` (default; `"continue"` is an alias,
  journaled normalized) runs every branch and returns one
  outcome per item — `{id, index, item, ok, value|error}`.
  `"fail-fast"` returns bare branch results on success and
  throws the first branch failure named
  (`fanout "<name>" branch "<id>" failed: …`, original error
  name preserved), cancelling wave siblings and never
  starting later waves. A `CancellationError` rethrows
  unwrapped under both. `maxParallel` bounds waves of
  branches in flight (fork width, like matrix).
- **True parallel collect branches.** A collect-errors wave
  executes its branches concurrently — one branch-worker
  process per branch (the drive loop is synchronous, so
  concurrency is process-level), up to the wave width bounded
  by the host worker cap (default 8, `$AGENTTS_BRANCH_WORKERS`
  integer 1..64, garbage refused named before anything
  spawns; 1 forces sequential). Results still return in
  input order. This applies to every collect `all()` fork
  (fanout, matrix collect-all, hand-rolled) on the direct and
  muse adapters. Named residuals: fail-fast waves drive
  sequentially (first failure in input order, siblings
  cancelled before they start — concurrency would break that
  contract), as do any/race and mock-adapter runs (canned
  answers are process-local; mock stays deterministic), and
  forks nested deeper than one concurrent level, and
  in-process `registerWorker` calls beyond `--workers-config`
  (the config is carried into workers; ad-hoc registrations
  are not). Concurrent
  branches share the state dir through the already
  cross-process-safe records (per-run journals/entries/blobs,
  queue-locked queue/store writes, content-addressed frozen/
  trap-cache); per-process bounds (decide quota, cost-cap
  check at dispatch) apply per branch worker, so in-flight
  branches can overshoot a cost cap by their in-flight traps.
- **Empty is a result.** `fanout([], …)` returns `[]` and
  spawns nothing (begin/done journaled with count 0) — an
  agent that decided "nothing to do" is not a bug.
- **Branch ids.** `options.id(item, index)` (pure, runs
  before anything spawns), else the item's own string/number
  `id` field, else the index. Ids match
  `/^[A-Za-z0-9][A-Za-z0-9._/-]*$/` and are unique within
  the fanout — duplicates refuse named before anything
  spawns, so the per-branch record is unambiguous.
- **Caps + validation, fail closed.** At most `maxBranches`
  items (default and hard cap 256), items JSON-clean and at
  most 1 MiB, options a plain object with only known keys
  (a typo'd policy key refuses, never silently drops the
  policy). Non-array items, oversize, bad policy/name/id, a
  non-function/non-literal branch target — all refuse named
  `FanoutRefusal` with nothing spawned; direct marker-trap
  garbage refuses the same way host-side. A non-literal
  child-workflow path refuses at extraction: count/inputs
  are runtime data, child code is pinned at submit.
- **Journal / query.** A host-owned marker trap journals
  `fanout-begin` (count, policy, branch ids),
  `fanout-branch-ok` / `fanout-branch-failed` per branch
  (branch journals), and `fanout-done` (succeeded/failed)
  or `fanout-failed` (fail-fast) in the parent journal;
  `agentts query` aggregates the tree into `fanouts`, and
  the timeline names it in plain words. Every adapter, mock
  included. Child branches are ordinary synchronous child
  runs: deterministic runIds, parent namespace inherited.
- **Durability.** A driver killed mid-fanout replays
  completed branches from recorded outcomes, resumes the
  in-flight branch from its recorded traps, and starts the
  rest — exactly once per branch as far as trap recording
  reaches (a trap re-dispatched after a crash between its
  effect and its journal record is at-least-once, as
  exec/job/run already are).

**State.** Tested (`tests/test-fanout.ts`, section `fanout`:
unit markers/policy/ids/hostile, runtime-plan collect,
send + send-values, fail-fast cancellation, continue alias,
empty, nested, hostile helper + direct-trap, namespace
inheritance, SIGKILL cross-shift exactly-once with branches
overlapping at the kill, mock leg, non-literal workflow
extraction refusal, rendezvous overlap proof + maxParallel
bound + hostile worker-cap refusal + cap-1 fallback).

### 1.57 replay-of-state-edit (next-slices 2026-12-23 slice 1)

**What it does.** Replay/eval (`agentts replay <runId>`,
`agentts replay diff <runId> <replayId>`) honors the
held-state edits recorded in the source run (1.54): a human
correction made while the recorded run was held is part of
the recording, so the replayed workflow observes the edited
document at the same point, and the diff names the edited
fields. Without this, an identical-code replay of an edited
run diverged and the diff blamed the prompt/model/code under
eval for a human decision.

```sh
agentts replay <runId> --state-dir ./.agentts-state   # names stateEdits + editedKeys
agentts queue run --state-dir ./.agentts-state        # drive (resume its gate as usual)
agentts replay diff <runId> <runId>-replay --state-dir ./.agentts-state  # exit 0 identical / 2 differs
```

**Contract.**

- **Honored at dispatch, patch semantics.** Each recorded
  `state-edited` in the source tree (root, branches, child
  runs) is re-applied as a patch — set/delete per edited
  key, other keys keep the replay's values — just before
  the replay dispatches the trap the source was held at
  when the edit landed (trap 0 for an edit journaled before
  any trap). The apply is journaled in the replay as
  `state-edited` with a `replayedStateEdit` marker before
  the dispatch, so a driver SIGKILL/restart never
  double-applies and never loses it; a patch the new code
  already reflects journals `alreadyReflected`, honored and
  named, never a silent skip. A patch that no longer fits
  the state caps fails the dispatch named.
- **Diff names edited fields.** `replay` returns
  `stateEdits` (path, keys, editor, apply trap) +
  `editedKeys`; `replay diff` returns per-edit
  honored/not-honored verdicts with the fields, keys edited
  by hand on the replay itself, and the trees' final state
  documents compared (`stateMatch` — part of `identical`).
  An edit the new code never reaches (returns/fails before
  the held trap) is named NOT honored with its fields, so
  that divergence is attributed to the edit; an edit honored
  then overwritten diverges with the fields still named.
  Values stay in the journals; surfaces name keys.
- **Hostile recordings refuse named.** A malformed or
  tampered recorded edit (bad diff shape, secret-named key,
  oversize, illegal recorded document) refuses
  `agentts replay` named before anything is frozen or
  enqueued, with no secret value echoed — never honored
  unvalidated, never silently dropped.

**State.** Tested (`tests/test-replay-eval.ts` H–K, section
`replay-eval`: edited source replays identical with fields
named honored, unedited source matches unnamed,
early-return/overwrite divergence named, SIGKILL
cross-shift exactly one marker, forged secret-named edit
refused; all CLI cross-process).

### 1.58 vendor dquickts absence gate (next-slices 2026-12-23 slice 2)

**What it does.** The C host links `libquickjs.a` from the
dquickts vendor tree — `$DQUICKTS` when set, else
`packages/durablets/vendor/dquickts` (installed by
`re-vendor.sh`; a fresh clone has none until it runs). Every
`run.sh` invocation that builds or runs anything checks that
tree at the first-run gate, before the fingerprint, resume
dir, scratch, or C host build; a direct `make` in
`packages/durablets` checks the same pieces. An absent or
incomplete tree is a named refusal with the install hint,
never a mid-build compiler/linker crash and never silently
bypassed by a warm host cache.

```sh
./run.sh --only layering
# VENDOR REFUSED: dquickts vendor tree absent at .../packages/durablets/vendor/dquickts (the default vendored tree)
#   Install the vendored tree: (cd packages/durablets && ./re-vendor.sh <pinned-commit>) ...
#   Or point at an existing patched + built tree: DQUICKTS=/path/to/dquickts ./run.sh ...
#   See BUILDING.md at the repo root. Nothing was built or run.
DQUICKTS=/path/to/dquickts ./run.sh --only layering   # existing patched + built tree
```

**Contract.**

- **Required pieces, named missing.** The tree must be a
  directory holding a non-empty `libquickjs.a` (readable
  archive) and a non-empty `quickjs.h` declaring
  `JS_AbandonSuspended` (the BRA-42 patch). Nonexistent path,
  empty dir, file-not-dir, lib-only, header-only, unpatched
  header, garbage archive, and empty lib each refuse named
  with the specific missing piece — exit nonzero, nothing
  built or run, no resume/scratch state created, so a refused
  attempt cannot poison a later valid run (the refusal is
  deterministic across fresh processes).
- **Gate before cache.** The check runs before the host-build
  cache is consulted: a warm cache never substitutes for a
  missing vendor tree. With a valid tree the warm-cache fast
  path is unchanged (the gate is stats + an 8-byte magic read
  + one header grep). `--help` / `--list` need no vendor tree.
- **Same refusal from `make`.** `check-engine` in
  `packages/durablets/Makefile` applies the identical checks
  and wording, so building the core directly refuses the same
  way instead of crashing in `cc`/`ld`.

**State.** Tested (`tests/test-vendor-gate.ts`, section
`vendor-gate`: absent default, eight hostile override trees,
seeded warm-cache bypass closed, help/list without vendor,
Makefile absent/incomplete, byte-identical refusal
cross-shift, valid run after refusal on the same resume
base; `test-tmp-hygiene.ts` leg B now uses a gate-passing
unbuildable tree for its scratch-keep pin).

### 1.59 agent heartbeat + timeout taxonomy (next-slices 2026-12-23 slice 3)

**What it does.** A `job` / `exec` / `decide` trap may declare
named per-trap timeout bounds in its spec. The three kinds are
never conflated: **schedule-to-start** bounds queued ->
dispatch, **start-to-close** bounds dispatch -> settle, and
**heartbeat** bounds the gap between progress signals while
the attempt runs. Schedule/start misses settle as a catchable
`TrapTimeout` throw naming the kind; a heartbeat miss parks
the run held named for a resume decision instead of failing
it. (Distinct from run deadlines §1.52, which forecast a whole
run, and from worker-lease renewal, which is pool plumbing.)

```ts
import { exec } from "../src/agentts";

const r = exec({
  cmd: "sh", args: ["-c", "./long-job.sh"],
  stream: true,               // output lines are heartbeat signals
  timeouts: {
    scheduleToStartMs: 60_000,   // queued -> dispatch start
    startToCloseMs: 600_000,     // dispatch start -> settle
    heartbeatMs: 30_000,         // max silence between signals
  },
});
```

**Contract.**

- **Schedule-to-start settles, work never starts.** Queued is
  the trap's suspension (or the heartbeat-park resume that
  re-queued it for a fresh attempt). Past the bound at
  dispatch time the attempt settles with a catchable
  `TrapTimeout` throw whose message names the kind, bound and
  observed ms (journal/query carry them structured) — no
  `trap-dispatch`, no adapter call, no side effect. A crash/gate re-dispatch is the same attempt
  continuing and is not re-judged.
- **Start-to-close settles, late answer discarded.** Process
  adapters (direct/muse exec, direct job, stream runner) kill
  the child at the bound; the host also measures every attempt
  and converts an over-bound answer, so no adapter can
  silently overrun it. The throw names start-to-close.
- **Heartbeat miss parks held, resumable.** Signals are the
  trap's progress events (`stream: true` lines,
  `agentts-progress:` worker lines, `TrapContext.progress`);
  dispatch start and settle bound the first/last gap, so a
  trap that emits nothing heartbeats only by settling inside
  the bound — pair `heartbeatMs` with `stream: true` for
  long work. The stream runner kills a silent child at the
  bound; the host judges the signal gaps for every attempt.
  On a miss the attempt's answer is discarded and the run
  parks **held, not failed**: queue-entry `heartbeatPark`,
  journal `trap-timeout` (kind `heartbeat`, action `parked`),
  parked-inbox kind `heartbeat-timeout`, `heartbeat-timeout-
  parked` automation event, and plain words in query / status
  / timeline / result. `agentts inbox resume <runId>`
  re-queues it; the next drive re-dispatches the trap as a
  fresh attempt (new schedule queueing, new heartbeat
  window). A synchronous child's park holds its parent the
  same way (resume on the parent). The park is durable
  queue+journal state: a driver SIGKILL while parked loses
  nothing. Whichever deadline lapsed first — heartbeat or
  start-to-close — names the outcome.
- **Hostile bounds refuse named, nothing dispatched.** A
  non-object, unknown option, empty `{}`, or a bound that is
  0 / negative / non-finite / non-number / over 366d refuses
  `TrapTimeoutRefusal` (synchronously in the typed wrapper,
  catchable at dispatch for a direct `trap()` call, journaled
  `trap-timeout-refused`). `timeouts` on a non-work trap
  (gate/sleep/cron/run/artifact/saga/fanout/lifecycle) refuses
  the same way. Declared bounds journal on `trap-dispatch` /
  `trap-dispatched`; every firing journals `trap-timeout`
  with kind, action (`settled` | `parked`), bound and
  observed ms, and `agentts query` aggregates them as
  `trapTimeouts`.
- **Limits, named.** Pool (muse) jobs emit no trap-progress
  signals today, so a heartbeat bound on one is judged from
  dispatch/settle alone — the worker lease machinery is
  separate. A combinator branch cannot park for inbox resume
  (a branch heartbeat miss fails the join named, like a
  branch gate). Bounds apply to fresh dispatches; recorded
  answers replayed from history are not re-judged.

**State.** Tested (`tests/test-trap-timeouts.ts`, section
`trap-timeouts`: heartbeat miss parks named + inbox resume
completes exactly once, heartbeat-in-time does not park,
start-to-close and schedule-to-start settle named catchable,
hostile bounds refused nothing dispatched, synchronous-child
park holds parent, driver SIGKILL while parked cross-shift,
mock leg; CLI cross-process with real exec).

### 1.60 search attributes / visibility query (next-slices 2026-12-23 slice 4)

**What it does.** `agentts search` is the visibility query
over runs: the slice-19 search-attribute predicates
(`--attr key=value` / `--attr key:=<json>`, exact match,
keyword lists match on containment) AND with indexed run
fields — `--status`, `--workflow`, recorded cost, and age.
No filters lists every run in the namespace. The same query
is `Host.searchRuns(predicates, query)` for agents embedding
the host. (`agentts query <runId>` stays the single-run
state read; `search` is the multi-run visibility verb.)

```sh
agentts search --status done --workflow judge-fix-loop.ts \
  --min-cost 100 --max-cost 5000 --older-than 1h \
  --attr team=platform --json
agentts search --younger-than 30s --status queued
```

**Contract.**

- **Fields.** `--status queued|running|held|done|failed|
  cancelled`; `--workflow` matches the full recorded
  workflow path, its basename, or a trailing path suffix;
  `--min-cost` / `--max-cost` are inclusive bounds on the
  run's **recorded token cost** — journal-derived, the same
  numbers the cost budget reads (adapter-reported actuals,
  else the spec's declared `tokensEst`); `--older-than` /
  `--younger-than` take `<n>ms|s|m|h|d` and compare age
  (now minus the queue entry's recorded `enqueuedAt`),
  strictly older / strictly younger. Every filter ANDs.
- **Unknown cost is never 0.** A run where no trap reported
  or declared a token cost (including a still-queued run)
  has unknown cost: rows report `costTokens: null` (plain
  output `cost=unknown`) and any cost bound excludes it —
  `--max-cost 0` finds only runs recorded as costing 0.
  Unknown-cost traps inside a partly-recorded run are not
  invented either; the recorded total is a floor. A run
  whose `enqueuedAt` does not parse likewise has unknown
  age (`ageMs: null`) and is excluded by any age bound.
- **Rows + empty result.** JSON rows carry `runId`,
  `namespace`, `status`, `workflow`, `searchAttributes`,
  `enqueuedAt`, `ageMs`, `costTokens`, `continuedFrom`;
  plain output names status, runId, workflow basename,
  cost, age, and attributes. No matches is an explicit
  empty result (`runs: []` / `no runs match`), exit 0 —
  never an error.
- **Namespace-scoped, durable-derived.** Search never
  crosses the namespace boundary (slice 20): another
  namespace's matching run is invisible, not an error. The
  query reads only durable records (latest queue entry per
  run, journal cost), drives and writes nothing — a fresh
  process over runs a killed driver left returns the same
  matches (cross-shift), no in-memory index to lose.
- **Hostile queries refuse named, nothing searched.**
  Unknown flag/field, malformed or negative cost, unitless
  or garbage age, duplicated single-value flags, bad
  status, empty workflow, and conflicting bounds
  (`--min-cost` above `--max-cost`; `--older-than` not
  below `--younger-than`) refuse `VisibilityQueryRefusal`
  (CLI: `search refused: … — nothing searched`, exit 1,
  nothing returned as a match). Host-direct calls refuse
  identically — validation is one rule set in
  `src/run-lifecycle.ts`, shared by CLI and host.

**State.** Tested (`tests/test-visibility-query.ts`,
section `visibility-query`: status/workflow/cost/age/attr
AND returning matching runs only, unknown-cost excluded
never 0, age from recorded `enqueuedAt`, explicit empty
result, namespace no-leak, hostile CLI + host-direct
refusals named, driver SIGKILLed mid-exec cross-shift
fresh-process query same matches + restart exactly once;
CLI cross-process with real exec).

### 1.61 continue-as-new rollover — state carried, journal bounded (next-slices 2026-12-23 slice 5)

**What it does.** A long agent run rolls itself to a fresh
execution with `continueAsNew({ input })` (§1.47): the
successor starts a fresh, bounded history on current code,
and the working state crosses the rollover with it — the
author no longer has to thread the whole document through
the successor input by hand.

```ts
setRunState({ plan: "draft", attempts: 1 });
return continueAsNew<NextInput>({ input: nextInput });
// successor: getRunState() -> { plan: "draft", attempts: 1 }
```

**Contract.**

- **State carried.** The successor's first `getRunState()`
  observes the predecessor's document as it stands at the
  rollover (held-state edits included), alongside its fresh
  input; its first `setRunState`/held edit supersedes the
  carried document. `spec.runState` replaces the carried
  document (`{}` starts empty); a garbage spec field or
  `runState` (non-object, bad/secret-named key, oversize)
  refuses named `ContinueAsNewRefusal`, no successor
  started. The document rides the successor's queue entry
  (`carriedRunState`), landing atomically with the enqueue:
  a crash/SIGKILL around the rollover reuses the one
  deterministic successor with its state intact, and the
  successor journal stays bounded — no replayed predecessor
  state history. The link event journals the carried keys
  only, never values.
- **Old run closed named.** The predecessor is not plain
  done: `agentts status <old>` reports
  `status: continued-as-new`, names the successor and the
  carried keys, and points at the successor's status;
  `agentts timeline` names the successor it continued as,
  and the successor's status/timeline name the predecessor
  and carried keys. `agentts query` names the link both
  ways (`continuedAsNew` with `carriedStateKeys` /
  `continuedFrom`) and shows the successor's carried
  `runState`; `agentts search` rows name `continued-from`.
  Returning the `continueAsNew` result points the run's
  own output at the successor. Any later trap in the
  continued run refuses named (saga markers excepted).
- **Exactly one successor.** The deterministic
  `<runId>-can-<generation>` id + `continuedFrom` provenance
  are the exactly-once key: a re-dispatch after a crash
  reuses the successor; an id already owned by an unrelated
  run refuses named (never adopted); generation is capped
  at 100 (chain-loop protection), refused named with no
  successor started.

**State.** Tested (`tests/test-versioning.ts`, section
`versioning` legs I–L: carried document observed by
successor + gen2 chain, `runState` replace/clear, bounded
successor journal, status/timeline/query closed-named both
ways, hostile garbage spec/runState/direct-trap +
successor-id collision + generation cap refused named no
successor, driver SIGKILLed mid-successor cross-shift
exactly one successor state intact old run closed once,
mock state carry; legs A–H pin the slice-19 mechanisms).

### 1.62 durability modes — per-run sync/async tradeoff (next-slices 2026-12-23 slice 6)

**What it does.** The submitter names the run's durability
tradeoff at submit: `agentts run <workflow> --durability
sync|async`. The mode is recorded on the queue entry and
named in plain words by `agentts query` (`durability.mode`
/ `detail` / `bufferedEvents` / `recoveries`), `agentts
status`, and `agentts timeline`. Absent = sync, and legacy
queue entries carry no field (byte-identical).

| | sync (default) | async |
|---|---|---|
| Journal writes | appended as events happen | batched in driver memory |
| Flush points | fsync at every suspension + terminal lifecycle (BRA-99, unchanged) | batch bound (32 events / 256KiB), terminal lifecycle, cancel, graceful shutdown (`queue run` return, CLI exit, `Host.flushDurability()`) |
| Snapshot blob | copies + manifest fsynced before rename | renames land, fsyncs deferred |
| Clean driver exit | nothing lost | nothing lost — shutdown flushes |
| Driver SIGKILL | no recorded step lost; restart resumes from the blob, recorded answers guard re-dispatch (exactly-once) | the unflushed tail (≤ batch bound) may be lost; recovery restarts from the input |
| Host loss | bounded to since the last suspension | bounded to since the last flush |
| Cross-process visibility | journal current | journal current only to the last flush; queue status always current |

The queue entry itself is always written immediately in
both modes (shared file — submit ack and status flips are
never deferred); the mode governs journal + snapshot-blob
durability. Sync is exactly the pre-slice behavior: no
existing run's guarantees weaken, and no per-event fsync
was added to the default (BRA-99 ruled that out on cost).

**Async recovery, named.** When a fresh driver finds an
async run whose snapshot/registry say it suspended but
whose journal on disk lacks that suspension point, the
unflushed tail died with the old driver. Recovery journals
a `durability-recovery` event (write-through + fsync, with
the recorded-trap count), names itself on stderr, status,
timeline, and query (`recoveries`), discards the
checkpoint, and restarts the run from its input with the
flushed journal kept: recorded trap answers replay from it
(BRA-75 — a recorded step never duplicates), unrecorded
steps re-run (that duplicate is the named price of async).
A torn final journal line (host loss mid-flush) is
quarantined named as always (`corruption.log`, stderr) and
recovery proceeds on the readable prefix — never a
torn-record crash, never silent corruption. An async gate
answer is journaled at delivery (`gate-answered`, flushed
on the delivering process's clean exit), so recovery
re-delivers the human's answer instead of re-asking. A cancel
record can land ahead of the driver's still-buffered
earlier events in the file; the queue status stays
authoritative.

**Inheritance + refusals.** Detached and synchronous
children, forks, replays, and continue-as-new successors
inherit the source mode. Automation/schedule/webhook/
asset/from-chat triggered runs have no parent run and take
the sync default. An unknown/garbage mode, a duplicated
flag, a missing value, or `--durability` on any verb other
than `run` refuses named with nothing enqueued/done; the
mode is part of the idempotency fingerprint (same key +
different mode conflicts named). A keyframe first written
by an async run carries its deferred-fsync host-loss
window if a later sync run shares it (content-addressed;
a missing keyframe on resume refuses named as before).

**State.** Tested (`tests/test-durability.ts`, section
`durability`: recorded/named modes, hostile refusals +
wrong verbs + idempotency conflict, observable flush
boundary, async clean-exit exactly-once, sync SIGKILL
exactly-once, async SIGKILL tail-loss recovery named with
unrecorded re-run, recorded-tail kill with no duplicates,
torn-tail quarantine, CAN/child/fork/replay inheritance,
mock + cancel flush; CLI cross-process with real exec).

### 1.63 reusable versioned workflows — pinned refs (next-slices 2026-12-23 slice 7)

**What it does.** A workflow can be published under an
immutable pinned ref `name@version` and then called by
that ref — from another repo, another state dir, another
process — instead of by literal file path:

```
agentts workflow publish judge@1.2.0 ./judge.ts \
  [--input-schema JSON] [--output-schema JSON] \
  [--registry-dir DIR]
agentts workflow list|show judge@1.2.0 [--registry-dir DIR]
agentts run --ref judge@1.2.0 --input '{...}' [--registry-dir DIR]
run<In, Out>({ workflow: "ref:judge@1.2.0", input })   // in-workflow
```

**Ref semantics.** Pinned only: a bare name (`judge`) and
`judge@latest` refuse named as unpinned — there is no
mutable tag to drift under a caller. Names are lowercase
path-like handles (`judge`, `fleet/triage`); versions are
semver-shaped `MAJOR.MINOR.PATCH` with optional
`-pre`/`+build`. Garbage, traversal, and bad versions
refuse named before anything is read or written; unknown
names/versions refuse named (listing the published
versions of that name when any exist).

**Immutable tag, snapshot source.** Publish freezes +
extracts the workflow exactly like a submit (gate +
checker included) and copies the frozen closure into the
registry content-addressed by closure hash
(`<registry>/sources/<hash>/`, manifest
`<registry>/<namespace>.json`). It is a snapshot, not a
pointer: the original file may move, change, or be
deleted and the ref still runs the published bytes,
hash-verified at resolve — a tampered or truncated
snapshot refuses named, never silently runs different
code. Re-publishing the same ref with identical source +
declared schemas is idempotent (named already-published);
different source or schemas under the same tag refuse
named and the registry is untouched. A new version is a
new ref.

**Typed contract.** Publish records the entry's extracted
input/output types. A publisher may declare stricter
input/output JSON schemas (`--input-schema` /
`--output-schema`, inline or `-file`); the declared schema
is then the contract — checked at submit (input mismatch
refused named, nothing enqueued; in-workflow, thrown
catchably at the call site with no child started) and at
settle (output mismatch settles the run **failed** named,
queue error + `workflow-ref-output-mismatch` journal
event, never a silent done; a sync ref child's mismatch
throws catchably in the parent). Absent a declared
schema, the extracted entry schema is the contract, as
for any submit/result. Garbage, oversize (>32KiB), or
uncompilable declared schemas refuse named at publish,
nothing written.

**Registry + namespace.** Default registry:
`<stateDir>/workflow-refs/`. `--registry-dir DIR` (or
`$AGENTTS_WORKFLOW_REGISTRY_DIR`, or Host config
`workflowRegistryDir`) names a shared registry — that is
the across-repos route; a run submitted against a
non-default registry records it on its queue entry, so
its `ref:` children (sync, detached, fanout) resolve the
same registry in whatever process drives it. Inside a
registry, refs are namespace-scoped like the store and
artifacts: another namespace's ref answers exactly like
an unknown ref. A corrupt manifest fails closed named on
every verb (never treated as empty); publish claims the
tag under a registry lock, so concurrent publishers
cannot both win one tag with different content. The ref
provenance (ref, hash, declared schemas) rides the queue
entry and `agentts query` (`workflowRef`); the ref is
part of the idempotency fingerprint (same key + different
version conflicts named).

**State.** Tested (`tests/test-workflow-refs.ts`, section
`workflow-refs`: publish/list/show/submit pinned +
idempotent/immutable re-publish, cross-repo shared
registry with the source deleted + in-workflow sync ref
child, unpinned/hostile refusals with nothing enqueued,
declared input/output contract at submit/settle,
in-workflow sync/detached/fanout ref calls + catchable
refusals + unpinned literal refused at extraction,
namespace scoping, driver SIGKILL cross-shift
exactly-once with the registry surviving, corrupt
manifest + tampered snapshot fail-closed, host-direct +
idempotency; CLI cross-process with real exec).

### 1.64 namespace authentication — per-namespace tokens

**What it does.** A namespace may be registered with an
auth token; operating in it then requires presenting the
matching token, on the CLI and on the worker server.
Namespaces without a token keep the §1.48/§1.53 behavior
exactly (back-compat, named).

```sh
export CAMWISE_TOKEN=$(openssl rand -hex 32)
agentts namespace add camwise --token-env CAMWISE_TOKEN
AGENTTS_NAMESPACE=camwise AGENTTS_NAMESPACE_TOKEN=$CAMWISE_TOKEN \
  agentts run wf.ts
agentts namespace set-token camwise --token-env NEW_TOKEN  # rotate:
#   requires the current token in $AGENTTS_NAMESPACE_TOKEN
curl -H 'X-AgentTS-Namespace: camwise' \
     -H "X-AgentTS-Namespace-Token: $CAMWISE_TOKEN" \
     localhost:18741/queue/list

### 1.65 bound snapshot locals — held edits reach locals (state-edit snapshot-locals slice)

**What it does.** `bindRunState({...})` publishes the
run-state document exactly like `setRunState` (§1.54) and
returns a locals object with stable identity for the life
of the run. A held-state edit (`agentts state edit`) is
refreshed into that object **in place** on resume, so the
workflow reads the edited values off locals it already
holds — no `getRunState()` re-read after the gate.

```ts
const locals = bindRunState({ plan: "draft", attempts: 1 });
gate({ question: "ship this plan?", options: ["yes", "no"] });
locals.plan; // the edited value, already refreshed
```

**Contract.**

- **Storage.** Only a salted SHA-256 hash
  (`sha256:<salt>:<hash>`) is stored in `namespaces.json`;
  the plaintext is never journaled, logged, listed, or
  written anywhere in the state dir, and is masked out of
  journals and stripped from trap/worker child env.
  `namespace list` names `tokenRequired`, never the hash.
  Tokens are 16–512 chars without whitespace (a machine
  secret, not a memorized password); `--token-env VAR` is
  preferred over `--token` (argv is visible in `ps`).
- **CLI.** Every verb operating in a token namespace
  requires `--namespace-token` or
  `$AGENTTS_NAMESPACE_TOKEN` (enforced at Host
  construction, so library callers are covered too);
  missing/wrong — including another namespace's token —
  refuse named `NamespaceAuthRefusal`, nothing done.
  `namespace remove` of a token namespace requires its
  token; `set-token` sets a first token on a tokenless
  namespace or rotates (rotation requires the current
  token; there is no clear-token verb — dropping auth is
  a registry hand-edit). The implicit `default` namespace
  cannot take a token.
- **Worker server.** Every request selecting a token
  namespace requires the `X-AgentTS-Namespace-Token`
  header — header only, a query/body token is ignored,
  never accepted (and so never logged or persisted).
  Missing/wrong refuse 401 named. The presented token
  threads into driver Hosts and the `/queue/run` child
  (via env, never argv); the muse adapter, CLI worker
  verbs, and worker scripts present it the same way.
- **Limits, stated plainly.** State-dir write access
  still wins (the registry is a file): this stops a
  caller who can reach the CLI/server without holding
  the project's token, not a deliberate operator with
  the disk. A malformed stored hash fails closed like
  any registry corruption.

**State.** Tested (`tests/test-namespace-auth.ts`,
section `namespace-auth`: registry hash-only storage +
set-token/rotation/remove/default/malformed-hash, CLI
missing/wrong/cross-namespace refusals with nothing
submitted or driven + tokenless/default back-compat,
secret absent from state-dir grep + trap child env,
server 401 matrix incl. query/body token + correct-token
enqueue/get-job/complete/queue-run, server restart and
driver SIGKILL cross-shift, mock leg).
- **Refresh on every wrapper-trap settle.** After each
  job/exec/gate/sleep/cron/decide/run/artifact trap (and
  fanout child run) settles — value or throw — agentts.ts
  re-reads the journal-derived document over one lifecycle
  `getRunState` trap and mirrors it into every bound object
  in place (keys deleted/set, nested values replaced
  wholesale, deep-copied per view) before workflow code
  reads locals again. Gate/signal answers, cost-park and
  heartbeat-park re-dispatches, and sleep wakes all land
  the edit; a throw refreshes too, so compensation reads
  edited locals (a refresh failure there never masks the
  original throw). Workflows that never bind pay nothing:
  empty registry, no inserted trap.
- **Binding journaled and named.** Bind journals
  `state-set` with `boundLocals: true`; an edit on a bound
  run journals `state-edited` with `boundLocals: true`
  plus the before/after diff. `agentts state <runId>`, the
  edit result, and `agentts query` carry `boundLocals`;
  the timeline names the binding and the in-place refresh,
  keys only. Editability is unchanged
  (`Host.runStateEditability`: held only; queued/running/
  terminal refuse named; unknown and cross-namespace
  answer exactly like unknown), as are patch validation,
  secret-named-key refusal at every depth, and no-op
  refusal — nothing journaled or applied on a refusal. A
  refused bind (secret/bad/non-object, direct-trap garbage)
  journals nothing and registers no locals.
- **Replay and fork honor it.** A recorded held edit is
  applied before the held trap dispatches (§1.57), so a
  replay's bound locals refresh to the edited document and
  the replay stays identical with edited fields named. A
  fork seeds the state events, so it inherits the binding
  and the edited document.
- **Precise residual.** Plain copies already read into
  local variables (`let plan = locals.plan` before the
  gate, destructured primitives) are snapshot values — the
  snapshot format carries no name-to-slot map, so no edit
  reaches those; bind the object and read properties off
  it. Mutating a bound object locally publishes nothing —
  the journal document wins at the next refresh; publish
  with `setRunState()`/`bindRunState()` (both mirror bound
  views immediately). Direct `trap()` calls and the
  `all`/`any`/`race` join do not refresh by themselves —
  the next wrapper trap does (inside a combinator branch,
  that branch's copy refreshes on its own wrapper traps).
  Nested identity is not preserved across a refresh;
  top-level object identity is the binding.

**State.** Tested (`tests/test-state-edit.ts` legs J–Q,
section `state-edit`: bound gate edit observed in locals
with no re-read + plain-copy residual, signal, local
mutation unpublished, hostile bind/patch, cross-namespace
bound, SIGKILL cross-shift, mock, replay identical, fork;
CLI cross-process with real exec).

### 1.66 agent tool-call trap (PM sequence 2026-12-23b slice 1)

**What.** `toolCall({ tool, input, retry?, cache?,
timeoutMs? })` — a typed tool invocation as a durable,
host-owned trap. The workflow names a tool and passes JSON
input; it never names a command. An operator registers what
a tool is per namespace (`agentts tool add <name> --cmd CMD
[--arg A ...]`, `tool list`, `tool remove` over
`<stateDir>/tools/<namespace>.json`); the host runs the
registered command with the input JSON on stdin and parses
stdout as the JSON output (empty stdout = null). Every
attempt journals `tool-call-attempt`, then `tool-call-done`
/ `tool-call-failed`; the result is the trap result, so a
completed call never re-executes on resume/restart.
`retry.maxAttempts` (1–5, optional `backoffMs`) re-runs on
non-zero exit, timeout, or non-JSON stdout — at-least-once
across retries or a kill mid-attempt, exactly-once once
journaled. `cache: true` opts into the cross-run result
cache (`<stateDir>/tool-cache/<namespace>/`, keyed by tool +
registered command + canonical input); a hit is named
(`cacheHit: true`, journal `cacheKey`) and the tool does
not run; only successes cache, a corrupt entry is a named
miss. Unknown tool, corrupt registry (fail closed),
secret-named input keys at any depth, oversize input, and
malformed retry/timeout refuse named `ToolCallRefusal`
before anything runs; exhausting attempts throws
`ToolCallFailed` naming tool, attempts, last failure.
Host-owned: the mock adapter executes the real registered
tool — a mock run is not a simulated tool. The tool child
env is scrubbed to PATH + `AGENTTS_TOOL`/`AGENTTS_NAMESPACE`.

**State.** Tested (`tests/test-tool-call.ts`, section
`tool-call`: registry CLI + namespace scope + corrupt
fail-closed, basic typed call + journal + timeline, retry
to success + exhaust named, cache hit named tool not
re-run, hostile + direct-trap refusals, SIGKILL cross-shift
exactly-once, mock leg; CLI cross-process with real exec).

### 1.67 multi-agent handoff trap (PM sequence 2026-12-23b slice 2)

**What.** `handoff({ to: "./child.ts", agent?, context,
returnChannel? })` — a run hands off to another
agent/workflow with a context packet and a return channel,
as one durable host-owned trap. `to` must be a string
literal (extraction refuses a non-literal named; the
literal pins the child file in the parent's frozen closure
at submit, like `run()`/fanout child form). The child run
receives `{ handoffId, fromRunId, agent?, context }` as its
entry input — `handoffId` is the trapId, deterministic, so
a re-dispatch after a kill resumes the same child
(`<trapId>/child`), never a second one — and its result
returns as `{ to, agent?, childRunId, contextHash, result,
returned: true }`. `agent` names the receiving persona for
packet/journal. Journal: `handoff-begin`
(to/agent/contextHash/childRunId; only the context hash
journals in the parent), then `handoff-return` (resultHash)
or `handoff-failed`, each exactly once per trap across
kills. A child held at a gate holds the parent (answerable
under the child runId / parent inbox held-child item);
namespace/owner/launchedBy inherit like a `run()` child.
Child failure rethrows catchable `HandoffFailed` with the
child's message; secret-named context keys, oversize
context, bad agent name, unknown `returnChannel` (only
`"result"` today — anything else refuses rather than
silently detaching), missing child file, and direct-trap
garbage refuse named `HandoffRefusal` before anything
starts. Host-owned: mock included.

**State.** Tested (`tests/test-handoff.ts`, section
`handoff`: packet + return + journal + timeline, child
gate holds parent and fresh-process answer returns,
child failure named, hostile + direct + non-literal
refusals, SIGKILL cross-shift same child exactly once,
namespace invisibility, mock leg; CLI cross-process with
real exec).

### 1.68 eval harness trap (PM sequence 2026-12-23b slice 3)

**What.** `evalHarness({ name, output, rubric, threshold,
onFail? })` — score a run output against a rubric inline
and gate on a threshold, as one durable host-owned trap.
Scoring is deterministic host-side checks (no model call):
each criterion `{ criterion, weight?, check }` with check
kind `contains` / `notContains` / `equals` (value), `regex`
(pattern), `minLength` (min), or `jsonField` (dot-path,
optional value equality); a criterion scores 0/1 and the
eval score is the weighted mean. At/above threshold the
trap returns `{ name, score, threshold, passed: true,
overridden: false, scores }` and journals `eval-scored`
(per-criterion scores + output hash — the output itself
never journals). Below threshold the run parks held named
(`eval-parked` with scores; the parked inbox lists it with
options override/fail): `inbox resume <runId>
'{"answer":"override"}'` resumes with `passed: false,
overridden: true` (`eval-overridden` journaled);
`"fail"` throws catchable `EvalBelowThreshold` naming
score/threshold/scores. A wrong park answer refuses named
at deliver-gate, nothing queued. `onFail: "throw"` skips
the park. Malformed rubric/threshold/check, invalid
regex, duplicate criteria, secret-named output keys, and
oversize output refuse named `EvalRefusal` before anything
scores. Host-owned: mock scoring identical.

**State.** Tested (`tests/test-eval-harness.ts`, section
`eval-harness`: weighted pass + journal + timeline, park
held + inbox + wrong-answer refusal + override + fail,
onFail throw, hostile + direct refusals, park/override
then SIGKILL cross-shift exactly once, mock leg; CLI
cross-process with real exec).

### 1.69 prompt/version pinning (PM sequence 2026-12-23b slice 4)

**What.** `pinVersions({ promptName, promptVersion,
promptHash?, modelName, modelVersion })` — a workflow pins
its prompt + model versions as a durable host-owned trap;
drift is named at resume, never silently absorbed. Every
pin trap journals `version-pinned` and runs two drift
checks (so a pin after a gate/sleep/kill resume
re-checks): same-run (an earlier pin in this run with
different prompt/model/hash) and operator registry
(`agentts pin set --prompt name@version [--prompt-hash
HEX] --model name@version`, `pin list`, `pin clear` over
`<stateDir>/pins/<namespace>.json`). Either mismatch throws
catchable `VersionDriftRefusal` naming pinned vs presented,
journaled `version-drift` — moving the registry while a
run is held makes the resumed pin refuse instead of running
against a prompt/model it did not start with. No registry
returns `registryChecked: false` (the journal pin is the
record, named not silent); a corrupt registry fails
closed. Malformed names/versions/hash refuse named
`PinRefusal` before anything journals. Host-owned: mock
included.

**State.** Tested (`tests/test-version-pinning.ts`,
section `version-pinning`: registry CLI + namespace scope
+ corrupt fail-closed, pin with/without registry +
timeline, drift-at-resume refused + matching resumes,
same-run drift, hostile + direct refusals, SIGKILL
cross-shift re-pin exactly once, mock leg; CLI
cross-process with real exec).

### 1.70 structured output validation trap (PM sequence 2026-12-23b slice 5)

**What.** `structuredOutput({ name, output, schema,
repair?, onExhausted? })` — schema-validate agent output
with a bounded repair loop, as one durable host-owned
trap. Validation is AJV (the trap-boundary validator).
On failure, deterministic repairs re-validate up to
`repair.maxAttempts` total attempts (1–5, default 3):
strip markdown code fences + parse a JSON string, coerce
numeric/boolean strings to schema-declared types, fill
schema `default`s, drop unknown properties under
`additionalProperties: false`. Each failed attempt
journals `structured-repair` (issues + repairs applied; a
no-change repair exhausts early, named); success journals
`structured-validated` and returns the possibly-repaired
output with `attempts`/`repaired`. Exhaustion parks held
named (`structured-parked` with final issues; inbox
accept/fail): accept resumes flagged `acceptedInvalid:
true` (`structured-accepted`), fail throws catchable
`StructuredOutputInvalid`; `onExhausted: "throw"` skips
the park. Invalid schema, any `$ref` (no fetching,
self-contained schemas only), oversize output/schema,
secret-named output keys, and malformed repair options
refuse named `StructuredRefusal` before anything
validates. Host-owned: mock included.

**State.** Tested (`tests/test-structured-output.ts`,
section `structured-output`: valid pass + journal +
timeline, repair loop fenced/coerced/defaulted/pruned,
park + wrong-answer refusal + accept + fail + throw,
hostile $ref/invalid/secret/direct refusals, park/accept
then SIGKILL cross-shift exactly once, mock leg; CLI
cross-process with real exec).

### 1.71 context compaction trap (PM sequence 2026-12-23b slice 6)

**What.** `compactContext({ name, messages, maxChars?,
keepLast? })` + `retrieveContext({ originalHash })` —
summarize a long context durably with the original
retained, as host-owned traps. The original messages are
stored content-addressed under
`<stateDir>/context/<namespace>/<hash>.json` (same
messages, same hash, stored once); the result carries an
extractive summary (first sentence per digested message,
role-prefixed, capped at `maxChars` — named extractive,
not a model summary), the last `keepLast` messages
verbatim, and `originalHash`/sizes. `context-compacted`
journals hash + sizes, never content. The original is
retrievable exactly in-workflow via `retrieveContext` or
operator-side via `agentts context get <hash>` /
`context list`, namespace-scoped. Bad roles
(system/user/assistant/tool only), empty/oversize lists,
unknown fields, malformed/traversal/unknown hashes, and a
corrupt store refuse named `ContextRefusal`. Host-owned:
mock included; compaction + retrieval survive
kill/restart.

**State.** Tested (`tests/test-context-compaction.ts`,
section `context-compaction`: summary + kept tail + exact
retrieval + journal + timeline + CLI list/get, idempotent
hash, namespace scope, hostile + traversal + corrupt
refusals, SIGKILL cross-shift exact retrieval, mock leg;
CLI cross-process with real exec).

### 1.72 agent sandbox exec (PM sequence 2026-12-23b slice 7)

**What.** `sandboxExec({ cmd, args?, cwd?, caps?, env?,
allowPaths? })` — exec in an isolated sandbox with
resource caps and named refusals, host-owned. `cmd` is a
bare PATH name or absolute under `/usr/bin`, `/bin`,
`/usr/local/bin` (relative-path commands refuse); cwd is
confined to the namespace sandbox root
(`<stateDir>/sandbox/<namespace>/`) or an explicit
`allowPaths` directory, realpath-checked — `..`/symlink/
absolute escapes refuse named `SandboxRefusal` before
anything runs. Env is scrubbed (PATH, HOME/TMPDIR =
sandbox root, declared string vars only; secret-named
keys refuse). Caps: `wallMs` (default 30000),
`maxOutputBytes` (default 65536), `maxMemoryMb` (default
512 via `ulimit -v`); a trip throws catchable
`SandboxCapExceeded` naming the cap, journaled
`sandbox-cap`. Normal exits (any code) return
`{ stdout, stderr, exitCode, wallMs, truncated }`
journaled `sandbox-exec` (args never journal). Stated
limit: process/cwd/env/resource isolation, not a kernel
sandbox (no namespaces/seccomp) — blast-radius bounds,
not a security boundary against hostile code. Mock
included (the command really runs).

**State.** Tested (`tests/test-sandbox-exec.ts`, section
`sandbox-exec`: confinement + env + nonzero + journal +
timeline, wall/output/memory cap trips named, escape +
hostile refusals, SIGKILL cross-shift exactly once, mock
leg; CLI cross-process with real exec).


### 1.73 model-call trap (PM sequence 2026-12-23c slice 1)

**What.** `modelCall({ provider, model, prompt, system?,
temperature?, maxTokens?, retry?, cache?, timeoutMs? })` — a
durable LLM invocation as a host-owned trap. The workflow
names a provider and a model and passes a prompt; it never
names a command or a credential. An operator registers what
a provider is per namespace (`agentts provider add <name>
--cmd CMD [--arg A ...]`, `provider list`, `provider remove`
over `<stateDir>/providers/<namespace>.json`); the host runs
the registered command with JSON on stdin — `{model, prompt,
system?, temperature?, maxTokens?}`, only the fields the
call set — and parses stdout as `{text, usage?:
{inputTokens, outputTokens}}`. Non-zero exit, timeout,
non-JSON stdout, missing/non-string text, malformed usage,
or unknown output fields are a failed attempt. Every attempt
journals `model-call-attempt`, then `model-call-done` /
`model-call-failed`, with the provider-reported usage;
absent usage is `usage: null`, named unknown, never
fabricated zeros. The model-call events carry no
prompt/system/text — a request hash instead. The result is the trap result, so a
completed call never re-executes on resume/restart.
`retry.maxAttempts` (1–5, optional `backoffMs`) re-runs a
failed attempt — at-least-once across retries or a kill
mid-attempt, exactly-once once journaled. `cache: true`
opts into the cross-run result cache
(`<stateDir>/model-cache/<namespace>/`, keyed by provider +
registered command + canonical request); a hit is named
(`cacheHit: true`, journal `cacheKey`, cached usage) and
the provider does not run; only successes cache, a corrupt
entry is a named miss. Unknown provider, corrupt registry
(fail closed), secret-named fields, oversize request, and
malformed model/temperature (0–2)/maxTokens (1–1000000)/
retry/timeout refuse named `ModelCallRefusal` before
anything runs; exhausting attempts throws `ModelCallFailed`
naming provider, model, attempts, last failure. Host-owned:
the mock adapter executes the real registered provider — a
mock run is not a simulated model. The provider child env
is scrubbed to PATH + `AGENTTS_PROVIDER`/`AGENTTS_MODEL`/
`AGENTTS_NAMESPACE`; the registered command owns its
credentials (reads its own config), the host passes none.

**State.** Tested (`tests/test-model-call.ts`, section
`model-call`: registry CLI + namespace scope + corrupt
fail-closed, basic typed call + usage journal + timeline,
no-usage null, retry to success +
exhaust/garbage named, cache hit named provider not re-run,
hostile + direct-trap refusals, SIGKILL cross-shift
exactly-once, mock leg; CLI cross-process with real exec).

### 1.74 guardrail trap (PM sequence 2026-12-23c slice 2)

**What.** `guardrail({ text, rules, direction? })` — a policy
check on agent input/output as one durable host-owned trap.
Each rule is `{ name, pattern, action, replacement? }`:
`pattern` is a regex string (compiled global, case-sensitive,
no flags field), `action` is `"block"` or `"redact"`, and
`direction` is `"input"` (default) or `"output"`, named in
every journal event and throw. Rules apply in order to the
evolving text. A redact rule replaces every match with
`replacement` (default `"[REDACTED]"`, literal — no `$`
substitution); the trap returns `{ text, redactions:
[{rule, count}] (only rules that matched), checked: [every
rule name] }`, journals `guardrail-redacted` per redacting
rule (rule + count + direction + original text hash) and
`guardrail-checked` on a pass — guardrail events never carry
the text or matched content. A block rule that matches throws
catchable `GuardrailBlocked` naming the rule and direction,
journaled `guardrail-blocked` with rule + direction + match
count + sha256 only: blocked content is never returned and
never appears in a guardrail event, the trap result, or the
throw (the generic trap event carries the author spec like
every trap arg; the guardrail record is hash + rule only).
Rules validate whole before any applies, and a block journals
no partial redaction: invalid regex, empty/oversize rule
list, duplicate or secret-named rule name, bad
action/direction, a replacement on a block rule,
secret-named or unknown fields, and direct-trap garbage
refuse named `GuardrailRefusal`, nothing passes. Regex-safety
caps, all named refusals: pattern 512 chars, text 32768
chars, 32 rules, replacement 64 chars, redacted result
131072 chars. The caps bound input size, not regex
complexity — a catastrophic-backtracking pattern can still
stall the host dispatch, so patterns are author-trusted
policy, not untrusted input. Host-owned: the mock adapter
checks identically.

**State.** Tested (`tests/test-guardrail.ts`, section
`guardrail`: pass + redact counts/journal/timeline, block
named rule+direction with blocked text absent from
result/throw/events, rule-order semantics, hostile +
direct-trap refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process with real exec).

### 1.75 grounded-answer trap (PM sequence 2026-12-23c slice 3)

**What.** `groundedAnswer({ answer, sources, claims,
minCitedRatio?, onFail? })` — an answer must cite its
retrieved sources, as one durable host-owned trap. Each
source is `{ id, text?, title? }` and each claim is
`{ text, sourceIds }`. A claim is cited when it names at
least one known source id; the cited ratio (cited claims /
all claims) must reach `minCitedRatio` (default 1 — every
claim cited) and no claim may name an unknown source id. A
pass returns `{ answer, claims, citedRatio, sources:
[source ids], overridden: false, uncitedClaimIndexes,
unknownSourceIds }` and journals `grounded-answer-checked`
with counts + cited ratio + answer/claims hashes + source
ids — never raw claim or source text. A fail parks held
named: `grounded-answer-parked` journals the uncited claim
indexes + unknown source ids + counts + hashes (raw claim
text absent from the event, the inbox question, and any
throw; the generic trap event carries the author spec like
every trap arg), the inbox offers override/fail — override
resumes with `overridden: true` journaled
`grounded-answer-overridden`, fail (or `onFail: "throw"`)
throws catchable `GroundedAnswerParked` naming the uncited
claim indexes and unknown source ids, journaled
`grounded-answer-failed`. Empty claims or sources, a
duplicate source id, a ratio outside [0, 1], bad onFail,
secret-named or unknown fields (top, source, or claim),
oversize input, and direct-trap garbage refuse named
`GroundedAnswerRefusal`, nothing passes. Caps, all named
refusals: answer 32768 chars, 64 sources (id 128 chars,
title 512, text 8192), 128 claims (text 4096 chars, 64
sourceIds each). Host-owned: the mock adapter checks
identically.

**State.** Tested (`tests/test-grounded-answer.ts`, section
`grounded-answer`: pass + partial-ratio counts/journal/
timeline, park override/fail with raw claim text absent
from event/question/throw, onFail throw named, hostile +
direct-trap refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process with real exec).

### 1.76 approval-escalation trap (PM sequence 2026-12-23c slice 4)

**What.** `approvalEscalation({ question, chain,
escalateAfterMs, expiresAfterMs, onExpire? })` — a timed
human approval with an escalation chain, as one durable
host-owned trap. It parks held named: `approval-parked`
journals the chain, current approver, question hash, and
the requested/expiry/next-wake instants (the question text
lives in the inbox question for the human). The inbox offers
approve/reject for the CURRENT approver — approve returns
`{ approved: true, approver, level, escalations, expired:
false, rejected: false, chain, questionHash, requestedAt,
decidedAt }` journaled `approval-approved`; reject returns
`approved: false, rejected: true` journaled
`approval-rejected`. Each `escalateAfterMs` interval with no
answer escalates to the next name in `chain`
(`approval-escalated` journaled per level, question
re-aimed); a `queue run` drive sweeps held approvals whose
wake instant passed and re-drives them, so escalation and
expiry fire across process exits with no polling daemon. At
`expiresAfterMs` the approval expires named:
`approval-expired` journaled, catchable `ApprovalExpired`
thrown (a late queued answer is discarded, named in the
event), or `onExpire: "reject"` returns `approved: false,
expired: true`. Empty/duplicate/secret-named chain names,
bad intervals, an expiry that cannot outlive the first
escalation (chain longer than one), bad onExpire,
secret-named or unknown fields, oversize question, and
direct-trap garbage refuse named `ApprovalRefusal`, nothing
asked. Caps, all named refusals: question 4096 chars, chain
16 names of 64 chars, intervals integer ms in
[1, 2592000000] (30d). Host-owned: the mock adapter parks
identically.

**State.** Tested (`tests/test-approval-escalation.ts`,
section `approval-escalation`: approve/reject round-trip,
escalation across process exits via the wake sweep, expiry
throw + onExpire reject + late-answer discard, hostile +
direct-trap refusals, SIGKILL cross-shift exactly-once,
mock park leg; CLI cross-process with real exec).

### 1.77 trace-span trap (PM sequence 2026-12-23c slice 5)

**What.** `traceSpan({ op: "start", name, spanId?,
parentSpanId?, attributes? })` opens a durable named span
and returns `{ spanId, name, parentSpanId, depth, status:
"open", startedAt, endedAt: null, durationMs: null,
attributes }`, journaled `trace-span-started`;
`traceSpan({ op: "end", spanId, status?, attributes? })`
closes it (`status: "ok" | "error"`, real `durationMs`,
end attributes merged over start attributes), journaled
`trace-span-ended`. Without an explicit `spanId` the host
mints a deterministic one from the trap, so a replayed
start/end after a kill returns the same span and journals
nothing twice; an open span survives SIGKILL in the journal
and ends on the restarted drive. A parent must be a span
already started and not yet ended in the same run — depth
is derived host-side and the timeline renders the span tree
indented by depth with attributes. Unknown parent, child
of an ended span, duplicate spanId, ending an unknown or
already-ended span, bad op/status, op-mismatched fields,
secret-named or unknown fields (top or attribute key),
non-flat attributes, oversize input, and direct-trap
garbage refuse named `TraceSpanRefusal`, nothing recorded.
Caps, all named refusals: name/spanId 128 chars, depth 32,
32 attributes (key 64 chars, string value 512 chars).
Host-owned: the mock adapter records identically.

**State.** Tested (`tests/test-trace-span.ts`, section
`trace-span`: nested tree + attributes + timeline
indentation, error status + attribute merge, hostile +
direct-trap refusals, SIGKILL with spans open cross-shift
exactly-once, mock leg; CLI cross-process with real exec).

### 1.78 feedback trap (PM sequence 2026-12-23c slice 6)

**What.** `feedback({ output, prompt?, minRating?,
maxRating? })` — a human rating/comment journaled against a
run output, as one durable host-owned trap. It parks held
named: `feedback-parked` journals the output hash + char
count + rating scale (the raw output never enters a
feedback event). A human answers with `agentts feedback
give <runId> --rating N [--comment C] [--by NAME]`,
validated host-side against the declared scale (default
1-5) before anything queues — a wrong rating refuses named
and the run stays held. The answer resumes the trap with
`{ feedbackId, rating, comment, by, outputHash, minRating,
maxRating }`, journaled `feedback-recorded` against the
output hash. Feedback is queryable after the fact:
`agentts feedback list <runId> [--json]` reads pending +
recorded feedback from the run journal; give on a
non-parked run and list on an unknown run refuse named.
Bad scale, empty/oversize output or prompt, secret-named
or unknown fields, a queued garbage answer, and direct-trap
garbage refuse named `FeedbackRefusal`, nothing recorded.
Caps, all named refusals: output 32768 chars, prompt 1024,
comment 4096, by-name 64, scale integers
0 <= min < max <= 100. Host-owned: the mock adapter parks
identically.

**State.** Tested (`tests/test-feedback.ts`, section
`feedback`: rating/comment round-trip + list query, wrong
rating refused still held, custom scale, garbage queued
answer, hostile + direct-trap refusals, SIGKILL cross-shift
exactly-once, mock park leg; CLI cross-process with real
exec).

### 1.79 agent-plan trap (PM sequence 2026-12-23c slice 7)

**What.** `agentPlan({ op: "create", name?, planId?, steps:
[{ id, title, status? }] })` creates a durable agent plan
journaled `plan-created`; `agentPlan({ op: "update",
planId?, stepId, status, note? })` moves one step journaled
`plan-updated` (from -> to + note); `agentPlan({ op: "get",
planId? })` reads the current state back. Every op returns
`{ planId, name, steps, counts, complete }`. Step statuses
are pending | in_progress | done | blocked | skipped; done
and skipped are terminal, and a step starts pending or
in_progress. Plan state is derived from the run journal, so
a plan survives SIGKILL exactly — create + update, kill the
driver, and the restarted drive gets the same step states
and keeps updating, each event journaled once (a replayed
create/update returns the journaled state). Without
`planId`, update/get mean the latest created plan; without
one on create the host mints a deterministic id from the
trap. Duplicate planId or step id, unknown plan/step,
terminal or same-status update, bad op/status,
op-mismatched fields, secret-named or unknown fields (top
or step), oversize input, and direct-trap garbage refuse
named `PlanRefusal`, nothing changes. Caps, all named
refusals: 128 steps (id 64 chars, title 512), name/planId
128 chars, note 1024. Host-owned: the mock adapter records
identically.

**State.** Tested (`tests/test-agent-plan.ts`, section
`agent-plan`: create/update/get + counts + timeline,
blocked/skipped/complete, hostile + direct-trap refusals,
SIGKILL cross-shift plan survival exactly-once, mock leg;
CLI cross-process with real exec).


### 1.80 retrieval trap (PM sequence 2026-12-23d slice 1)

**What.** `retrieve({ retriever, query, topK?, minScore?,
cache?, timeoutMs? })` is durable document retrieval via an
operator-registered retriever command per namespace
(`agentts retriever add NAME --cmd CMD [--arg A ...]`,
`list`/`remove`; registry `retrievers/<namespace>.json`,
corrupt fails closed). The host runs the command with
`{query, topK, minScore?}` JSON on stdin; stdout JSON
`{hits: [{id, score, text, title?, source?}]}` is the
result, returned as `{retriever, query, hits, cacheHit,
attempts}`. Hits journal `retrieval-done` with source ids +
scores (query as hash, hit text never journals); `minScore`
also filters host-side. `cache: true` serves a cross-run
cache hit named `cacheHit` without re-running the command.
The result is stored per trap, so a SIGKILLed drive resumes
with the same hits and the command runs exactly once.
Unknown retriever, bad query/topK/minScore/timeout,
secret-named or unknown fields, and direct-trap garbage
refuse named `RetrievalRefusal`, nothing run; a failing,
garbage-output, duplicate-hit, or timed-out command throws
`RetrievalFailed` named, journaled `retrieval-failed`.
Caps: query 4096 chars, topK 1–20 (default 5), hit text
8192 chars, timeoutMs 1–600000 (default 60000). Host-owned:
the mock adapter records identically.

**State.** Tested (`tests/test-retrieval.ts`, section
`retrieval`: registry + namespace + corrupt, hits journaled
ids/scores + timeline, minScore, cache, hostile + direct
refusals, garbage/failure named, SIGKILL cross-shift
exactly-once, mock leg; CLI cross-process with real exec).


### 1.81 memory-recall trap (PM sequence 2026-12-23d slice 2)

**What.** `memoryRecall({ op: "remember", key?, text,
tags? })` stores a memory in the namespace store
(`memories/<namespace>.json`, corrupt fails closed),
journaled `memory-remembered` (text hash + chars, never
the text). `memoryRecall({ op: "recall", query, topK?,
minScore? })` recalls prior runs' memories ranked by
deterministic token-overlap score (matched distinct query
tokens / query tokens, ties by age), returning hits with
provenance `{memoryId, key, text, tags, score, runId,
createdAt}`, journaled `memory-recalled` with hit ids +
source run ids + scores. Memories are namespace-scoped —
another namespace recalls and lists nothing
(`agentts memory list [--json]`). A replayed remember
stores nothing twice and a replayed recall returns the
journaled hits, so SIGKILL cross-shift is exactly-once.
Duplicate key, bad op, empty text/query, bad tags/topK/
minScore, op-mismatched fields, secret-named or unknown
fields, and direct-trap garbage refuse named
`MemoryRefusal`, nothing stored. Caps: text 8192 chars,
query 4096, key 128, 16 tags of 64 chars, topK 1–20
(default 5), 4096 memories per namespace. Host-owned: the
mock adapter records identically.

**State.** Tested (`tests/test-memory-recall.ts`, section
`memory-recall`: cross-run recall + provenance + timeline,
namespace isolation, hostile + direct refusals, SIGKILL
cross-shift exactly-once, mock leg; CLI cross-process
with real exec).


### 1.82 budget-alert trap (PM sequence 2026-12-23d slice 3)

**What.** `budgetAlert({ name?, costUsd?, tokens?,
warnUsd?, capUsd?, warnTokens?, capTokens? })` reports
cumulative spend for a named budget (default `default`)
against declared warn/cap thresholds. Crossing a warn
threshold journals `budget-alert` once per threshold and
returns status `warn`; reaching a hard cap journals
`budget-parked` and parks held until an operator raises
the cap with `agentts budget-alert give <runId>
--raise-usd N | --raise-tokens N [--by NAME]`, validated
against the parked spend before anything queues (a raise
that does not clear the cap and the spend refuses named,
run stays held), then resumes status `raised` journaled
`budget-raised`. Otherwise status `ok`. Every check
journals `budget-checked`; `agentts budget-alert list
<runId> [--json]` queries alerts/parks/raises. Spend is
cumulative and monotonic per budget name and declared
thresholds cannot drift mid-run — a self-raise refuses
named, only the operator verb raises a cap. No cap, warn
inverted, negative/decreasing spend, secret-named or
unknown fields, queued garbage answer, and direct-trap
garbage refuse named `BudgetRefusal`, nothing journaled.
State is journal-derived, so SIGKILL cross-shift replays
exactly. Host-owned: the mock adapter parks identically.

**State.** Tested (`tests/test-budget-alert.ts`, section
`budget-alert`: ok/warn/alert-once, hard-cap park + wrong
raise refused + raise resume + list, hostile + direct
refusals, SIGKILL cross-shift exactly-once, mock park
leg; CLI cross-process with real exec).


### 1.83 checkpoint trap (PM sequence 2026-12-23d slice 4)

**What.** `checkpoint({ op: "save", name, state })` stores
JSON agent state namespace-scoped
(`checkpoints/<namespace>/<name>.json`, corrupt fails
closed), journaled `checkpoint-saved` (state hash +
bytes, never the state). `checkpoint({ op: "restore",
name })` returns the exact stored state journaled
`checkpoint-restored` with provenance (`savedByRunId`);
`checkpoint({ op: "fork", name, as })` copies a
checkpoint under a new name journaled
`checkpoint-forked`, returning the state with
`forkedFrom`. Checkpoints survive SIGKILL and cross runs
within the namespace; another namespace restores nothing
(`agentts checkpoint list [--json]` lists this
namespace's). A replayed save/fork stores nothing twice
and a replayed restore journals nothing twice, so
cross-shift is exactly-once. Duplicate name, unknown
checkpoint, bad op/name, op-mismatched fields,
secret-named keys anywhere in state, oversize state,
secret-named or unknown fields, and direct-trap garbage
refuse named `CheckpointRefusal`, nothing stored. Caps:
name 64 chars, state 256KB canonical JSON. Host-owned:
the mock adapter records identically.

**State.** Tested (`tests/test-checkpoint.ts`, section
`checkpoint`: save/restore exact + fork + timeline,
cross-run restore, namespace isolation, hostile + direct
refusals, SIGKILL cross-shift restore exact, mock leg;
CLI cross-process with real exec).


### 1.84 delegation trap (PM sequence 2026-12-23d slice 5)

**What.** `delegate({ role, task, context?, timeoutMs? })`
delegates a subtask to a named agent role, operator-
registered per namespace (`agentts role add NAME --cmd
CMD [--arg A ...]`, `list`/`remove`; registry
`roles/<namespace>.json`, corrupt fails closed). The host
runs the role command with `{task, context?}` JSON on
stdin; stdout JSON `{result}` is the subtask result,
returned as `{role, task, result, wallMs}`. The handoff
journals `delegation-begin` (task/context hashes) and
`delegation-return` (result hash + wall time) — payloads
never journal. The result is stored per trap, so a
SIGKILLed drive resumes with the same result and the
role runs exactly once. A role exceeding `timeoutMs`
(default 60000) is killed and throws `DelegationTimeout`
named; a failing/garbage role throws `DelegationFailed`
named, both journaled `delegation-failed` with kind.
Unknown role, bad task/context/timeout, secret-named
keys in context, secret-named or unknown fields, and
direct-trap garbage refuse named `DelegationRefusal`,
nothing run. Caps: task 4096 chars, context/result
256KB canonical JSON, timeoutMs 1–600000. Host-owned:
the mock adapter records identically.

**State.** Tested (`tests/test-delegation.ts`, section
`delegation`: registry + namespace + corrupt, handoff
round-trip + timeline, timeout/failure/garbage named,
hostile + direct refusals, SIGKILL cross-shift
exactly-once, mock leg; CLI cross-process with real
exec).


### 1.85 observation trap (PM sequence 2026-12-23d slice 6)

**What.** `observe({ name, kind: "metric", value, unit?,
attributes? })` records a structured metric and
`observe({ name, kind: "event", message, value?,
attributes? })` a structured event, as one host-owned
trap. Each observation journals `observation-recorded`
with its fields and returns `{observationId, name, kind,
value, unit, message, attributes}`; observations render
in the run timeline in plain words and query after the
fact with `agentts observe list <runId> [--name NAME]
[--json]`. A replayed observation journals nothing
twice, so SIGKILL cross-shift is exactly-once. Metric
without a finite value, event without a message, bad
kind/name/unit, non-scalar or secret-named attributes,
secret-named or unknown fields, and direct-trap garbage
refuse named `ObservationRefusal`, nothing recorded.
Caps: name 128 chars, message 1024, unit 32, 32
attributes (key 64, string value 256). Host-owned: the
mock adapter records identically.

**State.** Tested (`tests/test-observation.ts`, section
`observation`: metric/event round-trip + timeline + list
query, hostile + direct refusals, SIGKILL cross-shift
exactly-once, mock leg; CLI cross-process with real
exec).


### 1.86 retry-policy trap (PM sequence 2026-12-23d slice 7)

**What.** `retryPolicy({ name?, attempt, maxAttempts,
baseBackoffMs?, jitterMs?, maxTotalDelayMs?, outcome:
"failed" | "succeeded", error? })` is declarative retry
with backoff/jitter budget journaled per attempt. The
workflow consults the policy after each attempt; on a
failed attempt with attempts left the host sleeps the
declared delay — exponential backoff `baseBackoffMs *
2^(attempt-1)` (capped 60000ms) plus deterministic
jitter in `[0, jitterMs]` derived from the trap, so
replay computes the same delay — and returns
`retry: true` for the workflow to loop. Attempts are
bounded named: at `maxAttempts` or when cumulative delay
would exceed `maxTotalDelayMs` the result is
`retry: false, exhausted: true` with reason
`max-attempts` / `delay-budget`, journaled
`retry-exhausted`; every attempt journals
`retry-attempt` with outcome/delay/reason, queryable
with `agentts retry list <runId> [--json]`. The declared
policy is fixed per name per run and attempts must
arrive in sequence 1,2,3… — drift, repeats, skips,
attempt beyond maxAttempts, bad bounds/outcome,
secret-named or unknown fields, and direct-trap garbage
refuse named `RetryRefusal`, nothing journaled. A
replayed attempt returns its journaled decision without
re-sleeping, so SIGKILL cross-shift is exactly-once.
Caps: maxAttempts 1–10, baseBackoffMs/jitterMs 0–60000,
error 512 chars. Host-owned: the mock adapter records
identically.

**State.** Tested (`tests/test-retry-policy.ts`, section
`retry-policy`: flaky loop to success + backoff journal,
max-attempts + delay-budget exhaustion named, hostile +
direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process with real exec).

### 1.87 circuit-breaker trap (PM sequence 2026-12-23e slice 1)

**What.** `circuitBreaker({ key?, failureThreshold,
cooldownMs, outcome: "check" | "failed" | "succeeded",
error? })` is a durable per-key breaker
(closed/open/half-open). Closed: "check" is allowed,
"succeeded" resets the consecutive-failure count,
"failed" increments it and at `failureThreshold` the
breaker opens (journaled `circuit-opened` with the
cooldown). Open: every call before the cooldown elapses
refuses named `CircuitOpen` (journaled
`circuit-refused` with retryAfterMs); after it, the next
call half-opens (journaled `circuit-half-open`) and
admits one probe — a second "check" while the probe is
in flight refuses named probe-in-flight. Probe
"succeeded" closes (journaled `circuit-closed`, failures
reset); probe "failed" re-opens for a fresh cooldown.
Every accepted call journals `circuit-call`, queryable
with `agentts circuit list <runId> [--key KEY] [--json]`,
and renders in the timeline in plain words. The declared
threshold/cooldown are fixed per key per run — drift,
bad bounds/outcome, error on a non-failed outcome,
secret-named or unknown fields, and direct-trap garbage
refuse named `CircuitRefusal`, nothing journaled. A
replayed call returns (or re-throws) its journaled
decision, so SIGKILL cross-shift state is exact,
exactly-once. Caps: failureThreshold 1–100, cooldownMs
0–3600000, error 512 chars. Host-owned: the mock adapter
records identically.

**State.** Tested (`tests/test-circuit-breaker.ts`,
section `circuit-breaker`: open at threshold + named
refusal + half-open probe close/re-open, hostile +
direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process with real exec).

### 1.88 fallback-chain trap (PM sequence 2026-12-23e slice 2)

**What.** `fallbackChain({ name?, chain, candidate,
outcome: "failed" | "succeeded", error? })` attempts
ordered named fallbacks durably. The workflow tries each
candidate in the declared order and reports its outcome;
a "failed" candidate journals `fallback-attempt` with
its error and returns `next` naming the following
candidate to try, the first "succeeded" candidate wins
(`won: true`, journaled `fallback-won`) and no later
candidate is attempted, and the last candidate failing
is exhaustion named (`exhausted: true`, reason
"exhausted", journaled `fallback-exhausted`). Every
attempt is queryable with `agentts fallback list <runId>
[--name NAME] [--json]` and renders in the timeline in
plain words. The declared chain is fixed per name per
run and candidates must arrive in declared order —
drift, skips, repeats, a candidate outside the chain, a
call after the chain settled, duplicate/empty/oversized
chain, bad outcome, error on a succeeded outcome,
secret-named name/candidate/field, unknown fields, and
direct-trap garbage refuse named `FallbackRefusal`,
nothing journaled. A replayed attempt returns its
journaled decision, so SIGKILL cross-shift is
exactly-once per attempt. Caps: chain 1–16 distinct
candidates, error 512 chars. Host-owned: the mock
adapter records identically.

**State.** Tested (`tests/test-fallback-chain.ts`,
section `fallback-chain`: first-success-wins + settled
refusal, exhaustion named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI
cross-process with real exec).

### 1.89 consensus-vote trap (PM sequence 2026-12-23e slice 3)

**What.** `consensusVote({ name?, voters, quorum, voter,
vote: "approve" | "reject", reason? })` casts N named
voters against a quorum threshold durably. Each voter
votes once, in any order; every vote journals
`consensus-vote` with the running tally. Approvals
reaching quorum pass at once (`decided: true, passed:
true`, reason "quorum", journaled `consensus-decided`)
and no later voter votes; once rejections make quorum
unreachable the vote parks named (`parked: true`, reason
"tie" when approvals equal rejections, else "no-quorum",
journaled `consensus-parked`) for a human or a fresh
round under a new name. Every vote is queryable with
`agentts consensus list <runId> [--name NAME] [--json]`
and renders in the timeline in plain words. The voter
list and quorum are fixed per name per run — drift, a
repeat vote, a voter outside the list, a call after the
vote settled, duplicate/empty/oversized voters, quorum
outside 1..voters, bad vote, oversized reason,
secret-named name/voter/field, unknown fields, and
direct-trap garbage refuse named `ConsensusRefusal`,
nothing journaled. A replayed vote returns its journaled
decision, so SIGKILL cross-shift is exactly-once per
vote. Caps: voters 1–16 distinct, reason 512 chars.
Host-owned: the mock adapter records identically.

**State.** Tested (`tests/test-consensus-vote.ts`,
section `consensus-vote`: quorum pass + settled refusal,
tie and no-quorum parks named, hostile + direct
refusals, SIGKILL cross-shift exactly-once, mock leg;
CLI cross-process with real exec).

### 1.90 reflection trap (PM sequence 2026-12-23e slice 4)

**What.** `reflection({ name?, maxRounds, round,
verdict: "accept" | "revise", critique?, score? })` runs
bounded self-critique rounds durably. Each round is
declared in exact sequence 1..maxRounds; every round
journals `reflection-round` with its critique/score.
"revise" requires a critique and continues while rounds
remain (`reason: "continue"`, `nextRound` names the next
round); "accept" stops at once (`stopped: true,
accepted: true`, reason "accepted", journaled
`reflection-accepted`) and no later round runs; a
"revise" on the last allowed round stops named
(`exhausted: true`, reason "max-rounds", journaled
`reflection-exhausted`) for a human or a fresh loop
under a new name. Every round is queryable with
`agentts reflection list <runId> [--name NAME] [--json]`
and renders in the timeline in plain words. maxRounds
is fixed per name per run — drift, a repeat/skip/
out-of-bound round, a call after the loop stopped,
maxRounds outside 1–16, bad verdict, a revise without
critique, oversized critique, score outside integer
0–100, secret-named name/field, unknown fields, and
direct-trap garbage refuse named `ReflectionRefusal`,
nothing journaled. A replayed round returns its
journaled result, so SIGKILL cross-shift keeps the
bound exact, exactly once per round. Caps: maxRounds
1–16, critique 1024 chars. Host-owned: the mock adapter
records identically.

**State.** Tested (`tests/test-reflection.ts`, section
`reflection`: accept stop + settled refusal, max-rounds
stop named, hostile + direct refusals, SIGKILL
cross-shift bound exact exactly-once, mock leg; CLI
cross-process with real exec).

### 1.91 file-watch trap (PM sequence 2026-12-23e slice 5)

**What.** `fileWatch({ name?, path, timeoutMs,
pollMs?, expectedHash?, baselineHash? })` waits for a
named file to change, host-owned and journaled. With
`expectedHash` (sha256 hex) it waits until the file
exists with exactly that hash (reason
"hash-matched"); with `baselineHash` until the hash
differs from the baseline (appearance, edit, or
deletion); with neither it captures the initial
state and waits for any change from it. The wait is
bounded by `timeoutMs` (0 = one check): expiry
returns named (`timedOut: true`, reason "timeout",
journaled `file-watch-timeout`), never a hang.
Polling sleeps `pollMs` between checks — no
busy-spin, and `polls` is journaled. Start journals
`file-watch-started` with the initial hash and the
deadline, so a SIGKILL mid-wait resumes the same
bound on replay: a change made while the driver was
dead is seen and the terminal event journals exactly
once. Every watch is queryable with
`agentts file-watch list <runId> [--name NAME]
[--json]` and renders in the timeline in plain
words. Bad path, directory/non-file, oversized
file, timeout/poll out of range, malformed hash,
both hashes, secret-named name/field/path, unknown
fields, spec drift on replay, and direct-trap
garbage refuse named `FileWatchRefusal`. Caps:
timeoutMs 0–60000, pollMs 10–5000, path 1024 chars,
file 16 MiB. Host-owned: the mock adapter records
identically.

**State.** Tested (`tests/test-file-watch.ts`,
section `file-watch`: change + hash-match +
appearance, timeout named with bounded polls,
hostile + direct refusals, SIGKILL mid-wait
cross-shift deadline resume exactly-once, mock leg;
CLI cross-process with real exec).

### 1.92 dependency-wait trap (PM sequence 2026-12-23e slice 6)

**What.** `dependencyWait({ name?, dependencies,
timeoutMs, pollMs? })` waits on named run/artifact
states, host-owned and journaled, until EVERY
dependency is satisfied: `{kind:"run", runId,
state?}` (state default "done"; queued/running/held/
done/failed/cancelled) when that run — in this
namespace; another namespace's run reads as missing,
never confirmed — reaches the named state, and
`{kind:"artifact", artifact, version?}` when the
named artifact exists at version >= `version`
(default 1). A missing run/artifact is waited on (it
may be submitted/published later). A run reaching a
terminal state other than the named one can never
satisfy, so the wait returns named failed
(`failed: true`, reason "failed") at once. The wait
is bounded by `timeoutMs` (0 = one check): expiry
returns named (`timedOut: true`, reason "timeout",
journaled `dependency-wait-timeout`), never a hang.
Polling sleeps `pollMs` between checks — no
busy-spin, and `polls` is journaled. Start journals
`dependency-wait-started` with the dependencies and
the deadline, so a SIGKILL mid-wait resumes the same
bound on replay: dependencies satisfied while the
driver was dead are seen and the terminal event
journals exactly once. Every wait is queryable with
`agentts dependency-wait list <runId> [--name NAME]
[--json]` and renders in the timeline in plain
words. Empty/oversized/duplicate dependencies,
self-dependency, bad kind/runId/state/artifact/
version, timeout/poll out of range, secret-named
name/field/dependency, unknown fields, spec drift
on replay, corrupt artifact, and direct-trap
garbage refuse named `DependencyWaitRefusal`. Caps:
32 dependencies, timeoutMs 0–60000, pollMs
10–5000, version 1–1000000. Host-owned: the mock
adapter records identically.

**State.** Tested (`tests/test-dependency-wait.ts`,
section `dependency-wait`: cross-run producer done +
artifact v2 satisfied, terminal-wrong run failed
named, timeout named with bounded polls, hostile +
direct refusals, SIGKILL mid-wait cross-shift
deadline resume exactly-once, mock leg; CLI
cross-process).

### 1.93 lineage trap (PM sequence 2026-12-23e slice 7)

**What.** `lineage({ name?, inputs, output, query? })`
records input->output provenance edges, host-owned
and journaled: one edge per input (`input ->
output`, the output derived from each input) in the
named graph (default `"default"`; journal-derived
per name per run, so edges accumulate across calls
and a SIGKILL replay returns the stored result,
edges recorded exactly once). `inputs: []`
registers `output` as a source node / queries
without recording; re-recording an existing edge is
idempotent (`recorded` lists only newly added
edges). The result is the query: `{name, inputs,
output, recorded, edges, nodes, query, ancestors,
descendants, edgeCount, nodeCount}` — the whole
named graph plus the transitive provenance of
`query` (default `output`; ancestors = everything it
derives from, descendants = everything derived from
it), sorted. A cycle is refused named: a self-loop,
or an edge that would close a loop (`output`
already an ancestor of an input), refuses the whole
call atomically — no edge from that call journals.
Queryable outside the run with `agentts lineage
list <runId> [--name NAME] [--node NODE] [--json]`
(with `--node`, that node's ancestors/descendants in
the recorded graph; an unknown node refuses named)
and renders in the timeline in plain words. Node
names match the artifact-name shape.
Duplicate/oversized/non-array inputs, bad node/query
names, unknown query node, secret-named
name/field/node, unknown fields, and direct-trap
garbage refuse named `LineageRefusal`, nothing
journaled. Caps: 32 inputs per call, 512 edges and
512 nodes per named graph, node names at most 128
chars. Host-owned: the mock adapter records
identically.

**State.** Tested (`tests/test-lineage.ts`, section
`lineage`: ancestors/descendants exact, query-only
+ idempotent re-record, cycle/self-loop atomic
refusal, hostile + direct refusals, SIGKILL
cross-shift exactly-once, mock leg; CLI
cross-process).

### 1.94 lease trap (PM sequence 2026-12-23f slice 1)

**What.** `lease({ name?, holder, action, ttlMs? })`
is a durable named lease, host-owned and journaled:
action `"acquire"` | `"renew"` | `"release"` |
`"status"` on the named lease (default `"default"`;
journal-derived per name per run, so holder/expiry
survive SIGKILL and a replay returns the stored
result, the transition journaled exactly once).
Acquire takes a free or expired lease for `ttlMs`
(default 60000, 50..3600000) — an expired lease is
reclaimable and `reclaimedFrom` names the previous
holder; acquiring a lease another holder holds
unexpired (or re-acquiring your own) refuses named.
Renew/release only by the current unexpired holder.
Status reports held/expired/free. Result:
`{name, holder, action, status, ttlMs,
acquiredAtMs, expiresAtMs, previousHolder,
reclaimedFrom}`. Queryable outside the run with
`agentts lease list <runId> [--name NAME] [--json]`
and renders in the timeline in plain words. Bad
holder/action, `ttlMs` out of range or on
release/status, secret-named name/field/holder,
unknown fields, and direct-trap garbage refuse named
`LeaseRefusal`, nothing journaled. Host-owned: the
mock adapter leases identically.

**State.** Tested (`tests/test-lease.ts`, section
`lease`: acquire/renew/release/status exact, expiry
reclaim, conflict + non-holder hostile + direct
refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).

### 1.95 barrier trap (PM sequence 2026-12-23f slice 2)

**What.** `barrier({ name?, parties, party, quorum?,
timeoutMs? })` records a named party's arrival at a
durable barrier, host-owned and journaled
(journal-derived per name per run, so arrivals
survive SIGKILL and a replay returns the stored
result, each arrival journaled exactly once).
`parties` is fixed per name per run (drift refuses
named) and `quorum` defaults to all parties. The
barrier releases only when distinct arrivals reach
quorum (`barrier-released` journaled); before that
`status: "waiting"` names who is missing. A
duplicate arrival is idempotent (`duplicate: true`,
distinct count unchanged); a late party after
release passes through released. `timeoutMs`
(50..3600000) sets a deadline from the first
arrival: an arrival after it with quorum unreached
settles `status: "timeout"` (`barrier-timeout`
journaled, nobody released). Result: `{name,
parties, party, quorum, arrived, missing,
duplicate, released, timedOut, status,
deadlineMs}`. Queryable with `agentts barrier list
<runId> [--name NAME] [--json]` and renders in the
timeline in plain words. Undeclared party,
duplicate/oversized parties, bad quorum/timeout,
spec drift, secret-named name/field/party, unknown
fields, and direct-trap garbage refuse named
`BarrierRefusal`, nothing journaled. Cap: 32
parties. Host-owned: the mock adapter arrives
identically.

**State.** Tested (`tests/test-barrier.ts`, section
`barrier`: quorum + all-parties release exact,
duplicate idempotent, timeout named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.96 priority-queue trap (PM sequence 2026-12-23f slice 3)

**What.** `priorityQueue({ name?, op, item?,
priority?, payload?, deliveryId?, maxDeliveries?
})` is a durable priority queue, host-owned and
journaled (journal-derived per name per run, so
pending/inflight/dead state survives SIGKILL and a
replay returns the stored result, each op journaled
exactly once). `"enqueue"` adds `item` at integer
`priority` (default 0, -1000..1000, higher first)
with JSON `payload` (at most 16KB, no secret-named
keys) and `maxDeliveries` (default 3, 1..10);
enqueueing a live item refuses named. `"dequeue"`
takes the highest-priority pending item, FIFO
within a priority, inflight as `deliveryId`
`"<item>#<attempt>"`; empty returns
`status: "empty"`. `"ack"` settles an inflight
delivery; `"nack"` redelivers it, bounded — at
`maxDeliveries` attempts it dead-letters
(`status: "dead"`). `"status"` reports only.
Ack/nack of an unknown delivery refuses named.
Result: `{name, op, status, item, priority,
payload, deliveryId, attempts, pending, inflight,
dead}` (pending in dequeue order). Queryable with
`agentts priority-queue list <runId> [--name NAME]
[--json]`; timeline plain words. Bad
op/item/priority/maxDeliveries, oversized/secret
payload, secret-named name/field/item, unknown
fields, and direct-trap garbage refuse named
`PriorityQueueRefusal`, nothing journaled. Cap: 256
items per queue. Host-owned: mock identical.

**State.** Tested (`tests/test-priority-queue.ts`,
section `priority-queue`: order + FIFO exact,
ack/nack redelivery + dead-letter bounded, hostile
+ direct refusals, SIGKILL cross-shift
exactly-once, mock leg; CLI cross-process).

### 1.97 sampling trap (PM sequence 2026-12-23f slice 4)

**What.** `sampling({ name?, seed, items, count })`
draws `count` items without replacement from
`items`, deterministic and journaled: the named
algorithm `sha256-mulberry32-fisher-yates-v1` seeds
a mulberry32 PRNG from `sha256(seed + canonical
items)` and Fisher-Yates shuffles, so the same
seed + items + count always yields the same sample
— across calls, names, adapters, and SIGKILL replay
(stored result returned, sample journaled exactly
once per call). `seed` is 1..128 chars, `items`
1..256 distinct artifact-shaped names, `count`
0..items.length. Result: `{name, seed, items,
count, sample, algorithm, sampleHash}`. Queryable
with `agentts sampling list <runId> [--name NAME]
[--json]`; timeline plain words.
Duplicate/empty/oversized items, count out of
range, bad seed, secret-named name/field/item,
unknown fields, and direct-trap garbage refuse
named `SamplingRefusal`, nothing journaled.
Host-owned: the mock adapter samples identically.

**State.** Tested (`tests/test-sampling.ts`,
section `sampling`: exact sample pinned,
determinism across calls/names, hostile + direct
refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).

### 1.98 diff trap (PM sequence 2026-12-23f slice 5)

**What.** `diff({ name?, before, after,
maxChanges? })` computes the structured diff of two
JSON values, host-owned and journaled
(`diff-computed` per name per run; a SIGKILL replay
returns the stored result, diff computed exactly
once). Objects recurse over sorted keys, arrays
compare index-wise, a type/scalar change is one
`"changed"` entry, a one-sided key/index is
`"added"`/`"removed"` with the whole subtree as
its value; paths are `$.a.b` / `$.arr[0]`. Result:
`{name, changes: [{path, kind, before, after}],
added, removed, changed, total, identical}` (the
absent side is null). Oversized refuses named:
either input over 64KB canonical JSON, or more
changes than `maxChanges` (default 256, 1..256) —
nothing journaled. Secret-named keys anywhere in
before/after refuse. Queryable with `agentts diff
list <runId> [--name NAME] [--json]`; timeline
plain words. Bad `maxChanges`, secret-named
name/field/key, unknown fields, and direct-trap
garbage refuse named `DiffRefusal`. Host-owned:
the mock adapter diffs identically.

**State.** Tested (`tests/test-diff.ts`, section
`diff`: added/removed/changed paths exact incl.
nested/array/type-change, identical, oversized
hostile + direct refusals, SIGKILL cross-shift
exactly-once, mock leg; CLI cross-process).

### 1.99 assertion trap (PM sequence 2026-12-23f slice 6)

**What.** `assertion({ name?, condition, message?,
detail? })` is an invariant assertion, host-owned
and journaled. A true condition journals
`assertion-passed` and the run continues. A false
condition parks the run held (`assertion-parked`
with the message) until an operator decides:
`agentts assertion override <runId> [--by NAME]
[--reason TEXT]` resumes it (`status:
"overridden"`, by/reason journaled
`assertion-overridden`), or `agentts assertion
fail <runId> [--by NAME] [--reason TEXT]` settles
it — the trap throws named `AssertionFailure`
(`assertion-failed` journaled; replay throws the
same failure, never re-parks). Pass/override
replays after SIGKILL return the stored result
exactly once. Result: `{name, condition, passed,
status, message, overridden, by, reason}`.
Queryable with `agentts assertion list <runId>
[--name NAME] [--json]`; timeline plain words.
Non-boolean condition, oversized message/detail,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named
`AssertionRefusal`, nothing journaled. Host-owned:
the mock adapter asserts identically.

**State.** Tested (`tests/test-assertion.ts`,
section `assertion`: pass continues, failure parks,
override resumes, fail settles named, hostile +
direct refusals, SIGKILL-while-parked cross-shift
exactly-once, mock leg; CLI cross-process).

### 1.100 routing trap (PM sequence 2026-12-23f slice 7)

**What.** `routing({ name?, input, rules,
defaultTarget? })` routes a named JSON-object input
to a named target by deterministic first-match
rules, host-owned and journaled (`routing-routed`
carries target, matched rule, and the input hash —
never the input; a SIGKILL replay returns the
stored decision exactly once). A rule is `{target,
field, op, value?}`: `field` is a dotted path into
input, `op` one of `equals`, `notEquals`,
`contains` (substring or array membership), `gt`,
`gte`, `lt`, `lte`, `exists`. A missing field
matches nothing except by absence — `notEquals`
requires presence. No rule matching routes to
`defaultTarget` (`matchedRuleIndex: -1, reason:
"default"`) or, without one, refuses named
no-match, nothing journaled. Result: `{name,
target, matchedRuleIndex, reason, ruleCount,
inputHash}`. Queryable with `agentts routing list
<runId> [--name NAME] [--json]`; timeline plain
words. Empty/oversized rules, bad target/field/op,
oversized input, secret-named key in input,
secret-named name/field/target, unknown fields,
and direct-trap garbage refuse named
`RoutingRefusal`. Caps: 32 rules, input 16KB.
Host-owned: the mock adapter routes identically.

**State.** Tested (`tests/test-routing.ts`, section
`routing`: first-match exact across ops, default
target, no-match named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI
cross-process).

### 1.101 deduplication trap (PM sequence 2026-12-23g slice 1)

**What.** `deduplication({ name?, item, window? })`
keeps a durable named seen-set per name per run,
host-owned and journaled (`deduplication-seen` /
`deduplication-duplicate`; a SIGKILL replay returns
the stored decision exactly once). The first
occurrence of `item` passes; a repeat inside the
bounded window is suppressed named
`duplicate: true`. Only the last `window` distinct
items (default 256, cap 1024, fixed per name —
drift refuses) are remembered, oldest evicted
first and named, so an evicted item passes again
as new. Result: `{name, item, duplicate, window,
seenCount, duplicateCount, totalCount, evicted,
firstSeenIndex}`. Queryable with `agentts
deduplication list <runId> [--name NAME] [--json]`;
timeline plain words. Bad item/window, window
drift, secret-named name/field/item, unknown
fields, and direct-trap garbage refuse named
`DeduplicationRefusal`. Host-owned: the mock
adapter deduplicates identically.

**State.** Tested (`tests/test-deduplication.ts`,
section `deduplication`: first-pass/duplicate exact,
window eviction exact, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI
cross-process).

### 1.102 batching trap (PM sequence 2026-12-23g slice 2)

**What.** `batching({ name?, op, item?, size?,
maxAgeMs? })` accumulates a durable named batch
per name per run, host-owned and journaled
(`batching-added` / `batching-flushed` /
`batching-status`; a SIGKILL replay returns the
stored result exactly once, a flush never journals
twice). The first `add` declares `size` (1..256)
and optionally `maxAgeMs` (50..3600000), fixed per
name — drift refuses. Reaching `size` flushes
(`flushReason: "size"`); an add landing after the
oldest pending item aged past `maxAgeMs` flushes
the pending batch first (`"age"`, `partial` named)
then adds; op `"flush"` flushes pending partial
named (`"manual"`), an empty flush refuses named;
op `"status"` reports pending. Result: `{name, op,
item, size, maxAgeMs, pending, pendingCount,
flushed, batch, batchIndex, flushReason, partial,
flushCount}`. Queryable with `agentts batching
list <runId> [--name NAME] [--json]`; timeline
plain words. Bad op/item/size/maxAgeMs, threshold
drift, secret-named name/field/item, unknown
fields, and direct-trap garbage refuse named
`BatchingRefusal`. Host-owned: the mock adapter
batches identically.

**State.** Tested (`tests/test-batching.ts`,
section `batching`: size/age/manual thresholds
exact, partial named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI
cross-process).

### 1.103 aggregation trap (PM sequence 2026-12-23g slice 3)

**What.** `aggregation({ name?, items })` computes
deterministic sum/count/min/max/avg over named
numeric items (`{name, value}`, 1..256 distinct
names, finite values with |value| <= 1e15),
host-owned and journaled (`aggregation-computed`
carries the aggregates, item names, min/max items,
and the items hash — never the raw item list; a
SIGKILL replay returns the stored result exactly
once). Ties for min/max keep the first item.
Result: `{name, count, sum, min, max, avg,
minItem, maxItem, itemsHash}`. Queryable with
`agentts aggregation list <runId> [--name NAME]
[--json]`; timeline plain words. Empty/duplicate/
oversized items, non-numeric or oversized values,
secret-named name/field/item, unknown fields, and
direct-trap garbage refuse named
`AggregationRefusal`. Host-owned: the mock adapter
aggregates identically.

**State.** Tested (`tests/test-aggregation.ts`,
section `aggregation`: aggregates exact incl. ties
and negatives, hostile + direct refusals, SIGKILL
cross-shift exactly-once, mock leg; CLI
cross-process).

### 1.104 ranking trap (PM sequence 2026-12-23g slice 4)

**What.** `ranking({ name?, items, limit?, order? })`
ranks scored items (`{name, score}`, 1..256
distinct names, finite scores with |score| <=
1e15) deterministically, host-owned and journaled
(`ranking-ranked` carries the ranked list, order,
limit, and ranking hash; a SIGKILL replay returns
the stored result exactly once). `order` is
`"desc"` (default) or `"asc"`; equal scores keep
input order (stable tie-break, named
`tieBreak: "input-order"`) and share a competition
rank (1, 2, 2, 4); `limit` truncates after
ranking. Result: `{name, ranked: [{name, score,
rank}], count, limit, order, tieBreak,
rankingHash}`. Queryable with `agentts ranking
list <runId> [--name NAME] [--json]`; timeline
plain words. Empty/duplicate/oversized items, bad
or oversized scores, bad limit/order, secret-named
name/field/item, unknown fields, and direct-trap
garbage refuse named `RankingRefusal`. Host-owned:
the mock adapter ranks identically.

**State.** Tested (`tests/test-ranking.ts`, section
`ranking`: order/ties/limit/asc exact, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.105 join trap (PM sequence 2026-12-23g slice 5)

**What.** `joinPairs({ name?, side, key?, item? })`
records durable named left/right arrivals per name
per run and emits joined pairs on key match
exactly once, host-owned and journaled
(`join-arrived` / `join-joined` / `join-closed` /
`join-status`; a SIGKILL replay returns the stored
result exactly once, a pair never joins twice).
Side `"close"` ends the join and names the
unmatched left/right keys; `"status"` reports
pending keys. Duplicate arrival on a side+key,
arrival on an already-joined key, arrival after
close, and a second close refuse named. Cap: 256
keys per side. Result: `{name, side, key, item,
matched, partnerItem, leftItem, rightItem,
pendingLeft, pendingRight, unmatchedLeft,
unmatchedRight, closed, matchedCount}`. Queryable
with `agentts join list <runId> [--name NAME]
[--json]`; timeline plain words. Bad side/key/
item, secret-named name/field/key/item, unknown
fields, and direct-trap garbage refuse named
`JoinRefusal`. Host-owned: the mock adapter joins
identically.

**State.** Tested (`tests/test-join.ts`, section
`join`: pairs exact, unmatched at close named,
hostile + direct refusals, SIGKILL cross-shift
exactly-once, mock leg; CLI cross-process).

### 1.106 window-counter trap (PM sequence 2026-12-23g slice 6)

**What.** `windowCounter({ name?, op?, limit,
windowMs, mode?, amount? })` keeps a durable named
window count per name per run, host-owned and
journaled (`window-counter-hit` /
`window-counter-refused` / `window-counter-status`;
a SIGKILL replay returns the stored result exactly
once). Config (`limit` 1..10000, `windowMs`
50..3600000, `mode` `"fixed"` default or
`"sliding"`) is fixed per name — drift refuses.
Fixed mode anchors the window at the first hit
after expiry; sliding mode counts hits with
`atMs > now - windowMs` (boundary hit expired).
Time is the run's host clock (virtual jumps on
sleep/cron; real starts at wall time). A
hit exceeding `limit` returns `allowed: false,
reason: "over-limit"` named, count unchanged.
Result: `{name, op, mode, limit, windowMs, amount,
count, remaining, allowed, reason, windowStartMs,
resetsAtMs}`. Queryable with `agentts
window-counter list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/mode/
limit/windowMs/amount, config drift, secret-named
name/field, unknown fields, and direct-trap
garbage refuse named `WindowCounterRefusal`.
Host-owned: the mock adapter counts identically.

**State.** Tested (`tests/test-window-counter.ts`,
section `window-counter`: fixed/sliding counts and
expiry exact, over-limit named, hostile + direct
refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).

### 1.107 semaphore trap (PM sequence 2026-12-23g slice 7)

**What.** `semaphore({ name?, holder, action,
permits? })` keeps durable named permits per name
per run, host-owned and journaled
(`semaphore-acquired` / `semaphore-released` /
`semaphore-status`; a SIGKILL replay returns the
stored result exactly once). The first acquire
declares `permits` (1..64, fixed per name — drift
refuses). Over-acquire with all permits held
refuses named with the holders, duplicate acquire
by a holder refuses named, release by a
non-holder refuses named. Result: `{name, holder,
action, permits, holders, available, status}`.
Queryable with `agentts semaphore list <runId>
[--name NAME] [--json]`; timeline plain words.
Bad holder/action/permits, permits drift,
secret-named name/field/holder, unknown fields,
and direct-trap garbage refuse named
`SemaphoreRefusal`. Host-owned: the mock adapter
semaphores identically.

**State.** Tested (`tests/test-semaphore.ts`,
section `semaphore`: permits exact, over-acquire
and non-holder release named, hostile + direct
refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).


### 1.108 cache trap (PM sequence 2026-12-23h slice 1)

**What.** `cache({ name?, key, op, value?, ttlMs?,
version? })` keeps durable named entries per name
per run, host-owned and journaled (`cache-set` /
`cache-hit` / `cache-miss` / `cache-expired` /
`cache-invalidated` / `cache-status`; a SIGKILL
replay returns the stored result exactly once).
Set stores a JSON value with optional TTL and
version (a version at or below the stored one
refuses named stale; omitted auto-increments).
Get is hit/miss, or expired with the value
withheld at or past the TTL boundary. Invalidate
is exact — an absent key refuses named. Result:
`{name, key, op, status, value, version,
expiresAt, ttlMs}`. Queryable with `agentts cache
list <runId> [--name NAME] [--json]`; timeline
plain words. Bad key/op/ttl/version, stale
version, set without value, secret-named
name/key/field/value, unknown fields, and
direct-trap garbage refuse named `CacheRefusal`.
Host-owned: the mock adapter caches identically.

**State.** Tested (`tests/test-cache.ts`, section
`cache`: set/hit/expired/invalidate exact, hostile
+ direct refusals, SIGKILL cross-shift
exactly-once, mock leg; CLI cross-process).


### 1.109 pagination trap (PM sequence 2026-12-23h slice 2)

**What.** `paginate({ name?, op, items?, pageSize?,
cursor? })` keeps a durable named cursor over
ordered items per name per run, host-owned and
journaled (`pagination-opened` / `pagination-page`
/ `pagination-status`; a SIGKILL replay returns
the stored result exactly once). Open declares
items (at most 1000 strings) and pageSize (1..100)
fixed per name and returns the first page plus an
opaque cursor; next requires that cursor and
pages exactly once to exhausted. A tampered cursor
(checksum mismatch) and a gap cursor (offset not
the journaled offset) refuse named, as do re-open,
next before open, and next when exhausted. Result:
`{name, op, status, page, offset, nextOffset,
total, pageSize, cursor, done}`. Queryable with
`agentts pagination list <runId> [--name NAME]
[--json]`; timeline plain words. Bad
op/items/pageSize/cursor, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `PaginationRefusal`. Host-owned: the mock
adapter paginates identically.

**State.** Tested (`tests/test-pagination.ts`,
section `pagination`: pages exact exactly once,
tamper/gap named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI
cross-process).


### 1.110 debounce trap (PM sequence 2026-12-23h slice 3)

**What.** `debounce({ name?, op, value?, quietMs?,
maxWaitMs?, force? })` coalesces a durable named
burst per name per run, host-owned and journaled
(`debounce-pushed` / `debounce-flushed` /
`debounce-status`; a SIGKILL replay returns the
stored result exactly once). The first push
declares quietMs and maxWaitMs (maxWaitMs >=
quietMs, fixed per name — drift refuses); a burst
is due at the earlier of last-push+quietMs and
first-push+maxWaitMs. Flush before due refuses
named unless forced, flush with nothing pending
refuses named, and a push at or past due
auto-flushes the prior burst first. Each flush
journals exactly once with its reason (quiet /
max-wait / forced). Result: `{name, op, status,
burst, pending, values, flushedValues, flushDueAt,
quietMs, maxWaitMs, reason}`. Queryable with
`agentts debounce list <runId> [--name NAME]
[--json]`; timeline plain words. Bad
op/value/bounds, config drift, secret-named
name/field, unknown fields, and direct-trap
garbage refuse named `DebounceRefusal`. Host-owned:
the mock adapter debounces identically.

**State.** Tested (`tests/test-debounce.ts`,
section `debounce`: quiet/max-wait/auto/forced
flush exact, hostile + direct refusals, SIGKILL
cross-shift exactly-once, mock leg; CLI
cross-process).


### 1.111 fencing trap (PM sequence 2026-12-23h slice 4)

**What.** `fencing({ name?, holder, op, token?,
value? })` issues monotonic fencing tokens for a
named resource per name per run, host-owned and
journaled (`fencing-acquired` / `fencing-written`
/ `fencing-released` / `fencing-status`; a SIGKILL
replay returns the stored result exactly once).
Acquire issues counter+1 and supersedes any prior
holder; write/release must carry the current
holder and token — a stale holder refuses named
with the current token and holder, a future token
and a non-holder refuse named. Release frees the
resource; the counter never goes back. Result:
`{name, holder, op, status, token, currentHolder,
value}`. Queryable with `agentts fencing list
<runId> [--name NAME] [--json]`; timeline plain
words. Bad holder/op/token/value, fields on the
wrong op, secret-named name/holder/field, unknown
fields, and direct-trap garbage refuse named
`FencingRefusal`. Host-owned: the mock adapter
fences identically.

**State.** Tested (`tests/test-fencing.ts`, section
`fencing`: monotonic tokens exact, stale write
named, hostile + direct refusals, SIGKILL
cross-shift exactly-once, mock leg; CLI
cross-process).


### 1.112 outbox trap (PM sequence 2026-12-23h slice 5)

**What.** `outbox({ name?, op, id?, payload? })`
keeps a durable named outbox per name per run,
host-owned and journaled (`outbox-published` /
`outbox-acked` / `outbox-pending` /
`outbox-duplicate` / `outbox-status`; a SIGKILL
replay returns the stored result exactly once).
Publish records id+payload exactly once:
re-publishing an unacked id with the same payload
is named already-published, with a different
payload refuses named conflict, and an acked id is
never republished. Pending redelivers every
unacked id+payload in publish order; ack of an
unknown or already-acked id refuses named. Result:
`{name, op, id, status, payload, pendingIds,
pendingPayloads, published, acked, pending}`.
Queryable with `agentts outbox list <runId>
[--name NAME] [--json]`; timeline plain words. Bad
id/op/payload, fields on the wrong op, secret-named
name/id/field, unknown fields, and direct-trap
garbage refuse named `OutboxRefusal`. Host-owned:
the mock adapter outboxes identically.

**State.** Tested (`tests/test-outbox.ts`, section
`outbox`: publish/ack exact, unacked redelivered,
acked never republished, hostile + direct
refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).


### 1.113 feature-flag trap (PM sequence 2026-12-23h slice 6)

**What.** `featureFlag({ name?, op, flag?,
rolloutPercent?, subject? })` keeps
namespace-scoped flags per scope (`name`) per run,
host-owned and journaled (`feature-flag-defined` /
`feature-flag-checked` / `feature-flag-status`; a
SIGKILL replay returns the stored result exactly
once). Define declares flag + rolloutPercent
(0..100, fixed per flag — drift refuses, same
percent named already-defined); check requires a
defined flag (unknown refuses named) and buckets
deterministically by scope+subject hash (bucket
0..99, enabled iff bucket < rolloutPercent; one
subject buckets identically across flags). Result:
`{name, op, flag, subject, status, rolloutPercent,
bucket, enabled, flags}`. Queryable with `agentts
feature-flag list <runId> [--name NAME] [--json]`;
timeline plain words. Bad flag/op/percent/subject,
fields on the wrong op, secret-named
name/flag/subject/field, unknown fields, and
direct-trap garbage refuse named
`FeatureFlagRefusal`. Host-owned: the mock adapter
flags identically.

**State.** Tested (`tests/test-feature-flag.ts`,
section `feature-flag`: bucket deterministic and
boundary-exact, unknown flag named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.114 schema-migration trap (PM sequence 2026-12-23h slice 7)

**What.** `schemaMigration({ name?, op, state?,
fromVersion?, toVersion?, steps? })` applies a
versioned state migration chain per name per run,
host-owned and journaled
(`schema-migration-migrated` /
`schema-migration-status`; a SIGKILL replay returns
the stored result exactly once). Migrate applies a
contiguous chain of declarative steps (each
`{from, to, rename?, set?, drop?}`, to = from+1);
backward migration, missing/gap step, and a
fromVersion that is not the journaled current
version refuse named, as do rename/drop of a
missing key. The migrated state and its hash are
journaled. Result: `{name, op, status,
fromVersion, toVersion, currentVersion, state,
stateHash, appliedSteps, migrations}`. Queryable
with `agentts schema-migration list <runId>
[--name NAME] [--json]`; timeline plain words. Bad
op/versions/steps/state, fields on status,
secret-named name/state/field, unknown fields, and
direct-trap garbage refuse named
`SchemaMigrationRefusal`. Host-owned: the mock
adapter migrates identically.

**State.** Tested (`tests/test-schema-migration.ts`,
section `schema-migration`: chain exact,
missing/backward named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI
cross-process).


### 1.115 quota trap (PM sequence 2026-12-23i slice 1)

**What.** `quota({ name?, op, limit?, amount? })`
is a durable named quota per name per run,
host-owned and journaled (`quota-defined` /
`quota-consumed` / `quota-refunded` /
`quota-status`; a SIGKILL replay returns the
stored result exactly once). Define fixes the
limit (a different limit refuses named as drift),
consume draws `amount` (default 1) and refuses
named over-quota, refund returns `amount` and
refuses named over-refund, and consuming an
undefined quota refuses named. Result: `{name, op,
status, limit, used, remaining, amount, consumes}`.
Queryable with `agentts quota list <runId>
[--name NAME] [--json]`; timeline plain words. Bad
op/limit/amount, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `QuotaRefusal`.
Host-owned: the mock adapter quotas identically.

**State.** Tested (`tests/test-quota.ts`, section
`quota`: define/consume/refund exact, over-quota
named, hostile + direct refusals, SIGKILL
cross-shift exactly-once, mock leg; CLI
cross-process).


### 1.116 snapshot-diff trap (PM sequence 2026-12-23i slice 2)

**What.** `snapshotDiff({ name?, op, snapshot?,
state?, against? })` keeps durable named state
snapshots per name per run, host-owned and
journaled (`snapshot-diff-captured` /
`snapshot-diff-diffed` / `snapshot-diff-status`; a
SIGKILL replay returns the stored result exactly
once). Capture journals a JSON object state with
its hash; re-capturing the same snapshot with
different state refuses named as drift. Diff
compares `snapshot` against `against` and returns
added/removed/changed top-level keys exact; an
unknown snapshot on either side refuses named.
Result: `{name, op, status, snapshot, against,
added, removed, changed, stateHash, snapshots}`.
Queryable with `agentts snapshot-diff list <runId>
[--name NAME] [--json]`; timeline plain words. Bad
op/snapshot/state, fields on the wrong op,
secret-named name/state/field, unknown fields, and
direct-trap garbage refuse named
`SnapshotDiffRefusal`. Host-owned: the mock
adapter snapshots identically.

**State.** Tested (`tests/test-snapshot-diff.ts`,
section `snapshot-diff`: capture/diff exact,
unknown named, hostile + direct refusals, SIGKILL
cross-shift exactly-once, mock leg; CLI
cross-process).


### 1.117 vector-clock trap (PM sequence 2026-12-23i slice 3)

**What.** `vectorClock({ name?, op, node?,
clock?, other? })` is a durable named causal clock
per name per run, host-owned and journaled
(`vector-clock-ticked` / `vector-clock-merged` /
`vector-clock-compared` / `vector-clock-status`; a
SIGKILL replay returns the stored result exactly
once). Tick increments a node's entry, merge folds
a received clock in elementwise-max and never
regresses, compare classifies the current clock
against `other` as equal / before / after /
concurrent exact. Result: `{name, op, status, node,
clock, relation, ticks}`. Queryable with `agentts
vector-clock list <runId> [--name NAME] [--json]`;
timeline plain words. Bad op/node/clock, fields on
the wrong op, secret-named name/node/field,
unknown fields, and direct-trap garbage refuse
named `VectorClockRefusal`. Host-owned: the mock
adapter clocks identically.

**State.** Tested (`tests/test-vector-clock.ts`,
section `vector-clock`: tick/merge/compare exact,
concurrent named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI
cross-process).


### 1.118 leader-election trap (PM sequence 2026-12-23i slice 4)

**What.** `leaderElection({ name?, op, candidate?,
term?, votes?, quorum? })` runs a term/quorum
leader election per name per run, host-owned and
journaled (`leader-election-elected` /
`leader-election-lost` / `leader-election-heartbeat`
/ `leader-election-status`; a SIGKILL replay
returns the stored result exactly once). Campaign
wins with `votes >= quorum` in a newer term;
insufficient votes journal a lost campaign. A stale
term, a same-term rival winner (split-brain), and
a heartbeat from a non-leader or stale term refuse
named. Result: `{name, op, status, leader, term,
votes, quorum, heartbeats}`. Queryable with
`agentts leader-election list <runId> [--name NAME]
[--json]`; timeline plain words. Bad
op/candidate/term/votes/quorum, fields on the
wrong op, secret-named name/candidate/field,
unknown fields, and direct-trap garbage refuse
named `LeaderElectionRefusal`. Host-owned: the
mock adapter elects identically.

**State.** Tested (`tests/test-leader-election.ts`,
section `leader-election`: election/heartbeat
exact, stale/split-brain named, hostile + direct
refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).


### 1.119 merkle-proof trap (PM sequence 2026-12-23i slice 5)

**What.** `merkleProof({ name?, op, leaves?,
leaf?, index?, proof? })` commits string leaves to
a sha256 Merkle root per name per run, host-owned
and journaled (`merkle-proof-committed` /
`merkle-proof-proved` / `merkle-proof-verified` /
`merkle-proof-status`; a SIGKILL replay returns
the stored result exactly once). Re-committing
different leaves refuses named as drift, prove
returns the inclusion proof path for an index,
verify checks leaf + proof against the committed
root and refuses named on tamper. Result: `{name,
op, status, root, leaf, index, proof, leaves,
valid}`. Queryable with `agentts merkle-proof list
<runId> [--name NAME] [--json]`; timeline plain
words. Bad op/leaves/leaf/index/proof, fields on
the wrong op, secret-named name/leaf/field,
unknown fields, and direct-trap garbage refuse
named `MerkleProofRefusal`. Host-owned: the mock
adapter proves identically.

**State.** Tested (`tests/test-merkle-proof.ts`,
section `merkle-proof`: commit/prove/verify exact,
tamper named, hostile + direct refusals, SIGKILL
cross-shift exactly-once, mock leg; CLI
cross-process).


### 1.120 blackboard trap (PM sequence 2026-12-23i slice 6)

**What.** `blackboard({ name?, op, id?, topic?,
payload?, by?, result? })` is a multi-agent shared
board per name per run, host-owned and journaled
(`blackboard-posted` / `blackboard-claimed` /
`blackboard-resolved` / `blackboard-status`; a
SIGKILL replay returns the stored result exactly
once). Post adds an entry (duplicate id refuses
named), claim takes an open entry for `by` exactly
once (unknown or already-claimed refuses named),
resolve closes a claimed entry by its claimant
only. Result: `{name, op, status, id, topic,
claimedBy, open, claimed, resolved}`. Queryable
with `agentts blackboard list <runId> [--name
NAME] [--json]`; timeline plain words. Bad
op/id/topic/by, fields on the wrong op,
secret-named name/payload/field, unknown fields,
and direct-trap garbage refuse named
`BlackboardRefusal`. Host-owned: the mock adapter
boards identically.

**State.** Tested (`tests/test-blackboard.ts`,
section `blackboard`: post/claim/resolve exact,
double-claim named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI
cross-process).


### 1.121 drift-detection trap (PM sequence 2026-12-23i slice 7)

**What.** `driftDetection({ name?, op, samples?,
threshold? })` checks distribution drift per name
per run, host-owned and journaled
(`drift-detection-baseline` /
`drift-detection-checked` / `drift-detection-status`;
a SIGKILL replay returns the stored result exactly
once). Baseline fixes sample mean/stddev (a
different re-baseline refuses named as drift),
check compares new samples' mean shift in baseline
stddevs against `threshold` (default 2) and
journals stable or drifted exact; checking before
a baseline refuses named. Result: `{name, op,
status, baselineMean, baselineStddev, mean, shift,
threshold, samples, checks}`. Queryable with
`agentts drift-detection list <runId> [--name NAME]
[--json]`; timeline plain words. Bad
op/samples/threshold, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named
`DriftDetectionRefusal`. Host-owned: the mock
adapter drifts identically.

**State.** Tested (`tests/test-drift-detection.ts`,
section `drift-detection`: baseline/check exact,
drift named, hostile + direct refusals, SIGKILL
cross-shift exactly-once, mock leg; CLI
cross-process).


### 1.122 bloom-filter trap (PM sequence 2026-12-23j slice 1)

**What.** `bloomFilter({ name?, op, item? })`
durable named membership checks per name
per run, host-owned and journaled
(`bloom-filter-added` /
`bloom-filter-checked` /
`bloom-filter-status`;
a SIGKILL replay returns the stored result exactly
once). Add sets the item's 4 hash bits in a 256-bit filter; check answers maybe-present only when every bit is set, otherwise definite-absent exact.
Result: `{name, op,
status, item, items, setBits, bits, hashes, positions}`. Queryable with
`agentts bloom-filter list <runId> [--name NAME]
[--json]`; timeline plain words. Bad
op/item, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named
`BloomFilterRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-bloom-filter.ts`,
section `bloom-filter`: add/check exact, absent named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.123 hyperloglog trap (PM sequence 2026-12-23j slice 2)

**What.** `hyperLogLog({ name?, op, item? })`
durable named cardinality estimation per name
per run, host-owned and journaled
(`hyperloglog-added` /
`hyperloglog-estimated` /
`hyperloglog-status`;
a SIGKILL replay returns the stored result exactly
once). Add updates one of 256 registers from the item hash; estimate applies linear counting in the small range and the harmonic-mean estimator above it, exact from journaled registers.
Result: `{name, op,
status, item, items, estimate, registersUsed, registers, register, rho}`. Queryable with
`agentts hyperloglog list <runId> [--name NAME]
[--json]`; timeline plain words. Bad
op/item, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named
`HyperLogLogRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-hyperloglog.ts`,
section `hyperloglog`: add/estimate exact, registers named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.124 escrow trap (PM sequence 2026-12-23j slice 3)

**What.** `escrow({ name?, op, amount?, by?, to? })`
durable named escrow settlement per name
per run, host-owned and journaled
(`escrow-held` /
`escrow-released` /
`escrow-refunded` /
`escrow-status`;
a SIGKILL replay returns the stored result exactly
once). Hold fixes amount and parties; release or refund settles exactly once — settling before a hold, a second hold, and double-settle refuse named.
Result: `{name, op,
status, amount, by, to, holds, settles}`. Queryable with
`agentts escrow list <runId> [--name NAME]
[--json]`; timeline plain words. Bad
op/amount/party, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named
`EscrowRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-escrow.ts`,
section `escrow`: hold/release exact, settle named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.125 auction trap (PM sequence 2026-12-23j slice 4)

**What.** `auction({ name?, op, item?, reserve?, bidder?, amount? })`
durable named auctions per name
per run, host-owned and journaled
(`auction-opened` /
`auction-bid` /
`auction-closed` /
`auction-status`;
a SIGKILL replay returns the stored result exactly
once). Open fixes item and reserve; each bid must beat the high bid; close names the winner exact at or above reserve, otherwise no-sale — bidding before open or after close and low bids refuse named.
Result: `{name, op,
status, item, reserve, highBid, highBidder, bids, winner}`. Queryable with
`agentts auction list <runId> [--name NAME]
[--json]`; timeline plain words. Bad
op/item/reserve/bid, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named
`AuctionRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-auction.ts`,
section `auction`: open/bid/close exact, winner named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.126 invite trap (PM sequence 2026-12-23j slice 5)

**What.** `invite({ name?, op, code?, by?, maxUses? })`
durable named invite redemption per name
per run, host-owned and journaled
(`invite-issued` /
`invite-redeemed` /
`invite-status`;
a SIGKILL replay returns the stored result exactly
once). Issue fixes the code and use bound; redeem consumes one use exact — wrong code, redeeming before issue, re-issue, and exhausted invites refuse named.
Result: `{name, op,
status, code, uses, maxUses, remaining, by}`. Queryable with
`agentts invite list <runId> [--name NAME]
[--json]`; timeline plain words. Bad
op/code/maxUses, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named
`InviteRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-invite.ts`,
section `invite`: issue/redeem exact, remaining named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.127 streak trap (PM sequence 2026-12-23j slice 6)

**What.** `streak({ name?, op, outcome?, threshold? })`
durable named failure streaks per name
per run, host-owned and journaled
(`streak-recorded` /
`streak-status` /
`streak-reset`;
a SIGKILL replay returns the stored result exactly
once). Record appends a success/failure outcome; the current failure streak, best streak, and alert at threshold are exact from the journal, and reset clears the streak without erasing totals.
Result: `{name, op,
status, outcome, currentFailures, bestFailures, total, successes, failures, threshold, alert}`. Queryable with
`agentts streak list <runId> [--name NAME]
[--json]`; timeline plain words. Bad
op/outcome/threshold, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named
`StreakRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-streak.ts`,
section `streak`: record exact, alert named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.128 calibration trap (PM sequence 2026-12-23j slice 7)

**What.** `calibration({ name?, op, probability?, outcome? })`
durable named forecast calibration per name
per run, host-owned and journaled
(`calibration-recorded` /
`calibration-status`;
a SIGKILL replay returns the stored result exactly
once). Record appends a probability/outcome pair; Brier score, threshold accuracy, mean probability, and base rate are exact from the journal.
Result: `{name, op,
status, probability, outcome, records, brier, accuracy, meanProbability, baseRate}`. Queryable with
`agentts calibration list <runId> [--name NAME]
[--json]`; timeline plain words. Bad
op/probability/outcome, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named
`CalibrationRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-calibration.ts`,
section `calibration`: record exact, Brier named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.129 count-min-sketch trap (PM sequence 2026-12-23k slice 1)

**What.** `countMinSketch({ name?, op, item?, count? })`
durable named frequency sketch per name
per run, host-owned and journaled
(`count-min-sketch-added` /
`count-min-sketch-estimated` /
`count-min-sketch-status`;
a SIGKILL replay returns the stored result exactly
once). Add increments the depth-4 width-16 counters by count (default 1); estimate is the counter minimum, exact and overestimate are named against the journal, and errorBound is ceil(e/width * total) exact.
Result: `{name, op,
status, item, count, estimate, exact, overestimate, errorBound, total, distinct, width, depth}`. Queryable with
`agentts count-min-sketch list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/item/count,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `CountMinSketchRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-count-min-sketch.ts`,
section `count-min-sketch`: estimate exact, overestimate named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.130 reservoir trap (PM sequence 2026-12-23k slice 2)

**What.** `reservoir({ name?, op, item?, size?, seed? })`
durable named reservoir sampling per name
per run, host-owned and journaled
(`reservoir-added` /
`reservoir-sampled` /
`reservoir-status`;
a SIGKILL replay returns the stored result exactly
once). The first add fixes size and seed (later drift refused named); Algorithm R with a seeded mulberry32 stream replays from the journal, so the sample and replacement count are exact.
Result: `{name, op,
status, item, size, seed, seen, sample, replacements}`. Queryable with
`agentts reservoir list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/item/size/seed, size/seed drift, missing size/seed on first add,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `ReservoirRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-reservoir.ts`,
section `reservoir`: sample exact, seeded selection named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.131 gossip trap (PM sequence 2026-12-23k slice 3)

**What.** `gossip({ name?, op, peer?, version?, value? })`
durable named peer state merge per name
per run, host-owned and journaled
(`gossip-merged` /
`gossip-duplicate` /
`gossip-status`;
a SIGKILL replay returns the stored result exactly
once). Merge carries one peer's versioned value; higher version wins exact, an equal version with the same value is a journaled duplicate, stale versions and equal-version conflicts refuse named.
Result: `{name, op,
status, peer, version, value, state, peers, totalVersion, merges, duplicates}`. Queryable with
`agentts gossip list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/peer/version/value, stale version, equal-version conflict,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `GossipRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-gossip.ts`,
section `gossip`: merge exact, stale named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.132 anti-entropy trap (PM sequence 2026-12-23k slice 4)

**What.** `antiEntropy({ name?, op, key?, version?, peer? })`
durable named digest compare and repair per name
per run, host-owned and journaled
(`anti-entropy-recorded` /
`anti-entropy-compared` /
`anti-entropy-repaired` /
`anti-entropy-status`;
a SIGKILL replay returns the stored result exactly
once). Record sets one local key version (regression refused named); compare against a peer digest map names the exact pull/push divergence; repair pulls the peer's newer entries exact, leaving only the push side divergent.
Result: `{name, op,
status, key, version, entries, digest, peerDigest, pull, push, divergent, repaired}`. Queryable with
`agentts anti-entropy list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/key/version/peer, version regression,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `AntiEntropyRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-anti-entropy.ts`,
section `anti-entropy`: repair exact, divergence named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.133 two-phase-commit trap (PM sequence 2026-12-23k slice 5)

**What.** `twoPhaseCommit({ name?, op, participant?, vote? })`
durable named two-phase commit decision per name
per run, host-owned and journaled
(`two-phase-commit-prepared` /
`two-phase-commit-committed` /
`two-phase-commit-aborted` /
`two-phase-commit-status`;
a SIGKILL replay returns the stored result exactly
once). Prepare records one participant vote exactly once; commit requires at least one prepare and every vote yes (a mixed decision refuses named); abort and commit are each exactly once and prepare after a decision refuses named.
Result: `{name, op,
status, participant, vote, participants, yesVotes, noVotes, decision}`. Queryable with
`agentts two-phase-commit list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/participant/vote, repeat participant, mixed decision, decision twice, prepare after decision,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `TwoPhaseCommitRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-two-phase-commit.ts`,
section `two-phase-commit`: decision exact, mixed named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.134 log-replication trap (PM sequence 2026-12-23k slice 6)

**What.** `logReplication({ name?, op, entry?, follower?, index? })`
durable named log append and replication per name
per run, host-owned and journaled
(`log-replication-appended` /
`log-replication-replicated` /
`log-replication-committed` /
`log-replication-status`;
a SIGKILL replay returns the stored result exactly
once). Append assigns the next index exact; replicate advances one follower by exactly its next index (a gap or beyond-the-log index refuses named); commit advances the commit index only to a replicated index, never backwards.
Result: `{name, op,
status, entry, follower, index, entries, commitIndex, followers, lag}`. Queryable with
`agentts log-replication list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/entry/follower/index, replication gap, beyond-the-log, unreplicated or regressing commit,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `LogReplicationRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-log-replication.ts`,
section `log-replication`: replication exact, gap named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.135 crdt-counter trap (PM sequence 2026-12-23k slice 7)

**What.** `crdtCounter({ name?, op, replica?, amount?, counts? })`
durable named per-replica counter merge per name
per run, host-owned and journaled
(`crdt-counter-incremented` /
`crdt-counter-merged` /
`crdt-counter-status`;
a SIGKILL replay returns the stored result exactly
once). Increment adds amount (default 1) to one replica exact; merge takes the elementwise maximum of a counts map exact, and a counts entry below the known replica count is a regression refused named.
Result: `{name, op,
status, replica, amount, counts, total, replicas, changed}`. Queryable with
`agentts crdt-counter list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/replica/amount/counts, merge regression,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `CrdtCounterRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-crdt-counter.ts`,
section `crdt-counter`: merge exact, regression named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.136 bulkhead trap (PM sequence 2026-12-23l slice 1)

**What.** `bulkhead({ name?, pool?, capacity? })`
durable named isolation pools, pool-full refusal named, pools independent per name
per run, host-owned and journaled
(`bulkhead-opened` / `bulkhead-acquired` / `bulkhead-released` / `bulkhead-status`;
a SIGKILL replay returns the stored result exactly
once). Open creates a named pool with a fixed capacity; acquire takes one slot from that pool only (a full pool refuses named, other pools are unaffected); release returns one slot (releasing an empty pool refuses named). Items encode every pool as pool=inUse/capacity sorted; total is slots in use, count is pools, value is the named pool's slots in use (capacity on open).
Result: `{name, op,
status, key, value, items, total, count, changed}`. Queryable with
`agentts bulkhead list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/pool/capacity, pool full, release of an empty or unknown pool, reopening a pool,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `BulkheadRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-bulkhead.ts`,
section `bulkhead`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.137 token-bucket trap (PM sequence 2026-12-23l slice 2)

**What.** `tokenBucket({ name?, capacity?, rate?, tokens?, ticks? })`
durable named refill/consume, over-consume refused named, time exact per name
per run, host-owned and journaled
(`token-bucket-opened` / `token-bucket-consumed` / `token-bucket-status`;
a SIGKILL replay returns the stored result exactly
once). Open creates the bucket full at capacity with a refill rate per tick; consume first refills rate*ticks capped at capacity (time is explicit ticks, exact — no wall clock), then deducts tokens, and consuming more than the refilled balance refuses named. Items encode capacity and rate; total is the balance, count is tokens consumed in all, value is capacity on open and tokens on consume.
Result: `{name, op,
status, key, value, items, total, count, changed}`. Queryable with
`agentts token-bucket list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/capacity/rate/tokens/ticks, over-consume, consuming before open, reopening,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `TokenBucketRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-token-bucket.ts`,
section `token-bucket`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.138 consistent-hash trap (PM sequence 2026-12-23l slice 3)

**What.** `consistentHash({ name?, node?, key?, weight? })`
durable named ring add/remove/lookup, remap minimal exact per name
per run, host-owned and journaled
(`consistent-hash-added` / `consistent-hash-removed` / `consistent-hash-looked-up` / `consistent-hash-status`;
a SIGKILL replay returns the stored result exactly
once). Add places weight virtual nodes on a 1000-position ring (FNV-1a with a finalizer mix, position exact); lookup hashes the key and returns the next virtual node's owner as key>owner with the key position as value; remove drops a node's virtual nodes so only its keys remap — every other key keeps its owner exact. Items encode nodes as node=weight sorted; total is ring points, count is nodes.
Result: `{name, op,
status, key, value, items, total, count, changed}`. Queryable with
`agentts consistent-hash list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/node/key/weight, duplicate or unknown node, lookup on an empty ring,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `ConsistentHashRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-consistent-hash.ts`,
section `consistent-hash`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.139 quorum-read trap (PM sequence 2026-12-23l slice 4)

**What.** `quorumRead({ name?, replica?, version?, data?, quorum?, minVersion? })`
durable named replica versions, quorum wins, stale quorum refused named per name
per run, host-owned and journaled
(`quorum-read-written` / `quorum-read-read` / `quorum-read-status`;
a SIGKILL replay returns the stored result exactly
once). Write records one replica's version and data (a replica's version never regresses); read with quorum R returns the R-th highest replica version — the version at least R replicas have reached — with that version's data as key, and a read whose quorum version is below minVersion refuses stale named. Items encode replicas as replica=version:data sorted; total is replicas, count is the quorum on read and replicas otherwise, value is the version.
Result: `{name, op,
status, key, value, items, total, count, changed}`. Queryable with
`agentts quorum-read list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/replica/version/data/quorum/minVersion, version regression, quorum larger than the replica count, stale quorum,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `QuorumReadRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-quorum-read.ts`,
section `quorum-read`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.140 shard-map trap (PM sequence 2026-12-23l slice 5)

**What.** `shardMap({ name?, shard?, node?, nodes? })`
durable named shard assignment/rebalance, move plan exact, unassigned refused named per name
per run, host-owned and journaled
(`shard-map-assigned` / `shard-map-rebalanced` / `shard-map-status`;
a SIGKILL replay returns the stored result exactly
once). Assign places one shard on one node exactly once; rebalance deals the sorted shards round-robin over the sorted target nodes (counts differ by at most one), returns the exact move plan as key (shard:from>to joined, or none) and applies it journaled; rebalancing with no shards or no nodes refuses unassigned named. Items encode the assignment as shard=node sorted; total is shards, count is distinct nodes (target nodes on rebalance), value is moves on rebalance.
Result: `{name, op,
status, key, value, items, total, count, changed}`. Queryable with
`agentts shard-map list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/shard/node/nodes, duplicate shard, duplicate or empty target nodes, rebalance with nothing assigned,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `ShardMapRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-shard-map.ts`,
section `shard-map`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.141 minhash trap (PM sequence 2026-12-23l slice 6)

**What.** `minHash({ name?, item?, signature? })`
durable named signature merge, similarity estimate bounded named per name
per run, host-owned and journaled
(`minhash-added` / `minhash-merged` / `minhash-estimated` / `minhash-status`;
a SIGKILL replay returns the stored result exactly
once). Add folds one element into an 8-position MinHash signature (position i is the minimum FNV-1a-mix hash of i:element over the set, 0..999 exact); merge takes the elementwise minimum of another 8-position signature exact; estimate compares against a signature and returns value = matching positions x125 (the Jaccard estimate in permille, standard error at most 354 permille at k=8 — the bound is named, the count is exact). Items are the signature positions; total is elements added, count is matching positions on estimate and 8 otherwise.
Result: `{name, op,
status, key, value, items, total, count, changed}`. Queryable with
`agentts minhash list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/item/signature, duplicate element, a signature that is not 8 positions in 0..999, estimating an empty sketch,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `MinHashRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-minhash.ts`,
section `minhash`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.142 t-digest trap (PM sequence 2026-12-23l slice 7)

**What.** `tDigest({ name?, sample?, centroids?, permille? })`
durable named quantile sketch add/merge/quantile, error bounded named per name
per run, host-owned and journaled
(`t-digest-added` / `t-digest-merged` / `t-digest-quantile` / `t-digest-status`;
a SIGKILL replay returns the stored result exactly
once). Add folds one integer sample into at most 4 centroids (mean:count, sorted; past 4 the closest adjacent pair merges at its weighted mean exact); merge folds in foreign centroids the same way; quantile at permille returns the nearest-rank centroid mean as value — exact while centroids stay unmerged, and after a merge the answer lies inside the merged centroid's span, the named error bound. Items encode centroids as mean:count; total is samples, count is centroids.
Result: `{name, op,
status, key, value, items, total, count, changed}`. Queryable with
`agentts t-digest list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/sample/centroids/permille, quantile of an empty digest,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `TDigestRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-t-digest.ts`,
section `t-digest`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.143 ucb-bandit trap (PM sequence 2026-12-23m slice 1)

**What.** `ucbBandit({ name?, op, arm?, rewardMilli? })`
durable named arms pull/reward/choose, UCB1 score exact milli, unpulled arm first, unknown arm refused named per name
per run, host-owned and journaled
(`ucb-bandit-added` / `ucb-bandit-pulled` / `ucb-bandit-chosen` / `ucb-bandit-status`;
a SIGKILL replay returns the stored result exactly
once). Add registers an arm (duplicate refused); pull records an integer rewardMilli in 0..1000 for a known arm; choose returns the UCB1 arm as key — an unpulled arm first (insertion order, value null: its bonus is unbounded, named), else the arm maximizing meanMilli + round(1000*sqrt(2*ln(totalPulls)/pulls)) as value, ties by insertion order. Items encode arms as arm:pulls:rewardSumMilli in insertion order; total is pulls, count is arms.
Result: `{name, op,
status, key, value, items, total, count, changed}`. Queryable with
`agentts ucb-bandit list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/arm/rewardMilli, duplicate arm, pull of an unknown arm, choose with no arms,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `UcbBanditRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-ucb-bandit.ts`,
section `ucb-bandit`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.144 beam-search trap (PM sequence 2026-12-23m slice 2)

**What.** `beamSearch({ name?, op, state?, score?, width? })`
durable named beam expand/prune, width bounded exact, duplicate state keeps best score per name
per run, host-owned and journaled
(`beam-search-expanded` / `beam-search-pruned` / `beam-search-status`;
a SIGKILL replay returns the stored result exactly
once). Expand adds a candidate state with an integer score (a duplicate state keeps its best score, changed only when it improves); prune keeps exactly the top width states (score descending, state ascending on ties) and reports the dropped count as changed; status reports the top state as key and its score as value. Items encode the beam as state:score in rank order; total is the score sum, count is the beam size.
Result: `{name, op,
status, key, value, items, total, count, changed}`. Queryable with
`agentts beam-search list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/state/score/width, prune of an empty beam,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `BeamSearchRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-beam-search.ts`,
section `beam-search`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.145 union-find trap (PM sequence 2026-12-23m slice 3)

**What.** `unionFind({ name?, op, element?, other? })`
durable named disjoint sets union/find, union by rank and path compression exact, unknown element refused named per name
per run, host-owned and journaled
(`union-find-added` / `union-find-united` / `union-find-found` / `union-find-status`;
a SIGKILL replay returns the stored result exactly
once). Add registers an element as its own set (duplicate refused); union merges the two elements' sets by rank (tie: the first element's root wins and its rank grows) and returns the root as key and the merged component size as value, changed 0 when already one set; find returns the root as key and the path length walked as value, compressing the path (changed counts repointed nodes). Items encode element:parent:rank sorted by element; total is elements, count is components.
Result: `{name, op,
status, key, value, items, total, count, changed}`. Queryable with
`agentts union-find list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/element/other, union of an element with itself, union/find of an unknown element,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `UnionFindRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-union-find.ts`,
section `union-find`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.146 inverted-index trap (PM sequence 2026-12-23m slice 4)

**What.** `invertedIndex({ name?, op, doc?, terms? })`
durable named postings add/search, AND-intersection exact, unknown term empty exact per name
per run, host-owned and journaled
(`inverted-index-added` / `inverted-index-searched` / `inverted-index-status`;
a SIGKILL replay returns the stored result exactly
once). Add indexes a doc under its terms (re-adding a doc replaces its postings exactly); search returns the AND-intersection of the terms' postings as key (docs joined with +, null when empty — an unknown term intersects to empty, exact) and the hit count as value. Items encode postings as term:doc+doc sorted by term, docs sorted; total is postings, count is terms.
Result: `{name, op,
status, key, value, items, total, count, changed}`. Queryable with
`agentts inverted-index list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/doc/terms (empty, duplicated, or secret-named terms),
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `InvertedIndexRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-inverted-index.ts`,
section `inverted-index`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.147 watermark trap (PM sequence 2026-12-23m slice 5)

**What.** `watermark({ name?, op, eventTime?, lateness? })`
durable named stream watermark observe/advance, monotonic exact, late event refused named per name
per run, host-owned and journaled
(`watermark-observed` / `watermark-advanced` / `watermark-held` / `watermark-status`;
a SIGKILL replay returns the stored result exactly
once). Observe records an event time (out-of-order is fine while it is past the watermark; an event at or before the watermark is late and refused named, nothing journaled); advance sets the watermark to maxSeen minus lateness, monotonic — an advance that would not move it reports held, changed 0, exact. Items encode max/seen/watermark; total is maxSeen, count is events observed, value is the event time or the watermark.
Result: `{name, op,
status, key, value, items, total, count, changed}`. Queryable with
`agentts watermark list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/eventTime/lateness, advance before any event, a late event at or before the watermark,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `WatermarkRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-watermark.ts`,
section `watermark`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.148 mvcc trap (PM sequence 2026-12-23m slice 6)

**What.** `mvcc({ name?, op, tx?, key?, data? })`
durable named versions begin/write/read/commit, snapshot isolation exact, write-write conflict refused named per name
per run, host-owned and journaled
(`mvcc-begun` / `mvcc-written` / `mvcc-read` / `mvcc-committed` / `mvcc-aborted` / `mvcc-status`;
a SIGKILL replay returns the stored result exactly
once). Begin opens a transaction at the current committed version (its snapshot); write buffers a key/data pair in the transaction; read sees the latest committed version at or before the snapshot (snapshot isolation exact — later commits are invisible; an own buffered write reads back with value null, an unseen key value null); commit publishes buffered writes at the next version, refusing named when a written key gained a committed version after the snapshot (the transaction stays open to abort); abort discards it. Items encode committed versions as key@version=data and transactions as tx@snapshot=state[:key=data+...] sorted; total is committed versions, count is open transactions.
Result: `{name, op,
status, key, value, items, total, count, changed}`. Queryable with
`agentts mvcc list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/tx/key/data, duplicate or unknown or closed transaction, a write-write commit conflict,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `MvccRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-mvcc.ts`,
section `mvcc`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.149 or-set trap (PM sequence 2026-12-23m slice 7)

**What.** `orSet({ name?, op, element?, replica?, entries? })`
durable named observed-remove set add/remove/merge, concurrent add wins exact, remove of unseen refused named per name
per run, host-owned and journaled
(`or-set-added` / `or-set-removed` / `or-set-merged` / `or-set-status`;
a SIGKILL replay returns the stored result exactly
once). Add tags the element with the replica's next counter (element@replica:counter); remove tombstones exactly the tags observed live (a concurrent add under an unobserved tag survives — add wins); merge unions foreign entries (live or !-tombstoned), a tombstone beating the same tag, changed counting entries that were new. Items encode live entries and !tombstones sorted; total is distinct live elements, count is live tags.
Result: `{name, op,
status, key, value, items, total, count, changed}`. Queryable with
`agentts or-set list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/element/replica/entries, remove of an element with no live tag,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `OrSetRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-or-set.ts`,
section `or-set`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.150 capability-attenuation trap (PM sequence 2026-12-23n slice 1)

**What.** `capabilityAttenuation({ name?, op, cap?, parent?, rights?, expiry?, depth?, right?, now? })`
durable named grant/attenuate/check/revoke, child rights a strict subset with expiry/depth bounds, widening or expired use refused named per name
per run, host-owned and journaled
(`capability-attenuation-granted` / `capability-attenuation-attenuated` / `capability-attenuation-checked` / `capability-attenuation-revoked` / `capability-attenuation-status`;
a SIGKILL replay returns the stored result exactly
once). Grant mints a root capability with rights, an expiry tick, and a remaining delegation depth; attenuate mints a child whose rights must be a subset of the parent's, whose expiry must not exceed the parent's, and whose depth must be strictly smaller — any widening refuses named. Check proves a live capability carries a right at a tick not past expiry (expired use refuses named); revoke tombstones a capability and every live descendant. Items encode [!]cap|parent|expiry|depth|rights sorted; total is live capabilities, count is live rights.
Result: `{name, op,
status, key, value, items, total, count, changed}`. Queryable with
`agentts capability-attenuation list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/cap/parent/rights/expiry/depth/right/now, duplicate or unknown capability, widening attenuation, missing right, expired check,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `CapabilityAttenuationRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-capability-attenuation.ts`,
section `capability-attenuation`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.151 hash-chain-audit trap (PM sequence 2026-12-23n slice 2)

**What.** `hashChainAudit({ name?, op, payload?, entries? })`
durable named append/verify/status, each record binds previous hash plus payload hash, tamper/gap/fork refused named per name
per run, host-owned and journaled
(`hash-chain-audit-appended` / `hash-chain-audit-verified` / `hash-chain-audit-status`;
a SIGKILL replay returns the stored result exactly
once). Append binds the payload to the chain head: hash is the first 16 hex of sha256(prevHash:payload), genesis prev is sixteen zeros. Verify with entries (seq:hash:payload) recomputes the chain from genesis — a hash that does not recompute is tamper, a non-contiguous sequence is a gap, a duplicate sequence or a record disagreeing with the journaled chain at its sequence is a fork, each refused named; verify without entries recomputes the journaled chain itself. Items encode seq:hash:prev:payload in order; total and count are records, key is the head hash.
Result: `{name, op,
status, key, value, items, total, count, changed}`. Queryable with
`agentts hash-chain-audit list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/payload/entries, tampered hash, sequence gap, forked record,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `HashChainAuditRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-hash-chain-audit.ts`,
section `hash-chain-audit`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.152 policy-decision trap (PM sequence 2026-12-23n slice 3)

**What.** `policyDecision({ name?, op, rule?, effect?, action?, attr?, value?, obligations?, attrs? })`
durable named rule add/evaluate/status, deny-overrides with obligations exact, unknown attribute/action refused named per name
per run, host-owned and journaled
(`policy-decision-added` / `policy-decision-evaluated` / `policy-decision-status`;
a SIGKILL replay returns the stored result exactly
once). Add registers a rule (effect allow or deny) matching one action when attr=value, carrying obligations. Evaluate matches rules for the action against the presented attrs: any matching deny decides denied (deny-overrides) with the union of matching deny obligations, else any matching allow decides allowed with its obligations union, else default denied with none. An action no rule covers, or an attribute key no rule for that action knows, refuses named. Items encode rule|effect|action|attr=value|obligations sorted; total is rules, count is distinct actions, value on evaluate is deciding matches.
Result: `{name, op,
status, key, value, items, total, count, changed, obligations}`. Queryable with
`agentts policy-decision list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/rule/effect/action/attr/value/obligations/attrs, duplicate rule, unknown action, unknown attribute,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `PolicyDecisionRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-policy-decision.ts`,
section `policy-decision`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.153 edf-scheduler trap (PM sequence 2026-12-23n slice 4)

**What.** `edfScheduler({ name?, op, job?, deadline?, duration?, now? })`
durable named submit/complete/next/status, earliest-deadline-first with admission feasibility exact, infeasible/duplicate refused named per name
per run, host-owned and journaled
(`edf-scheduler-submitted` / `edf-scheduler-completed` / `edf-scheduler-next` / `edf-scheduler-status`;
a SIGKILL replay returns the stored result exactly
once). Submit admits a job only if the pending set plus it is EDF-feasible from now: sorted by deadline (ties by submission sequence), cumulative duration must meet every deadline, else the job that would miss refuses named. Next names the earliest-deadline pending job with its slack; complete tombstones a pending job. Duplicate job names (pending or completed), completing an unknown job, and next on an empty schedule refuse named. Items encode [!]job|deadline|duration|seq in deadline order; total is pending jobs, count is pending duration.
Result: `{name, op,
status, key, value, items, total, count, changed}`. Queryable with
`agentts edf-scheduler list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/job/deadline/duration/now, duplicate job, infeasible admission, unknown completion, empty next,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `EdfSchedulerRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-edf-scheduler.ts`,
section `edf-scheduler`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.154 weighted-fair-queue trap (PM sequence 2026-12-23n slice 5)

**What.** `weightedFairQueue({ name?, op, queue?, weight?, item?, size? })`
durable named enqueue/dequeue/status, virtual-finish ordering exact across weights, empty/unknown queue refused named per name
per run, host-owned and journaled
(`weighted-fair-queue-enqueued` / `weighted-fair-queue-dequeued` / `weighted-fair-queue-status`;
a SIGKILL replay returns the stored result exactly
once). Enqueue stamps the item with a virtual finish tag in milli-units: start is the later of the queue's last finish tag and the virtual time (the smallest finish tag still pending, else zero), finish is start plus size*1000/weight, which must divide exactly. Dequeue removes the smallest finish tag (ties by sequence), globally or within a named queue; a queue's weight is fixed at first enqueue. Empty dequeue, unknown queue, weight change, duplicate pending item, and indivisible size/weight refuse named. Items encode I|seq|queue|item|size|finishMilli and Q|queue|weight|vfinishMilli sorted; total is pending items, count is queues.
Result: `{name, op,
status, key, value, items, total, count, changed, seqHigh}`. Queryable with
`agentts weighted-fair-queue list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/queue/weight/item/size, weight change, indivisible size, duplicate item, empty dequeue, unknown queue,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `WeightedFairQueueRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-weighted-fair-queue.ts`,
section `weighted-fair-queue`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.155 a-star-planner trap (PM sequence 2026-12-23n slice 6)

**What.** `aStarPlanner({ name?, op, edges?, heuristic?, start?, goal? })`
durable named plan/status over bounded graph edges plus admissible heuristic values, optimal path/cost exact, unreachable/inadmissible refused named per name
per run, host-owned and journaled
(`a-star-planner-planned` / `a-star-planner-status`;
a SIGKILL replay returns the stored result exactly
once). Plan runs A-star over the bounded directed graph (edges from>to:cost), expanding the open node with smallest f=g+h, ties by h then node name, so the returned path and cost are optimal and exact. Heuristic values (node=value, missing is zero) must be consistent — h(u) <= cost + h(v) on every edge and h(goal) = 0 — else inadmissible refuses named; unreachable goal, unknown start/goal, duplicate and self edges refuse named. Items are the path nodes in order; total is path nodes, count is expanded nodes, value is path cost. Status replays the last plan.
Result: `{name, op,
status, key, value, items, total, count, changed}`. Queryable with
`agentts a-star-planner list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/edges/heuristic/start/goal, duplicate or self edge, unknown node, inadmissible heuristic, unreachable goal,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `AStarPlannerRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-a-star-planner.ts`,
section `a-star-planner`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.156 topological-plan trap (PM sequence 2026-12-23n slice 7)

**What.** `topologicalPlan({ name?, op, from?, to?, node? })`
durable named add-edge/plan/status, deterministic dependency order exact, cycle/self-edge/unknown refused named with cycle members per name
per run, host-owned and journaled
(`topological-plan-edge-added` / `topological-plan-planned` / `topological-plan-status`;
a SIGKILL replay returns the stored result exactly
once). AddEdge records that from must precede to; an edge closing a cycle refuses named with the cycle members in order, as do self-edges and duplicates. Plan returns the deterministic dependency order (Kahn, lexicographically smallest ready node first); status does the same and, given a node, reports its 1-based position — an unknown node refuses named. Items are the sorted edges on addEdge and the order on plan/status, with edges carried alongside; total is nodes, count is edges.
Result: `{name, op,
status, key, value, items, total, count, changed, edges}`. Queryable with
`agentts topological-plan list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/from/to/node, self-edge, duplicate edge, cycle with members, unknown node,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `TopologicalPlanRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-topological-plan.ts`,
section `topological-plan`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.157 knapsack trap (PM sequence 2026-12-23o slice 1)

**What.** `knapsack({name?, op, item?, weight?, value?, capacity?})`
durable named add-item/select/status, exact 0/1 knapsack max-value subset under a hard capacity, duplicate/non-positive/over-bound refused named per name
per run, host-owned and journaled
(`knapsack-item-added` / `knapsack-selected` / `knapsack-status`;
a SIGKILL replay returns the stored result exactly
once). AddItem records a named item with positive integer weight and value (at most 64 items); select runs the exact 0/1 dynamic program under the given capacity (0..10000) and returns the maximum-value subset — ties break to the lexicographically smallest sorted pick list — with items as the picks, value the total value, and total the weight used. Status lists every item and, given an item, reports its weight; an unknown item refuses named. Detail carries every item as item:weight:value sorted, picks carries the last selection.
Result: `{name, op, status, key, value, items, total, count, changed, picks, detail}`. Queryable with
`agentts knapsack list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/item/weight/value/capacity, duplicate item, non-positive weight or value, over-bound capacity, unknown item,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `KnapsackRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-knapsack.ts`,
section `knapsack`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.158 stable-matching trap (PM sequence 2026-12-23o slice 2)

**What.** `stableMatching({name?, op, agent?, receiver?, prefs?})`
durable named propose/rank/match/status, Gale-Shapley agent-to-task assignment exact with no blocking pair, incomplete/duplicate preference lists refused named per name
per run, host-owned and journaled
(`stable-matching-proposed` / `stable-matching-ranked` / `stable-matching-matched` / `stable-matching-status`;
a SIGKILL replay returns the stored result exactly
once). Propose registers an agent's strict preference list over receivers; rank registers a receiver's strict ranking over agents. Match runs Gale-Shapley (agents propose in lexicographic order) and returns pairs as agent>receiver sorted by agent — the agent-optimal stable matching, no blocking pair. Match refuses named when the lists are incomplete: a preferred receiver with no ranking, a ranking missing an agent, or unequal sides. Status reports the pairs and, given an agent, its matched receiver; an unknown agent refuses named. Proposals and rankings carry every list as name:pref1,pref2 sorted by name.
Result: `{name, op, status, key, value, items, total, count, changed, pairs, proposals, rankings}`. Queryable with
`agentts stable-matching list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/agent/receiver/prefs, duplicate agent or receiver, duplicate or empty preference list, incomplete lists at match, unknown agent,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `StableMatchingRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-stable-matching.ts`,
section `stable-matching`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.159 aho-corasick trap (PM sequence 2026-12-23o slice 3)

**What.** `ahoCorasick({name?, op, pattern?, text?})`
durable named add-pattern/scan/status, multi-pattern guardrail scan reports every match with offsets exact including overlaps, duplicate/empty pattern refused named per name
per run, host-owned and journaled
(`aho-corasick-pattern-added` / `aho-corasick-scanned` / `aho-corasick-status`;
a SIGKILL replay returns the stored result exactly
once). AddPattern registers a lowercase pattern (at most 64 patterns of at most 32 chars); scan runs the Aho-Corasick automaton (trie plus failure links) over the text in one pass and reports every match, overlaps included, as pattern@start sorted by start offset then pattern, with value the match count and total the text length. Status lists the patterns and, given a pattern, reports its length; an unknown pattern refuses named. Patterns carries the registered set sorted.
Result: `{name, op, status, key, value, items, total, count, changed, patterns}`. Queryable with
`agentts aho-corasick list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/pattern/text, duplicate or empty pattern, scan with no patterns, unknown pattern,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `AhoCorasickRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-aho-corasick.ts`,
section `aho-corasick`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.160 trie trap (PM sequence 2026-12-23o slice 4)

**What.** `trie({name?, op, term?, prefix?, limit?})`
durable named insert/complete/status, prefix completion over tool/command vocabulary exact in lexicographic order with bounded limit, empty prefix/term refused named per name
per run, host-owned and journaled
(`trie-inserted` / `trie-completed` / `trie-status`;
a SIGKILL replay returns the stored result exactly
once). Insert registers a term in the vocabulary (at most 512 terms); complete walks the prefix trie and returns every term carrying the prefix in lexicographic order, bounded by limit (1..50, default 10), with value the number returned and total the full match count before bounding. Status lists the vocabulary and, given a term, reports its length; an unknown term refuses named. Terms carries the whole vocabulary sorted.
Result: `{name, op, status, key, value, items, total, count, changed, terms}`. Queryable with
`agentts trie list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/term/prefix/limit, duplicate or empty term, empty prefix, over-bound limit, unknown term,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `TrieRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-trie.ts`,
section `trie`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.161 viterbi trap (PM sequence 2026-12-23o slice 5)

**What.** `viterbi({name?, op, states?, symbols?, observations?, startScores?, transitionScores?, emissionScores?})`
durable named decode/status over bounded states/observations with milli log-scores, most-likely state path exact, unknown observation/ragged rows refused named per name
per run, host-owned and journaled
(`viterbi-decoded` / `viterbi-status`;
a SIGKILL replay returns the stored result exactly
once). Decode takes 2..8 states, 1..32 symbols, 1..64 observations, and integer milli log-scores: startScores per state, transitionScores one row per state, emissionScores one row per state over the symbols. It runs the Viterbi dynamic program and returns the most-likely state path exact (ties break to the lexicographically smallest path), with value the best total milli score, total the observation count, and count the state count. Status replays the last decoded path and score, or empty before any decode. Path carries the decoded states in order.
Result: `{name, op, status, key, value, items, total, count, changed, path}`. Queryable with
`agentts viterbi list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/states/symbols/observations/scores, unknown observation, ragged transition or emission rows, score rows of the wrong length,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `ViterbiRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-viterbi.ts`,
section `viterbi`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.162 pagerank trap (PM sequence 2026-12-23o slice 6)

**What.** `pageRank({name?, op, from?, to?, node?, dampingMilli?})`
durable named add-edge/rank/status, damped iteration to exact milli ranks over a bounded graph, self-edge/unknown node refused named per name
per run, host-owned and journaled
(`pagerank-edge-added` / `pagerank-ranked` / `pagerank-status`;
a SIGKILL replay returns the stored result exactly
once). AddEdge records a directed edge from->to (at most 256 edges); rank runs damped PageRank iteration (dampingMilli 0..999, default 850; dangling nodes redistribute uniformly) to convergence and returns exact milli ranks as node:milli sorted by milli descending then node, with key the top node and value its milli rank. Status does the same ranking and, given a node, reports that node's milli rank; an unknown node refuses named. Edges carries every edge sorted; total is nodes, count is edges.
Result: `{name, op, status, key, value, items, total, count, changed, edges}`. Queryable with
`agentts pagerank list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/from/to/node/dampingMilli, self-edge, duplicate edge, unknown node, rank with no edges,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `PageRankRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-pagerank.ts`,
section `pagerank`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.163 singleflight trap (PM sequence 2026-12-23o slice 7)

**What.** `singleflight({name?, op, call?, caller?, result?})`
durable named begin/complete/status, concurrent identical calls coalesce to one leader with waiters named exact, duplicate leader/complete-without-begin refused named per name
per run, host-owned and journaled
(`singleflight-begun` / `singleflight-waiter-joined` / `singleflight-completed` / `singleflight-status`;
a SIGKILL replay returns the stored result exactly
once). Begin on a call with no flight in progress makes the caller the leader; begin on the same call from another caller joins as a named waiter instead of duplicating the work — items names the waiters sorted, value is the waiter count. Complete by the leader records the result, releases every waiter named, and frees the call so a later begin leads a fresh flight; status reports the flight or the last completed result for a call. Flights carries every in-progress call as call=leader:waiter1,waiter2 sorted, completed carries call=result:leader sorted.
Result: `{name, op, status, key, value, items, total, count, changed, flights, completed}`. Queryable with
`agentts singleflight list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/call/caller/result, duplicate leader or waiter, complete without begin, complete by a non-leader, unknown call,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `SingleflightRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-singleflight.ts`,
section `singleflight`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.164 edit-distance trap (PM sequence 2026-12-23p slice 1)

**What.** `editDistance({name?, op, term?, query?, limit?})`
durable named add-term/nearest/status, Levenshtein nearest vocabulary terms exact so a mistyped tool/command name is corrected not guessed, duplicate term/nearest-empty refused named per name
per run, host-owned and journaled
(`edit-distance-term-added` / `edit-distance-nearest` / `edit-distance-status`;
a SIGKILL replay returns the stored result exactly
once). Add-term registers a vocabulary term (bounded 64, sorted); nearest ranks every term by Levenshtein distance to the query, ties broken by term, and returns the best limit (1..16, default 3) as term:distance in items with value the best distance — the correction an agent should apply to a mistyped name, exact and reproducible. Status reports one term or the whole vocabulary. Terms carries the vocabulary sorted, matches carries the last nearest ranking.
Result: `{name, op, status, key, value, items, total, count, changed, terms, matches}`. Queryable with
`agentts edit-distance list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/term/query/limit, duplicate term, nearest over an empty vocabulary, unknown term,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `EditDistanceRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-edit-distance.ts`,
section `edit-distance`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.165 interval-scheduling trap (PM sequence 2026-12-23p slice 2)

**What.** `intervalScheduling({name?, op, task?, start?, end?})`
durable named add-interval/select/status, greedy-by-finish maximum set of non-overlapping tasks exact so the most work packs into a window, duplicate task/start-not-before-end refused named per name
per run, host-owned and journaled
(`interval-scheduling-interval-added` / `interval-scheduling-selected` / `interval-scheduling-status`;
a SIGKILL replay returns the stored result exactly
once). Add-interval registers a task window (bounded 64); select runs greedy-by-finish (earliest end, then start, then task) and returns a maximum-cardinality set of non-overlapping tasks in items with value their total duration — the most work an agent can pack into a window, exact. Status reports one task or every interval. Intervals carries task=start:end sorted by task, selected carries the last selection in finish order.
Result: `{name, op, status, key, value, items, total, count, changed, intervals, selected}`. Queryable with
`agentts interval-scheduling list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/task/start/end, duplicate task, start not before end, select over no intervals, unknown task,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `IntervalSchedulingRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-interval-scheduling.ts`,
section `interval-scheduling`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.166 huffman trap (PM sequence 2026-12-23p slice 3)

**What.** `huffman({name?, op, symbol?, freq?})`
durable named add-symbol/build/status, optimal prefix codes over a bounded symbol/frequency table exact with deterministic tie-break, duplicate symbol/build-under-two refused named per name
per run, host-owned and journaled
(`huffman-symbol-added` / `huffman-built` / `huffman-status`;
a SIGKILL replay returns the stored result exactly
once). Add-symbol registers a symbol with its frequency (bounded 64); build merges the two lightest nodes repeatedly (ties by smallest symbol in the subtree, then creation order; left branch 0, right 1) and returns the optimal prefix code per symbol as symbol:code in items with value the weighted path length — the cheapest encoding of a token/tool vocabulary, exact. Status reports one symbol or the whole table. Symbols carries symbol:freq sorted by symbol, codes carries the last build sorted by symbol.
Result: `{name, op, status, key, value, items, total, count, changed, symbols, codes}`. Queryable with
`agentts huffman list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/symbol/freq, duplicate symbol, build under two symbols, unknown symbol,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `HuffmanRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-huffman.ts`,
section `huffman`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.167 kruskal trap (PM sequence 2026-12-23p slice 4)

**What.** `kruskal({name?, op, from?, to?, weight?, node?})`
durable named add-edge/span/status, minimum spanning tree over a bounded weighted graph exact so every node connects at least total cost, self-edge/duplicate/disconnected refused named per name
per run, host-owned and journaled
(`kruskal-edge-added` / `kruskal-spanned` / `kruskal-status`;
a SIGKILL replay returns the stored result exactly
once). Add-edge registers an undirected weighted edge (bounded 128, endpoints canonicalized); span runs Kruskal (edges by weight, then endpoints; union-find) and returns the minimum spanning tree as from-to:weight in items with value its total weight — the cheapest way to connect every node, exact; a disconnected graph refuses named with its component count instead of returning a forest dressed as a tree. Status reports one node's incident edges or the whole graph. Edges carries every edge in weight order, tree carries the last span.
Result: `{name, op, status, key, value, items, total, count, changed, edges, tree}`. Queryable with
`agentts kruskal list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/from/to/weight/node, self-edge, duplicate edge, span over no edges, disconnected graph, unknown node,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `KruskalRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-kruskal.ts`,
section `kruskal`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.168 k-means trap (PM sequence 2026-12-23p slice 5)

**What.** `kMeans({name?, op, point?, x?, y?, k?, iterations?})`
durable named add-point/cluster/status, deterministic Lloyd clustering over bounded milli-coordinate points exact so observations group reproducibly, duplicate point/k-over-count refused named per name
per run, host-owned and journaled
(`k-means-point-added` / `k-means-clustered` / `k-means-status`;
a SIGKILL replay returns the stored result exactly
once). Add-point registers a milli-coordinate observation (bounded 64); cluster runs Lloyd iteration seeded from the first k points by id (nearest centroid by squared distance, ties to the lower cluster; centroids recomputed as rounded means; an empty cluster keeps its centroid; at most iterations rounds, default 10) and returns cN=cx:cy:members per cluster in items with value the total squared distance — the same observations always group the same way, exact. Status reports one point or every point. Points carries point=x:y sorted by point, clusters carries the last clustering.
Result: `{name, op, status, key, value, items, total, count, changed, points, clusters}`. Queryable with
`agentts k-means list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/point/x/y/k/iterations, duplicate point, cluster over no points, k over the point count, unknown point,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `KMeansRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-k-means.ts`,
section `k-means`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.169 naive-bayes trap (PM sequence 2026-12-23p slice 6)

**What.** `naiveBayes({name?, op, label?, features?})`
durable named train/classify/status, Laplace-smoothed milli log-scores over labeled feature examples exact so intent classifies from labeled history, duplicate example/classify-untrained refused named per name
per run, host-owned and journaled
(`naive-bayes-trained` / `naive-bayes-classified` / `naive-bayes-status`;
a SIGKILL replay returns the stored result exactly
once). Train registers a labeled feature example (bounded 128, features canonicalized sorted); classify scores every label by milli log prior plus Laplace-smoothed milli log feature likelihoods (unseen features smoothed, never zero) and returns label:milli in items best-first with key the winning label and value its score — intent classified from the agent's own labeled history, exact. Status reports one label's examples or every example. Examples carries label:feature,feature sorted, scores carries the last classification.
Result: `{name, op, status, key, value, items, total, count, changed, examples, scores}`. Queryable with
`agentts naive-bayes list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/label/features, duplicate example, classify with no training, unknown label,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `NaiveBayesRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-naive-bayes.ts`,
section `naive-bayes`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.170 kalman-filter trap (PM sequence 2026-12-23p slice 7)

**What.** `kalmanFilter({name?, op, estimate?, covariance?, measurement?, processNoise?, measurementNoise?})`
durable named configure/update/status, scalar milli estimate/covariance tracking exact so a noisy metric is smoothed not chased, reconfigure/update-before-configure refused named per name
per run, host-owned and journaled
(`kalman-filter-configured` / `kalman-filter-updated` / `kalman-filter-status`;
a SIGKILL replay returns the stored result exactly
once). Configure fixes the milli estimate, covariance, process noise and measurement noise once; update predicts covariance up by the process noise, then corrects the estimate toward the measurement by the Kalman gain covariance/(covariance+measurementNoise), rounding estimate and covariance to milli — a noisy metric smoothed by its own uncertainty instead of chased sample by sample, exact. Status reports the current estimate:covariance or empty before configure. Track carries estimate:covariance:processNoise:measurementNoise, history carries measurement=estimate:covariance per update.
Result: `{name, op, status, key, value, items, total, count, changed, track, history}`. Queryable with
`agentts kalman-filter list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/estimate/covariance/measurement/processNoise/measurementNoise, reconfigure, update before configure,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `KalmanFilterRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-kalman-filter.ts`,
section `kalman-filter`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.171 dijkstra trap (PM sequence 2026-12-23q slice 1)

**What.** `dijkstra({name?, op, from?, to?, weight?, source?, target?})`
durable named add-edge/route/status, shortest directed path over a bounded weighted graph exact so every hop routes at least total cost, self-edge/duplicate/unknown/unreachable refused named per name
per run, host-owned and journaled
(`dijkstra-edge-added` / `dijkstra-routed` / `dijkstra-status`;
a SIGKILL replay returns the stored result exactly
once). Add-edge records a directed weighted edge (at most 128); route runs Dijkstra from source to target, ties broken by the lexicographically smaller path, and reports the exact distance and node path — hops routed at least total cost instead of guessed. Status reports the sorted node set or empty. Edges carry from>to:weight, routes carry source>target=distance:path per route.
Result: `{name, op, status, key, value, items, total, count, changed, edges, routes}`. Queryable with
`agentts dijkstra list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/from/to/weight/source/target, self-edge, duplicate edge, unknown endpoint, unreachable target,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `DijkstraRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-dijkstra.ts`,
section `dijkstra`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.172 fenwick-tree trap (PM sequence 2026-12-23q slice 2)

**What.** `fenwickTree({name?, op, size?, index?, delta?})`
durable named configure/add/prefix/status, bounded point updates and prefix sums exact so running counters stay queryable without rescanning history, reconfigure/add-before-configure/index-out-of-range refused named per name
per run, host-owned and journaled
(`fenwick-tree-configured` / `fenwick-tree-added` / `fenwick-tree-prefixed` / `fenwick-tree-status`;
a SIGKILL replay returns the stored result exactly
once). Configure fixes the cell count once (1..64); add applies a signed delta to one 1-based cell; prefix reports the exact sum of cells 1..index — running counters queried directly instead of rescanned from history. Status reports the cell values and their total, or empty before configure. Cells carry one value per cell, history carries index+delta per add and prefixIndex=sum per prefix.
Result: `{name, op, status, key, value, items, total, count, changed, cells, history}`. Queryable with
`agentts fenwick-tree list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/size/index/delta, reconfigure, add/prefix before configure, index out of range, zero delta,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `FenwickTreeRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-fenwick-tree.ts`,
section `fenwick-tree`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.173 kmp trap (PM sequence 2026-12-23q slice 3)

**What.** `kmp({name?, op, pattern?, text?})`
durable named configure/scan/status, Knuth-Morris-Pratt scan reports every pattern offset exact including overlaps so every occurrence is found in one pass, reconfigure/scan-before-configure/bad-charset refused named per name
per run, host-owned and journaled
(`kmp-configured` / `kmp-scanned` / `kmp-status`;
a SIGKILL replay returns the stored result exactly
once). Configure fixes the pattern once (1..64 chars, letters/digits/-/_); scan runs Knuth-Morris-Pratt over the text (1..256 chars, same charset) and reports every match offset exact, overlaps included — every occurrence in one linear pass instead of rescanning per offset. Status reports the pattern or empty before configure. Patterns carry the pattern, scans carry text=offset,offset per scan.
Result: `{name, op, status, key, value, items, total, count, changed, patterns, scans}`. Queryable with
`agentts kmp list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/pattern/text, reconfigure, scan before configure, empty or bad-charset pattern/text,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `KmpRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-kmp.ts`,
section `kmp`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.174 lcs trap (PM sequence 2026-12-23q slice 4)

**What.** `lcs({name?, op, first?, second?})`
durable named configure/compute/status, longest common subsequence of two bounded strings exact with deterministic tie-break so two sequences diff by their shared spine, reconfigure/compute-before-configure/bad-charset refused named per name
per run, host-owned and journaled
(`lcs-configured` / `lcs-computed` / `lcs-status`;
a SIGKILL replay returns the stored result exactly
once). Configure fixes the two strings once (1..64 chars each, letters/digits/-/_); compute runs the exact dynamic program and reports a longest common subsequence, ties broken by skipping the first string — two plans or sequences diffed by their shared spine instead of eyeballed. Status reports the pair or empty before configure. Pair carries first and second, results carry the subsequence per compute.
Result: `{name, op, status, key, value, items, total, count, changed, pair, results}`. Queryable with
`agentts lcs list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/first/second, reconfigure, compute before configure, empty or bad-charset strings,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `LcsRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-lcs.ts`,
section `lcs`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.175 convex-hull trap (PM sequence 2026-12-23q slice 5)

**What.** `convexHull({name?, op, point?, x?, y?})`
durable named add-point/hull/status, monotone-chain hull over bounded integer points exact so a point cloud is bounded by its extreme set, duplicate point/coordinates/hull-under-three refused named per name
per run, host-owned and journaled
(`convex-hull-point-added` / `convex-hull-hulled` / `convex-hull-status`;
a SIGKILL replay returns the stored result exactly
once). Add-point records a named integer point (at most 64, coordinates -10000..10000); hull runs the monotone chain and reports the extreme points counter-clockwise from the lowest, collinear interior points excluded, with twice the hull area exact — a cloud of observations bounded by its extreme set instead of eyeballed. Status reports the point names or empty. Points carry point:x:y, hulls carry the hull point names per hull.
Result: `{name, op, status, key, value, items, total, count, changed, points, hulls}`. Queryable with
`agentts convex-hull list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/point/x/y, duplicate point, duplicate coordinates, hull under three points,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `ConvexHullRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-convex-hull.ts`,
section `convex-hull`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.176 matrix-chain trap (PM sequence 2026-12-23q slice 6)

**What.** `matrixChain({name?, op, matrix?, rows?, cols?})`
durable named add-matrix/optimize/status, optimal parenthesization cost over a bounded compatible chain exact so a transform chain runs at least total work, duplicate/incompatible/optimize-under-two refused named per name
per run, host-owned and journaled
(`matrix-chain-matrix-added` / `matrix-chain-optimized` / `matrix-chain-status`;
a SIGKILL replay returns the stored result exactly
once). Add-matrix appends a named matrix (at most 16, dimensions 1..1000) whose rows must match the previous matrix's columns; optimize runs the exact dynamic program and reports the least scalar-multiplication cost and its parenthesization, ties broken by the smallest split — a chain of transforms ordered at least total work instead of left-to-right. Status reports the matrices or empty. Matrices carry matrix:rowsxcols, optima carry cost:parenthesization per optimize.
Result: `{name, op, status, key, value, items, total, count, changed, matrices, optima}`. Queryable with
`agentts matrix-chain list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/matrix/rows/cols, duplicate matrix, incompatible dimensions, optimize under two matrices,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `MatrixChainRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-matrix-chain.ts`,
section `matrix-chain`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.177 bipartite-matching trap (PM sequence 2026-12-23q slice 7)

**What.** `bipartiteMatching({name?, op, left?, right?})`
durable named add-edge/match/status, maximum bipartite matching exact so workers assign to tasks one-to-one at maximum coverage, duplicate edge/match-over-empty refused named per name
per run, host-owned and journaled
(`bipartite-matching-edge-added` / `bipartite-matching-matched` / `bipartite-matching-status`;
a SIGKILL replay returns the stored result exactly
once). Add-edge records a left-right eligibility edge (at most 128); match runs Kuhn's augmenting-path algorithm in deterministic sorted order and reports a maximum matching exact — workers assigned to tasks one-to-one at maximum coverage instead of greedy first-fit stranding a worker. Status reports the edges or empty. Edges carry left>right, matchings carry left=right pairs per match.
Result: `{name, op, status, key, value, items, total, count, changed, edges, matchings}`. Queryable with
`agentts bipartite-matching list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/left/right, duplicate edge, match over empty graph,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `BipartiteMatchingRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-bipartite-matching.ts`,
section `bipartite-matching`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.178 bellman-ford trap (PM sequence 2026-12-23r slice 1)

**What.** `bellmanFord({name?, op, from?, to?, weight?})`
durable named add-edge/route/status, shortest directed path with negative edges exact so hops that pay back still route at least total cost, negative-cycle/self-edge/duplicate/unknown/unreachable refused named per name
per run, host-owned and journaled
(`bellman-ford-edge-added` / `bellman-ford-routed` / `bellman-ford-status`;
a SIGKILL replay returns the stored result exactly
once). Add-edge records a directed weighted edge (at most 128, weight -1000..1000); route runs Bellman-Ford relaxation in deterministic edge order and reports the exact shortest path and distance even when some edges are negative — hops that pay back (cache hits, rebates) still route at least total cost instead of Dijkstra-only positive weights. A negative cycle that can reach the target makes the distance unbounded and refuses named. Status reports the edges or empty. Edges carry from>to:weight, routes carry from>to:distance:path.
Result: `{name, op, status, key, value, items, total, count, changed, edges, routes}`. Queryable with
`agentts bellman-ford list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/from/to/weight, self-edge, duplicate edge, unknown endpoint, unreachable target, negative cycle on route,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `BellmanFordRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-bellman-ford.ts`,
section `bellman-ford`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.179 segment-tree trap (PM sequence 2026-12-23r slice 2)

**What.** `segmentTree({name?, op, size?, index?, value?, lo?, hi?})`
durable named configure/update/range/status, bounded point updates and range sum/min/max exact so any window aggregate answers in log time instead of rescanning history, reconfigure/update-or-range-before-configure/out-of-bounds refused named per name
per run, host-owned and journaled
(`segment-tree-configured` / `segment-tree-updated` / `segment-tree-ranged` / `segment-tree-status`;
a SIGKILL replay returns the stored result exactly
once). Configure fixes the size once (1..64 cells, zeroed); update sets one cell (1-based index, value -1000000..1000000); range builds a segment tree over the cells and reports the exact sum, minimum, and maximum over any 1-based inclusive window in log time instead of rescanning history. Status reports the cells and their total or empty. Cells carry values in index order, queries carry lo-hi:sum/min/max per range.
Result: `{name, op, status, key, value, items, total, count, changed, cells, queries}`. Queryable with
`agentts segment-tree list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/size/index/value/lo/hi, reconfigure, update or range before configure, index or range out of bounds,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `SegmentTreeRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-segment-tree.ts`,
section `segment-tree`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.180 rabin-karp trap (PM sequence 2026-12-23r slice 3)

**What.** `rabinKarp({name?, op, pattern?, text?})`
durable named configure/scan/status, rolling-hash scan reports every pattern offset exact including overlaps with hash collisions verified not reported so every occurrence is found with a rolling window, reconfigure/scan-before-configure/bad-charset refused named per name
per run, host-owned and journaled
(`rabin-karp-configured` / `rabin-karp-scanned` / `rabin-karp-status`;
a SIGKILL replay returns the stored result exactly
once). Configure fixes the pattern once (1..64 chars, [A-Za-z0-9_-]); scan rolls a base-31 mod-101 hash over the text (1..256 chars) and reports every offset where the pattern occurs exact, including overlaps — hash-equal windows are verified character by character, so a collision is never reported as a match. Status reports the pattern or empty. Patterns carry the configured pattern, scans carry text=offsets per scan.
Result: `{name, op, status, key, value, items, total, count, changed, patterns, scans}`. Queryable with
`agentts rabin-karp list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/pattern/text, reconfigure, scan before configure, empty or bad-charset pattern/text,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `RabinKarpRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-rabin-karp.ts`,
section `rabin-karp`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.181 suffix-array trap (PM sequence 2026-12-23r slice 4)

**What.** `suffixArray({name?, op, text?, pattern?})`
durable named configure/search/status, suffix array and LCP exact for a bounded string with substring occurrence offsets exact so a corpus is indexed once and every substring hit is found, reconfigure/search-before-configure/bad-charset refused named per name
per run, host-owned and journaled
(`suffix-array-configured` / `suffix-array-searched` / `suffix-array-status`;
a SIGKILL replay returns the stored result exactly
once). Configure fixes the text once (1..64 chars, [A-Za-z0-9_-]) and reports its suffix array and Kasai LCP array exact; search binary-searches the suffix array and reports every offset where the pattern occurs exact, ascending. Status reports the suffix array and LCP or empty. Suffixes carry the suffixes in suffix-array order, searches carry pattern=offsets per search; configure/status items carry sa=<indices> and lcp=<lengths>.
Result: `{name, op, status, key, value, items, total, count, changed, suffixes, searches}`. Queryable with
`agentts suffix-array list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/text/pattern, reconfigure, search before configure, empty or bad-charset text/pattern,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `SuffixArrayRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-suffix-array.ts`,
section `suffix-array`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.182 tarjan-scc trap (PM sequence 2026-12-23r slice 5)

**What.** `tarjanScc({name?, op, from?, to?})`
durable named add-edge/components/status, strongly connected components exact in deterministic order so mutually-reachable clusters in a dependency graph are found instead of guessed, self-edge/duplicate/components-over-empty refused named per name
per run, host-owned and journaled
(`tarjan-scc-edge-added` / `tarjan-scc-componented` / `tarjan-scc-status`;
a SIGKILL replay returns the stored result exactly
once). Add-edge records a directed edge (at most 128); components runs Tarjan's algorithm over the graph and reports the strongly connected components exact — each component sorted, components ordered by first member — so mutually-reachable clusters (deadlock and cycle groups) in a dependency graph are found instead of guessed. Status reports the edges or empty. Edges carry from>to, components carry member+member per component.
Result: `{name, op, status, key, value, items, total, count, changed, edges, components}`. Queryable with
`agentts tarjan-scc list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/from/to, self-edge, duplicate edge, components over empty graph,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `TarjanSccRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-tarjan-scc.ts`,
section `tarjan-scc`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.183 max-flow trap (PM sequence 2026-12-23r slice 6)

**What.** `maxFlow({name?, op, from?, to?, capacity?, source?, sink?})`
durable named add-edge/flow/status, maximum source-sink flow exact deterministic (Edmonds-Karp) with min-cut capacity equal to flow so a pipeline saturates at its true bottleneck, self-edge/duplicate/unknown/same-source-sink refused named per name
per run, host-owned and journaled
(`max-flow-edge-added` / `max-flow-flowed` / `max-flow-status`;
a SIGKILL replay returns the stored result exactly
once). Add-edge records a directed capacitated edge (at most 128, capacity 1..1000000); flow runs Edmonds-Karp augmenting paths in deterministic sorted order and reports the exact maximum source-sink flow plus the residual-reachable min-cut whose capacity equals the flow — a pipeline or network saturates at its true bottleneck instead of a guessed throttle. Status reports the edges or empty. Edges carry from>to:capacity, flows carry source>sink:flow:cut, flow items carry flow=/cut=/reachable=.
Result: `{name, op, status, key, value, items, total, count, changed, edges, flows}`. Queryable with
`agentts max-flow list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/from/to/capacity/source/sink, self-edge, duplicate edge, unknown source/sink, same source and sink,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `MaxFlowRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-max-flow.ts`,
section `max-flow`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.184 assignment trap (PM sequence 2026-12-23r slice 7)

**What.** `assignment({name?, op, worker?, task?, cost?})`
durable named add-cost/assign/status, minimum-cost perfect assignment exact deterministic (bounded exact DP over subsets) so workers assign to tasks at least total cost instead of greedy, duplicate-cell/assign-over-empty/incomplete-matrix refused named per name
per run, host-owned and journaled
(`assignment-cost-added` / `assignment-assigned` / `assignment-status`;
a SIGKILL replay returns the stored result exactly
once). Add-cost records one worker-task cost cell (at most 64 cells, cost 0..1000000); assign runs an exact DP over task subsets in deterministic sorted order and reports the minimum-cost perfect assignment — workers assigned to tasks one-to-one at least total cost instead of greedy cheapest-first stranding a worker on an expensive task. At most 8 workers/tasks. Status reports the cost cells or empty. Costs carry worker>task:cost, assignments carry worker=task pairs per assign.
Result: `{name, op, status, key, value, items, total, count, changed, costs, assignments}`. Queryable with
`agentts assignment list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/worker/task/cost, duplicate cell, assign over empty matrix, incomplete matrix,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `AssignmentRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-assignment.ts`,
section `assignment`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.185 floyd-warshall trap (PM sequence 2026-12-23s slice 1)

**What.** `floydWarshall({name?, op, from?, to?, weight?})`
durable named add-edge/all-pairs/status, all-pairs shortest paths + next-hop exact deterministic so an agent plans multi-hop routing from any start instead of re-running single-source searches, negative cycle / self-edge / duplicate / unknown refused named per name
per run, host-owned and journaled
(`floyd-warshall-edge-added` / `floyd-warshall-all-pairs` / `floyd-warshall-status`;
a SIGKILL replay returns the stored result exactly
once). Add-edge records one directed weighted edge (at most 64 edges, at most 16 nodes, weight integer -1000000..1000000); all-pairs runs Floyd-Warshall in deterministic sorted node order and reports every ordered pair as from>to=distance/next-hop (inf/- when unreachable), value the sum of finite distances, or with both from and to just that pair. Status reports the edges or empty. Edges carry from>to:weight, all-pairs history carries the pair items.
Result: `{name, op, status, key, value, items, total, count, changed, edges, routes}`. Queryable with
`agentts floyd-warshall list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/from/to/weight, self-edge, duplicate edge, all-pairs over empty graph, unknown node, unreachable pair, negative cycle,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `FloydWarshallRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-floyd-warshall.ts`,
section `floyd-warshall`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.186 welford trap (PM sequence 2026-12-23s slice 2)

**What.** `welford({name?, op, value?})`
durable named observe/stats/status, online count/mean/variance exact deterministic so an agent tracks metric drift in O(1) memory instead of storing every sample, non-finite / stats-over-empty refused named per name
per run, host-owned and journaled
(`welford-observed` / `welford-stats` / `welford-status`;
a SIGKILL replay returns the stored result exactly
once). Observe folds one finite value (abs at most 1000000000, at most 1000000 observations) into a single O(1) Welford aggregate (count, mean, M2, min, max) — no sample list is kept; stats reports count/mean/population variance/sample variance/stddev/min/max exact to 6 decimal places, value the mean. Status reports the aggregate or empty. The aggregate carries n=,mean=,m2=,min=,max=, stats history carries the summary items.
Result: `{name, op, status, key, value, items, total, count, changed, aggregate, summaries}`. Queryable with
`agentts welford list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/value (non-finite or out of range), stats over empty,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `WelfordRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-welford.ts`,
section `welford`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.187 linear-regression trap (PM sequence 2026-12-23s slice 3)

**What.** `linearRegression({name?, op, x?, y?})`
durable named add-point/fit/predict/status, least-squares slope/intercept/R² exact deterministic so an agent forecasts trend/cost from observations instead of eyeballing, degenerate x-variance / predict-before-fit / duplicate point refused named per name
per run, host-owned and journaled
(`linear-regression-point-added` / `linear-regression-fitted` / `linear-regression-predicted` / `linear-regression-status`;
a SIGKILL replay returns the stored result exactly
once). Add-point records one observation (at most 256 points, x/y finite abs at most 1000000, duplicate points refused); fit runs ordinary least squares exact to 6 decimal places and reports slope/intercept/r2/count, value the slope; predict applies the most recent fit (points added after a fit do not change it until the next fit) and reports x=/y=. Status reports the points or empty. Points carry x,y, fits carry slope=,intercept=,r2=,count=.
Result: `{name, op, status, key, value, items, total, count, changed, points, fits}`. Queryable with
`agentts linear-regression list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/x/y, duplicate point, fit over fewer than two points, degenerate x-variance, predict before fit,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `LinearRegressionRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-linear-regression.ts`,
section `linear-regression`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.188 decision-tree trap (PM sequence 2026-12-23s slice 4)

**What.** `decisionTree({name?, op, features?, label?})`
durable named add-example/train/classify/status, ID3 entropy split exact deterministic bounded depth so an agent learns an interpretable routing/classification rule from labelled cases, inconsistent labels / classify-before-train / unknown feature value refused named per name
per run, host-owned and journaled
(`decision-tree-example-added` / `decision-tree-trained` / `decision-tree-classified` / `decision-tree-status`;
a SIGKILL replay returns the stored result exactly
once). Add-example records one labelled case (at most 64 examples, 1..8 features as key=value strings, same feature keys on every example); train builds an ID3 tree by maximum information gain (entropy, ties by sorted feature name, values in sorted order, depth at most 4, majority leaf ties by sorted label) and reports leaf rules path=>label, value the leaf count; classify walks the most recent trained tree and reports label=/path=. Status reports the examples or empty. Examples carry sorted key=value features=>label, trees carry the exact tree JSON.
Result: `{name, op, status, key, value, items, total, count, changed, examples, trees}`. Queryable with
`agentts decision-tree list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/features/label, train over empty, inconsistent labels, inconsistent feature keys, classify before train, unknown feature value, missing feature,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `DecisionTreeRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-decision-tree.ts`,
section `decision-tree`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.189 min-cost-flow trap (PM sequence 2026-12-23s slice 5)

**What.** `minCostFlow({name?, op, from?, to?, capacity?, cost?, source?, sink?, amount?})`
durable named add-edge/flow/status, minimum-cost flow of requested amount exact deterministic (successive shortest augmenting path) so an agent saturates a pipeline at least total cost, infeasible amount / self-edge / duplicate / unknown / same-source-sink refused named per name
per run, host-owned and journaled
(`min-cost-flow-edge-added` / `min-cost-flow-flowed` / `min-cost-flow-status`;
a SIGKILL replay returns the stored result exactly
once). Add-edge records one directed edge (at most 128 edges, at most 32 nodes, capacity integer 1..1000000, cost integer 0..1000000 per unit); flow sends exactly the requested amount (integer 1..1000000) from source to sink at minimum total cost by successive shortest augmenting paths (Bellman-Ford on the residual graph in deterministic sorted edge order) and reports per-edge flow from>to=flow/capacity@cost for used edges, value the total cost. Status reports the edges or empty. Edges carry from>to:capacity@cost, flows carry source>sink:amount:cost.
Result: `{name, op, status, key, value, items, total, count, changed, edges, flows}`. Queryable with
`agentts min-cost-flow list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/from/to/capacity/cost/source/sink/amount, self-edge, duplicate edge, unknown source/sink, same source and sink, infeasible amount,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `MinCostFlowRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-min-cost-flow.ts`,
section `min-cost-flow`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.190 longest-increasing-subsequence trap (PM sequence 2026-12-23s slice 6)

**What.** `longestIncreasingSubsequence({name?, op, values?})`
durable named configure/lis/status, LIS length + one exact deterministic subsequence (patience/tails with reconstruction) so an agent finds the longest improving run in a metric sequence, reconfigure / before-configure / empty refused named per name
per run, host-owned and journaled
(`longest-increasing-subsequence-configured` / `longest-increasing-subsequence-lis` / `longest-increasing-subsequence-status`;
a SIGKILL replay returns the stored result exactly
once). Configure fixes the sequence once (1..128 integers, each -1000000..1000000); lis computes the strictly longest increasing subsequence by patience sorting (tails with predecessor reconstruction, lower-bound replacement) and reports its length as value and the subsequence values as items — deterministic for ties by that algorithm. Status reports the sequence or empty. The sequence carries its values comma-joined, lis history carries each subsequence comma-joined.
Result: `{name, op, status, key, value, items, total, count, changed, sequence, subsequences}`. Queryable with
`agentts longest-increasing-subsequence list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/values, empty sequence, reconfigure, lis before configure,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `LongestIncreasingSubsequenceRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-longest-increasing-subsequence.ts`,
section `longest-increasing-subsequence`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.191 closest-pair trap (PM sequence 2026-12-23s slice 7)

**What.** `closestPair({name?, op, id?, x?, y?})`
durable named add-point/closest/status, closest pair exact deterministic bounded points so an agent finds nearest duplicates/collisions in embedding/coordinate sets, duplicate point / closest-over-<2 refused named per name
per run, host-owned and journaled
(`closest-pair-point-added` / `closest-pair-closest` / `closest-pair-status`;
a SIGKILL replay returns the stored result exactly
once). Add-point records one named point (at most 128 points, x/y finite abs at most 1000000, duplicate ids and duplicate coordinates refused); closest finds the exact closest pair by bounded exhaustive comparison (ties by sorted id pair) and reports items pair=/distance= exact to 6 decimal places, value the distance. Status reports the points or empty. Points carry id=x,y, closest history carries id~id:distance.
Result: `{name, op, status, key, value, items, total, count, changed, points, pairs}`. Queryable with
`agentts closest-pair list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/id/x/y, duplicate point, duplicate id, closest over fewer than two points,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `ClosestPairRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-closest-pair.ts`,
section `closest-pair`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.192 traveling-salesman trap (PM sequence 2026-12-23t slice 1)

**What.** `travelingSalesman({name?, op, cities?, distances?})`
durable named configure/tour/status, exact optimal tour (bounded permutation search, lexicographic tie-break) so an agent routes visits at provably least total distance instead of greedy nearest-neighbour, reconfigure / tour-before-configure / asymmetric distances / duplicate city refused named per name
per run, host-owned and journaled
(`traveling-salesman-configured` / `traveling-salesman-tour` / `traveling-salesman-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records 2 to 10 unique cities with a flat row-major symmetric distance matrix (zero diagonal, positive off-diagonal integers at most 1000000; asymmetric or duplicate-city matrices refused); tour finds the exact least-cost round trip from the first city by bounded exhaustive permutation (ties by lexicographic city sequence) and reports items tour=/cost=, value the cost. Status reports the city rows or empty. Cities carry city:row, tour history carries tour:cost.
Result: `{name, op, status, key, value, items, total, count, changed, cities, tours}`. Queryable with
`agentts traveling-salesman list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/cities/distances, reconfigure, tour before configure, asymmetric distances, duplicate city,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `TravelingSalesmanRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-traveling-salesman.ts`,
section `traveling-salesman`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.193 k-nearest-neighbors trap (PM sequence 2026-12-23t slice 2)

**What.** `kNearestNeighbors({name?, op, id?, label?, x?, y?, k?})`
durable named add-example/classify/status, exact k-NN vote with deterministic neighbour order so an agent classifies a case from labelled precedents instead of guessing, duplicate id / classify-over-empty / k-exceeds-examples refused named per name
per run, host-owned and journaled
(`k-nearest-neighbors-example-added` / `k-nearest-neighbors-classified` / `k-nearest-neighbors-status`;
a SIGKILL replay returns the stored result exactly
once). Add-example records one labelled point (at most 128 examples, x/y finite abs at most 1000000, duplicate ids refused); classify takes x/y/k, orders examples by distance then id, and reports items label=/votes=/neighbors= for the exact majority vote (ties by sorted label), value the winning votes. Status reports the examples or empty. Examples carry id=label:x,y, classification history carries x,y->label.
Result: `{name, op, status, key, value, items, total, count, changed, examples, classifications}`. Queryable with
`agentts k-nearest-neighbors list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/id/label/x/y/k, duplicate id, classify over no examples, k exceeds examples,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `KNearestNeighborsRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-k-nearest-neighbors.ts`,
section `k-nearest-neighbors`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.194 dbscan trap (PM sequence 2026-12-23t slice 3)

**What.** `dbscan({name?, op, id?, x?, y?, eps?, minPts?})`
durable named add-point/cluster/status, density clustering exact deterministic bounded points so an agent finds dense groups and noise in coordinate/embedding sets instead of eyeballing, duplicate point / cluster-over-empty / bad eps/minPts refused named per name
per run, host-owned and journaled
(`dbscan-point-added` / `dbscan-clustered` / `dbscan-status`;
a SIGKILL replay returns the stored result exactly
once). Add-point records one named point (at most 128 points, x/y finite abs at most 1000000, duplicate ids and duplicate coordinates refused); cluster takes eps/minPts and runs exact DBSCAN in sorted-id order (core points expand through density-reachable neighbours), reporting items clusterN=/noise=, value the cluster count. Status reports the points or empty. Points carry id=x,y, clustering history carries eps:minPts:clusters.
Result: `{name, op, status, key, value, items, total, count, changed, points, clusterings}`. Queryable with
`agentts dbscan list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/id/x/y/eps/minPts, duplicate point, duplicate id, cluster over no points,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `DbscanRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-dbscan.ts`,
section `dbscan`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.195 exponential-smoothing trap (PM sequence 2026-12-23t slice 4)

**What.** `exponentialSmoothing({name?, op, value?, alpha?, horizon?})`
durable named observe/forecast/status, single exponential smoothing level+flat forecast exact deterministic so an agent forecasts a metric next values with recency weighting instead of a flat average, forecast-over-empty / bad alpha/horizon refused named per name
per run, host-owned and journaled
(`exponential-smoothing-observed` / `exponential-smoothing-forecast` / `exponential-smoothing-status`;
a SIGKILL replay returns the stored result exactly
once). Observe appends one finite value (at most 1024 observations, abs at most 1000000); forecast takes alpha in (0,1] and horizon 1..64, folds observations into the exact smoothed level (first observation seeds it), and reports items level=/forecast= as the flat horizon forecast, value the level. Status reports the observations or empty. Observations carry the raw values, forecast history carries alpha:horizon:level.
Result: `{name, op, status, key, value, items, total, count, changed, observations, forecasts}`. Queryable with
`agentts exponential-smoothing list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/value/alpha/horizon, forecast over no observations,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `ExponentialSmoothingRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-exponential-smoothing.ts`,
section `exponential-smoothing`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.196 markov-chain trap (PM sequence 2026-12-23t slice 5)

**What.** `markovChain({name?, op, from?, to?, count?, state?, steps?})`
durable named add-transition/predict/status, n-step state distribution exact deterministic so an agent predicts where a stateful process lands instead of assuming it stays put, duplicate transition / unknown state / predict-over-empty refused named per name
per run, host-owned and journaled
(`markov-chain-transition-added` / `markov-chain-predicted` / `markov-chain-status`;
a SIGKILL replay returns the stored result exactly
once). Add-transition records one weighted directed transition (count integer 1..1000000, at most 256 transitions, duplicate from>to refused, self-transitions allowed); predict takes a state with outgoing transitions and steps 1..64 and iterates the exact normalized distribution (a state with no outgoing transitions is absorbing), reporting items state=probability sorted by state, value the largest probability, key its state. Status reports the transitions or empty. Transitions carry from>to:count, prediction history carries state+steps:distribution.
Result: `{name, op, status, key, value, items, total, count, changed, transitions, predictions}`. Queryable with
`agentts markov-chain list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/from/to/count/state/steps, duplicate transition, unknown state, predict over no transitions,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `MarkovChainRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-markov-chain.ts`,
section `markov-chain`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.197 gradient-descent trap (PM sequence 2026-12-23t slice 6)

**What.** `gradientDescent({name?, op, a?, b?, c?, x0?, lr?, steps?})`
durable named configure/minimize/status, bounded gradient descent on a convex quadratic exact deterministic so an agent tunes a parameter to its optimum instead of trial-and-error, unstable learning rate / non-convex / minimize-before-configure / reconfigure refused named per name
per run, host-owned and journaled
(`gradient-descent-configured` / `gradient-descent-minimized` / `gradient-descent-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records a convex quadratic f(x)=a*x^2+b*x+c with a>0, start x0, learning rate lr with 0<lr<1/a (unstable rates refused), and steps 1..10000; minimize iterates x := x - lr*(2a*x+b) exactly steps times and reports items x=/f=/steps= to 6 decimal places, value the final x. Status reports the config or empty. Config carries a=/b=/c=/x0=/lr=/steps= entries, run history carries x=:f=.
Result: `{name, op, status, key, value, items, total, count, changed, config, runs}`. Queryable with
`agentts gradient-descent list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/a/b/c/x0/lr/steps, unstable learning rate, non-convex quadratic, minimize before configure, reconfigure,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `GradientDescentRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-gradient-descent.ts`,
section `gradient-descent`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.198 graph-coloring trap (PM sequence 2026-12-23t slice 7)

**What.** `graphColoring({name?, op, from?, to?})`
durable named add-edge/color/status, exact chromatic number + coloring (bounded backtracking) so an agent assigns conflict-free slots/channels with provably fewest resources, self-edge / duplicate edge / color-over-empty refused named per name
per run, host-owned and journaled
(`graph-coloring-edge-added` / `graph-coloring-colored` / `graph-coloring-status`;
a SIGKILL replay returns the stored result exactly
once). Add-edge records one undirected conflict edge (at most 12 nodes and 66 edges, self-edges and duplicate edges in either direction refused); color finds the exact chromatic number by bounded backtracking over sorted nodes (fewest colors first, lowest colors first) and reports items node=color, value the color count. Status reports the edges or empty. Edges carry from-to with sorted endpoints, coloring history carries the node=color assignment.
Result: `{name, op, status, key, value, items, total, count, changed, edges, colorings}`. Queryable with
`agentts graph-coloring list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/from/to, self-edge, duplicate edge, color over no edges,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `GraphColoringRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-graph-coloring.ts`,
section `graph-coloring`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.199 perceptron trap (PM sequence 2026-12-23u slice 1)

**What.** `perceptron({name?, op, id?, label?, x?, y?, epochs?})`
durable named add-example/train/classify/status, exact deterministic perceptron (bounded epochs, fixed order) so an agent learns a linear separator from labelled cases, inconsistent/non-separable within epoch bound / classify-before-train / duplicate id refused named per name
per run, host-owned and journaled
(`perceptron-example-added` / `perceptron-trained` / `perceptron-classified` / `perceptron-status`;
a SIGKILL replay returns the stored result exactly
once). Add-example records one labelled point (label 1 or -1, at most 64 examples, duplicate ids refused); train runs the perceptron from zero weights in insertion order for at most epochs (1..1000) passes, updating on every non-positive margin, and reports w0/w1/b/epochs used once every example separates strictly — data that never separates within the bound refuses named. Classify applies the latest trained model and reports label and score. Status reports the examples or empty. Examples carry id:label:x:y, model history carries w0=,w1=,b=,epochs= and classify entries.
Result: `{name, op, status, key, value, items, total, count, changed, examples, models}`. Queryable with
`agentts perceptron list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/id/label/x/y/epochs, duplicate id, train over one label, non-separable data, classify before train,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `PerceptronRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-perceptron.ts`,
section `perceptron`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.200 logistic-regression trap (PM sequence 2026-12-23u slice 2)

**What.** `logisticRegression({name?, op, id?, label?, x?, y?, lr?, epochs?})`
durable named add-example/train/predict/status, bounded deterministic gradient descent on log-loss so an agent gets calibrated probabilities instead of hard guesses, predict-before-train / duplicate id / bad learning-rate/epochs refused named per name
per run, host-owned and journaled
(`logistic-regression-example-added` / `logistic-regression-trained` / `logistic-regression-predicted` / `logistic-regression-status`;
a SIGKILL replay returns the stored result exactly
once). Add-example records one labelled point (label 0 or 1, at most 64 examples, duplicate ids refused); train runs full-batch gradient descent on log-loss from zero weights for epochs (1..10000) passes at learning rate lr (0<lr<=10) in insertion order and reports w0/w1/b to 6 decimal places; predict applies the latest trained model through the sigmoid and reports probability and label. Status reports the examples or empty. Examples carry id:label:x:y, model history carries w0=,w1=,b=,epochs= and predict entries.
Result: `{name, op, status, key, value, items, total, count, changed, examples, models}`. Queryable with
`agentts logistic-regression list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/id/label/x/y, duplicate id, train over one label, bad learning rate/epochs, predict before train,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `LogisticRegressionRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-logistic-regression.ts`,
section `logistic-regression`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.201 principal-component trap (PM sequence 2026-12-23u slice 3)

**What.** `principalComponent({name?, op, id?, x?, y?})`
durable named add-point/compute/status, exact covariance + power-iteration first component (deterministic sign convention) so an agent reduces embedding dimensions along max variance, compute-over-<2 / duplicate point / zero-variance refused named per name
per run, host-owned and journaled
(`principal-component-point-added` / `principal-component-computed` / `principal-component-status`;
a SIGKILL replay returns the stored result exactly
once). Add-point records one 2-D point (at most 64 points, duplicate ids refused); compute forms the exact population covariance and runs 500 power-iteration steps seeded from the larger-norm covariance column, reporting the unit first principal component (sign fixed so its largest-magnitude entry is positive), its variance, and the explained share to 6 decimal places. Status reports the points or empty. Points carry id:x:y, component history carries pc1x=,pc1y=,variance=,explained=.
Result: `{name, op, status, key, value, items, total, count, changed, points, components}`. Queryable with
`agentts principal-component list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/id/x/y, duplicate point, compute over fewer than 2 points, zero-variance points,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `PrincipalComponentRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-principal-component.ts`,
section `principal-component`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.202 dynamic-time-warping trap (PM sequence 2026-12-23u slice 4)

**What.** `dynamicTimeWarping({name?, op, a?, b?})`
durable named configure/distance/status, exact DTW distance + alignment cost so an agent compares time series with phase shifts instead of naive point-wise distance, reconfigure / distance-before-configure / empty series refused named per name
per run, host-owned and journaled
(`dynamic-time-warping-configured` / `dynamic-time-warping-computed` / `dynamic-time-warping-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records two series a and b (1..64 finite values each, empty series refused); distance runs the exact dynamic-time-warping DP with absolute-difference local cost and reports the total distance plus the optimal alignment path length (backtrack prefers diagonal, then up, then left). Status reports the config or empty. Config carries a=/b= series entries, distance history carries distance=,path=.
Result: `{name, op, status, key, value, items, total, count, changed, config, distances}`. Queryable with
`agentts dynamic-time-warping list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/a/b, empty series, reconfigure, distance before configure,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `DynamicTimeWarpingRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-dynamic-time-warping.ts`,
section `dynamic-time-warping`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.203 monte-carlo trap (PM sequence 2026-12-23u slice 5)

**What.** `monteCarlo({name?, op, seed?, samples?})`
durable named configure/estimate/status, seeded deterministic Monte Carlo estimate with exact reproducible value so an agent estimates intractable quantities reproducibly, reconfigure / estimate-before-configure / bad sample count refused named per name
per run, host-owned and journaled
(`monte-carlo-configured` / `monte-carlo-estimated` / `monte-carlo-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records a seed (0..2147483647) and sample count (1..1000000); estimate draws that many uniform points in the unit square from a seeded 32-bit LCG (Math.imul arithmetic, identical on every replay) and reports the pi estimate 4*inside/samples plus the inside count, exact to 6 decimal places. Status reports the config or empty. Config carries seed=/samples= entries, estimate history carries pi=,inside=,samples=.
Result: `{name, op, status, key, value, items, total, count, changed, config, estimates}`. Queryable with
`agentts monte-carlo list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/seed, bad sample count, reconfigure, estimate before configure,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `MonteCarloRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-monte-carlo.ts`,
section `monte-carlo`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.204 simulated-annealing trap (PM sequence 2026-12-23u slice 6)

**What.** `simulatedAnnealing({name?, op, seed?, start?, t0?, t1?, steps?})`
durable named configure/optimize/status, seeded deterministic annealing on a bounded discrete objective so an agent escapes local optima reproducibly, reconfigure / optimize-before-configure / bad temperature schedule refused named per name
per run, host-owned and journaled
(`simulated-annealing-configured` / `simulated-annealing-optimized` / `simulated-annealing-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records a seed, integer start in -30..30, temperatures t0>t1>0, and steps 1..100000; optimize anneals the two-well objective f(x)=min((x+6)^2+2,(x-8)^2) over integers -30..30 with a seeded 32-bit LCG, geometric cooling t0 to t1, proposals within +/-10, and reports the best x, its f, and the final x — identical on every replay. Status reports the config or empty. Config carries seed=/start=/t0=/t1=/steps= entries, run history carries best=,f=,final=.
Result: `{name, op, status, key, value, items, total, count, changed, config, runs}`. Queryable with
`agentts simulated-annealing list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/seed/start/steps, bad temperature schedule, reconfigure, optimize before configure,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `SimulatedAnnealingRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-simulated-annealing.ts`,
section `simulated-annealing`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.205 prim-mst trap (PM sequence 2026-12-23u slice 7)

**What.** `primMst({name?, op, from?, to?, weight?})`
durable named add-edge/tree/status, exact minimum spanning tree (Prim, deterministic tie-break) so an agent connects all nodes at least total cost, self-edge / duplicate edge / disconnected graph refused named per name
per run, host-owned and journaled
(`prim-mst-edge-added` / `prim-mst-spanned` / `prim-mst-status`;
a SIGKILL replay returns the stored result exactly
once). Add-edge records one undirected weighted edge (weight positive, at most 12 nodes and 66 edges, self-edges and duplicate edges in either direction refused); tree runs Prim from the smallest node, always taking the cheapest crossing edge with ties broken by the sorted edge string, and reports the chosen edges in Prim order plus the total cost — a disconnected graph refuses named. Status reports the edges or empty. Edges carry from~to:weight with sorted endpoints, tree history carries the chosen edges joined by +.
Result: `{name, op, status, key, value, items, total, count, changed, edges, trees}`. Queryable with
`agentts prim-mst list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/from/to/weight, self-edge, duplicate edge, tree over no edges, disconnected graph,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `PrimMstRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-prim-mst.ts`,
section `prim-mst`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.206 random-forest trap (PM sequence 2026-12-23v slice 1)

**What.** `randomForest({name?, op, id?, label?, x?, y?, seed?, trees?})`
durable named add-example/train/classify/status, seeded deterministic bootstrap ensemble of bounded decision stumps so an agent gets robust classification with vote share, classify-before-train / duplicate id / bad tree count refused named per name
per run, host-owned and journaled
(`random-forest-example-added` / `random-forest-trained` / `random-forest-classified` / `random-forest-status`;
a SIGKILL replay returns the stored result exactly
once). Add-example records one labelled point (label 1 or -1, at most 64 examples, duplicate ids refused); train takes a seed (0..2147483647) and an odd tree count (1..51), and for each tree draws a bootstrap resample of the examples from a seeded 32-bit LCG (Math.imul arithmetic, identical on every replay), picks the x or y feature from the next draw, and fits the decision stump (threshold at a bootstrap feature value, majority label each side, ties to the smallest threshold) with fewest bootstrap errors; classify reports the majority label, the winning votes, and the vote share. Status reports the examples or empty. Examples carry id:label:x:y, model history carries seed=/trees=/stumps= (stump feature<=threshold:left/right) and label=/votes=/share= entries.
Result: `{name, op, status, key, value, items, total, count, changed, examples, models}`. Queryable with
`agentts random-forest list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/id/label/x/y, duplicate id, bad seed, bad tree count, train over one label, classify before train,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `RandomForestRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-random-forest.ts`,
section `random-forest`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.207 support-vector trap (PM sequence 2026-12-23v slice 2)

**What.** `supportVector({name?, op, id?, label?, x?, y?, epochs?})`
durable named add-example/train/classify/status, bounded deterministic margin classifier (fixed-order subgradient, exact scaled weights) so an agent separates cases with maximum-margin robustness, classify-before-train / duplicate id / non-separable refused named per name
per run, host-owned and journaled
(`support-vector-example-added` / `support-vector-trained` / `support-vector-classified` / `support-vector-status`;
a SIGKILL replay returns the stored result exactly
once). Add-example records one labelled point (label 1 or -1, at most 64 examples, duplicate ids refused); train takes epochs (1..1000) and runs fixed-order Pegasos subgradient descent on the hinge loss with lambda=1 (step t counts every example visit, eta=1/t, weights shrink by 1-eta each visit and move by eta*label*x on a margin below 1, bias unregularized), refusing named when the result does not separate the examples; the stored weights are exact to 6 decimal places and classify scores with those stored weights, reporting label and score. Train also reports the geometric margin (smallest label*score over the weight norm). Status reports the examples or empty. Examples carry id:label:x:y, model history carries w0=/w1=/b=/margin=/epochs= and label=/score= entries.
Result: `{name, op, status, key, value, items, total, count, changed, examples, models}`. Queryable with
`agentts support-vector list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/id/label/x/y, duplicate id, bad epochs, train over one label, non-separable examples, classify before train,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `SupportVectorRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-support-vector.ts`,
section `support-vector`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.208 adaboost trap (PM sequence 2026-12-23v slice 3)

**What.** `adaboost({name?, op, id?, label?, x?, y?, rounds?})`
durable named add-example/train/classify/status, deterministic weighted-stump boosting with exact alphas/weights so an agent turns weak heuristics into a strong classifier, classify-before-train / duplicate id / perfect-or-random stump refused named per name
per run, host-owned and journaled
(`adaboost-example-added` / `adaboost-trained` / `adaboost-classified` / `adaboost-status`;
a SIGKILL replay returns the stored result exactly
once). Add-example records one labelled point (label 1 or -1, at most 64 examples, duplicate ids refused); train takes rounds (1..50) and each round picks the decision stump (x or y feature, threshold at a midpoint of sorted example values, either label on the left; ties to x before y, then smallest threshold, then left label 1) with smallest weighted error under the current example weights, refusing named when that error is 0 (perfect stump, alpha would be infinite) or at least 1/2 (random stump, alpha would not be positive); alpha is 0.5*ln((1-err)/err) exact to 6 decimal places, example weights multiply by exp(-alpha*label*prediction) and renormalize. Classify reports the label and the alpha-weighted score sum. Status reports the examples or empty. Examples carry id:label:x:y, model history carries rounds=/stumps= (stump feature<=threshold:left/right@alpha) and label=/score= entries.
Result: `{name, op, status, key, value, items, total, count, changed, examples, models}`. Queryable with
`agentts adaboost list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/id/label/x/y, duplicate id, bad rounds, train over one label, perfect stump, random stump, classify before train,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `AdaboostRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-adaboost.ts`,
section `adaboost`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.209 hidden-markov trap (PM sequence 2026-12-23v slice 4)

**What.** `hiddenMarkov({name?, op, states?, symbols?, start?, trans?, emit?, sequence?})`
durable named configure/decode/status, exact Viterbi decode over bounded states/observations so an agent infers the likeliest hidden regime sequence from noisy signals, reconfigure / decode-before-configure / unknown observation refused named per name
per run, host-owned and journaled
(`hidden-markov-configured` / `hidden-markov-decoded` / `hidden-markov-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records 2..4 hidden states, 1..8 observation symbols, a start distribution, a row-major transition matrix, and a row-major emission matrix (every entry in 0..1, every row summing to 1 within 1e-6; reconfiguring refused); decode takes a sequence of 1..32 symbols and runs exact Viterbi in log space (zero probabilities are -infinity, ties to the smallest state index), reporting the likeliest state path and its log score exact to 6 decimal places, refusing named on an unknown observation or a sequence no path can produce. Status reports the config or empty. Config carries states=/symbols=/start=/trans=/emit= entries with |-joined values, decode history carries path=/score= entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, decodes}`. Queryable with
`agentts hidden-markov list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/states/symbols/start/trans/emit/sequence, reconfigure, decode before configure, unknown observation, impossible sequence,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `HiddenMarkovRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-hidden-markov.ts`,
section `hidden-markov`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.210 q-learning trap (PM sequence 2026-12-23v slice 5)

**What.** `qLearning({name?, op, states?, actions?, alpha?, gamma?, state?, action?, reward?, nextState?})`
durable named configure/update/policy/status, bounded deterministic tabular Q-learning with exact scaled Q values so an agent learns which action pays in each state, update-before-configure / unknown state-action / bad alpha-gamma refused named per name
per run, host-owned and journaled
(`q-learning-configured` / `q-learning-updated` / `q-learning-policy` / `q-learning-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records 1..16 states, 1..8 actions, a learning rate alpha in (0,1], and a discount gamma in [0,1) (reconfiguring refused); update takes state/action/reward/nextState and applies the tabular Q update Q += alpha*(reward + gamma*max Q(nextState,.) - Q) with Q starting at 0 and stored exact to 6 decimal places, refusing named on an unknown state, action, or next state; policy reports, per state in configured order, the best action (ties to the earliest configured action) with its Q value. Status reports the config or empty. Config carries states=/actions=/alpha=/gamma= entries, update history carries q=state|action=value entries (the table is the latest value per pair) and policy= entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, updates}`. Queryable with
`agentts q-learning list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/states/actions/alpha/gamma/state/action/reward/nextState, reconfigure, update before configure, unknown state, unknown action,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `QLearningRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-q-learning.ts`,
section `q-learning`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.211 thompson-sampling trap (PM sequence 2026-12-23v slice 6)

**What.** `thompsonSampling({name?, op, arm?, outcome?, seed?})`
durable named add-arm/record/sample/status, seeded deterministic Beta-posterior sampling so an agent balances explore/exploit with reproducible choices, sample-before-arms / duplicate arm / unknown arm refused named per name
per run, host-owned and journaled
(`thompson-sampling-arm-added` / `thompson-sampling-recorded` / `thompson-sampling-sampled` / `thompson-sampling-status`;
a SIGKILL replay returns the stored result exactly
once). Add-arm registers one arm (at most 16, duplicate arms refused); record takes an arm and an outcome (1 success, 0 failure; unknown arms refused) and updates its Beta posterior from a uniform prior, so alpha=1+successes and beta=1+failures; sample takes a seed (0..2147483647) and draws one exact Beta(alpha,beta) sample per arm in registration order from a seeded 32-bit LCG, using the order-statistic identity for integer parameters (the alpha-th smallest of alpha+beta-1 uniforms), then chooses the arm with the largest sample (ties to the earliest registered) and reports every sample exact to 6 decimal places. Status reports the arms or empty. Arms carry arm:successes:failures, sample history carries chosen=/samples= entries.
Result: `{name, op, status, key, value, items, total, count, changed, arms, samples}`. Queryable with
`agentts thompson-sampling list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/arm/outcome/seed, duplicate arm, unknown arm, sample before arms,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `ThompsonSamplingRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-thompson-sampling.ts`,
section `thompson-sampling`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.212 fourier-transform trap (PM sequence 2026-12-23v slice 7)

**What.** `fourierTransform({name?, op, series?})`
durable named configure/transform/status, exact bounded DFT magnitude/phase (scaled integers) so an agent finds dominant periodicities in a metric series, reconfigure / transform-before-configure / empty series refused named per name
per run, host-owned and journaled
(`fourier-transform-configured` / `fourier-transform-transformed` / `fourier-transform-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records a series of 1..64 finite numbers (empty series and reconfiguring refused); transform computes the exact discrete Fourier transform X_k = sum_n x_n * exp(-2*pi*i*k*n/N) for every bin k and reports magnitude and phase as scaled integers (magnitudeMilli = round(1000*|X_k|), phaseMilliRad = round(1000*atan2(Im,Re)), phase 0 when the magnitude rounds to 0), plus the dominant bin — the largest magnitude excluding the DC bin 0 when N>1, ties to the smallest k. Status reports the config or empty. Config carries a series= entry with |-joined values, transform history carries dominant=/bins= entries (bin bin:magnitudeMilli:phaseMilliRad).
Result: `{name, op, status, key, value, items, total, count, changed, config, transforms}`. Queryable with
`agentts fourier-transform list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/series, empty series, reconfigure, transform before configure,
fields on the wrong op, secret-named name/field,
unknown fields, and direct-trap garbage refuse
named `FourierTransformRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-fourier-transform.ts`,
section `fourier-transform`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).

### 1.213 genetic-algorithm trap (PM sequence 2026-12-23w slice 1)

**What.** `geneticAlgorithm({name?, op, seed?, population?, generations?, weights?})`
durable named configure/evolve/status, seeded deterministic evolution (elite + top-half crossover/mutation, exact fitness) over a bounded weighted-bit objective so an agent searches a combinatorial config space reproducibly instead of random trial, reconfigure / evolve-before-configure / bad population-generations-weights refused named per name
per run, host-owned and journaled
(`genetic-algorithm-configured` / `genetic-algorithm-evolved` / `genetic-algorithm-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records seed (0..2147483647), population (2..32), generations (1..50) and 1..16 integer weights (-100..100; empty weights and reconfiguring refused); evolve runs a seeded LCG (state=(1664525*state+1013904223) mod 2^32) genetic algorithm: random bit genomes, fitness=sum(weights[i]*bit[i]), each generation sorts by fitness desc (genome lex tie-break), keeps the elite, and fills the rest by single-point crossover of two parents drawn from the top half plus per-bit mutation at rate 0.1 — seed 42, population 8, generations 10, weights [3,-2,5,1] gives best genome 1011, fitness 9. Status reports the config or empty. Config carries a seed=/population=/generations=/weights= entry, evolution history carries best=/fitness= entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, evolutions}`. Queryable with
`agentts genetic-algorithm list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `GeneticAlgorithmRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-genetic-algorithm.ts`,
section `genetic-algorithm`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.214 alpha-beta-search trap (PM sequence 2026-12-23w slice 2)

**What.** `alphaBetaSearch({name?, op, depth?, values?})`
durable named configure/search/status, exact minimax with alpha-beta pruning over a bounded binary game tree (value, best first move, leaves visited) so an agent plans against an adversary without expanding pruned branches, reconfigure / search-before-configure / leaves-not-2^depth refused named per name
per run, host-owned and journaled
(`alpha-beta-search-configured` / `alpha-beta-search-searched` / `alpha-beta-search-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records depth (1..6) and exactly 2^depth integer leaf values (empty values and reconfiguring refused); search runs minimax (max at the root, alternating) with alpha-beta pruning left-to-right and reports the root value, the best first move (0=left, 1=right, ties to 0) and leaves actually visited — depth 3, values [3,5,6,9,1,2,0,-1] gives value 5, move 0, visited 5 of 8. Status reports the config or empty. Config carries a depth=/values= entry, search history carries move=/value=/visited= entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, searches}`. Queryable with
`agentts alpha-beta-search list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `AlphaBetaSearchRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-alpha-beta-search.ts`,
section `alpha-beta-search`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.215 autocorrelation trap (PM sequence 2026-12-23w slice 3)

**What.** `autocorrelation({name?, op, series?, maxLag?})`
durable named configure/compute/status, exact normalized autocorrelation per lag (scaled integers) + dominant lag so an agent finds the true repeat period of a metric series, reconfigure / compute-before-configure / constant-series / bad max-lag refused named per name
per run, host-owned and journaled
(`autocorrelation-configured` / `autocorrelation-computed` / `autocorrelation-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records a series of 2..64 finite numbers and maxLag (1..series length-1; empty series, constant series and reconfiguring refused); compute reports normalized autocorrelation r_k = sum((x_t-mean)(x_{t+k}-mean)) / sum((x-mean)^2) per lag 1..maxLag as scaled integers round(1000*r_k), plus the dominant lag (largest r_k, ties smallest) — series [1,0,1,0,1,0], maxLag 3 gives lags 1:-833, 2:667, 3:-500, dominant 2. Status reports the config or empty. Config carries a maxLag=/series= entry, computation history carries dominant=/lags= entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts autocorrelation list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `AutocorrelationRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-autocorrelation.ts`,
section `autocorrelation`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.216 ridge-regression trap (PM sequence 2026-12-23w slice 4)

**What.** `ridgeRegression({name?, op, id?, x?, y?, lambda?})`
durable named add-example/train/predict/status, closed-form L2-regularized linear fit (exact scaled slope/intercept) so an agent gets a stable predictor from few noisy points instead of an overfit line, predict-before-train / duplicate id / singular-or-bad-lambda refused named per name
per run, host-owned and journaled
(`ridge-regression-example-added` / `ridge-regression-trained` / `ridge-regression-predicted` / `ridge-regression-status`;
a SIGKILL replay returns the stored result exactly
once). Add-example records id/x/y points (duplicate id and add-after-train refused); train solves the ridge normal equations [n,Sx;Sx,Sxx+lambda][intercept;slope]=[Sy;Sxy] in closed form (lambda 0..1000000, at least two examples, singular refused, retrain refused) reporting slope/intercept as scaled integers — points (0,1),(1,3),(2,5), lambda 1 gives slopeMilli 1333, interceptMilli 1667; predict reports round(1000*(intercept+slope*x)) (x=3 gives 5667; predict before train refused). Status reports the examples or empty. Examples carry id:x:y entries, model history carries lambda=/slope=/intercept= and x=/predictionMilli= entries.
Result: `{name, op, status, key, value, items, total, count, changed, examples, models}`. Queryable with
`agentts ridge-regression list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `RidgeRegressionRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-ridge-regression.ts`,
section `ridge-regression`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.217 set-cover trap (PM sequence 2026-12-23w slice 5)

**What.** `setCover({name?, op, id?, elements?, universe?})`
durable named add-set/cover/status, exact minimum set cover (bounded subsets, lex tie-break) so an agent picks the fewest tools/capabilities covering a requirement set, cover-over-empty / duplicate set / uncoverable refused named per name
per run, host-owned and journaled
(`set-cover-set-added` / `set-cover-covered` / `set-cover-status`;
a SIGKILL replay returns the stored result exactly
once). Add-set records a named set of 1..16 elements (duplicate id refused, at most 16 sets); cover takes a universe of 1..16 elements and finds the exact minimum number of sets covering it by enumerating subsets in increasing size (lexicographic id tie-break; cover over empty, unknown element and uncoverable refused) — sets s1={a,b}, s2={b,c}, s3={c,d}, s4={a,d} over universe {a,b,c,d} gives cover s1,s3, size 2. Status reports the sets or empty. Sets carry id:elements entries, cover history carries universe=/cover= entries.
Result: `{name, op, status, key, value, items, total, count, changed, sets, covers}`. Queryable with
`agentts set-cover list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `SetCoverRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-set-cover.ts`,
section `set-cover`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.218 articulation-points trap (PM sequence 2026-12-23w slice 6)

**What.** `articulationPoints({name?, op, from?, to?})`
durable named add-edge/compute/status, exact DFS lowlink articulation points so an agent finds single points of failure in a dependency graph before relying on it, self-edge / duplicate edge / compute-over-empty refused named per name
per run, host-owned and journaled
(`articulation-points-edge-added` / `articulation-points-computed` / `articulation-points-status`;
a SIGKILL replay returns the stored result exactly
once). Add-edge records an undirected edge between named nodes (self-edge and duplicate edge in either direction refused); compute runs DFS discovery/lowlink over every component and reports the articulation points — nodes whose removal disconnects the graph — sorted, plus the component count: edges a-b, b-c, c-d, c-e give points b,c, components 1 (compute over empty refused). Status reports the edges or empty. Edges carry from|to entries, computation history carries points=/components= entries.
Result: `{name, op, status, key, value, items, total, count, changed, edges, computations}`. Queryable with
`agentts articulation-points list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `ArticulationPointsRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-articulation-points.ts`,
section `articulation-points`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.219 roc-auc trap (PM sequence 2026-12-23w slice 7)

**What.** `rocAuc({name?, op, id?, label?, score?})`
durable named add-example/compute/status, exact Mann-Whitney ROC AUC (ties half, scaled integer) so an agent judges classifier ranking quality instead of raw accuracy, compute-over-empty / single-class / duplicate id / bad label-score refused named per name
per run, host-owned and journaled
(`roc-auc-example-added` / `roc-auc-computed` / `roc-auc-status`;
a SIGKILL replay returns the stored result exactly
once). Add-example records id, binary label (0/1) and score (0..1; duplicate id refused); compute reports the exact Mann-Whitney ROC AUC — P(positive score > negative score) + 0.5*P(tie) — as a scaled integer round(1000*AUC) with positive/negative counts: positives scored 0.9, 0.7 and negatives 0.6, 0.8 give aucMilli 750 (compute over empty and single-class refused). Status reports the examples or empty. Examples carry id:label:score entries, computation history carries aucMilli=/positives=/negatives= entries.
Result: `{name, op, status, key, value, items, total, count, changed, examples, computations}`. Queryable with
`agentts roc-auc list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `RocAucRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-roc-auc.ts`,
section `roc-auc`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.220 cross-validation trap (PM sequence 2026-12-23x slice 1)

**What.** `crossValidation({name?, op, id?, value?, folds?})`
durable named add-example/evaluate/status, exact deterministic k-fold mean squared error (scaled integer, fold = index mod k, train-mean predictor) so an agent estimates generalization honestly instead of trusting training fit, evaluate-over-empty / duplicate id / bad folds refused named per name
per run, host-owned and journaled
(`cross-validation-example-added` / `cross-validation-evaluated` / `cross-validation-status`;
a SIGKILL replay returns the stored result exactly
once). Add-example records id and a finite value (duplicate id refused); evaluate({folds}) splits examples by index mod folds, predicts each fold by the train-fold mean, and reports per-fold MSE plus the mean MSE as scaled integers round(1000*MSE): values 2, 4, 6, 8 with folds 2 give fold MSEs 8000, 8000 and meanMseMilli 8000 (evaluate over empty and bad folds refused). Status reports the examples or empty. Examples carry id:value entries, evaluation history carries meanMseMilli=/folds=/examples= entries.
Result: `{name, op, status, key, value, items, total, count, changed, examples, computations}`. Queryable with
`agentts cross-validation list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `CrossValidationRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-cross-validation.ts`,
section `cross-validation`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.221 confusion-matrix trap (PM sequence 2026-12-23x slice 2)

**What.** `confusionMatrix({name?, op, id?, actual?, predicted?})`
durable named add-example/compute/status, exact TP/FP/TN/FN + precision/recall/F1 (scaled integers) so an agent sees which error class dominates instead of one accuracy number, compute-over-empty / duplicate id / bad label refused named per name
per run, host-owned and journaled
(`confusion-matrix-example-added` / `confusion-matrix-computed` / `confusion-matrix-status`;
a SIGKILL replay returns the stored result exactly
once). Add-example records id, actual label (0/1) and predicted label (0/1; duplicate id refused); compute reports exact TP/FP/TN/FN counts plus precision/recall/F1/accuracy as scaled integers round(1000*x), zero denominators scoring 0: TP=3, FP=1, TN=2, FN=1 gives precisionMilli=recallMilli=f1Milli=750 and accuracyMilli=714 (compute over empty refused). Status reports the examples or empty. Examples carry id:actual:predicted entries, computation history carries tp=/fp=/tn=/fn=/f1Milli= entries.
Result: `{name, op, status, key, value, items, total, count, changed, examples, computations}`. Queryable with
`agentts confusion-matrix list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `ConfusionMatrixRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-confusion-matrix.ts`,
section `confusion-matrix`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.222 boyer-moore-majority trap (PM sequence 2026-12-23x slice 3)

**What.** `boyerMooreMajority({name?, op, votes?})`
durable named configure/compute/status, exact majority vote (candidate + verification count, strict > n/2) so an agent finds consensus among many sampled answers in O(1) memory, reconfigure / compute-before-configure / empty votes refused named per name
per run, host-owned and journaled
(`boyer-moore-majority-configured` / `boyer-moore-majority-computed` / `boyer-moore-majority-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records 1..64 votes (empty votes refused, reconfigure refused); compute runs Boyer-Moore candidate elimination in O(1) memory then a verification count, reporting candidate, count, n and majority=1 only when count is strictly over n/2: votes a,b,a,c,a,b,a give candidate=a count=4 n=7 majority=1, and a,b,c gives candidate=c count=1 majority=0 (compute before configure refused). Status reports the config or empty. Config carries a votes= entry, computation history carries candidate=/count=/n=/majority= entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts boyer-moore-majority list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `BoyerMooreMajorityRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-boyer-moore-majority.ts`,
section `boyer-moore-majority`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.223 max-subarray trap (PM sequence 2026-12-23x slice 4)

**What.** `maxSubarray({name?, op, series?})`
durable named configure/compute/status, exact Kadane maximum subarray (sum + start/end indices, earliest tie-break) so an agent finds the best contiguous window in a metric series, reconfigure / compute-before-configure / empty series refused named per name
per run, host-owned and journaled
(`max-subarray-configured` / `max-subarray-computed` / `max-subarray-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records a series of 1..64 finite numbers (empty series refused, reconfigure refused); compute runs Kadane's algorithm reporting the maximum subarray sum with start/end indices, earliest window winning ties: -2,1,-3,4,-1,2,1,-5,4 gives sum=6 start=3 end=6 (compute before configure refused). Status reports the config or empty. Config carries a series= entry, computation history carries sum=/start=/end= entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts max-subarray list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `MaxSubarrayRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-max-subarray.ts`,
section `max-subarray`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.224 manacher-palindrome trap (PM sequence 2026-12-23x slice 5)

**What.** `manacherPalindrome({name?, op, text?})`
durable named configure/compute/status, exact longest palindromic substring (Manacher radii, earliest tie-break) so an agent finds mirrored structure in text/sequences in linear time, reconfigure / compute-before-configure / empty text refused named per name
per run, host-owned and journaled
(`manacher-palindrome-configured` / `manacher-palindrome-computed` / `manacher-palindrome-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records text of 1..128 chars [A-Za-z0-9_-] (empty text refused, reconfigure refused); compute runs Manacher's linear-time radii scan reporting the longest palindromic substring with start/end/length, earliest span winning ties: babad gives palindrome=bab start=0 end=2 length=3 (compute before configure refused). Status reports the config or empty. Config carries a text= entry, computation history carries palindrome=/start=/end=/length= entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts manacher-palindrome list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `ManacherPalindromeRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-manacher-palindrome.ts`,
section `manacher-palindrome`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.225 range-minimum-query trap (PM sequence 2026-12-23x slice 6)

**What.** `rangeMinimumQuery({name?, op, series?, lo?, hi?})`
durable named configure/query/status, exact sparse-table RMQ (value + earliest index) so an agent answers many window-minimum queries over a metric series in O(1), reconfigure / query-before-configure / bad range refused named per name
per run, host-owned and journaled
(`range-minimum-query-configured` / `range-minimum-query-queried` / `range-minimum-query-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records a series of 1..64 finite numbers (empty series refused, reconfigure refused); query({lo, hi}) answers the inclusive window minimum from a sparse table in O(1), reporting value plus earliest index: series 5,2,8,1,9,3 query 0..5 gives min=1 index=3 and query 1..2 gives min=2 index=1 (query before configure and bad range refused). Status reports the config or empty. Config carries a series= entry, query history carries min=/index=/lo=/hi= entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts range-minimum-query list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `RangeMinimumQueryRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-range-minimum-query.ts`,
section `range-minimum-query`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.226 linear-programming trap (PM sequence 2026-12-23x slice 7)

**What.** `linearProgramming({name?, op, cx?, cy?, constraints?})`
durable named configure/solve/status, exact bounded 2-variable LP optimum over constraint vertices (scaled integers, infeasible/unbounded refused named) so an agent allocates two scarce resources optimally instead of guessing, reconfigure / solve-before-configure / bad constraint refused named per name
per run, host-owned and journaled
(`linear-programming-configured` / `linear-programming-solved` / `linear-programming-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records objective coefficients cx, cy and 1..16 constraints as "a,b,c" strings meaning a*x+b*y<=c with x,y>=0 (bad constraint refused, reconfigure refused); solve enumerates constraint/axis vertices, refuses infeasible or unbounded programs named, and reports the optimum as scaled integers round(1000*x): maximize 3x+2y subject to x+y<=4, 2x+y<=5 gives objectiveMilli=9000 xMilli=1000 yMilli=3000 (solve before configure refused). Status reports the config or empty. Config carries a cx=/cy=/constraints= entry, solution history carries objectiveMilli=/xMilli=/yMilli= entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts linear-programming list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `LinearProgrammingRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-linear-programming.ts`,
section `linear-programming`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.227 binary-heap trap (PM sequence 2026-12-23y slice 1)

**What.** `binaryHeap({name?, op, values?})`
durable named configure/extract/status, exact min-heap extraction order (value + earliest-index tie-break, heap invariant journaled) so an agent drains a priority frontier deterministically instead of re-sorting, reconfigure / extract-before-configure / empty heap refused named per name
per run, host-owned and journaled
(`binary-heap-configured` / `binary-heap-extracted` / `binary-heap-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records 1..64 integer values and builds a min-heap by sift-up insertion, comparing (value, original index) so ties extract earliest first (bad values refused, reconfigure refused); extract removes the minimum and sifts the last entry down: values [7,3,9,3,1,8] heap to 1@4,3@1,8@5,7@0,3@3,9@2 and extract gives value=1 index=4 remaining=5 (extract before configure and empty heap refused). Status reports the heap entries or empty. Config carries a heap= entry of value@index entries in heap order, extraction history carries extracted=/remaining= entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts binary-heap list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `BinaryHeapRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-binary-heap.ts`,
section `binary-heap`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.228 skip-list trap (PM sequence 2026-12-23y slice 2)

**What.** `skipList({name?, op, keys?, key?})`
durable named configure/search/status, exact deterministic-level skip-list search (found value or named absent, levels derived from key hash) so an agent gets ordered lookup with predictable structure instead of linear scans, reconfigure / search-before-configure / duplicate key refused named per name
per run, host-owned and journaled
(`skip-list-configured` / `skip-list-searched` / `skip-list-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records 1..64 unique integer keys, stored sorted, each with a deterministic level 1..4 derived from the key hash (level = 1 + trailing zero bits of (key*2654435761)>>>0, capped at 4; duplicate key and bad keys refused, reconfigure refused); search reports found with the key level or named absent: keys [10,20,30,40,50,60,70,80] give levels 10:2,20:3,30:2,40:4,50:2,60:3,70:2,80:4, search 40 is found at level 4 and search 45 is absent (search before configure refused). Status reports the level entries or empty. Config carries keys= and levels= entries, search history carries key=/found=/level= entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts skip-list list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `SkipListRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-skip-list.ts`,
section `skip-list`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.229 treap trap (PM sequence 2026-12-23y slice 3)

**What.** `treap({name?, op, keys?, key?})`
durable named configure/search/status, exact deterministic-priority treap (BST order + heap priority, inorder exact) so an agent keeps an ordered set balanced without a database, reconfigure / search-before-configure / duplicate key refused named per name
per run, host-owned and journaled
(`treap-configured` / `treap-searched` / `treap-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records 1..64 unique integer keys inserted in the given order into a treap whose priority is deterministic, ((key*2654435761)>>>0)%1000, smaller priority higher, rotations restoring heap order (duplicate key and bad keys refused, reconfigure refused); search reports found with the node depth or named absent: keys [50,30,70,20,40,60,80] give root 50 and inorder 20,30,40,50,60,70,80, search 40 is found at depth 1 and search 45 is absent (search before configure refused). Status reports the inorder keys or empty. Config carries keys=/inorder=/root= entries, search history carries key=/found=/depth= entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts treap list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `TreapRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-treap.ts`,
section `treap`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.230 binary-lifting-lca trap (PM sequence 2026-12-23y slice 4)

**What.** `binaryLiftingLca({name?, op, parents?, a?, b?})`
durable named configure/query/status, exact lowest-common-ancestor via binary lifting (depth + ancestor table) so an agent answers hierarchy/lineage questions in log time instead of walking parents, reconfigure / query-before-configure / unknown node refused named per name
per run, host-owned and journaled
(`binary-lifting-lca-configured` / `binary-lifting-lca-queried` / `binary-lifting-lca-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records 1..64 "node:parent" strings with exactly one "node:-" root, known parents and no cycles, computing each node depth (bad parents refused, reconfigure refused); query builds the binary-lifting ancestor table (up[k][v] = 2^k-th ancestor) and lifts both nodes to their lowest common ancestor: parents a:-,b:a,c:a,d:b,e:b,f:c give depths a:0,b:1,c:1,d:2,e:2,f:2 and query d,f gives lca=a depth=0 (query before configure and unknown node refused). Status reports the depth entries or empty. Config carries parents= and depths= entries, query history carries a=/b=/lca=/depth= entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts binary-lifting-lca list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `BinaryLiftingLcaRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-binary-lifting-lca.ts`,
section `binary-lifting-lca`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.231 eulerian-path trap (PM sequence 2026-12-23y slice 5)

**What.** `eulerianPath({name?, op, edges?})`
durable named configure/compute/status, exact Eulerian trail (Hierholzer, deterministic edge order, disconnected/odd-degree refused named) so an agent routes one pass over every edge instead of backtracking blindly, reconfigure / compute-before-configure / no-trail refused named per name
per run, host-owned and journaled
(`eulerian-path-configured` / `eulerian-path-computed` / `eulerian-path-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records 1..64 undirected edges as "a-b" strings (bad edge refused, reconfigure refused); compute runs Hierholzer with adjacency in sorted order starting at the smallest odd-degree node (or smallest node for a circuit), refusing named when the odd-degree count is not 0 or 2 or the edges are disconnected: edges a-b,b-c,c-d,d-a,a-c give the trail a,b,c,a,d,c covering all 5 edges (compute before configure refused). Status reports the edges or empty. Config carries an edges= entry, trail history carries a trail= entry.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts eulerian-path list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `EulerianPathRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-eulerian-path.ts`,
section `eulerian-path`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.232 bridges trap (PM sequence 2026-12-23y slice 6)

**What.** `bridges({name?, op, edges?})`
durable named configure/compute/status, exact bridge edges via DFS lowlink (sorted edge list) so an agent finds single points of failure in a dependency graph before cutting them, reconfigure / compute-before-configure / self-loop refused named per name
per run, host-owned and journaled
(`bridges-configured` / `bridges-computed` / `bridges-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records 1..64 undirected edges as "a-b" strings, normalized and unique (self-loop, duplicate edge and bad edge refused, reconfigure refused); compute runs DFS lowlink over sorted adjacency and reports the sorted bridge edges whose removal disconnects the graph: edges a-b,b-c,c-a,c-d,d-e give bridges c-d,d-e (compute before configure refused). Status reports the edges or empty. Config carries an edges= entry, bridge history carries a bridges= entry.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts bridges list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `BridgesRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-bridges.ts`,
section `bridges`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.233 chinese-remainder trap (PM sequence 2026-12-23y slice 7)

**What.** `chineseRemainder({name?, op, residues?, moduli?})`
durable named configure/solve/status, exact CRT solution (smallest non-negative x + combined modulus, non-coprime moduli refused named) so an agent reconciles periodic schedules/congruences instead of brute force, reconfigure / solve-before-configure / bad modulus refused named per name
per run, host-owned and journaled
(`chinese-remainder-configured` / `chinese-remainder-solved` / `chinese-remainder-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records 1..6 congruences as equal-length residues/moduli arrays, residues normalized into [0, modulus) (bad modulus and length mismatch refused, reconfigure refused); solve checks pairwise coprime moduli (non-coprime refused named) and combines them by the Chinese remainder theorem into the smallest non-negative x with the combined modulus: x = 2 (mod 3), 3 (mod 5), 2 (mod 7) gives x=23 modulus=105 (solve before configure refused). Status reports the congruences or empty. Config carries residues= and moduli= entries, solution history carries x=/modulus= entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts chinese-remainder list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `ChineseRemainderRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-chinese-remainder.ts`,
section `chinese-remainder`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.234 miller-rabin trap (PM sequence 2026-12-23z slice 1)

**What.** `millerRabin({name?, op, candidates?})`
durable named configure/compute/status, exact deterministic primality verdicts for configured candidates (strong pseudoprimes 561/2047 caught composite, primes named) so an agent validates prime parameters instead of trusting probable-prime guesses, reconfigure / compute-before-configure / bad candidate refused named per name
per run, host-owned and journaled
(`miller-rabin-configured` / `miller-rabin-computed` / `miller-rabin-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records 1..8 candidates (integers 0..2000000000; bad candidate and reconfigure refused); compute runs deterministic Miller-Rabin (bases 2/7/61, exact below 2^32) over each candidate: 561 and 2047 are composite (Carmichael / strong pseudoprime caught), 97 and 7919 are prime, primes=2 (compute before configure refused). Status reports the candidates or empty. Config carries a candidates= entry, computation history carries primes=/tested= entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts miller-rabin list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `MillerRabinRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-miller-rabin.ts`,
section `miller-rabin`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.235 extended-euclid trap (PM sequence 2026-12-23z slice 2)

**What.** `extendedEuclid({name?, op, a?, b?})`
durable named configure/solve/status, exact gcd + Bezout coefficients (a*x+b*y=gcd identity journaled) so an agent gets modular arithmetic foundations exact, reconfigure / solve-before-configure / zero input refused named per name
per run, host-owned and journaled
(`extended-euclid-configured` / `extended-euclid-solved` / `extended-euclid-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records positive integers a and b (zero input and reconfigure refused); solve runs the extended Euclidean algorithm: a=240, b=46 gives gcd=2 with Bezout coefficients x=-9, y=47, and 240*-9+46*47=2 journaled (solve before configure refused). Status reports the inputs or empty. Config carries a= and b= entries, solution history carries gcd=/x=/y= entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts extended-euclid list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `ExtendedEuclidRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-extended-euclid.ts`,
section `extended-euclid`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.236 modular-inverse trap (PM sequence 2026-12-23z slice 3)

**What.** `modularInverse({name?, op, a?, modulus?})`
durable named configure/solve/status, exact inverse of a mod m when coprime (a*inv mod m = 1 journaled), non-coprime refused named, reconfigure / solve-before-configure refused named per name
per run, host-owned and journaled
(`modular-inverse-configured` / `modular-inverse-solved` / `modular-inverse-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records a and modulus (bad modulus and reconfigure refused); solve checks gcd(a, modulus) = 1 (non-coprime refused named) and returns the exact inverse by extended Euclid: a=17, modulus=3120 gives inv=2753, and 17*2753 mod 3120 = 1 journaled (solve before configure refused). Status reports the inputs or empty. Config carries a= and modulus= entries, solution history carries inv=/a=/modulus= entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts modular-inverse list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `ModularInverseRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-modular-inverse.ts`,
section `modular-inverse`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.237 sieve trap (PM sequence 2026-12-23z slice 4)

**What.** `sieve({name?, op, limit?})`
durable named configure/compute/status, exact prime list/count/sum up to configured limit (Sieve of Eratosthenes) so an agent enumerates primes deterministically, reconfigure / compute-before-configure / bad limit refused named per name
per run, host-owned and journaled
(`sieve-configured` / `sieve-computed` / `sieve-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records a limit (bad limit and reconfigure refused); compute runs the Sieve of Eratosthenes: limit=50 gives the 15 primes 2..47 with sum=328 (compute before configure refused). Status reports the limit or empty. Config carries a limit= entry, computation history carries count=/sum=/limit= entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts sieve list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `SieveRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-sieve.ts`,
section `sieve`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.238 z-algorithm trap (PM sequence 2026-12-23z slice 5)

**What.** `zAlgorithm({name?, op, text?})`
durable named configure/compute/status, exact Z-array for configured text so an agent finds pattern occurrences in linear time, reconfigure / compute-before-configure / empty text refused named per name
per run, host-owned and journaled
(`z-algorithm-configured` / `z-algorithm-computed` / `z-algorithm-status`;
a SIGKILL replay returns the stored result exactly
once). Configure records a text (empty text and reconfigure refused); compute returns the exact Z-array in linear time: text=aabaab gives z=0|1|0|3|1|0 with maxZ=3 (compute before configure refused). Status reports the text or empty. Config carries a text= entry, computation history carries a z= entry.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts z-algorithm list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `ZAlgorithmRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-z-algorithm.ts`,
section `z-algorithm`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.239 avl-tree trap (PM sequence 2026-12-23z slice 6)

**What.** `avlTree({name?, op, keys?, key?})`
durable named configure/search/status, exact balanced BST from inserted keys (rotations, inorder + root/height journaled, search hit/miss exact) so an agent keeps ordered lookup balanced, reconfigure / search-before-configure / duplicate key refused named per name
per run, host-owned and journaled
(`avl-tree-configured` / `avl-tree-searched` / `avl-tree-status`;
a SIGKILL replay returns the stored result exactly
once). Configure inserts 1..16 keys in order into an AVL tree with rotations (duplicate key and reconfigure refused): keys 10,20,30,40,50,25 give root=30, height=3, inorder 10|20|25|30|40|50; search reports found/absent exact (search before configure refused). Status reports the inorder or empty. Config carries keys=/root=/height=/inorder= entries, search history carries search=key:found|absent entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts avl-tree list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `AvlTreeRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-avl-tree.ts`,
section `avl-tree`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.240 cuckoo-hashing trap (PM sequence 2026-12-23z slice 7)

**What.** `cuckooHashing({name?, op, keys?, size?, key?})`
durable named configure/search/status, exact two-table cuckoo placement with bounded eviction chain (placement journaled, search hit/miss exact, cycle/overflow refused named) so an agent gets worst-case O(1) lookup, reconfigure / search-before-configure / duplicate key refused named per name
per run, host-owned and journaled
(`cuckoo-hashing-configured` / `cuckoo-hashing-searched` / `cuckoo-hashing-status`;
a SIGKILL replay returns the stored result exactly
once). Configure places 1..12 keys into two tables of the configured size (h1 = key mod size, h2 = floor(key/size) mod size) with a bounded eviction chain (duplicate key, cycle/overflow, and reconfigure refused): keys 10,22,32,15,7 at size=5 give table1=15|-|7|-|-, table2=-|32|10|-|22, evictions=3; search checks both slots, found/absent exact (search before configure refused). Status reports the placement or empty. Config carries keys=/size=/table1=/table2=/evictions= entries, search history carries search=key:found|absent entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts cuckoo-hashing list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `CuckooHashingRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-cuckoo-hashing.ts`,
section `cuckoo-hashing`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.241 shamir-secret-sharing trap (PM sequence 2026-12-24a slice 1)

**What.** `shamirSecretSharing({name?, op, secret?, threshold?, count?, coefficients?, shares?, values?})`
durable named configure/recover/status, exact threshold recovery over a prime field (shares journaled, any k of n recover the secret exactly, k-1 / duplicate / tampered share refused named) so an agent splits credentials without a single point of compromise, reconfigure / recover-before-configure refused named per name
per run, host-owned and journaled
(`shamir-secret-sharing-configured` / `shamir-secret-sharing-recovered` / `shamir-secret-sharing-status`;
a SIGKILL replay returns the stored result exactly
once). Configure splits secret (0..256) over GF(257) with the configured coefficients into count shares at x=1..count (secret 42, threshold 3, coefficients 17/29 give shares 1:88|2:192|3:97|4:60|5:81); recover Lagrange-interpolates any threshold shares at x=0 exactly (below-threshold, duplicate, unknown, and tampered-value shares refused; recover before configure refused). Status reports the shares or empty. Config carries secret=/threshold=/count=/shares= entries, recover history carries recover=shares:secret entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts shamir-secret-sharing list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `ShamirSecretSharingRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-shamir-secret-sharing.ts`,
section `shamir-secret-sharing`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.242 hamming-code trap (PM sequence 2026-12-24a slice 2)

**What.** `hammingCode({name?, op, data?, received?})`
durable named configure/decode/status, exact Hamming(7,4) encode + single-bit error correction (codeword/syndrome journaled, corrected data exact, double-error/bad codeword refused named) so an agent transmits state over noisy channels recoverably, reconfigure / decode-before-configure refused named per name
per run, host-owned and journaled
(`hamming-code-configured` / `hamming-code-decoded` / `hamming-code-status`;
a SIGKILL replay returns the stored result exactly
once). Configure encodes 4 data bits as a Hamming(7,4) codeword (even parity at positions 1/2/4; data 1011 gives codeword 0110011); decode computes the syndrome of a received 7-bit word, corrects a single flipped bit exactly (0110111 has syndrome 5, corrected back to 0110011, data 1011), reports clean on an exact word, and refuses double errors and bad codewords (decode before configure refused). Status reports the codeword or empty. Config carries data=/codeword= entries, decode history carries decode=received:syndrome:data entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts hamming-code list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `HammingCodeRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-hamming-code.ts`,
section `hamming-code`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.243 crc32 trap (PM sequence 2026-12-24a slice 3)

**What.** `crc32({name?, op, payload?})`
durable named configure/verify/status, exact CRC-32 (IEEE) checksum of configured payload (known test vector pinned, "123456789" -> 0xCBF43926), mismatch/empty payload refused named, so an agent verifies artifact integrity deterministically, reconfigure / verify-before-configure refused named per name
per run, host-owned and journaled
(`crc32-configured` / `crc32-verified` / `crc32-status`;
a SIGKILL replay returns the stored result exactly
once). Configure checksums the payload with CRC-32 IEEE (reflected polynomial 0xEDB88320; "123456789" gives 0xCBF43926 = 3421780262, the standard check value); verify recomputes over a presented payload and refuses a checksum mismatch named (verify before configure refused). Status reports the checksum or empty. Config carries payload=/crc=/bytes= entries, verify history carries verify=payload:crc entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts crc32 list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `Crc32Refusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-crc32.ts`,
section `crc32`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.244 burrows-wheeler trap (PM sequence 2026-12-24a slice 4)

**What.** `burrowsWheeler({name?, op, text?})`
durable named configure/invert/status, exact BWT + inverse round-trip for configured text (transform + primary index journaled, inverse reconstructs original exactly, empty/oversize text refused named) so an agent compresses/indexes logs reversibly, reconfigure / invert-before-configure refused named per name
per run, host-owned and journaled
(`burrows-wheeler-configured` / `burrows-wheeler-inverted` / `burrows-wheeler-status`;
a SIGKILL replay returns the stored result exactly
once). Configure computes the Burrows-Wheeler transform of text (1..32 chars; banana gives transform nnbaaa, primary index 3); invert reconstructs the original from the journaled transform + primary index exactly via LF-mapping and refuses if the reconstruction disagrees (invert before configure refused). Status reports the transform or empty. Config carries text=/transform=/index= entries, invert history carries invert=text entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts burrows-wheeler list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `BurrowsWheelerRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-burrows-wheeler.ts`,
section `burrows-wheeler`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.245 alias-method trap (PM sequence 2026-12-24a slice 5)

**What.** `aliasMethod({name?, op, weights?, seed?, count?})`
durable named configure/draw/status, exact Vose alias table for configured weights (probability/alias tables journaled, seeded draws exact and distribution-faithful, zero/negative weight refused named) so an agent samples weighted choices in O(1) reproducibly, reconfigure / draw-before-configure refused named per name
per run, host-owned and journaled
(`alias-method-configured` / `alias-method-drawn` / `alias-method-status`;
a SIGKILL replay returns the stored result exactly
once). Configure builds the Vose alias table for 2..12 positive weights (weights 1/2/3/4 give prob=0.4|0.8|1|0.8, alias=3|3|2|2); draw takes count seeded draws (LCG 1103515245/12345 mod 2^31, column then coin; seed 42, count 8 gives 2|1|1|3|2|3|2|3) exactly reproducibly (draw before configure refused). Status reports the table or empty. Config carries weights=/prob=/alias= entries, draw history carries draw=seed:draws entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts alias-method list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `AliasMethodRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-alias-method.ts`,
section `alias-method`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.246 space-saving trap (PM sequence 2026-12-24a slice 6)

**What.** `spaceSaving({name?, op, events?, counters?, k?})`
durable named configure/query/status, exact SpaceSaving heavy-hitters over a configured stream with bounded counters (top-k + error bounds journaled, true heavy hitters retained, bad k/stream refused named) so an agent finds dominant events in unbounded streams with bounded memory, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`space-saving-configured` / `space-saving-queried` / `space-saving-status`;
a SIGKILL replay returns the stored result exactly
once). Configure runs SpaceSaving with the configured bounded counter count over the stream (a b a c a b d a b e a c a b with 3 counters retains a:6:0|b:4:0|c:4:3 as item:count:error, evicting the minimum counter, ties to the lexicographically largest name); query returns the exact top-k with error bounds (query before configure refused). Status reports the retained counters or empty. Config carries events=/counters=/heavy= entries, query history carries query=k:items entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts space-saving list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `SpaceSavingRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-space-saving.ts`,
section `space-saving`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.247 rendezvous-hashing trap (PM sequence 2026-12-24a slice 7)

**What.** `rendezvousHashing({name?, op, nodes?, keys?, without?})`
durable named configure/assign/status, exact highest-random-weight node selection for configured keys/nodes (assignments journaled, removing a node remaps only its keys, duplicate node/empty set refused named) so an agent shards work with minimal reshuffle, reconfigure / assign-before-configure refused named per name
per run, host-owned and journaled
(`rendezvous-hashing-configured` / `rendezvous-hashing-assigned` / `rendezvous-hashing-status`;
a SIGKILL replay returns the stored result exactly
once). Configure assigns each key to its highest-random-weight node (FNV-1a 32 of key:node; nodes east/west/north assign alpha:north|beta:east|gamma:north|delta:east|epsilon:north|zeta:west); assign with a removed node recomputes over the survivors and remaps only that node's keys (without west, only zeta moves west->north, the other five assignments exact unchanged; assign before configure refused). Status reports the assignments or empty. Config carries nodes=/keys=/assign= entries, assign history carries assign=without:remapped entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts rendezvous-hashing list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `RendezvousHashingRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-rendezvous-hashing.ts`,
section `rendezvous-hashing`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.248 reed-solomon trap (PM sequence 2026-12-24b slice 1)

**What.** `reedSolomon({name?, op, data?, parity?, shards?})`
durable named configure/recover/status, exact erasure recovery over GF(256) (data+parity shards journaled, any k of n shards recover payload exactly, too-few/corrupt/duplicate shard refused named) so an agent survives shard loss without full replication, reconfigure / recover-before-configure refused named per name
per run, host-owned and journaled
(`reed-solomon-configured` / `reed-solomon-recovered` / `reed-solomon-status`;
a SIGKILL replay returns the stored result exactly
once). Configure encodes data bytes [72,101,108,108,111] with 2 parity shards over GF(256) (poly 0x11d, Vandermonde rows x=1,2) giving shards 0:72|1:101|2:108|3:108|4:111|5:66|6:214; recover from any k=5 shards (0,2,4,5,6) reconstructs 72|101|108|108|111 exactly via Gaussian elimination (too-few/corrupt/duplicate/out-of-range shards refused; recover before configure refused). Status reports the shards or empty. Config carries data=/shards= entries, recover history carries recover=indices:bytes entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts reed-solomon list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `ReedSolomonRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-reed-solomon.ts`,
section `reed-solomon`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.249 arithmetic-coding trap (PM sequence 2026-12-24b slice 2)

**What.** `arithmeticCoding({name?, op, text?, probs?, code?, chars?})`
durable named configure/decode/status, exact arithmetic coding of configured text under configured symbol probabilities (interval/code journaled, decode reconstructs exactly, bad probabilities/empty text refused named) so an agent compresses journal payloads near entropy, reconfigure / decode-before-configure refused named per name
per run, host-owned and journaled
(`arithmetic-coding-configured` / `arithmetic-coding-decoded` / `arithmetic-coding-status`;
a SIGKILL replay returns the stored result exactly
once). Configure encodes banana under weights a=3|b=1|n=2 (total 6, symbols sorted) to the exact rational interval lo=61/108 hi=245/432 with midpoint code=163/288 (BigInt fractions, reduced); decode of 163/288 for 6 chars reconstructs banana exactly (bad probabilities/missing symbol/empty text/bad code refused; decode before configure refused). Status reports the interval or empty. Config carries text=/probs=/interval= entries, decode history carries decode=code:text entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts arithmetic-coding list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `ArithmeticCodingRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-arithmetic-coding.ts`,
section `arithmetic-coding`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.250 b-tree trap (PM sequence 2026-12-24b slice 3)

**What.** `bTree({name?, op, degree?, keys?, probe?, lo?, hi?})`
durable named configure/query/status, exact B-tree (min degree pinned) insert/search/range over configured keys (tree shape journaled, range results exact sorted, duplicate/missing/bad degree refused named) so an agent indexes durable records with bounded fanout, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`b-tree-configured` / `b-tree-queried` / `b-tree-status`;
a SIGKILL replay returns the stored result exactly
once). Configure inserts [10,20,5,6,12,30,7,17] into a min-degree-2 B-tree (CLRS proactive split of full nodes on descent) giving shape 10,20/5,6,7;12,17;30; query probe=12 lo=5 hi=17 finds the probe and returns the exact sorted range 5,6,7,10,12,17 (duplicate/missing key, bad degree, bad range refused; query before configure refused). Status reports the shape or empty. Config carries degree=/keys=/shape= entries, query history carries query=probe:lo-hi:count entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts b-tree list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `BTreeRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-b-tree.ts`,
section `b-tree`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.251 red-black-tree trap (PM sequence 2026-12-24b slice 4)

**What.** `redBlackTree({name?, op, keys?, probe?, lo?, hi?})`
durable named configure/query/status, exact red-black insert with rotations/recoloring (root/colors/black-height journaled, inorder exact, duplicate/missing refused named) so an agent keeps ordered state balanced under churn, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`red-black-tree-configured` / `red-black-tree-queried` / `red-black-tree-status`;
a SIGKILL replay returns the stored result exactly
once). Configure inserts [41,38,31,12,19,8] with CLRS red-black insert (rotations/recoloring, NIL leaves black) giving root=38, inorder 8|12|19|31|38|41, colors 8:R|12:B|19:R|31:B|38:B|41:B, blackHeight=3; query probe=19 lo=12 hi=38 returns the exact sorted range 12,19,31,38 (duplicate/missing key, bad range refused; query before configure refused). Status reports the colors or empty. Config carries keys=/inorder=/colors=/root=/blackHeight= entries, query history carries query=probe:lo-hi:count entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts red-black-tree list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `RedBlackTreeRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-red-black-tree.ts`,
section `red-black-tree`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.252 pairing-heap trap (PM sequence 2026-12-24b slice 5)

**What.** `pairingHeap({name?, op, entries?, decreases?, takes?})`
durable named configure/extract/status, exact pairing-heap meld/insert/extract-min sequence (extraction order journaled, decrease-key exact, extract-empty/duplicate refused named) so an agent schedules by priority with cheap melds, reconfigure / extract-before-configure refused named per name
per run, host-owned and journaled
(`pairing-heap-configured` / `pairing-heap-extracted` / `pairing-heap-status`;
a SIGKILL replay returns the stored result exactly
once). Configure meld-inserts entries a:5|b:3|c:8|d:1|e:3 into a pairing heap (compare priority then insertion order), applies decrease-key e:0 (cut + meld with root), and journals the exact extract-min order e|d|b|a|c (two-pass pairing of root children); extract takes=2 returns e,d leaving 3 (duplicate entry, unknown/not-lower decrease, extract-empty refused; extract before configure refused). Status reports the remaining order or empty. Config carries entries=/decreases=/order= entries, extract history carries extract=takes:names entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts pairing-heap list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `PairingHeapRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-pairing-heap.ts`,
section `pairing-heap`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.253 suffix-automaton trap (PM sequence 2026-12-24b slice 6)

**What.** `suffixAutomaton({name?, op, text?, pattern?})`
durable named configure/query/status, exact SAM built from configured text (state/transition counts journaled, substring + occurrence queries exact, empty text/pattern refused named) so an agent answers substring questions over logs in linear time, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`suffix-automaton-configured` / `suffix-automaton-queried` / `suffix-automaton-status`;
a SIGKILL replay returns the stored result exactly
once). Configure builds the suffix automaton of banana: states=10, transitions=11 (0-a>5|0-b>1|0-n>7|1-a>2|2-n>3|3-a>4|4-n>6|5-n>7|6-a>8|7-a>9|9-n>6), substrings=15 distinct; query pattern=ana walks transitions and reports occ=2 endpos occurrences exact (empty text/pattern refused; query before configure refused). Status reports the transitions or empty. Config carries text=/states=/transitions=/substrings= entries, query history carries query=pattern:occ entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts suffix-automaton list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `SuffixAutomatonRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-suffix-automaton.ts`,
section `suffix-automaton`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.254 wavelet-tree trap (PM sequence 2026-12-24b slice 7)

**What.** `waveletTree({name?, op, values?, lo?, hi?, k?, target?})`
durable named configure/query/status, exact wavelet tree over configured sequence (levels journaled, kth-in-range + count-in-range exact, bad range/k refused named) so an agent answers order statistics over event streams fast, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`wavelet-tree-configured` / `wavelet-tree-queried` / `wavelet-tree-status`;
a SIGKILL replay returns the stored result exactly
once). Configure builds the wavelet tree of [5,2,8,2,9,1,5,3] over value range 1..9 (mid-split bitvectors, 0=left) journaling levels 00101000/100010;11/0001;11;01/110; query lo=1 hi=6 k=3 target=2 descends the tree for the exact kth smallest 2 and counts target occurrences 2 in range (bad range/k, empty values refused; query before configure refused). Status reports the levels or empty. Config carries values=/levels= entries, query history carries query=lo-hi:k:kth:count entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts wavelet-tree list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `WaveletTreeRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-wavelet-tree.ts`,
section `wavelet-tree`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.255 fibonacci-heap trap (PM sequence 2026-12-24c slice 1)

**What.** `fibonacciHeap({name?, op, entries?, decreases?, takes?})`
durable named configure/extract/status, exact Fibonacci heap over configured entries (roots/root journaled, decrease-key + extract-min sequence exact, duplicate/bad decrease/extract-too-many refused named) so an agent reprioritizes queued work with cheap decrease-key, reconfigure / extract-before-configure refused named per name
per run, host-owned and journaled
(`fibonacci-heap-configured` / `fibonacci-heap-extracted` / `fibonacci-heap-status`;
a SIGKILL replay returns the stored result exactly
once). Configure inserts entries a:10 b:3 c:7 d:1 e:8 f:4 g:9 h:2 as lazy roots journaling root=d:1; extract decreases a to 0 (decrease-key cut) then extract-min with consolidation takes a:0, d:1, h:2 leaving root b:3 (duplicate entry, bad decrease, extract too many refused; extract before configure refused). Status reports the roots or empty. Config carries entries=/roots=/root= entries, extract history carries extract=label:pri|...:root=label:pri entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts fibonacci-heap list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `FibonacciHeapRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-fibonacci-heap.ts`,
section `fibonacci-heap`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.256 splay-tree trap (PM sequence 2026-12-24c slice 2)

**What.** `splayTree({name?, op, keys?, target?})`
durable named configure/query/status, exact splay tree over configured keys (root/preorder/inorder journaled, access splays target to root exact, duplicate/missing refused named) so an agent keeps hot keys at the root of ordered state, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`splay-tree-configured` / `splay-tree-queried` / `splay-tree-status`;
a SIGKILL replay returns the stored result exactly
once). Configure splay-inserts keys [8,3,10,1,6,14,4,7,13] journaling root=13 preorder 13|7|4|3|1|6|10|8|14 inorder sorted; query target=6 splays it to the root in 3 rotations, preorder 6|4|3|1|13|7|10|8|14 (duplicate key, missing target refused; query before configure refused). Status reports the preorder or empty. Config carries keys=/root=/inorder=/preorder= entries, query history carries access=target:root=target:rotations=N:preorder=... entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts splay-tree list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `SplayTreeRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-splay-tree.ts`,
section `splay-tree`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.257 kd-tree trap (PM sequence 2026-12-24c slice 3)

**What.** `kdTree({name?, op, points?, x?, y?})`
durable named configure/query/status, exact kd-tree over configured points (root/preorder journaled, nearest-neighbor + visited count exact, duplicate/bad point refused named) so an agent finds the nearest site/tool/resource in space fast, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`kd-tree-configured` / `kd-tree-queried` / `kd-tree-status`;
a SIGKILL replay returns the stored result exactly
once). Configure builds the kd-tree of points a:2,3 b:5,4 c:9,6 d:4,7 e:8,1 f:7,2 g:1,5 (median split, alternating axes) journaling root=b@5,4 preorder b@5,4|g@1,5|a@2,3|d@4,7|f@7,2|e@8,1|c@9,6; query x=6 y=5 branch-and-bound finds nearest b@5,4 at dist2=2 visiting 6 nodes (duplicate label/point, bad point refused; query before configure refused). Status reports the preorder or empty. Config carries points=/root=/preorder= entries, query history carries query=x,y:label@x,y:dist2:visited=N entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts kd-tree list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `KdTreeRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-kd-tree.ts`,
section `kd-tree`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.258 byte-pair-encoding trap (PM sequence 2026-12-24c slice 4)

**What.** `bytePairEncoding({name?, op, text?, merges?, word?})`
durable named configure/encode/status, exact BPE merges learned from configured text (merges/vocab journaled, encode exact tokens, empty text/bad merges/unknown char refused named) so an agent budgets tokens with the real tokenizer merges, reconfigure / encode-before-configure refused named per name
per run, host-owned and journaled
(`byte-pair-encoding-configured` / `byte-pair-encoding-encoded` / `byte-pair-encoding-status`;
a SIGKILL replay returns the stored result exactly
once). Configure learns 3 BPE merges from aaabdaaabac (most-frequent pair, lexicographic tie-break) journaling merges a+a|a+b|aa+ab, vocab a|aa|aaab|ab|b|c|d, corpus tokens aaab|d|aaab|a|c; encode word=aaabac applies merges in order giving tokens aaab,a,c (empty text, bad merges, unknown char refused; encode before configure refused). Status reports the merges or empty. Config carries text=/merges=/vocab=/tokens= entries, encode history carries encode=word:token|... entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts byte-pair-encoding list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `BytePairEncodingRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-byte-pair-encoding.ts`,
section `byte-pair-encoding`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.259 fm-index trap (PM sequence 2026-12-24c slice 5)

**What.** `fmIndex({name?, op, text?, pattern?})`
durable named configure/query/status, exact FM-index over configured text (BWT/suffix-array/C-table journaled, backward-search interval + occurrence positions exact, empty text/pattern refused named) so an agent counts and locates log patterns without scanning, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`fm-index-configured` / `fm-index-queried` / `fm-index-status`;
a SIGKILL replay returns the stored result exactly
once). Configure builds the FM-index of banana (sentinel $) journaling bwt=annb$aa, suffix array 6|5|3|1|0|4|2, C-table $:0|a:1|b:4|n:5; query pattern=ana backward-searches to interval 2-4, occ=2 at positions 1|3 exact (empty text/pattern, pattern longer than text refused; query before configure refused). Status reports the BWT/suffix array or empty. Config carries text=/bwt=/sa=/c= entries, query history carries query=pattern:occ:lo-hi:pos|... entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts fm-index list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `FmIndexRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-fm-index.ts`,
section `fm-index`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.260 geohash trap (PM sequence 2026-12-24c slice 6)

**What.** `geohash({name?, op, lat?, lon?, precision?, direction?})`
durable named configure/query/status, exact geohash cell for configured lat/lon/precision (hash/bounds/center journaled, neighbor cell exact, out-of-range lat/lon/precision/bad direction refused named) so an agent buckets locations into shared prefix cells, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`geohash-configured` / `geohash-queried` / `geohash-status`;
a SIGKILL replay returns the stored result exactly
once). Configure encodes lat=42.605 lon=-5.603 at precision 5 journaling hash=ezs42, bounds 42.583008|42.626953|-5.625|-5.581055, center 42.60498|-5.603027; query direction=north shifts by one cell height giving neighbor ezs48 center 42.648926|-5.603027 exact (out-of-range lat/lon/precision, bad direction refused; query before configure refused). Status reports the hash/center or empty. Config carries point=/hash=/bounds=/center= entries, query history carries query=direction:hash entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts geohash list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `GeohashRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-geohash.ts`,
section `geohash`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.261 lamport-clock trap (PM sequence 2026-12-24c slice 7)

**What.** `lamportClock({name?, op, nodes?, events?})`
durable named configure/query/status, exact Lamport clocks over configured nodes/events (per-node clocks + event history journaled, receive-without-send/unknown node refused named) so an agent orders distributed events causally without wall clocks, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`lamport-clock-configured` / `lamport-clock-queried` / `lamport-clock-status`;
a SIGKILL replay returns the stored result exactly
once). Configure nodes a|b|c journaling clocks a:0|b:0|c:0; query events local:a, send:a>b:m1, local:b, receive:b:m1, send:b>c:m2, receive:c:m2, local:c, send:c>a:m3, receive:a:m3 tick local/send and max+1 on receive giving clocks a:8|b:4|c:7, messages m1:a>b:2|m2:b>c:4|m3:c>a:7 exact (receive-without-send, unknown node, duplicate message refused; query before configure refused). Status reports the clocks/messages or empty. Config carries nodes=/clocks=/messages= entries, query history carries query=event:clock entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts lamport-clock list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `LamportClockRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-lamport-clock.ts`,
section `lamport-clock`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).




### 1.262 interval-tree trap (PM sequence 2026-12-24d slice 1)

**What.** `intervalTree({name?, op, intervals?, point?})`
durable named configure/query/status, exact interval tree over configured intervals (root/preorder max-end journaled, point query hits + visited exact, duplicate/bad interval/bad point refused named) so an agent finds overlapping reservations/windows without scanning every interval, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`interval-tree-configured` / `interval-tree-queried` / `interval-tree-status`;
a SIGKILL replay returns the stored result exactly
once). Configure intervals a:1:5,b:3:8,c:6:10,d:9:14,e:12:16,f:2:4 journaling order a|f|b|c|d|e, root c:16, preorder c:16|f:8|a:5|b:8|e:16|d:14 (name:subtree-max-end); query point 7 hits b:3:8|c:6:10 visiting c|f|b|e|d exact (duplicate interval, bad interval, bad point refused; query before configure refused). Status reports the root/preorder or empty. Config carries intervals=/order=/root=/preorder= entries, query history carries query=point:hit-names entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts interval-tree list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `IntervalTreeRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-interval-tree.ts`,
section `interval-tree`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.263 radix-tree trap (PM sequence 2026-12-24d slice 2)

**What.** `radixTree({name?, op, keys?, prefix?})`
durable named configure/query/status, exact compressed radix tree over configured keys (edges journaled, prefix matches exact, duplicate/bad key/unknown prefix refused named) so an agent routes by key prefix with compressed edges, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`radix-tree-configured` / `radix-tree-queried` / `radix-tree-status`;
a SIGKILL replay returns the stored result exactly
once). Configure keys apple,app,application,apply,banana,band,can,cane journaling sorted keys and compressed edges app*|appl|apple*|application*|apply*|ban|banana*|band*|can*|cane* (* = terminal); query prefix appl matches apple|application|apply exact (duplicate key, bad key, unknown prefix refused; query before configure refused). Status reports the edges or empty. Config carries keys=/edges= entries, query history carries query=prefix:count entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts radix-tree list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `RadixTreeRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-radix-tree.ts`,
section `radix-tree`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.264 cartesian-tree trap (PM sequence 2026-12-24d slice 3)

**What.** `cartesianTree({name?, op, values?, target?})`
durable named configure/query/status, exact min-heap cartesian tree over configured values (root/preorder/inorder journaled, target path/depth exact, duplicate/bad values/unknown target refused named) so an agent gets RMQ structure from a series in one pass, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`cartesian-tree-configured` / `cartesian-tree-queried` / `cartesian-tree-status`;
a SIGKILL replay returns the stored result exactly
once). Configure values 5|2|8|1|9|3|7 journaling root 1, preorder 1|2|5|8|3|9|7, inorder 5|2|8|1|9|3|7 (min-heap by value, inorder = the series); query target 9 gives path 1|3|9 at depth 2 exact (duplicate values, bad values, unknown target refused; query before configure refused). Status reports the preorder/inorder or empty. Config carries values=/root=/preorder=/inorder= entries, query history carries query=target:depth entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts cartesian-tree list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `CartesianTreeRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-cartesian-tree.ts`,
section `cartesian-tree`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.265 binomial-heap trap (PM sequence 2026-12-24d slice 4)

**What.** `binomialHeap({name?, op, entries?, takes?})`
durable named configure/query/status, exact binomial heap over configured entries (sorted/roots/orders journaled, extract-min sequence + remaining forest exact, duplicate/bad entry/takes-too-many refused named) so an agent merges priority queues by linking equal-order trees, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`binomial-heap-configured` / `binomial-heap-queried` / `binomial-heap-status`;
a SIGKILL replay returns the stored result exactly
once). Configure entries a:5,b:2,c:8,d:1,e:9,f:3,g:7,h:4 journaling sorted d:1|b:2|f:3|h:4|a:5|g:7|c:8|e:9, root d:1, forest orders 3; query takes 3 extracts d:1|b:2|f:3 leaving h:4|a:5|g:7|c:8|e:9 with orders 0|2 and root h:4 exact (duplicate entry, bad entry, takes-too-many refused; query before configure refused). Status reports the sorted/orders or empty. Config carries entries=/sorted=/roots=/orders= entries, query history carries query=takesN:extracted-names entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts binomial-heap list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `BinomialHeapRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-binomial-heap.ts`,
section `binomial-heap`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.266 quotient-filter trap (PM sequence 2026-12-24d slice 5)

**What.** `quotientFilter({name?, op, items?, probe?})`
durable named configure/query/status, exact quotient filter over configured items (quotient:remainder slots journaled, probe present/absent exact, duplicate/bad item/probe refused named) so an agent tests set membership in bounded slots before expensive lookups, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`quotient-filter-configured` / `quotient-filter-queried` / `quotient-filter-status`;
a SIGKILL replay returns the stored result exactly
once). Configure items alpha,beta,gamma,delta,epsilon,zeta in 16 slots journaling quotient:remainder slots 0:10|1:13|2:1|10:11|11:15|12:7 (FNV-1a fingerprint mod 256, quotient = high nibble, remainder = low nibble); query probe beta is present at slot 12:7 exact (duplicate item, bad item, bad probe refused; query before configure refused). Status reports the slots or empty. Config carries items=/slots=/capacity= entries, query history carries query=probe:result:quotient:remainder entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts quotient-filter list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `QuotientFilterRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-quotient-filter.ts`,
section `quotient-filter`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.267 rope trap (PM sequence 2026-12-24d slice 6)

**What.** `rope({name?, op, chunks?, start?, end?})`
durable named configure/query/status, exact balanced rope over configured chunks (lengths/root weight journaled, range substring + leaves touched exact, bad chunk/bad range refused named) so an agent edits long documents by chunk without copying the whole text, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`rope-configured` / `rope-queried` / `rope-status`;
a SIGKILL replay returns the stored result exactly
once). Configure chunks the /quick /brown /fox /jumps (trailing spaces kept) journaling lengths 4|6|6|4|5, total length 25, root weight 10 (balanced rope, weight = left-subtree length); query range 4:15 gives substring quick brown touching 2 leaves exact (bad chunk, bad range, range out of bounds refused; query before configure refused). Status reports the lengths/weight or empty. Config carries chunks=/lengths=/length=/weight= entries, query history carries query=start:end:substring entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts rope list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `RopeRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-rope.ts`,
section `rope`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.268 delta-encoding trap (PM sequence 2026-12-24d slice 7)

**What.** `deltaEncoding({name?, op, values?, index?})`
durable named configure/query/status, exact delta + zigzag-varint encoding of configured values (deltas/bytes journaled, prefix reconstruction exact, bad values/bad index refused named) so an agent stores metric series compactly and rebuilds any prefix, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`delta-encoding-configured` / `delta-encoding-queried` / `delta-encoding-status`;
a SIGKILL replay returns the stored result exactly
once). Configure values 100|102|105|103|110|108|115 journaling deltas 100|2|3|-2|7|-2|7 and zigzag-varint bytes c801|04|06|03|0e|03|0e (8 bytes total); query index 4 reconstructs 110 from the delta prefix exact (bad values, bad index refused; query before configure refused). Status reports the deltas/bytes or empty. Config carries values=/deltas=/bytes= entries, query history carries query=index:reconstructed entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts delta-encoding list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `DeltaEncodingRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-delta-encoding.ts`,
section `delta-encoding`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.269 run-length-encoding trap (PM sequence 2026-12-24e slice 1)

**What.** `runLengthEncoding({name?, op, text?, index?})`
durable named configure/query/status, exact run-length encoding of configured text (runs/encoded journaled, run span exact, bad text/bad index refused named) so an agent compresses repetitive logs and locates any run, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`run-length-encoding-configured` / `run-length-encoding-queried` / `run-length-encoding-status`;
a SIGKILL replay returns the stored result exactly
once). Configure text aaabbbbcddddd journaling runs a3|b4|c1|d5 and encoded a3b4c1d5 (8 chars); query index 1 returns run b:4 spanning 3-7 exact (bad text, bad index refused; query before configure refused). Status reports the runs/encoded or empty. Config carries text=/runs=/encoded= entries, query history carries query=index:char:count entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts run-length-encoding list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `RunLengthEncodingRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-run-length-encoding.ts`,
section `run-length-encoding`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.270 lzw-compression trap (PM sequence 2026-12-24e slice 2)

**What.** `lzwCompression({name?, op, text?, index?})`
durable named configure/query/status, exact LZW compression of configured text (codes/dictionary journaled, code entry exact, bad text/bad index refused named) so an agent compresses repeated substrings into dictionary codes, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`lzw-compression-configured` / `lzw-compression-queried` / `lzw-compression-status`;
a SIGKILL replay returns the stored result exactly
once). Configure text ababcbabab journaling codes 0|1|3|2|4|7 and dictionary a|b|c|ab|ba|abc|cb|bab; query index 4 returns code 4 entry ba exact (bad text, bad index refused; query before configure refused). Status reports the codes/dictionary or empty. Config carries text=/codes=/dict= entries, query history carries query=index:code:entry entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts lzw-compression list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `LzwCompressionRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-lzw-compression.ts`,
section `lzw-compression`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.271 b-plus-tree trap (PM sequence 2026-12-24e slice 3)

**What.** `bPlusTree({name?, op, keys?, probe?})`
durable named configure/query/status, exact B+ tree leaves over configured keys (leaves/separators journaled, probe leaf/position exact, duplicate/bad keys/bad probe refused named) so an agent routes key lookups through separators to one leaf, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`b-plus-tree-configured` / `b-plus-tree-queried` / `b-plus-tree-status`;
a SIGKILL replay returns the stored result exactly
once). Configure keys 10|20|30|40|50|60|70|80 journaling leaves 10-20-30|40-50-60|70-80 and separators 40|70 (leaf capacity 3); query probe 50 routes to leaf 1 position 1 exact (duplicate/bad keys, bad probe refused; query before configure refused). Status reports the leaves/separators or empty. Config carries keys=/leaves=/separators= entries, query history carries query=probe:leaf:position entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts b-plus-tree list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `BPlusTreeRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-b-plus-tree.ts`,
section `b-plus-tree`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.272 ternary-search-tree trap (PM sequence 2026-12-24e slice 4)

**What.** `ternarySearchTree({name?, op, words?, word?})`
durable named configure/query/status, exact ternary search tree over configured words (nodes journaled, word path/steps exact, duplicate/bad word refused named) so an agent searches a word set with shared prefixes in few comparisons, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`ternary-search-tree-configured` / `ternary-search-tree-queried` / `ternary-search-tree-status`;
a SIGKILL replay returns the stored result exactly
once). Configure words cat|car|card|dog|do journaling nodes c|a|t*|r*|d*|d|o*|g* (8 nodes, * = word end, insertion order); query word card walks path c>a>t>r>d in 5 steps found exact (duplicate/bad words, bad word refused; query before configure refused). Status reports the nodes/words or empty. Config carries words=/nodes= entries, query history carries query=word:found:steps entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts ternary-search-tree list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `TernarySearchTreeRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-ternary-search-tree.ts`,
section `ternary-search-tree`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.273 robin-hood-hashing trap (PM sequence 2026-12-24e slice 5)

**What.** `robinHoodHashing({name?, op, keys?, capacity?, probe?})`
durable named configure/query/status, exact robin-hood hash table over configured keys (slots/distances journaled, probe slot/probes exact, duplicate/bad keys/bad capacity/bad probe refused named) so an agent keeps hash lookups short by stealing from the rich, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`robin-hood-hashing-configured` / `robin-hood-hashing-queried` / `robin-hood-hashing-status`;
a SIGKILL replay returns the stored result exactly
once). Configure keys 10|21|32|15|26|37|5 capacity 11 journaling table 21:1|32:2|-|-|15:0|26:1|37:2|5:2|-|-|10:0 (key:distance, hash key mod capacity) maxDistance 2; query probe 26 found slot 5 in 2 probes exact (duplicate/bad keys, bad capacity, bad probe refused; query before configure refused). Status reports the table/maxDistance or empty. Config carries keys=/capacity=/table= entries, query history carries query=probe:slot:probes entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts robin-hood-hashing list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `RobinHoodHashingRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-robin-hood-hashing.ts`,
section `robin-hood-hashing`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.274 linear-probing trap (PM sequence 2026-12-24e slice 6)

**What.** `linearProbing({name?, op, keys?, capacity?, probe?})`
durable named configure/query/status, exact linear-probing hash table over configured keys (table/insert probes journaled, probe slot/probes exact, duplicate/bad keys/bad capacity/bad probe refused named) so an agent measures clustering before choosing a table size, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`linear-probing-configured` / `linear-probing-queried` / `linear-probing-status`;
a SIGKILL replay returns the stored result exactly
once). Configure keys 12|22|32|42|15|25 capacity 10 journaling table -|-|12|22|32|42|15|25|-|- insert probes 1|2|3|4|2|3 maxCluster 6 (hash key mod capacity); query probe 25 found slot 7 in 3 probes exact (duplicate/bad keys, bad capacity, bad probe refused; query before configure refused). Status reports the table/maxCluster or empty. Config carries keys=/capacity=/table=/insertProbes= entries, query history carries query=probe:slot:probes entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts linear-probing list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `LinearProbingRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-linear-probing.ts`,
section `linear-probing`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.275 persistent-array trap (PM sequence 2026-12-24e slice 7)

**What.** `persistentArray({name?, op, values?, updates?, version?, index?})`
durable named configure/query/status, exact persistent array versions over configured values+updates (snapshots/copies journaled, version/index value exact, bad values/bad updates/bad version/bad index refused named) so an agent reads any historical version without copying the whole array, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`persistent-array-configured` / `persistent-array-queried` / `persistent-array-status`;
a SIGKILL replay returns the stored result exactly
once). Configure values 5|9|2|7|11|3|8|6 updates 2:20|5:30|2:21 journaling 4 version snapshots and copies 12 (4 path nodes copied per update at depth 3); query version 2 index 5 returns 30 exact (bad values, bad updates, bad version, bad index refused; query before configure refused). Status reports the versions/copies or empty. Config carries values=/updates=/versions= entries, query history carries query=version:index:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts persistent-array list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `PersistentArrayRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-persistent-array.ts`,
section `persistent-array`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.276 counting-bloom-filter trap (PM sequence 2026-12-24f slice 1)

**What.** `countingBloomFilter({name?, op, items?, size?, hashes?, item?})`
durable named configure/query/status, exact counting bloom filter over configured items (counters journaled, item count estimate exact, bad items/bad size/bad hashes/bad item refused named) so an agent tracks how often tools/files recur before spending a lookup, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`counting-bloom-filter-configured` / `counting-bloom-filter-queried` / `counting-bloom-filter-status`;
a SIGKILL replay returns the stored result exactly
once). Configure items alpha|beta|alpha|gamma|beta|alpha size 16 hashes 3 journaling counters 0|0|0|0|1|2|2|3|0|0|1|3|3|3|0|0 (sum 18, nonzero 8); query item alpha returns estimate 3 exact at positions 11|12|13 (bad items, bad size, bad hashes, bad item refused; query before configure refused). Status reports the counters/sum or empty. Config carries items=/size=/hashes=/counters= entries, query history carries query=item:estimate entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts counting-bloom-filter list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `CountingBloomFilterRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-counting-bloom-filter.ts`,
section `counting-bloom-filter`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.277 hilbert-curve trap (PM sequence 2026-12-24f slice 2)

**What.** `hilbertCurve({name?, op, order?, x?, y?})`
durable named configure/query/status, exact Hilbert curve over configured order (cells/path journaled, point distance exact, bad order/bad x/bad y refused named) so an agent buckets 2D sites into locality-preserving 1D keys, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`hilbert-curve-configured` / `hilbert-curve-queried` / `hilbert-curve-status`;
a SIGKILL replay returns the stored result exactly
once). Configure order 3 journaling 64 cells and the full traversal path starting 0,0>0,1>1,1>1,0; query point 5,3 returns distance 52 exact (bad order, bad x, bad y refused; query before configure refused). Status reports the cells/path or empty. Config carries order=/cells=/path= entries, query history carries query=x,y:distance entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts hilbert-curve list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `HilbertCurveRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-hilbert-curve.ts`,
section `hilbert-curve`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.278 quad-tree trap (PM sequence 2026-12-24f slice 3)

**What.** `quadTree({name?, op, points?, capacity?, x?, y?})`
durable named configure/query/status, exact quad-tree leaves over configured points (leaves journaled, point leaf/count exact, duplicate/bad points/bad capacity/bad point refused named) so an agent finds which spatial cell holds nearby sites/tools, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`quad-tree-configured` / `quad-tree-queried` / `quad-tree-status`;
a SIGKILL replay returns the stored result exactly
once). Configure points 1:1|2:3|3:2|9:1|10:4|12:12|13:9|4:12 capacity 2 over a 16x16 grid journaling 10 leaves; query point 2,2 returns leaf 2,2,4,4 with count 2 exact (duplicate/bad points, bad capacity, bad point refused; query before configure refused). Status reports the leaves/points or empty. Config carries points=/capacity=/leaves= entries, query history carries query=x,y:leaf:count entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts quad-tree list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `QuadTreeRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-quad-tree.ts`,
section `quad-tree`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.279 piece-table trap (PM sequence 2026-12-24f slice 4)

**What.** `pieceTable({name?, op, original?, edits?, start?, end?})`
durable named configure/query/status, exact piece table over configured original+edits (pieces/document journaled, range substring/pieces touched exact, bad original/bad edits/bad range refused named) so an agent edits long documents without copying the whole text per edit, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`piece-table-configured` / `piece-table-queried` / `piece-table-status`;
a SIGKILL replay returns the stored result exactly
once). Configure original agentts edits insert:5:durable|delete:0:1|insert:12:end journaling 5 pieces (orig:1:4|add:0:7|orig:5:1|add:7:3|orig:6:1) and document gentdurabletends; query range 2:9 returns substring ntdurab touching 2 pieces exact (bad original, bad edits, bad range refused; query before configure refused). Status reports the pieces/document or empty. Config carries original=/edits=/add=/pieces=/document= entries, query history carries query=start:end:substring entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts piece-table list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `PieceTableRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-piece-table.ts`,
section `piece-table`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.280 elias-fano-encoding trap (PM sequence 2026-12-24f slice 5)

**What.** `eliasFanoEncoding({name?, op, values?, index?})`
durable named configure/query/status, exact Elias-Fano encoding of configured sorted values (high/low bits journaled, index value exact, bad values/bad index refused named) so an agent stores sorted id/posting lists compactly and reads any entry, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`elias-fano-encoding-configured` / `elias-fano-encoding-queried` / `elias-fano-encoding-status`;
a SIGKILL replay returns the stored result exactly
once). Configure values 3|7|11|18|25|31|42|50 journaling lowBits 2, high bits 101010010010100010010 and low bits 1111111001111010 (37 bits vs naive 48); query index 5 decodes value 31 exact (high 7, low 3; bad values, bad index refused; query before configure refused). Status reports the bits/naive or empty. Config carries values=/lowBits=/high=/low= entries, query history carries query=index:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts elias-fano-encoding list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `EliasFanoEncodingRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-elias-fano-encoding.ts`,
section `elias-fano-encoding`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.281 front-coding trap (PM sequence 2026-12-24f slice 6)

**What.** `frontCoding({name?, op, words?, blockSize?, index?})`
durable named configure/query/status, exact front coding of configured sorted words (encoded entries journaled, index word/shared prefix exact, bad words/bad block size/bad index refused named) so an agent compresses sorted vocabularies/dictionaries by shared prefixes, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`front-coding-configured` / `front-coding-queried` / `front-coding-status`;
a SIGKILL replay returns the stored result exactly
once). Configure words agent|agentic|agents|broker|brokers|durable|durably|journal|journaled blockSize 3 journaling encoded 0:agent|5:ic|5:s|0:broker|6:s|0:durable|0:durably|0:journal|7:ed (47 encoded bytes, saved 23); query index 8 decodes journaled exact with shared prefix 7 in block 2 (bad words, bad block size, bad index refused; query before configure refused). Status reports the encoded/saved or empty. Config carries words=/blockSize=/encoded= entries, query history carries query=index:word entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts front-coding list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `FrontCodingRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-front-coding.ts`,
section `front-coding`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.282 jump-consistent-hash trap (PM sequence 2026-12-24f slice 7)

**What.** `jumpConsistentHash({name?, op, buckets?, keys?, probe?})`
durable named configure/query/status, exact jump consistent hash over configured buckets+keys (assignments journaled, probe bucket exact, duplicate/bad keys/bad buckets/bad probe refused named) so an agent shards work with minimal remapping when buckets grow, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`jump-consistent-hash-configured` / `jump-consistent-hash-queried` / `jump-consistent-hash-status`;
a SIGKILL replay returns the stored result exactly
once). Configure buckets 16 keys alpha|beta|gamma|delta|epsilon|zeta journaling assignments alpha:15|beta:0|gamma:0|delta:4|epsilon:0|zeta:5; query probe theta returns bucket 8 exact (bucket 3 at half buckets; duplicate/bad keys, bad buckets, bad probe refused; query before configure refused). Status reports the assignments/keys or empty. Config carries buckets=/keys=/assignments= entries, query history carries query=probe:bucket entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts jump-consistent-hash list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `JumpConsistentHashRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-jump-consistent-hash.ts`,
section `jump-consistent-hash`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.283 simhash trap (PM sequence 2026-12-24g slice 1)

**What.** `simhash({name?, op, documents?, probe?})`
durable named configure/query/status, exact simhash fingerprints over configured documents (fingerprints journaled, probe fingerprint/nearest/hamming exact, duplicate/bad documents/bad probe refused named) so an agent detects near-duplicate context/docs before spending tokens, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`simhash-configured` / `simhash-queried` / `simhash-status`;
a SIGKILL replay returns the stored result exactly
once). Configure documents alpha|beta|gamma|delta journaling fingerprints alpha:b26c8bd881e923ea|beta:a2608b8881e121e2|gamma:e4226435465d5df4|delta:46e27c8a69db4900; query probe "agent memory journal replay" returns fingerprint 10248900806121e2, nearest beta, hamming 11 exact (duplicate/bad documents, bad probe refused; query before configure refused). Status reports the fingerprints/documents or empty. Config carries documents=/fingerprints= entries, query history carries query=nearest:hamming entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts simhash list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `SimhashRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-simhash.ts`,
section `simhash`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.284 bm25 trap (PM sequence 2026-12-24g slice 2)

**What.** `bm25({name?, op, documents?, terms?})`
durable named configure/query/status, exact BM25 ranking over configured documents+query terms (scores journaled, ranked ids/scores exact, duplicate/bad documents/bad query refused named) so an agent retrieves the most relevant docs first, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`bm25-configured` / `bm25-queried` / `bm25-status`;
a SIGKILL replay returns the stored result exactly
once). Configure documents alpha|beta|gamma|delta (lengths 6|4|4|6, avgdl 5.000000); query terms agent|memory returns ranking delta:1.232021|alpha:1.105035|beta:0.388458|gamma:0.000000, top delta exact (k1=1.2, b=0.75; duplicate/bad documents, bad terms refused; query before configure refused). Status reports the lengths/documents or empty. Config carries documents=/lengths=/avgdl= entries, query history carries query=terms:top entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts bm25 list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `Bm25Refusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-bm25.ts`,
section `bm25`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.285 misra-gries trap (PM sequence 2026-12-24g slice 3)

**What.** `misraGries({name?, op, capacity?, events?, probe?})`
durable named configure/query/status, exact Misra-Gries heavy hitters over configured stream+counters (counters journaled, candidate counts exact, bad stream/bad capacity/bad probe refused named) so an agent finds dominant tools/errors in a long stream with bounded memory, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`misra-gries-configured` / `misra-gries-queried` / `misra-gries-status`;
a SIGKILL replay returns the stored result exactly
once). Configure capacity 3 over 12 events journaling counters alpha:3|beta:1 (threshold 3); query probe alpha returns count 3 exact (bad capacity, bad events, bad probe refused; query before configure refused). Status reports the counters/threshold or empty. Config carries capacity=/events=/counters= entries, query history carries query=probe:count entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts misra-gries list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `MisraGriesRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-misra-gries.ts`,
section `misra-gries`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.286 count-sketch trap (PM sequence 2026-12-24g slice 4)

**What.** `countSketch({name?, op, width?, depth?, events?, item?})`
durable named configure/query/status, exact count sketch over configured stream (signed counters journaled, item estimate exact, bad stream/bad width/bad depth/bad item refused named) so an agent estimates signed frequencies under collisions, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`count-sketch-configured` / `count-sketch-queried` / `count-sketch-status`;
a SIGKILL replay returns the stored result exactly
once). Configure width 8 depth 3 over 10 events journaling signed counters 0,1,-1,0,0,0,0,0/-1,0,0,1,0,1,-7,0/-2,-4,0,0,-1,1,0,0; query item alpha returns estimate 4 exact (bad width, bad depth, bad events, bad item refused; query before configure refused). Status reports the counters/depth or empty. Config carries width=/depth=/events=/counters= entries, query history carries query=item:estimate entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts count-sketch list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `CountSketchRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-count-sketch.ts`,
section `count-sketch`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.287 multiplicative-weights trap (PM sequence 2026-12-24g slice 5)

**What.** `multiplicativeWeights({name?, op, experts?, losses?, rate?, probe?})`
durable named configure/query/status, exact multiplicative-weights expert allocation over configured experts+losses (weights journaled, normalized allocation exact, duplicate/bad experts/bad losses/bad rate refused named) so an agent shifts work toward experts/models that keep winning, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`multiplicative-weights-configured` / `multiplicative-weights-queried` / `multiplicative-weights-status`;
a SIGKILL replay returns the stored result exactly
once). Configure experts alpha|beta|gamma|delta, rate 0.5, 3 loss rounds journaling allocation alpha:0.373184|beta:0.237953|gamma:0.112401|delta:0.276462; query probe alpha returns allocation 0.373184 rank 1 exact (duplicate/bad experts, bad losses, bad rate, bad probe refused; query before configure refused). Status reports the allocation/rounds or empty. Config carries experts=/rate=/allocation=/rounds= entries, query history carries query=probe:allocation entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts multiplicative-weights list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `MultiplicativeWeightsRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-multiplicative-weights.ts`,
section `multiplicative-weights`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.288 successive-halving trap (PM sequence 2026-12-24g slice 6)

**What.** `successiveHalving({name?, op, arms?, scores?, budget?, probe?})`
durable named configure/query/status, exact successive-halving elimination over configured arms+scores+budget (rounds journaled, survivor/winner exact, duplicate/bad arms/bad scores/bad budget refused named) so an agent spends eval budget on promising candidates and drops losers early, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`successive-halving-configured` / `successive-halving-queried` / `successive-halving-status`;
a SIGKILL replay returns the stored result exactly
once). Configure arms alpha|beta|gamma|delta|epsilon|zeta, scores 0.9|0.4|0.7|0.2|0.8|0.5, budget 120 journaling survivors alpha,epsilon,gamma/alpha,epsilon/alpha and pulls alpha:41|beta:6|gamma:20|delta:6|epsilon:41|zeta:6, winner alpha; query probe epsilon returns pulls 41 eliminatedRound 2 exact (duplicate/bad arms, bad scores, bad budget, bad probe refused; query before configure refused). Status reports the winner/pulls or empty. Config carries arms=/budget=/survivors=/pulls=/eliminated=/winner= entries, query history carries query=probe:pulls entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts successive-halving list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `SuccessiveHalvingRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-successive-halving.ts`,
section `successive-halving`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.289 gumbel-topk trap (PM sequence 2026-12-24g slice 7)

**What.** `gumbelTopk({name?, op, items?, weights?, seed?, k?})`
durable named configure/query/status, exact Gumbel-top-k sampling without replacement over configured items+weights+seed (perturbed scores journaled, sampled order exact, duplicate/bad items/bad weights/bad k/bad seed refused named) so an agent draws diverse candidate sets reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`gumbel-topk-configured` / `gumbel-topk-queried` / `gumbel-topk-status`;
a SIGKILL replay returns the stored result exactly
once). Configure items alpha|beta|gamma|delta|epsilon|zeta, weights 1|2|3|4|5|6, seed 42 journaling perturbed alpha:1.207336|beta:0.087116|gamma:0.853336|delta:1.321856|epsilon:0.424839|zeta:3.748624 and order zeta|delta|alpha|gamma|epsilon|beta; query k 3 returns sampled zeta|delta|alpha exact (duplicate/bad items, bad weights, bad seed, bad k refused; query before configure refused). Status reports the order/seed or empty. Config carries items=/weights=/seed=/perturbed=/order= entries, query history carries query=kK:top entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts gumbel-topk list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `GumbelTopkRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-gumbel-topk.ts`,
section `gumbel-topk`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.290 epsilon-greedy trap (PM sequence 2026-12-24h slice 1)

**What.** `epsilonGreedy({name?, op, arms?, rewards?, pulls?, epsilon?, seed?, step?})`
durable named configure/query/status, exact epsilon-greedy arm selection over configured arms+rewards+epsilon+seed (pulls/estimates journaled, chosen arm exact, duplicate/bad arms/bad rewards/bad epsilon/bad seed refused named) so an agent balances exploring new tools/models vs exploiting the best-known one, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`epsilon-greedy-configured` / `epsilon-greedy-queried` / `epsilon-greedy-status`;
a SIGKILL replay returns the stored result exactly
once). Configure arms alpha|beta|gamma|delta, rewards 0.1|0.5|0.3|0.9, pulls 10|5|8|2, epsilon 0.25, seed 42 journaling estimates alpha:0.100000|beta:0.500000|gamma:0.300000|delta:0.900000 and best delta; query step 4 returns chosen alpha mode explore u 0.038030 exact (duplicate/bad arms, bad rewards, bad pulls, bad epsilon, bad seed, bad step refused; query before configure refused). Status reports the best/epsilon or empty. Config carries arms=/rewards=/pulls=/epsilon=/seed=/estimates=/best= entries, query history carries query=stepS:arm entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts epsilon-greedy list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `EpsilonGreedyRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-epsilon-greedy.ts`,
section `epsilon-greedy`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.291 nucleus-sampling trap (PM sequence 2026-12-24h slice 2)

**What.** `nucleusSampling({name?, op, tokens?, logits?, topP?, probe?})`
durable named configure/query/status, exact top-p nucleus over configured token logits+topP (sorted probabilities journaled, nucleus set/cutoff exact, duplicate/bad tokens/bad logits/bad topP refused named) so an agent bounds generation candidate sets reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`nucleus-sampling-configured` / `nucleus-sampling-queried` / `nucleus-sampling-status`;
a SIGKILL replay returns the stored result exactly
once). Configure tokens alpha|beta|gamma|delta|epsilon|zeta, logits 3|2|1|0|-1|0.5, topP 0.9 journaling probs alpha:0.604813|beta:0.222498|gamma:0.081853|delta:0.030112|epsilon:0.011078|zeta:0.049646, sorted alpha|beta|gamma|zeta|delta|epsilon, nucleus alpha|beta|gamma, cumulative 0.909164; query probe gamma returns in 1 prob 0.081853 rank 3 exact (duplicate/bad tokens, bad logits, bad topP, bad probe refused; query before configure refused). Status reports the nucleus/cumulative or empty. Config carries tokens=/logits=/topP=/probs=/sorted=/nucleus=/cumulative= entries, query history carries query=probe:in entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts nucleus-sampling list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `NucleusSamplingRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-nucleus-sampling.ts`,
section `nucleus-sampling`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.292 attention trap (PM sequence 2026-12-24h slice 3)

**What.** `attention({name?, op, q?, keys?, values?, probe?})`
durable named configure/query/status, exact scaled dot-product attention over configured query/keys/values (weights journaled, output vector exact, dimension mismatch/bad vectors refused named) so an agent weights context pieces by relevance reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`attention-configured` / `attention-queried` / `attention-status`;
a SIGKILL replay returns the stored result exactly
once). Configure q 1|0|1, keys 1,0,0;0,1,0;1,1,1;0,0,2, values 1,2;3,4;5,6;7,8 journaling weights 0.195160|0.109560|0.347640|0.347640 and output 4.695523|5.695523; query probe 3 returns weight 0.347640 exact (bad q, bad keys, bad values, bad probe refused; query before configure refused). Status reports the output/weights or empty. Config carries q=/keys=/values=/weights=/output= entries, query history carries query=probeP:weight entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts attention list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `AttentionRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-attention.ts`,
section `attention`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.293 particle-filter trap (PM sequence 2026-12-24h slice 4)

**What.** `particleFilter({name?, op, particles?, observations?, seed?, probe?})`
durable named configure/query/status, exact particle filter over configured particles+observations+seed (weights/resample journaled, estimate exact, bad particles/bad observations/bad seed refused named) so an agent tracks a hidden state from noisy tool observations, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`particle-filter-configured` / `particle-filter-queried` / `particle-filter-status`;
a SIGKILL replay returns the stored result exactly
once). Configure particles -2|-1|0|1|2|3, observations 0.8|1.1, seed 42 journaling weights 0.000094|0.012589|0.228799|0.562755|0.187325|0.008439, resampled 0|1|1|1|1|2, estimate 1.000000, ess 2.473032; query probe 1 returns count 4 exact (bad particles, bad observations, bad seed, bad probe refused; query before configure refused). Status reports the estimate/ess or empty. Config carries particles=/observations=/seed=/weights=/resampled=/estimate=/ess= entries, query history carries query=probeP:count entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts particle-filter list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `ParticleFilterRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-particle-filter.ts`,
section `particle-filter`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.294 pid-controller trap (PM sequence 2026-12-24h slice 5)

**What.** `pidController({name?, op, gains?, setpoint?, measurements?, probe?})`
durable named configure/query/status, exact PID control over configured gains+setpoint+measurements (integral/derivative journaled, control outputs exact, bad gains/bad setpoint/bad measurements refused named) so an agent steers a metric to target without oscillation, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`pid-controller-configured` / `pid-controller-queried` / `pid-controller-status`;
a SIGKILL replay returns the stored result exactly
once). Configure gains 2|0.5|0.1, setpoint 10, measurements 6|7|8.5|9.5|10.2 journaling errors 4.000000|3.000000|1.500000|0.500000|-0.200000, integral 8.800000, outputs 10.000000|9.400000|7.100000|5.400000|3.930000; query probe 3 returns output 7.100000 exact (bad gains, bad setpoint, bad measurements, bad probe refused; query before configure refused). Status reports the outputs/integral or empty. Config carries gains=/setpoint=/measurements=/errors=/integral=/outputs= entries, query history carries query=probeP:output entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts pid-controller list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `PidControllerRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-pid-controller.ts`,
section `pid-controller`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.295 xor-filter trap (PM sequence 2026-12-24h slice 6)

**What.** `xorFilter({name?, op, keys?, probe?})`
durable named configure/query/status, exact xor filter over configured keys (fingerprint array journaled, membership exact for members, duplicate/bad keys/bad probe refused named) so an agent tests set membership in bounded memory before expensive lookups, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`xor-filter-configured` / `xor-filter-queried` / `xor-filter-status`;
a SIGKILL replay returns the stored result exactly
once). Configure keys alpha|beta|gamma|delta|epsilon|zeta journaling segment 4, attempt 0, fingerprints 0|151|17|59|22|0|0|174|0|174|0|0; query probe alpha returns member 1 exact (duplicate/bad keys, bad probe refused; query before configure refused). Status reports the fingerprints/segment or empty. Config carries keys=/segment=/attempt=/fingerprints= entries, query history carries query=probe:member entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts xor-filter list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `XorFilterRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-xor-filter.ts`,
section `xor-filter`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.296 smith-waterman trap (PM sequence 2026-12-24h slice 7)

**What.** `smithWaterman({name?, op, seqA?, seqB?, scores?, probe?})`
durable named configure/query/status, exact Smith-Waterman local alignment over configured sequences+scores (DP optimum journaled, best local score/alignment exact, bad sequences/bad scores refused named) so an agent finds the best-matching fragment between two texts/logs, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`smith-waterman-configured` / `smith-waterman-queried` / `smith-waterman-status`;
a SIGKILL replay returns the stored result exactly
once). Configure seqA acgtacgtac, seqB acgttacgt, scores 2|-1|-2 journaling best 14, alignedA acg-tacgt, alignedB acgttacgt; query probe 10 returns best 14 above 1 exact (bad seqA, bad seqB, bad scores, bad probe refused; query before configure refused). Status reports the best/alignment or empty. Config carries seqA=/seqB=/scores=/best=/alignedA=/alignedB= entries, query history carries query=probeP:best entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts smith-waterman list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `SmithWatermanRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-smith-waterman.ts`,
section `smith-waterman`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.297 tf-idf trap (PM sequence 2026-12-24i slice 1)

**What.** `tfIdf({name?, op, docs?, terms?, probe?})`
durable named configure/query/status, exact TF-IDF over configured docs+query (term weights journaled, ranked docs exact, duplicate/bad docs/bad query refused named) so an agent ranks context/docs by relevance reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`tf-idf-configured` / `tf-idf-queried` / `tf-idf-status`;
a SIGKILL replay returns the stored result exactly
once). Configure docs cat,sat,mat;dog,sat;cat,dog,cat,bird;fish,swim, terms cat|sat journaling weights cat:1.510826|sat:1.510826 and ranking doc1:1.007217|doc2:0.755413|doc3:0.755413|doc4:0.000000; query probe 1 returns doc1 score 1.007217 exact (duplicate docs, bad docs, bad terms, bad probe refused; query before configure refused). Status reports the ranking/weights or empty. Config carries docs=/terms=/weights=/ranking= entries, query history carries query=probeP:docD:score entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts tf-idf list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `TfIdfRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-tf-idf.ts`,
section `tf-idf`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.298 cosine-similarity trap (PM sequence 2026-12-24i slice 2)

**What.** `cosineSimilarity({name?, op, vectors?, queryVec?, probe?})`
durable named configure/query/status, exact cosine similarities over configured vectors+query (norms/scores journaled, ranking exact, dimension mismatch/zero/bad vectors refused named) so an agent finds nearest context/examples reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`cosine-similarity-configured` / `cosine-similarity-queried` / `cosine-similarity-status`;
a SIGKILL replay returns the stored result exactly
once). Configure vectors 1,0;1,1;0,2;2,1, queryVec 1|1 journaling norms 1.000000|1.414214|2.000000|2.236068 and ranking vec2:1.000000|vec4:0.948683|vec1:0.707107|vec3:0.707107; query probe 1 returns vec2 score 1.000000 exact (dimension mismatch, zero vector, bad vectors, bad queryVec, bad probe refused; query before configure refused). Status reports the ranking/norms or empty. Config carries vectors=/queryVec=/norms=/ranking= entries, query history carries query=probeP:vecV:score entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts cosine-similarity list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `CosineSimilarityRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-cosine-similarity.ts`,
section `cosine-similarity`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.299 gaussian-elimination trap (PM sequence 2026-12-24i slice 3)

**What.** `gaussianElimination({name?, op, matrix?, rhs?, probe?})`
durable named configure/query/status, exact linear-system solve over configured matrix+rhs (pivots/solution journaled, singular/bad matrix/bad rhs refused named) so an agent solves allocation/constraint equations reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`gaussian-elimination-configured` / `gaussian-elimination-queried` / `gaussian-elimination-status`;
a SIGKILL replay returns the stored result exactly
once). Configure matrix 2,1,-1;-3,-1,2;-2,1,2, rhs 8|-11|-3 journaling pivots 2|3|3 and solution 2.000000|3.000000|-1.000000; query probe 2 returns x2 3.000000 exact (singular matrix, bad matrix, bad rhs, bad probe refused; query before configure refused). Status reports the solution/pivots or empty. Config carries matrix=/rhs=/pivots=/solution= entries, query history carries query=probeP:xI:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts gaussian-elimination list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `GaussianEliminationRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-gaussian-elimination.ts`,
section `gaussian-elimination`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.300 needleman-wunsch trap (PM sequence 2026-12-24i slice 4)

**What.** `needlemanWunsch({name?, op, seqA?, seqB?, scores?, probe?})`
durable named configure/query/status, exact global alignment over configured sequences+scores (DP optimum journaled, alignment exact, bad sequences/scores refused named) so an agent compares full texts/logs reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`needleman-wunsch-configured` / `needleman-wunsch-queried` / `needleman-wunsch-status`;
a SIGKILL replay returns the stored result exactly
once). Configure seqA acgtacgt, seqB acgttacgt, scores 2|-1|-2 journaling score 14, alignedA acg-tacgt, alignedB acgttacgt; query probe 10 returns score 14 above 1 exact (bad seqA, bad seqB, bad scores, bad probe refused; query before configure refused). Status reports the score/alignment or empty. Config carries seqA=/seqB=/scores=/score=/alignedA=/alignedB= entries, query history carries query=probeP:score entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts needleman-wunsch list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `NeedlemanWunschRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-needleman-wunsch.ts`,
section `needleman-wunsch`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.301 hierarchical-clustering trap (PM sequence 2026-12-24i slice 5)

**What.** `hierarchicalClustering({name?, op, points?, linkage?, clusterCount?, probe?})`
durable named configure/query/status, exact agglomerative clustering over configured points+linkage+cluster count (merges journaled, clusters exact, duplicate/bad points/bad linkage/count refused named) so an agent groups similar tasks/errors reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`hierarchical-clustering-configured` / `hierarchical-clustering-queried` / `hierarchical-clustering-status`;
a SIGKILL replay returns the stored result exactly
once). Configure points 0,0;1,0;10,10;11,10;5,5, linkage complete, clusterCount 2 journaling merges 1+2@1.000000|3+4@1.000000|1,2+5@7.071068 and clusters 1,2,5|3,4; query probe 1 returns cluster 1 size 3 exact (duplicate points, bad points, bad linkage, bad clusterCount, bad probe refused; query before configure refused). Status reports the clusters/merges or empty. Config carries points=/linkage=/clusterCount=/merges=/clusters= entries, query history carries query=probeP:sizeS entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts hierarchical-clustering list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `HierarchicalClusteringRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-hierarchical-clustering.ts`,
section `hierarchical-clustering`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.302 apriori trap (PM sequence 2026-12-24i slice 6)

**What.** `apriori({name?, op, transactions?, minSupport?, minConfidence?, probe?})`
durable named configure/query/status, exact frequent itemsets/rules over configured transactions+support+confidence (itemsets journaled, rules exact, duplicate/bad transactions/bad thresholds refused named) so an agent mines co-occurring tools/errors reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`apriori-configured` / `apriori-queried` / `apriori-status`;
a SIGKILL replay returns the stored result exactly
once). Configure 5 transactions (bread+milk; bread+diaper+beer+eggs; milk+diaper+beer+cola; bread+milk+diaper+beer; bread+milk+diaper+cola), minSupport 2, minConfidence 0.6 journaling 17 frequent itemsets (beer:3|bread:4|cola:2|diaper:4|milk:4|beer+bread:2|beer+diaper:3|beer+milk:2|bread+diaper:3|bread+milk:3|cola+diaper:2|cola+milk:2|diaper+milk:3|beer+bread+diaper:2|beer+diaper+milk:2|bread+diaper+milk:2|cola+diaper+milk:2) and 24 rules; query probe 2 returns beer->diaper confidence 1.000000 exact (duplicate transactions, bad transactions, bad minSupport, bad minConfidence, bad probe refused; query before configure refused). Status reports the rules/itemsets or empty. Config carries transactions=/minSupport=/minConfidence=/itemsets=/rules= entries, query history carries query=probeP:rule:confidence entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts apriori list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `AprioriRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-apriori.ts`,
section `apriori`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).



### 1.303 isolation-forest trap (PM sequence 2026-12-24i slice 7)

**What.** `isolationForest({name?, op, points?, trees?, seed?, probe?})`
durable named configure/query/status, exact deterministic isolation scoring over configured points+trees+seed (path lengths journaled, anomaly ranking exact, duplicate/bad points/bad trees/seed refused named) so an agent flags anomalous runs reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`isolation-forest-configured` / `isolation-forest-queried` / `isolation-forest-status`;
a SIGKILL replay returns the stored result exactly
once). Configure points 0,0;1,1;2,1;1,2;2,2;10,10, trees 8, seed 42 journaling paths 2.375000|3.875000|3.875000|3.375000|3.375000|1.250000 and ranking point6:0.741730|point1:0.566848|point4:0.446337|point5:0.446337|point2:0.396061|point3:0.396061; query probe 1 returns point6 score 0.741730 exact (duplicate points, bad points, bad trees, bad seed, bad probe refused; query before configure refused). Status reports the ranking/paths or empty. Config carries points=/trees=/seed=/paths=/ranking= entries, query history carries query=probeP:pointI:score entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts isolation-forest list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `IsolationForestRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-isolation-forest.ts`,
section `isolation-forest`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.304 power-iteration trap (PM sequence 2026-12-24j slice 1)

**What.** `powerIteration({name?, op, matrix?, iterations?, probe?})`
durable named configure/query/status, exact dominant eigenvector/eigenvalue over configured matrix+iterations (vector journaled, eigenvalue exact, bad/zero matrix/bad iterations refused named) so an agent ranks influence/importance reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`power-iteration-configured` / `power-iteration-queried` / `power-iteration-status`;
a SIGKILL replay returns the stored result exactly
once). Configure matrix 4,1/2,3, iterations 50 journaling vector component1:0.707107|component2:0.707107 and eigenvalue 5.000000; query probe 1 returns component1 0.707107 exact (bad matrix, zero matrix, bad iterations, bad probe refused; query before configure refused). Status reports the vector/eigenvalue or empty. Config carries matrix=/iterations=/result=/eigenvalue= entries, query history carries query=probeP:componentI:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts power-iteration list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `PowerIterationRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-power-iteration.ts`,
section `power-iteration`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.305 conjugate-gradient trap (PM sequence 2026-12-24j slice 2)

**What.** `conjugateGradient({name?, op, matrix?, rhs?, probe?})`
durable named configure/query/status, exact SPD linear solve over configured matrix+rhs (solution/residual journaled, solution exact, bad/non-symmetric/non-positive-definite matrix/bad rhs refused named) so an agent solves allocation/constraint systems reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`conjugate-gradient-configured` / `conjugate-gradient-queried` / `conjugate-gradient-status`;
a SIGKILL replay returns the stored result exactly
once). Configure matrix 4,1/1,3, rhs 1,2 journaling solution component1:0.090909|component2:0.636364, residual 0.000000 in 2 iterations; query probe 1 returns component1 0.090909 exact (bad matrix, non-symmetric matrix, non-positive-definite matrix, bad rhs, bad probe refused; query before configure refused). Status reports the solution/residual or empty. Config carries matrix=/rhs=/result=/residual=/iterations= entries, query history carries query=probeP:componentI:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts conjugate-gradient list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `ConjugateGradientRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-conjugate-gradient.ts`,
section `conjugate-gradient`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.306 cholesky-decomposition trap (PM sequence 2026-12-24j slice 3)

**What.** `choleskyDecomposition({name?, op, matrix?, probe?})`
durable named configure/query/status, exact SPD Cholesky factor over configured matrix (lower factor journaled, factor exact, bad/non-symmetric/non-positive-definite matrix refused named) so an agent factors covariance/similarity matrices reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`cholesky-decomposition-configured` / `cholesky-decomposition-queried` / `cholesky-decomposition-status`;
a SIGKILL replay returns the stored result exactly
once). Configure matrix 4,2/2,5 journaling factor row1:2.000000,0.000000|row2:1.000000,2.000000 and diagonal product 4.000000; query probe 1 returns row1 2.000000,0.000000 exact (bad matrix, non-symmetric matrix, non-positive-definite matrix, bad probe refused; query before configure refused). Status reports the factor/diagonal product or empty. Config carries matrix=/result=/diagonalProduct= entries, query history carries query=probeP:rowI:values entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts cholesky-decomposition list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `CholeskyDecompositionRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-cholesky-decomposition.ts`,
section `cholesky-decomposition`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.307 karatsuba-multiplication trap (PM sequence 2026-12-24j slice 4)

**What.** `karatsubaMultiplication({name?, op, left?, right?, probe?})`
durable named configure/query/status, exact big-integer product over configured left+right digit strings (product/leaf-multiplications journaled, product exact beyond float53, bad/leading-zero operands refused named) so an agent does exact billing/count arithmetic reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`karatsuba-multiplication-configured` / `karatsuba-multiplication-queried` / `karatsuba-multiplication-status`;
a SIGKILL replay returns the stored result exactly
once). Configure left 123456789123456789, right 987654321987654321 journaling product 121932631356500531347203169112635269 (36 digits, 19 leaf multiplications); query probe 1 returns the product exact, value is its digit count 36 (bad left, bad right, leading-zero operand, bad probe refused; query before configure refused). Status reports the product/digits or empty. Config carries left=/right=/result=/digits=/leafMultiplications= entries, query history carries query=probeP:product:digits entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts karatsuba-multiplication list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `KaratsubaMultiplicationRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-karatsuba-multiplication.ts`,
section `karatsuba-multiplication`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.308 strassen-multiplication trap (PM sequence 2026-12-24j slice 5)

**What.** `strassenMultiplication({name?, op, left?, right?, probe?})`
durable named configure/query/status, exact Strassen matrix product over configured left+right power-of-two matrices (product/seven products journaled, product exact, bad/mismatched/non-power-of-two matrices refused named) so an agent multiplies score matrices reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`strassen-multiplication-configured` / `strassen-multiplication-queried` / `strassen-multiplication-status`;
a SIGKILL replay returns the stored result exactly
once). Configure left 1,2/3,4, right 5,6/7,8 journaling product row1:19.000000,22.000000|row2:43.000000,50.000000 and products 65.000000|35.000000|-2.000000|8.000000|24.000000|22.000000|-30.000000; query probe 1 returns row1 19.000000,22.000000 exact (bad left, bad right, dimension mismatch, non-power-of-two, bad probe refused; query before configure refused). Status reports the product/products or empty. Config carries left=/right=/result=/products= entries, query history carries query=probeP:rowI:values entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts strassen-multiplication list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `StrassenMultiplicationRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-strassen-multiplication.ts`,
section `strassen-multiplication`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.309 gauss-seidel trap (PM sequence 2026-12-24j slice 6)

**What.** `gaussSeidel({name?, op, matrix?, rhs?, iterations?, probe?})`
durable named configure/query/status, exact fixed-sweep Gauss-Seidel solve over configured matrix+rhs+iterations (solution/residual journaled, solution exact, bad matrix/zero diagonal/bad rhs/bad iterations refused named) so an agent refines estimates deterministically, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`gauss-seidel-configured` / `gauss-seidel-queried` / `gauss-seidel-status`;
a SIGKILL replay returns the stored result exactly
once). Configure matrix 5,2/1,4, rhs 7,6, iterations 25 journaling solution component1:0.888889|component2:1.277778 and residual 0.000000; query probe 1 returns component1 0.888889 exact (bad matrix, zero diagonal, bad rhs, bad iterations, bad probe refused; query before configure refused). Status reports the solution/residual or empty. Config carries matrix=/rhs=/iterations=/result=/residual= entries, query history carries query=probeP:componentI:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts gauss-seidel list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `GaussSeidelRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-gauss-seidel.ts`,
section `gauss-seidel`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.310 lasso-regression trap (PM sequence 2026-12-24j slice 7)

**What.** `lassoRegression({name?, op, samples?, targets?, lambda?, iterations?, probe?})`
durable named configure/query/status, exact L1 coordinate-descent fit over configured samples+targets+lambda+iterations (sparse coefficients journaled, coefficients exact, bad samples/targets/lambda/iterations refused named) so an agent selects which signals matter reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`lasso-regression-configured` / `lasso-regression-queried` / `lasso-regression-status`;
a SIGKILL replay returns the stored result exactly
once). Configure samples 1,0/0,1/1,1/2,1, targets 3,1,4,7, lambda 1, iterations 50 journaling coefficients coefficient1:2.833333|coefficient2:0.000000 and nonzero 1; query probe 1 returns coefficient1 2.833333 exact (bad samples, bad targets, bad lambda, bad iterations, bad probe refused; query before configure refused). Status reports the coefficients/nonzero or empty. Config carries samples=/targets=/lambda=/iterations=/result=/nonzero= entries, query history carries query=probeP:coefficientI:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts lasso-regression list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `LassoRegressionRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-lasso-regression.ts`,
section `lasso-regression`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.311 qr-decomposition trap (PM sequence 2026-12-24k slice 1)

**What.** `qrDecomposition({name?, op, matrix?, probe?})`
durable named configure/query/status, exact Gram-Schmidt QR decomposition over configured matrix (orthonormal Q journaled, Q entries exact, bad/dependent matrix refused named) so an agent orthogonalizes signal/context vectors reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`qr-decomposition-configured` / `qr-decomposition-queried` / `qr-decomposition-status`;
a SIGKILL replay returns the stored result exactly
once). Configure matrix 1,1/1,-1/0,2 journaling Q q11:0.707107|q12:0.408248|q21:0.707107|q22:-0.408248|q31:0.000000|q32:0.816497 and rDiagonal 1.414214,2.449490; query probe 1 returns q11 0.707107 exact (bad matrix, dependent columns, bad probe refused; query before configure refused). Status reports the Q entries/rDiagonal or empty. Config carries matrix=/result=/rDiagonal= entries, query history carries query=probeP:qIJ:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts qr-decomposition list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `QrDecompositionRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-qr-decomposition.ts`,
section `qr-decomposition`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.312 gradient-boosting trap (PM sequence 2026-12-24k slice 2)

**What.** `gradientBoosting({name?, op, samples?, targets?, rounds?, learningRate?, probe?})`
durable named configure/query/status, exact residual stump boosting over configured samples+targets+rounds+learningRate (predictions journaled, predictions exact, bad samples/targets/rounds/learningRate refused named) so an agent fits error corrections reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`gradient-boosting-configured` / `gradient-boosting-queried` / `gradient-boosting-status`;
a SIGKILL replay returns the stored result exactly
once). Configure samples 0/1/2/3, targets 0,1,1,2, rounds 3, learningRate 0.5 journaling predictions prediction1:0.291667|prediction2:0.958333|prediction3:0.958333|prediction4:1.791667 and residualSse 0.131944; query probe 1 returns prediction1 0.291667 exact (bad samples, bad targets, bad rounds, bad learningRate, bad probe refused; query before configure refused). Status reports the predictions/residualSse or empty. Config carries samples=/targets=/rounds=/learningRate=/result=/residualSse= entries, query history carries query=probeP:predictionI:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts gradient-boosting list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `GradientBoostingRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-gradient-boosting.ts`,
section `gradient-boosting`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.313 adam-optimizer trap (PM sequence 2026-12-24k slice 3)

**What.** `adamOptimizer({name?, op, initial?, target?, learningRate?, iterations?, probe?})`
durable named configure/query/status, exact Adam descent over configured initial+target+learningRate+iterations (parameters journaled, parameters exact, bad initial/target/learningRate/iterations refused named) so an agent tunes parameters deterministically with journaled loss, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`adam-optimizer-configured` / `adam-optimizer-queried` / `adam-optimizer-status`;
a SIGKILL replay returns the stored result exactly
once). Configure initial 0,0, target 1,-2, learningRate 0.1, iterations 50 journaling parameters parameter1:1.004818|parameter2:-2.075764 and loss 0.005763; query probe 1 returns parameter1 1.004818 exact (bad initial, bad target, bad learningRate, bad iterations, bad probe refused; query before configure refused). Status reports the parameters/loss or empty. Config carries initial=/target=/learningRate=/iterations=/result=/loss= entries, query history carries query=probeP:parameterI:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts adam-optimizer list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `AdamOptimizerRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-adam-optimizer.ts`,
section `adam-optimizer`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.314 mutual-information trap (PM sequence 2026-12-24k slice 4)

**What.** `mutualInformation({name?, op, joint?, probe?})`
durable named configure/query/status, exact mutual information over configured joint distribution (entropies journaled, mutual information exact, bad joint refused named) so an agent measures signal dependence reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`mutual-information-configured` / `mutual-information-queried` / `mutual-information-status`;
a SIGKILL replay returns the stored result exactly
once). Configure joint 0.4,0.1/0.1,0.4 journaling mutualInformation:0.278072|entropyX:1.000000|entropyY:1.000000 and conditionalEntropy 0.721928; query probe 1 returns mutualInformation 0.278072 exact (bad joint, bad probe refused; query before configure refused). Status reports the measures/conditionalEntropy or empty. Config carries joint=/result=/conditionalEntropy= entries, query history carries query=probeP:measure:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts mutual-information list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `MutualInformationRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-mutual-information.ts`,
section `mutual-information`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.315 pollard-rho trap (PM sequence 2026-12-24k slice 5)

**What.** `pollardRho({name?, op, number?, probe?})`
durable named configure/query/status, exact Pollard-rho factorization over configured composite number (factors journaled, factors exact, bad/prime number refused named) so an agent factors counts/keys reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`pollard-rho-configured` / `pollard-rho-queried` / `pollard-rho-status`;
a SIGKILL replay returns the stored result exactly
once). Configure number 10403 journaling factors factor1:101|factor2:103 and factorCount 2; query probe 1 returns factor1 101 exact (bad number, prime number, bad probe refused; query before configure refused). Status reports the factors/factorCount or empty. Config carries number=/result=/factorCount= entries, query history carries query=probeP:factorI:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts pollard-rho list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `PollardRhoRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-pollard-rho.ts`,
section `pollard-rho`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.316 delaunay-triangulation trap (PM sequence 2026-12-24k slice 6)

**What.** `delaunayTriangulation({name?, op, points?, probe?})`
durable named configure/query/status, exact Bowyer-Watson Delaunay triangulation over configured points (triangles journaled, triangle areas exact, duplicate/collinear/bad points refused named) so an agent meshes spatial layouts reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`delaunay-triangulation-configured` / `delaunay-triangulation-queried` / `delaunay-triangulation-status`;
a SIGKILL replay returns the stored result exactly
once). Configure points 0,0/2,0/2,2/0,2/1,1 journaling triangles triangle0-1-4:1.000000|triangle0-3-4:1.000000|triangle1-2-4:1.000000|triangle2-3-4:1.000000 and triangles 4; query probe 1 returns triangle0-1-4 area 1.000000 exact (duplicate/bad points, collinear points, bad probe refused; query before configure refused). Status reports the triangles/count or empty. Config carries points=/result=/triangles= entries, query history carries query=probeP:triangleI-J-K:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts delaunay-triangulation list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `DelaunayTriangulationRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-delaunay-triangulation.ts`,
section `delaunay-triangulation`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.317 baby-step-giant-step trap (PM sequence 2026-12-24k slice 7)

**What.** `babyStepGiantStep({name?, op, base?, target?, modulus?, probe?})`
durable named configure/query/status, exact baby-step giant-step discrete logarithm over configured base+target+modulus (exponent journaled, exponent exact, bad base/target/modulus refused named) so an agent recovers exponents reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`baby-step-giant-step-configured` / `baby-step-giant-step-queried` / `baby-step-giant-step-status`;
a SIGKILL replay returns the stored result exactly
once). Configure base 4, target 20, modulus 101 journaling exponent:13|verified:20 and steps 11; query probe 1 returns exponent 13 exact (bad base, bad target, bad modulus, unsolvable target, bad probe refused; query before configure refused). Status reports the exponent/steps or empty. Config carries base=/target=/modulus=/result=/steps= entries, query history carries query=probeP:measure:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts baby-step-giant-step list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `BabyStepGiantStepRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-baby-step-giant-step.ts`,
section `baby-step-giant-step`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.318 dpll-sat-solver trap (PM sequence 2026-12-24l slice 1)

**What.** `dpllSatSolver({name?, op, clauses?, probe?})`
durable named configure/query/status, exact DPLL satisfiability over configured clauses (assignment journaled, assignment exact, bad/unsatisfiable clauses refused named) so an agent checks plan/logic consistency exactly with a journaled assignment, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`dpll-sat-solver-configured` / `dpll-sat-solver-queried` / `dpll-sat-solver-status`;
a SIGKILL replay returns the stored result exactly
once). Configure clauses 2,1/-2,-1/-1,3/1 journaling assignment variable1:1|variable2:0|variable3:1 and satisfiedClauses 4; query probe 1 returns variable1 1 exact (bad clauses, unsatisfiable clauses, bad probe refused; query before configure refused). Status reports the assignment/satisfiedClauses or empty. Config carries clauses=/result=/satisfiedClauses= entries, query history carries query=probeP:variableI:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts dpll-sat-solver list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `DpllSatSolverRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-dpll-sat-solver.ts`,
section `dpll-sat-solver`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.319 newton-raphson trap (PM sequence 2026-12-24l slice 2)

**What.** `newtonRaphson({name?, op, coefficients?, initial?, iterations?, probe?})`
durable named configure/query/status, exact Newton-Raphson root over configured coefficients+initial+iterations (root journaled, root exact, bad coefficients/initial/iterations refused named) so an agent solves nonlinear equations reproducibly with journaled residual, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`newton-raphson-configured` / `newton-raphson-queried` / `newton-raphson-status`;
a SIGKILL replay returns the stored result exactly
once). Configure coefficients -2,0,1, initial 1, iterations 3 journaling root:1.414216|derivative:2.828431 and residual 0.000006; query probe 1 returns root 1.414216 exact (bad coefficients, bad initial, vanishing derivative, bad iterations, bad probe refused; query before configure refused). Status reports the root/residual or empty. Config carries coefficients=/initial=/iterations=/result=/residual= entries, query history carries query=probeP:measure:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts newton-raphson list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `NewtonRaphsonRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-newton-raphson.ts`,
section `newton-raphson`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.320 shapley-value trap (PM sequence 2026-12-24l slice 3)

**What.** `shapleyValue({name?, op, weights?, probe?})`
durable named configure/query/status, exact Shapley values over configured weights for the quadratic cooperative game (player values journaled, values exact, bad weights refused named) so an agent attributes credit fairly among cooperating agents/tools, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`shapley-value-configured` / `shapley-value-queried` / `shapley-value-status`;
a SIGKILL replay returns the stored result exactly
once). Configure weights 1,2,3 journaling player values player1:6.000000|player2:12.000000|player3:18.000000 and totalValue 36.000000; query probe 1 returns player1 6.000000 exact (bad weights, bad probe refused; query before configure refused). Status reports the player values/totalValue or empty. Config carries weights=/result=/totalValue= entries, query history carries query=probeP:playerI:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts shapley-value list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `ShapleyValueRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-shapley-value.ts`,
section `shapley-value`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.321 critical-path-method trap (PM sequence 2026-12-24l slice 4)

**What.** `criticalPathMethod({name?, op, durations?, dependencies?, probe?})`
durable named configure/query/status, exact critical-path earliest finishes over configured durations+dependencies (finishes journaled, finishes exact, bad durations/dependencies refused named) so an agent finds the schedule bottleneck chain in a task graph, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`critical-path-method-configured` / `critical-path-method-queried` / `critical-path-method-status`;
a SIGKILL replay returns the stored result exactly
once). Configure durations 3,2,4,1, dependencies -/0/0/1,2 journaling finishes finish1:3.000000|finish2:5.000000|finish3:7.000000|finish4:8.000000 and criticalPath 0,2,3; query probe 1 returns finish1 3.000000 exact (bad durations, bad dependencies, bad probe refused; query before configure refused). Status reports the finishes/criticalPath or empty. Config carries durations=/dependencies=/result=/criticalPath= entries, query history carries query=probeP:finishI:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts critical-path-method list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `CriticalPathMethodRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-critical-path-method.ts`,
section `critical-path-method`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.322 bin-packing trap (PM sequence 2026-12-24l slice 5)

**What.** `binPacking({name?, op, items?, capacity?, probe?})`
durable named configure/query/status, exact first-fit-decreasing bin packing over configured items+capacity (bins journaled, bins exact, bad items/capacity refused named) so an agent packs tasks/context chunks into workers reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`bin-packing-configured` / `bin-packing-queried` / `bin-packing-status`;
a SIGKILL replay returns the stored result exactly
once). Configure items 6,5,4,3,2, capacity 10 journaling bins bin1:6,4|bin2:5,3,2 and bins 2; query probe 1 returns bin1 6,4 exact (bad items, bad capacity, bad probe refused; query before configure refused). Status reports the bins/count or empty. Config carries items=/capacity=/result=/bins= entries, query history carries query=probeP:binI:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts bin-packing list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `BinPackingRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-bin-packing.ts`,
section `bin-packing`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.323 conformal-prediction trap (PM sequence 2026-12-24l slice 6)

**What.** `conformalPrediction({name?, op, calibrationScores?, alpha?, prediction?, probe?})`
durable named configure/query/status, exact split-conformal interval over configured calibrationScores+alpha+prediction (interval journaled, interval exact, bad calibrationScores/alpha/prediction refused named) so an agent reports prediction intervals with finite-sample coverage, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`conformal-prediction-configured` / `conformal-prediction-queried` / `conformal-prediction-status`;
a SIGKILL replay returns the stored result exactly
once). Configure calibrationScores 0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8,0.9, alpha 0.2, prediction 10 journaling quantile:0.800000|lower:9.200000|upper:10.800000 and rank 8; query probe 1 returns quantile 0.800000 exact (bad calibrationScores, bad alpha, bad prediction, bad probe refused; query before configure refused). Status reports the interval/rank or empty. Config carries calibrationScores=/alpha=/prediction=/result=/rank= entries, query history carries query=probeP:measure:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts conformal-prediction list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `ConformalPredictionRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-conformal-prediction.ts`,
section `conformal-prediction`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.324 reciprocal-rank-fusion trap (PM sequence 2026-12-24l slice 7)

**What.** `reciprocalRankFusion({name?, op, rankings?, constant?, probe?})`
durable named configure/query/status, exact reciprocal rank fusion over configured rankings+constant (document scores journaled, scores exact, bad rankings/constant refused named) so an agent merges ranked retrieval/tool results reproducibly, reconfigure / query-before-configure refused named per name
per run, host-owned and journaled
(`reciprocal-rank-fusion-configured` / `reciprocal-rank-fusion-queried` / `reciprocal-rank-fusion-status`;
a SIGKILL replay returns the stored result exactly
once). Configure rankings 1,2,3/1,3,2/2,1,3, constant 60 journaling scores doc1:0.048916|doc2:0.048395|doc3:0.047875 and documents 3; query probe 1 returns doc1 0.048916 exact (bad rankings, bad constant, bad probe refused; query before configure refused). Status reports the scores/documents or empty. Config carries rankings=/constant=/result=/documents= entries, query history carries query=probeP:docI:value entries.
Result: `{name, op, status, key, value, items, total, count, changed, config, computations}`. Queryable with
`agentts reciprocal-rank-fusion list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the
named refusals above, fields on the wrong op,
secret-named name/field, unknown fields, and
direct-trap garbage refuse named `ReciprocalRankFusionRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-reciprocal-rank-fusion.ts`,
section `reciprocal-rank-fusion`: exact, refused named, hostile +
direct refusals, SIGKILL cross-shift exactly-once,
mock leg; CLI cross-process).


### 1.325 isotonic-regression trap (PM sequence 2026-12-24m slice 1)

**What.** `isotonicRegression({name?, op, values?, weights?, probe?})`
durable named configure/query/status, exact pool-adjacent-violators
isotonic fit over configured values+weights (fitted values journaled,
fitted values exact, bad values/weights refused named) so an agent
calibrates monotone scores reproducibly, reconfigure /
query-before-configure refused named per name per run, host-owned and
journaled (`isotonic-regression-configured` /
`isotonic-regression-queried` / `isotonic-regression-status`; a SIGKILL
replay returns the stored result exactly once). Configure values
1,3,2,5,4, weights 1,1,1,1,1 journaling fitted values
fit1:1.000000|fit2:2.500000|fit3:2.500000|fit4:4.500000|fit5:4.500000
and blocks 3; query probe 2 returns fit2 2.500000 exact (bad values, bad
weights, bad probe refused; query before configure refused). Status
reports the fitted values/blocks or empty. Config carries
values=/weights=/result=/blocks= entries, query history carries
query=probeP:fitI:value entries. Result: `{name, op, status, key, value,
items, total, count, changed, config, computations}`. Queryable with
`agentts isotonic-regression list <runId> [--name NAME] [--json]`;
timeline plain words. Bad op/fields, the named refusals above, fields on
the wrong op, secret-named name/field, unknown fields, and direct-trap
garbage refuse named `IsotonicRegressionRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-isotonic-regression.ts`, section
`isotonic-regression`: exact, refused named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI cross-process).


### 1.326 nash-equilibrium trap (PM sequence 2026-12-24m slice 2)

**What.** `nashEquilibrium({name?, op, rowPayoffs?, colPayoffs?,
probe?})` durable named configure/query/status, exact mixed-strategy
Nash equilibrium over configured rowPayoffs+colPayoffs
(strategies/payoffs journaled, equilibrium exact, bad
rowPayoffs/colPayoffs and no interior equilibrium refused named) so an
agent resolves competing-agent incentives exactly, reconfigure /
query-before-configure refused named per name per run, host-owned and
journaled (`nash-equilibrium-configured` / `nash-equilibrium-queried` /
`nash-equilibrium-status`; a SIGKILL replay returns the stored result
exactly once). Configure rowPayoffs 3,0/0,2, colPayoffs 2,0/0,3
journaling
row:0.600000|col:0.400000|rowPayoff:1.200000|colPayoff:1.200000 and game
2x2; query probe 1 returns row 0.600000 exact (bad rowPayoffs, bad
colPayoffs, no interior equilibrium, bad probe refused; query before
configure refused). Status reports the equilibrium/game or empty. Config
carries rowPayoffs=/colPayoffs=/result=/game= entries, query history
carries query=probeP:label:value entries. Result: `{name, op, status,
key, value, items, total, count, changed, config, computations}`.
Queryable with `agentts nash-equilibrium list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `NashEquilibriumRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-nash-equilibrium.ts`, section
`nash-equilibrium`: exact, refused named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI cross-process).


### 1.327 kaplan-meier trap (PM sequence 2026-12-24m slice 3)

**What.** `kaplanMeier({name?, op, durations?, events?, probe?})`
durable named configure/query/status, exact Kaplan-Meier survival
estimate over configured durations+events (survival steps journaled,
survival exact, bad durations/events refused named) so an agent
estimates time-to-failure with censoring handled exactly, reconfigure /
query-before-configure refused named per name per run, host-owned and
journaled (`kaplan-meier-configured` / `kaplan-meier-queried` /
`kaplan-meier-status`; a SIGKILL replay returns the stored result
exactly once). Configure durations 1,2,3,4,5, events 1,1,0,1,1
journaling survival
time1:0.800000|time2:0.600000|time4:0.300000|time5:0.000000 and subjects
5; query probe 1 returns time1 0.800000 exact (bad durations, bad
events, bad probe refused; query before configure refused). Status
reports the survival/subjects or empty. Config carries
durations=/events=/result=/subjects= entries, query history carries
query=probeP:timeT:value entries. Result: `{name, op, status, key,
value, items, total, count, changed, config, computations}`. Queryable
with `agentts kaplan-meier list <runId> [--name NAME] [--json]`;
timeline plain words. Bad op/fields, the named refusals above, fields on
the wrong op, secret-named name/field, unknown fields, and direct-trap
garbage refuse named `KaplanMeierRefusal`. Host-owned: the mock adapter
behaves identically.

**State.** Tested (`tests/test-kaplan-meier.ts`, section `kaplan-meier`:
exact, refused named, hostile + direct refusals, SIGKILL cross-shift
exactly-once, mock leg; CLI cross-process).


### 1.328 cubic-spline trap (PM sequence 2026-12-24m slice 4)

**What.** `cubicSpline({name?, op, xs?, ys?, points?, probe?})` durable
named configure/query/status, exact natural cubic spline interpolation
over configured xs+ys+points (interpolated values journaled, values
exact, bad xs/ys/points refused named) so an agent interpolates smooth
curves reproducibly, reconfigure / query-before-configure refused named
per name per run, host-owned and journaled (`cubic-spline-configured` /
`cubic-spline-queried` / `cubic-spline-status`; a SIGKILL replay returns
the stored result exactly once). Configure xs 0,1,2,3, ys 0,1,0,1,
points 0.5,1.5,2.5 journaling values
point1:0.750000|point2:0.500000|point3:0.250000 and knots 4; query probe
1 returns point1 0.750000 exact (bad xs, bad ys, bad points, bad probe
refused; query before configure refused). Status reports the
values/knots or empty. Config carries xs=/ys=/points=/result=/knots=
entries, query history carries query=probeP:pointI:value entries.
Result: `{name, op, status, key, value, items, total, count, changed,
config, computations}`. Queryable with `agentts cubic-spline list
<runId> [--name NAME] [--json]`; timeline plain words. Bad op/fields,
the named refusals above, fields on the wrong op, secret-named
name/field, unknown fields, and direct-trap garbage refuse named
`CubicSplineRefusal`. Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-cubic-spline.ts`, section `cubic-spline`:
exact, refused named, hostile + direct refusals, SIGKILL cross-shift
exactly-once, mock leg; CLI cross-process).


### 1.329 halton-sequence trap (PM sequence 2026-12-24m slice 5)

**What.** `haltonSequence({name?, op, bases?, count?, probe?})` durable
named configure/query/status, exact Halton low-discrepancy points over
configured bases+count (points journaled, points exact, bad bases/count
refused named) so an agent explores parameter space evenly and
reproducibly, reconfigure / query-before-configure refused named per
name per run, host-owned and journaled (`halton-sequence-configured` /
`halton-sequence-queried` / `halton-sequence-status`; a SIGKILL replay
returns the stored result exactly once). Configure bases 2,3, count 4
journaling points
pt1:0.500000,0.333333|pt2:0.250000,0.666667|pt3:0.750000,0.111111|pt4:0.125000,0.444444
and dimensions 2; query probe 1 returns pt1 0.500000 exact (bad bases,
bad count, bad probe refused; query before configure refused). Status
reports the points/dimensions or empty. Config carries
bases=/count=/result=/dimensions= entries, query history carries
query=probeP:ptI:value entries. Result: `{name, op, status, key, value,
items, total, count, changed, config, computations}`. Queryable with
`agentts halton-sequence list <runId> [--name NAME] [--json]`; timeline
plain words. Bad op/fields, the named refusals above, fields on the
wrong op, secret-named name/field, unknown fields, and direct-trap
garbage refuse named `HaltonSequenceRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-halton-sequence.ts`, section
`halton-sequence`: exact, refused named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI cross-process).


### 1.330 differential-evolution trap (PM sequence 2026-12-24m slice 6)

**What.** `differentialEvolution({name?, op, bounds?, coefficients?,
seed?, probe?})` durable named configure/query/status, exact seeded
differential-evolution optimization over configured
bounds+coefficients+seed (best/objective journaled, best exact, bad
bounds/coefficients/seed refused named) so an agent searches continuous
spaces reproducibly, reconfigure / query-before-configure refused named
per name per run, host-owned and journaled
(`differential-evolution-configured` / `differential-evolution-queried`
/ `differential-evolution-status`; a SIGKILL replay returns the stored
result exactly once). Configure bounds 0,4, coefficients 1,-4,5, seed 42
journaling best:2.000000|objective:1.000000 and evaluations 610; query
probe 1 returns best 2.000000 exact (bad bounds, bad coefficients, bad
seed, bad probe refused; query before configure refused). Status reports
the best/evaluations or empty. Config carries
bounds=/coefficients=/seed=/result=/evaluations= entries, query history
carries query=probeP:label:value entries. Result: `{name, op, status,
key, value, items, total, count, changed, config, computations}`.
Queryable with `agentts differential-evolution list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `DifferentialEvolutionRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-differential-evolution.ts`, section
`differential-evolution`: exact, refused named, hostile + direct
refusals, SIGKILL cross-shift exactly-once, mock leg; CLI
cross-process).


### 1.331 cusum-changepoint trap (PM sequence 2026-12-24m slice 7)

**What.** `cusumChangepoint({name?, op, series?, target?, drift?,
threshold?, probe?})` durable named configure/query/status, exact CUSUM
changepoint detection over configured series+target+drift+threshold
(alarm journaled, alarm exact, bad series/target/drift/threshold refused
named) so an agent detects regime shifts in metrics exactly, reconfigure
/ query-before-configure refused named per name per run, host-owned and
journaled (`cusum-changepoint-configured` / `cusum-changepoint-queried`
/ `cusum-changepoint-status`; a SIGKILL replay returns the stored result
exactly once). Configure series 0,0,0,2,2,2,2, target 0, drift 0.5,
threshold 3 journaling alarm:6.000000|plus:6.000000|minus:0.000000 and
samples 7; query probe 1 returns alarm 6.000000 exact (bad series, bad
target, bad drift, bad threshold, bad probe refused; query before
configure refused). Status reports the alarm/samples or empty. Config
carries series=/target=/drift=/threshold=/result=/samples= entries,
query history carries query=probeP:label:value entries. Result: `{name,
op, status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts cusum-changepoint list <runId>
[--name NAME] [--json]`; timeline plain words. Bad op/fields, the named
refusals above, fields on the wrong op, secret-named name/field, unknown
fields, and direct-trap garbage refuse named `CusumChangepointRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-cusum-changepoint.ts`, section
`cusum-changepoint`: exact, refused named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI cross-process).


### 1.332 cohens-kappa trap (PM sequence 2026-12-24n slice 1)

**What.** `cohensKappa({name?, op, raterA?, raterB?, categories?,
probe?})` durable named configure/query/status, exact Cohen's kappa
inter-rater agreement over configured raterA+raterB+categories (kappa
journaled, kappa exact, bad raterA/raterB/categories refused named) so
an agent measures judge agreement beyond chance exactly, reconfigure /
query-before-configure refused named per name per run, host-owned and
journaled (`cohens-kappa-configured` / `cohens-kappa-queried` /
`cohens-kappa-status`; a SIGKILL replay returns the stored result
exactly once). Configure raterA 0,0,1,1,2,2,0,1, raterB 0,1,1,1,2,0,0,1,
categories 3 journaling
kappa:0.609756|observed:0.750000|expected:0.359375 and pairs 8; query
probe 1 returns kappa 0.609756 exact (bad raterA, bad raterB, bad
categories, bad probe refused; query before configure refused). Status
reports the kappa/pairs or empty. Config carries
raterA/raterB/categories/result/pairs= entries, query history carries
query=probeP:label:value entries. Result: `{name, op, status, key,
value, items, total, count, changed, config, computations}`. Queryable
with `agentts cohens-kappa list <runId> [--name NAME] [--json]`;
timeline plain words. Bad op/fields, the named refusals above, fields on
the wrong op, secret-named name/field, unknown fields, and direct-trap
garbage refuse named `CohensKappaRefusal`. Host-owned: the mock adapter
behaves identically.

**State.** Tested (`tests/test-cohens-kappa.ts`, section
`cohens-kappa`: exact, refused named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI cross-process).


### 1.333 benjamini-hochberg trap (PM sequence 2026-12-24n slice 2)

**What.** `benjaminiHochberg({name?, op, pValues?, alpha?, probe?})`
durable named configure/query/status, exact Benjamini-Hochberg
false-discovery q-values over configured pValues+alpha (q-values
journaled, q-values exact, bad pValues/alpha refused named) so an agent
controls false discoveries across many eval comparisons exactly,
reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`benjamini-hochberg-configured` /
`benjamini-hochberg-queried` / `benjamini-hochberg-status`; a SIGKILL
replay returns the stored result exactly once). Configure pValues
0.01,0.04,0.03,0.005,0.2, alpha 0.05 journaling
q1:0.025000|q2:0.050000|q3:0.050000|q4:0.025000|q5:0.200000 and rejected
4; query probe 1 returns q1 0.025000 exact (bad pValues, bad alpha, bad
probe refused; query before configure refused). Status reports the
q-values/rejected or empty. Config carries
pValues/alpha/result/rejected= entries, query history carries
query=probeP:label:value entries. Result: `{name, op, status, key,
value, items, total, count, changed, config, computations}`. Queryable
with `agentts benjamini-hochberg list <runId> [--name NAME] [--json]`;
timeline plain words. Bad op/fields, the named refusals above, fields on
the wrong op, secret-named name/field, unknown fields, and direct-trap
garbage refuse named `BenjaminiHochbergRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-benjamini-hochberg.ts`, section
`benjamini-hochberg`: exact, refused named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI cross-process).


### 1.334 betweenness-centrality trap (PM sequence 2026-12-24n slice 3)

**What.** `betweennessCentrality({name?, op, adjacency?, directed?,
probe?})` durable named configure/query/status, exact Brandes
betweenness centrality over configured adjacency+directed (centralities
journaled, centralities exact, bad adjacency/directed refused named) so
an agent finds bottleneck nodes in a dependency or agent graph exactly,
reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`betweenness-centrality-configured` /
`betweenness-centrality-queried` / `betweenness-centrality-status`; a
SIGKILL replay returns the stored result exactly once). Configure the
5-node path adjacency, directed 0 journaling
node0:0.000000|node1:3.000000|node2:4.000000|node3:3.000000|node4:0.000000
and nodes 5; query probe 1 returns node0 0.000000 exact (bad adjacency,
bad directed, bad probe refused; query before configure refused). Status
reports the centralities/nodes or empty. Config carries
adjacency/directed/result/nodes= entries, query history carries
query=probeP:label:value entries. Result: `{name, op, status, key,
value, items, total, count, changed, config, computations}`. Queryable
with `agentts betweenness-centrality list <runId> [--name NAME]
[--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `BetweennessCentralityRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-betweenness-centrality.ts`, section
`betweenness-centrality`: exact, refused named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI cross-process).


### 1.335 gaussian-mixture trap (PM sequence 2026-12-24n slice 4)

**What.** `gaussianMixture({name?, op, values?, means?, iterations?,
probe?})` durable named configure/query/status, exact 1-D
Gaussian-mixture EM over configured values+means+iterations (component
means/weights/variances journaled, components exact, bad
values/means/iterations refused named) so an agent soft-clusters scores
or latencies reproducibly, reconfigure / query-before-configure refused
named per name per run, host-owned and journaled
(`gaussian-mixture-configured` / `gaussian-mixture-queried` /
`gaussian-mixture-status`; a SIGKILL replay returns the stored result
exactly once). Configure values -2,-1.8,-2.2,2,2.2,1.8, means -1,1,
iterations 20 journaling
mean1:-2.000000|mean2:2.000000|weight1:0.500000|weight2:0.500000|variance1:0.026667|variance2:0.026667
and samples 6; query probe 1 returns mean1 -2.000000 exact (bad values,
bad means, bad iterations, bad probe refused; query before configure
refused). Status reports the components/samples or empty. Config carries
values/means/iterations/result/samples= entries, query history carries
query=probeP:label:value entries. Result: `{name, op, status, key,
value, items, total, count, changed, config, computations}`. Queryable
with `agentts gaussian-mixture list <runId> [--name NAME] [--json]`;
timeline plain words. Bad op/fields, the named refusals above, fields on
the wrong op, secret-named name/field, unknown fields, and direct-trap
garbage refuse named `GaussianMixtureRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-gaussian-mixture.ts`, section
`gaussian-mixture`: exact, refused named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI cross-process).


### 1.336 kendall-tau trap (PM sequence 2026-12-24n slice 5)

**What.** `kendallTau({name?, op, xs?, ys?, probe?})` durable named
configure/query/status, exact Kendall tau-b rank correlation over
configured xs+ys (tau/concordant/discordant journaled, tau exact, bad
xs/ys refused named) so an agent compares judge or retrieval rankings
exactly with ties handled, reconfigure / query-before-configure refused
named per name per run, host-owned and journaled
(`kendall-tau-configured` / `kendall-tau-queried` /
`kendall-tau-status`; a SIGKILL replay returns the stored result exactly
once). Configure xs 1,2,3,4,5, ys 1,3,2,5,4 journaling
tau:0.600000|concordant:8.000000|discordant:2.000000 and pairs 10; query
probe 1 returns tau 0.600000 exact (bad xs, bad ys, bad probe refused;
query before configure refused). Status reports the tau/pairs or empty.
Config carries xs/ys/result/pairs= entries, query history carries
query=probeP:label:value entries. Result: `{name, op, status, key,
value, items, total, count, changed, config, computations}`. Queryable
with `agentts kendall-tau list <runId> [--name NAME] [--json]`; timeline
plain words. Bad op/fields, the named refusals above, fields on the
wrong op, secret-named name/field, unknown fields, and direct-trap
garbage refuse named `KendallTauRefusal`. Host-owned: the mock adapter
behaves identically.

**State.** Tested (`tests/test-kendall-tau.ts`, section
`kendall-tau`: exact, refused named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI cross-process).


### 1.337 local-outlier-factor trap (PM sequence 2026-12-24n slice 6)

**What.** `localOutlierFactor({name?, op, points?, neighbors?, probe?})`
durable named configure/query/status, exact local outlier factor over
configured points+neighbors (per-point factors journaled, factors exact,
bad points/neighbors refused named) so an agent flags anomalous runs or
embeddings relative to local density exactly, reconfigure /
query-before-configure refused named per name per run, host-owned and
journaled (`local-outlier-factor-configured` /
`local-outlier-factor-queried` / `local-outlier-factor-status`; a
SIGKILL replay returns the stored result exactly once). Configure points
(0,0),(0,1),(1,0),(1,1),(0.5,0.5),(10,10), neighbors 2 journaling
lof1:0.967456|lof2:0.967456|lof3:0.967456|lof4:0.967456|lof5:1.108194|lof6:13.789145
and points 6; query probe 1 returns lof1 0.967456 exact (bad points, bad
neighbors, bad probe refused; query before configure refused). Status
reports the factors/points or empty. Config carries
points/neighbors/result/points= entries, query history carries
query=probeP:label:value entries. Result: `{name, op, status, key,
value, items, total, count, changed, config, computations}`. Queryable
with `agentts local-outlier-factor list <runId> [--name NAME] [--json]`;
timeline plain words. Bad op/fields, the named refusals above, fields on
the wrong op, secret-named name/field, unknown fields, and direct-trap
garbage refuse named `LocalOutlierFactorRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-local-outlier-factor.ts`, section
`local-outlier-factor`: exact, refused named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI cross-process).


### 1.338 tabu-search trap (PM sequence 2026-12-24n slice 7)

**What.** `tabuSearch({name?, op, weights?, initial?, tenure?,
iterations?, probe?})` durable named configure/query/status, exact
tabu-search max-cut over configured weights+initial+tenure+iterations
(best partition/cut journaled, cut exact, bad
weights/initial/tenure/iterations refused named) so an agent partitions
work or graphs reproducibly escaping local optima, reconfigure /
query-before-configure refused named per name per run, host-owned and
journaled (`tabu-search-configured` / `tabu-search-queried` /
`tabu-search-status`; a SIGKILL replay returns the stored result exactly
once). Configure the 5-node weights, initial 0,0,0,0,0, tenure 2,
iterations 10 journaling cut:20.000000|best:0,1,0,1,0|moves:10.000000
and nodes 5; query probe 1 returns cut 20.000000 exact (bad weights, bad
initial, bad tenure, bad iterations, bad probe refused; query before
configure refused). Status reports the cut/nodes or empty. Config
carries weights/initial/tenure/iterations/result/nodes= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts tabu-search list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `TabuSearchRefusal`. Host-owned:
the mock adapter behaves identically.

**State.** Tested (`tests/test-tabu-search.ts`, section
`tabu-search`: exact, refused named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI cross-process).


### 1.339 spearman-correlation trap (PM sequence 2026-12-24o slice 1)

**What.** `spearmanCorrelation({name?, op, xs?, ys?, probe?})` durable named
configure/query/status, exact Spearman rank correlation over configured
xs+ys (rho/pairs/tied journaled, rho exact, bad xs/ys refused named) so
an agent compares judge or retrieval rankings monotonically exactly,
reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`spearman-correlation-configured` /
`spearman-correlation-queried` / `spearman-correlation-status`; a
SIGKILL replay returns the stored result exactly once). Configure xs
10,20,20,40,50,60 and ys 3,1,2,2,5,4 journaling
rho:0.544118|pairs:6.000000|tied:4.000000 and pairs 6; query probe 1
returns rho 0.544118 exact (bad xs, bad ys, bad probe refused; query
before configure refused). Status reports the rho/pairs or empty. Config
carries xs/ys/result/pairs= entries, query history carries
query=probeP:label:value entries. Result: `{name, op, status, key,
value, items, total, count, changed, config, computations}`. Queryable
with `agentts spearman-correlation list <runId> [--name NAME] [--json]`;
timeline plain words. Bad op/fields, the named refusals above, fields on
the wrong op, secret-named name/field, unknown fields, and direct-trap
garbage refuse named `SpearmanCorrelationRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-spearman-correlation.ts`, section
`spearman-correlation`: exact, refused named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI cross-process).


### 1.340 wilcoxon-signed-rank trap (PM sequence 2026-12-24o slice 2)

**What.** `wilcoxonSignedRank({name?, op, before?, after?, probe?})` durable named
configure/query/status, exact Wilcoxon signed-rank test over configured
before+after (wplus/wminus/w journaled, w exact, bad before/after
refused named) so an agent tests paired eval improvements exactly
without normality assumptions, reconfigure / query-before-configure
refused named per name per run, host-owned and journaled
(`wilcoxon-signed-rank-configured` / `wilcoxon-signed-rank-queried` /
`wilcoxon-signed-rank-status`; a SIGKILL replay returns the stored
result exactly once). Configure before 5,7,6,8,5,9,7,6 and after
7,7,9,8,8,12,6,10 journaling wplus:20.000000|wminus:1.000000|w:1.000000
and ranked 6; query probe 1 returns wplus 20.000000 exact (bad before,
bad after, bad probe refused; query before configure refused). Status
reports the wplus/ranked or empty. Config carries
before/after/result/ranked= entries, query history carries
query=probeP:label:value entries. Result: `{name, op, status, key,
value, items, total, count, changed, config, computations}`. Queryable
with `agentts wilcoxon-signed-rank list <runId> [--name NAME] [--json]`;
timeline plain words. Bad op/fields, the named refusals above, fields on
the wrong op, secret-named name/field, unknown fields, and direct-trap
garbage refuse named `WilcoxonSignedRankRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-wilcoxon-signed-rank.ts`, section
`wilcoxon-signed-rank`: exact, refused named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI cross-process).


### 1.341 chi-squared-test trap (PM sequence 2026-12-24o slice 3)

**What.** `chiSquaredTest({name?, op, observed?, expected?, probe?})` durable
named configure/query/status, exact chi-squared goodness-of-fit over
configured observed+expected (chi2/df/maxcell journaled, chi2 exact, bad
observed/expected refused named) so an agent tests whether outcome or
category counts match a claimed distribution exactly, reconfigure /
query-before-configure refused named per name per run, host-owned and
journaled (`chi-squared-test-configured` / `chi-squared-test-queried` /
`chi-squared-test-status`; a SIGKILL replay returns the stored result
exactly once). Configure observed 18,22,15,25,20 and expected
20,20,20,20,20 journaling chi2:2.900000|df:4.000000|maxcell:1.250000 and
cells 5; query probe 1 returns chi2 2.900000 exact (bad observed, bad
expected, bad probe refused; query before configure refused). Status
reports the chi2/cells or empty. Config carries
observed/expected/result/cells= entries, query history carries
query=probeP:label:value entries. Result: `{name, op, status, key,
value, items, total, count, changed, config, computations}`. Queryable
with `agentts chi-squared-test list <runId> [--name NAME] [--json]`;
timeline plain words. Bad op/fields, the named refusals above, fields on
the wrong op, secret-named name/field, unknown fields, and direct-trap
garbage refuse named `ChiSquaredTestRefusal`. Host-owned: the mock
adapter behaves identically.

**State.** Tested (`tests/test-chi-squared-test.ts`, section `chi-squared-test`:
exact, refused named, hostile + direct refusals, SIGKILL cross-shift
exactly-once, mock leg; CLI cross-process).


### 1.342 particle-swarm trap (PM sequence 2026-12-24o slice 4)

**What.** `particleSwarm({name?, op, bounds?, coefficients?, seed?, particles?,
iterations?, probe?})` durable named configure/query/status, exact
seeded particle-swarm optimization of the sphere objective over
configured bounds+coefficients+seed+particles+iterations
(best/position/evaluations journaled, best exact, bad
bounds/coefficients/seed/particles/iterations refused named) so an agent
searches continuous spaces reproducibly with a journaled best,
reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`particle-swarm-configured` /
`particle-swarm-queried` / `particle-swarm-status`; a SIGKILL replay
returns the stored result exactly once). Configure bounds -5,5/-5,5,
coefficients 0.7,1.4,1.4, seed 42, particles 12, iterations 25
journaling
best:0.000009|position:-0.001794,-0.002449|evaluations:312.000000 and
dimensions 2; query probe 1 returns best 0.000009 exact (bad bounds, bad
coefficients, bad seed, bad particles, bad iterations, bad probe
refused; query before configure refused). Status reports the
best/dimensions or empty. Config carries
bounds/coefficients/seed/particles/iterations/result/dimensions=
entries, query history carries query=probeP:label:value entries. Result:
`{name, op, status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts particle-swarm list <runId>
[--name NAME] [--json]`; timeline plain words. Bad op/fields, the named
refusals above, fields on the wrong op, secret-named name/field, unknown
fields, and direct-trap garbage refuse named `ParticleSwarmRefusal`.
Host-owned: the mock adapter behaves identically.

**State.** Tested (`tests/test-particle-swarm.ts`, section `particle-swarm`: exact,
refused named, hostile + direct refusals, SIGKILL cross-shift
exactly-once, mock leg; CLI cross-process).


### 1.343 nelder-mead trap (PM sequence 2026-12-24o slice 5)

**What.** `nelderMead({name?, op, start?, step?, coefficients?, iterations?,
probe?})` durable named configure/query/status, exact Nelder-Mead
simplex minimization of the Rosenbrock objective over configured
start+step+coefficients+iterations (best/point/evaluations journaled,
best exact, bad start/step/coefficients/iterations refused named) so an
agent optimizes derivative-free objectives reproducibly with a journaled
best, reconfigure / query-before-configure refused named per name per
run, host-owned and journaled (`nelder-mead-configured` /
`nelder-mead-queried` / `nelder-mead-status`; a SIGKILL replay returns
the stored result exactly once). Configure start -1,1, step 0.5,
coefficients 1,2,0.5,0.5, iterations 40 journaling
best:0.362359|point:0.445361,0.174951|evaluations:74.000000 and
dimensions 2; query probe 1 returns best 0.362359 exact (bad start, bad
step, bad coefficients, bad iterations, bad probe refused; query before
configure refused). Status reports the best/dimensions or empty. Config
carries start/step/coefficients/iterations/result/dimensions= entries,
query history carries query=probeP:label:value entries. Result: `{name,
op, status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts nelder-mead list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `NelderMeadRefusal`. Host-owned:
the mock adapter behaves identically.

**State.** Tested (`tests/test-nelder-mead.ts`, section `nelder-mead`: exact,
refused named, hostile + direct refusals, SIGKILL cross-shift
exactly-once, mock leg; CLI cross-process).


### 1.344 spectral-clustering trap (PM sequence 2026-12-24o slice 6)

**What.** `spectralClustering({name?, op, adjacency?, probe?})` durable named
configure/query/status, exact spectral clustering (normalized Laplacian,
Fiedler sign split) over configured adjacency (cut/labels/fiedler
journaled, cut exact, bad adjacency refused named) so an agent
partitions dependency or agent graphs by connectivity exactly,
reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`spectral-clustering-configured` /
`spectral-clustering-queried` / `spectral-clustering-status`; a SIGKILL
replay returns the stored result exactly once). Configure the 6-node
adjacency (two weight-5 triangles, bridge 2-3 weight 1) journaling
cut:1.000000|labels:1,1,1,0,0,0|fiedler:0.418536,0.418536,0.386853,-0.386853,-0.418536,-0.418536
and nodes 6; query probe 1 returns cut 1.000000 exact (bad adjacency,
bad probe refused; query before configure refused). Status reports the
cut/nodes or empty. Config carries adjacency/result/nodes= entries,
query history carries query=probeP:label:value entries. Result: `{name,
op, status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts spectral-clustering list <runId>
[--name NAME] [--json]`; timeline plain words. Bad op/fields, the named
refusals above, fields on the wrong op, secret-named name/field, unknown
fields, and direct-trap garbage refuse named
`SpectralClusteringRefusal`. Host-owned: the mock adapter behaves
identically.

**State.** Tested (`tests/test-spectral-clustering.ts`, section
`spectral-clustering`: exact, refused named, hostile + direct refusals,
SIGKILL cross-shift exactly-once, mock leg; CLI cross-process).


### 1.345 mean-shift trap (PM sequence 2026-12-24o slice 7)

**What.** `meanShift({name?, op, points?, bandwidth?, iterations?, probe?})`
durable named configure/query/status, exact Gaussian mean-shift
clustering over configured points+bandwidth+iterations
(clusters/centers/largest journaled, clusters exact, bad
points/bandwidth/iterations refused named) so an agent finds density
modes in scores or embeddings reproducibly with journaled centers,
reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`mean-shift-configured` / `mean-shift-queried`
/ `mean-shift-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 8 points (two blobs near 0,0 and 5,5),
bandwidth 1, iterations 50 journaling
clusters:2.000000|centers:0.050155,0.025078,5.025078,5.050155|largest:4.000000
and samples 8; query probe 1 returns clusters 2.000000 exact (bad
points, bad bandwidth, bad iterations, bad probe refused; query before
configure refused). Status reports the clusters/samples or empty. Config
carries points/bandwidth/iterations/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts mean-shift list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `MeanShiftRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-mean-shift.ts`, section `mean-shift`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).


### 1.346 affinity-propagation trap (PM sequence 2026-12-24p slice 1)

**What.** `affinityPropagation({name?, op, points?, preference?, damping?, iterations?, probe?})`
durable named configure/query/status, exact affinity-propagation message passing over configured points+preference+damping+iterations (clusters/exemplars/largest journaled, clusters exact, bad points/preference/damping/iterations refused named) so an agent clusters scores or embeddings around real exemplar points without fixing k in advance, reproducibly with journaled exemplars,
reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`affinity-propagation-configured` / `affinity-propagation-queried`
/ `affinity-propagation-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 8 points (two blobs near 0,0 and 5,5), preference -10, damping 0.5, iterations 100 journaling
clusters:2.000000|exemplars:0.000000,4.000000|largest:4.000000
and samples 8; query probe 1 returns clusters 2.000000 exact (bad
points, bad preference, bad damping, bad iterations, bad probe refused; query before
configure refused). Status reports the clusters/samples or empty. Config
carries points/preference/damping/iterations/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts affinity-propagation list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `AffinityPropagationRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-affinity-propagation.ts`, section `affinity-propagation`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).


### 1.347 gaussian-process trap (PM sequence 2026-12-24p slice 2)

**What.** `gaussianProcess({name?, op, xs?, ys?, targets?, lengthScale?, noise?, probe?})`
durable named configure/query/status, exact Gaussian-process regression (RBF kernel, Cholesky solve) over configured xs+ys+targets+lengthScale+noise (mean/variance/targets journaled, mean exact, bad xs/ys/targets/lengthScale/noise refused named) so an agent predicts metric values at new inputs with calibrated uncertainty, reproducibly with journaled means and variances,
reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`gaussian-process-configured` / `gaussian-process-queried`
/ `gaussian-process-status`; a SIGKILL replay returns the stored result
exactly once). Configure xs 0,1,2,3, ys 0,1,0.5,1.5, targets 0.5,1.5,2.5, lengthScale 1, noise 0.01 journaling
mean:0.693251,0.723074,0.870984|variance:0.022730,0.017485,0.022730|targets:3.000000
and samples 4; query probe 1 returns mean 0.693251 exact (bad
xs, bad ys, bad targets, bad lengthScale, bad noise, bad probe refused; query before
configure refused). Status reports the mean/samples or empty. Config
carries xs/ys/targets/lengthScale/noise/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts gaussian-process list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `GaussianProcessRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-gaussian-process.ts`, section `gaussian-process`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).


### 1.348 birch-clustering trap (PM sequence 2026-12-24p slice 3)

**What.** `birchClustering({name?, op, points?, threshold?, probe?})`
durable named configure/query/status, exact BIRCH CF-tree clustering over configured points+threshold (clusters/centroids/largest journaled, clusters exact, bad points/threshold refused named) so an agent summarises a stream of scores or embeddings into clustering features in one pass, reproducibly with journaled centroids,
reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`birch-clustering-configured` / `birch-clustering-queried`
/ `birch-clustering-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 8 points (two blobs near 0,0 and 5,5), threshold 0.5 journaling
clusters:2.000000|centroids:0.050000,0.025000,5.025000,5.050000|largest:4.000000
and samples 8; query probe 1 returns clusters 2.000000 exact (bad
points, bad threshold, bad probe refused; query before
configure refused). Status reports the clusters/samples or empty. Config
carries points/threshold/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts birch-clustering list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `BirchClusteringRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-birch-clustering.ts`, section `birch-clustering`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).


### 1.349 hdbscan trap (PM sequence 2026-12-24p slice 4)

**What.** `hdbscan({name?, op, points?, minClusterSize?, minSamples?, probe?})`
durable named configure/query/status, exact HDBSCAN (mutual reachability, MST, condensed tree, stability selection) over configured points+minClusterSize+minSamples (clusters/labels/noise journaled, clusters exact, bad points/minClusterSize/minSamples refused named) so an agent finds variable-density clusters in scores or embeddings and labels noise points, reproducibly with journaled labels,
reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`hdbscan-configured` / `hdbscan-queried`
/ `hdbscan-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 9 points (two blobs near 0,0 and 3,3 plus noise at 10,10), minClusterSize 3, minSamples 2 journaling
clusters:2.000000|labels:0.000000,0.000000,0.000000,0.000000,1.000000,1.000000,1.000000,1.000000,-1.000000|noise:1.000000
and samples 9; query probe 1 returns clusters 2.000000 exact (bad
points, bad minClusterSize, bad minSamples, bad probe refused; query before
configure refused). Status reports the clusters/samples or empty. Config
carries points/minClusterSize/minSamples/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts hdbscan list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `HdbscanRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-hdbscan.ts`, section `hdbscan`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).


### 1.350 local-linear-embedding trap (PM sequence 2026-12-24p slice 5)

**What.** `localLinearEmbedding({name?, op, points?, neighbors?, dimensions?, probe?})`
durable named configure/query/status, exact locally linear embedding over configured points+neighbors+dimensions (dimensions/embedding/eigenvalues journaled, dimensions exact, bad points/neighbors/dimensions refused named) so an agent reduces embedding dimensionality while preserving local geometry, reproducibly with journaled coordinates,
reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`local-linear-embedding-configured` / `local-linear-embedding-queried`
/ `local-linear-embedding-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 8 curve points, neighbors 3, dimensions 2 journaling
dimensions:2.000000|embedding:-0.446145,0.634953,-0.366763,0.154250,-0.264052,-0.226428,-0.137888,-0.414870,0.012177,-0.396478,0.187643,-0.206420,0.390883,0.075276,0.624144,0.379715|eigenvalues:0.000000,0.003030
and samples 8; query probe 1 returns dimensions 2.000000 exact (bad
points, bad neighbors, bad dimensions, bad probe refused; query before
configure refused). Status reports the dimensions/samples or empty. Config
carries points/neighbors/dimensions/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts local-linear-embedding list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `LocalLinearEmbeddingRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-local-linear-embedding.ts`, section `local-linear-embedding`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).


### 1.351 k-medoids trap (PM sequence 2026-12-24p slice 6)

**What.** `kMedoids({name?, op, points?, clusters?, iterations?, probe?})`
durable named configure/query/status, exact k-medoids (PAM alternate) over configured points+clusters+iterations (clusters/medoids/cost journaled, clusters exact, bad points/clusters/iterations refused named) so an agent clusters scores or embeddings around real representative points robustly, reproducibly with journaled medoids and cost,
reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`k-medoids-configured` / `k-medoids-queried`
/ `k-medoids-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 8 points (two blobs near 0,0 and 5,5), clusters 2, iterations 20 journaling
clusters:2.000000|medoids:0.000000,4.000000|cost:1.341641
and samples 8; query probe 1 returns clusters 2.000000 exact (bad
points, bad clusters, bad iterations, bad probe refused; query before
configure refused). Status reports the clusters/samples or empty. Config
carries points/clusters/iterations/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts k-medoids list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `KMedoidsRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-k-medoids.ts`, section `k-medoids`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).


### 1.352 fuzzy-c-means trap (PM sequence 2026-12-24p slice 7)

**What.** `fuzzyCMeans({name?, op, points?, clusters?, fuzzifier?, iterations?, probe?})`
durable named configure/query/status, exact fuzzy c-means over configured points+clusters+fuzzifier+iterations (clusters/centers/objective journaled, clusters exact, bad points/clusters/fuzzifier/iterations refused named) so an agent soft-clusters scores or embeddings with graded membership, reproducibly with journaled centers and objective,
reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`fuzzy-c-means-configured` / `fuzzy-c-means-queried`
/ `fuzzy-c-means-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 8 points (two blobs near 0,0 and 5,5), clusters 2, fuzzifier 2, iterations 100 journaling
clusters:2.000000|centers:0.050015,0.025004,5.025009,5.050010|objective:0.274742
and samples 8; query probe 1 returns clusters 2.000000 exact (bad
points, bad clusters, bad fuzzifier, bad iterations, bad probe refused; query before
configure refused). Status reports the clusters/samples or empty. Config
carries points/clusters/fuzzifier/iterations/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts fuzzy-c-means list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `FuzzyCMeansRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-fuzzy-c-means.ts`, section `fuzzy-c-means`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.353 optics-clustering trap (PM sequence 2026-12-24q slice 1)

**What.** `opticsClustering({name?, op, points?, epsilon?, minPoints?, probe?})`
durable named configure/query/status, exact OPTICS density ordering with epsilon extraction over configured points+epsilon+minPoints (clusters/labels/noise journaled, clusters exact, bad points/epsilon/minPoints refused named) so an agent finds density clusters in scores or embeddings and labels noise points without fixing k in advance, reproducibly with journaled labels, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`optics-clustering-configured` / `optics-clustering-queried`
/ `optics-clustering-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 9 points (two blobs near 0,0 and 5,5 plus a far noise point), epsilon 1, minPoints 3 journaling
clusters:2.000000|labels:0.000000,0.000000,0.000000,0.000000,1.000000,1.000000,1.000000,1.000000,-1.000000|noise:1.000000
and samples 9; query probe 1 returns clusters 2.000000 exact (bad
points, bad epsilon, bad minPoints, bad probe refused; query before
configure refused). Status reports the clusters/samples or empty. Config
carries points/epsilon/minPoints/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts optics-clustering list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `OpticsClusteringRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-optics-clustering.ts`, section `optics-clustering`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.354 kernel-pca trap (PM sequence 2026-12-24q slice 2)

**What.** `kernelPca({name?, op, points?, gamma?, dimensions?, probe?})`
durable named configure/query/status, exact kernel PCA (centered RBF kernel, Jacobi eigendecomposition) over configured points+gamma+dimensions (dimensions/eigenvalues/projection journaled, dimensions exact, bad points/gamma/dimensions refused named) so an agent reduces nonlinear embedding structure to a few coordinates, reproducibly with journaled eigenvalues and projection, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`kernel-pca-configured` / `kernel-pca-queried`
/ `kernel-pca-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 8 points (two blobs near 0,0 and 5,5), gamma 0.1, dimensions 2 journaling
dimensions:2.000000|eigenvalues:0.493167,0.002506|projection:0.704846,-0.000528,0.701532,0.001501,0.700868,0.070239,0.701781,-0.071219,-0.704117,0.000416,-0.701112,-0.070383,-0.700084,0.071290,-0.703713,-0.001316
and samples 8; query probe 1 returns dimensions 2.000000 exact (bad
points, bad gamma, bad dimensions, bad probe refused; query before
configure refused). Status reports the dimensions/samples or empty. Config
carries points/gamma/dimensions/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts kernel-pca list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `KernelPcaRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-kernel-pca.ts`, section `kernel-pca`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.355 non-negative-matrix-factorization trap (PM sequence 2026-12-24q slice 3)

**What.** `nonNegativeMatrixFactorization({name?, op, matrix?, rank?, iterations?, probe?})`
durable named configure/query/status, exact non-negative matrix factorization (Lee-Seung multiplicative updates) over configured matrix+rank+iterations (rank/error/factors journaled, rank exact, bad matrix/rank/iterations refused named) so an agent factors count or score matrices into interpretable non-negative parts, reproducibly with journaled factors and reconstruction error, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`non-negative-matrix-factorization-configured` / `non-negative-matrix-factorization-queried`
/ `non-negative-matrix-factorization-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 4x3 count matrix, rank 2, iterations 100 journaling
rank:2.000000|error:3.156074|factors:3.052719,0.291828,2.057680,0.528256,0.098817,2.823660,0.307088,3.114149,1.727979,0.526544,0.112779,0.062876,0.926329,1.371532
and samples 4; query probe 1 returns rank 2.000000 exact (bad
matrix, bad rank, bad iterations, bad probe refused; query before
configure refused). Status reports the rank/samples or empty. Config
carries matrix/rank/iterations/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts non-negative-matrix-factorization list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `NonNegativeMatrixFactorizationRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-non-negative-matrix-factorization.ts`, section `non-negative-matrix-factorization`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.356 latent-dirichlet-allocation trap (PM sequence 2026-12-24q slice 4)

**What.** `latentDirichletAllocation({name?, op, documents?, topics?, alpha?, beta?, iterations?, seed?, probe?})`
durable named configure/query/status, exact latent Dirichlet allocation (collapsed Gibbs sampling, seeded) over configured documents+topics+alpha+beta+iterations+seed (topics/perplexity/counts journaled, topics exact, bad documents/topics/alpha/beta/iterations/seed refused named) so an agent discovers topics in document or outcome counts reproducibly from a seed, with journaled perplexity and per-document topic counts, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`latent-dirichlet-allocation-configured` / `latent-dirichlet-allocation-queried`
/ `latent-dirichlet-allocation-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 4 documents over 6 words, topics 2, alpha 0.1, beta 0.01, iterations 50, seed 42 journaling
topics:2.000000|perplexity:3.431345|counts:9.000000,1.000000,10.000000,0.000000,1.000000,10.000000,1.000000,13.000000
and samples 4; query probe 1 returns topics 2.000000 exact (bad
documents, bad topics, bad alpha, bad beta, bad iterations, bad seed, bad probe refused; query before
configure refused). Status reports the topics/samples or empty. Config
carries documents/topics/alpha/beta/iterations/seed/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts latent-dirichlet-allocation list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `LatentDirichletAllocationRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-latent-dirichlet-allocation.ts`, section `latent-dirichlet-allocation`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.357 isomap trap (PM sequence 2026-12-24q slice 5)

**What.** `isomap({name?, op, points?, neighbors?, dimensions?, probe?})`
durable named configure/query/status, exact Isomap (kNN graph, Floyd geodesics, classical MDS) over configured points+neighbors+dimensions (dimensions/eigenvalues/embedding journaled, dimensions exact, bad points/neighbors/dimensions refused named) so an agent unfolds manifold embedding structure by geodesic distance, reproducibly with journaled eigenvalues and embedding, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`isomap-configured` / `isomap-queried`
/ `isomap-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 8 points along a curve, neighbors 3, dimensions 2 journaling
dimensions:2.000000|eigenvalues:134.941198,0.148788|embedding:-5.144699,0.270283,-4.209213,-0.128420,-3.050450,-0.234366,-1.650330,0.025334,0.069645,-0.005025,2.123573,0.051359,4.540545,0.030346,7.320929,-0.009512
and samples 8; query probe 1 returns dimensions 2.000000 exact (bad
points, bad neighbors, bad dimensions, bad probe refused; query before
configure refused). Status reports the dimensions/samples or empty. Config
carries points/neighbors/dimensions/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts isomap list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `IsomapRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-isomap.ts`, section `isomap`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.358 diffusion-map trap (PM sequence 2026-12-24q slice 6)

**What.** `diffusionMap({name?, op, points?, bandwidth?, dimensions?, steps?, probe?})`
durable named configure/query/status, exact diffusion map (normalized Gaussian kernel eigendecomposition) over configured points+bandwidth+dimensions+steps (dimensions/eigenvalues/embedding journaled, dimensions exact, bad points/bandwidth/dimensions/steps refused named) so an agent embeds scores or embeddings by diffusion geometry, reproducibly with journaled eigenvalues and embedding, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`diffusion-map-configured` / `diffusion-map-queried`
/ `diffusion-map-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 8 points (two blobs near 0,0 and 5,5), bandwidth 1, dimensions 2, steps 1 journaling
dimensions:2.000000|eigenvalues:1.000000,0.024838|embedding:-0.179795,0.000000,-0.179795,0.000000,-0.179795,-0.006626,-0.179795,0.006626,0.179805,0.000000,0.179805,0.006050,0.179805,-0.006050,0.179805,0.000000
and samples 8; query probe 1 returns dimensions 2.000000 exact (bad
points, bad bandwidth, bad dimensions, bad steps, bad probe refused; query before
configure refused). Status reports the dimensions/samples or empty. Config
carries points/bandwidth/dimensions/steps/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts diffusion-map list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `DiffusionMapRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-diffusion-map.ts`, section `diffusion-map`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.359 truncated-svd trap (PM sequence 2026-12-24q slice 7)

**What.** `truncatedSvd({name?, op, matrix?, rank?, probe?})`
durable named configure/query/status, exact truncated SVD (Gram eigendecomposition) over configured matrix+rank (rank/singular/error journaled, rank exact, bad matrix/rank refused named) so an agent compresses score or embedding matrices to a low-rank approximation, reproducibly with journaled singular values and reconstruction error, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`truncated-svd-configured` / `truncated-svd-queried`
/ `truncated-svd-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 4x3 matrix, rank 2 journaling
rank:2.000000|singular:5.830952,4.000000|error:3.162278
and samples 4; query probe 1 returns rank 2.000000 exact (bad
matrix, bad rank, bad probe refused; query before
configure refused). Status reports the rank/samples or empty. Config
carries matrix/rank/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts truncated-svd list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `TruncatedSvdRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-truncated-svd.ts`, section `truncated-svd`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.360 t-sne trap (PM sequence 2026-12-24r slice 1)

**What.** `tSne({name?, op, points?, perplexity?, iterations?, seed?, probe?})`
durable named configure/query/status, exact t-SNE (perplexity-calibrated affinities, deterministic seeded init, gradient descent) over configured points+perplexity+iterations+seed (perplexity/kl/embedding journaled, perplexity exact, bad points/perplexity/iterations/seed refused named) so an agent embeds score or embedding clusters in 2D, reproducibly from a seed, with journaled KL divergence and embedding, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`t-sne-configured` / `t-sne-queried`
/ `t-sne-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 8 points, perplexity 2, iterations 250, seed 42 journaling
perplexity:2.000000|kl:0.092826|embedding:-3.253509,4.502457,-2.333618,5.169161,-4.293288,5.314800,-2.806343,3.262551,3.397300,-4.862385,4.126926,-5.962253,3.364996,-3.543761,2.315120,-5.207732
and samples 8; query probe 1 returns perplexity 2.000000 exact (bad
points, bad perplexity, bad iterations, bad seed, bad probe refused; query before
configure refused). Status reports the perplexity/samples or empty. Config
carries points/perplexity/iterations/seed/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts t-sne list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `TSneRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-t-sne.ts`, section `t-sne`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.361 umap trap (PM sequence 2026-12-24r slice 2)

**What.** `umap({name?, op, points?, neighbors?, epochs?, seed?, probe?})`
durable named configure/query/status, exact UMAP-style fuzzy simplicial set + deterministic seeded gradient embedding over configured points+neighbors+epochs+seed (neighbors/loss/embedding journaled, neighbors exact, bad points/neighbors/epochs/seed refused named) so an agent embeds manifold structure preserving local neighborhoods, reproducibly from a seed, with journaled cross-entropy loss and embedding, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`umap-configured` / `umap-queried`
/ `umap-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 8 points, neighbors 3, epochs 200, seed 42 journaling
neighbors:3.000000|loss:0.307852|embedding:0.223597,1.534808,0.167985,1.615590,-0.047744,1.248182,0.593525,1.688515,0.103564,-1.597741,-1.433929,-0.351599,0.332960,-1.753819,-0.019956,-1.521000
and samples 8; query probe 1 returns neighbors 3.000000 exact (bad
points, bad neighbors, bad epochs, bad seed, bad probe refused; query before
configure refused). Status reports the neighbors/samples or empty. Config
carries points/neighbors/epochs/seed/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts umap list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `UmapRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-umap.ts`, section `umap`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.362 self-organizing-map trap (PM sequence 2026-12-24r slice 3)

**What.** `selfOrganizingMap({name?, op, points?, gridWidth?, gridHeight?, iterations?, seed?, probe?})`
durable named configure/query/status, exact Kohonen self-organizing map training over configured points+gridWidth+gridHeight+iterations+seed (units/error/weights journaled, units exact, bad points/gridWidth/gridHeight/iterations/seed refused named) so an agent maps scores or embeddings onto a topology-preserving grid, reproducibly from a seed, with journaled quantization error and unit weights, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`self-organizing-map-configured` / `self-organizing-map-queried`
/ `self-organizing-map-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 8 points, gridWidth 2, gridHeight 2, iterations 200, seed 42 journaling
units:4.000000|error:0.171302|weights:5.024416,5.053939,2.538248,2.538057,2.535855,2.535993,0.050114,0.022399
and samples 8; query probe 1 returns units 4.000000 exact (bad
points, bad gridWidth, bad gridHeight, bad iterations, bad seed, bad probe refused; query before
configure refused). Status reports the units/samples or empty. Config
carries points/gridWidth/gridHeight/iterations/seed/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts self-organizing-map list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `SelfOrganizingMapRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-self-organizing-map.ts`, section `self-organizing-map`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.363 independent-component-analysis trap (PM sequence 2026-12-24r slice 4)

**What.** `independentComponentAnalysis({name?, op, matrix?, components?, iterations?, probe?})`
durable named configure/query/status, exact FastICA (whitening, tanh contrast, symmetric decorrelation) over configured matrix+components+iterations (components/contrast/sources journaled, components exact, bad matrix/components/iterations refused named) so an agent separates mixed signal sources into independent components, reproducibly with journaled contrast and source signals, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`independent-component-analysis-configured` / `independent-component-analysis-queried`
/ `independent-component-analysis-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 8x3 matrix, components 2, iterations 100 journaling
components:2.000000|contrast:0.420275|sources:0.834588,-0.281441,-1.093633,0.901921,-1.178218,1.303704,-1.245551,0.758629,0.436506,1.384122,-0.832466,-1.304015,-0.990884,-0.670456,0.749636,1.227557
and samples 8; query probe 1 returns components 2.000000 exact (bad
matrix, bad components, bad iterations, bad probe refused; query before
configure refused). Status reports the components/samples or empty. Config
carries matrix/components/iterations/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts independent-component-analysis list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `IndependentComponentAnalysisRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-independent-component-analysis.ts`, section `independent-component-analysis`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.364 linear-discriminant-analysis trap (PM sequence 2026-12-24r slice 5)

**What.** `linearDiscriminantAnalysis({name?, op, points?, labels?, dimensions?, probe?})`
durable named configure/query/status, exact Fisher linear discriminant analysis (within/between scatter, generalized eigendecomposition) over configured points+labels+dimensions (dimensions/eigenvalues/projection journaled, dimensions exact, bad points/labels/dimensions refused named) so an agent projects labeled outcomes onto maximally separating axes, reproducibly with journaled eigenvalues and projection, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`linear-discriminant-analysis-configured` / `linear-discriminant-analysis-queried`
/ `linear-discriminant-analysis-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 9 points, labels [0,0,0,1,1,1,2,2,2], dimensions 2 journaling
dimensions:2.000000|eigenvalues:159.441480,17.560630|projection:-0.387910,-3.029906,-0.395468,-2.359991,0.239661,-3.196399,-2.674224,1.552303,-2.681782,2.222219,-2.801325,0.934015,2.915591,1.262038,2.996966,1.971971,2.788490,0.643750
and samples 9; query probe 1 returns dimensions 2.000000 exact (bad
points, bad labels, bad dimensions, bad probe refused; query before
configure refused). Status reports the dimensions/samples or empty. Config
carries points/labels/dimensions/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts linear-discriminant-analysis list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `LinearDiscriminantAnalysisRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-linear-discriminant-analysis.ts`, section `linear-discriminant-analysis`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.365 elastic-net trap (PM sequence 2026-12-24r slice 6)

**What.** `elasticNet({name?, op, matrix?, targets?, lambda?, alpha?, iterations?, probe?})`
durable named configure/query/status, exact elastic-net coordinate descent over configured matrix+targets+lambda+alpha+iterations (lambda/weights/error journaled, lambda exact, bad matrix/targets/lambda/alpha/iterations refused named) so an agent fits sparse-stable regression weights, reproducibly with journaled weights and root-mean-square error, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`elastic-net-configured` / `elastic-net-queried`
/ `elastic-net-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 6x3 matrix, targets [3,2,4,5,6,4], lambda 0.1, alpha 0.5, iterations 200 journaling
lambda:0.100000|weights:1.296345,0.834659,0.481515|error:0.435313
and samples 6; query probe 1 returns lambda 0.100000 exact (bad
matrix, bad targets, bad lambda, bad alpha, bad iterations, bad probe refused; query before
configure refused). Status reports the lambda/samples or empty. Config
carries matrix/targets/lambda/alpha/iterations/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts elastic-net list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `ElasticNetRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-elastic-net.ts`, section `elastic-net`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.366 cox-proportional-hazards trap (PM sequence 2026-12-24r slice 7)

**What.** `coxProportionalHazards({name?, op, times?, events?, covariates?, iterations?, probe?})`
durable named configure/query/status, exact Cox proportional-hazards partial-likelihood Newton fit over configured times+events+covariates+iterations (subjects/coefficients/hazard/loglik journaled, subjects exact, bad times/events/covariates/iterations refused named) so an agent estimates hazard ratios for time-to-failure outcomes, reproducibly with journaled coefficients, hazard ratios and log partial likelihood, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`cox-proportional-hazards-configured` / `cox-proportional-hazards-queried`
/ `cox-proportional-hazards-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 8 subjects, times/events/covariates as in the workflow, iterations 50 journaling
subjects:8.000000|coefficients:1.592997,3.629933|hazard:4.918470,37.710283|loglik:-5.202173
and samples 8; query probe 1 returns subjects 8.000000 exact (bad
times, bad events, bad covariates, bad iterations, bad probe refused; query before
configure refused). Status reports the subjects/samples or empty. Config
carries times/events/covariates/iterations/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts cox-proportional-hazards list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `CoxProportionalHazardsRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-cox-proportional-hazards.ts`, section `cox-proportional-hazards`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.367 metropolis-hastings trap (PM sequence 2026-12-24s slice 1)

**What.** `metropolisHastings({name?, op, means?, sds?, weights?, proposal?, iterations?, seed?, probe?})`
durable named configure/query/status, exact Metropolis-Hastings MCMC (Gaussian-mixture target, seeded random-walk proposals, burn-in) over configured means+sds+weights+proposal+iterations+seed (draws/accepted/mean/sd journaled, draws exact, bad means/sds/weights/proposal/iterations/seed refused named) so an agent estimates posterior expectations from a mixture target, reproducibly with journaled accepted rate, posterior mean and standard deviation, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`metropolis-hastings-configured` / `metropolis-hastings-queried`
/ `metropolis-hastings-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 2-component mixture, means/sds/weights as in the workflow, proposal 1.2, iterations 4000, seed 42 journaling
draws:4000.000000|accepted:0.642750|mean:0.766670|sd:2.671137
and samples 4000; query probe 1 returns draws 4000.000000 exact (bad
means, sds, weights, proposal, iterations, seed, bad probe refused; query before
configure refused). Status reports the draws/samples or empty. Config
carries means/sds/weights/proposal/iterations/seed/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts metropolis-hastings list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `MetropolisHastingsRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-metropolis-hastings.ts`, section `metropolis-hastings`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.368 multidimensional-scaling trap (PM sequence 2026-12-24s slice 2)

**What.** `multidimensionalScaling({name?, op, points?, dimensions?, probe?})`
durable named configure/query/status, exact classical multidimensional scaling (double-centered distances, Jacobi eigendecomposition) over configured points+dimensions (dimensions/eigenvalues/stress/embedding journaled, dimensions exact, bad points/dimensions refused named) so an agent embeds dissimilarity structure in low dimensions, reproducibly with journaled eigenvalues, stress and embedding coordinates, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`multidimensional-scaling-configured` / `multidimensional-scaling-queried`
/ `multidimensional-scaling-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 6 points as in the workflow, dimensions 2 journaling
dimensions:2.000000|eigenvalues:10.730973,5.524858|stress:0.029413|embedding:-1.749939,-0.517758/-1.201847,0.342187/-0.542660,-1.062770/1.131887,0.199073/0.217496,1.829318/2.145064,-0.790050
and samples 6; query probe 1 returns dimensions 2.000000 exact (bad
points, dimensions, bad probe refused; query before
configure refused). Status reports the dimensions/samples or empty. Config
carries points/dimensions/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts multidimensional-scaling list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `MultidimensionalScalingRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-multidimensional-scaling.ts`, section `multidimensional-scaling`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.369 quantile-regression trap (PM sequence 2026-12-24s slice 3)

**What.** `quantileRegression({name?, op, matrix?, targets?, tau?, iterations?, probe?})`
durable named configure/query/status, exact quantile regression (pinball loss, iteratively reweighted least squares) over configured matrix+targets+tau+iterations (tau/weights/loss journaled, tau exact, bad matrix/targets/tau/iterations refused named) so an agent fits conditional-quantile weights robust to outliers, reproducibly with journaled weights and mean pinball loss, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`quantile-regression-configured` / `quantile-regression-queried`
/ `quantile-regression-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 8 rows, matrix/targets as in the workflow, tau 0.9, iterations 100 journaling
tau:0.900000|weights:1.099967,1.200000|loss:0.061255
and samples 8; query probe 1 returns tau 0.900000 exact (bad
matrix, targets, tau, iterations, bad probe refused; query before
configure refused). Status reports the tau/samples or empty. Config
carries matrix/targets/tau/iterations/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts quantile-regression list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `QuantileRegressionRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-quantile-regression.ts`, section `quantile-regression`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.370 monte-carlo-tree-search trap (PM sequence 2026-12-24s slice 4)

**What.** `monteCarloTreeSearch({name?, op, children?, values?, exploration?, iterations?, seed?, probe?})`
durable named configure/query/status, exact UCT Monte Carlo tree search (seeded rollouts) over configured children+values+exploration+iterations+seed (iterations/best/visits/values journaled, iterations exact, bad children/values/exploration/iterations/seed refused named) so an agent picks the best planning move from a game tree, reproducibly with journaled best move, root-child visits and mean values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`monte-carlo-tree-search-configured` / `monte-carlo-tree-search-queried`
/ `monte-carlo-tree-search-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 13-node tree, children/values as in the workflow, exploration 1.4, iterations 500, seed 7 journaling
iterations:500.000000|best:1.000000|visits:382.000000,89.000000,29.000000|values:0.841885,0.647753,0.363793
and samples 13; query probe 1 returns iterations 500.000000 exact (bad
children, values, exploration, iterations, seed, bad probe refused; query before
configure refused). Status reports the iterations/samples or empty. Config
carries children/values/exploration/iterations/seed/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts monte-carlo-tree-search list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `MonteCarloTreeSearchRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-monte-carlo-tree-search.ts`, section `monte-carlo-tree-search`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.371 bayesian-optimization trap (PM sequence 2026-12-24s slice 5)

**What.** `bayesianOptimization({name?, op, candidates?, values?, observed?, lengthscale?, iterations?, probe?})`
durable named configure/query/status, exact Bayesian optimization (GP posterior, expected-improvement acquisition) over configured candidates+values+observed+lengthscale+iterations (iterations/best/bestvalue/chosen journaled, iterations exact, bad candidates/values/observed/lengthscale/iterations refused named) so an agent chooses the next expensive evaluation, reproducibly with journaled best candidate, best value and chosen sequence, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`bayesian-optimization-configured` / `bayesian-optimization-queried`
/ `bayesian-optimization-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 11 candidates, candidates/values/observed as in the workflow, lengthscale 1, iterations 4 journaling
iterations:4.000000|best:4.000000|bestvalue:2.200000|chosen:8.000000,7.000000,2.000000,9.000000
and samples 11; query probe 1 returns iterations 4.000000 exact (bad
candidates, values, observed, lengthscale, iterations, bad probe refused; query before
configure refused). Status reports the iterations/samples or empty. Config
carries candidates/values/observed/lengthscale/iterations/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts bayesian-optimization list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `BayesianOptimizationRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-bayesian-optimization.ts`, section `bayesian-optimization`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.372 kolmogorov-smirnov trap (PM sequence 2026-12-24s slice 6)

**What.** `kolmogorovSmirnov({name?, op, sampleA?, sampleB?, probe?})`
durable named configure/query/status, exact two-sample Kolmogorov-Smirnov test (ECDF statistic, asymptotic p-value) over configured sampleA+sampleB (sizes/statistic/pvalue/critical journaled, sizes exact, bad sampleA/sampleB refused named) so an agent tests whether two outcome distributions differ, reproducibly with journaled statistic, p-value and critical value, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`kolmogorov-smirnov-configured` / `kolmogorov-smirnov-queried`
/ `kolmogorov-smirnov-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 8+9 samples, sampleA/sampleB as in the workflow journaling
sizes:8.000000,9.000000|statistic:0.666667|pvalue:0.023923|critical:0.659869
and samples 17; query probe 1 returns sizes 8.000000 exact (bad
sampleA, sampleB, bad probe refused; query before
configure refused). Status reports the sizes/samples or empty. Config
carries sampleA/sampleB/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts kolmogorov-smirnov list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `KolmogorovSmirnovRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-kolmogorov-smirnov.ts`, section `kolmogorov-smirnov`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.373 word2vec trap (PM sequence 2026-12-24s slice 7)

**What.** `word2vec({name?, op, corpus?, window?, dimensions?, negatives?, iterations?, seed?, probe?})`
durable named configure/query/status, exact word2vec skip-gram negative sampling (seeded SGD) over configured corpus+window+dimensions+negatives+iterations+seed (vocabulary/loss/norm/similarity journaled, vocabulary exact, bad corpus/window/dimensions/negatives/iterations/seed refused named) so an agent learns token embeddings from a corpus, reproducibly with journaled mean loss, embedding norm and nearest-neighbor similarity, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`word2vec-configured` / `word2vec-queried`
/ `word2vec-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 24-token corpus as in the workflow, window 2, dimensions 4, negatives 3, iterations 100, seed 11 journaling
vocabulary:6.000000|loss:0.587671|norm:1.385932|similarity:0.853137
and samples 24; query probe 1 returns vocabulary 6.000000 exact (bad
corpus, window, dimensions, negatives, iterations, seed, bad probe refused; query before
configure refused). Status reports the vocabulary/samples or empty. Config
carries corpus/window/dimensions/negatives/iterations/seed/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts word2vec list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `Word2vecRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-word2vec.ts`, section `word2vec`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).

### 1.374 fisher-exact trap (PM sequence 2026-12-24t slice 1)

**What.** `fisherExact({name?, op, a?, b?, c?, d?, probe?})`
durable named configure/query/status, exact Fisher exact test (hypergeometric recurrence, two-sided p-value, odds and risk ratios) over configured a+b+c+d (total/oddsratio/pvalue/riskratio journaled, total exact, bad a/b/c/d refused named) so an agent tests whether a 2x2 outcome table shows association, reproducibly with journaled odds ratio, p-value and risk ratio, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`fisher-exact-configured` / `fisher-exact-queried`
/ `fisher-exact-status`; a SIGKILL replay returns the stored result
exactly once). Configure a 8, b 2, c 1, d 9 journaling
total:20.000000|oddsratio:36.000000|pvalue:0.005477|riskratio:8.000000
and samples=20; query probe 1 returns total 20.000000 exact (bad
a, b, c, d, bad probe refused; query before
configure refused). Status reports the total/samples or empty. Config
carries a/b/c/d/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts fisher-exact list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `FisherExactRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-fisher-exact.ts`, section `fisher-exact`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).

### 1.375 one-way-anova trap (PM sequence 2026-12-24t slice 2)

**What.** `oneWayAnova({name?, op, groups?, alpha?, probe?})`
durable named configure/query/status, exact one-way ANOVA (F statistic, incomplete-beta p-value, eta-squared) over configured groups+alpha (groups/f/pvalue/eta/significant journaled, groups exact, bad groups/alpha refused named) so an agent tests whether group outcome means differ, reproducibly with journaled F statistic, p-value and eta-squared, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`one-way-anova-configured` / `one-way-anova-queried`
/ `one-way-anova-status`; a SIGKILL replay returns the stored result
exactly once). Configure groups [[5, 6, 7, 6], [8, 9, 8, 10], [4, 5, 4, 5]], alpha 0.05 journaling
groups:3.000000|f:29.086957|pvalue:0.000118|eta:0.866019|significant:1.000000
and samples=12; query probe 1 returns groups 3.000000 exact (bad
groups, alpha, bad probe refused; query before
configure refused). Status reports the groups/samples or empty. Config
carries groups/alpha/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts one-way-anova list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `OneWayAnovaRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-one-way-anova.ts`, section `one-way-anova`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).

### 1.376 quadratic-discriminant-analysis trap (PM sequence 2026-12-24t slice 3)

**What.** `quadraticDiscriminantAnalysis({name?, op, points?, labels?, target?, regularization?, probe?})`
durable named configure/query/status, exact quadratic discriminant analysis (per-class Gaussian covariance, log-determinant and Mahalanobis scores) over configured points+labels+target+regularization (classes/predicted/margin/score journaled, classes exact, bad points/labels/target/regularization refused named) so an agent classifies a target with class-specific covariance, reproducibly with journaled predicted label, margin and score, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`quadratic-discriminant-analysis-configured` / `quadratic-discriminant-analysis-queried`
/ `quadratic-discriminant-analysis-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 10 points as in the workflow, labels [0, 0, 0, 0, 0, 1, 1, 1, 1, 1], target [1, 2], regularization 0.1 journaling
classes:2.000000|predicted:0.000000|margin:26.666667|score:-3.655841
and samples=10; query probe 1 returns classes 2.000000 exact (bad
points, labels, target, regularization, bad probe refused; query before
configure refused). Status reports the classes/samples or empty. Config
carries points/labels/target/regularization/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts quadratic-discriminant-analysis list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `QuadraticDiscriminantAnalysisRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-quadratic-discriminant-analysis.ts`, section `quadratic-discriminant-analysis`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).

### 1.377 matrix-completion trap (PM sequence 2026-12-24t slice 4)

**What.** `matrixCompletion({name?, op, ratings?, rank?, lambda?, iterations?, seed?, probe?})`
durable named configure/query/status, exact matrix completion (seeded factor init, ridge-regularized alternating least squares) over configured ratings+rank+lambda+iterations+seed (observed/rmse/mean/norm journaled, observed exact, bad ratings/rank/lambda/iterations/seed refused named) so an agent fills missing rating or score entries, reproducibly with journaled reconstruction RMSE, missing-entry mean and factor norm, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`matrix-completion-configured` / `matrix-completion-queried`
/ `matrix-completion-status`; a SIGKILL replay returns the stored result
exactly once). Configure ratings [[5, 3, 0, 1, 0], [4, 0, 4, 1, 0], [1, 1, 0, 5, 4], [0, 1, 5, 4, 4]], rank 2, lambda 0.1, iterations 50, seed 7 journaling
observed:14.000000|rmse:0.108749|mean:3.160490|norm:6.263246
and samples=14; query probe 1 returns observed 14.000000 exact (bad
ratings, rank, lambda, iterations, seed, bad probe refused; query before
configure refused). Status reports the observed/samples or empty. Config
carries ratings/rank/lambda/iterations/seed/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts matrix-completion list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `MatrixCompletionRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-matrix-completion.ts`, section `matrix-completion`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).

### 1.378 label-propagation trap (PM sequence 2026-12-24t slice 5)

**What.** `labelPropagation({name?, op, adjacency?, labels?, alpha?, iterations?, probe?})`
durable named configure/query/status, exact graph label propagation (row-normalized adjacency, clamped soft labels) over configured adjacency+labels+alpha+iterations (nodes/labeled/confidence/entropy/predictions journaled, nodes exact, bad adjacency/labels/alpha/iterations refused named) so an agent spreads known labels over a dependency graph, reproducibly with journaled confidence, entropy and predicted labels, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`label-propagation-configured` / `label-propagation-queried`
/ `label-propagation-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 6-node adjacency as in the workflow, labels [0, -1, -1, 1, -1, -1], alpha 0.8, iterations 50 journaling
nodes:6.000000|labeled:2.000000|confidence:0.718351|entropy:0.548263|predictions:0.000000,0.000000,1.000000,1.000000
and samples=6; query probe 1 returns nodes 6.000000 exact (bad
adjacency, labels, alpha, iterations, bad probe refused; query before
configure refused). Status reports the nodes/samples or empty. Config
carries adjacency/labels/alpha/iterations/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts label-propagation list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `LabelPropagationRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-label-propagation.ts`, section `label-propagation`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).

### 1.379 cma-es trap (PM sequence 2026-12-24t slice 6)

**What.** `cmaEs({name?, op, weights?, mean?, sigma?, population?, iterations?, seed?, probe?})`
durable named configure/query/status, exact sep-CMA-ES (diagonal covariance, weighted recombination, evolution paths, seeded) over configured weights+mean+sigma+population+iterations+seed (dimensions/best/objective/sigma journaled, dimensions exact, bad weights/mean/sigma/population/iterations/seed refused named) so an agent optimizes a weighted quadratic objective, reproducibly from a seed with journaled best objective, mean objective and step size, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`cma-es-configured` / `cma-es-queried`
/ `cma-es-status`; a SIGKILL replay returns the stored result
exactly once). Configure weights [1, 10, 100], mean [3, -2, 1], sigma 0.5, population 12, iterations 20, seed 5 journaling
dimensions:3.000000|best:0.077074|objective:0.035872|sigma:0.316456
and samples=240; query probe 1 returns dimensions 3.000000 exact (bad
weights, mean, sigma, population, iterations, seed, bad probe refused; query before
configure refused). Status reports the dimensions/samples or empty. Config
carries weights/mean/sigma/population/iterations/seed/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts cma-es list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `CmaEsRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-cma-es.ts`, section `cma-es`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).

### 1.380 smote trap (PM sequence 2026-12-24t slice 7)

**What.** `smote({name?, op, points?, labels?, neighbors?, count?, seed?, probe?})`
durable named configure/query/status, exact SMOTE oversampling (seeded minority kNN interpolation) over configured points+labels+neighbors+count+seed (minority/synthetic/distance/balance journaled, minority exact, bad points/labels/neighbors/count/seed refused named) so an agent balances imbalanced outcome classes, reproducibly from a seed with journaled synthetic count, mean interpolation distance and class balance, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`smote-configured` / `smote-queried`
/ `smote-status`; a SIGKILL replay returns the stored result
exactly once). Configure the 10 points as in the workflow, labels [0, 0, 0, 0, 0, 0, 1, 1, 1, 1], neighbors 2, count 4, seed 3 journaling
minority:4.000000|synthetic:4.000000|distance:0.189143|balance:1.333333
and samples=10; query probe 1 returns minority 4.000000 exact (bad
points, labels, neighbors, count, seed, bad probe refused; query before
configure refused). Status reports the minority/samples or empty. Config
carries points/labels/neighbors/count/seed/result/samples= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts smote list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `SmoteRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-smote.ts`, section `smote`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.381 student-t-test trap (PM sequence 2026-12-24u slice 1)

**What.** `studentTTest({name?, op, first?, second?, alpha?, probe?})`
durable named configure/query/status, exact pooled two-sample Student t-test (t statistic, degrees of freedom, mean difference, incomplete-beta p-value) over configured first+second+alpha (observations/statistic/degrees/difference/pvalue/significant journaled, observations exact, bad first/second/alpha refused named) so an agent tests whether two strategy outcome means differ, reproducibly with journaled statistic and p-value, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`student-t-test-configured` / `student-t-test-queried`
/ `student-t-test-status`; a SIGKILL replay returns the stored result
exactly once). Configure first: [2, 4, 4, 6, 8], second: [1, 2, 3, 4, 5], alpha: 0.05 journaling
observations:10.000000|statistic:1.450481|degrees:8.000000|difference:1.800000|pvalue:0.184974|significant:0.000000
and groups=2; query probe 1 returns observations 10.000000 exact (bad
first, second, alpha, bad probe refused; query before
configure refused). Status reports the observations/groups or empty. Config
carries first/second/alpha/result/groups= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts student-t-test list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `StudentTTestRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-student-t-test.ts`, section `student-t-test`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.382 kruskal-wallis trap (PM sequence 2026-12-24u slice 2)

**What.** `kruskalWallis({name?, op, groups?, alpha?, probe?})`
durable named configure/query/status, exact Kruskal-Wallis H test (average ranks, tie correction, chi-square p-value) over configured groups+alpha (observations/statistic/degrees/pvalue/correction/significant journaled, observations exact, bad groups/alpha refused named) so an agent compares 3+ outcome groups without assuming normality, reproducibly with journaled statistic and p-value, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`kruskal-wallis-configured` / `kruskal-wallis-queried`
/ `kruskal-wallis-status`; a SIGKILL replay returns the stored result
exactly once). Configure groups: [[1, 2, 2], [4, 5, 6], [7, 8, 10]], alpha: 0.05 journaling
observations:9.000000|statistic:7.260504|degrees:2.000000|pvalue:0.026510|correction:0.991667|significant:1.000000
and groups=3; query probe 1 returns observations 9.000000 exact (bad
groups, alpha, bad probe refused; query before
configure refused). Status reports the observations/groups or empty. Config
carries groups/alpha/result/groups= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts kruskal-wallis list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `KruskalWallisRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-kruskal-wallis.ts`, section `kruskal-wallis`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.383 friedman-test trap (PM sequence 2026-12-24u slice 3)

**What.** `friedmanTest({name?, op, blocks?, alpha?, probe?})`
durable named configure/query/status, exact Friedman test (within-block ranks, tie correction, chi-square p-value) over configured blocks+alpha (blocks/statistic/degrees/pvalue/significant journaled, blocks exact, bad blocks/alpha refused named) so an agent compares treatments across matched blocks, reproducibly with journaled statistic and p-value, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`friedman-test-configured` / `friedman-test-queried`
/ `friedman-test-status`; a SIGKILL replay returns the stored result
exactly once). Configure blocks: [[1, 2, 3], [2, 3, 4], [1, 3, 2], [3, 4, 5]], alpha: 0.05 journaling
blocks:4.000000|statistic:6.500000|degrees:2.000000|pvalue:0.038774|significant:1.000000
and treatments=3; query probe 1 returns blocks 4.000000 exact (bad
blocks, alpha, bad probe refused; query before
configure refused). Status reports the blocks/treatments or empty. Config
carries blocks/alpha/result/treatments= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts friedman-test list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `FriedmanTestRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-friedman-test.ts`, section `friedman-test`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.384 mcnemar-test trap (PM sequence 2026-12-24u slice 4)

**What.** `mcnemarTest({name?, op, table?, alpha?, probe?})`
durable named configure/query/status, exact McNemar test (discordant pairs, chi-square p-value, odds ratio) over configured table+alpha (pairs/statistic/degrees/pvalue/odds/significant journaled, pairs exact, bad table/alpha refused named) so an agent tests paired before/after outcome change, reproducibly with journaled statistic and p-value, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`mcnemar-test-configured` / `mcnemar-test-queried`
/ `mcnemar-test-status`; a SIGKILL replay returns the stored result
exactly once). Configure table: [[20, 5], [2, 13]], alpha: 0.05 journaling
pairs:40.000000|statistic:1.285714|degrees:1.000000|pvalue:0.256839|odds:2.500000|significant:0.000000
and discordant=7; query probe 1 returns pairs 40.000000 exact (bad
table, alpha, bad probe refused; query before
configure refused). Status reports the pairs/discordant or empty. Config
carries table/alpha/result/discordant= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts mcnemar-test list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `McnemarTestRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-mcnemar-test.ts`, section `mcnemar-test`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.385 cochran-q trap (PM sequence 2026-12-24u slice 5)

**What.** `cochranQ({name?, op, blocks?, alpha?, probe?})`
durable named configure/query/status, exact Cochran Q test (binary matched blocks, chi-square p-value) over configured blocks+alpha (blocks/statistic/degrees/pvalue/significant journaled, blocks exact, bad blocks/alpha refused named) so an agent compares binary outcomes across matched treatments, reproducibly with journaled statistic and p-value, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`cochran-q-configured` / `cochran-q-queried`
/ `cochran-q-status`; a SIGKILL replay returns the stored result
exactly once). Configure blocks: [[1, 1, 0], [1, 0, 0], [1, 1, 1], [0, 1, 0], [1, 1, 0], [0, 0, 1]], alpha: 0.05 journaling
blocks:6.000000|statistic:1.600000|degrees:2.000000|pvalue:0.449329|significant:0.000000
and treatments=3; query probe 1 returns blocks 6.000000 exact (bad
blocks, alpha, bad probe refused; query before
configure refused). Status reports the blocks/treatments or empty. Config
carries blocks/alpha/result/treatments= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts cochran-q list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `CochranQRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-cochran-q.ts`, section `cochran-q`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.386 sign-test trap (PM sequence 2026-12-24u slice 6)

**What.** `signTest({name?, op, differences?, alpha?, probe?})`
durable named configure/query/status, exact sign test (nonzero differences, exact binomial two-sided p-value) over configured differences+alpha (trials/positive/pvalue/proportion/significant journaled, trials exact, bad differences/alpha refused named) so an agent tests median paired change without distributional assumptions, reproducibly with journaled statistic and p-value, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`sign-test-configured` / `sign-test-queried`
/ `sign-test-status`; a SIGKILL replay returns the stored result
exactly once). Configure differences: [1, 2, -1, 3, 4, 5, 6, 7, -2, 8, 0], alpha: 0.05 journaling
trials:10.000000|positive:8.000000|pvalue:0.109375|proportion:0.800000|significant:0.000000
and zeros=1; query probe 1 returns trials 10.000000 exact (bad
differences, alpha, bad probe refused; query before
configure refused). Status reports the trials/zeros or empty. Config
carries differences/alpha/result/zeros= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts sign-test list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `SignTestRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-sign-test.ts`, section `sign-test`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.387 runs-test trap (PM sequence 2026-12-24u slice 7)

**What.** `runsTest({name?, op, sequence?, alpha?, probe?})`
durable named configure/query/status, exact Wald-Wolfowitz runs test (run count, expected runs, z-score, normal p-value) over configured sequence+alpha (observations/runs/expected/zscore/pvalue/significant journaled, observations exact, bad sequence/alpha refused named) so an agent tests whether an outcome sequence is random, reproducibly with journaled statistic and p-value, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`runs-test-configured` / `runs-test-queried`
/ `runs-test-status`; a SIGKILL replay returns the stored result
exactly once). Configure sequence: [0, 0, 0, 1, 1, 0, 1, 1, 1, 0, 0, 1], alpha: 0.05 journaling
observations:12.000000|runs:6.000000|expected:7.000000|zscore:-0.605530|pvalue:0.544827|significant:0.000000
and ones=6; query probe 1 returns observations 12.000000 exact (bad
sequence, alpha, bad probe refused; query before
configure refused). Status reports the observations/ones or empty. Config
carries sequence/alpha/result/ones= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts runs-test list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `RunsTestRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-runs-test.ts`, section `runs-test`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.388 kernel-ridge trap (PM sequence 2026-12-24v slice 1)

**What.** `kernelRidge({name?, op, inputs?, targets?, lambda?, gamma?, queryX?, probe?})`
durable named configure/query/status, exact RBF kernel ridge regression (dual solve by Gaussian elimination, query prediction, fitted RMSE, dual norm) over configured inputs+targets+lambda+gamma+queryX (observations/prediction/rmse/dualnorm journaled, observations exact, bad inputs/targets/lambda/gamma/queryX refused named) so an agent predicts an outcome at a query point from kernel-weighted training outcomes, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`kernel-ridge-configured` / `kernel-ridge-queried`
/ `kernel-ridge-status`; a SIGKILL replay returns the stored result
exactly once). Configure inputs: [0, 1, 2, 3, 4], targets: [1, 2, 2, 3, 5], lambda: 0.1, gamma: 0.5, queryX: 2.5 journaling
observations:5.000000|prediction:2.224997|rmse:0.220766|dualnorm:4.936483
and query=2.5; query probe 1 returns observations 5.000000 exact (bad
inputs, targets, lambda, gamma, queryX, bad probe refused; query before
configure refused). Status reports the observations/query or empty. Config
carries inputs/targets/lambda/gamma/queryX/result/query= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts kernel-ridge list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `KernelRidgeRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-kernel-ridge.ts`, section `kernel-ridge`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.389 ransac trap (PM sequence 2026-12-24v slice 2)

**What.** `ransac({name?, op, points?, threshold?, iterations?, seed?, probe?})`
durable named configure/query/status, exact seeded RANSAC line fit (LCG pair sampling, inlier consensus, OLS refit on inliers) over configured points+threshold+iterations+seed (points/inliers/slope/intercept/rmse journaled, points exact, bad points/threshold/iterations/seed refused named) so an agent fits a robust trend line through outlier-contaminated outcome points, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`ransac-configured` / `ransac-queried`
/ `ransac-status`; a SIGKILL replay returns the stored result
exactly once). Configure points: [[0, 1], [1, 3], [2, 5], [3, 7], [4, 9], [5, 11], [2, 20], [4, -10]], threshold: 0.5, iterations: 40, seed: 7 journaling
points:8.000000|inliers:6.000000|slope:2.000000|intercept:1.000000|rmse:0.000000
and iterations=40; query probe 1 returns points 8.000000 exact (bad
points, threshold, iterations, seed, bad probe refused; query before
configure refused). Status reports the points/iterations or empty. Config
carries points/threshold/iterations/seed/result/iterations= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts ransac list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `RansacRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-ransac.ts`, section `ransac`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.390 theil-sen trap (PM sequence 2026-12-24v slice 3)

**What.** `theilSen({name?, op, inputs?, targets?, probe?})`
durable named configure/query/status, exact Theil-Sen robust line fit (median pairwise slope, median intercept, RMSE) over configured inputs+targets (observations/slope/intercept/rmse journaled, observations exact, bad inputs/targets refused named) so an agent estimates a robust trend slope that single outlier outcomes cannot move, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`theil-sen-configured` / `theil-sen-queried`
/ `theil-sen-status`; a SIGKILL replay returns the stored result
exactly once). Configure inputs: [0, 1, 2, 3, 4, 5], targets: [1, 3, 4, 7, 9, 20] journaling
observations:6.000000|slope:2.000000|intercept:1.000000|rmse:3.696846
and pairs=15; query probe 1 returns observations 6.000000 exact (bad
inputs, targets, bad probe refused; query before
configure refused). Status reports the observations/pairs or empty. Config
carries inputs/targets/result/pairs= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts theil-sen list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `TheilSenRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-theil-sen.ts`, section `theil-sen`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.391 poisson-regression trap (PM sequence 2026-12-24v slice 4)

**What.** `poissonRegression({name?, op, inputs?, targets?, iterations?, probe?})`
durable named configure/query/status, exact Poisson regression (log link, Newton iterations, deviance, mean fitted count) over configured inputs+targets+iterations (observations/intercept/slope/deviance/mean journaled, observations exact, bad inputs/targets/iterations refused named) so an agent models how an event count rate grows with an input, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`poisson-regression-configured` / `poisson-regression-queried`
/ `poisson-regression-status`; a SIGKILL replay returns the stored result
exactly once). Configure inputs: [0, 1, 2, 3, 4, 5], targets: [1, 2, 3, 5, 8, 13], iterations: 50 journaling
observations:6.000000|intercept:0.128204|slope:0.488262|deviance:0.030382|mean:5.333333
and iterations=50; query probe 1 returns observations 6.000000 exact (bad
inputs, targets, iterations, bad probe refused; query before
configure refused). Status reports the observations/iterations or empty. Config
carries inputs/targets/iterations/result/iterations= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts poisson-regression list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `PoissonRegressionRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-poisson-regression.ts`, section `poisson-regression`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.392 probit trap (PM sequence 2026-12-24v slice 5)

**What.** `probit({name?, op, inputs?, outcomes?, iterations?, probe?})`
durable named configure/query/status, exact probit regression (normal CDF link, Newton iterations, log-likelihood, accuracy) over configured inputs+outcomes+iterations (observations/intercept/slope/loglik/accuracy journaled, observations exact, bad inputs/outcomes/iterations refused named) so an agent models a binary outcome probability with a normal link, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`probit-configured` / `probit-queried`
/ `probit-status`; a SIGKILL replay returns the stored result
exactly once). Configure inputs: [-2, -1, 0, 1, 2, 3], outcomes: [0, 0, 1, 0, 1, 1], iterations: 50 journaling
observations:6.000000|intercept:-0.379891|slope:0.759781|loglik:-2.418645|accuracy:0.666667
and iterations=50; query probe 1 returns observations 6.000000 exact (bad
inputs, outcomes, iterations, bad probe refused; query before
configure refused). Status reports the observations/iterations or empty. Config
carries inputs/outcomes/iterations/result/iterations= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts probit list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `ProbitRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-probit.ts`, section `probit`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.393 nelson-aalen trap (PM sequence 2026-12-24v slice 6)

**What.** `nelsonAalen({name?, op, times?, events?, probe?})`
durable named configure/query/status, exact Nelson-Aalen cumulative hazard estimator (hazard, survival, variance over event times) over configured times+events (observations/events/hazard/survival/variance journaled, observations exact, bad times/events refused named) so an agent estimates cumulative failure hazard from censored lifetimes, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`nelson-aalen-configured` / `nelson-aalen-queried`
/ `nelson-aalen-status`; a SIGKILL replay returns the stored result
exactly once). Configure times: [1, 2, 2, 3, 4, 5], events: [1, 1, 0, 1, 0, 1] journaling
observations:6.000000|events:4.000000|hazard:1.700000|survival:0.182684|variance:1.178889
and distinct=5; query probe 1 returns observations 6.000000 exact (bad
times, events, bad probe refused; query before
configure refused). Status reports the observations/distinct or empty. Config
carries times/events/result/distinct= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts nelson-aalen list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `NelsonAalenRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-nelson-aalen.ts`, section `nelson-aalen`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.394 log-rank trap (PM sequence 2026-12-24v slice 7)

**What.** `logRank({name?, op, times?, events?, groups?, alpha?, probe?})`
durable named configure/query/status, exact log-rank test (observed-minus-expected events, variance, chi-square p-value) over configured times+events+groups+alpha (observations/events/statistic/pvalue/significant journaled, observations exact, bad times/events/groups/alpha refused named) so an agent compares survival curves between two outcome groups, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`log-rank-configured` / `log-rank-queried`
/ `log-rank-status`; a SIGKILL replay returns the stored result
exactly once). Configure times: [1, 2, 3, 4, 2, 3, 4, 5], events: [1, 1, 0, 1, 1, 0, 1, 1], groups: [0, 0, 0, 0, 1, 1, 1, 1], alpha: 0.05 journaling
observations:8.000000|events:6.000000|statistic:1.082421|pvalue:0.298157|significant:0.000000
and groupone=4; query probe 1 returns observations 8.000000 exact (bad
times, events, groups, alpha, bad probe refused; query before
configure refused). Status reports the observations/groupone or empty. Config
carries times/events/groups/alpha/result/groupone= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts log-rank list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `LogRankRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-log-rank.ts`, section `log-rank`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.395 mann-whitney trap (PM sequence 2026-12-24w slice 1)

**What.** `mannWhitney({name?, op, groupA?, groupB?, alpha?, probe?})`
durable named configure/query/status, exact Mann-Whitney U test (average ranks with tie correction, U statistic, normal z-score, p-value) over configured groupA+groupB+alpha (observations/u/zscore/pvalue/significant journaled, observations exact, bad groupA/groupB/alpha refused named) so an agent compares two outcome groups without assuming normality, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`mann-whitney-configured` / `mann-whitney-queried`
/ `mann-whitney-status`; a SIGKILL replay returns the stored result
exactly once). Configure groupA: [1, 2, 3, 5], groupB: [4, 6, 7, 8, 9], alpha: 0.05 journaling
observations:9.000000|u:1.000000|zscore:-2.204541|pvalue:0.027486|significant:1.000000
and groupone=4; query probe 1 returns observations 9.000000 exact (bad
groupA, groupB, alpha, bad probe refused; query before
configure refused). Status reports the observations/groupone or empty. Config
carries groupA/groupB/alpha/result/groupone= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts mann-whitney list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `MannWhitneyRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-mann-whitney.ts`, section `mann-whitney`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.396 levene trap (PM sequence 2026-12-24w slice 2)

**What.** `levene({name?, op, groups?, alpha?, probe?})`
durable named configure/query/status, exact mean-centered Levene test (absolute-deviation ANOVA W statistic, F p-value) over configured groups+alpha (groups/observations/statistic/pvalue/significant journaled, groups exact, bad groups/alpha refused named) so an agent checks whether outcome variance is equal across groups, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`levene-configured` / `levene-queried`
/ `levene-status`; a SIGKILL replay returns the stored result
exactly once). Configure groups: [[1, 2, 3, 4], [2, 4, 6, 8], [5, 5, 6, 7]], alpha: 0.05 journaling
groups:3.000000|observations:12.000000|statistic:2.863636|pvalue:0.109029|significant:0.000000
and df=2,9; query probe 1 returns groups 3.000000 exact (bad
groups, alpha, bad probe refused; query before
configure refused). Status reports the groups/df or empty. Config
carries groups/alpha/result/df= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts levene list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `LeveneRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-levene.ts`, section `levene`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.397 durbin-watson trap (PM sequence 2026-12-24w slice 3)

**What.** `durbinWatson({name?, op, residuals?, probe?})`
durable named configure/query/status, exact Durbin-Watson statistic (squared successive residual differences over residual sum of squares, lag-one autocorrelation) over configured residuals (observations/statistic/lagone/positive journaled, observations exact, bad residuals refused named) so an agent detects positive autocorrelation in model residuals, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`durbin-watson-configured` / `durbin-watson-queried`
/ `durbin-watson-status`; a SIGKILL replay returns the stored result
exactly once). Configure residuals: [0.5, -0.2, 0.3, 0.8, -0.4, 0.1, -0.6, 0.2] journaling
observations:8.000000|statistic:2.396226|lagone:-0.289308|positive:0.000000
and lags=1; query probe 1 returns observations 8.000000 exact (bad
residuals, bad probe refused; query before
configure refused). Status reports the observations/lags or empty. Config
carries residuals/result/lags= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts durbin-watson list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `DurbinWatsonRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-durbin-watson.ts`, section `durbin-watson`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.398 jarque-bera trap (PM sequence 2026-12-24w slice 4)

**What.** `jarqueBera({name?, op, values?, alpha?, probe?})`
durable named configure/query/status, exact Jarque-Bera normality test (skewness, kurtosis, chi-square statistic and p-value) over configured values+alpha (observations/skewness/kurtosis/statistic/pvalue/significant journaled, observations exact, bad values/alpha refused named) so an agent checks whether outcome values are consistent with a normal distribution, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`jarque-bera-configured` / `jarque-bera-queried`
/ `jarque-bera-status`; a SIGKILL replay returns the stored result
exactly once). Configure values: [1, 2, 2, 3, 3, 3, 4, 4, 5, 9], alpha: 0.05 journaling
observations:10.000000|skewness:1.431433|kurtosis:4.633309|statistic:4.526541|pvalue:0.104010|significant:0.000000
and df=2; query probe 1 returns observations 10.000000 exact (bad
values, alpha, bad probe refused; query before
configure refused). Status reports the observations/df or empty. Config
carries values/alpha/result/df= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts jarque-bera list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `JarqueBeraRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-jarque-bera.ts`, section `jarque-bera`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.399 ljung-box trap (PM sequence 2026-12-24w slice 5)

**What.** `ljungBox({name?, op, values?, lags?, alpha?, probe?})`
durable named configure/query/status, exact Ljung-Box portmanteau test (autocorrelations to the configured lag, Q statistic, chi-square p-value) over configured values+lags+alpha (observations/statistic/pvalue/significant journaled, observations exact, bad values/lags/alpha refused named) so an agent checks whether a series still carries autocorrelation at any lag, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`ljung-box-configured` / `ljung-box-queried`
/ `ljung-box-status`; a SIGKILL replay returns the stored result
exactly once). Configure values: [1, 3, 2, 5, 4, 7, 6, 9, 8, 11], lags: 3, alpha: 0.05 journaling
observations:10.000000|statistic:6.997777|pvalue:0.071969|significant:0.000000
and lags=3; query probe 1 returns observations 10.000000 exact (bad
values, lags, alpha, bad probe refused; query before
configure refused). Status reports the observations/lags or empty. Config
carries values/lags/alpha/result/lags= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts ljung-box list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `LjungBoxRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-ljung-box.ts`, section `ljung-box`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.400 breusch-pagan trap (PM sequence 2026-12-24w slice 6)

**What.** `breuschPagan({name?, op, inputs?, targets?, alpha?, probe?})`
durable named configure/query/status, exact Breusch-Pagan heteroscedasticity test (OLS residuals, auxiliary squared-residual regression, LM statistic, chi-square p-value) over configured inputs+targets+alpha (observations/statistic/rsquared/pvalue/significant journaled, observations exact, bad inputs/targets/alpha refused named) so an agent checks whether model residual variance grows with the input, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`breusch-pagan-configured` / `breusch-pagan-queried`
/ `breusch-pagan-status`; a SIGKILL replay returns the stored result
exactly once). Configure inputs: [0, 1, 2, 3, 4, 5, 6, 7], targets: [1, 2, 2, 4, 5, 7, 9, 12], alpha: 0.05 journaling
observations:8.000000|statistic:0.152167|rsquared:0.019021|pvalue:0.696473|significant:0.000000
and df=1; query probe 1 returns observations 8.000000 exact (bad
inputs, targets, alpha, bad probe refused; query before
configure refused). Status reports the observations/df or empty. Config
carries inputs/targets/alpha/result/df= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts breusch-pagan list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `BreuschPaganRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-breusch-pagan.ts`, section `breusch-pagan`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.401 hodges-lehmann trap (PM sequence 2026-12-24w slice 7)

**What.** `hodgesLehmann({name?, op, groupA?, groupB?, probe?})`
durable named configure/query/status, exact Hodges-Lehmann shift estimator (median of all pairwise group differences, group medians) over configured groupA+groupB (observations/estimate/pairs/mediana/medianb journaled, observations exact, bad groupA/groupB refused named) so an agent estimates the typical shift between two outcome groups robustly, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`hodges-lehmann-configured` / `hodges-lehmann-queried`
/ `hodges-lehmann-status`; a SIGKILL replay returns the stored result
exactly once). Configure groupA: [1, 2, 3, 5], groupB: [4, 6, 7, 8, 9] journaling
observations:9.000000|estimate:4.000000|pairs:20.000000|mediana:2.500000|medianb:7.000000
and groupone=4; query probe 1 returns observations 9.000000 exact (bad
groupA, groupB, bad probe refused; query before
configure refused). Status reports the observations/groupone or empty. Config
carries groupA/groupB/result/groupone= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts hodges-lehmann list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `HodgesLehmannRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-hodges-lehmann.ts`, section `hodges-lehmann`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.402 bartlett trap (PM sequence 2026-12-24x slice 1)

**What.** `bartlett({name?, op, groups?, alpha?, probe?})`
durable named configure/query/status, exact Bartlett homogeneity-of-variance test (pooled log-variance statistic, chi-square p-value) over configured groups+alpha (groups/observations/statistic/pvalue/significant journaled, groups exact, bad groups/alpha refused named) so an agent checks whether outcome variance is equal across groups under normality, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`bartlett-configured` / `bartlett-queried`
/ `bartlett-status`; a SIGKILL replay returns the stored result
exactly once). Configure groups: [[2, 4, 4, 6], [1, 3, 5, 7], [10, 12, 14, 16]], alpha: 0.05 journaling
groups:3.000000|observations:12.000000|statistic:0.645021|pvalue:0.724328|significant:0.000000
and df=2; query probe 1 returns groups 3.000000 exact (bad
groups, alpha, bad probe refused; query before
configure refused). Status reports the groups/df or empty. Config
carries groups/alpha/result/df= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts bartlett list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `BartlettRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-bartlett.ts`, section `bartlett`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.403 ansari-bradley trap (PM sequence 2026-12-24x slice 2)

**What.** `ansariBradley({name?, op, groupA?, groupB?, alpha?, probe?})`
durable named configure/query/status, exact Ansari-Bradley scale test (both-ends ranks with tie averaging, permutation mean/variance, z-score, p-value) over configured groupA+groupB+alpha (observations/statistic/zscore/pvalue/significant journaled, observations exact, bad groupA/groupB/alpha refused named) so an agent compares the spread of two outcome groups without assuming normality, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`ansari-bradley-configured` / `ansari-bradley-queried`
/ `ansari-bradley-status`; a SIGKILL replay returns the stored result
exactly once). Configure groupA: [1, 4, 11, 15], groupB: [6, 7, 8, 9, 10], alpha: 0.05 journaling
observations:9.000000|statistic:6.000000|zscore:-2.458803|pvalue:0.013940|significant:1.000000
and groupone=4; query probe 1 returns observations 9.000000 exact (bad
groupA, groupB, alpha, bad probe refused; query before
configure refused). Status reports the observations/groupone or empty. Config
carries groupA/groupB/alpha/result/groupone= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts ansari-bradley list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `AnsariBradleyRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-ansari-bradley.ts`, section `ansari-bradley`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.404 box-pierce trap (PM sequence 2026-12-24x slice 3)

**What.** `boxPierce({name?, op, values?, lags?, alpha?, probe?})`
durable named configure/query/status, exact Box-Pierce portmanteau test (autocorrelations to the configured lag, Q statistic, chi-square p-value) over configured values+lags+alpha (observations/statistic/pvalue/significant journaled, observations exact, bad values/lags/alpha refused named) so an agent checks whether a series still carries autocorrelation at any lag, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`box-pierce-configured` / `box-pierce-queried`
/ `box-pierce-status`; a SIGKILL replay returns the stored result
exactly once). Configure values: [3, 5, 4, 6, 8, 7, 9, 11, 10, 12], lags: 3, alpha: 0.05 journaling
observations:10.000000|statistic:5.723600|pvalue:0.125860|significant:0.000000
and lags=3; query probe 1 returns observations 10.000000 exact (bad
values, lags, alpha, bad probe refused; query before
configure refused). Status reports the observations/lags or empty. Config
carries values/lags/alpha/result/lags= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts box-pierce list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `BoxPierceRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-box-pierce.ts`, section `box-pierce`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.405 chow-test trap (PM sequence 2026-12-24x slice 4)

**What.** `chowTest({name?, op, inputs?, targets?, breakpoint?, alpha?, probe?})`
durable named configure/query/status, exact Chow structural-break test (pooled versus split residual sums of squares, F statistic, p-value) over configured inputs+targets+breakpoint+alpha (observations/statistic/pvalue/significant journaled, observations exact, bad inputs/targets/breakpoint/alpha refused named) so an agent checks whether a trend broke at a known point, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`chow-test-configured` / `chow-test-queried`
/ `chow-test-status`; a SIGKILL replay returns the stored result
exactly once). Configure inputs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], targets: [2, 4, 5, 7, 9, 13, 15, 16, 18, 20], breakpoint: 5, alpha: 0.05 journaling
observations:10.000000|statistic:18.939394|pvalue:0.002557|significant:1.000000
and breakpoint=5; query probe 1 returns observations 10.000000 exact (bad
inputs, targets, breakpoint, alpha, bad probe refused; query before
configure refused). Status reports the observations/breakpoint or empty. Config
carries inputs/targets/breakpoint/alpha/result/breakpoint= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts chow-test list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `ChowTestRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-chow-test.ts`, section `chow-test`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.406 dickey-fuller trap (PM sequence 2026-12-24x slice 5)

**What.** `dickeyFuller({name?, op, values?, probe?})`
durable named configure/query/status, exact Dickey-Fuller unit-root test (difference-on-level regression t statistic against the -2.86 critical value) over configured values (observations/statistic/slope/intercept/stationary journaled, observations exact, bad values refused named) so an agent checks whether a series is stationary or wanders as a random walk, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`dickey-fuller-configured` / `dickey-fuller-queried`
/ `dickey-fuller-status`; a SIGKILL replay returns the stored result
exactly once). Configure values: [10, 9, 9.5, 8.5, 9, 8, 8.5, 7.5, 8, 7, 7.5, 7] journaling
observations:12.000000|statistic:-1.776998|slope:-0.418919|intercept:3.250000|stationary:0.000000
and critical=-2.86; query probe 1 returns observations 12.000000 exact (bad
values, bad probe refused; query before
configure refused). Status reports the observations/critical or empty. Config
carries values/result/critical= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts dickey-fuller list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `DickeyFullerRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-dickey-fuller.ts`, section `dickey-fuller`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.407 cronbach-alpha trap (PM sequence 2026-12-24x slice 6)

**What.** `cronbachAlpha({name?, op, items?, probe?})`
durable named configure/query/status, exact Cronbach alpha internal-consistency (item variances against total-score variance) over configured items (observations/alpha/items/itemvariance/totalvariance journaled, observations exact, bad items refused named) so an agent checks whether rubric items measure one thing consistently, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`cronbach-alpha-configured` / `cronbach-alpha-queried`
/ `cronbach-alpha-status`; a SIGKILL replay returns the stored result
exactly once). Configure items: [[4, 5, 4], [3, 3, 4], [5, 5, 5], [2, 3, 2], [4, 4, 3], [1, 2, 1]] journaling
observations:6.000000|alpha:0.956250|items:3.000000|itemvariance:5.800000|totalvariance:16.000000
and respondents=6; query probe 1 returns observations 6.000000 exact (bad
items, bad probe refused; query before
configure refused). Status reports the observations/respondents or empty. Config
carries items/result/respondents= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts cronbach-alpha list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `CronbachAlphaRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-cronbach-alpha.ts`, section `cronbach-alpha`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.408 cohens-d trap (PM sequence 2026-12-24x slice 7)

**What.** `cohensD({name?, op, groupA?, groupB?, probe?})`
durable named configure/query/status, exact Cohen d effect size (pooled standard deviation, group means) over configured groupA+groupB (observations/effect/pooled/meana/meanb journaled, observations exact, bad groupA/groupB refused named) so an agent sizes a group difference in pooled-SD units, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`cohens-d-configured` / `cohens-d-queried`
/ `cohens-d-status`; a SIGKILL replay returns the stored result
exactly once). Configure groupA: [2, 4, 4, 6, 8], groupB: [5, 7, 9, 9, 10] journaling
observations:10.000000|effect:1.492008|pooled:2.144761|meana:4.800000|meanb:8.000000
and groupone=5; query probe 1 returns observations 10.000000 exact (bad
groupA, groupB, bad probe refused; query before
configure refused). Status reports the observations/groupone or empty. Config
carries groupA/groupB/result/groupone= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts cohens-d list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `CohensDRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-cohens-d.ts`, section `cohens-d`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.409 hedges-g trap (PM sequence 2026-12-24y slice 1)

**What.** `hedgesG({name?, op, groupA?, groupB?, probe?})`
durable named configure/query/status, exact Hedges g effect size (small-sample correction factor applied to Cohen d, pooled standard deviation) over configured groupA+groupB (observations/effect/correction/pooled/cohensd journaled, observations exact, bad groupA/groupB refused named) so an agent sizes a group difference without small-sample inflation, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`hedges-g-configured` / `hedges-g-queried`
/ `hedges-g-status`; a SIGKILL replay returns the stored result
exactly once). Configure groupA: [2, 4, 4, 6, 8], groupB: [5, 7, 9, 9, 10] journaling
observations:10.000000|effect:1.347620|correction:0.903226|pooled:2.144761|cohensd:1.492008
and groupone=5; query probe 1 returns observations 10.000000 exact (bad
groupA, groupB, bad probe refused; query before
configure refused). Status reports the observations/groupone or empty. Config
carries groupA/groupB/result/groupone= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts hedges-g list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `HedgesGRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-hedges-g.ts`, section `hedges-g`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.410 glass-delta trap (PM sequence 2026-12-24y slice 2)

**What.** `glassDelta({name?, op, groupA?, groupB?, probe?})`
durable named configure/query/status, exact Glass delta effect size (mean difference in control-group standard-deviation units) over configured groupA+groupB (observations/effect/controlsd/meana/meanb journaled, observations exact, bad groupA/groupB refused named) so an agent sizes a treatment effect against the untouched control spread, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`glass-delta-configured` / `glass-delta-queried`
/ `glass-delta-status`; a SIGKILL replay returns the stored result
exactly once). Configure groupA: [2, 4, 4, 6, 8], groupB: [5, 7, 9, 9, 10] journaling
observations:10.000000|effect:1.403293|controlsd:2.280351|meana:4.800000|meanb:8.000000
and groupone=5; query probe 1 returns observations 10.000000 exact (bad
groupA, groupB, bad probe refused; query before
configure refused). Status reports the observations/groupone or empty. Config
carries groupA/groupB/result/groupone= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts glass-delta list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `GlassDeltaRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-glass-delta.ts`, section `glass-delta`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.411 omega-squared trap (PM sequence 2026-12-24y slice 3)

**What.** `omegaSquared({name?, op, groups?, probe?})`
durable named configure/query/status, exact omega-squared ANOVA effect size (between-group sum of squares corrected by within-group mean square) over configured groups (observations/omega/ssbetween/sswithin/mswithin journaled, observations exact, bad groups refused named) so an agent sizes how much variance group membership explains without eta-squared inflation, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`omega-squared-configured` / `omega-squared-queried`
/ `omega-squared-status`; a SIGKILL replay returns the stored result
exactly once). Configure groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]] journaling
observations:12.000000|omega:0.675676|ssbetween:72.000000|sswithin:24.000000|mswithin:2.666667
and groups=3; query probe 1 returns observations 12.000000 exact (bad
groups, bad probe refused; query before
configure refused). Status reports the observations/groups or empty. Config
carries groups/result/groups= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts omega-squared list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `OmegaSquaredRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-omega-squared.ts`, section `omega-squared`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.412 point-biserial trap (PM sequence 2026-12-24y slice 4)

**What.** `pointBiserial({name?, op, values?, binary?, probe?})`
durable named configure/query/status, exact point-biserial correlation (group-mean difference scaled by population standard deviation and group proportion, equal to Pearson) over configured values+binary (observations/correlation/meanone/meanzero/proportion journaled, observations exact, bad values/binary refused named) so an agent sizes association between a binary flag and a numeric outcome, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`point-biserial-configured` / `point-biserial-queried`
/ `point-biserial-status`; a SIGKILL replay returns the stored result
exactly once). Configure values: [3, 5, 4, 6, 8, 7, 9, 11], binary: [0, 0, 0, 1, 1, 1, 1, 1] journaling
observations:8.000000|correlation:0.814345|meanone:8.200000|meanzero:4.000000|proportion:0.625000
and ones=5; query probe 1 returns observations 8.000000 exact (bad
values, binary, bad probe refused; query before
configure refused). Status reports the observations/ones or empty. Config
carries values/binary/result/ones= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts point-biserial list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `PointBiserialRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-point-biserial.ts`, section `point-biserial`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.413 cramers-v trap (PM sequence 2026-12-24y slice 5)

**What.** `cramersV({name?, op, table?, probe?})`
durable named configure/query/status, exact Cramer V association (chi-square scaled by sample size and smaller table dimension) over configured table (observations/effect/chisquare/rows/cols journaled, observations exact, bad table refused named) so an agent sizes categorical association on a 0-to-1 scale, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`cramers-v-configured` / `cramers-v-queried`
/ `cramers-v-status`; a SIGKILL replay returns the stored result
exactly once). Configure table: [[10, 5, 5], [3, 12, 5]] journaling
observations:40.000000|effect:0.407786|chisquare:6.651584|rows:2.000000|cols:3.000000
and df=2; query probe 1 returns observations 40.000000 exact (bad
table, bad probe refused; query before
configure refused). Status reports the observations/df or empty. Config
carries table/result/df= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts cramers-v list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `CramersVRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-cramers-v.ts`, section `cramers-v`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.414 phi-coefficient trap (PM sequence 2026-12-24y slice 6)

**What.** `phiCoefficient({name?, op, table?, probe?})`
durable named configure/query/status, exact phi coefficient (2x2 association, chi-square equals n times phi squared, odds ratio) over configured table (observations/phi/chisquare/oddsratio/df journaled, observations exact, bad table refused named) so an agent sizes binary-binary association with sign, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`phi-coefficient-configured` / `phi-coefficient-queried`
/ `phi-coefficient-status`; a SIGKILL replay returns the stored result
exactly once). Configure table: [[10, 5], [3, 12]] journaling
observations:30.000000|phi:0.470871|chisquare:6.651584|oddsratio:8.000000|df:1.000000
and cells=4; query probe 1 returns observations 30.000000 exact (bad
table, bad probe refused; query before
configure refused). Status reports the observations/cells or empty. Config
carries table/result/cells= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts phi-coefficient list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `PhiCoefficientRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-phi-coefficient.ts`, section `phi-coefficient`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.415 cliffs-delta trap (PM sequence 2026-12-24y slice 7)

**What.** `cliffsDelta({name?, op, groupA?, groupB?, probe?})`
durable named configure/query/status, exact Cliff delta ordinal dominance (share of cross-group pairs where groupB exceeds groupA minus the reverse) over configured groupA+groupB (observations/effect/greater/less/ties journaled, observations exact, bad groupA/groupB refused named) so an agent sizes ordinal group dominance without distributional assumptions, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`cliffs-delta-configured` / `cliffs-delta-queried`
/ `cliffs-delta-status`; a SIGKILL replay returns the stored result
exactly once). Configure groupA: [1, 4, 6, 8], groupB: [5, 7, 9, 10, 12] journaling
observations:9.000000|effect:0.700000|greater:17.000000|less:3.000000|ties:0.000000
and pairs=20; query probe 1 returns observations 9.000000 exact (bad
groupA, groupB, bad probe refused; query before
configure refused). Status reports the observations/pairs or empty. Config
carries groupA/groupB/result/pairs= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts cliffs-delta list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `CliffsDeltaRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-cliffs-delta.ts`, section `cliffs-delta`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.416 partial-eta-squared trap (PM sequence 2026-12-24z slice 1)

**What.** `partialEtaSquared({name?, op, groups?, probe?})`
durable named configure/query/status, exact partial eta-squared effect size (between-group sum of squares over between plus within, excluding other factors) over configured groups (observations/partialeta/ssbetween/sswithin/dfbetween journaled, observations exact, bad groups refused named) so an agent sizes one factor share of its own error variance, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`partial-eta-squared-configured` / `partial-eta-squared-queried`
/ `partial-eta-squared-status`; a SIGKILL replay returns the stored result
exactly once). Configure groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]] journaling
observations:12.000000|partialeta:0.750000|ssbetween:72.000000|sswithin:24.000000|dfbetween:2.000000
and groups=3; query probe 1 returns observations 12.000000 exact (bad
groups, bad probe refused; query before
configure refused). Status reports the observations/groups or empty. Config
carries groups/result/groups= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts partial-eta-squared list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `PartialEtaSquaredRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-partial-eta-squared.ts`, section `partial-eta-squared`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.417 rank-biserial trap (PM sequence 2026-12-24z slice 2)

**What.** `rankBiserial({name?, op, groupA?, groupB?, probe?})`
durable named configure/query/status, exact rank-biserial correlation (Mann-Whitney U for groupB scaled to -1..1, ties counting half) over configured groupA+groupB (observations/effect/u/pairs/ties journaled, observations exact, bad groupA/groupB refused named) so an agent sizes ordinal group separation from ranks, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`rank-biserial-configured` / `rank-biserial-queried`
/ `rank-biserial-status`; a SIGKILL replay returns the stored result
exactly once). Configure groupA: [1, 4, 6, 8], groupB: [4, 7, 8, 10] journaling
observations:8.000000|effect:0.500000|u:12.000000|pairs:16.000000|ties:2.000000
and groupone=4; query probe 1 returns observations 8.000000 exact (bad
groupA, groupB, bad probe refused; query before
configure refused). Status reports the observations/groupone or empty. Config
carries groupA/groupB/result/groupone= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts rank-biserial list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `RankBiserialRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-rank-biserial.ts`, section `rank-biserial`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.418 somers-d trap (PM sequence 2026-12-24z slice 3)

**What.** `somersD({name?, op, x?, y?, probe?})`
durable named configure/query/status, exact Somers D ordinal association (concordant minus discordant pairs over pairs not tied on x, y ties penalized) over configured x+y (observations/effect/concordant/discordant/tiesy journaled, observations exact, bad x/y refused named) so an agent sizes asymmetric ordinal prediction of y from x, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`somers-d-configured` / `somers-d-queried`
/ `somers-d-status`; a SIGKILL replay returns the stored result
exactly once). Configure x: [1, 2, 3, 4, 5], y: [2, 5, 3, 3, 6] journaling
observations:5.000000|effect:0.500000|concordant:7.000000|discordant:2.000000|tiesy:1.000000
and pairs=10; query probe 1 returns observations 5.000000 exact (bad
x, y, bad probe refused; query before
configure refused). Status reports the observations/pairs or empty. Config
carries x/y/result/pairs= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts somers-d list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `SomersDRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-somers-d.ts`, section `somers-d`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.419 goodman-kruskal-gamma trap (PM sequence 2026-12-24z slice 4)

**What.** `goodmanKruskalGamma({name?, op, x?, y?, probe?})`
durable named configure/query/status, exact Goodman-Kruskal gamma ordinal association (concordant minus discordant over untied pairs, ties ignored) over configured x+y (observations/effect/concordant/discordant/ties journaled, observations exact, bad x/y refused named) so an agent sizes ordinal association ignoring ties, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`goodman-kruskal-gamma-configured` / `goodman-kruskal-gamma-queried`
/ `goodman-kruskal-gamma-status`; a SIGKILL replay returns the stored result
exactly once). Configure x: [1, 2, 3, 4, 5], y: [2, 5, 3, 3, 6] journaling
observations:5.000000|effect:0.555556|concordant:7.000000|discordant:2.000000|ties:1.000000
and pairs=10; query probe 1 returns observations 5.000000 exact (bad
x, y, bad probe refused; query before
configure refused). Status reports the observations/pairs or empty. Config
carries x/y/result/pairs= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts goodman-kruskal-gamma list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `GoodmanKruskalGammaRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-goodman-kruskal-gamma.ts`, section `goodman-kruskal-gamma`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.420 yule-q trap (PM sequence 2026-12-24z slice 5)

**What.** `yuleQ({name?, op, table?, probe?})`
durable named configure/query/status, exact Yule Q association (diagonal minus off-diagonal products over their sum, odds ratio) over configured table (observations/effect/ad/bc/oddsratio journaled, observations exact, bad table refused named) so an agent sizes 2x2 association on a -1..1 scale, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`yule-q-configured` / `yule-q-queried`
/ `yule-q-status`; a SIGKILL replay returns the stored result
exactly once). Configure table: [[10, 5], [3, 12]] journaling
observations:30.000000|effect:0.777778|ad:120.000000|bc:15.000000|oddsratio:8.000000
and cells=4; query probe 1 returns observations 30.000000 exact (bad
table, bad probe refused; query before
configure refused). Status reports the observations/cells or empty. Config
carries table/result/cells= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts yule-q list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `YuleQRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-yule-q.ts`, section `yule-q`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.421 epsilon-squared trap (PM sequence 2026-12-24z slice 6)

**What.** `epsilonSquared({name?, op, groups?, probe?})`
durable named configure/query/status, exact epsilon-squared ANOVA effect size (between-group sum of squares corrected by within mean square over total sum of squares) over configured groups (observations/epsilon/ssbetween/sswithin/mswithin journaled, observations exact, bad groups refused named) so an agent sizes variance explained with less bias than eta-squared, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`epsilon-squared-configured` / `epsilon-squared-queried`
/ `epsilon-squared-status`; a SIGKILL replay returns the stored result
exactly once). Configure groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]] journaling
observations:12.000000|epsilon:0.694444|ssbetween:72.000000|sswithin:24.000000|mswithin:2.666667
and groups=3; query probe 1 returns observations 12.000000 exact (bad
groups, bad probe refused; query before
configure refused). Status reports the observations/groups or empty. Config
carries groups/result/groups= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts epsilon-squared list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `EpsilonSquaredRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-epsilon-squared.ts`, section `epsilon-squared`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.422 adjusted-r-squared trap (PM sequence 2026-12-24z slice 7)

**What.** `adjustedRSquared({name?, op, rsquared?, observations?, predictors?, probe?})`
durable named configure/query/status, exact adjusted R-squared (R-squared penalized by predictors against residual degrees of freedom) over configured rsquared+observations+predictors (observations/adjusted/rsquared/predictors/dfresidual journaled, observations exact, bad rsquared/observations/predictors refused named) so an agent compares models without rewarding extra predictors, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`adjusted-r-squared-configured` / `adjusted-r-squared-queried`
/ `adjusted-r-squared-status`; a SIGKILL replay returns the stored result
exactly once). Configure rsquared: 0.8, observations: 20, predictors: 3 journaling
observations:20.000000|adjusted:0.762500|rsquared:0.800000|predictors:3.000000|dfresidual:16.000000
and df=16; query probe 1 returns observations 20.000000 exact (bad
rsquared, observations, predictors, bad probe refused; query before
configure refused). Status reports the observations/df or empty. Config
carries rsquared/observations/predictors/result/df= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts adjusted-r-squared list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `AdjustedRSquaredRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-adjusted-r-squared.ts`, section `adjusted-r-squared`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.423 cohens-f trap (PM sequence 2026-12-25a slice 1)

**What.** `cohensF({name?, op, groups?, probe?})`
durable named configure/query/status, exact Cohen f ANOVA effect size (square root of eta-squared over one minus eta-squared, between over within sum of squares) over configured groups (observations/effect/eta/ssbetween/sswithin journaled, observations exact, bad groups refused named) so an agent sizes group separation for power analysis, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`cohens-f-configured` / `cohens-f-queried`
/ `cohens-f-status`; a SIGKILL replay returns the stored result
exactly once). Configure groups: [[2, 4, 4, 6], [5, 7, 7, 9], [8, 10, 10, 12]] journaling
observations:12.000000|effect:1.732051|eta:0.750000|ssbetween:72.000000|sswithin:24.000000
and groups=3; query probe 1 returns observations 12.000000 exact (bad
groups, bad probe refused; query before
configure refused). Status reports the observations/groups or empty. Config
carries groups/result/groups= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts cohens-f list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `CohensFRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-cohens-f.ts`, section `cohens-f`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.424 fleiss-kappa trap (PM sequence 2026-12-25a slice 2)

**What.** `fleissKappa({name?, op, ratings?, probe?})`
durable named configure/query/status, exact Fleiss kappa multi-rater agreement (mean per-subject agreement corrected by category-proportion chance) over configured ratings (observations/kappa/agreement/chance/raters journaled, observations exact, bad ratings refused named) so an agent sizes agreement among many raters beyond chance, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`fleiss-kappa-configured` / `fleiss-kappa-queried`
/ `fleiss-kappa-status`; a SIGKILL replay returns the stored result
exactly once). Configure ratings: [[3, 0], [2, 1], [1, 2], [0, 3]] journaling
observations:4.000000|kappa:0.333333|agreement:0.666667|chance:0.500000|raters:3.000000
and categories=2; query probe 1 returns observations 4.000000 exact (bad
ratings, bad probe refused; query before
configure refused). Status reports the observations/categories or empty. Config
carries ratings/result/categories= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts fleiss-kappa list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `FleissKappaRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-fleiss-kappa.ts`, section `fleiss-kappa`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.425 scotts-pi trap (PM sequence 2026-12-25a slice 3)

**What.** `scottsPi({name?, op, table?, probe?})`
durable named configure/query/status, exact Scott pi two-rater agreement (diagonal agreement corrected by pooled-marginal chance) over configured table (observations/pi/agreement/chance/categories journaled, observations exact, bad table refused named) so an agent sizes two-rater agreement beyond pooled chance, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`scotts-pi-configured` / `scotts-pi-queried`
/ `scotts-pi-status`; a SIGKILL replay returns the stored result
exactly once). Configure table: [[10, 5], [3, 12]] journaling
observations:30.000000|pi:0.464286|agreement:0.733333|chance:0.502222|categories:2.000000
and cells=4; query probe 1 returns observations 30.000000 exact (bad
table, bad probe refused; query before
configure refused). Status reports the observations/cells or empty. Config
carries table/result/cells= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts scotts-pi list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `ScottsPiRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-scotts-pi.ts`, section `scotts-pi`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.426 bland-altman trap (PM sequence 2026-12-25a slice 4)

**What.** `blandAltman({name?, op, methodA?, methodB?, probe?})`
durable named configure/query/status, exact Bland-Altman agreement (mean method difference bias plus/minus 1.96 sample standard deviations as limits) over configured methodA+methodB (observations/bias/sd/lower/upper journaled, observations exact, bad methodA/methodB refused named) so an agent judges whether two measurement methods agree, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`bland-altman-configured` / `bland-altman-queried`
/ `bland-altman-status`; a SIGKILL replay returns the stored result
exactly once). Configure methodA: [10, 12, 14, 16, 18], methodB: [11, 12, 15, 15, 20] journaling
observations:5.000000|bias:0.600000|sd:1.140175|lower:-1.634744|upper:2.834744
and pairs=5; query probe 1 returns observations 5.000000 exact (bad
methodA, methodB, bad probe refused; query before
configure refused). Status reports the observations/pairs or empty. Config
carries methodA/methodB/result/pairs= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts bland-altman list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `BlandAltmanRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-bland-altman.ts`, section `bland-altman`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.427 aicc trap (PM sequence 2026-12-25a slice 5)

**What.** `aicc({name?, op, loglikelihood?, observations?, parameters?, probe?})`
durable named configure/query/status, exact corrected AIC AICc (AIC plus small-sample correction 2k(k+1) over n-k-1) over configured loglikelihood+observations+parameters (observations/aicc/aic/correction/parameters journaled, observations exact, bad loglikelihood/observations/parameters refused named) so an agent compares models fairly on small samples, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`aicc-configured` / `aicc-queried`
/ `aicc-status`; a SIGKILL replay returns the stored result
exactly once). Configure loglikelihood: -40, observations: 20, parameters: 3 journaling
observations:20.000000|aicc:87.500000|aic:86.000000|correction:1.500000|parameters:3.000000
and df=16; query probe 1 returns observations 20.000000 exact (bad
loglikelihood, observations, parameters, bad probe refused; query before
configure refused). Status reports the observations/df or empty. Config
carries loglikelihood/observations/parameters/result/df= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts aicc list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `AiccRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-aicc.ts`, section `aicc`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.428 mallows-cp trap (PM sequence 2026-12-25a slice 6)

**What.** `mallowsCp({name?, op, rss?, variance?, observations?, parameters?, probe?})`
durable named configure/query/status, exact Mallows Cp (residual sum of squares over error variance minus observations plus twice parameters) over configured rss+variance+observations+parameters (observations/cp/rss/variance/parameters journaled, observations exact, bad rss/variance/observations/parameters refused named) so an agent picks a regression subset balancing fit and size, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`mallows-cp-configured` / `mallows-cp-queried`
/ `mallows-cp-status`; a SIGKILL replay returns the stored result
exactly once). Configure rss: 80, variance: 4, observations: 20, parameters: 3 journaling
observations:20.000000|cp:6.000000|rss:80.000000|variance:4.000000|parameters:3.000000
and df=17; query probe 1 returns observations 20.000000 exact (bad
rss, variance, observations, parameters, bad probe refused; query before
configure refused). Status reports the observations/df or empty. Config
carries rss/variance/observations/parameters/result/df= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts mallows-cp list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `MallowsCpRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-mallows-cp.ts`, section `mallows-cp`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.429 cooks-distance trap (PM sequence 2026-12-25a slice 7)

**What.** `cooksDistance({name?, op, residuals?, leverages?, parameters?, mse?, probe?})`
durable named configure/query/status, exact Cook distance influence (squared residual over parameters times mse, scaled by leverage over one minus leverage squared, max/mean against 4/n threshold) over configured residuals+leverages+parameters+mse (observations/maxdistance/meandistance/threshold/influential journaled, observations exact, bad residuals/leverages/parameters/mse refused named) so an agent flags points that sway a regression fit, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`cooks-distance-configured` / `cooks-distance-queried`
/ `cooks-distance-status`; a SIGKILL replay returns the stored result
exactly once). Configure residuals: [1, -2, 3], leverages: [0.1, 0.2, 0.5], parameters: 2, mse: 4 journaling
observations:3.000000|maxdistance:2.250000|meandistance:0.807227|threshold:1.333333|influential:1.000000
and points=3; query probe 1 returns observations 3.000000 exact (bad
residuals, leverages, parameters, mse, bad probe refused; query before
configure refused). Status reports the observations/points or empty. Config
carries residuals/leverages/parameters/mse/result/points= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts cooks-distance list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `CooksDistanceRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-cooks-distance.ts`, section `cooks-distance`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.430 variance-inflation trap (PM sequence 2026-12-25b slice 1)

**What.** `varianceInflation({name?, op, rsquared?, probe?})`
durable named configure/query/status, exact variance inflation factor VIF (one over one minus R-squared per predictor, max/mean with minimum tolerance and count above 10) over configured rsquared (observations/maxvif/meanvif/mintolerance/flagged journaled, observations exact, bad rsquared refused named) so an agent flags multicollinear predictors inflating coefficient variance, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`variance-inflation-configured` / `variance-inflation-queried`
/ `variance-inflation-status`; a SIGKILL replay returns the stored result
exactly once). Configure rsquared: [0.5, 0.8, 0.2] journaling
observations:3.000000|maxvif:5.000000|meanvif:2.750000|mintolerance:0.200000|flagged:0.000000
and predictors=3; query probe 1 returns observations 3.000000 exact (bad
rsquared, bad probe refused; query before
configure refused). Status reports the observations/predictors or empty. Config
carries rsquared/result/predictors= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts variance-inflation list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `VarianceInflationRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-variance-inflation.ts`, section `variance-inflation`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.431 press-statistic trap (PM sequence 2026-12-25b slice 2)

**What.** `pressStatistic({name?, op, residuals?, leverages?, probe?})`
durable named configure/query/status, exact PRESS predicted residual sum of squares (deleted residuals residual over one minus leverage, squared and summed, against rss) over configured residuals+leverages (observations/press/rss/ratio/maxdeleted journaled, observations exact, bad residuals/leverages refused named) so an agent sizes leave-one-out prediction error without refitting, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`press-statistic-configured` / `press-statistic-queried`
/ `press-statistic-status`; a SIGKILL replay returns the stored result
exactly once). Configure residuals: [1, -2, 3], leverages: [0.1, 0.2, 0.5] journaling
observations:3.000000|press:43.484568|rss:14.000000|ratio:3.106041|maxdeleted:36.000000
and points=3; query probe 1 returns observations 3.000000 exact (bad
residuals, leverages, bad probe refused; query before
configure refused). Status reports the observations/points or empty. Config
carries residuals/leverages/result/points= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts press-statistic list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `PressStatisticRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-press-statistic.ts`, section `press-statistic`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.432 pseudo-r-squared trap (PM sequence 2026-12-25b slice 3)

**What.** `pseudoRSquared({name?, op, loglikelihood?, nullloglikelihood?, observations?, parameters?, probe?})`
durable named configure/query/status, exact McFadden pseudo R-squared (one minus model over null loglikelihood, with deviance) over configured loglikelihood+nullloglikelihood+observations+parameters (observations/pseudo/loglikelihood/nullloglikelihood/deviance journaled, observations exact, bad loglikelihood/nullloglikelihood/observations/parameters refused named) so an agent sizes discrete-choice model improvement over the null, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`pseudo-r-squared-configured` / `pseudo-r-squared-queried`
/ `pseudo-r-squared-status`; a SIGKILL replay returns the stored result
exactly once). Configure loglikelihood: -40, nullloglikelihood: -50, observations: 20, parameters: 3 journaling
observations:20.000000|pseudo:0.200000|loglikelihood:-40.000000|nullloglikelihood:-50.000000|deviance:80.000000
and df=17; query probe 1 returns observations 20.000000 exact (bad
loglikelihood, nullloglikelihood, observations, parameters, bad probe refused; query before
configure refused). Status reports the observations/df or empty. Config
carries loglikelihood/nullloglikelihood/observations/parameters/result/df= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts pseudo-r-squared list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `PseudoRSquaredRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-pseudo-r-squared.ts`, section `pseudo-r-squared`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.433 gini-coefficient trap (PM sequence 2026-12-25b slice 4)

**What.** `giniCoefficient({name?, op, incomes?, probe?})`
durable named configure/query/status, exact Gini coefficient (rank-weighted sorted incomes, twice the weighted sum over count times total minus count plus one over count) over configured incomes (observations/gini/mean/total/maxshare journaled, observations exact, bad incomes refused named) so an agent sizes income inequality on the zero-to-one scale, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`gini-coefficient-configured` / `gini-coefficient-queried`
/ `gini-coefficient-status`; a SIGKILL replay returns the stored result
exactly once). Configure incomes: [10, 20, 30, 40] journaling
observations:4.000000|gini:0.250000|mean:25.000000|total:100.000000|maxshare:0.400000
and households=4; query probe 1 returns observations 4.000000 exact (bad
incomes, bad probe refused; query before
configure refused). Status reports the observations/households or empty. Config
carries incomes/result/households= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts gini-coefficient list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `GiniCoefficientRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-gini-coefficient.ts`, section `gini-coefficient`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.434 theils-u trap (PM sequence 2026-12-25b slice 5)

**What.** `theilsU({name?, op, table?, probe?})`
durable named configure/query/status, exact Theil U uncertainty coefficient (mutual information over column entropy in nats, rows predicting columns) over configured table (observations/u/entropy/conditional/mutual journaled, observations exact, bad table refused named) so an agent sizes how much knowing the row category reduces column uncertainty, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`theils-u-configured` / `theils-u-queried`
/ `theils-u-status`; a SIGKILL replay returns the stored result
exactly once). Configure table: [[10, 5], [3, 12]] journaling
observations:30.000000|u:0.169202|entropy:0.684232|conditional:0.568458|mutual:0.115773
and cells=4; query probe 1 returns observations 30.000000 exact (bad
table, bad probe refused; query before
configure refused). Status reports the observations/cells or empty. Config
carries table/result/cells= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts theils-u list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `TheilsURefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-theils-u.ts`, section `theils-u`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.435 studentized-residual trap (PM sequence 2026-12-25b slice 6)

**What.** `studentizedResidual({name?, op, residuals?, leverages?, parameters?, mse?, probe?})`
durable named configure/query/status, exact externally studentized residuals (residual over deleted standard deviation times root one minus leverage, max/mean absolute against 2) over configured residuals+leverages+parameters+mse (observations/maxabs/meanabs/threshold/flagged journaled, observations exact, bad residuals/leverages/parameters/mse refused named) so an agent flags outlying points on a t scale that excludes the point itself, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`studentized-residual-configured` / `studentized-residual-queried`
/ `studentized-residual-status`; a SIGKILL replay returns the stored result
exactly once). Configure residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 2, mse: 8 journaling
observations:5.000000|maxabs:2.449490|meanabs:0.797178|threshold:2.000000|flagged:1.000000
and df=2; query probe 1 returns observations 5.000000 exact (bad
residuals, leverages, parameters, mse, bad probe refused; query before
configure refused). Status reports the observations/df or empty. Config
carries residuals/leverages/parameters/mse/result/df= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts studentized-residual list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `StudentizedResidualRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-studentized-residual.ts`, section `studentized-residual`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.436 leverage-hat trap (PM sequence 2026-12-25b slice 7)

**What.** `leverageHat({name?, op, design?, probe?})`
durable named configure/query/status, exact leverage hat values (design row times inverse Gram matrix times design row, summing to parameters, max/mean against twice parameters over points) over configured design (observations/maxhat/meanhat/sumhat/threshold journaled, observations exact, bad design refused named) so an agent flags design points with outsized pull on the fit before seeing outcomes, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`leverage-hat-configured` / `leverage-hat-queried`
/ `leverage-hat-status`; a SIGKILL replay returns the stored result
exactly once). Configure design: [[1, 0], [1, 1], [1, 2], [1, 3]] journaling
observations:4.000000|maxhat:0.700000|meanhat:0.500000|sumhat:2.000000|threshold:1.000000
and parameters=2; query probe 1 returns observations 4.000000 exact (bad
design, bad probe refused; query before
configure refused). Status reports the observations/parameters or empty. Config
carries design/result/parameters= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts leverage-hat list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `LeverageHatRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-leverage-hat.ts`, section `leverage-hat`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.437 holm-bonferroni trap (PM sequence 2026-12-25c slice 1)

**What.** `holmBonferroni({name?, op, pvalues?, alpha?, probe?})`
durable named configure/query/status, exact Holm-Bonferroni step-down (sorted p-values against alpha over remaining tests, monotone adjusted p-values capped at one) over configured pvalues+alpha (observations/rejected/minadjusted/maxadjusted/alpha journaled, observations exact, bad pvalues/alpha refused named) so an agent controls family-wise error across many hypotheses with more power than plain Bonferroni, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`holm-bonferroni-configured` / `holm-bonferroni-queried`
/ `holm-bonferroni-status`; a SIGKILL replay returns the stored result
exactly once). Configure pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 journaling
observations:4.000000|rejected:2.000000|minadjusted:0.020000|maxadjusted:0.060000|alpha:0.050000
and tests=4; query probe 1 returns observations 4.000000 exact (bad
pvalues, alpha, bad probe refused; query before
configure refused). Status reports the observations/tests or empty. Config
carries pvalues/alpha/result/tests= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts holm-bonferroni list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `HolmBonferroniRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-holm-bonferroni.ts`, section `holm-bonferroni`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.438 dffits trap (PM sequence 2026-12-25c slice 2)

**What.** `dffits({name?, op, residuals?, leverages?, parameters?, mse?, probe?})`
durable named configure/query/status, exact DFFITS influence (externally studentized residual times root leverage over one minus leverage, max/mean absolute against twice root parameters over points) over configured residuals+leverages+parameters+mse (observations/maxabs/meanabs/threshold/flagged journaled, observations exact, bad residuals/leverages/parameters/mse refused named) so an agent flags points whose deletion moves the fitted values most, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`dffits-configured` / `dffits-queried`
/ `dffits-status`; a SIGKILL replay returns the stored result
exactly once). Configure residuals: [1, -2, 3, 0.5, -1], leverages: [0.1, 0.2, 0.5, 0.25, 0.2], parameters: 2, mse: 8 journaling
observations:5.000000|maxabs:2.449490|meanabs:0.635748|threshold:1.264911|flagged:1.000000
and df=2; query probe 1 returns observations 5.000000 exact (bad
residuals, leverages, parameters, mse, bad probe refused; query before
configure refused). Status reports the observations/df or empty. Config
carries residuals/leverages/parameters/mse/result/df= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts dffits list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `DffitsRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-dffits.ts`, section `dffits`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.439 hosmer-lemeshow trap (PM sequence 2026-12-25c slice 3)

**What.** `hosmerLemeshow({name?, op, sizes?, observed?, expected?, probe?})`
durable named configure/query/status, exact Hosmer-Lemeshow grouped calibration statistic (observed minus expected events squared over expected times one minus expected over group size, summed over groups, df groups minus two) over configured sizes+observed+expected (observations/statistic/df/observed/expected journaled, observations exact, bad sizes/observed/expected refused named) so an agent checks whether predicted probabilities match observed event rates by risk group, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`hosmer-lemeshow-configured` / `hosmer-lemeshow-queried`
/ `hosmer-lemeshow-status`; a SIGKILL replay returns the stored result
exactly once). Configure sizes: [10, 10, 10, 10], observed: [1, 3, 6, 9], expected: [1.2, 3.5, 5.8, 8.5] journaling
observations:40.000000|statistic:0.360268|df:2.000000|observed:19.000000|expected:19.000000
and groups=4; query probe 1 returns observations 40.000000 exact (bad
sizes, observed, expected, bad probe refused; query before
configure refused). Status reports the observations/groups or empty. Config
carries sizes/observed/expected/result/groups= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts hosmer-lemeshow list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `HosmerLemeshowRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-hosmer-lemeshow.ts`, section `hosmer-lemeshow`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.440 matthews-correlation trap (PM sequence 2026-12-25c slice 4)

**What.** `matthewsCorrelation({name?, op, truepositives?, falsepositives?, truenegatives?, falsenegatives?, probe?})`
durable named configure/query/status, exact Matthews correlation coefficient (true-positive times true-negative minus false-positive times false-negative over the root of the four margin products, with accuracy/sensitivity/specificity) over configured truepositives+falsepositives+truenegatives+falsenegatives (observations/mcc/accuracy/sensitivity/specificity journaled, observations exact, bad truepositives/falsepositives/truenegatives/falsenegatives refused named) so an agent scores an imbalanced classifier on all four confusion cells at once, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`matthews-correlation-configured` / `matthews-correlation-queried`
/ `matthews-correlation-status`; a SIGKILL replay returns the stored result
exactly once). Configure truepositives: 40, falsepositives: 10, truenegatives: 45, falsenegatives: 5 journaling
observations:100.000000|mcc:0.703526|accuracy:0.850000|sensitivity:0.888889|specificity:0.818182
and positives=45; query probe 1 returns observations 100.000000 exact (bad
truepositives, falsepositives, truenegatives, falsenegatives, bad probe refused; query before
configure refused). Status reports the observations/positives or empty. Config
carries truepositives/falsepositives/truenegatives/falsenegatives/result/positives= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts matthews-correlation list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `MatthewsCorrelationRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-matthews-correlation.ts`, section `matthews-correlation`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.441 intraclass-correlation trap (PM sequence 2026-12-25c slice 5)

**What.** `intraclassCorrelation({name?, op, ratings?, probe?})`
durable named configure/query/status, exact intraclass correlation ICC(1,1) one-way random effects (between minus within mean square over between plus raters minus one times within, from a subjects-by-raters ratings matrix) over configured ratings (observations/icc/msbetween/mswithin/grandmean journaled, observations exact, bad ratings refused named) so an agent sizes rater agreement against subject spread before trusting averaged scores, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`intraclass-correlation-configured` / `intraclass-correlation-queried`
/ `intraclass-correlation-status`; a SIGKILL replay returns the stored result
exactly once). Configure ratings: [[9, 8, 10], [6, 5, 7], [8, 9, 8], [4, 5, 3]] journaling
observations:12.000000|icc:0.855769|msbetween:15.666667|mswithin:0.833333|grandmean:6.833333
and subjects=4; query probe 1 returns observations 12.000000 exact (bad
ratings, bad probe refused; query before
configure refused). Status reports the observations/subjects or empty. Config
carries ratings/result/subjects= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts intraclass-correlation list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `IntraclassCorrelationRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-intraclass-correlation.ts`, section `intraclass-correlation`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.442 goldfeld-quandt trap (PM sequence 2026-12-25c slice 6)

**What.** `goldfeldQuandt({name?, op, rsslow?, dflow?, rsshigh?, dfhigh?, probe?})`
durable named configure/query/status, exact Goldfeld-Quandt heteroskedasticity F ratio (high-group residual variance over low-group residual variance from split residual sums of squares and their degrees of freedom) over configured rsslow+dflow+rsshigh+dfhigh (observations/fstatistic/variance1/variance2/ratio journaled, observations exact, bad rsslow/dflow/rsshigh/dfhigh refused named) so an agent tests whether error variance grows across the ordering variable, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`goldfeld-quandt-configured` / `goldfeld-quandt-queried`
/ `goldfeld-quandt-status`; a SIGKILL replay returns the stored result
exactly once). Configure rsslow: 20, dflow: 10, rsshigh: 60, dfhigh: 10 journaling
observations:20.000000|fstatistic:3.000000|variance1:2.000000|variance2:6.000000|ratio:3.000000
and df=10/10; query probe 1 returns observations 20.000000 exact (bad
rsslow, dflow, rsshigh, dfhigh, bad probe refused; query before
configure refused). Status reports the observations/df or empty. Config
carries rsslow/dflow/rsshigh/dfhigh/result/df= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts goldfeld-quandt list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `GoldfeldQuandtRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-goldfeld-quandt.ts`, section `goldfeld-quandt`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.443 youden-index trap (PM sequence 2026-12-25c slice 7)

**What.** `youdenIndex({name?, op, sensitivities?, specificities?, probe?})`
durable named configure/query/status, exact Youden index (sensitivity plus specificity minus one per candidate threshold, best threshold with its sensitivity/specificity and mean J) over configured sensitivities+specificities (observations/bestj/sensitivity/specificity/meanj journaled, observations exact, bad sensitivities/specificities refused named) so an agent picks the classification threshold farthest from chance, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`youden-index-configured` / `youden-index-queried`
/ `youden-index-status`; a SIGKILL replay returns the stored result
exactly once). Configure sensitivities: [0.6, 0.8, 0.9, 0.95], specificities: [0.95, 0.85, 0.7, 0.5] journaling
observations:4.000000|bestj:0.650000|sensitivity:0.800000|specificity:0.850000|meanj:0.562500
and bestindex=1; query probe 1 returns observations 4.000000 exact (bad
sensitivities, specificities, bad probe refused; query before
configure refused). Status reports the observations/bestindex or empty. Config
carries sensitivities/specificities/result/bestindex= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts youden-index list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `YoudenIndexRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-youden-index.ts`, section `youden-index`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.444 welch-t-test trap (PM sequence 2026-12-25d slice 1)

**What.** `welchTTest({name?, op, mean1?, mean2?, variance1?, variance2?, size1?, size2?, probe?})`
durable named configure/query/status, exact Welch two-sample t-test (mean difference over root variance-over-size sum, Welch-Satterthwaite degrees of freedom) over configured mean1+mean2+variance1+variance2+size1+size2 (observations/tstatistic/df/difference/standarderror journaled, observations exact, bad mean1/mean2/variance1/variance2/size1/size2 refused named) so an agent compares two group means without assuming equal variances, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`welch-t-test-configured` / `welch-t-test-queried`
/ `welch-t-test-status`; a SIGKILL replay returns the stored result
exactly once). Configure mean1: 10, mean2: 8, variance1: 4, variance2: 9, size1: 12, size2: 15 journaling
observations:27.000000|tstatistic:2.070197|df:24.322321|difference:2.000000|standarderror:0.966092
and groups=2; query probe 1 returns observations 27.000000 exact (bad
mean1, mean2, variance1, variance2, size1, size2, bad probe refused; query before
configure refused). Status reports the observations/groups or empty. Config
carries mean1/mean2/variance1/variance2/size1/size2/result/groups= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts welch-t-test list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `WelchTTestRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-welch-t-test.ts`, section `welch-t-test`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.445 sidak-correction trap (PM sequence 2026-12-25d slice 2)

**What.** `sidakCorrection({name?, op, pvalues?, alpha?, probe?})`
durable named configure/query/status, exact Sidak correction (adjusted p-values one minus one-minus-p to the tests power, per-test alpha one minus one-minus-alpha to the reciprocal-tests power) over configured pvalues+alpha (observations/rejected/minadjusted/maxadjusted/peralpha journaled, observations exact, bad pvalues/alpha refused named) so an agent controls family-wise error for independent tests slightly sharper than Bonferroni, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`sidak-correction-configured` / `sidak-correction-queried`
/ `sidak-correction-status`; a SIGKILL replay returns the stored result
exactly once). Configure pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 journaling
observations:4.000000|rejected:2.000000|minadjusted:0.019850|maxadjusted:0.150653|peralpha:0.012741
and tests=4; query probe 1 returns observations 4.000000 exact (bad
pvalues, alpha, bad probe refused; query before
configure refused). Status reports the observations/tests or empty. Config
carries pvalues/alpha/result/tests= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts sidak-correction list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `SidakCorrectionRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-sidak-correction.ts`, section `sidak-correction`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.446 hochberg-stepup trap (PM sequence 2026-12-25d slice 3)

**What.** `hochbergStepup({name?, op, pvalues?, alpha?, probe?})`
durable named configure/query/status, exact Hochberg step-up procedure (sorted p-values scanned from largest against alpha over remaining rank, monotone adjusted p-values capped at one) over configured pvalues+alpha (observations/rejected/minadjusted/maxadjusted/alpha journaled, observations exact, bad pvalues/alpha refused named) so an agent controls family-wise error with a step-up scan more powerful than Holm under independence, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`hochberg-stepup-configured` / `hochberg-stepup-queried`
/ `hochberg-stepup-status`; a SIGKILL replay returns the stored result
exactly once). Configure pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 journaling
observations:4.000000|rejected:4.000000|minadjusted:0.020000|maxadjusted:0.040000|alpha:0.050000
and tests=4; query probe 1 returns observations 4.000000 exact (bad
pvalues, alpha, bad probe refused; query before
configure refused). Status reports the observations/tests or empty. Config
carries pvalues/alpha/result/tests= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts hochberg-stepup list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `HochbergStepupRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-hochberg-stepup.ts`, section `hochberg-stepup`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.447 diagnostic-odds-ratio trap (PM sequence 2026-12-25d slice 4)

**What.** `diagnosticOddsRatio({name?, op, truepositives?, falsepositives?, truenegatives?, falsenegatives?, probe?})`
durable named configure/query/status, exact diagnostic odds ratio (true-positive times true-negative over false-positive times false-negative, with sensitivity/specificity/positive predictive value) over configured truepositives+falsepositives+truenegatives+falsenegatives (observations/dor/sensitivity/specificity/ppv journaled, observations exact, bad truepositives/falsepositives/truenegatives/falsenegatives refused named) so an agent summarizes a diagnostic test discrimination in one odds number, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`diagnostic-odds-ratio-configured` / `diagnostic-odds-ratio-queried`
/ `diagnostic-odds-ratio-status`; a SIGKILL replay returns the stored result
exactly once). Configure truepositives: 40, falsepositives: 10, truenegatives: 45, falsenegatives: 5 journaling
observations:100.000000|dor:36.000000|sensitivity:0.888889|specificity:0.818182|ppv:0.800000
and positives=45; query probe 1 returns observations 100.000000 exact (bad
truepositives, falsepositives, truenegatives, falsenegatives, bad probe refused; query before
configure refused). Status reports the observations/positives or empty. Config
carries truepositives/falsepositives/truenegatives/falsenegatives/result/positives= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts diagnostic-odds-ratio list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `DiagnosticOddsRatioRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-diagnostic-odds-ratio.ts`, section `diagnostic-odds-ratio`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.448 risk-ratio trap (PM sequence 2026-12-25d slice 5)

**What.** `riskRatio({name?, op, exposedevents?, exposedtotal?, unexposedevents?, unexposedtotal?, probe?})`
durable named configure/query/status, exact risk ratio (exposed event risk over unexposed event risk, with both risks and the risk difference) over configured exposedevents+exposedtotal+unexposedevents+unexposedtotal (observations/riskratio/riskexposed/riskunexposed/riskdifference journaled, observations exact, bad exposedevents/exposedtotal/unexposedevents/unexposedtotal refused named) so an agent sizes how much an exposure multiplies event risk, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`risk-ratio-configured` / `risk-ratio-queried`
/ `risk-ratio-status`; a SIGKILL replay returns the stored result
exactly once). Configure exposedevents: 30, exposedtotal: 100, unexposedevents: 15, unexposedtotal: 100 journaling
observations:200.000000|riskratio:2.000000|riskexposed:0.300000|riskunexposed:0.150000|riskdifference:0.150000
and oddsratio=2.428571; query probe 1 returns observations 200.000000 exact (bad
exposedevents, exposedtotal, unexposedevents, unexposedtotal, bad probe refused; query before
configure refused). Status reports the observations/oddsratio or empty. Config
carries exposedevents/exposedtotal/unexposedevents/unexposedtotal/result/oddsratio= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts risk-ratio list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `RiskRatioRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-risk-ratio.ts`, section `risk-ratio`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.449 number-needed-to-treat trap (PM sequence 2026-12-25d slice 6)

**What.** `numberNeededToTreat({name?, op, controlevents?, controltotal?, treatmentevents?, treatmenttotal?, probe?})`
durable named configure/query/status, exact number needed to treat (reciprocal of control minus treatment event rate, with absolute and relative risk reduction and control event rate) over configured controlevents+controltotal+treatmentevents+treatmenttotal (observations/nnt/arr/rrr/cer journaled, observations exact, bad controlevents/controltotal/treatmentevents/treatmenttotal refused named) so an agent states how many patients to treat to prevent one event, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`number-needed-to-treat-configured` / `number-needed-to-treat-queried`
/ `number-needed-to-treat-status`; a SIGKILL replay returns the stored result
exactly once). Configure controlevents: 40, controltotal: 200, treatmentevents: 25, treatmenttotal: 200 journaling
observations:400.000000|nnt:13.333333|arr:0.075000|rrr:0.375000|cer:0.200000
and eer=0.125000; query probe 1 returns observations 400.000000 exact (bad
controlevents, controltotal, treatmentevents, treatmenttotal, bad probe refused; query before
configure refused). Status reports the observations/eer or empty. Config
carries controlevents/controltotal/treatmentevents/treatmenttotal/result/eer= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts number-needed-to-treat list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `NumberNeededToTreatRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-number-needed-to-treat.ts`, section `number-needed-to-treat`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.450 cohens-h trap (PM sequence 2026-12-25d slice 7)

**What.** `cohensH({name?, op, proportion1?, proportion2?, probe?})`
durable named configure/query/status, exact Cohen h effect size for two proportions (twice arcsine root proportion difference, with both transformed values and the raw difference) over configured proportion1+proportion2 (observations/h/phi1/phi2/difference journaled, observations exact, bad proportion1/proportion2 refused named) so an agent sizes a proportion gap on a variance-stabilized scale, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`cohens-h-configured` / `cohens-h-queried`
/ `cohens-h-status`; a SIGKILL replay returns the stored result
exactly once). Configure proportion1: 0.6, proportion2: 0.4 journaling
observations:2.000000|h:0.402716|phi1:1.772154|phi2:1.369438|difference:0.200000
and absh=0.402716; query probe 1 returns observations 2.000000 exact (bad
proportion1, proportion2, bad probe refused; query before
configure refused). Status reports the observations/absh or empty. Config
carries proportion1/proportion2/result/absh= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts cohens-h list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `CohensHRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-cohens-h.ts`, section `cohens-h`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.451 attributable-fraction trap (PM sequence 2026-12-25e slice 1)

**What.** `attributableFraction({name?, op, exposedevents?, exposedtotal?, unexposedevents?, unexposedtotal?, probe?})`
durable named configure/query/status, exact attributable fraction among the exposed (exposed minus unexposed event risk over exposed risk, with both risks and the risk difference) over configured exposedevents+exposedtotal+unexposedevents+unexposedtotal (observations/af/riskexposed/riskunexposed/riskdifference journaled, observations exact, bad exposedevents/exposedtotal/unexposedevents/unexposedtotal refused named) so an agent states what share of exposed cases the exposure itself accounts for, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`attributable-fraction-configured` / `attributable-fraction-queried`
/ `attributable-fraction-status`; a SIGKILL replay returns the stored result
exactly once). Configure exposedevents: 30, exposedtotal: 100, unexposedevents: 15, unexposedtotal: 100 journaling
observations:200.000000|af:0.500000|riskexposed:0.300000|riskunexposed:0.150000|riskdifference:0.150000
and nnh=6.666667; query probe 1 returns observations 200.000000 exact (bad
exposedevents, exposedtotal, unexposedevents, unexposedtotal, bad probe refused; query before
configure refused). Status reports the observations/nnh or empty. Config
carries exposedevents/exposedtotal/unexposedevents/unexposedtotal/result/nnh= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts attributable-fraction list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `AttributableFractionRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-attributable-fraction.ts`, section `attributable-fraction`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.452 population-attributable-fraction trap (PM sequence 2026-12-25e slice 2)

**What.** `populationAttributableFraction({name?, op, prevalence?, relativerisk?, probe?})`
durable named configure/query/status, exact Levin population attributable fraction (prevalence times relative-risk-minus-one over one plus that product, with the excess product) over configured prevalence+relativerisk (observations/paf/prevalence/relativerisk/excess journaled, observations exact, bad prevalence/relativerisk refused named) so an agent states what share of all population cases an exposure accounts for, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`population-attributable-fraction-configured` / `population-attributable-fraction-queried`
/ `population-attributable-fraction-status`; a SIGKILL replay returns the stored result
exactly once). Configure prevalence: 0.25, relativerisk: 2 journaling
observations:2.000000|paf:0.200000|prevalence:0.250000|relativerisk:2.000000|excess:0.250000
and denominator=1.250000; query probe 1 returns observations 2.000000 exact (bad
prevalence, relativerisk, bad probe refused; query before
configure refused). Status reports the observations/denominator or empty. Config
carries prevalence/relativerisk/result/denominator= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts population-attributable-fraction list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `PopulationAttributableFractionRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-population-attributable-fraction.ts`, section `population-attributable-fraction`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.453 benjamini-yekutieli trap (PM sequence 2026-12-25e slice 3)

**What.** `benjaminiYekutieli({name?, op, pvalues?, alpha?, probe?})`
durable named configure/query/status, exact Benjamini-Yekutieli false-discovery procedure (sorted p-values against rank alpha over tests times the harmonic factor, monotone adjusted p-values capped at one) over configured pvalues+alpha (observations/rejected/minadjusted/maxadjusted/alpha journaled, observations exact, bad pvalues/alpha refused named) so an agent controls false discovery rate under arbitrary dependence between tests, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`benjamini-yekutieli-configured` / `benjamini-yekutieli-queried`
/ `benjamini-yekutieli-status`; a SIGKILL replay returns the stored result
exactly once). Configure pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 journaling
observations:4.000000|rejected:2.000000|minadjusted:0.041667|maxadjusted:0.083333|alpha:0.050000
and harmonic=2.083333; query probe 1 returns observations 4.000000 exact (bad
pvalues, alpha, bad probe refused; query before
configure refused). Status reports the observations/harmonic or empty. Config
carries pvalues/alpha/result/harmonic= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts benjamini-yekutieli list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `BenjaminiYekutieliRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-benjamini-yekutieli.ts`, section `benjamini-yekutieli`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.454 cohens-w trap (PM sequence 2026-12-25e slice 4)

**What.** `cohensW({name?, op, observed?, expected?, probe?})`
durable named configure/query/status, exact Cohen w chi-square effect size (root sum of squared observed-minus-expected proportion gaps over expected, with max and mean absolute deviation) over configured observed+expected (observations/w/wsquared/maxdeviation/meandeviation journaled, observations exact, bad observed/expected refused named) so an agent sizes a categorical distribution shift on the chi-square scale, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`cohens-w-configured` / `cohens-w-queried`
/ `cohens-w-status`; a SIGKILL replay returns the stored result
exactly once). Configure observed: [0.5, 0.3, 0.2], expected: [0.4, 0.4, 0.2] journaling
observations:3.000000|w:0.223607|wsquared:0.050000|maxdeviation:0.100000|meandeviation:0.066667
and categories=3; query probe 1 returns observations 3.000000 exact (bad
observed, expected, bad probe refused; query before
configure refused). Status reports the observations/categories or empty. Config
carries observed/expected/result/categories= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts cohens-w list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `CohensWRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-cohens-w.ts`, section `cohens-w`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.455 spearman-brown trap (PM sequence 2026-12-25e slice 5)

**What.** `spearmanBrown({name?, op, correlation?, lengthfactor?, probe?})`
durable named configure/query/status, exact Spearman-Brown prophecy reliability (length factor times correlation over one plus length-minus-one times correlation, with the reliability gain) over configured correlation+lengthfactor (observations/reliability/correlation/lengthfactor/gain journaled, observations exact, bad correlation/lengthfactor refused named) so an agent predicts test reliability after lengthening or shortening a scale, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`spearman-brown-configured` / `spearman-brown-queried`
/ `spearman-brown-status`; a SIGKILL replay returns the stored result
exactly once). Configure correlation: 0.8, lengthfactor: 2 journaling
observations:2.000000|reliability:0.888889|correlation:0.800000|lengthfactor:2.000000|gain:0.088889
and semfactor=0.333333; query probe 1 returns observations 2.000000 exact (bad
correlation, lengthfactor, bad probe refused; query before
configure refused). Status reports the observations/semfactor or empty. Config
carries correlation/lengthfactor/result/semfactor= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts spearman-brown list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `SpearmanBrownRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-spearman-brown.ts`, section `spearman-brown`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.456 bowker-symmetry trap (PM sequence 2026-12-25e slice 6)

**What.** `bowkerSymmetry({name?, op, table?, probe?})`
durable named configure/query/status, exact Bowker symmetry chi-square (squared off-diagonal mirror differences over their pair sums, summed over pairs, df pairs) over configured table (observations/statistic/df/pairs/meanpair journaled, observations exact, bad table refused named) so an agent tests whether a square contingency table is symmetric across its diagonal, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`bowker-symmetry-configured` / `bowker-symmetry-queried`
/ `bowker-symmetry-status`; a SIGKILL replay returns the stored result
exactly once). Configure table: [[10, 5, 2], [3, 12, 4], [1, 6, 9]] journaling
observations:52.000000|statistic:1.233333|df:3.000000|pairs:3.000000|meanpair:0.411111
and maxpair=0.500000; query probe 1 returns observations 52.000000 exact (bad
table, bad probe refused; query before
configure refused). Status reports the observations/maxpair or empty. Config
carries table/result/maxpair= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts bowker-symmetry list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `BowkerSymmetryRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-bowker-symmetry.ts`, section `bowker-symmetry`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.457 wald-test trap (PM sequence 2026-12-25e slice 7)

**What.** `waldTest({name?, op, estimate?, nullvalue?, standarderror?, probe?})`
durable named configure/query/status, exact Wald test (estimate minus null value over standard error as z, its square as chi-square, with the difference and variance) over configured estimate+nullvalue+standarderror (observations/zstatistic/chisquare/difference/variance journaled, observations exact, bad estimate/nullvalue/standarderror refused named) so an agent tests an estimate against its null on the standard-error scale, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`wald-test-configured` / `wald-test-queried`
/ `wald-test-status`; a SIGKILL replay returns the stored result
exactly once). Configure estimate: 1.8, nullvalue: 1, standarderror: 0.4 journaling
observations:3.000000|zstatistic:2.000000|chisquare:4.000000|difference:0.800000|variance:0.160000
and absz=2.000000; query probe 1 returns observations 3.000000 exact (bad
estimate, nullvalue, standarderror, bad probe refused; query before
configure refused). Status reports the observations/absz or empty. Config
carries estimate/nullvalue/standarderror/result/absz= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts wald-test list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `WaldTestRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-wald-test.ts`, section `wald-test`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.458 score-test trap (PM sequence 2026-12-25f slice 1)

**What.** `scoreTest({name?, op, successes?, trials?, nullproportion?, probe?})`
durable named configure/query/status, exact Rao score test for a proportion (observed proportion minus null proportion over the null standard error as z, its square as chi-square) over configured successes+trials+nullproportion (observations/zstatistic/chisquare/proportion/nullproportion journaled, observations exact, bad successes/trials/nullproportion refused named) so an agent tests a proportion on the null-variance scale, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`score-test-configured` / `score-test-queried`
/ `score-test-status`; a SIGKILL replay returns the stored result
exactly once). Configure successes: 60, trials: 100, nullproportion: 0.5 journaling
observations:100.000000|zstatistic:2.000000|chisquare:4.000000|proportion:0.600000|nullproportion:0.500000
and standarderror=0.050000; query probe 1 returns observations 100.000000 exact (bad
successes, trials, nullproportion, bad probe refused; query before
configure refused). Status reports the observations/standarderror or empty. Config
carries successes/trials/nullproportion/result/standarderror= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts score-test list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `ScoreTestRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-score-test.ts`, section `score-test`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.459 moods-median trap (PM sequence 2026-12-25f slice 2)

**What.** `moodsMedian({name?, op, table?, probe?})`
durable named configure/query/status, exact Mood median test chi-square (Pearson chi-square of the two-group above/below-median count table, df one, with column totals) over configured table (observations/statistic/df/above/below journaled, observations exact, bad table refused named) so an agent tests whether two groups share a median from split counts, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`moods-median-configured` / `moods-median-queried`
/ `moods-median-status`; a SIGKILL replay returns the stored result
exactly once). Configure table: [[30, 20], [18, 32]] journaling
observations:100.000000|statistic:5.769231|df:1.000000|above:48.000000|below:52.000000
and oddsratio=2.666667; query probe 1 returns observations 100.000000 exact (bad
table, bad probe refused; query before
configure refused). Status reports the observations/oddsratio or empty. Config
carries table/result/oddsratio= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts moods-median list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `MoodsMedianRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-moods-median.ts`, section `moods-median`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.460 cochran-armitage trap (PM sequence 2026-12-25f slice 3)

**What.** `cochranArmitage({name?, op, scores?, events?, totals?, probe?})`
durable named configure/query/status, exact Cochran-Armitage trend test (score-weighted event deviations over the pooled-proportion variance as z, its square as chi-square) over configured scores+events+totals (observations/zstatistic/chisquare/proportion/trend journaled, observations exact, bad scores/events/totals refused named) so an agent tests for a linear trend in proportions across ordered groups, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`cochran-armitage-configured` / `cochran-armitage-queried`
/ `cochran-armitage-status`; a SIGKILL replay returns the stored result
exactly once). Configure scores: [0, 1, 2], events: [5, 12, 20], totals: [50, 50, 50] journaling
observations:150.000000|zstatistic:3.479705|chisquare:12.108347|proportion:0.246667|trend:15.000000
and variance=18.582222; query probe 1 returns observations 150.000000 exact (bad
scores, events, totals, bad probe refused; query before
configure refused). Status reports the observations/variance or empty. Config
carries scores/events/totals/result/variance= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts cochran-armitage list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `CochranArmitageRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-cochran-armitage.ts`, section `cochran-armitage`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.461 jonckheere-terpstra trap (PM sequence 2026-12-25f slice 4)

**What.** `jonckheereTerpstra({name?, op, groups?, probe?})`
durable named configure/query/status, exact Jonckheere-Terpstra ordered-alternatives statistic (sum of pairwise Mann-Whitney counts across ordered groups, its null mean and z) over configured groups (observations/statistic/expected/zstatistic/groups journaled, observations exact, bad groups refused named) so an agent tests for an ordered shift across several groups, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`jonckheere-terpstra-configured` / `jonckheere-terpstra-queried`
/ `jonckheere-terpstra-status`; a SIGKILL replay returns the stored result
exactly once). Configure groups: [[1, 3], [2, 5], [4, 7]] journaling
observations:6.000000|statistic:10.000000|expected:6.000000|zstatistic:1.589439|groups:3.000000
and variance=6.333333; query probe 1 returns observations 6.000000 exact (bad
groups, bad probe refused; query before
configure refused). Status reports the observations/variance or empty. Config
carries groups/result/variance= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts jonckheere-terpstra list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `JonckheereTerpstraRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-jonckheere-terpstra.ts`, section `jonckheere-terpstra`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.462 grubbs-test trap (PM sequence 2026-12-25f slice 5)

**What.** `grubbsTest({name?, op, values?, probe?})`
durable named configure/query/status, exact Grubbs outlier statistic (largest absolute deviation from the mean over the sample standard deviation, with mean and sd) over configured values (observations/statistic/mean/sd/maxdeviation journaled, observations exact, bad values refused named) so an agent sizes the most extreme point against the sample spread, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`grubbs-test-configured` / `grubbs-test-queried`
/ `grubbs-test-status`; a SIGKILL replay returns the stored result
exactly once). Configure values: [2, 3, 3, 4, 4, 5, 12] journaling
observations:7.000000|statistic:2.173331|mean:4.714286|sd:3.352327|maxdeviation:7.285714
and outlier=12.000000; query probe 1 returns observations 7.000000 exact (bad
values, bad probe refused; query before
configure refused). Status reports the observations/outlier or empty. Config
carries values/result/outlier= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts grubbs-test list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `GrubbsTestRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-grubbs-test.ts`, section `grubbs-test`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.463 dixon-q trap (PM sequence 2026-12-25f slice 6)

**What.** `dixonQ({name?, op, values?, probe?})`
durable named configure/query/status, exact Dixon Q outlier statistic (gap from the suspect maximum to its nearest neighbor over the full range) over configured values (observations/statistic/gap/range/suspect journaled, observations exact, bad values refused named) so an agent sizes a suspect maximum against the sample range, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`dixon-q-configured` / `dixon-q-queried`
/ `dixon-q-status`; a SIGKILL replay returns the stored result
exactly once). Configure values: [1, 2, 3, 4, 10] journaling
observations:5.000000|statistic:0.666667|gap:6.000000|range:9.000000|suspect:10.000000
and neighbor=4.000000; query probe 1 returns observations 5.000000 exact (bad
values, bad probe refused; query before
configure refused). Status reports the observations/neighbor or empty. Config
carries values/result/neighbor= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts dixon-q list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `DixonQRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-dixon-q.ts`, section `dixon-q`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.464 hartley-fmax trap (PM sequence 2026-12-25f slice 7)

**What.** `hartleyFmax({name?, op, groups?, probe?})`
durable named configure/query/status, exact Hartley Fmax variance-ratio statistic (largest group sample variance over the smallest, with both variances) over configured groups (observations/statistic/maxvariance/minvariance/groups journaled, observations exact, bad groups refused named) so an agent tests homogeneity of group variances by their extreme ratio, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`hartley-fmax-configured` / `hartley-fmax-queried`
/ `hartley-fmax-status`; a SIGKILL replay returns the stored result
exactly once). Configure groups: [[1, 2, 3], [2, 4, 6], [1, 5, 9]] journaling
observations:9.000000|statistic:16.000000|maxvariance:16.000000|minvariance:1.000000|groups:3.000000
and meanvariance=7.000000; query probe 1 returns observations 9.000000 exact (bad
groups, bad probe refused; query before
configure refused). Status reports the observations/meanvariance or empty. Config
carries groups/result/meanvariance= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts hartley-fmax list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `HartleyFmaxRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-hartley-fmax.ts`, section `hartley-fmax`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.465 vanderweele-evalue trap (PM sequence 2026-12-25g slice 1)

**What.** `vanderweeleEvalue({name?, op, riskratio?, probe?})`
durable named configure/query/status, exact VanderWeele E-value for unmeasured confounding (inverted risk ratio plus the root of inverted times inverted-minus-one, with the inverted ratio and its excess) over configured riskratio (observations/evalue/riskratio/inverted/excess journaled, observations exact, bad riskratio refused named) so an agent states how strong an unmeasured confounder would need to be to explain an association away, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`vanderweele-evalue-configured` / `vanderweele-evalue-queried`
/ `vanderweele-evalue-status`; a SIGKILL replay returns the stored result
exactly once). Configure riskratio: 2 journaling
observations:1.000000|evalue:3.414214|riskratio:2.000000|inverted:2.000000|excess:1.000000
and sqrtterm=1.414214; query probe 1 returns observations 1.000000 exact (bad
riskratio, bad probe refused; query before
configure refused). Status reports the observations/sqrtterm or empty. Config
carries riskratio/result/sqrtterm= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts vanderweele-evalue list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `VanderweeleEvalueRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-vanderweele-evalue.ts`, section `vanderweele-evalue`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.466 win-ratio trap (PM sequence 2026-12-25g slice 2)

**What.** `winRatio({name?, op, wins?, losses?, ties?, probe?})`
durable named configure/query/status, exact win ratio for a hierarchical composite endpoint (wins over losses, win odds splitting ties, and the net benefit per pair) over configured wins+losses+ties (observations/winratio/winodds/netbenefit/ties journaled, observations exact, bad wins/losses/ties refused named) so an agent summarizes pairwise treatment wins against losses with ties handled, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`win-ratio-configured` / `win-ratio-queried`
/ `win-ratio-status`; a SIGKILL replay returns the stored result
exactly once). Configure wins: 40, losses: 25, ties: 10 journaling
observations:75.000000|winratio:1.600000|winodds:1.500000|netbenefit:0.200000|ties:10.000000
and winprobability=0.600000; query probe 1 returns observations 75.000000 exact (bad
wins, losses, ties, bad probe refused; query before
configure refused). Status reports the observations/winprobability or empty. Config
carries wins/losses/ties/result/winprobability= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts win-ratio list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `WinRatioRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-win-ratio.ts`, section `win-ratio`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.467 mantel-haenszel trap (PM sequence 2026-12-25g slice 3)

**What.** `mantelHaenszel({name?, op, a?, b?, c?, d?, probe?})`
durable named configure/query/status, exact Mantel-Haenszel pooled odds ratio across stratified two-by-two tables (sum of a-times-d over stratum size over sum of b-times-c over stratum size, with the Cochran-Mantel-Haenszel chi-square) over configured a+b+c+d (observations/oddsratio/cmhchisquare/strata/numerator journaled, observations exact, bad a/b/c/d refused named) so an agent pools an odds ratio across strata adjusting for the stratifier, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`mantel-haenszel-configured` / `mantel-haenszel-queried`
/ `mantel-haenszel-status`; a SIGKILL replay returns the stored result
exactly once). Configure a: [8, 12], b: [2, 8], c: [4, 6], d: [6, 14] journaling
observations:60.000000|oddsratio:4.125000|cmhchisquare:6.576145|strata:2.000000|numerator:6.600000
and denominator=1.600000; query probe 1 returns observations 60.000000 exact (bad
a, b, c, d, bad probe refused; query before
configure refused). Status reports the observations/denominator or empty. Config
carries a/b/c/d/result/denominator= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts mantel-haenszel list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `MantelHaenszelRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-mantel-haenszel.ts`, section `mantel-haenszel`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.468 egger-test trap (PM sequence 2026-12-25g slice 4)

**What.** `eggerTest({name?, op, effects?, standarderrors?, probe?})`
durable named configure/query/status, exact Egger regression test for funnel-plot asymmetry (standardized effect regressed on precision, intercept with its standard error and t) over configured effects+standarderrors (observations/intercept/slope/tstatistic/standarderror journaled, observations exact, bad effects/standarderrors refused named) so an agent tests a meta-analysis for small-study effects, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`egger-test-configured` / `egger-test-queried`
/ `egger-test-status`; a SIGKILL replay returns the stored result
exactly once). Configure effects: [0.2, 0.5, 0.9, 1.4], standarderrors: [0.1, 0.2, 0.3, 0.5] journaling
observations:4.000000|intercept:3.164021|slope:-0.115873|tstatistic:16.840060|standarderror:0.187887
and rsquared=0.869473; query probe 1 returns observations 4.000000 exact (bad
effects, standarderrors, bad probe refused; query before
configure refused). Status reports the observations/rsquared or empty. Config
carries effects/standarderrors/result/rsquared= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts egger-test list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `EggerTestRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-egger-test.ts`, section `egger-test`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.469 dersimonian-laird trap (PM sequence 2026-12-25g slice 5)

**What.** `dersimonianLaird({name?, op, effects?, variances?, probe?})`
durable named configure/query/status, exact DerSimonian-Laird random-effects meta-analysis (Cochran Q heterogeneity, tau-squared between-study variance, I-squared share, and the random-effects pooled mean) over configured effects+variances (observations/tau2/i2/pooled/qstatistic journaled, observations exact, bad effects/variances refused named) so an agent pools study effects allowing real between-study heterogeneity, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`dersimonian-laird-configured` / `dersimonian-laird-queried`
/ `dersimonian-laird-status`; a SIGKILL replay returns the stored result
exactly once). Configure effects: [0.1, 0.6, 1.1, 0.3], variances: [0.04, 0.09, 0.16, 0.01] journaling
observations:4.000000|tau2:0.043883|i2:0.493410|pooled:0.388213|qstatistic:5.921951
and pooledse=0.152758; query probe 1 returns observations 4.000000 exact (bad
effects, variances, bad probe refused; query before
configure refused). Status reports the observations/pooledse or empty. Config
carries effects/variances/result/pooledse= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts dersimonian-laird list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `DersimonianLairdRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-dersimonian-laird.ts`, section `dersimonian-laird`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.470 wilson-interval trap (PM sequence 2026-12-25g slice 6)

**What.** `wilsonInterval({name?, op, successes?, trials?, zvalue?, probe?})`
durable named configure/query/status, exact Wilson score interval for a proportion (score center and half-width at the configured z, with the observed proportion) over configured successes+trials+zvalue (observations/lower/upper/proportion/center journaled, observations exact, bad successes/trials/zvalue refused named) so an agent reports a proportion interval that behaves at small counts and near the boundaries, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`wilson-interval-configured` / `wilson-interval-queried`
/ `wilson-interval-status`; a SIGKILL replay returns the stored result
exactly once). Configure successes: 60, trials: 100, zvalue: 1.96 journaling
observations:100.000000|lower:0.502001|upper:0.690600|proportion:0.600000|center:0.596301
and halfwidth=0.094300; query probe 1 returns observations 100.000000 exact (bad
successes, trials, zvalue, bad probe refused; query before
configure refused). Status reports the observations/halfwidth or empty. Config
carries successes/trials/zvalue/result/halfwidth= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts wilson-interval list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `WilsonIntervalRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-wilson-interval.ts`, section `wilson-interval`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.471 decision-curve trap (PM sequence 2026-12-25g slice 7)

**What.** `decisionCurve({name?, op, truepositives?, falsepositives?, total?, positives?, thresholdprob?, probe?})`
durable named configure/query/status, exact decision-curve net benefit at a threshold probability (true-positive rate minus false-positive rate weighted by threshold odds, against treat-all and standardized by prevalence) over configured truepositives+falsepositives+total+positives+thresholdprob (observations/netbenefit/treatall/standardized/prevalence journaled, observations exact, bad truepositives/falsepositives/total/positives/thresholdprob refused named) so an agent judges whether using a model beats treat-all at the harm-benefit threshold, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`decision-curve-configured` / `decision-curve-queried`
/ `decision-curve-status`; a SIGKILL replay returns the stored result
exactly once). Configure truepositives: 32, falsepositives: 18, total: 100, positives: 40, thresholdprob: 0.2 journaling
observations:100.000000|netbenefit:0.275000|treatall:0.250000|standardized:0.687500|prevalence:0.400000
and thresholdodds=0.250000; query probe 1 returns observations 100.000000 exact (bad
truepositives, falsepositives, total, positives, thresholdprob, bad probe refused; query before
configure refused). Status reports the observations/thresholdodds or empty. Config
carries truepositives/falsepositives/total/positives/thresholdprob/result/thresholdodds= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts decision-curve list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `DecisionCurveRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-decision-curve.ts`, section `decision-curve`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.472 clopper-pearson trap (PM sequence 2026-12-25h slice 1)

**What.** `clopperPearson({name?, op, successes?, trials?, alpha?, probe?})`
durable named configure/query/status, exact Clopper-Pearson interval for a binomial proportion (beta-quantile bounds at the configured alpha, with the observed proportion and width) over configured successes+trials+alpha (observations/lower/upper/proportion/width journaled, observations exact, bad successes/trials/alpha refused named) so an agent reports a guaranteed-coverage proportion interval, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`clopper-pearson-configured` / `clopper-pearson-queried`
/ `clopper-pearson-status`; a SIGKILL replay returns the stored result
exactly once). Configure successes: 60, trials: 100, alpha: 0.05 journaling
observations:100.000000|lower:0.497209|upper:0.696705|proportion:0.600000|width:0.199496
and midpoint=0.596957; query probe 1 returns observations 100.000000 exact (bad
successes, trials, alpha, bad probe refused; query before
configure refused). Status reports the observations/midpoint or empty. Config
carries successes/trials/alpha/result/midpoint= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts clopper-pearson list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `ClopperPearsonRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-clopper-pearson.ts`, section `clopper-pearson`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.473 hartung-knapp trap (PM sequence 2026-12-25h slice 2)

**What.** `hartungKnapp({name?, op, effects?, variances?, probe?})`
durable named configure/query/status, exact Hartung-Knapp variance adjustment for a random-effects pooled mean (DerSimonian-Laird tau-squared, pooled mean, q-scaled standard error and its t) over configured effects+variances (observations/pooled/standarderror/tstatistic/tau2 journaled, observations exact, bad effects/variances refused named) so an agent pools study effects with a standard error that admits few-study uncertainty, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`hartung-knapp-configured` / `hartung-knapp-queried`
/ `hartung-knapp-status`; a SIGKILL replay returns the stored result
exactly once). Configure effects: [0.1, 0.6, 1.1, 0.3], variances: [0.04, 0.09, 0.16, 0.01] journaling
observations:4.000000|pooled:0.388213|standarderror:0.175387|tstatistic:2.213464|tau2:0.043883
and qscale=1.318224; query probe 1 returns observations 4.000000 exact (bad
effects, variances, bad probe refused; query before
configure refused). Status reports the observations/qscale or empty. Config
carries effects/variances/result/qscale= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts hartung-knapp list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `HartungKnappRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-hartung-knapp.ts`, section `hartung-knapp`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.474 begg-test trap (PM sequence 2026-12-25h slice 3)

**What.** `beggTest({name?, op, effects?, variances?, probe?})`
durable named configure/query/status, exact Begg-Mazumdar rank-correlation test for funnel-plot asymmetry (Kendall score between standardized effects and their variances, tau and continuity-corrected z) over configured effects+variances (observations/tau/score/zstatistic/variance journaled, observations exact, bad effects/variances refused named) so an agent tests a meta-analysis for small-study effects by ranks, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`begg-test-configured` / `begg-test-queried`
/ `begg-test-status`; a SIGKILL replay returns the stored result
exactly once). Configure effects: [0.5, 0.9, 0.2, 1.4, 0.7], variances: [0.01, 0.04, 0.09, 0.25, 0.0625] journaling
observations:5.000000|tau:0.200000|score:2.000000|zstatistic:0.244949|variance:16.666667
and fixedeffect=0.586263; query probe 1 returns observations 5.000000 exact (bad
effects, variances, bad probe refused; query before
configure refused). Status reports the observations/fixedeffect or empty. Config
carries effects/variances/result/fixedeffect= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts begg-test list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `BeggTestRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-begg-test.ts`, section `begg-test`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.475 peto-odds-ratio trap (PM sequence 2026-12-25h slice 4)

**What.** `petoOddsRatio({name?, op, a?, b?, c?, d?, probe?})`
durable named configure/query/status, exact Peto pooled odds ratio across stratified two-by-two tables (summed observed-minus-expected over summed hypergeometric variance as the log odds ratio, with its z) over configured a+b+c+d (observations/oddsratio/logodds/zstatistic/variance journaled, observations exact, bad a/b/c/d refused named) so an agent pools an odds ratio by the Peto one-step method, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`peto-odds-ratio-configured` / `peto-odds-ratio-queried`
/ `peto-odds-ratio-status`; a SIGKILL replay returns the stored result
exactly once). Configure a: [8, 12], b: [2, 8], c: [4, 6], d: [6, 14] journaling
observations:60.000000|oddsratio:3.725604|logodds:1.315229|zstatistic:2.564400|variance:3.801619
and standarderror=0.512880; query probe 1 returns observations 60.000000 exact (bad
a, b, c, d, bad probe refused; query before
configure refused). Status reports the observations/standarderror or empty. Config
carries a/b/c/d/result/standarderror= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts peto-odds-ratio list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `PetoOddsRatioRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-peto-odds-ratio.ts`, section `peto-odds-ratio`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.476 breslow-day trap (PM sequence 2026-12-25h slice 5)

**What.** `breslowDay({name?, op, a?, b?, c?, d?, probe?})`
durable named configure/query/status, exact Breslow-Day homogeneity test for a common odds ratio across strata (expected cell counts under the Mantel-Haenszel odds ratio, chi-square on strata-minus-one degrees) over configured a+b+c+d (observations/chisquare/oddsratio/strata/degrees journaled, observations exact, bad a/b/c/d refused named) so an agent tests whether stratum odds ratios share one common value, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`breslow-day-configured` / `breslow-day-queried`
/ `breslow-day-status`; a SIGKILL replay returns the stored result
exactly once). Configure a: [8, 12], b: [2, 8], c: [4, 6], d: [6, 14] journaling
observations:60.000000|chisquare:0.195797|oddsratio:4.125000|strata:2.000000|degrees:1.000000
and expectedsum=19.987416; query probe 1 returns observations 60.000000 exact (bad
a, b, c, d, bad probe refused; query before
configure refused). Status reports the observations/expectedsum or empty. Config
carries a/b/c/d/result/expectedsum= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts breslow-day list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `BreslowDayRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-breslow-day.ts`, section `breslow-day`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.477 fragility-index trap (PM sequence 2026-12-25h slice 6)

**What.** `fragilityIndex({name?, op, treatmentevents?, treatmentnonevents?, controlevents?, controlnonevents?, probe?})`
durable named configure/query/status, exact fragility index for a two-by-two trial result (treatment non-events converted to events until the two-sided Fisher exact p reaches 0.05, with the initial and final p and the fragility quotient) over configured treatmentevents+treatmentnonevents+controlevents+controlnonevents (observations/fragilityindex/pvalue/finalpvalue/quotient journaled, observations exact, bad treatmentevents/treatmentnonevents/controlevents/controlnonevents refused named) so an agent states how few event flips would erase a significant result, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`fragility-index-configured` / `fragility-index-queried`
/ `fragility-index-status`; a SIGKILL replay returns the stored result
exactly once). Configure treatmentevents: 5, treatmentnonevents: 45, controlevents: 15, controlnonevents: 35 journaling
observations:100.000000|fragilityindex:2.000000|pvalue:0.022835|finalpvalue:0.089673|quotient:0.020000
and finalevents=7.000000; query probe 1 returns observations 100.000000 exact (bad
treatmentevents, treatmentnonevents, controlevents, controlnonevents, bad probe refused; query before
configure refused). Status reports the observations/finalevents or empty. Config
carries treatmentevents/treatmentnonevents/controlevents/controlnonevents/result/finalevents= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts fragility-index list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `FragilityIndexRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-fragility-index.ts`, section `fragility-index`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.478 brier-score trap (PM sequence 2026-12-25h slice 7)

**What.** `brierScore({name?, op, probabilities?, outcomes?, probe?})`
durable named configure/query/status, exact Brier score for probabilistic forecasts (mean squared probability error, skill against the base-rate baseline, with the base rate) over configured probabilities+outcomes (observations/brierscore/skill/baserate/baseline journaled, observations exact, bad probabilities/outcomes refused named) so an agent scores forecast probabilities against realized outcomes, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`brier-score-configured` / `brier-score-queried`
/ `brier-score-status`; a SIGKILL replay returns the stored result
exactly once). Configure probabilities: [0.9, 0.8, 0.3, 0.1, 0.6], outcomes: [1, 1, 0, 0, 1] journaling
observations:5.000000|brierscore:0.062000|skill:0.741667|baserate:0.600000|baseline:0.240000
and meanprobability=0.540000; query probe 1 returns observations 5.000000 exact (bad
probabilities, outcomes, bad probe refused; query before
configure refused). Status reports the observations/meanprobability or empty. Config
carries probabilities/outcomes/result/meanprobability= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts brier-score list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `BrierScoreRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-brier-score.ts`, section `brier-score`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.479 krippendorff-alpha trap (PM sequence 2026-12-25i slice 1)

**What.** `krippendorffAlpha({name?, op, ratings?, probe?})`
durable named configure/query/status, exact Krippendorff nominal alpha for coder agreement (coincidence-matrix observed versus expected disagreement over pairable ratings, with the category count) over configured ratings (observations/alpha/observeddisagreement/expecteddisagreement/categories journaled, observations exact, bad ratings refused named) so an agent states chance-corrected agreement across coders and units, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`krippendorff-alpha-configured` / `krippendorff-alpha-queried`
/ `krippendorff-alpha-status`; a SIGKILL replay returns the stored result
exactly once). Configure ratings: [[1, 1, 1], [1, 2, 2], [2, 2, 2], [1, 1, 2], [3, 3, 2]] journaling
observations:15.000000|alpha:0.382353|observeddisagreement:0.400000|expecteddisagreement:0.647619|categories:3.000000
and units=5.000000; query probe 1 returns observations 15.000000 exact (bad
ratings, bad probe refused; query before
configure refused). Status reports the observations/units or empty. Config
carries ratings/result/units= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts krippendorff-alpha list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `KrippendorffAlphaRefusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-krippendorff-alpha.ts`, section `krippendorff-alpha`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).



### 1.480 gwet-ac1 trap (PM sequence 2026-12-25i slice 2)

**What.** `gwetAc1({name?, op, bothpositive?, firstonly?, secondonly?, bothnegative?, probe?})`
durable named configure/query/status, exact Gwet AC1 chance-corrected agreement for two raters (observed agreement against the prevalence-based chance term, with the mean positive prevalence) over configured bothpositive+firstonly+secondonly+bothnegative (observations/ac1/agreement/chanceagreement/prevalence journaled, observations exact, bad bothpositive/firstonly/secondonly/bothnegative refused named) so an agent states rater agreement without the kappa prevalence paradox, reproducibly with journaled result values, reconfigure / query-before-configure refused named per name per run,
host-owned and journaled (`gwet-ac1-configured` / `gwet-ac1-queried`
/ `gwet-ac1-status`; a SIGKILL replay returns the stored result
exactly once). Configure bothpositive: 40, firstonly: 10, secondonly: 5, bothnegative: 45 journaling
observations:100.000000|ac1:0.700748|agreement:0.850000|chanceagreement:0.498750|prevalence:0.475000
and discordant=15.000000; query probe 1 returns observations 100.000000 exact (bad
bothpositive, firstonly, secondonly, bothnegative, bad probe refused; query before
configure refused). Status reports the observations/discordant or empty. Config
carries bothpositive/firstonly/secondonly/bothnegative/result/discordant= entries, query
history carries query=probeP:label:value entries. Result: `{name, op,
status, key, value, items, total, count, changed, config,
computations}`. Queryable with `agentts gwet-ac1 list <runId> [--name
NAME] [--json]`; timeline plain words. Bad op/fields, the named refusals
above, fields on the wrong op, secret-named name/field, unknown fields,
and direct-trap garbage refuse named `GwetAc1Refusal`. Host-owned: the
mock adapter behaves identically.

**State.** Tested (`tests/test-gwet-ac1.ts`, section `gwet-ac1`: exact, refused
named, hostile + direct refusals, SIGKILL cross-shift exactly-once, mock
leg; CLI cross-process).


## 2. Versioning and pinning

**There is no version number on any library file.** No semver,
no version field, no changelog per file. A library entry's
version today is its content hash, and a run pins the exact
source it was submitted with in two places:

1. **The frozen copy (BRA-71).** At submit, `Host.freezeWorkflow`
   (`apps/agentts/src/host.ts`) copies the workflow entry + its
   transitive relative imports + the agentts module it imports
   into `stateDir/frozen/<sha256>/`, preserving their relative
   layout. The queue entry records `frozenHash`, `frozenPath`,
   and `engineVersion` (`dquickts-<pin>+durablets-<hash>`). A
   resumed run executes and validates against the frozen copy,
   never the live file. The extraction cache is keyed by content
   hash (+ `depHash` over the relative imports), so a library
   edit invalidates the gate cache too.
2. **The engine version (BRA-71, G10).** A snapshot is
   same-engine-only: resuming under a different engine build is
   refused loudly (run marked failed, `engine-version-mismatch`
   journal event, blob left on disk).

**Verified for library workflows specifically (BRA-52
inventory work, 2026-11-16):** transitive imports ARE in the
frozen closure. `collectWorkflowFiles`
(`apps/agentts/src/extract.ts`) walks relative imports
recursively, skipping only the agentts module (added separately
via `resolveAgenttsModule`) and non-relative / `node_modules`
imports — so `dogfood/daily-ai-briefing.ts` importing
`../library/judge-fix-loop` and `./briefing-prior-work`, and
`dogfood/workflow-bugfix-bra54.ts` importing `../library/judge-fix-loop`,
freeze the whole chain. BRA-71 scenario A4 proves it
end-to-end: editing an imported lib file mid-run does not change
the resumed run's output; scenario B3 proves the frozen dir
holds entry + lib + agentts module byte-identical to the
submitted source. So: **editing a library workflow file
(`library/judge-fix-loop.ts`, `library/improve-loop.ts`, etc.) mid-run does not
change what an in-flight run executes or validates against.**

**The freeze is source-only — the gap.** The frozen closure
covers workflow source (control flow + types). It does NOT
cover the code that answers a run's job traps, which is
resolved from the live tree at trap time:

- The direct adapter resolves `workflows/library/worker.ts` and
  `workflows/dogfood/bugfix-worker.ts` relative to its own file
  (`plugins/direct/src/direct-adapter.ts`); the briefing
  adapter resolves `workflows/dogfood/briefing-worker.ts` the same way
  (`plugins/briefing/src/adapter.ts`); the mock adapter imports
  `runBugfix` from the live `workflows/dogfood/bugfix-worker.ts`.
- Jobspec prose (`plugins/muse/jobspecs/*.md`) is fetched live
  per job by the worker pool (re-read when its sha changes) —
  no per-run pin exists.
- `workflows/dogfood/briefing-prep.ts` runs via an exec trap against the live
  file; `decide` answers come from host TS source
  (`src/decision-model.ts`), which the engine version does not
  pin (it pins only the C host source + the dquickts pin).

So **editing a worker script or a jobspec mid-run CAN change
what an in-flight run's later job traps compute**, even though
the run records a frozen hash. Until that is fixed, the safe
rule is: do not edit a worker script or a jobspec while runs
using it are in flight. Tracked as Linear
[BRA-89](https://linear.app/brandf/issue/BRA-89/frozen-copy-does-not-cover-job-workers-or-jobspecs-a-library-update)
("Frozen copy does not cover job workers or jobspecs — a library
update can change in-flight runs").

**Legacy runs.** Runs submitted before BRA-71 carry no frozen
copy or engine version, so they resume from the live file with
no version check (grandfathered — there is nothing to compare
against).

## 3. Composition

**How a library workflow calls another one today: a plain
TypeScript import + function call, inside one run, under one
runId, in one journal.** That is the form-A mechanism — a plain
import, no child run. (Form B, the `run` trap for child runs with
their own runIds, is described below.) Three entries do it today:

- `dogfood/workflow-bugfix-bra54.ts` imports `judgeFixLoop` from
  `../library/judge-fix-loop` and calls it inline as step 4 (advisory,
  not a gate).
- `dogfood/daily-ai-briefing.ts` imports `judgeFixLoop` the same way
  and calls it inline as step 7 (structural polish).
- `library/presentations.ts` imports `judgeFixLoop` the same way
  and calls it inline as step 3 (review/polish over the deck).

The called loop's trap calls extract through specialization:
the extractor reads the concrete type arguments at the call
site and re-resolves the loop's inner trap sites under them
(BRA-106). The improve-loop's header notes the related gap
honestly: there is no programmatic return-value channel for a
caller — the result is files + stdout + journal — which is the
Q12 follow-on, not the workflow file.

**Form B — child runs (BRA-105).** Sub-workflows as child runs
with their own runIds DO exist now: `run<Input, Output>({
workflow, input })` in the agentts module calls a sub-workflow
by file path, and the sub-workflow's result IS the trap result.
The mechanics (settled in
[BRA-105](https://linear.app/brandf/issue/BRA-105/sub-workflows-as-child-runs-agentts-runcall-on-top-of-trap-bra-52-q2);
the issue's five mechanics were undecided, so the implementer
decided them — the full rationale lives in the comment block
above `resolveRunTrap` in `src/host.ts`):

- **Trap:** a new trap type, `"run"`. The parent suspends on it
  (ordinary rc-2 trap suspension) and rides the existing trap
  machinery: extractor site `run:<workflow-literal>`, dispatch
  validation against the extracted Output schema, deliver
  resume. The host owns it (like sleep/cron); the adapter never
  sees it. No C core change — `trap()` is generic over the type
  string.
- **Execution:** same process, same host instance, driven inline
  inside the parent's dispatch (the fork-branch pattern). Own
  runId `<trapId>/child`, deterministic from the trap execution,
  so a re-dispatch reuses it and never double-executes the child.
  Own journal, own frozen closure, own checkpoint chain — the
  child does NOT extend the parent's BRA-90 chain (different
  workflow, different heap). Parentage: the parent journal's
  `"run-child"` event (durable) + the child registry entry's
  `parentRunId`/`parentTrapId` (live). Cancellation propagates
  down via `cancelTree`, which walks the parent's run-child
  events deepest-first (BRA-40).
- **Freeze:** the child's closure is pinned like any run (own
  freeze at child start), AND the child file is part of the
  parent's frozen closure (`collectClosureFiles`), so the child
  source is pinned at parent submit — an edit after submit
  cannot change what executes. The child path resolves against
  the parent's FROZEN entry directory at dispatch. The extractor
  fails loudly at first run when the literal names a missing
  file.
- **Return value:** the child's result (validated against the
  child's entry Output schema) becomes the trap result, then
  validated again against the parent's run-site Output schema —
  two validations, both loud. A child failure throws at the call
  site with the child's error name and message preserved
  (catchable by the parent); a child held at a gate holds the
  parent at the run trap (HOLD) until a later drive resumes it.
- **Signature:** `run<Input, Output>({ workflow, input })`. The
  path MUST be a string literal (same rule as job's spec
  literal); relative paths resolve against the parent workflow's
  directory, absolute paths as-is. Both type args concrete,
  named.

**Composition rule (as it works today).** Compose by importing
the library function and calling it with explicit type
arguments; the composed loop runs inside your run, shares your
runId and journal, and its result is an ordinary return value
in your workflow function. If you need isolation (own runId,
own journal, independent retry/suspension), use `run/call`
(form B above): the child runs under its own runId with its
own journal, and its result arrives as the trap result.

## 4. Jobspecs — the second library

Workflows are control flow; jobspecs are work descriptions.
The two libraries grow together: every `job` trap in a library
workflow names a spec, and the spec is either prose a pool
worker reads (`plugins/muse/jobspecs/<spec>.md`, served by the
worker server at GET /jobspec, sha-checked) or a worker-script
implementation with no prose file. The pairing, as it exists
today:

| Jobspec | Prose file | Used by | Served by |
|---|---|---|---|
| `judge` | `plugins/muse/jobspecs/judge.md` | JudgeFixLoop consumers (§1.1, §1.3, §1.4, §1.6, §1.9) | `workflows/library/worker.ts` (direct) + mock adapter |
| `fix` | `plugins/muse/jobspecs/fix.md` | JudgeFixLoop consumers | `workflows/library/worker.ts` (direct) + mock adapter |
| `aggregate` | `plugins/muse/jobspecs/aggregate.md` | JudgeFixLoop consumers | `workflows/library/worker.ts` (direct) + mock adapter |
| `rubric-update` | `plugins/muse/jobspecs/rubric-update.md` | JudgeFixLoop consumers | `workflows/library/worker.ts` (direct) + mock adapter |
| `decision` | `plugins/muse/jobspecs/decision.md` | decisionCascade job tier (§1.5) | muse worker pool |
| `improve-judge` | `plugins/muse/jobspecs/improve-judge.md` | improve-loop (§1.2) | `workflows/library/worker.ts` (direct) + mock adapter |
| `improve-aggregate` | `plugins/muse/jobspecs/improve-aggregate.md` | improve-loop (§1.2) | `workflows/library/worker.ts` (direct) + mock adapter |
| `improve-decide` | `plugins/muse/jobspecs/improve-decide.md` | improve-loop (§1.2) | `workflows/library/worker.ts` (direct) + mock adapter |
| `improve-fix` | `plugins/muse/jobspecs/improve-fix.md` | improve-loop (§1.2) | `workflows/library/worker.ts` (direct) + mock adapter |
| `improve-write` | `plugins/muse/jobspecs/improve-write.md` | improve-loop (§1.2) | `workflows/library/worker.ts` (direct) + mock adapter |
| `slides-create` | `plugins/muse/jobspecs/slides-create.md` | presentations (§1.6) | `workflows/library/worker.ts` (direct) + mock adapter |
| `slides-render` | `plugins/muse/jobspecs/slides-render.md` | presentations (§1.6) | `workflows/library/worker.ts` (direct) + mock adapter |
| `plan-draft` | `plugins/muse/jobspecs/plan-draft.md` | plan-driven-work (§1.7) | `workflows/library/worker.ts` (direct) + mock adapter |
| `plan-phase` | `plugins/muse/jobspecs/plan-phase.md` | plan-driven-work (§1.7) | `workflows/library/worker.ts` (direct) + mock adapter |
| `bugfix-reproduce` | `(none — worker only)` | bug-fix workflow (§1.4) | `workflows/dogfood/bugfix-worker.ts` (direct) + mock adapter (`simulate: true`) |
| `bugfix-diagnose` | `(none — worker only)` | bug-fix workflow (§1.4) | `workflows/dogfood/bugfix-worker.ts` (direct) + mock adapter (`simulate: true`) |
| `bugfix-fix` | `(none — worker only)` | bug-fix workflow (§1.4) | `workflows/dogfood/bugfix-worker.ts` (direct) + mock adapter (`simulate: true`) |
| `bugfix-test` | `(none — worker only)` | bug-fix workflow (§1.4) | `workflows/dogfood/bugfix-worker.ts` (direct) + mock adapter (`simulate: true`) |
| `bugfix-verify` | `(none — worker only)` | bug-fix workflow (§1.4) | `workflows/dogfood/bugfix-worker.ts` (direct) + mock adapter (`simulate: true`) |
| `briefing-discover` | `(none — worker only)` | daily-ai-briefing (§1.3) | `workflows/dogfood/briefing-worker.ts` (briefing adapter) + adapter fixtures (mock) |
| `briefing-read` | `(none — worker only)` | daily-ai-briefing (§1.3) | `workflows/dogfood/briefing-worker.ts` (briefing adapter) + adapter fixtures (mock) |
| `briefing-relate` | `(none — worker only)` | daily-ai-briefing (§1.3) | `workflows/dogfood/briefing-worker.ts` (briefing adapter) + adapter fixtures (mock) |
| `briefing-render` | `(none — worker only)` | daily-ai-briefing (§1.3) | `workflows/dogfood/briefing-worker.ts` (briefing adapter) + adapter fixtures (mock) |
| `briefing-write` | `(none — worker only)` | daily-ai-briefing (§1.3) | `workflows/dogfood/briefing-worker.ts` (briefing adapter) + adapter fixtures (mock) |

Notes on the pairing:

- **The v0 workers are deterministic keyword/coverage
  workers, not LLM judgment** (`workflows/library/worker.ts` header).
  The jobspec prose describes the real rules; the worker is a
  mechanical implementation of them. The mock adapter mirrors
  the same logic (input-dependent mock judges), so mock runs
  show a real improving arc.
- **`bugfix-*` and `briefing-*` have no prose jobspec.**
  Their work is described only in the worker code (and the
  workflow file's header). Under the muse worker pool, a job
  whose spec has no `.md` file gets a warning and proceeds
  "from spec name" only (`plugins/muse/worker-loop.ts`) — so
  those two workflows effectively cannot run their jobs through
  the pool today; they run through the direct / briefing
  adapters instead. Whether every library workflow's specs
  should get a prose jobspec is an open question on BRA-52.
- **One spec, two shapes.** The `aggregate` spec serves two
  input shapes (JudgeVerdicts `{score}` → mean; Outcome
  objects `{ok}` → count) — the spec tells them apart by input
  shape, and so does the worker. New specs should not copy
  this; it is a documented wart, not a pattern.
- **`_template.md`** (`plugins/muse/jobspecs/_template.md`)
  is the template for a new prose jobspec, including the
  idempotency declaration line (BRA-61). `decision.md` is the
  only spec in this table that carries the explicit
  `idempotent` marker; the JFL / improve specs predate the
  convention — worth a cleanup pass, not a redesign.

## 5. Support files (not library entries)

These live under `workflows/library/` (`worker.ts`,
`improve-loop.INTEGRATION-TEST.md`), `workflows/dogfood/` (the
rest) and `workflows/rubrics/` (the meta-rubric) but are not reusable control flow;
they are the other half of the entries above. Listed so the
inventory is complete and so nobody mistakes them for entries.

| File | What it is | Used by |
|---|---|---|
| `library/worker.ts` | Direct adapter's worker process: genuine computation for the `judge` / `fix` / `aggregate` / `rubric-update` specs and the five `improve-*` specs. One process per job trap; result JSON on the last stdout line. | §1.1 consumers, §1.2 (via direct adapter) |
| `library/consequence-rank.ts` | Consequence-led ranking for the briefing judge: `combinedScore = consequence*10 + topicScore`, `rankByConsequence`; must-read ranking for read papers: `rankReads` / `compareReads` (combined orders; numbers, then fullText, then id are tiebreaks only; an unjudged read throws loudly). Pure functions; the judge's verdicts are combined with keyword topic scores here. | §1.3 (briefing workflow, judge step + must-read) |
| `library/pool-promotion.ts` | Abstract-informed pooling supplement for briefing discovery (BRA-124 remaining): `selectAbstractFetch` (most recent 150 title-low fresh candidates, most recent first) and `selectSupplement` (top 8 by abstract score ≥ 7, never a pool paper). Pure functions; the supplement adds to the judge's input and displaces nobody — displacement was measured to eject three judged-top-8 papers on the real Nov 18 data. Known limit: TPHC (ascore 7, rank #21) and Gemma (ascore 4, rank #67) are NOT promoted. | §1.3 (briefing workflow, discover second pass + judge step) |
| `library/message-queue.ts` | The file-based message queue shared by the role loops and the message-check entry: `sendMessage` / `pollMessages` / `validateMessage` / `deliveryStatus` (pure functions over queue-dir JSON files; the queue dir defaults in `defaultQueueDir` and is overridden per run). | the message-check entry (§1 table) + §1.22 (lead loop, role-loop periodic entries) |
| `dogfood/bugfix-worker.ts` | Worker process for the five `bugfix-*` specs (reproduce / diagnose / fix / test / verify), real under direct, `simulate: true` under mock (imported by the mock adapter). | §1.4 |
| `dogfood/briefing-worker.ts` | Worker process for the five `briefing-*` specs (live arXiv fetches, real scoring/extraction). | §1.3 (via briefing adapter) |
| `dogfood/briefing-prep.ts` | Scratch setup run via an exec trap: copies the live seen list + HTML builder into the run's scratch dir (read-only; the live files are never written). | §1.3 |
| `dogfood/briefing-prior-work.ts` | Data: the prior-work index (`PRIOR_WORK`) the briefing workflow passes to its relate jobs. Imported by §1.3, so it IS in the frozen closure. | §1.3 |
| `library/improve-loop.INTEGRATION-TEST.md` | Manual runbook for the real-engine improve-loop run (not a workflow). | §1.2 |
| `scripts/triage-rank.ts` | The triage workflow's rank step (BRA-210): reads the fetched Linear issues JSON + GOAL.md from disk, ranks with `library/triage.ts`'s pure helpers, renders the drift note, writes the dated queue + stable queue + drift note atomically (temp file + rename), self-verifies by re-reading the queue, and prints a one-line JSON summary. Lives under `scripts/`, not `workflows/`, because it is invoked by path from the workflow's rank trap. | §1.14 |
| `scripts/triage-untriaged.ts` | The triage workflow's untriaged step (BRA-210 amendment — the PM triage step): reads BACKLOG.md + GOAL.md from disk, checks for filings that arrived since the last pass, triages them with `library/triage.ts`'s pure helpers (dependencies mapped, code areas assigned, priorities re-ranked with ripple effects), writes the markers + re-triage record atomically (temp file + rename), self-verifies by re-reading BACKLOG.md, and prints a one-line JSON summary. A missing BACKLOG.md skips the step with a note (summary `checked: false`, exit 0); a pass with nothing to decide writes nothing. Lives under `scripts/`, not `workflows/`, because it is invoked by path from the workflow's untriaged trap. | §1.14 |
| `scripts/dependency-graph.ts` | The dependency-mapping workflow's graph step (BRA-251): reads the ranked queue JSON from disk, verifies the GOAL.md release plan exists, builds the graph with `library/dependency-mapping.ts`'s pure helpers (`buildGraph`), diffs it against the previous graph when one is supplied, writes the outputs atomically (temp file + rename), self-verifies by re-reading the graph, and prints a one-line JSON summary. Lives under `scripts/`, not `workflows/`, because it is invoked by path from the workflow's graph trap — the graph itself never crosses a trap boundary, because exec-trap stdout caps at ~60KB and the real graph is ~70KB. Exit 0 = mapped (and written, unless --dry-run); 2 = the queue file is missing, unparsable, or has zero items; 3 = GOAL.md is missing; 4 = the previous graph is missing or unparsable; 1 = any other failure. | §1.16 |
| `scripts/daily-feed-publish.ts` | The daily-feed workflow's publish step (BRA-252): reads the ranked queue JSON + the dependency graph JSON + GOAL.md from disk, builds the feed with `library/daily-feed.ts`'s pure helpers, writes the dated feed + stable feed atomically (temp file + rename), self-verifies by re-reading the feed, and prints a one-line JSON summary. Lives under `scripts/`, not `workflows/`, because it is invoked by path from the workflow's publish trap. | §1.17 |
| `scripts/scheduler-reassign.ts` | The scheduler workflow's reassign step (BRA-160): POSTs `/reassign-run` to the worker-server URL, writes the full response to a file atomically (temp file + rename), and prints a one-line JSON summary. The response itself never crosses a trap boundary. Exit 0 = the server answered ok, 1 = the server refused, 2 = unreachable or malformed. Lives under `scripts/`, not `workflows/`, because it is invoked by path from the workflow's reassign trap. | §1.18 |
| `scripts/worker-lifecycle.ts` | The worker-lifecycle workflow's lifecycle step (BRA-213): calls the worker-server endpoint for the operation (POST `/register-worker`, GET `/workers`, POST `/close-worker`), writes the full response to a file atomically (temp file + rename), and prints a one-line JSON summary. The response itself never crosses a trap boundary. Exit 0 = the server answered ok, 1 = the server refused, 2 = unreachable or malformed. Lives under `scripts/`, not `workflows/`, because it is invoked by path from the workflow's lifecycle trap. | §1.19 |
| `rubrics/meta-rubric.md` | The meta-rubric (v1.0): the 14-criterion rubric that judges rubrics, under four perspective headings. Data, not process. The default judging rubric for §1.9. | §1.9 |

## 6. Admittance — how a task maps to a library workflow

Admittance (`apps/agentts/src/admittance.ts`, BRA-49) is the
layer-1 scheduler: which backlog tasks run, under a WIP limit
(default 3). The mapping from a task to a library workflow is
**caller-supplied, not a built-in registry**:

1. Explicit map wins: `--map` JSON `{ taskId: workflowPath }`.
2. Then `--workflow PATH`: one workflow for every admitted task.
3. Then a `workflow:<name>` label on the task: a bare name
   resolves under the library dir (`workflows/library/<name>.ts`); a
   path is used as-is.
4. Otherwise the task is skipped with reason
   `needs-workflow` — it needs AgentTS code written for it
   first.

So "admittance maps a task to a library workflow or writes a
new one" is a mechanism with three caller-supplied mapping
routes, not a table of task kinds → library workflows. There is
no built-in rule that says "a bug task maps to the bug-fix
workflow" — a coordinator (or the CLI caller) supplies that.
Whether the library should grow such a registry (task kind →
workflow, with a default per kind) is an open direction
question on BRA-52.

## 7. Open direction questions

Recorded on Linear
[BRA-52](https://linear.app/brandf/issue/BRA-52/workflow-library)
as a comment (2026-11-16), not decided here unless noted:

- **Q1 — which workflows belong in the library next: DECIDED
  2026-11-17.** Presentations next after the MVP push, on
  Google Slides + JudgeFixLoop. Implemented as
  `workflows/library/presentations.ts` ([BRA-109](https://linear.app/brandf/issue/BRA-109/presentations-library-workflow-bra-52-q1-google-slides-judgefixloop),
  2026-11-17).
- **Q2 — whether sub-workflows should become child runs:
  DECIDED 2026-11-17.** Form A (import, same process/journal)
  is the MVP form and works today; form B (run/call on top of
  trap, child runs with own runIds) is post-MVP, filed as
  [BRA-105](https://linear.app/brandf/issue/BRA-105/sub-workflows-as-child-runs-agentts-runcall-on-top-of-trap-bra-52-q2).
- **Q3 — whether every library workflow's specs need prose
  jobspecs so the muse pool can run them: OPEN.** Meroki's
  recommendation (2026-11-17): yes, post-push, folded into the
  deliver-half proof — not yet decided by Brandon.
- **Q4 — whether the library needs explicit version numbers on
  top of content-hash pinning: OPEN.** Meroki's recommendation
  (2026-11-17): no version numbers — not yet decided.
- **Q5 — whether admittance should grow a built-in task-kind →
  workflow registry: OPEN.** Meroki's recommendation
  (2026-11-17): no registry yet — not yet decided.

The freeze gap tracked as
[BRA-89](https://linear.app/brandf/issue/BRA-89/frozen-copy-does-not-cover-job-workers-or-jobspecs-a-library-update)
is CLOSED (2026-11-17): the frozen copy now hash-pins job
workers and jobspecs and refuses loudly on mismatch.
