#!/usr/bin/env bun
/**
 * Prove the bugfix worker on the direct adapter (Linear BRA-143).
 *
 * tests/test-bra106.ts runs workflow-bugfix-bra54.ts end to end
 * under mock only; the mock adapter routes bugfix-* specs to live
 * runBugfix(..., {simulate:true})
 * (plugins/mock/src/mock-adapter.ts:1005-1006). There was no
 * direct-adapter run (real worker process with fs+exec) and no CLI
 * test — even though the workflow's own header says it is designed
 * for the direct adapter. The plan-driven-work template's fix phase
 * runs bugfix jobs; if the worker is broken on the real path, the
 * fix step silently does nothing real.
 *
 * And it WAS broken on the real path: the direct reproduce step
 * never worked. The worker builds a runnable scratch copy of the
 * target repo, builds the real C host, and runs the real CLI on the
 * JudgeFixLoop workflow — but the copy omitted plugins/ (which
 * src/cli.ts statically imports), the inner CLI run passed no input
 * (the JFL workflow requires JudgeFixLoopInput), a bare `run` only
 * submits (so the `result:` line never appeared), and the result
 * parser looked for that line instead of the --wait JSON. All four
 * are fixed in workflows/dogfood/bugfix-worker.ts (see its
 * comments); this test proves the repaired path end to end.
 *
 *   A. Direct-adapter run via the Host API (real worker process
 *      with fs+exec): submit workflow-bugfix-bra54.ts with repoRoot
 *      = this repo's apps/agentts (the copy under test — never the
 *      live tree) and runQueue. The run returns "already-fixed"
 *      with the post-fix signature — reproduce reports 5 loops,
 *      converged, mean 0.85 — and reproduceSimulated is false:
 *      the reproduce job ran for real (runnable copy, real C host
 *      build, real CLI run), not simulated.
 *   B. CLI test: `agentts run` on direct with --wait, same input.
 *      rc 0, stdout parses as the BugfixResult JSON with status
 *      "already-fixed" and reproduceSimulated false. A second CLI
 *      process (`agentts result`) returns the same record.
 *   C. Hostile: a CLI leg forced past a tiny bound must name the
 *      bound, the kill signal / spawn error, and the child
 *      stdout/stderr tails in its failure detail — a timeout must
 *      never again present as a bare rc 1 with empty capture
 *      (rotation 68: leg B hit the old fixed 300s spawnSync bound
 *      twice under drive load, section elapsed 634s, and the FAIL
 *      line carried nothing nameable). Leg B's bound is therefore
 *      the generous named CLI_TIMEOUT_MS below, and every CLI
 *      failure detail carries signal/error + output tails.
 *   D. OOM class: rotation 69 leg B was SIGKILLed externally at
 *      553s — inside the 900s bound, no spawn error, empty tails
 *      (triage4; 210th cross-check). Bound widening cannot fix an
 *      external kill. Leg B therefore retries exactly once when —
 *      and only when — the child died by SIGKILL with no spawn
 *      error before the bound (a bound expiry is SIGTERM +
 *      ETIMEDOUT and never retries; neither does a nonzero exit).
 *      The retry waits, under a named deadline, for memory
 *      headroom to return, then re-runs under a fresh state dir +
 *      run id so the killed run's partial state cannot poison it.
 *      A second SIGKILL fails with both kills named.
 *   E. Per-attempt identity: rotation 71 attempt 1 was SIGKILLed
 *      (rc137) after leg A settled runId bra143-direct; the
 *      section-level rc137 retry re-ran this file in the same
 *      WORKDIR, leg A re-submitted the settled runId, and the
 *      Host refusal crashed the section before any check (ok 0).
 *      Every leg's runId + state dir is therefore namespaced by
 *      a per-attempt suffix derived from prior-attempt state
 *      under WORKDIR: first attempt keeps today's exact
 *      identities, a re-run derives the next unused suffix and
 *      never re-submits a settled runId nor reads attempt-1
 *      partial state as its own evidence.
 *   F. Inner-leg empty-evidence death: rotation 72 leg A
 *      completed "failed-reproduce" with empty evidence — the
 *      inner verify-fix reproduce child died before producing
 *      evidence (child-death/empty-output signature, unrecorded),
 *      so the section was already failing rc1 before its own
 *      SIGKILL. Legs A and B therefore capture the inner leg's
 *      status / error tail / evidence tail / elapsed, and retry
 *      exactly once — only on the failed-reproduce +
 *      empty-evidence signature, after a bounded memory-headroom
 *      wait, under a fresh identity. A failed-reproduce WITH
 *      evidence is a genuine reproduce error and never retries;
 *      a second empty-evidence death fails with both named.
 *   G. Separate per-signature retry budgets: closure73-era
 *      re-proof showed the stacked shape — leg B's external
 *      SIGKILL spent the single shared retry, then the retry's
 *      inner leg died empty-evidence and the spent-retry guard
 *      blocked recovery (16/18 twice). SIGKILL retries and
 *      inner empty-evidence retries therefore carry independent
 *      budgets (<= 2 each; leg B <= 4 attempts, leg A <= 3),
 *      headroom escalates after the first retry (600s/2GiB),
 *      and every retry runs under a fresh identity. Genuine
 *      failures still never retry.
 *   H. Parent shrink + staged headroom: closure74 leg A ran the
 *      Host in the section parent (~1.1GB RSS retained) while leg
 *      B spawned a second full CLI (~1.15GB); the parent itself
 *      was SIGKILLed 3/3 (rc137, budget-3 exhausted), so no
 *      test-internal retry ever executed. Leg A therefore runs
 *      in a child process (this file re-invoked; Host/DirectAdapter
 *      are dynamically imported only there, never in the parent),
 *      so the parent stays lean across both heavy legs and a
 *      leg-A child SIGKILL is a retryable child death under the
 *      section-G budgets, not a section death. Retry headroom
 *      waits are staged (requested floor descending to a 1GiB
 *      final floor, deadline shared across stages) and expiry
 *      at the final floor refuses the retry by name instead of
 *      proceeding below floor into the pressure that just killed
 *      the leg (checker 243rd shape).
 *   I. Kill-class exhaustion signalling + recurrence-raised
 *      headroom: closure76 leg B's CLI child was externally
 *      SIGKILLed on all 3 attempts while the lean parent survived,
 *      so the section exited rc1 and the section-level rc137
 *      staged-headroom retry never engaged; both retry waits were
 *      instant (floors met at ~2.21GB available), so every attempt
 *      burned inside one load episode. When the sole failure cause
 *      is external-SIGKILL budget exhaustion or a headroom refusal
 *      (no genuine FAIL assertion), this section now exits 137 by
 *      name so the section retry engages; genuine FAILs still exit
 *      1 and never retry. A repeat external kill raises the retry
 *      requirement (higher floor, real sustained-availability
 *      window, raised final floor — no instant re-entry), and a
 *      section attempt >1 (AGENTTS_SECTION_ATTEMPT from the
 *      section retry, or the derived identity suffix) starts at
 *      the raised requirement.
 *
 *   J. Footprint (the tier1c attempt-3 kill): retries cannot fix
 *      a leg whose own tree peak exceeds the VM's headroom.
 *      Measured standalone: leg-A child RSS 1.65GiB, tree peak
 *      2.35GiB, MemAvailable floor 336MiB, two OOM kills — each
 *      Host retains its gate/extraction TypeScript-program heap
 *      while blocked in spawnSync on the next nested host, and
 *      reproduce stacked a `bun install` + a cc -O2 host build on
 *      top. The fix cuts the footprint, not the retry budget:
 *      prepareRun full-GCs after a gate cache miss (the programs
 *      are dead; the cached extraction is plain JSON), and
 *      reproduce links the target's installed node_modules and
 *      reuses a provided $DURABLETS_HOST instead of reinstalling
 *      and recompiling per leg (real install/build remain the
 *      fallback when neither is available).
 *   K. Result-read kill-class residual: leg B's second-process
 *      `agentts result` read was the one child leg sections D–I
 *      never covered — an external SIGKILL there collapsed to
 *      rc 1 (status null), tagged genuine, with no retry, so a
 *      sole-cause kill exited 1 and the section-level rc137
 *      retry never engaged. The read is read-only, so it now
 *      retries under the same external-SIGKILL budget as the
 *      heavy legs (same runId/state dir — nothing to double),
 *      after recurrence-raised sustained headroom; exhaustion
 *      or a headroom refusal is named kill-class, so a
 *      sole-cause kill exits 137 (section I). A genuine result
 *      failure (nonzero exit, bound expiry) never retries and
 *      still exits 1.
 *
 * Notes, stated plainly:
 * - Each section runs its own full reproduce (~30s: copy + bun
 *   install + C host build + CLI mock run), so this test takes
 *   ~60-70s. That is the honest cost of proving the real path;
 *   the reproduce is hermetic per run by design.
 * - The reproduce worker copies repoRoot into /tmp scratch and
 *   works there — no run output ever lands in the target repo.
 * - AGENTTS_WORKER_SERVER points at a closed port: a Host's
 *   notifyEvent must never post test events to the production
 *   server (port 18741) — the BRA-133 lesson. The dead port fails
 *   fast and is swallowed.
 *
 *   bun tests/test-bra143.ts
 *   (run.sh sets DURABLETS_HOST and AGENTTS_DURABLETS_DIR and runs
 *   this in tier 1.)
 *   Exit 0 on PASS, 1 on any genuine mismatch, 137 only when the
 *   sole failure cause is kill-class exhaustion (section I).
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
// Host / DirectAdapter are dynamically imported only inside the
// leg-A child process (section H) — the section parent never loads
// them, so it stays lean while the heavy legs run in children.

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKDIR = process.env.BRA143_WORKDIR ?? fs.mkdtempSync(path.join(os.tmpdir(), "bra143-"));
fs.mkdirSync(WORKDIR, { recursive: true });
const WF = path.join(ROOT, "workflows", "dogfood", "workflow-bugfix-bra54.ts");
// The target repo is THIS copy's apps/agentts — never the live tree.
// notifyEvent must never reach the production server (BRA-133).
process.env.AGENTTS_WORKER_SERVER = "http://127.0.0.1:59999";

const INPUT = {
  repoRoot: ROOT,
  workflow: "tests/workflows/workflow-judge-fix-loop.ts",
  targetFile: "src/cli.ts",
};

const FAILURES: string[] = [];
// Failure-cause accounting (section I): every FAIL is tagged
// genuine (an assertion about behaviour) or kill-class (a check
// downstream of an external-SIGKILL exhaustion / headroom
// refusal). Only an all-kill-class failure set with a recorded
// exhaustion may exit 137; any genuine FAIL pins exit 1.
type FailureKind = "genuine" | "kill-class";
const FAILURE_KINDS: FailureKind[] = [];
const KILL_CLASS_EXHAUSTIONS: string[] = [];
function fail(msg: string, kind: FailureKind = "genuine"): void {
  console.log(`FAIL: ${msg}`);
  FAILURES.push(msg);
  FAILURE_KINDS.push(kind);
}
function ok(msg: string): void {
  console.log(msg);
}
function check(cond: boolean, msg: string, kind: FailureKind = "genuine"): void {
  if (cond) ok(msg);
  else fail(msg, kind);
}
// Sole-cause kill-class exit (section I): 137 iff there is at
// least one failure, every failure is kill-class, and an
// exhaustion/refusal was recorded. Anything else is 1 — a genuine
// FAIL must never be retried away by the section retry.
const KILL_CLASS_EXIT_CODE = 137;
function soleKillClassExitCode(kinds: FailureKind[], exhaustions: number): number {
  return kinds.length > 0 && exhaustions > 0 && kinds.every((k) => k === "kill-class")
    ? KILL_CLASS_EXIT_CODE
    : 1;
}
// Generous named finite bound for a CLI leg. Leg B redoes the full
// reproduce (runnable copy + bun install + C host build + CLI run)
// inside this bound: ~30s nominal, but rotation 68's drive load
// pushed the section to 634s elapsed and the old fixed 300s bound
// killed leg B twice. 900s clears the worst observed need with
// headroom while staying finite, so a genuinely wedged CLI leg
// still fails — and names this bound when it does.
const CLI_TIMEOUT_MS = 900_000;
// Capture ceiling for a CLI leg, named and generous: spawnSync's
// 1MB default kills a chatty child (ERR_CHILD_PROCESS_STDIO_MAXBUFFER)
// and truncates exactly the tails the failure detail needs.
const CLI_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
// OOM-class retry (leg B only, exactly one retry): after an
// external SIGKILL, wait for memory headroom before re-entering —
// an immediate retry re-enters the same pressure that killed the
// first attempt. Named finite bounds throughout: the wait gives
// up at OOM_RETRY_WAIT_DEADLINE_MS and retries anyway (the retry
// is the remedy; the wait only improves its odds), and the retry
// itself runs under the same CLI_TIMEOUT_MS bound.
const OOM_RETRY_WAIT_DEADLINE_MS = 180_000;
const OOM_RETRY_POLL_MS = 5_000;
const OOM_RETRY_MIN_AVAILABLE_BYTES = 1024 * 1024 * 1024;
// Escalated headroom for the second and later retries (bra130 /
// bra162 second-retry shape): a retry that itself died under
// pressure waits longer for more memory before re-entering.
const OOM_RETRY_ESCALATED_WAIT_DEADLINE_MS = 600_000;
const OOM_RETRY_ESCALATED_MIN_AVAILABLE_BYTES = 2 * 1024 * 1024 * 1024;
// Separate per-signature retry budgets (section G): external
// SIGKILLs and inner empty-evidence deaths each get up to two
// retries, counted independently, so the stacked shape (SIGKILL
// then inner death) still recovers. Attempt caps bound the
// total leg cost regardless of signature mix.
const MAX_SIGKILL_RETRIES = 2;
const MAX_INNER_RETRIES = 2;
const MAX_LEG_B_ATTEMPTS = 4;
const MAX_LEG_A_ATTEMPTS = 3;
type RetryKind = "external-sigkill" | "inner-empty-evidence";
interface RetryBudgetCounts {
  sigkillRetries: number;
  innerRetries: number;
  attempts: number;
}
// Pure budget predicate: a retry of `kind` is allowed iff that
// signature's budget is unspent AND the leg's attempt cap is
// unreached. The other signature's count never blocks it.
function retryBudgetAllows(kind: RetryKind, counts: RetryBudgetCounts, maxAttempts: number): boolean {
  if (counts.attempts >= maxAttempts) return false;
  return kind === "external-sigkill"
    ? counts.sigkillRetries < MAX_SIGKILL_RETRIES
    : counts.innerRetries < MAX_INNER_RETRIES;
}
// Headroom for the n-th retry overall (1-based): first retry
// 180s/1GiB, second and later escalated 600s/2GiB. This is the
// inner-empty-evidence requirement; external SIGKILLs use the
// recurrence-raised requirement below (section I).
interface HeadroomRequirement {
  deadlineMs: number;
  floorBytes: number;
  finalFloorBytes: number;
  sustainMs: number;
}
function retryHeadroom(retryIndex: number): HeadroomRequirement {
  return retryIndex <= 1
    ? { deadlineMs: OOM_RETRY_WAIT_DEADLINE_MS, floorBytes: OOM_RETRY_MIN_AVAILABLE_BYTES, finalFloorBytes: OOM_RETRY_MIN_AVAILABLE_BYTES, sustainMs: 0 }
    : { deadlineMs: OOM_RETRY_ESCALATED_WAIT_DEADLINE_MS, floorBytes: OOM_RETRY_ESCALATED_MIN_AVAILABLE_BYTES, finalFloorBytes: OOM_RETRY_MIN_AVAILABLE_BYTES, sustainMs: 0 };
}
// Recurrence-raised external-SIGKILL headroom (section I):
// closure76 leg B died 3/3 with retry floors already met at
// ~2.21GB available and instant waits, so a met floor alone is
// not evidence the episode ended. The first SIGKILL retry waits
// for 2GiB sustained 30s (final floor 2GiB, no descent into the
// episode); a repeat kill — or a section attempt >1, which is
// itself recurrence evidence — raises to 3GiB sustained 120s
// with a 2.5GiB final floor. Expiry refuses by name (section H)
// and the sole-cause exit below hands the section to the
// section-level staged retry instead of burning more attempts
// inside the same episode.
const GIB = 1024 * 1024 * 1024;
function externalSigkillHeadroom(sigkillRetryIndex: number, sectionAttempt: number): HeadroomRequirement {
  const level = sigkillRetryIndex + Math.max(0, sectionAttempt - 1);
  return level <= 1
    ? { deadlineMs: 600_000, floorBytes: 2 * GIB, finalFloorBytes: 2 * GIB, sustainMs: 30_000 }
    : { deadlineMs: 600_000, floorBytes: 3 * GIB, finalFloorBytes: 2.5 * GIB, sustainMs: 60_000 };
}
// Section attempt (1-based): the section-level rc137 retry
// exports AGENTTS_SECTION_ATTEMPT; the derived identity suffix
// (-a2, -a3) is the fallback when the env marker is absent
// (pre-systemic-leaf run.sh). Bogus values degrade to 1, never
// crash the section.
function sectionAttemptFrom(envValue: string | undefined, suffix: string): number {
  const fromEnv = Number.parseInt(envValue ?? "", 10);
  const fromSuffix = suffix.startsWith("-a") ? Number.parseInt(suffix.slice(2), 10) : 1;
  const attempt = Math.max(
    Number.isFinite(fromEnv) && fromEnv >= 1 ? fromEnv : 1,
    Number.isFinite(fromSuffix) && fromSuffix >= 1 ? fromSuffix : 1,
  );
  return Math.min(attempt, 3);
}

interface CliResult {
  rc: number;
  out: string;
  err: string;
  signal: string | null;
  error: string | null;
  timeoutMs: number;
  elapsedMs: number;
}
function cli(args: string[], timeoutMs: number = CLI_TIMEOUT_MS): CliResult {
  const started = Date.now();
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env },
    timeout: timeoutMs,
    maxBuffer: CLI_MAX_BUFFER_BYTES,
  });
  return {
    rc: r.status ?? 1,
    out: r.stdout ?? "",
    err: r.stderr ?? "",
    signal: r.signal ?? null,
    error: r.error ? `${(r.error as NodeJS.ErrnoException).code ?? "error"}: ${r.error.message}` : null,
    timeoutMs,
    elapsedMs: Date.now() - started,
  };
}
// Failure detail for a CLI leg: the bound it ran under, how the
// child died (signal / spawn error — a spawnSync timeout kills the
// child, leaving status null and often empty capture), and the
// tails of whatever the child did print. Never a bare rc.
function cliFailureDetail(r: CliResult): string {
  const tail = (s: string): string => {
    const t = s.trim().split("\n").slice(-2).join(" | ").slice(0, 200);
    return t.length ? t : "(empty)";
  };
  return (
    `bound ${r.timeoutMs}ms, elapsed ${r.elapsedMs}ms, signal ${r.signal ?? "none"}, ` +
    `error ${r.error ?? "none"}, stdout tail: ${tail(r.out)}, stderr tail: ${tail(r.err)}`
  );
}
// External-kill classifier for the one OOM retry. Retryable iff
// the child died by SIGKILL, with no spawn error, strictly before
// its bound: that is the kernel/load kill signature (rotation 69
// leg B: SIGKILL at 553s under a 900s bound, empty tails). A bound
// expiry presents as SIGTERM + ETIMEDOUT (leg C) and must NOT
// retry — retrying it would double a genuinely wedged leg's cost
// and mask the wedge. A nonzero exit, a spawn error, or a SIGKILL
// at/after the bound likewise never retries.
function isExternalSigkill(r: CliResult): boolean {
  return r.rc !== 0 && r.signal === "SIGKILL" && r.error === null && r.elapsedMs < r.timeoutMs;
}
// Inner-leg empty-evidence classifier (rotation 72 leg A): the
// reproduce job inside the workflow died before producing
// evidence, so the workflow returned "failed-reproduce" with an
// empty evidence string and nothing recording how the inner child
// died. Retryable iff exactly that signature. A failed-reproduce
// WITH evidence means the reproduce ran and errored on the record
// — a genuine failure that must not be retried away. Any other
// status (already-fixed, failed-diagnose, ...) never retries.
interface InnerLegOutcome {
  status: unknown;
  evidence: unknown;
  error: unknown;
  elapsedMs: number;
}
function isEmptyEvidenceInnerDeath(o: InnerLegOutcome): boolean {
  return (
    o.status === "failed-reproduce" &&
    (typeof o.evidence !== "string" || o.evidence.trim() === "")
  );
}
// Failure detail for an inner leg: status, elapsed, and the tails
// of the reproduce error + evidence, so the death is nameable from
// the log/FAIL line alone — never a bare "failed-reproduce".
function innerLegDetail(o: InnerLegOutcome): string {
  const tail = (v: unknown): string => {
    const s = typeof v === "string" ? v.trim().split("\n").slice(-2).join(" | ").slice(0, 200) : "";
    return s.length ? s : "(empty)";
  };
  return (
    `inner status ${JSON.stringify(o.status)}, elapsed ${o.elapsedMs}ms, ` +
    `reproduce error tail: ${tail(o.error)}, evidence tail: ${tail(o.evidence)}`
  );
}
// Available memory, kernel accounting where present: MemAvailable
// (Linux /proc/meminfo) counts reclaimable cache; os.freemem()
// does not and reads near-zero on a healthy cached box, so it is
// only the non-Linux fallback. Guarded read: a missing/unparseable
// meminfo degrades to the fallback, never crashes the section.
function availableMemoryBytes(): number {
  try {
    const m = fs.readFileSync("/proc/meminfo", "utf8").match(/^MemAvailable:\s+(\d+)\s+kB/m);
    if (m) return Number(m[1]) * 1024;
  } catch {
    // fall through to os.freemem()
  }
  return os.freemem();
}
// Staged headroom wait (section H, checker 243rd shape): the
// requested floor descends in named stages to a 1GiB final floor,
// the deadline shared across stages; expiry escalates to the next
// stage, and expiry at the final floor REFUSES — the retry is not
// run below floor into the pressure that just killed the leg.
// The old wait returned anyway on expiry (closure74 checker
// mechanism, one level down). A sustained confirm re-read guards
// a transient spike. Injectable available/poll for the hostile
// below-floor proof (section H checks).
const HEADROOM_FINAL_FLOOR_BYTES = 1024 * 1024 * 1024;
interface HeadroomStage { floorBytes: number; waitMs: number }
function headroomStages(
  floorBytes: number,
  deadlineMs: number,
  finalFloorBytes: number = HEADROOM_FINAL_FLOOR_BYTES,
): HeadroomStage[] {
  const finalFloor = Math.max(finalFloorBytes, HEADROOM_FINAL_FLOOR_BYTES);
  let floors: number[];
  if (floorBytes <= finalFloor) {
    floors = [finalFloor];
  } else if (finalFloor === HEADROOM_FINAL_FLOOR_BYTES && floorBytes >= 2 * GIB) {
    floors = [2 * GIB, 1536 * 1024 * 1024, HEADROOM_FINAL_FLOOR_BYTES];
  } else {
    floors = [floorBytes, finalFloor];
  }
  const perStage = Math.max(1, Math.ceil(deadlineMs / floors.length));
  return floors.map((f) => ({ floorBytes: f, waitMs: perStage }));
}
interface HeadroomResult { waitedMs: number; met: boolean; floorBytes: number }
function waitForMemoryHeadroom(
  deadlineMs: number = OOM_RETRY_WAIT_DEADLINE_MS,
  floorBytes: number = OOM_RETRY_MIN_AVAILABLE_BYTES,
  opts?: { available?: () => number; pollMs?: number; sustainMs?: number; finalFloorBytes?: number },
): HeadroomResult {
  const available = opts?.available ?? availableMemoryBytes;
  const pollMs = opts?.pollMs ?? OOM_RETRY_POLL_MS;
  const sustainMs = opts?.sustainMs ?? 0;
  const started = Date.now();
  const stages = headroomStages(floorBytes, deadlineMs, opts?.finalFloorBytes);
  for (const stage of stages) {
    const stageStart = Date.now();
    // Sustained-availability window (section I): the floor must
    // hold continuously for sustainMs; any dip resets the clock.
    // A double-read confirm is not a window — closure76's waits
    // were instant at a met floor inside a killing episode.
    let sustainedSince: number | null = null;
    for (;;) {
      const now = Date.now();
      if (available() >= stage.floorBytes) {
        if (sustainMs <= 0) {
          if (available() >= stage.floorBytes) {
            return { waitedMs: now - started, met: true, floorBytes: stage.floorBytes };
          }
        } else {
          if (sustainedSince === null) sustainedSince = now;
          if (now - sustainedSince >= sustainMs) {
            return { waitedMs: now - started, met: true, floorBytes: stage.floorBytes };
          }
        }
      } else {
        sustainedSince = null;
      }
      if (now - stageStart >= stage.waitMs) break;
      Atomics.wait(
        new Int32Array(new SharedArrayBuffer(4)), 0, 0,
        Math.min(pollMs, Math.max(1, stage.waitMs - (now - stageStart))),
      );
    }
  }
  return { waitedMs: Date.now() - started, met: false, floorBytes: stages[stages.length - 1].floorBytes };
}
// Per-attempt identity namespace (rotation 71): the section-level
// rc137 retry re-runs this file in the same WORKDIR, where attempt
// 1's state dirs persist. Fixed runIds then collide with settled
// runs (HostRefusalError: run bra143-direct already done, ok 0).
// Derive the next unused attempt suffix from prior-attempt state:
// suffix "" (today's exact identities) when no state dir exists,
// else "-a2", "-a3", ... — the first suffix with no state dir
// present. Every leg namespaces runId AND state dir by it, so a
// re-run never re-submits a settled runId and never reads a prior
// attempt's partial state as its own evidence.
const ATTEMPT_STATE_DIRS = ["state-host", "state-host-retry", "state-host-retry2", "state-cli", "state-cli-retry", "state-cli-retry2", "state-cli-retry3", "state-hostile"];
function deriveAttemptSuffix(workdir: string): string {
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : `-a${n}`;
    if (!ATTEMPT_STATE_DIRS.some((d) => fs.existsSync(path.join(workdir, `${d}${suffix}`)))) {
      return suffix;
    }
  }
}
const ATTEMPT_SUFFIX = deriveAttemptSuffix(WORKDIR);
const SECTION_ATTEMPT = sectionAttemptFrom(process.env.AGENTTS_SECTION_ATTEMPT, ATTEMPT_SUFFIX);
if (SECTION_ATTEMPT > 1 && process.env.BRA143_LEG_A_CHILD !== "1") {
  console.log(`bra143: section attempt ${SECTION_ATTEMPT} — external-SIGKILL retry headroom starts at the recurrence-raised requirement`);
}
if (ATTEMPT_SUFFIX && process.env.BRA143_LEG_A_CHILD !== "1") {
  console.log(`bra143: prior-attempt state present under WORKDIR; running as attempt ${ATTEMPT_SUFFIX.slice(2)} (identities namespaced ${ATTEMPT_SUFFIX})`);
}

// Retry identity: fresh state dir + run id, distinct from the
// killed attempt's, so partial state from the SIGKILLed run (a
// queue entry, a half-written result) can never be read back as
// the retry's outcome. The result leg then reads the retry's id
// from a second process — the cross-shift read. Namespaced by the
// section attempt suffix like every other leg identity.
function cliRetryPlan(workdir: string, retryIndex: number, suffix: string = ATTEMPT_SUFFIX): { stateDir: string; runId: string } {
  const tag = retryIndex <= 1 ? "retry" : `retry${retryIndex}`;
  return { stateDir: path.join(workdir, `state-cli-${tag}${suffix}`), runId: `bra143-cli-${tag}${suffix}` };
}
function oomRetryPlan(workdir: string, suffix: string = ATTEMPT_SUFFIX): { stateDir: string; runId: string } {
  return cliRetryPlan(workdir, 1, suffix);
}
// Inner-leg retry identity (leg A): fresh state dir + run id,
// distinct from the empty-evidence attempt's, namespaced by the
// section attempt suffix like every other leg identity — the
// killed inner leg's partial state is never the retry's evidence.
function hostRetryPlan(workdir: string, retryIndex: number, suffix: string = ATTEMPT_SUFFIX): { stateDir: string; runId: string } {
  const tag = retryIndex <= 1 ? "retry" : `retry${retryIndex}`;
  return { stateDir: path.join(workdir, `state-host-${tag}${suffix}`), runId: `bra143-direct-${tag}${suffix}` };
}
function innerRetryPlan(workdir: string, suffix: string = ATTEMPT_SUFFIX): { stateDir: string; runId: string } {
  return hostRetryPlan(workdir, 1, suffix);
}
function parseJson(out: string): any | null {
  try {
    return JSON.parse(out);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- A. direct adapter, Host API (child process, section H)
// Leg A runs in a child process (this file re-invoked with
// BRA143_LEG_A_CHILD=1): the Host reproduce footprint (~1.1GB RSS
// in closure74) dies with the child instead of being retained by
// the section parent across leg B, and a leg-A SIGKILL becomes a
// retryable child death (section-G budgets) instead of a section
// rc137. The child prints exactly one result line, prefixed so
// parent parsing is immune to any other child output; guarded
// reads throughout — a missing/unparseable reproduce line is the
// empty-evidence signature itself, never a section crash.
const LEG_A_RESULT_PREFIX = "BRA143_LEG_A_RESULT ";
interface LegAResult {
  res: { status: string; error?: string | null; output?: any };
  repro: any;
  outcome: InnerLegOutcome;
  child: CliResult;
}
function parseLegAChildResult(out: string): { res: LegAResult["res"]; repro: any; outcome: InnerLegOutcome } | null {
  const line = out.split("\n").filter((l) => l.startsWith(LEG_A_RESULT_PREFIX)).pop();
  if (!line) return null;
  const parsed = parseJson(line.slice(LEG_A_RESULT_PREFIX.length));
  if (!parsed || typeof parsed !== "object" || !parsed.res || !parsed.outcome) return null;
  return parsed;
}
async function runDirectLegInChildProcess(stateDir: string, runId: string): Promise<LegAResult> {
  const started = Date.now();
  try {
    const { Host } = await import("../src/host");
    const { DirectAdapter } = await import("../plugins/direct/src/direct-adapter");
    const host = new Host({ stateDir, adapter: new DirectAdapter() });
    host.submit(WF, { runId, input: INPUT });
    await host.runQueue();
    const res = host.result(runId);
    let repro: any = null;
    try {
      const reproLine = host.output(runId).split("\n").find((l) => l.startsWith("reproduce:"));
      repro = reproLine ? parseJson(reproLine.slice("reproduce: ".length)) : null;
    } catch {
      repro = null;
    }
    const outcome: InnerLegOutcome = {
      status: (res.output as any)?.status ?? null,
      evidence: repro?.evidence,
      error: repro?.error ?? res.error,
      elapsedMs: Date.now() - started,
    };
    return {
      res: { status: res.status, error: res.error ?? null, output: res.output },
      repro, outcome,
      child: { rc: 0, out: "", err: "", signal: null, error: null, timeoutMs: CLI_TIMEOUT_MS, elapsedMs: outcome.elapsedMs },
    };
  } catch (e) {
    const message = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    const outcome: InnerLegOutcome = { status: null, evidence: undefined, error: message, elapsedMs: Date.now() - started };
    return {
      res: { status: "child-error", error: message, output: null },
      repro: null, outcome,
      child: { rc: 0, out: "", err: "", signal: null, error: null, timeoutMs: CLI_TIMEOUT_MS, elapsedMs: outcome.elapsedMs },
    };
  }
}
if (process.env.BRA143_LEG_A_CHILD === "1") {
  const result = await runDirectLegInChildProcess(
    process.env.BRA143_LEG_A_STATE_DIR ?? path.join(WORKDIR, "state-host"),
    process.env.BRA143_LEG_A_RUN_ID ?? "bra143-direct",
  );
  console.log(LEG_A_RESULT_PREFIX + JSON.stringify({ res: result.res, repro: result.repro, outcome: result.outcome }));
  process.exit(0);
}
function runDirectLeg(stateDir: string, runId: string): LegAResult {
  // Lean parent before spawning the heavy child.
  try { (globalThis as any).Bun?.gc?.(true); } catch { /* GC hint only */ }
  const started = Date.now();
  const r = spawnSync(BUN, [new URL(import.meta.url).pathname], {
    encoding: "utf8",
    env: {
      ...process.env,
      BRA143_LEG_A_CHILD: "1",
      BRA143_LEG_A_STATE_DIR: stateDir,
      BRA143_LEG_A_RUN_ID: runId,
      BRA143_WORKDIR: WORKDIR,
    },
    timeout: CLI_TIMEOUT_MS,
    maxBuffer: CLI_MAX_BUFFER_BYTES,
  });
  const child: CliResult = {
    rc: r.status ?? 1,
    out: r.stdout ?? "",
    err: r.stderr ?? "",
    signal: r.signal ?? null,
    error: r.error ? `${(r.error as NodeJS.ErrnoException).code ?? "error"}: ${r.error.message}` : null,
    timeoutMs: CLI_TIMEOUT_MS,
    elapsedMs: Date.now() - started,
  };
  const parsed = parseLegAChildResult(child.out);
  if (parsed) return { ...parsed, child };
  const detail = cliFailureDetail(child);
  return {
    res: { status: "child-no-result", error: detail, output: null },
    repro: null,
    outcome: { status: null, evidence: undefined, error: detail, elapsedMs: child.elapsedMs },
    child,
  };
}
{
  let legA = runDirectLeg(
    path.join(WORKDIR, `state-host${ATTEMPT_SUFFIX}`),
    `bra143-direct${ATTEMPT_SUFFIX}`,
  );
  const legACounts: RetryBudgetCounts = { sigkillRetries: 0, innerRetries: 0, attempts: 1 };
  const legADeaths: string[] = [];
  let legAKillClass = false;
  for (;;) {
    // Child SIGKILL (section H) and inner empty-evidence death
    // (section F) retry under their independent budgets (G);
    // genuine failures never retry.
    const kind: RetryKind | null = isExternalSigkill(legA.child)
      ? "external-sigkill"
      : isEmptyEvidenceInnerDeath(legA.outcome)
        ? "inner-empty-evidence"
        : null;
    if (kind === null) break;
    if (!retryBudgetAllows(kind, legACounts, MAX_LEG_A_ATTEMPTS)) {
      if (kind === "external-sigkill") {
        legAKillClass = true;
        KILL_CLASS_EXHAUSTIONS.push(`leg A external-SIGKILL budget exhausted (${cliFailureDetail(legA.child)})`);
      }
      break;
    }
    legADeaths.push(kind === "external-sigkill" ? cliFailureDetail(legA.child) : innerLegDetail(legA.outcome));
    if (kind === "external-sigkill") legACounts.sigkillRetries++;
    else legACounts.innerRetries++;
    legACounts.attempts++;
    const retryIndex = legACounts.sigkillRetries + legACounts.innerRetries;
    const headroom = kind === "external-sigkill"
      ? externalSigkillHeadroom(legACounts.sigkillRetries, SECTION_ATTEMPT)
      : retryHeadroom(retryIndex);
    const wait = waitForMemoryHeadroom(headroom.deadlineMs, headroom.floorBytes, {
      sustainMs: headroom.sustainMs, finalFloorBytes: headroom.finalFloorBytes,
    });
    const plan = hostRetryPlan(WORKDIR, retryIndex);
    if (!wait.met) {
      legAKillClass = true;
      KILL_CLASS_EXHAUSTIONS.push(
        `leg A headroom refusal after ${kind} (final floor ${wait.floorBytes}B, sustain ${headroom.sustainMs}ms, bound ${headroom.deadlineMs}ms)`,
      );
      console.log(
        `A RETRY ${retryIndex}: ${kind} (${legADeaths[legADeaths.length - 1]}); headroom final floor ` +
          `${wait.floorBytes}B sustained ${headroom.sustainMs}ms not met within staged bound ${headroom.deadlineMs}ms (waited ${wait.waitedMs}ms, ` +
          `available ${availableMemoryBytes()} bytes) — retry refused below floor, leg fails by name`,
      );
      break;
    }
    console.log(
      `A RETRY ${retryIndex}: ${kind === "external-sigkill" ? "leg A child externally SIGKILLed" : "inner reproduce leg died with empty evidence"} ` +
        `(${legADeaths[legADeaths.length - 1]}); waited ${wait.waitedMs}ms for memory headroom ` +
        `(available ${availableMemoryBytes()} bytes, floor met ${wait.floorBytes}B sustained ${headroom.sustainMs}ms, staged bound ` +
        `${headroom.deadlineMs}ms); retrying as ${plan.runId}`,
    );
    legA = runDirectLeg(plan.stateDir, plan.runId);
  }
  if (legADeaths.length && legA.outcome.status !== "already-fixed") {
    console.log(`A RETRY: leg A still failed (${innerLegDetail(legA.outcome)}); prior deaths: ${legADeaths.join(" ;; ")}`);
  }
  const { res, repro } = legA;
  const legAFailureKind: FailureKind = legAKillClass ? "kill-class" : "genuine";
  check(res.status === "done", `A DONE OK: direct run done (got ${res.status}${res.error ? ` — ${res.error.slice(0, 200)}` : ""})`, legAFailureKind);
  const out = res.output as any;
  check(
    out?.status === "already-fixed",
    `A STATUS OK: status is already-fixed (got ${JSON.stringify(out)?.slice(0, 160)} — ${innerLegDetail(legA.outcome)})`, legAFailureKind,
  );
  check(
    out?.reproduced === false && out?.reproduceSimulated === false,
    `A REAL OK: reproduce ran for real — reproduced false, reproduceSimulated false (got reproduced ${out?.reproduced}, simulated ${out?.reproduceSimulated})`, legAFailureKind,
  );
  // The reproduce evidence is the real CLI run's numbers, not the
  // mock simulation's canned text.
  check(
    repro !== null && repro.loops === 5 && repro.converged === true && repro.mean === 0.85,
    `A SIGNATURE OK: reproduce reports the post-fix signature (5 loops, converged, mean 0.85 — got ${JSON.stringify(repro)?.slice(0, 200)})`, legAFailureKind,
  );
  check(
    repro !== null && typeof repro.evidence === "string" && repro.evidence.includes("CLI mock path on tests/workflows/workflow-judge-fix-loop.ts"),
    `A EVIDENCE OK: reproduce evidence names the real CLI run (got ${JSON.stringify(repro?.evidence)?.slice(0, 160)} — ${innerLegDetail(legA.outcome)})`, legAFailureKind,
  );
  check(
    repro !== null && typeof repro.runnableCopy === "string" && repro.runnableCopy.length > 0 &&
      typeof repro.hostBin === "string" && repro.hostBin.endsWith("durablets") &&
      fs.existsSync(repro.hostBin) &&
      fs.existsSync(path.join(repro.runnableCopy, "node_modules", "typescript", "package.json")),
    `A REAL OK: reproduce built a runnable copy (deps linked from the target's installed tree or installed) + a real C host binary (provided $DURABLETS_HOST reused or built in scratch) (runnableCopy ${repro?.runnableCopy}, hostBin ${repro?.hostBin})`, legAFailureKind,
  );
}

// Result-read kill retry (section K): the second-process
// `agentts result` read is read-only — re-reading the same
// runId/state dir doubles nothing — so an external SIGKILL
// retries under the same per-signature budget as the heavy legs
// (MAX_SIGKILL_RETRIES), after recurrence-raised sustained
// headroom. Exhaustion / headroom refusal records a named
// kill-class exhaustion and tags the downstream checks
// kill-class, so a sole-cause kill exits 137 (section I) instead
// of collapsing to a genuine rc 1. Any other outcome — success,
// a genuine nonzero exit, a bound expiry — returns at once,
// never retried. Injectable attempt/wait/record for the section-K
// hostile + cross-shift probes (no real 600s waits, no pollution
// of the section's own exhaustion record).
interface ResultLegOutcome {
  result: CliResult;
  killClass: boolean;
  attempts: number;
}
function readResultWithKillRetry(
  attempt: () => CliResult,
  opts?: {
    wait?: (retryIndex: number, headroom: HeadroomRequirement) => HeadroomResult;
    recordExhaustion?: (msg: string) => void;
    log?: boolean;
  },
): ResultLegOutcome {
  const record = opts?.recordExhaustion ?? ((msg: string) => KILL_CLASS_EXHAUSTIONS.push(msg));
  const deaths: string[] = [];
  let result = attempt();
  let attempts = 1;
  while (isExternalSigkill(result)) {
    deaths.push(cliFailureDetail(result));
    if (attempts > MAX_SIGKILL_RETRIES) {
      record(`leg B result-read external-SIGKILL budget exhausted (${deaths.join(" ;; ")})`);
      return { result, killClass: true, attempts };
    }
    const retryIndex = attempts;
    const headroom = externalSigkillHeadroom(retryIndex, SECTION_ATTEMPT);
    const wait = opts?.wait
      ? opts.wait(retryIndex, headroom)
      : waitForMemoryHeadroom(headroom.deadlineMs, headroom.floorBytes, {
          sustainMs: headroom.sustainMs, finalFloorBytes: headroom.finalFloorBytes,
        });
    if (!wait.met) {
      record(
        `leg B result-read headroom refusal after external SIGKILL (final floor ${wait.floorBytes}B, ` +
          `sustain ${headroom.sustainMs}ms, bound ${headroom.deadlineMs}ms; kill ${deaths[deaths.length - 1]})`,
      );
      if (opts?.log !== false) {
        console.log(
          `B RESULT RETRY ${retryIndex}: result-read child externally SIGKILLed (${deaths[deaths.length - 1]}); ` +
            `headroom final floor ${wait.floorBytes}B sustained ${headroom.sustainMs}ms not met within staged bound ` +
            `${headroom.deadlineMs}ms (waited ${wait.waitedMs}ms, available ${availableMemoryBytes()} bytes) — ` +
            `retry refused below floor, leg fails by name`,
        );
      }
      return { result, killClass: true, attempts };
    }
    if (opts?.log !== false) {
      console.log(
        `B RESULT RETRY ${retryIndex}: result-read child externally SIGKILLed (${deaths[deaths.length - 1]}); ` +
          `waited ${wait.waitedMs}ms for memory headroom (available ${availableMemoryBytes()} bytes, floor met ` +
          `${wait.floorBytes}B sustained ${headroom.sustainMs}ms, staged bound ${headroom.deadlineMs}ms); ` +
          `re-reading the same runId/state dir (read-only, nothing to double)`,
      );
    }
    result = attempt();
    attempts++;
  }
  return { result, killClass: false, attempts };
}

// ---------------------------------------------------------------- B. CLI test
{
  const inputFile = path.join(WORKDIR, "bra143-cli.input.json");
  fs.writeFileSync(inputFile, JSON.stringify(INPUT));
  let stateDir = path.join(WORKDIR, `state-cli${ATTEMPT_SUFFIX}`);
  let runId = `bra143-cli${ATTEMPT_SUFFIX}`;
  let r = cli([
    "run", WF, "--adapter", "direct", "--state-dir", stateDir,
    "--run-id", runId, "--input-file", inputFile, "--wait",
  ]);
  // Separate per-signature budgets (section G): an external
  // SIGKILL and an inner empty-evidence death each retry up to
  // twice, independently — the stacked shape (SIGKILL spends a
  // retry, the retry's inner leg dies empty-evidence) recovers
  // instead of hitting a spent-shared-retry guard. Every retry
  // waits bounded for headroom (escalated after the first) and
  // runs under a fresh identity. Genuine failures never retry.
  const legBCounts: RetryBudgetCounts = { sigkillRetries: 0, innerRetries: 0, attempts: 1 };
  const legBDeaths: string[] = [];
  let legBKillClass = false;
  let out = parseJson(r.out);
  for (;;) {
    const innerOutcome: InnerLegOutcome = {
      status: out?.status,
      evidence: out?.evidence,
      error: out?.error,
      elapsedMs: r.elapsedMs,
    };
    const kind: RetryKind | null = isExternalSigkill(r)
      ? "external-sigkill"
      : r.rc === 0 && isEmptyEvidenceInnerDeath(innerOutcome)
        ? "inner-empty-evidence"
        : null;
    if (kind === null) break;
    if (!retryBudgetAllows(kind, legBCounts, MAX_LEG_B_ATTEMPTS)) {
      if (kind === "external-sigkill") {
        legBKillClass = true;
        KILL_CLASS_EXHAUSTIONS.push(`leg B external-SIGKILL budget exhausted (${cliFailureDetail(r)})`);
      }
      break;
    }
    legBDeaths.push(
      kind === "external-sigkill"
        ? cliFailureDetail(r)
        : `${innerLegDetail(innerOutcome)}; ${cliFailureDetail(r)}`,
    );
    if (kind === "external-sigkill") legBCounts.sigkillRetries++;
    else legBCounts.innerRetries++;
    legBCounts.attempts++;
    const retryIndex = legBCounts.sigkillRetries + legBCounts.innerRetries;
    const headroom = kind === "external-sigkill"
      ? externalSigkillHeadroom(legBCounts.sigkillRetries, SECTION_ATTEMPT)
      : retryHeadroom(retryIndex);
    const wait = waitForMemoryHeadroom(headroom.deadlineMs, headroom.floorBytes, {
      sustainMs: headroom.sustainMs, finalFloorBytes: headroom.finalFloorBytes,
    });
    const plan = cliRetryPlan(WORKDIR, retryIndex);
    if (!wait.met) {
      legBKillClass = true;
      KILL_CLASS_EXHAUSTIONS.push(
        `leg B headroom refusal after ${kind} (final floor ${wait.floorBytes}B, sustain ${headroom.sustainMs}ms, bound ${headroom.deadlineMs}ms)`,
      );
      console.log(
        `B RETRY ${retryIndex}: ${kind} (${legBDeaths[legBDeaths.length - 1]}); headroom final floor ` +
          `${wait.floorBytes}B sustained ${headroom.sustainMs}ms not met within staged bound ${headroom.deadlineMs}ms (waited ${wait.waitedMs}ms, ` +
          `available ${availableMemoryBytes()} bytes) — retry refused below floor, leg fails by name`,
      );
      break;
    }
    console.log(
      `B RETRY ${retryIndex}: ${kind === "external-sigkill" ? "leg B externally SIGKILLed" : "inner reproduce leg died with empty evidence"} ` +
        `(${legBDeaths[legBDeaths.length - 1]}); waited ${wait.waitedMs}ms for memory headroom ` +
        `(available ${availableMemoryBytes()} bytes, floor met ${wait.floorBytes}B sustained ${headroom.sustainMs}ms, staged bound ` +
        `${headroom.deadlineMs}ms); retrying as ${plan.runId}`,
    );
    stateDir = plan.stateDir;
    runId = plan.runId;
    r = cli([
      "run", WF, "--adapter", "direct", "--state-dir", stateDir,
      "--run-id", runId, "--input-file", inputFile, "--wait",
    ]);
    out = parseJson(r.out);
  }
  if (legBDeaths.length && out?.status !== "already-fixed") {
    console.log(`B RETRY: leg B still failed (${cliFailureDetail(r)}); prior deaths: ${legBDeaths.join(" ;; ")}`);
  }
  const finalInnerOutcome: InnerLegOutcome = {
    status: out?.status,
    evidence: out?.evidence,
    error: out?.error,
    elapsedMs: r.elapsedMs,
  };
  const legBFailureKind: FailureKind = legBKillClass ? "kill-class" : "genuine";
  check(r.rc === 0, `B CLI OK: agentts run --wait exited 0 (got ${r.rc}${r.rc !== 0 ? ` — ${cliFailureDetail(r)}` : ""})`, legBFailureKind);
  check(
    out !== null && out.status === "already-fixed",
    `B STATUS OK: CLI run returns already-fixed (got ${JSON.stringify(out)?.slice(0, 160)} — ${innerLegDetail(finalInnerOutcome)}; ${cliFailureDetail(r)})`, legBFailureKind,
  );
  check(
    out !== null && out.reproduced === false && out.reproduceSimulated === false,
    `B REAL OK: CLI reproduce ran for real — reproduced false, reproduceSimulated false`, legBFailureKind,
  );
  // Section K: the result read retries on external SIGKILL
  // (read-only, same identity); exhaustion/refusal tags these
  // checks kill-class so a sole-cause kill exits 137, while a
  // genuine result failure stays genuine rc 1. A kill-class leg-B
  // run exhaustion upstream likewise keeps them kill-class.
  const resultLeg = readResultWithKillRetry(() => cli(["result", runId, "--state-dir", stateDir]));
  const res = resultLeg.result;
  const resultFailureKind: FailureKind =
    resultLeg.killClass || legBKillClass ? "kill-class" : "genuine";
  check(
    res.rc === 0,
    `B RESULT OK: a second CLI process reads the result (rc ${res.rc}, attempts ${resultLeg.attempts}${res.rc !== 0 ? ` — ${cliFailureDetail(res)}` : ""})`,
    resultFailureKind,
  );
  const out2 = parseJson(res.out);
  check(
    out2 !== null && out2.status === "already-fixed" && out2.reproduceSimulated === false,
    `B RESULT OK: result agrees (already-fixed, reproduceSimulated false)`, resultFailureKind,
  );
}

// ---------------------------------------------------------------- C. hostile: forced bound expiry names itself
{
  // A read-only CLI leg under a bound no bun startup can meet: the
  // child is killed by the spawnSync timeout, exactly the rotation
  // 68 leg-B signature. The failure detail must name the bound and
  // the kill (signal and/or spawn error) plus the output tails, so
  // the class is nameable from the FAIL line alone.
  const forced = cli(["result", `bra143-hostile${ATTEMPT_SUFFIX}`, "--state-dir", path.join(WORKDIR, `state-hostile${ATTEMPT_SUFFIX}`)], 1);
  const detail = cliFailureDetail(forced);
  check(
    forced.rc !== 0 &&
      detail.includes("bound 1ms") &&
      (forced.signal !== null || forced.error !== null) &&
      detail.includes("stdout tail:") &&
      detail.includes("stderr tail:"),
    `C HOSTILE OK: forced 1ms CLI bound names bound + signal/error + output tails (rc ${forced.rc} — ${detail})`,
  );
}

// ---------------------------------------------------------------- D. OOM retry classifier + retry identity
{
  // Hostile: only the external-kill signature retries. Every
  // neighbouring death — bound expiry (SIGTERM + ETIMEDOUT), a
  // SIGKILL carrying a spawn error, a SIGKILL at/after the bound,
  // a plain nonzero exit, a clean exit — must NOT retry, or the
  // retry would mask wedges and real failures.
  const base: CliResult = {
    rc: 1, out: "", err: "", signal: "SIGKILL", error: null,
    timeoutMs: CLI_TIMEOUT_MS, elapsedMs: 553_000,
  };
  check(
    isExternalSigkill(base) &&
      !isExternalSigkill({ ...base, signal: "SIGTERM", error: "ETIMEDOUT: spawnSync ETIMEDOUT" }) &&
      !isExternalSigkill({ ...base, error: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER: maxBuffer exceeded" }) &&
      !isExternalSigkill({ ...base, elapsedMs: CLI_TIMEOUT_MS }) &&
      !isExternalSigkill({ ...base, signal: null }) &&
      !isExternalSigkill({ ...base, rc: 0 }),
    `D HOSTILE OK: OOM retry fires only on external SIGKILL inside the bound (bound ${CLI_TIMEOUT_MS}ms, wait bound ${OOM_RETRY_WAIT_DEADLINE_MS}ms, headroom floor ${OOM_RETRY_MIN_AVAILABLE_BYTES} bytes)`,
  );
  // Cross-shift: the retry runs under a fresh state dir + run id,
  // distinct from the killed attempt's, and leg B's result leg
  // reads that same identity back from a second process — the
  // killed run's partial state is never the retry's evidence.
  const plan = oomRetryPlan(WORKDIR);
  check(
    plan.runId !== `bra143-cli${ATTEMPT_SUFFIX}` &&
      plan.stateDir !== path.join(WORKDIR, `state-cli${ATTEMPT_SUFFIX}`) &&
      plan.stateDir.startsWith(WORKDIR),
    `D CROSS-SHIFT OK: OOM retry identity is fresh (${plan.runId} in ${path.basename(plan.stateDir)}), result read back by a second process`,
  );
}

// ---------------------------------------------------------------- E. per-attempt identity
{
  // Hostile: a settled prior attempt (attempt-1 state dirs present
  // under WORKDIR — the rotation-71 retry shape) must force fresh
  // identities, never reuse; two settled attempts force the third.
  // Probe dirs are attempt-namespaced like every leg identity:
  // on section attempt >1 the prior attempt's probe state persists
  // under WORKDIR, and an un-namespaced probe re-derives from it
  // (rotation78: attempt 2 derived -a3/-a3 and clean "-a2").
  const probe = path.join(WORKDIR, `identity-probe${ATTEMPT_SUFFIX}`);
  fs.mkdirSync(path.join(probe, "state-host"), { recursive: true });
  const second = deriveAttemptSuffix(probe);
  fs.mkdirSync(path.join(probe, "state-host-a2"), { recursive: true });
  const third = deriveAttemptSuffix(probe);
  check(
    second === "-a2" && third === "-a3",
    `E HOSTILE OK: settled prior attempt forces fresh identities (attempt 2 derives ${second || "(base)"}, attempt 3 derives ${third || "(base)"}, never reuse; section attempt ${SECTION_ATTEMPT})`,
  );
  // Cross-shift: consecutive derivations differ — a clean WORKDIR
  // derives today's exact base identities, and once this attempt's
  // state exists the next derivation moves on; leg B's result leg
  // reads back this attempt's namespaced identity, not attempt 1's.
  const clean = path.join(WORKDIR, `identity-probe-clean${ATTEMPT_SUFFIX}`);
  fs.mkdirSync(clean, { recursive: true });
  const first = deriveAttemptSuffix(clean);
  fs.mkdirSync(path.join(clean, "state-cli"), { recursive: true });
  const next = deriveAttemptSuffix(clean);
  check(
    first === "" && next === "-a2" && next !== first &&
      `bra143-cli${ATTEMPT_SUFFIX}`.endsWith(ATTEMPT_SUFFIX),
    `E CROSS-SHIFT OK: consecutive attempt derivations differ (clean ${JSON.stringify(first)} -> settled ${JSON.stringify(next)}); this attempt runs as bra143-cli${ATTEMPT_SUFFIX}, read back by leg B's second process`,
  );
}

// ---------------------------------------------------------------- F. inner-leg empty-evidence classifier + retry identity
{
  // Hostile: only the empty-evidence death retries. Every
  // neighbouring outcome — failed-reproduce WITH evidence (a
  // genuine reproduce error on the record), already-fixed, another
  // failed-* status with empty evidence — must NOT retry, or the
  // retry would mask real failures. The detail must name status,
  // elapsed, and both tails.
  const death: InnerLegOutcome = {
    status: "failed-reproduce", evidence: "", error: "inner cli died", elapsedMs: 617_000,
  };
  const detail = innerLegDetail(death);
  check(
    isEmptyEvidenceInnerDeath(death) &&
      isEmptyEvidenceInnerDeath({ ...death, evidence: undefined }) &&
      isEmptyEvidenceInnerDeath({ ...death, evidence: "  \n " }) &&
      !isEmptyEvidenceInnerDeath({ ...death, evidence: "CLI mock path on tests/workflows/workflow-judge-fix-loop.ts: ..." }) &&
      !isEmptyEvidenceInnerDeath({ ...death, status: "already-fixed" }) &&
      !isEmptyEvidenceInnerDeath({ ...death, status: "failed-diagnose" }) &&
      detail.includes("failed-reproduce") &&
      detail.includes("elapsed 617000ms") &&
      detail.includes("reproduce error tail: inner cli died") &&
      detail.includes("evidence tail: (empty)"),
    `F HOSTILE OK: inner-leg retry fires only on failed-reproduce + empty evidence; detail names status/elapsed/error+evidence tails (${detail})`,
  );
  // Cross-shift: the leg-A retry identity is fresh — distinct from
  // leg A's and leg B's identities — and consecutive section
  // attempts derive distinct retry identities, so a retry never
  // re-submits a settled runId nor reads a prior attempt's state.
  const plan = innerRetryPlan(WORKDIR);
  const nextSuffix = ATTEMPT_SUFFIX === "-a2" ? "-a3" : ATTEMPT_SUFFIX === "-a3" ? "-a4" : "-a2";
  const planNextAttempt = innerRetryPlan(WORKDIR, nextSuffix);
  check(
    plan.runId !== `bra143-direct${ATTEMPT_SUFFIX}` &&
      plan.runId !== `bra143-cli${ATTEMPT_SUFFIX}` &&
      plan.stateDir !== path.join(WORKDIR, `state-host${ATTEMPT_SUFFIX}`) &&
      plan.stateDir.startsWith(WORKDIR) &&
      planNextAttempt.runId !== plan.runId &&
      planNextAttempt.stateDir !== plan.stateDir,
    `F CROSS-SHIFT OK: inner-leg retry identity is fresh (${plan.runId} in ${path.basename(plan.stateDir)}), next section attempt derives ${planNextAttempt.runId}`,
  );
}

// ---------------------------------------------------------------- G. separate per-signature retry budgets
{
  // Hostile: each signature's budget is independent — the stacked
  // shape (SIGKILL retry spent, then inner death) must still
  // allow the inner retry, and vice versa; each cap denies at
  // its limit; the leg attempt caps deny regardless of mix; and
  // headroom escalates after the first retry.
  const stacked: RetryBudgetCounts = { sigkillRetries: 1, innerRetries: 0, attempts: 2 };
  const stackedReverse: RetryBudgetCounts = { sigkillRetries: 0, innerRetries: 1, attempts: 2 };
  check(
    retryBudgetAllows("inner-empty-evidence", stacked, MAX_LEG_B_ATTEMPTS) &&
      retryBudgetAllows("external-sigkill", stackedReverse, MAX_LEG_B_ATTEMPTS) &&
      retryBudgetAllows("external-sigkill", { sigkillRetries: 1, innerRetries: 2, attempts: 3 }, MAX_LEG_B_ATTEMPTS) &&
      !retryBudgetAllows("external-sigkill", { sigkillRetries: 2, innerRetries: 0, attempts: 3 }, MAX_LEG_B_ATTEMPTS) &&
      !retryBudgetAllows("inner-empty-evidence", { sigkillRetries: 0, innerRetries: 2, attempts: 3 }, MAX_LEG_B_ATTEMPTS) &&
      !retryBudgetAllows("external-sigkill", { sigkillRetries: 0, innerRetries: 0, attempts: MAX_LEG_B_ATTEMPTS }, MAX_LEG_B_ATTEMPTS) &&
      !retryBudgetAllows("inner-empty-evidence", { sigkillRetries: 0, innerRetries: 1, attempts: MAX_LEG_A_ATTEMPTS }, MAX_LEG_A_ATTEMPTS) &&
      retryHeadroom(1).deadlineMs === OOM_RETRY_WAIT_DEADLINE_MS &&
      retryHeadroom(1).floorBytes === OOM_RETRY_MIN_AVAILABLE_BYTES &&
      retryHeadroom(2).deadlineMs === OOM_RETRY_ESCALATED_WAIT_DEADLINE_MS &&
      retryHeadroom(3).floorBytes === OOM_RETRY_ESCALATED_MIN_AVAILABLE_BYTES,
    `G HOSTILE OK: per-signature budgets independent (stacked SIGKILL-then-inner and reverse both recover), caps deny at ${MAX_SIGKILL_RETRIES}/${MAX_INNER_RETRIES} retries and ${MAX_LEG_B_ATTEMPTS}/${MAX_LEG_A_ATTEMPTS} attempts, headroom escalates ${OOM_RETRY_WAIT_DEADLINE_MS}ms/${OOM_RETRY_MIN_AVAILABLE_BYTES}B -> ${OOM_RETRY_ESCALATED_WAIT_DEADLINE_MS}ms/${OOM_RETRY_ESCALATED_MIN_AVAILABLE_BYTES}B`,
  );
  // Cross-shift: every retry identity — across signatures, retry
  // indices, and section attempts — is pairwise distinct, and the
  // attempt-derivation probe set covers the new retry dirs, so a
  // section re-run after only a retry2 attempt still derives
  // fresh identities instead of reusing settled ones.
  const plans = [
    cliRetryPlan(WORKDIR, 1, ""), cliRetryPlan(WORKDIR, 2, ""), cliRetryPlan(WORKDIR, 3, ""),
    hostRetryPlan(WORKDIR, 1, ""), hostRetryPlan(WORKDIR, 2, ""),
    cliRetryPlan(WORKDIR, 1, "-a2"), hostRetryPlan(WORKDIR, 2, "-a2"),
  ];
  const probe = path.join(WORKDIR, `budget-probe${ATTEMPT_SUFFIX}`);
  fs.mkdirSync(path.join(probe, "state-cli-retry2"), { recursive: true });
  check(
    new Set(plans.map((pl) => pl.runId)).size === plans.length &&
      new Set(plans.map((pl) => pl.stateDir)).size === plans.length &&
      ATTEMPT_STATE_DIRS.includes("state-cli-retry2") &&
      ATTEMPT_STATE_DIRS.includes("state-cli-retry3") &&
      ATTEMPT_STATE_DIRS.includes("state-host-retry2") &&
      deriveAttemptSuffix(probe) === "-a2",
    `G CROSS-SHIFT OK: retry identities pairwise distinct (${plans.map((pl) => pl.runId).join(", ")}); probe set covers retry2/retry3 dirs, settled retry2 state forces attempt -a2`,
  );
}

// ---------------------------------------------------------------- H. parent shrink + staged headroom
{
  // Hostile: below-floor expiry at every injected stage refuses
  // to proceed (the closure74 expiry-proceeds shape, deterministic
  // via injected available=0); stages descend to a >=1GiB final
  // floor; and a leg-A child SIGKILL classifies as the retryable
  // external kill while a bound expiry does not — parent survives
  // either way because leg A is a child, not the parent.
  const refused = waitForMemoryHeadroom(30, OOM_RETRY_ESCALATED_MIN_AVAILABLE_BYTES, { available: () => 0, pollMs: 1 });
  const stages = headroomStages(OOM_RETRY_ESCALATED_MIN_AVAILABLE_BYTES, OOM_RETRY_ESCALATED_WAIT_DEADLINE_MS);
  const childKill: CliResult = {
    rc: 1, out: "", err: "", signal: "SIGKILL", error: null,
    timeoutMs: CLI_TIMEOUT_MS, elapsedMs: 553_000,
  };
  check(
    !refused.met &&
      refused.floorBytes >= HEADROOM_FINAL_FLOOR_BYTES &&
      stages.length === 3 &&
      stages[0].floorBytes > stages[1].floorBytes &&
      stages[1].floorBytes > stages[2].floorBytes &&
      stages[2].floorBytes === HEADROOM_FINAL_FLOOR_BYTES &&
      stages.every((st) => Number.isFinite(st.waitMs) && st.waitMs > 0) &&
      isExternalSigkill(childKill) &&
      !isExternalSigkill({ ...childKill, signal: "SIGTERM", error: "ETIMEDOUT: spawnSync ETIMEDOUT" }),
    `H HOSTILE OK: staged headroom expiry below final floor ${HEADROOM_FINAL_FLOOR_BYTES}B refuses to proceed (no expiry-proceeds path); leg-A child SIGKILL is retryable, bound expiry is not`,
  );
  // Cross-shift: a met floor passes after the hostile refusal;
  // the leg-A child result line round-trips through noise; and
  // consecutive leg-A retry identities differ, so a child retry
  // never re-submits a settled runId.
  const met = waitForMemoryHeadroom(30, OOM_RETRY_MIN_AVAILABLE_BYTES, {
    available: () => OOM_RETRY_ESCALATED_MIN_AVAILABLE_BYTES, pollMs: 1,
  });
  const roundTrip = parseLegAChildResult(
    `noise\n${LEG_A_RESULT_PREFIX}${JSON.stringify({ res: { status: "done", output: { status: "already-fixed" } }, repro: { loops: 5 }, outcome: { status: "already-fixed", evidence: "x", error: null, elapsedMs: 1 } })}\nnoise`,
  );
  check(
    met.met &&
      roundTrip?.res.status === "done" &&
      roundTrip?.repro?.loops === 5 &&
      parseLegAChildResult("no result line") === null &&
      hostRetryPlan(WORKDIR, 1).runId !== hostRetryPlan(WORKDIR, 2).runId,
    `H CROSS-SHIFT OK: met headroom floor passes after hostile refusal; leg-A child result round-trips (${roundTrip?.res.status}); retry identities ${hostRetryPlan(WORKDIR, 1).runId} -> ${hostRetryPlan(WORKDIR, 2).runId} differ`,
  );
}

// ---------------------------------------------------------------- I. kill-class signalling + recurrence-raised headroom
{
  // Hostile: sole-cause kill-class exhaustion exits 137 (the code
  // the section-level staged retry engages on); any genuine FAIL
  // mixed in, a genuine-only set, or kill-class tags with no
  // recorded exhaustion all exit 1 — a real failure must never be
  // retried away. Recurrence raises the requirement: the repeat
  // kill's floor/final-floor/sustain all exceed the first kill's,
  // whose sustain window alone forbids closure76's instant
  // re-entry at a met floor.
  const firstKill = externalSigkillHeadroom(1, 1);
  const repeatKill = externalSigkillHeadroom(2, 1);
  const instant = waitForMemoryHeadroom(5_000, firstKill.floorBytes, {
    available: () => firstKill.floorBytes, pollMs: 1, sustainMs: 40, finalFloorBytes: firstKill.finalFloorBytes,
  });
  check(
    soleKillClassExitCode(["kill-class", "kill-class"], 1) === KILL_CLASS_EXIT_CODE &&
      soleKillClassExitCode(["kill-class", "genuine"], 1) === 1 &&
      soleKillClassExitCode(["genuine"], 0) === 1 &&
      soleKillClassExitCode(["kill-class"], 0) === 1 &&
      soleKillClassExitCode([], 1) === 1 &&
      firstKill.sustainMs > 0 &&
      repeatKill.floorBytes > firstKill.floorBytes &&
      repeatKill.finalFloorBytes > firstKill.finalFloorBytes &&
      repeatKill.sustainMs > firstKill.sustainMs &&
      instant.met && instant.waitedMs >= 35,
    `I HOSTILE OK: sole-cause kill-class exhaustion exits ${KILL_CLASS_EXIT_CODE}, any genuine FAIL exits 1; repeat kill raises headroom ${firstKill.floorBytes}B/${firstKill.sustainMs}ms sustain -> ${repeatKill.floorBytes}B/${repeatKill.sustainMs}ms sustain (final floor ${repeatKill.finalFloorBytes}B), met floor still waits the sustain window (waited ${instant.waitedMs}ms)`,
  );
  // Cross-shift: a section attempt >1 starts at the raised
  // requirement (env marker or identity suffix, bogus degrades to
  // 1), retry identities stay fresh across section attempts, the
  // sustain clock resets on a dip and then passes, and
  // closure76's observed ~2.21GB available refuses at the raised
  // final floor instead of re-entering instantly.
  let reads = 0;
  const dipped = waitForMemoryHeadroom(5_000, repeatKill.floorBytes, {
    available: () => (++reads === 3 ? 0 : repeatKill.floorBytes),
    pollMs: 1, sustainMs: 40, finalFloorBytes: repeatKill.finalFloorBytes,
  });
  const closure76Available = waitForMemoryHeadroom(30, repeatKill.floorBytes, {
    available: () => 2_210_082_816, pollMs: 1, sustainMs: 5, finalFloorBytes: repeatKill.finalFloorBytes,
  });
  check(
    sectionAttemptFrom("2", "") === 2 &&
      sectionAttemptFrom(undefined, "-a3") === 3 &&
      sectionAttemptFrom("bogus", "") === 1 &&
      externalSigkillHeadroom(1, 2).floorBytes === repeatKill.floorBytes &&
      externalSigkillHeadroom(1, 2).sustainMs === repeatKill.sustainMs &&
      cliRetryPlan(WORKDIR, 1, "-a2").runId !== cliRetryPlan(WORKDIR, 1, "").runId &&
      dipped.met && dipped.waitedMs >= 35 &&
      !closure76Available.met && closure76Available.floorBytes === repeatKill.finalFloorBytes,
    `I CROSS-SHIFT OK: section attempt >1 starts raised (env/suffix, bogus -> 1), retry identity fresh across attempts (${cliRetryPlan(WORKDIR, 1, "-a2").runId}), sustain resets on dip then passes (waited ${dipped.waitedMs}ms), closure76 available 2210082816B refuses at raised final floor ${repeatKill.finalFloorBytes}B`,
  );
}

// ---------------------------------------------------------------- K. result-read kill-class residual
{
  // Hostile: a result-read child SIGKILLed on every attempt
  // exhausts the budget by name and tags kill-class, so the
  // sole-cause exit is 137 — never the old genuine rc 1. A
  // genuine nonzero exit and a bound expiry (SIGTERM +
  // ETIMEDOUT) must NOT retry and record no exhaustion.
  const killed: CliResult = {
    rc: 1, out: "", err: "", signal: "SIGKILL", error: null,
    timeoutMs: CLI_TIMEOUT_MS, elapsedMs: 553_000,
  };
  const metWait = (_retryIndex: number, headroom: HeadroomRequirement): HeadroomResult =>
    ({ waitedMs: 0, met: true, floorBytes: headroom.finalFloorBytes });
  const exhaustions: string[] = [];
  const exhausted = readResultWithKillRetry(() => killed, {
    wait: metWait, recordExhaustion: (m) => exhaustions.push(m), log: false,
  });
  const genuineExhaustions: string[] = [];
  const genuine = readResultWithKillRetry(
    () => ({ ...killed, signal: null, err: "run bra143-cli failed: boom" }),
    { wait: metWait, recordExhaustion: (m) => genuineExhaustions.push(m), log: false },
  );
  const boundExpiry = readResultWithKillRetry(
    () => ({ ...killed, signal: "SIGTERM", error: "ETIMEDOUT: spawnSync ETIMEDOUT", elapsedMs: CLI_TIMEOUT_MS }),
    { wait: metWait, recordExhaustion: (m) => genuineExhaustions.push(m), log: false },
  );
  check(
    exhausted.killClass &&
      exhausted.attempts === MAX_SIGKILL_RETRIES + 1 &&
      exhaustions.length === 1 &&
      exhaustions[0].includes("result-read external-SIGKILL budget exhausted") &&
      exhaustions[0].includes("signal SIGKILL") &&
      soleKillClassExitCode(["kill-class"], exhaustions.length) === KILL_CLASS_EXIT_CODE &&
      !genuine.killClass && genuine.attempts === 1 &&
      !boundExpiry.killClass && boundExpiry.attempts === 1 &&
      genuineExhaustions.length === 0 &&
      soleKillClassExitCode(["genuine"], genuineExhaustions.length) === 1,
    `K HOSTILE OK: result-read SIGKILL exhaustion (${exhausted.attempts} attempts) is named kill-class and sole-cause exits ${KILL_CLASS_EXIT_CODE}; genuine exit and bound expiry never retry and exit 1`,
  );
  // Cross-shift: a kill then a clean re-read of the SAME
  // runId/state dir recovers (read-only — the settled run's
  // record is unchanged by the killed reader), a headroom
  // refusal after a kill is named kill-class without re-reading
  // below floor, and a clean read after the hostile exhaustion
  // above still succeeds under a fresh record.
  const identities: string[] = [];
  let reads = 0;
  const recovered = readResultWithKillRetry(
    () => {
      identities.push(`bra143-cli${ATTEMPT_SUFFIX}@state-cli${ATTEMPT_SUFFIX}`);
      reads++;
      return reads === 1
        ? killed
        : { ...killed, rc: 0, signal: null, out: JSON.stringify({ status: "already-fixed", reproduceSimulated: false }) };
    },
    { wait: metWait, recordExhaustion: (m) => exhaustions.push(m), log: false },
  );
  const refusals: string[] = [];
  const refused = readResultWithKillRetry(() => killed, {
    wait: (_retryIndex, headroom) => ({ waitedMs: headroom.deadlineMs, met: false, floorBytes: headroom.finalFloorBytes }),
    recordExhaustion: (m) => refusals.push(m), log: false,
  });
  const afterExhaustion = readResultWithKillRetry(
    () => ({ ...killed, rc: 0, signal: null, out: JSON.stringify({ status: "already-fixed", reproduceSimulated: false }) }),
    { wait: metWait, recordExhaustion: (m) => refusals.push(m), log: false },
  );
  check(
    !recovered.killClass &&
      recovered.attempts === 2 &&
      identities.length === 2 &&
      identities[0] === identities[1] &&
      parseJson(recovered.result.out)?.status === "already-fixed" &&
      refused.killClass && refused.attempts === 1 &&
      refusals.length === 1 &&
      refusals[0].includes("result-read headroom refusal") &&
      soleKillClassExitCode(["kill-class"], refusals.length) === KILL_CLASS_EXIT_CODE &&
      !afterExhaustion.killClass && afterExhaustion.attempts === 1 &&
      parseJson(afterExhaustion.result.out)?.status === "already-fixed",
    `K CROSS-SHIFT OK: killed result reader recovers re-reading the same identity (${identities[0]}, ${recovered.attempts} attempts); headroom refusal is named kill-class sole-cause ${KILL_CLASS_EXIT_CODE} with no below-floor re-read; clean read after exhaustion succeeds`,
  );
}

if (FAILURES.length) {
  const exitCode = soleKillClassExitCode(FAILURE_KINDS, KILL_CLASS_EXHAUSTIONS.length);
  console.log(`\ntest-bra143: ${FAILURES.length} FAILURE(S)`);
  if (exitCode === KILL_CLASS_EXIT_CODE) {
    console.log(
      `KILL-CLASS EXHAUSTION: sole failure cause is ${KILL_CLASS_EXHAUSTIONS.join(" ;; ")}; ` +
        `no genuine FAIL assertion — exiting ${KILL_CLASS_EXIT_CODE} for the section-level staged-headroom retry`,
    );
  }
  process.exit(exitCode);
}
console.log(
  "\nPASS bra143 bugfix worker on the direct adapter (real worker process with fs+exec: runnable copy + real C host build + real CLI run, post-fix signature 5 loops / converged / mean 0.85, via Host API and via the CLI)",
);
