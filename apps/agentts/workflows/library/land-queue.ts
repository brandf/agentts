// land-queue — order the merge queue (BRA-261).
//
// The queue is the reorder buffer — the one serial stage, deliberately
// narrow. The Director merges serially from it; this workflow orders
// it, persists it, and returns the ordered ready list for the Director
// (or Landing's loop) to drive the merge workflow per entry. It does not
// merge — the merge workflow (BRA-159) stays the one way a copy lands.
// It does not verify — Quality verifies, and the verification stands on its
// own. It never closes an issue.
//
// The queue lives in one file (the run input's queuePath — for the
// AgentTS project, the goal's hidden_files/land-queue.json). This
// workflow is the file's single writer: callers pass updates (a Quality
// verdict, an Landing authorization, a status change) and additions (a
// new entry to create, in run.add — defect 23) in the run input,
// the workflow applies them, orders, and persists atomically. Nobody
// hand-edits the file while the workflow owns it.
//
// The queue entry shape, as read from the live file Nov 22 (brief
// ~/workspace/bra261-262-263-impl-brief.md, amendment note — the
// brief's paraphrase was the OLD shape only):
//   - Orders 1-9 (hand-written): {copies[], issue, landed_at, notes,
//     order, parts[], ready_at, status, title}.
//   - Orders 10-13 (queue-managed): {copy (singular string), issue,
//     landed_at, notes, order, ready_at, status, title,
//     authorized_at (flat string)} — NO parts.
//   - Top level: {items, owner, policy, queue, throughput, updated}.
// The workflow accepts both `copies[]` and `copy` (`copies` wins
// when both are present), treats `parts` as optional, preserves
// `authorized_at` as-is, preserves every top-level key, and updates
// `updated` on write. On write, entries gain `verification` and
// `authorization` (null when absent) — the full shape — but the
// workflow does NOT fabricate `parts` and does NOT convert `copy`
// to `copies`.
//
// Design decisions (brief ~/workspace/bra261-262-263-impl-brief.md):
//
// 1. Readiness: an entry is ready only when status is "ready" AND
//    its verification passed AND ready_at is non-null. A "ready"
//    entry with a failed or missing verification transitions to
//    "blocked" with the reason named in its notes — a failed verify
//    is never ordered as ready and never disappears. A blocked
//    entry stays in the file with its failure named, readable by
//    the verdict route (BRA-256, a separate item) — the queue must
//    not hide what the verdict route needs to see. A blocked entry
//    with a passing verification stays blocked until a caller sets
//    status "ready" in an update — the workflow never promotes on
//    its own; readiness is a decision, and the workflow only ever
//    demotes (ready -> blocked) for safety.
// 2. Ordering: ready entries first, by ready_at ascending; then
//    blocked, then paused, then pending_qa (in Quality — verification
//    done, the verdict outstanding; never ordered as ready, never
//    demoted — the queue neither promotes nor demotes a pending_qa
//    entry, it only orders it), then landed (kept as history) —
//    each bucket by previous `order` ascending, then issue. Items
//    are persisted in the computed order with `order` reassigned
//    1..N, so the file on disk IS the ordered queue. "pending_qa"
//    is a real, recurring state in the landing pipeline (Landing
//    ruling, Nov 22 ~03:38 PST): every build passes through a
//    window where verification is done and Quality's verdict is
//    outstanding. It is in the accepted vocabulary, not a
//    skip — the readers (247/248) count it as pending and show it
//    as awaiting Quality.
// 3. Updates arrive in the run input, keyed by issue, and apply
//    before ordering. An update naming an unknown issue refuses
//    the run (fail-closed). When an update marks an entry ready
//    with a passing verification and ready_at is null, ready_at
//    is set to run.now (or the run's clock time). Additions arrive
//    in run.add (defect 23) and apply after the updates, before
//    ordering: each is validated with validateQueueEntry before it
//    is appended — an entry without an issue (or title, or a known
//    status, or a duplicate issue) refuses the run before any
//    write, so the creation path enforces what the file
//    validation enforces.
// 4. Queue-file read bound 48KB (the generic bound) — the live
//    file is 19,577 bytes at build time, past the brief's 16KB
//    figure (corrected in the brief amendment). A file over the
//    bound is refused loudly, the bound named, never truncated
//    into a wrong parse. Rotation (BACKLOG.md heading "Unfiled:
//    land-queue.json needs rotation before it hits the 48KB read
//    bound (Low)", P0): when the file reaches the rotation
//    threshold (36KB — 75% of the bound; the headroom covers one
//    full burst-rate merge cycle, ~10,850 bytes), the run moves
//    all but the 5 most recent landed entries into a dated
//    history file (land-queue-rotated-<now>.json, same directory
//    as the queue file — one file per rotation, never a single
//    appended file, which would itself grow past the trap read
//    cap), records the rotation in the file (`rotations` array +
//    latest `rotation`, the one-time rotation's shape) and the
//    report's notes, and refuses loudly — writing nothing to the
//    live file — if the file changed between the rotation's read
//    and its write (re-read or refuse, never overwrite blind).
//    The plan is size-aware (defect 9): after the count-based
//    plan, if the projected live-file size is still at or above
//    the target, further landed entries are archived — oldest
//    first among the kept sets, so each kept set stays the most
//    recent — until the projection lands below the target (the
//    trigger minus one landing's growth, ~3,700 bytes). The plan
//    covers two pools in the same pass: the queue's landed
//    `items` and the file's `throughput.landed` entries (the
//    bloat lives there when the queue holds no landed items).
//    Archived throughput entries go under a separate
//    `throughputLanded` key in the history file, so the two
//    pools never mix. When even archiving all landed entries
//    in both pools cannot get below the trigger (the bloat is in
//    non-landed entries, the rotation record, or the file's top
//    level), the run refuses loudly
//    and writes nothing — a rotation that cannot help never
//    writes the file back unrotated. A file already over the
//    bound still refuses before any rotation; the rotation
//    prevents the recurrence, it does not repair the breach.
//    A dry-run plans the rotation and names it in the notes,
//    and writes nothing.
// 5. Reads/writes via exec traps in the dispatch pattern (base64
//    chunks + temp + rename + read-back), never trap stdout, never
//    Buffer. The write temp file lives under project.workDir.
// 6. Cancel is check-then-act (the triage pattern); a null/absent
//    run is refused, never dereferenced. Dry-run orders and writes
//    nothing. The queue file is byte-identical after a dry-run.
// 7. Recovery: every write is atomic (temp + rename + read-back);
//    a re-run re-reads the persisted file and re-orders from it —
//    idempotent (a second run with no updates produces the same
//    items; only `updated` changes). A resumed run records the
//    recovery in its report's notes when the file it read already
//    carries the updates it was asked to apply.
// 8. The entry's `authorization` is the settled MergeAuthorization
//    from merge.ts (imported type, validated with
//    validateMergeAuthorization when present — a malformed
//    authorization on an entry refuses the run, naming the entry).
// 9. The workflow never closes an issue, merges code, or decides
//    acceptance. Predictor-record scoring is out of this build.
// 10. BRA-260 (push) and BRA-256 (dual-report verification) are
//     out of scope: the queue orders what the push step pushes
//     (the entry's `copies` + `order` are the push step's input),
//     and a blocked entry stays in the file with the failure
//     named for the verdict route.
// 11. Overlap (r3 speed batch, item 1 — the FULL form; the batch
//     brief amends the overlap brief's limited-form-only scope
//     because the re-tiering is in live, order 32,
//     BRA-155-FIX2-MERGE): when an entry enters Quality/merge
//     (status "pending_qa" or "ready"), the next item in the
//     settled order becomes assignable for BUILD — for items
//     whose claimed file lists are disjoint from the current
//     item's — instead of only the moment the current item
//     lands. The trigger lives here, in this workflow, and reads
//     the settled order from the run input (`run.settledOrder`,
//     issue keys in build order, supplied by the caller — the
//     PM/lead — never hardcoded, never guessed). The
//     disjointness check reads the two items' claimed file
//     lists: the current item's from its entry (`files`, when
//     present) or the run input's `claimedFiles` record; the
//     next item's from the same record (it is not in the queue
//     yet — its list comes from its brief, supplied by the
//     caller). A missing list is UNDETERMINABLE, and an
//     undeterminable disjointness refuses the overlap — the
//     build waits for the landing (refuse-then-wait, never
//     overlap-then-hope). An overlapping list refuses with the
//     shared files named. The assignment is advisory: the
//     report names the assignable next items (build only, with
//     the tier-1 running during the overlap — the full form —
//     and the copy-fresh timestamp the copy must be fresh as
//     of); the queue file is NOT written for the next item (it
//     is not an entry yet) and the trigger never spawns a
//     builder — the launcher acts on the report. The landing
//     stays serial and merge.ts is NOT touched: if the current
//     item lands mid-build touching the same files, the merge's
//     conflict check (classifyMergeFile: a file changed
//     differently in both copy and live) refuses the whole
//     merge, and the build is re-based (BRA-262) or re-queued
//     from fresh live — never hand-edited, never merged
//     conflicted. The interrupt interaction is stated, not
//     changed: when the Quality/merge item is interrupted, its
//     entry leaves Quality/merge and the next run computes no
//     assignment for it — both jobs pause at a trap boundary
//     and re-queue on the lease, per the interrupt protocol's
//     own semantics. The limited form (build + standalone tests
//     only, tier-1 deferred) is the measured fallback: if the
//     acceptance leg (H3) measures the two tier-1 runs
//     serializing badly on 1.5 CPUs despite the re-tiering,
//     the leg records it and the fallback applies — a measured
//     fallback, not a hope.
//
// Known v0 limits, carried verbatim in every report:
//
// - The queue orders; it never merges, verifies, or closes. A
//   blocked entry stays in the file with its failure named. The
//   queue file is read in full (48KB bound) — when it approaches
//   the bound the run rotates landed entries into a dated history
//   file (see decision 4). Concurrent writers are CAS-guarded
//   (Dec 22 slice 2): the persist step re-reads the queue file
//   immediately before writing and refuses named when it changed
//   since this run's read — a concurrent writer's update is
//   never silently overwritten; re-run to retry on fresh state.
//   Residual: the re-read-to-rename window itself is not locked.

import { exec } from "../../src/agentts";
import { shellQuote, cancelCheckScript, parseRunStatus } from "./triage";
import { splitHandoffChunks, parseWriteSummary } from "./dispatch";
import { readFileScript, parseReadOutput, chunkWriteScript, finalizeWriteScript } from "./daily-brief";
import {
  validateMergeAuthorization,
  type MergeAuthorization,
} from "./merge";

/** The known-limit string, carried verbatim in every report. */
export const LAND_QUEUE_KNOWN_LIMIT =
  "The queue orders; it never merges, verifies, or closes. A blocked entry stays in the file with its failure named. " +
  "The queue file is read in full (48KB bound) — when it approaches the bound the run rotates landed entries into a dated history file (see decision 4). Concurrent writers are CAS-guarded: persist re-reads and refuses named on change since this run's read, never silently overwriting; the re-read-to-rename window is not locked.";

/** Queue-file read bound (bytes of decoded text): the live file is
 * 19,577 bytes at build time — past the brief's 16KB figure, so the
 * generic 48KB bound applies, far under the ~60KB trap cap. */
export const LAND_QUEUE_READ_MAX_BYTES = 48 * 1024;

/** Rotation trigger (bytes of decoded text at read time): 36KB,
 * 75% of the 48KB read bound. The headroom (49,152 − 36,864 =
 * 12,288 bytes) covers one full merge cycle at the burst growth
 * rate (~9,300 bytes/hour around merge activity, a tier-1 runs
 * ~70 minutes — ~10,850 bytes a cycle), so a rotation that fires
 * on approach always leaves room for the cycle in flight to
 * land. A file already over the bound refuses before any
 * rotation (the reader refuses first). */
export const LAND_QUEUE_ROTATION_THRESHOLD_BYTES = 36 * 1024;

/** Landed entries kept in the live file by a rotation: the 5 most
 * recent (by landed_at, then previous order). Every older landed
 * entry moves to the history file, preserved in full. */
export const LAND_QUEUE_KEEP_RECENT_LANDED = 5;

/** One landing's growth (bytes): the largest observed
 * single-landing addition — order 45 added ~3,700 bytes. The
 * rotation target is the trigger minus this margin, so a rotation
 * leaves room for the next landing without immediately
 * re-crossing the trigger. The margin is conservative against
 * the largest measured single throughput entry (order 45,
 * 2,254 bytes) plus rotation-record overhead (~500 bytes) and
 * the per-entry recheck field growth (BACKLOG.md heading
 * "Unfiled: Quality's re-check wait is visible only in chat",
 * ~150 bytes per entry). */
export const LAND_QUEUE_ONE_LANDING_GROWTH_BYTES = 3700;

/** The rotation target (bytes): a rotation archives until the
 * projected live-file size lands below the trigger by one
 * landing's growth, instead of stopping at the trigger. A
 * rotation that lands just below the trigger is re-crossed by
 * the next landing; a rotation that lands below the target is
 * not. The workflow always passes this target; the planner's
 * `targetBytes` defaults to the trigger for callers that do not
 * specify one (the defect-9 behavior is preserved). */
export const LAND_QUEUE_ROTATION_TARGET_BYTES =
  LAND_QUEUE_ROTATION_THRESHOLD_BYTES - LAND_QUEUE_ONE_LANDING_GROWTH_BYTES;

/** One `throughput.landed` entry, as carried in the file. Unlike
 * a queue entry it has no `status` (every entry under
 * `throughput.landed` is landed by construction) and no `title`;
 * it carries the landing's own record (`mergeId`, `sections`,
 * `ok`, `ready_to_landed_min`, `attempts`, `note`). Unknown
 * fields are preserved on write (index signature). */
export interface ThroughputLandedEntry {
  issue: string;
  order?: number;
  landed_at?: string | null;
  [key: string]: unknown;
}

export type JsonObject = Record<string, unknown>;

function isPlainObject(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v !== "";
}

/** The standard project config (mechanics §3): inlined by the
 * launcher; the workflow never reads agentts.project.json itself. */
export interface LandQueueProjectConfig {
  linearProject: string;
  repo: string;
  stateDir: string;
  roster?: Record<string, string>;
  /** Numeric thresholds the workflow enforces (unused by the queue
   * v0 — carried for the set). */
  thresholds?: Record<string, number>;
  workDir: string;
  resumeDir?: string;
}

/** The verification behind a change: what ran, what passed, where
 * the evidence lives. Supplied by the handoff / Quality verdict — the
 * queue reads it, it never decides it. */
export interface QueueVerification {
  /** True only when the verification passed. */
  passed: boolean;
  /** What ran and what passed, e.g. "tier-1 60/3,910, Quality PASS". */
  summary: string;
  /** Where the evidence lives, e.g. a merge-report path. */
  evidencePath?: string;
  /** The failure, named, when passed is false. */
  failedReason?: string;
}

export type LandQueueStatus = "ready" | "blocked" | "paused" | "pending_qa" | "landed";
const LAND_QUEUE_STATUSES: LandQueueStatus[] = ["ready", "blocked", "paused", "pending_qa", "landed"];

/** One queue entry, as carried in the file. `copies` (old shape)
 * and `copy` (queue-managed shape) are both accepted; `parts` is
 * optional; `authorized_at` is the flat legacy field, preserved
 * as-is. Unknown fields are preserved on write (index signature). */
export interface LandQueueEntry {
  issue: string;
  title: string;
  copies?: string[];
  copy?: string;
  order?: number;
  ready_at?: string | null;
  landed_at?: string | null;
  status: string;
  parts?: string[];
  notes?: string;
  authorized_at?: string;
  verification?: QueueVerification | null;
  authorization?: MergeAuthorization | null;
  /** The item's claimed changed-file list (overlap, r3 speed
   * batch item 1): the disjointness check reads it from here
   * first, falling back to the run input's `claimedFiles`
   * record. Absent means no claim was made — the
   * disjointness check treats that as undeterminable, never
   * as an empty change. Preserved on write like every other
   * entry field. */
  files?: string[];
  [key: string]: unknown;
}

/** One entry to create (defect 23): the same shape as
 * LandQueueEntry, WITHOUT the index signature — the input-type
 * extractor (ts-json-schema-generator, run by `agentts check`
 * and the CLI submit gate) cannot validate `[key: string]:
 * unknown` ("type is unknown — supply a concrete named type"),
 * so the run input carries this concrete named type instead.
 * `issue`, `title`, and `status` are OPTIONAL here on purpose:
 * the workflow — not the schema gate — is the enforcer (defect
 * 23's fix: applyQueueAdditions validates each addition with
 * validateQueueEntry and refuses the run naming the missing
 * field), so a CLI-driven run with an addition missing an issue
 * reaches the workflow and is refused with "has no issue
 * string", never rejected at the gate. (Updates differ: their
 * `issue` is a KEY naming the entry to update, so the type
 * requires it.) Unknown fields are not accepted on an addition
 * (they would be dropped by the conversion); the created entry
 * is exactly these fields. */
export interface LandQueueEntryAdd {
  issue?: string;
  title?: string;
  copies?: string[];
  copy?: string;
  order?: number;
  ready_at?: string | null;
  landed_at?: string | null;
  status?: LandQueueStatus;
  parts?: string[];
  notes?: string;
  authorized_at?: string;
  verification?: QueueVerification;
  authorization?: MergeAuthorization;
  /** The new entry's claimed changed-file list (overlap). */
  files?: string[];
}

/** One update to apply to an entry, keyed by issue. */
export interface LandQueueEntryUpdate {
  issue: string;
  verification?: QueueVerification;
  authorization?: MergeAuthorization;
  status?: LandQueueStatus;
  /** Appended to the entry's notes as a new sentence. */
  notesAppend?: string;
  /** Record the entry's claimed changed-file list (overlap):
   * set on the entry, named in the applied list. */
  files?: string[];
}

export interface LandQueueRunInput {
  /** e.g. "BRA-261". */
  queueId: string;
  /** Absolute path to the queue file. */
  queuePath: string;
  /** Updates to apply before ordering (by issue). */
  updates?: LandQueueEntryUpdate[];
  /** Entries to create this run (defect 23): each is validated
   * with validateQueueEntry (non-empty issue + title + known
   * status, unique issue) before it is appended — an entry
   * without an issue is refused at creation, never written. */
  add?: LandQueueEntryAdd[];
  /** The settled build order (overlap, r3 speed batch item 1):
   * issue keys in build order, supplied by the caller (the
   * PM/lead) — the trigger reads the next item from here,
   * never a hardcoded next item, never a guess. When absent,
   * no overlap assignment is computed and the report says so. */
  settledOrder?: string[];
  /** Claimed changed-file lists for issues not (yet) in the
   * queue (overlap): issue key -> file list, sourced by the
   * caller from the items' briefs. The trigger reads the next
   * item's list from here (it has no entry yet); an entry's
   * own `files` wins when present. A missing list is
   * undeterminable, never an empty change. */
  claimedFiles?: Record<string, string[]>;
  dryRun?: boolean;
  /** Present when the run is cancellable (the cancel check reads
   * the live flag from stateDir/queue.json). */
  runId?: string;
  /** Caller-supplied now (ISO), for tests and for `updated` /
   * ready_at. When absent, the workflow reads the clock. */
  now?: string;
  bunPath?: string;
}

export interface LandQueueInput {
  project: LandQueueProjectConfig;
  run: LandQueueRunInput;
  /** The driving session — required, never assumed from the
   * launcher (BRA-211). Informational until Phase 2. */
  owner: string;
  launchedBy?: string;
}

/** One overlap assignment (r3 speed batch item 1, FULL form):
 * the next item is assignable for BUILD while the current item
 * is in Quality/merge. The assignment is build-only — it never
 * authorizes a landing (the landing stays serial, one live
 * tree) — and advisory: the report names it, the launcher acts
 * on it. `tier1DuringOverlap` is the full form: the overlapped
 * item's tier-1 runs during the overlap, bounded by the
 * re-tiering in live (BRA-155 fix round 2, order 32). The
 * limited form (tier-1 deferred to after the landing) is the
 * measured fallback, recorded by the acceptance leg (H3), not
 * a code path. `copyFreshAsOf` is the copy-fresh rule made
 * concrete: the copy must be fresh as of this timestamp (the
 * run's `now`) — a copy made earlier is stale for this
 * assignment. */
export interface OverlapAssignment {
  currentIssue: string;
  nextIssue: string;
  assignableFor: "build";
  tier1DuringOverlap: boolean;
  copyFreshAsOf: string;
  basis: string;
}

/** One overlap refusal: the trigger considered a Quality/merge
 * entry and did not assign a next item, with the reason named.
 * `nextIssue` is null when no next item could be named at all
 * (the current item is not in the settled order, or the queue
 * is drained past it). */
export interface OverlapRefusal {
  currentIssue: string;
  nextIssue: string | null;
  reason: string;
}

/** The overlap result for one run. Always present in the
 * report: when no settled order was supplied, the trigger had
 * nothing to read — `settledOrderSupplied` is false, both lists
 * are empty, and the notes say so (nothing is guessed). */
export interface OverlapResult {
  settledOrderSupplied: boolean;
  assignable: OverlapAssignment[];
  refused: OverlapRefusal[];
}

export interface LandQueueReport {
  queueId: string;
  verdict: "ordered" | "dry-run" | "failed";
  dryRun: boolean;
  owner: string;
  launchedBy?: string;
  cancelChecked: boolean;
  cancelled: boolean;
  queuePath: string;
  /** Issue keys in merge order (ready first, by ready_at). */
  ready: string[];
  blocked: string[];
  paused: string[];
  /** In Quality — verification done, the verdict outstanding. Never
   * ordered as ready, never demoted (Landing ruling, Nov 22
   * ~03:38 PST). */
  pendingQa: string[];
  landed: string[];
  /** Entries in the file after this run. */
  items: number;
  /** True when the file was written. */
  updated: boolean;
  /** State transitions this run made (ready -> blocked, ready_at
   * set, failure named), each naming the issue. */
  transitions: string[];
  /** The overlap assignment this run computed (r3 speed batch
   * item 1): the next items assignable for build while a
   * current item is in Quality/merge, and the refusals with
   * their reasons. Absent only on a refused report (the run
   * failed before ordering, so nothing was computed). */
  overlap?: OverlapResult;
  notes: string[];
  knownLimit: string;
}

/** Validate the run input. Pure — returns the error strings (empty
 * when valid), each naming the missing or malformed field. The
 * entry converts these into a refused report; nothing throws for
 * bad input. A null/absent run is an error here too, but the entry
 * guards it first (never dereferenced). */
export function validateLandQueueInput(input: unknown): string[] {
  const errors: string[] = [];
  if (!isPlainObject(input)) return ["land-queue: input is not an object"];
  const project = (input as JsonObject).project;
  const run = (input as JsonObject).run;
  if (!isPlainObject(project)) errors.push("land-queue: input has no project object");
  else {
    const p = project as JsonObject;
    for (const f of ["linearProject", "repo", "stateDir", "workDir"]) {
      if (!isNonEmptyString(p[f])) errors.push("land-queue: project has no " + f + " string");
    }
  }
  if (!isPlainObject(run)) {
    errors.push("land-queue: input has no run object");
    return errors;
  }
  const r = run as JsonObject;
  if (!isNonEmptyString(r.queueId)) errors.push("land-queue: run has no queueId string");
  if (!isNonEmptyString(r.queuePath)) errors.push("land-queue: run has no queuePath string");
  if (r.dryRun !== undefined && typeof r.dryRun !== "boolean") {
    errors.push("land-queue: run.dryRun must be a boolean when present");
  }
  if (r.runId !== undefined && typeof r.runId !== "string") {
    errors.push("land-queue: run.runId must be a string when present");
  }
  if (r.now !== undefined && typeof r.now !== "string") {
    errors.push("land-queue: run.now must be a string when present");
  }
  if (r.updates !== undefined) {
    if (!Array.isArray(r.updates)) {
      errors.push("land-queue: run.updates must be an array when present");
    } else {
      (r.updates as unknown[]).forEach((u, i) => {
        if (!isPlainObject(u)) {
          errors.push("land-queue: run.updates[" + i + "] is not an object");
          return;
        }
        if (!isNonEmptyString(u.issue)) errors.push("land-queue: run.updates[" + i + "] has no issue string");
        if (u.status !== undefined && !LAND_QUEUE_STATUSES.includes(u.status as LandQueueStatus)) {
          errors.push("land-queue: run.updates[" + i + "].status is not a queue status");
        }
        if (u.verification !== undefined) {
          const v = u.verification as JsonObject;
          if (!isPlainObject(v) || typeof v.passed !== "boolean" || !isNonEmptyString(v.summary)) {
            errors.push("land-queue: run.updates[" + i + "].verification needs passed (boolean) and summary (string)");
          }
        }
        if (u.authorization !== undefined && u.authorization !== null) {
          const err = validateMergeAuthorization(u.authorization);
          if (err !== null) errors.push("land-queue: run.updates[" + i + "].authorization is malformed");
        }
        if (u.notesAppend !== undefined && typeof u.notesAppend !== "string") {
          errors.push("land-queue: run.updates[" + i + "].notesAppend must be a string when present");
        }
      });
    }
  }
  if (r.add !== undefined) {
    if (!Array.isArray(r.add)) {
      errors.push("land-queue: run.add must be an array when present");
    } else {
      (r.add as unknown[]).forEach((a, i) => {
        if (!isPlainObject(a)) {
          errors.push("land-queue: run.add[" + i + "] is not an object");
          return;
        }
        if (!isNonEmptyString(a.issue)) errors.push("land-queue: run.add[" + i + "] has no issue string");
        if (a.status !== undefined && !LAND_QUEUE_STATUSES.includes(a.status as LandQueueStatus)) {
          errors.push("land-queue: run.add[" + i + "].status is not a queue status");
        }
        if (a.verification !== undefined) {
          const v = a.verification as JsonObject;
          if (!isPlainObject(v) || typeof v.passed !== "boolean" || !isNonEmptyString(v.summary)) {
            errors.push("land-queue: run.add[" + i + "].verification needs passed (boolean) and summary (string)");
          }
        }
        if (a.authorization !== undefined && a.authorization !== null) {
          const err = validateMergeAuthorization(a.authorization);
          if (err !== null) errors.push("land-queue: run.add[" + i + "].authorization is malformed");
        }
      });
    }
  }
  if (r.settledOrder !== undefined) {
    if (!Array.isArray(r.settledOrder)) {
      errors.push("land-queue: run.settledOrder must be an array when present");
    } else {
      const seenOrder = new Set<string>();
      (r.settledOrder as unknown[]).forEach((k, i) => {
        if (!isNonEmptyString(k)) {
          errors.push("land-queue: run.settledOrder[" + i + "] is not a non-empty issue string");
        } else if (seenOrder.has(k)) {
          errors.push("land-queue: run.settledOrder names issue " + k + " twice");
        } else {
          seenOrder.add(k);
        }
      });
    }
  }
  if (r.claimedFiles !== undefined) {
    if (!isPlainObject(r.claimedFiles)) {
      errors.push("land-queue: run.claimedFiles must be an object when present");
    } else {
      for (const [issue, files] of Object.entries(r.claimedFiles as Record<string, unknown>)) {
        if (!Array.isArray(files) || files.some((f) => typeof f !== "string")) {
          errors.push("land-queue: run.claimedFiles[" + issue + "] is not a string array");
        }
      }
    }
  }
  if (!isNonEmptyString((input as JsonObject).owner)) {
    errors.push("land-queue: input has no owner string — the owner is the driving session, never assumed from the launcher");
  }
  return errors;
}

/** The copy roots an entry merges from: `copies` wins when both
 * forms are present; a lone `copy` normalizes to one element. */
export function copiesOf(entry: LandQueueEntry): string[] {
  if (Array.isArray(entry.copies)) return [...entry.copies];
  if (typeof entry.copy === "string" && entry.copy !== "") return [entry.copy];
  return [];
}

/** One queue entry skipped by the lenient read: a status nobody
 * recognizes (a typo, or a status added after this code was
 * written), or an entry with no title (defect 10 — a title-less
 * entry must never again kill a merge). The entry is named, never
 * silently dropped. */
export interface QueueEntrySkip {
  issue: string;
  status: string;
  reason: string;
}

/** Validate one queue entry. Pure — returns the entry (null when
 * the raw value is not an object), its errors, whether the
 * unknown-status error is its ONLY error, and whether the missing
 * title error is its ONLY error (the skip-with-reason shape: an
 * entry with no other defect). `seen` is the set of
 * issue keys already validated — mutated exactly as
 * validateQueueFile always did. */
function validateQueueEntry(
  raw: unknown,
  i: number,
  seen: Set<string>,
): { entry: LandQueueEntry | null; errors: string[]; unknownStatusOnly: boolean; titleOnly: boolean } {
  if (!isPlainObject(raw)) {
    return { entry: null, errors: ["land-queue: queue item " + i + " is not an object"], unknownStatusOnly: false, titleOnly: false };
  }
  const e = raw as LandQueueEntry;
  const errors: string[] = [];
  if (!isNonEmptyString(e.issue)) errors.push("land-queue: queue item " + i + " has no issue string");
  else if (seen.has(e.issue)) errors.push("land-queue: queue has two entries for issue " + e.issue);
  else seen.add(e.issue);
  let missingTitle = false;
  if (!isNonEmptyString(e.title)) {
    errors.push("land-queue: queue item " + (e.issue ?? i) + " has no title string");
    missingTitle = true;
  }
  let unknownStatus = false;
  if (!isNonEmptyString(e.status)) {
    errors.push("land-queue: queue item " + (e.issue ?? i) + " has no status string");
  } else if (!LAND_QUEUE_STATUSES.includes(e.status as LandQueueStatus)) {
    errors.push("land-queue: queue item " + e.issue + " has unknown status " + JSON.stringify(e.status));
    unknownStatus = true;
  }
  if (e.copies !== undefined && (!Array.isArray(e.copies) || e.copies.some((c) => typeof c !== "string"))) {
    errors.push("land-queue: queue item " + (e.issue ?? i) + ".copies is not a string array");
  }
  if (e.copy !== undefined && typeof e.copy !== "string") {
    errors.push("land-queue: queue item " + (e.issue ?? i) + ".copy is not a string");
  }
  if (e.files !== undefined && (!Array.isArray(e.files) || e.files.some((f) => typeof f !== "string"))) {
    errors.push("land-queue: queue item " + (e.issue ?? i) + ".files is not a string array");
  }
  if (e.verification !== undefined && e.verification !== null) {
    const v = e.verification as unknown as JsonObject;
    if (!isPlainObject(v) || typeof v.passed !== "boolean" || !isNonEmptyString(v.summary)) {
      errors.push("land-queue: queue item " + (e.issue ?? i) + ".verification needs passed (boolean) and summary (string)");
    }
  }
  if (e.authorization !== undefined && e.authorization !== null) {
    const err = validateMergeAuthorization(e.authorization);
    if (err !== null) errors.push("land-queue: queue item " + (e.issue ?? i) + ".authorization is malformed");
  }
  return { entry: e, errors, unknownStatusOnly: unknownStatus && errors.length === 1, titleOnly: missingTitle && errors.length === 1 };
}

/** Validate the parsed queue file. Pure — returns the items plus
 * the errors (empty when valid). The top level must be an object
 * with an `items` array; every entry needs a non-empty issue,
 * title, and a known status; issues must be unique; a present
 * verification needs passed + summary; a present authorization
 * must validate. Unknown top-level keys and unknown entry fields
 * are preserved, never an error. The readers (247/248) use the
 * lenient sibling validateQueueFileForRead instead — same
 * validation, except an entry whose only defect is an unknown
 * status or a missing title is skipped-with-reason rather than a
 * refusal. */
export function validateQueueFile(value: unknown): { items: LandQueueEntry[]; errors: string[] } {
  const errors: string[] = [];
  if (!isPlainObject(value)) return { items: [], errors: ["land-queue: queue file is not a JSON object"] };
  if (!Array.isArray(value.items)) return { items: [], errors: ["land-queue: queue file has no items array"] };
  const items: LandQueueEntry[] = [];
  const seen = new Set<string>();
  value.items.forEach((raw, i) => {
    const { entry, errors: entryErrors } = validateQueueEntry(raw, i, seen);
    errors.push(...entryErrors);
    if (entry !== null) items.push(entry);
  });
  return { items, errors };
}

/** The lenient read (BRA-247/248 fix round, Nov 22; extended
 * for defect 10, Nov 26): the same validation as
 * validateQueueFile, except an entry whose ONLY defect is an
 * out-of-vocabulary status or a missing title is SKIPPED-WITH-
 * REASON — excluded from items, named in `skipped`, and
 * contributes no error — while every structural error (no issue
 * string, duplicate issue, no title PLUS another defect, no
 * status string, bad copies/copy, malformed verification/
 * authorization, non-object entry, no items array) still refuses.
 * A title-less entry with a second defect is NOT skipped: the
 * skip is title-only, never a blanket skip of malformed entries.
 * The land queue itself keeps the strict read: its writer
 * contract stands, and a status the queue actually uses
 * ("pending_qa" included, Landing ruling Nov 22 ~03:38 PST) is
 * handled explicitly, never skipped. The readers (247/248) use
 * this read so a typo, a future status, or a title-less entry
 * never fails the whole run — the skip is named in the report. */
export function validateQueueFileForRead(value: unknown): { items: LandQueueEntry[]; skipped: QueueEntrySkip[]; errors: string[] } {
  const errors: string[] = [];
  if (!isPlainObject(value)) return { items: [], skipped: [], errors: ["land-queue: queue file is not a JSON object"] };
  if (!Array.isArray(value.items)) return { items: [], skipped: [], errors: ["land-queue: queue file has no items array"] };
  const items: LandQueueEntry[] = [];
  const skipped: QueueEntrySkip[] = [];
  const seen = new Set<string>();
  value.items.forEach((raw, i) => {
    const { entry, errors: entryErrors, unknownStatusOnly, titleOnly } = validateQueueEntry(raw, i, seen);
    if (entry !== null && (unknownStatusOnly || titleOnly)) {
      skipped.push({ issue: entry.issue, status: entry.status, reason: entryErrors[0] });
      return;
    }
    errors.push(...entryErrors);
    if (entry !== null) items.push(entry);
  });
  return { items, skipped, errors };
}

/** Append a reason to an entry's notes when the notes do not
 * already name it (idempotent — a re-run never grows the notes
 * twice for the same reason). Pure. */
export function ensureFailureNamed(entry: LandQueueEntry, reason: string): boolean {
  const notes = typeof entry.notes === "string" ? entry.notes : "";
  if (notes.includes(reason)) return false;
  entry.notes = notes === "" ? reason : notes + " " + reason;
  return true;
}

/** Apply the run's updates to the items (by issue), before
 * ordering. Pure — returns the errors (empty when all applied).
 * An update naming an unknown issue is an error (fail-closed).
 * Setting verification/authorization/status/notes is recorded
 * in the returned applied list, each naming the issue. */
export function applyQueueUpdates(
  items: LandQueueEntry[],
  updates: LandQueueEntryUpdate[],
): { applied: string[]; errors: string[] } {
  const applied: string[] = [];
  const errors: string[] = [];
  const byIssue = new Map(items.map((e) => [e.issue, e]));
  for (const u of updates) {
    const entry = byIssue.get(u.issue);
    if (entry === undefined) {
      errors.push("land-queue: update names unknown issue " + u.issue);
      continue;
    }
    if (u.verification !== undefined) {
      entry.verification = u.verification;
      applied.push(u.issue + ": verification recorded (passed=" + u.verification.passed + ")");
    }
    if (u.authorization !== undefined) {
      entry.authorization = u.authorization;
      applied.push(u.issue + ": authorization recorded");
    }
    if (u.status !== undefined) {
      entry.status = u.status;
      applied.push(u.issue + ": status set to " + u.status);
    }
    if (u.files !== undefined) {
      entry.files = [...u.files];
      applied.push(u.issue + ": claimed files recorded (" + u.files.length + " files)");
    }
    if (u.notesAppend !== undefined) {
      const notes = typeof entry.notes === "string" ? entry.notes : "";
      entry.notes = notes === "" ? u.notesAppend : notes + " " + u.notesAppend;
      applied.push(u.issue + ": note appended");
    }
  }
  return { applied, errors };
}

/** Apply the run's additions to the items (defect 23): each
 * addition is a NEW entry, validated with validateQueueEntry
 * against the issues already in the queue before it is appended.
 * Pure — returns the errors (empty when all applied). An entry
 * without an issue (or title, or a known status, or with a
 * malformed verification/authorization) is refused at creation —
 * the defect-23 fix: the creation path enforces what
 * validateQueueFile enforces on the file, so an entry without an
 * issue can never be written. A duplicate issue is refused too
 * (the uniqueness rule holds at creation, within the run as
 * well as against the existing queue). A title-less addition is
 * refused here as well (validateQueueEntry requires a title);
 * the defect-10 reader-side skip-with-reason is for entries
 * already in the file, not for new ones — the two fixes touch
 * different functions and fix different fields. */
export function applyQueueAdditions(
  items: LandQueueEntry[],
  additions: LandQueueEntryAdd[],
): { applied: string[]; errors: string[] } {
  const applied: string[] = [];
  const errors: string[] = [];
  const seen = new Set(items.map((e) => e.issue));
  for (const raw of additions) {
    // The index names the position the entry would occupy in the
    // combined file (items grows as valid additions append; a
    // refused addition appends nothing, so its position stays
    // free for the next one).
    const { entry, errors: entryErrors } = validateQueueEntry(raw, items.length, seen);
    if (entryErrors.length > 0) {
      errors.push(...entryErrors);
      continue;
    }
    if (entry !== null) {
      items.push(entry);
      applied.push(entry.issue + ": entry created");
    }
  }
  return { applied, errors };
}

/** Order the items and apply the readiness transitions. Pure.
 * Ready: status "ready" + verification passed + ready_at set
 * (ready_at is set to `now` when the verification passed and it
 * is null). A "ready" entry with a failed or missing verification
 * transitions to "blocked" with the reason named in notes. A
 * blocked entry keeps its failure named. "pending_qa" (Landing
 * ruling, Nov 22 ~03:38 PST) is its own bucket, after paused and
 * before landed: verification done, Quality's verdict outstanding —
 * the queue never orders it as ready and never demotes it to
 * blocked; it only orders it. Buckets: ready by ready_at
 * ascending; blocked, paused, pending_qa, landed by previous
 * order ascending, then issue. `order` is reassigned 1..N in the
 * final sequence. Returns the ordered items, the bucket issue
 * lists, and the transitions made. */
export function orderQueueEntries(
  items: LandQueueEntry[],
  now: string,
): { ordered: LandQueueEntry[]; ready: string[]; blocked: string[]; paused: string[]; pendingQa: string[]; landed: string[]; transitions: string[] } {
  const transitions: string[] = [];
  const ready: LandQueueEntry[] = [];
  const blocked: LandQueueEntry[] = [];
  const paused: LandQueueEntry[] = [];
  const pendingQa: LandQueueEntry[] = [];
  const landed: LandQueueEntry[] = [];
  const prevOrder = (e: LandQueueEntry): number => (typeof e.order === "number" ? e.order : Number.MAX_SAFE_INTEGER);
  const byPrevOrder = (a: LandQueueEntry, b: LandQueueEntry): number =>
    prevOrder(a) - prevOrder(b) || (a.issue < b.issue ? -1 : a.issue > b.issue ? 1 : 0);
  for (const entry of items) {
    if (entry.status === "landed") {
      landed.push(entry);
      continue;
    }
    if (entry.status === "paused") {
      paused.push(entry);
      continue;
    }
    if (entry.status === "pending_qa") {
      pendingQa.push(entry);
      continue;
    }
    if (entry.status === "blocked") {
      const v = entry.verification;
      if (isPlainObject(v) && v.passed === false && typeof v.failedReason === "string" && v.failedReason !== "") {
        if (ensureFailureNamed(entry, v.failedReason)) {
          transitions.push(entry.issue + ": failure named (" + v.failedReason + ")");
        }
      } else if (!isPlainObject(v)) {
        if (ensureFailureNamed(entry, "blocked — no verification recorded")) {
          transitions.push(entry.issue + ": failure named (blocked — no verification recorded)");
        }
      }
      blocked.push(entry);
      continue;
    }
    // status "ready": ready only when the verification passed and
    // ready_at is set; otherwise the entry transitions to blocked.
    const v = entry.verification;
    if (isPlainObject(v) && v.passed === true) {
      if (!isNonEmptyString(entry.ready_at)) {
        entry.ready_at = now;
        transitions.push(entry.issue + ": ready_at set to " + now);
      }
      ready.push(entry);
    } else if (isPlainObject(v) && v.passed === false) {
      const reason =
        typeof v.failedReason === "string" && v.failedReason !== ""
          ? v.failedReason
          : "verification failed — no reason recorded";
      entry.status = "blocked";
      if (ensureFailureNamed(entry, reason)) {
        transitions.push(entry.issue + ": ready -> blocked (" + reason + ")");
      } else {
        transitions.push(entry.issue + ": ready -> blocked");
      }
      blocked.push(entry);
    } else {
      entry.status = "blocked";
      if (ensureFailureNamed(entry, "no verification recorded — an entry is ready only when its verification passed")) {
        transitions.push(entry.issue + ": ready -> blocked (no verification recorded)");
      } else {
        transitions.push(entry.issue + ": ready -> blocked");
      }
      blocked.push(entry);
    }
  }
  ready.sort((a, b) => String(a.ready_at).localeCompare(String(b.ready_at)) || byPrevOrder(a, b));
  blocked.sort(byPrevOrder);
  paused.sort(byPrevOrder);
  pendingQa.sort(byPrevOrder);
  landed.sort(byPrevOrder);
  const ordered = [...ready, ...blocked, ...paused, ...pendingQa, ...landed];
  ordered.forEach((e, i) => {
    e.order = i + 1;
  });
  return {
    ordered,
    ready: ready.map((e) => e.issue),
    blocked: blocked.map((e) => e.issue),
    paused: paused.map((e) => e.issue),
    pendingQa: pendingQa.map((e) => e.issue),
    landed: landed.map((e) => e.issue),
    transitions,
  };
}

/** The full-form basis, carried verbatim in every overlap
 * assignment: the re-tiering that bounds the two-at-once
 * tier-1 contention is in live (BRA-155 fix round 2, order
 * 32, BRA-155-FIX2-MERGE). The limited form (tier-1 deferred
 * to after the landing) is the measured fallback, recorded by
 * the acceptance leg (H3) — never a silent downgrade here. */
export const OVERLAP_FULL_FORM_BASIS =
  "full form — the overlapped item's tier-1 runs during the overlap, bounded by the re-tiering in live (BRA-155 fix round 2, order 32, BRA-155-FIX2-MERGE)";

/** True when the entry's status is inside the Quality/merge
 * phase: "pending_qa" (in Quality — verification done, the
 * verdict outstanding) or "ready" (verified, awaiting the
 * merge). The trigger reads the status — the same vocabulary
 * Landing's Nov 22 ruling settled, including `pending_qa` —
 * never a chat message or a guessed state. Any other status
 * (blocked, paused, landed) is outside the phase: the entry
 * is still building, stalled, or already landed, so no next
 * item is assigned on it. */
export function isInQualityMerge(status: string): boolean {
  return status === "pending_qa" || status === "ready";
}

/** The claimed changed-file list for an entry: the entry's own
 * `files` wins when present; otherwise the run input's
 * `claimedFiles` record (keyed by issue — the source for an
 * item not yet in the queue, whose list comes from its brief).
 * Returns undefined when neither names a list — a missing list
 * is UNDETERMINABLE, never an empty change. Pure. */
export function claimedFilesOf(
  entry: LandQueueEntry,
  claimedFiles?: Record<string, string[]>,
): string[] | undefined {
  if (Array.isArray(entry.files)) return [...entry.files];
  if (claimedFiles !== undefined && Array.isArray(claimedFiles[entry.issue])) {
    return [...claimedFiles[entry.issue]];
  }
  return undefined;
}

/** The disjointness verdict for two claimed file lists. Pure.
 * A missing list on either side is UNDETERMINABLE — the
 * overlap refuses and the build waits for the landing
 * (refuse-then-wait, never overlap-then-hope). A present list
 * is compared exactly (duplicates collapsed, shared files
 * sorted and named): any shared file is OVERLAPPING, and the
 * overlap refuses with the shared files named. An empty
 * present list is a determined empty change — it shares
 * nothing, so it is disjoint. */
export function checkDisjoint(
  currentFiles: string[] | undefined,
  nextFiles: string[] | undefined,
): { verdict: "disjoint" | "overlapping" | "undeterminable"; overlappingFiles: string[]; reason: string } {
  if (currentFiles === undefined && nextFiles === undefined) {
    return {
      verdict: "undeterminable",
      overlappingFiles: [],
      reason: "undeterminable — neither item's claimed file list is present; refuse-then-wait (the build waits for the landing)",
    };
  }
  if (currentFiles === undefined) {
    return {
      verdict: "undeterminable",
      overlappingFiles: [],
      reason: "undeterminable — the current item's claimed file list is missing; refuse-then-wait (the build waits for the landing)",
    };
  }
  if (nextFiles === undefined) {
    return {
      verdict: "undeterminable",
      overlappingFiles: [],
      reason: "undeterminable — the next item's claimed file list is missing; refuse-then-wait (the build waits for the landing)",
    };
  }
  const nextSet = new Set(nextFiles);
  const overlapping = [...new Set(currentFiles.filter((f) => nextSet.has(f)))].sort();
  if (overlapping.length > 0) {
    return {
      verdict: "overlapping",
      overlappingFiles: overlapping,
      reason: "overlapping files: " + overlapping.join(", ") + " — the overlap refuses (the build waits for the landing)",
    };
  }
  return {
    verdict: "disjoint",
    overlappingFiles: [],
    reason:
      "disjoint — no shared files between the current item (" +
      currentFiles.length +
      " files) and the next item (" +
      nextFiles.length +
      " files)",
  };
}

/** Compute the overlap assignment for one queue pass. Pure.
 * For every entry in Quality/merge (in the passed order — the
 * caller passes the ORDERED items), the next item is the first
 * issue after it in the settled order that has NO entry in the
 * queue yet (any status — an entry already in the queue is
 * already assigned, stalled, or landed, never a fresh build).
 * The disjointness check decides: disjoint assigns (build
 * only, full form, copy fresh as of `now`); overlapping or
 * undeterminable refuses with the reason named. A current item
 * not in the settled order refuses too — the trigger cannot
 * name a next item it was never told the order of. An entry
 * outside Quality/merge is never considered: an interrupted
 * Quality/merge item (its entry leaves the phase — to
 * blocked, or the run is cancelled) yields no assignment on
 * the next pass, which is the interrupt interaction stated in
 * the contract (both jobs pause at a trap boundary and
 * re-queue on the lease; the build waits). The assignment
 * never mutates the items and never changes their order or
 * status — the landing stays serial, and this function cannot
 * land anything. A next item already assigned to an earlier
 * current entry in this same pass is skipped — two current
 * entries never build the same next item; the later entry takes
 * the following unstarted item, or gets no assignment when none
 * remains (a refusal naming that every unstarted item after it
 * was already assigned in this pass). Only a successful
 * (disjoint) assignment claims the next item — a refused next
 * stays claimable by a later current entry. */
export function computeOverlapAssignment(args: {
  items: LandQueueEntry[];
  settledOrder: string[];
  claimedFiles?: Record<string, string[]>;
  now: string;
}): { assignable: OverlapAssignment[]; refused: OverlapRefusal[] } {
  const assignable: OverlapAssignment[] = [];
  const refused: OverlapRefusal[] = [];
  const byIssue = new Map(args.items.map((e) => [e.issue, e]));
  const assignedNext = new Set<string>();
  for (const entry of args.items) {
    if (!isInQualityMerge(entry.status)) continue;
    const idx = args.settledOrder.indexOf(entry.issue);
    if (idx === -1) {
      refused.push({
        currentIssue: entry.issue,
        nextIssue: null,
        reason: "the current item is not in the settled order — the trigger cannot name a next item it was never told the order of",
      });
      continue;
    }
    const after = args.settledOrder.slice(idx + 1);
    const nextIssue = after.find((issue) => !byIssue.has(issue) && !assignedNext.has(issue));
    if (nextIssue === undefined) {
      const taken = after.some((issue) => !byIssue.has(issue) && assignedNext.has(issue));
      refused.push({
        currentIssue: entry.issue,
        nextIssue: null,
        reason: taken
          ? "every unstarted item after " + entry.issue + " was already assigned to an earlier current entry in this pass"
          : "no next unstarted item in the settled order after " + entry.issue + " — the queue is drained past it",
      });
      continue;
    }
    const currentFiles = claimedFilesOf(entry, args.claimedFiles);
    const nextFiles =
      args.claimedFiles !== undefined && Array.isArray(args.claimedFiles[nextIssue])
        ? [...args.claimedFiles[nextIssue]]
        : undefined;
    const verdict = checkDisjoint(currentFiles, nextFiles);
    if (verdict.verdict === "disjoint") {
      assignedNext.add(nextIssue);
      assignable.push({
        currentIssue: entry.issue,
        nextIssue,
        assignableFor: "build",
        tier1DuringOverlap: true,
        copyFreshAsOf: args.now,
        basis: OVERLAP_FULL_FORM_BASIS,
      });
    } else {
      refused.push({ currentIssue: entry.issue, nextIssue, reason: verdict.reason });
    }
  }
  return { assignable, refused };
}

/** One rotation record, the one-time rotation's shape (live file,
 * top-level `rotation`, Nov 22): when it ran, who ran it, where
 * the entries went, how many, which issues, and why. */
export interface QueueRotationRecord {
  rotated_at: string;
  rotated_by: string;
  archived_to: string;
  archived_count: number;
  archived_issues: string[];
  note: string;
}

/** The history file's name for a rotation at `now` (ISO UTC):
 * one dated file per rotation, in the queue file's directory —
 * never a single appended file (that file would itself grow past
 * the trap read cap). Same naming as the one-time rotation's
 * land-queue-rotated-2026-11-22.json, with the run's time added
 * so two rotations the same day never collide. Pure. */
export function rotationHistoryFileName(now: string): string {
  return "land-queue-rotated-" + now.replace(/[-:]/g, "") + ".json";
}

/** The history file's path for a queue file + run time. Pure. */
export function rotationHistoryPath(queuePath: string, now: string): string {
  const slash = queuePath.lastIndexOf("/");
  const dir = slash >= 0 ? queuePath.slice(0, slash) : ".";
  return dir + "/" + rotationHistoryFileName(now);
}

/** Recency order for landed records, shared by the queue-item
 * plan and the throughput plan: `landed_at` descending, then
 * previous `order` descending — an entry with no `landed_at`
 * sorts as oldest. Pure. */
export function compareLandedRecency(
  a: { landed_at?: string | null; order?: number },
  b: { landed_at?: string | null; order?: number },
): number {
  const atA = typeof a.landed_at === "string" ? a.landed_at : "";
  const atB = typeof b.landed_at === "string" ? b.landed_at : "";
  if (atA !== atB) return atA < atB ? 1 : -1;
  const oA = typeof a.order === "number" ? a.order : 0;
  const oB = typeof b.order === "number" ? b.order : 0;
  return oB - oA;
}

/** Split the landed entries into the ones a rotation moves and
 * the ones it keeps: the `keepMostRecentLanded` most recent
 * (landed_at descending, then previous order descending — an
 * entry with no landed_at sorts as oldest) stay; every older
 * landed entry moves, oldest first in the moved list. Pure. */
export function planRotation(
  items: LandQueueEntry[],
  keepMostRecentLanded: number = LAND_QUEUE_KEEP_RECENT_LANDED,
): { moved: LandQueueEntry[]; kept: LandQueueEntry[] } {
  const landed = items.filter((e) => e.status === "landed");
  const sorted = [...landed].sort(compareLandedRecency);
  const kept = sorted.slice(0, keepMostRecentLanded);
  const keptSet = new Set(kept);
  const moved = sorted.filter((e) => !keptSet.has(e)).reverse();
  return { moved, kept };
}

/** The throughput twin of `planRotation`: split a
 * `throughput.landed` list into the ones a rotation moves and
 * the ones it keeps, by the same recency rule and the same keep
 * count. Every entry under `throughput.landed` is landed by
 * construction, so there is no status filter — the list is the
 * pool. Pure. */
export function planThroughputRotation(
  landed: ThroughputLandedEntry[],
  keepMostRecentLanded: number = LAND_QUEUE_KEEP_RECENT_LANDED,
): { moved: ThroughputLandedEntry[]; kept: ThroughputLandedEntry[] } {
  const sorted = [...landed].sort(compareLandedRecency);
  const kept = sorted.slice(0, keepMostRecentLanded);
  const keptSet = new Set(kept);
  const moved = sorted.filter((e) => !keptSet.has(e)).reverse();
  return { moved, kept };
}

/** Build one rotation record. Pure. */
export function buildRotationRecord(args: {
  now: string;
  rotatedBy: string;
  archivedTo: string;
  archivedIssues: string[];
  note: string;
}): QueueRotationRecord {
  return {
    rotated_at: args.now,
    rotated_by: args.rotatedBy,
    archived_to: args.archivedTo,
    archived_count: args.archivedIssues.length,
    archived_issues: [...args.archivedIssues],
    note: args.note,
  };
}

/** Write a rotation record into the file's top level. Pure —
 * returns a new top-level object: the `rotations` array gains
 * the record (seeded from the existing singular `rotation` when
 * the file carries one and no array yet, so the one-time
 * rotation's record is never lost), and `rotation` is the latest
 * record. */
export function applyRotationRecord(
  top: JsonObject,
  record: QueueRotationRecord,
): JsonObject {
  const rotations: QueueRotationRecord[] = Array.isArray(top.rotations)
    ? [...(top.rotations as QueueRotationRecord[])]
    : [];
  if (rotations.length === 0 && isPlainObject(top.rotation)) {
    rotations.push(top.rotation as unknown as QueueRotationRecord);
  }
  rotations.push(record);
  return { ...top, rotations, rotation: record };
}

/** The number of Unicode code points in a string — the unit the
 * read trap's `total` counts (Python len() on the decoded text).
 * JS `.length` counts UTF-16 units, which overcounts astral
 * characters (an emoji is 2 units, 1 code point); a low surrogate
 * is the second half of a pair, so it is not counted again. Pure. */
export function codePointLength(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const cp = s.charCodeAt(i);
    if (cp < 0xdc00 || cp > 0xdfff) n++;
  }
  return n;
}

/** The rotation record's note, in the workflow's wording. The
 * projected size and the written record must agree, so the note
 * is built here once and used by both the planner and the
 * workflow. Pure. */
export function rotationRecordNote(args: {
  movedCount: number;
  keptCount: number;
  historyName: string;
  readTotal: number;
  /** `throughput.landed` entries this rotation archives (0 when
   * the rotation touches the throughput pool not at all). */
  movedThroughputCount?: number;
  /** `throughput.landed` entries the live file keeps. */
  keptThroughputCount?: number;
}): string {
  const movedTp = args.movedThroughputCount ?? 0;
  const keptTp = args.keptThroughputCount ?? 0;
  if (movedTp === 0 && keptTp === 0) {
    return (
      "Rotation: " +
      args.movedCount +
      " landed entries archived in full to " +
      args.historyName +
      " (nothing deleted); live file keeps " +
      args.keptCount +
      " most recent landed entries. Queue file at " +
      args.readTotal +
      " bytes approached the " +
      LAND_QUEUE_READ_MAX_BYTES +
      "-byte read bound."
    );
  }
  return (
    "Rotation: " +
    args.movedCount +
    " landed entries and " +
    movedTp +
    " throughput.landed entries archived in full to " +
    args.historyName +
    " (nothing deleted); live file keeps " +
    args.keptCount +
    " most recent landed entries and " +
    keptTp +
    " most recent throughput.landed entries. Queue file at " +
    args.readTotal +
    " bytes approached the " +
    LAND_QUEUE_READ_MAX_BYTES +
    "-byte read bound."
  );
}

/** The size of the queue file as the workflow would write it
 * after a rotation (pure — serializes exactly as the persist
 * step does: JSON.stringify(out, null, 1) + "\n", counted in
 * the read trap's unit). `rotationRecord` is null when nothing
 * moves (no record is written). */
export function projectedQueueLength(args: {
  top: JsonObject;
  items: LandQueueEntry[];
  now: string;
  rotationRecord: QueueRotationRecord | null;
}): number {
  const out =
    args.rotationRecord !== null
      ? applyRotationRecord({ ...args.top, items: args.items, updated: args.now }, args.rotationRecord)
      : { ...args.top, items: args.items, updated: args.now };
  return codePointLength(JSON.stringify(out, null, 1) + "\n");
}

/** The size-aware rotation plan (pure). Two pools, one pass:
 * the queue's landed `items` and the file's `throughput.landed`
 * entries are each split by the count-based plan (keep the
 * `keepMostRecentLanded` most recent in each pool); if the
 * projected live-file size is still at or above the target, the
 * size-aware step archives further entries — the oldest kept
 * entry across BOTH pools first, so each kept set stays its most
 * recent entries — until the projection lands below the target.
 * The target defaults to the trigger (the defect-9 behavior is
 * preserved for callers that do not specify one); the workflow
 * passes `LAND_QUEUE_ROTATION_TARGET_BYTES`, so a real rotation
 * archives until the file sits below the trigger by one
 * landing's growth instead of stopping at the trigger. The
 * count-based path is unchanged when it already moves enough
 * (the size-aware step does not fire). When even archiving ALL
 * landed entries in both pools cannot get below the trigger
 * (the bloat is in non-landed entries, the rotation record, or
 * the file's top level), `cannotHelp` is true — the caller
 * refuses loudly instead of writing the file back unrotated.
 * `targetMet` is false when the projection lands below the
 * trigger but not below the target: the rotation still proceeds
 * (the trigger is the refusal bar, the target is the goal) and
 * the caller names the miss. `sizeAwareExtra` counts the
 * entries the size-aware step moved beyond the count-based plan,
 * across both pools. */
export function planSizeAwareRotation(args: {
  items: LandQueueEntry[];
  top: JsonObject;
  now: string;
  historyName: string;
  readTotal: number;
  triggerBytes?: number;
  keepMostRecentLanded?: number;
  /** The file's `throughput.landed` entries (the second pool).
   * Absent when the caller has no throughput pool — the plan
   * then covers the queue items only, exactly as before. */
  throughputLanded?: ThroughputLandedEntry[];
  /** Archive until the projection lands below this size.
   * Defaults to the trigger. */
  targetBytes?: number;
}): {
  moved: LandQueueEntry[];
  kept: LandQueueEntry[];
  movedThroughput: ThroughputLandedEntry[];
  keptThroughput: ThroughputLandedEntry[];
  projectedLength: number;
  cannotHelp: boolean;
  sizeAwareExtra: number;
  targetBytes: number;
  targetMet: boolean;
} {
  const trigger = args.triggerBytes ?? LAND_QUEUE_ROTATION_THRESHOLD_BYTES;
  const target = args.targetBytes ?? trigger;
  const keep = args.keepMostRecentLanded ?? LAND_QUEUE_KEEP_RECENT_LANDED;
  const countPlan = planRotation(args.items, keep);
  const throughputPlan =
    args.throughputLanded !== undefined ? planThroughputRotation(args.throughputLanded, keep) : { moved: [] as ThroughputLandedEntry[], kept: [] as ThroughputLandedEntry[] };
  const moved: LandQueueEntry[] = [...countPlan.moved];
  const kept: LandQueueEntry[] = [...countPlan.kept];
  const movedThroughput: ThroughputLandedEntry[] = [...throughputPlan.moved];
  const keptThroughput: ThroughputLandedEntry[] = [...throughputPlan.kept];
  const hasThroughput = isPlainObject(args.top.throughput);
  const remaining = (): LandQueueEntry[] => {
    const movedSet = new Set(moved);
    return args.items.filter((e) => !movedSet.has(e));
  };
  const remainingThroughput = (): ThroughputLandedEntry[] => {
    if (args.throughputLanded === undefined) return [];
    const movedSet = new Set(movedThroughput);
    return args.throughputLanded.filter((e) => !movedSet.has(e));
  };
  const projectTop = (): JsonObject => {
    if (args.throughputLanded === undefined || !hasThroughput) return args.top;
    return {
      ...args.top,
      throughput: { ...(args.top.throughput as JsonObject), landed: remainingThroughput() },
    };
  };
  const totalMoved = (): number => moved.length + movedThroughput.length;
  const project = (): number => {
    if (totalMoved() === 0) {
      return projectedQueueLength({ top: projectTop(), items: remaining(), now: args.now, rotationRecord: null });
    }
    const record = buildRotationRecord({
      now: args.now,
      rotatedBy: "land-queue workflow",
      archivedTo: args.historyName,
      archivedIssues: [...moved.map((e) => e.issue), ...movedThroughput.map((e) => e.issue)],
      note: rotationRecordNote({
        movedCount: moved.length,
        keptCount: kept.length,
        historyName: args.historyName,
        readTotal: args.readTotal,
        movedThroughputCount: movedThroughput.length,
        keptThroughputCount: keptThroughput.length,
      }),
    });
    return projectedQueueLength({ top: projectTop(), items: remaining(), now: args.now, rotationRecord: record });
  };
  let projectedLength = project();
  let sizeAwareExtra = 0;
  // The kept sets are most-recent-first; archive from the end of
  // the older pool's kept set (the oldest kept entry across both
  // pools) so each kept set stays its most recent entries. On an
  // exact recency tie the queue entry goes first (deterministic).
  while (projectedLength >= target && (kept.length > 0 || keptThroughput.length > 0)) {
    const oldestQueue = kept.length > 0 ? kept[kept.length - 1] : undefined;
    const oldestThroughput = keptThroughput.length > 0 ? keptThroughput[keptThroughput.length - 1] : undefined;
    if (oldestQueue !== undefined && (oldestThroughput === undefined || compareLandedRecency(oldestQueue, oldestThroughput) >= 0)) {
      moved.push(kept.pop() as LandQueueEntry);
    } else {
      movedThroughput.push(keptThroughput.pop() as ThroughputLandedEntry);
    }
    sizeAwareExtra++;
    projectedLength = project();
  }
  const cannotHelp = projectedLength >= trigger;
  return {
    moved,
    kept,
    movedThroughput,
    keptThroughput,
    projectedLength,
    cannotHelp,
    sizeAwareExtra,
    targetBytes: target,
    targetMet: projectedLength < target,
  };
}

/** The mid-rotation stability check: true when the live file's
 * bytes changed between the rotation's read and its write. Pure
 * — the entry refuses on true, never overwrites blind. */
export function rotationReReadChanged(firstContent: string, secondContent: string): boolean {
  return firstContent !== secondContent;
}

/** The refusal note when the live file changed mid-rotation.
 * Pure — the wording is unit-tested; the entry refuses with it
 * and writes nothing to the live file. */
export function rotationChangedRefusalNote(historyName: string): string {
  return (
    "land-queue: queue file changed during rotation — refusing, nothing written to the live file " +
    "(history file " +
    historyName +
    " already holds the planned entries in full; re-run to retry — an entry written mid-rotation is never lost and never duplicated)"
  );
}


/** Concurrent-writer CAS verdict (Dec 22 slice 2): compare the
 * persist-time re-read against this run's initial read. Unchanged
 * passes; changed/missing/unreadable refuses named — the other
 * writer's update is never silently overwritten. Pure. */
export function checkQueueUnchangedSinceRead(args: {
  firstContent: string;
  reRead: { kind: string; content?: string; reason?: string };
}): { refuse: boolean; note: string | null } {
  if (args.reRead.kind === "missing") {
    return { refuse: true, note: "land-queue: queue file disappeared since this run read it — concurrent writer guard refusing, nothing written; re-run to retry on fresh state" };
  }
  if (args.reRead.kind !== "ok" || typeof args.reRead.content !== "string") {
    return { refuse: true, note: "land-queue: queue file unreadable at persist (" + (args.reRead.reason ?? args.reRead.kind) + ") — concurrent writer guard refusing, nothing written; re-run to retry" };
  }
  if (args.reRead.content !== args.firstContent) {
    return { refuse: true, note: "land-queue: queue file changed since this run read it (concurrent writer) — refusing, nothing written, the other writer's update is preserved; re-run to retry on fresh state" };
  }
  return { refuse: false, note: null };
}

/** Assemble the report. Pure. The verdict is "ordered" only when
 * the run wrote (or, in dry-run, planned) cleanly; "dry-run" when
 * the plan is clean and nothing was written; "failed" otherwise.
 * Every failure is named in notes. */
export function buildLandQueueReport(args: {
  queueId: string;
  verdict: LandQueueReport["verdict"];
  dryRun: boolean;
  owner: string;
  launchedBy?: string;
  cancelChecked: boolean;
  cancelled: boolean;
  queuePath: string;
  ready: string[];
  blocked: string[];
  paused: string[];
  pendingQa: string[];
  landed: string[];
  items: number;
  updated: boolean;
  transitions: string[];
  /** The overlap result this run computed (r3 speed batch item
   * 1). Absent only on a refused report — the run failed
   * before ordering, so nothing was computed. */
  overlap?: OverlapResult;
  extraNotes?: string[];
}): LandQueueReport {
  const notes: string[] = [...(args.extraNotes ?? [])];
  if (args.cancelled) {
    notes.push("run cancelled — land queue refused, nothing was written");
  }
  return {
    queueId: args.queueId,
    verdict: args.verdict,
    dryRun: args.dryRun,
    owner: args.owner,
    launchedBy: args.launchedBy,
    cancelChecked: args.cancelChecked,
    cancelled: args.cancelled,
    queuePath: args.queuePath,
    ready: args.ready,
    blocked: args.blocked,
    paused: args.paused,
    pendingQa: args.pendingQa,
    landed: args.landed,
    items: args.items,
    updated: args.updated,
    transitions: args.transitions,
    overlap: args.overlap,
    notes,
    knownLimit: LAND_QUEUE_KNOWN_LIMIT,
  };
}

// ------------------------------------------------------------------
// Trap I/O helpers (exec traps; not pure).
// ------------------------------------------------------------------

type ReadResult =
  | { kind: "ok"; total: number; printed: number; content: string }
  | { kind: "missing" }
  | { kind: "error"; reason: string };

/** Read one file through a bounded exec trap. A missing file is a
 * result, not a throw — the caller records it. A truncated read is
 * reported in the result (the caller refuses, never parses a
 * truncated file). A malformed trap response throws loudly. */
function readFileViaTrap(filePath: string, maxBytes: number): ReadResult {
  const r = exec({ cmd: "/bin/sh", args: ["-c", readFileScript(filePath, maxBytes)] });
  if (r.exitCode === 2) return { kind: "missing" };
  if (r.exitCode === 1) {
    return { kind: "error", reason: (r.stdout ?? "").trim().slice(0, 200) || "read failed (rc 1)" };
  }
  if (r.exitCode !== 0) {
    throw new Error(
      "land-queue: read trap failed unexpectedly for " +
        filePath +
        " (rc " +
        r.exitCode +
        "): " +
        ((r.stderr ?? "") + (r.stdout ?? "")).slice(0, 200),
    );
  }
  const parsed = parseReadOutput(r.stdout ?? "");
  return { kind: "ok", total: parsed.total, printed: parsed.printed, content: parsed.content };
}

/** Write one text file through chunked base64 traps + rename +
 * read-back (the dispatch pattern). Throws loudly on any failure
 * — a half-written queue must not report success. */
function writeTextFile(tmpPath: string, destPath: string, content: string): void {
  const chunks = splitHandoffChunks(content);
  for (let i = 0; i < chunks.length; i++) {
    const r = exec({ cmd: "/bin/sh", args: ["-c", chunkWriteScript(chunks[i], i, tmpPath)] });
    if (r.exitCode !== 0 || (r.stdout ?? "").trim() !== "CHUNK " + i) {
      throw new Error(
        "land-queue: write chunk " + i + " failed for " + destPath + ": " + JSON.stringify((r.stdout ?? "").slice(0, 200)),
      );
    }
  }
  const fin = exec({ cmd: "/bin/sh", args: ["-c", finalizeWriteScript(tmpPath, destPath, "json")] });
  if (fin.exitCode !== 0) {
    throw new Error("land-queue: write finalize failed for " + destPath + " (rc " + fin.exitCode + ")");
  }
  const summary = parseWriteSummary(fin.stdout ?? "");
  if (summary.path !== destPath) {
    throw new Error("land-queue: write summary names the wrong path: " + JSON.stringify(summary.path));
  }
}

/** The clock script: print one `NOW <ISO UTC>` line. Used only
 * when run.now is absent — tests pass run.now for determinism.
 * Pure — the script's shape is unit-tested. */
export function nowScript(): string {
  return "date -u +%Y-%m-%dT%H:%M:%SZ | sed 's/^/NOW /'";
}

/** Parse the clock trap's one-line output. Pure. */
export function parseNowOutput(text: string): string {
  const line = text.trim().split("\n")[0] ?? "";
  const m = /^NOW (\S+)$/.exec(line);
  if (!m) throw new Error("land-queue: clock output is not a NOW line: " + JSON.stringify(line.slice(0, 200)));
  return m[1];
}

export default function landQueue(input: LandQueueInput): LandQueueReport {
  const dryRun = input?.run?.dryRun ?? false;
  let cancelChecked = false;
  let cancelled = false;
  const refusedReport = (
    extraNotes: string[],
    queueId?: string,
  ): LandQueueReport =>
    buildLandQueueReport({
      queueId: queueId ?? (typeof input?.run?.queueId === "string" ? input.run.queueId : ""),
      verdict: "failed",
      dryRun,
      owner: typeof input?.owner === "string" ? input.owner : "",
      launchedBy: input?.launchedBy,
      cancelChecked,
      cancelled,
      queuePath: typeof input?.run?.queuePath === "string" ? input.run.queuePath : "",
      ready: [],
      blocked: [],
      paused: [],
      pendingQa: [],
      landed: [],
      items: 0,
      updated: false,
      transitions: [],
      extraNotes,
    });

  // Validate first, fail-closed. A null/absent run is refused,
  // never dereferenced (this workflow validates first, so it does
  // not have the defect).
  if (!isPlainObject(input)) return refusedReport(["land-queue: input is not an object"]);
  if (!isPlainObject((input as JsonObject).run)) {
    return refusedReport(["land-queue: input has no run object"]);
  }
  const run = (input as LandQueueInput).run;
  const validationErrors = validateLandQueueInput(input);
  if (validationErrors.length > 0) {
    return refusedReport(validationErrors, run.queueId);
  }
  const stateDir = (input as LandQueueInput).project.stateDir;

  // Cancel check first (when runId present): check-then-act before
  // any read or write. Exit 2 (no queue entry) and exit 3 (queue
  // missing/unparsable) mean the check did not complete — the run
  // refuses with cancelChecked false. A cancelled run refuses
  // with cancelChecked true + cancelled true.
  if (typeof run.runId === "string" && run.runId !== "") {
    const check = exec({ cmd: "/bin/sh", args: ["-c", cancelCheckScript(stateDir, run.runId)] });
    if (check.exitCode === 2) {
      return refusedReport(["land-queue: cancel check: no queue entry for run " + run.runId], run.queueId);
    }
    if (check.exitCode === 3) {
      return refusedReport(["land-queue: cancel check: " + (check.stdout ?? "").trim().slice(0, 200)], run.queueId);
    }
    if (check.exitCode !== 0) {
      throw new Error(
        "land-queue: cancel check failed unexpectedly (rc " +
          check.exitCode +
          "): " +
          ((check.stderr ?? "") + (check.stdout ?? "")).slice(0, 200),
      );
    }
    let status: string;
    try {
      status = parseRunStatus(check.stdout ?? "");
    } catch (e) {
      throw new Error("land-queue: cancel status is malformed: " + (e as Error).message);
    }
    cancelChecked = true;
    if (status === "cancelled") {
      cancelled = true;
      return refusedReport(["land-queue: run " + run.runId + " is cancelled — the queue exits cleanly without advancing"], run.queueId);
    }
  }

  // The clock: run.now when the caller supplies it, else the
  // trap's UTC time. `updated` and any ready_at set this run use
  // this one value.
  let now: string;
  if (typeof run.now === "string" && run.now !== "") {
    now = run.now;
  } else {
    const clock = exec({ cmd: "/bin/sh", args: ["-c", nowScript()] });
    if (clock.exitCode !== 0) {
      throw new Error("land-queue: clock trap failed (rc " + clock.exitCode + ")");
    }
    now = parseNowOutput(clock.stdout ?? "");
  }

  // Read the queue file (it must be present — a missing queue
  // file refuses the whole run before any write).
  const queueRead = readFileViaTrap(run.queuePath, LAND_QUEUE_READ_MAX_BYTES);
  if (queueRead.kind === "missing") {
    return refusedReport(["land-queue: queue file not found: " + run.queuePath], run.queueId);
  }
  if (queueRead.kind === "error") {
    return refusedReport(["land-queue: queue file unreadable: " + queueRead.reason], run.queueId);
  }
  if (queueRead.printed < queueRead.total) {
    return refusedReport(
      ["land-queue: queue file exceeds the " + LAND_QUEUE_READ_MAX_BYTES + "-byte read bound (" + queueRead.total + " bytes) — rotation needed, see BACKLOG.md"],
      run.queueId,
    );
  }
  let queueJson: unknown;
  try {
    queueJson = JSON.parse(queueRead.content) as unknown;
  } catch (e) {
    return refusedReport(["land-queue: queue file is unparsable JSON: " + (e as Error).message.slice(0, 200)], run.queueId);
  }
  const { items, errors } = validateQueueFile(queueJson);
  if (errors.length > 0) {
    return refusedReport(errors, run.queueId);
  }

  // Apply the run's updates, then order. An update naming an
  // unknown issue refuses the run before any write.
  const updates = run.updates ?? [];
  const { applied, errors: updateErrors } = applyQueueUpdates(items, updates);
  if (updateErrors.length > 0) {
    return refusedReport(updateErrors, run.queueId);
  }

  // Apply the run's additions (defect 23), then order. An
  // addition without an issue — or a duplicate issue, a missing
  // title, an unknown status — refuses the run before any write:
  // the creation path enforces what the file validation
  // enforces, so an entry without an issue can never be written.
  const additions = run.add ?? [];
  const { applied: added, errors: addErrors } = applyQueueAdditions(items, additions);
  if (addErrors.length > 0) {
    return refusedReport(addErrors, run.queueId);
  }

  // Rotation: when the file approaches the read bound, move all
  // but the most recent landed entries into a dated history file
  // (decision 4). Two pools, one pass: the queue's landed `items`
  // and the file's `throughput.landed` entries — the bloat lives
  // in `throughput.landed` when the queue holds no landed items
  // (the live file's shape: 3 paused items, 5 throughput
  // entries). The history write happens before the live
  // write; the live file is re-read immediately before it is
  // written and the run refuses when it changed — an entry
  // written mid-rotation is never lost and never duplicated.
  const rotationNotes: string[] = [];
  let rotationRecord: QueueRotationRecord | null = null;
  // A rotation this run trimmed from `throughput.landed` — the
  // persist step writes this top instead of the read top, so the
  // trimmed pool (and nothing else) changes.
  let rotatedTop: JsonObject | null = null;
  if (queueRead.total >= LAND_QUEUE_ROTATION_THRESHOLD_BYTES) {
    // Size-aware rotation (defect 9), extended to the throughput
    // pool: the count-based plan alone cannot help when the file
    // holds ≤5 landed entries whose notes carry the bloat — the
    // plan also considers the projected live-file size, and
    // refuses loudly when even archiving all landed entries in
    // both pools cannot get below the trigger. A rotation that
    // cannot help never writes the file back unrotated (the old
    // "nothing moved" note is gone). The plan archives to the
    // rotation target (trigger minus one landing's growth), not
    // to the trigger — a rotation that lands just below the
    // trigger is re-crossed by the next landing.
    const top = queueJson as JsonObject;
    // The throughput pool: the file's `throughput.landed`
    // entries, read fail-closed — a present-but-not-an-array pool
    // refuses the run (the rotation is the pool's only consumer,
    // so a file that never rotates is unaffected). An absent
    // `throughput` (or an absent `landed`) is an empty pool.
    let throughputLanded: ThroughputLandedEntry[] = [];
    if (isPlainObject(top.throughput)) {
      const landed = (top.throughput as JsonObject).landed;
      if (landed !== undefined) {
        if (!Array.isArray(landed)) {
          return refusedReport(["land-queue: queue file has a throughput.landed that is not an array — refusing, nothing written"], run.queueId);
        }
        throughputLanded = landed as ThroughputLandedEntry[];
      }
    }
    const historyName = rotationHistoryFileName(now);
    const plan = planSizeAwareRotation({
      items,
      top,
      now,
      historyName,
      readTotal: queueRead.total,
      throughputLanded,
      targetBytes: LAND_QUEUE_ROTATION_TARGET_BYTES,
    });
    if (plan.cannotHelp && !dryRun) {
      return refusedReport(
        [
          "land-queue: queue file at " +
            queueRead.total +
            " bytes cannot be rotated below the " +
            LAND_QUEUE_ROTATION_THRESHOLD_BYTES +
            "-byte trigger even after archiving all landed entries and throughput.landed entries — the bloat is in non-landed entries, the rotation record, or the file's top level — refusing, nothing written",
        ],
        run.queueId,
      );
    }
    if (plan.cannotHelp) {
      rotationNotes.push(
        "rotation cannot help: file at " +
          queueRead.total +
          " bytes cannot be rotated below the " +
          LAND_QUEUE_ROTATION_THRESHOLD_BYTES +
          "-byte trigger even after archiving all landed entries and throughput.landed entries — a real run would refuse, nothing written",
      );
    } else if (dryRun) {
      rotationNotes.push(
        "rotation would fire: " +
          plan.moved.length +
          " landed entries" +
          (plan.movedThroughput.length > 0 ? " and " + plan.movedThroughput.length + " throughput.landed entries" : "") +
          " would move to " +
          historyName +
          " (kept " +
          plan.kept.length +
          " most recent landed" +
          (plan.movedThroughput.length > 0 || plan.keptThroughput.length > 0 ? " and " + plan.keptThroughput.length + " most recent throughput.landed" : "") +
          "; projected " +
          plan.projectedLength +
          " bytes, below the " +
          LAND_QUEUE_ROTATION_THRESHOLD_BYTES +
          "-byte trigger" +
          (plan.targetMet ? " and below the " + plan.targetBytes + "-byte rotation target" : " but above the " + plan.targetBytes + "-byte rotation target") +
          (plan.sizeAwareExtra > 0
            ? "; size-aware: " + plan.sizeAwareExtra + " additional landed entries archived to get below the target"
            : "") +
          ")",
      );
    } else {
      const historyPath = rotationHistoryPath(run.queuePath, now);
      rotationRecord = buildRotationRecord({
        now,
        rotatedBy: "land-queue workflow",
        archivedTo: historyName,
        archivedIssues: [...plan.moved.map((e) => e.issue), ...plan.movedThroughput.map((e) => e.issue)],
        note: rotationRecordNote({
          movedCount: plan.moved.length,
          keptCount: plan.kept.length,
          historyName,
          readTotal: queueRead.total,
          movedThroughputCount: plan.movedThroughput.length,
          keptThroughputCount: plan.keptThroughput.length,
        }),
      });
      // The history file carries the two pools under separate
      // keys so they never mix: queue entries under `items` (the
      // long-standing format), throughput entries under
      // `throughputLanded` (their shape differs — no `status`,
      // `mergeId`/`sections`/`ok` — and they restore into
      // `throughput.landed`, not `items`). The hand rotations 17
      // and 18 archived throughput entries under `items`; the
      // mechanism's own format keeps them separate from here on.
      // The key is omitted when nothing moved from that pool.
      const historyContent =
        JSON.stringify(
          {
            items: plan.moved,
            ...(plan.movedThroughput.length > 0 ? { throughputLanded: plan.movedThroughput } : {}),
            rotation: rotationRecord,
          },
          null,
          1,
        ) + "\n";
      const workTmp = (input as LandQueueInput).project.workDir + "/tmp";
      const mkHist = exec({ cmd: "mkdir", args: ["-p", workTmp] });
      if (mkHist.exitCode !== 0) {
        throw new Error("land-queue: cannot create workDir tmp " + workTmp + " (rc " + mkHist.exitCode + ")");
      }
      writeTextFile(workTmp + "/land-queue-history.json.tmp", historyPath, historyContent);
      const reRead = readFileViaTrap(run.queuePath, LAND_QUEUE_READ_MAX_BYTES);
      if (reRead.kind === "missing") {
        return refusedReport(
          ["land-queue: queue file disappeared during rotation — refusing, nothing written to the live file"],
          run.queueId,
        );
      }
      if (reRead.kind === "error") {
        return refusedReport(
          ["land-queue: queue file unreadable during rotation: " + reRead.reason + " — refusing, nothing written to the live file"],
          run.queueId,
        );
      }
      if (rotationReReadChanged(queueRead.content, reRead.content)) {
        return refusedReport([rotationChangedRefusalNote(historyName)], run.queueId);
      }
      const movedSet = new Set(plan.moved);
      items.splice(0, items.length, ...items.filter((e) => !movedSet.has(e)));
      if (plan.movedThroughput.length > 0) {
        rotatedTop = {
          ...top,
          throughput: { ...(top.throughput as JsonObject), landed: plan.keptThroughput },
        };
      }
      rotationNotes.push(
        "rotation: " +
          plan.moved.length +
          " landed entries" +
          (plan.movedThroughput.length > 0 ? " and " + plan.movedThroughput.length + " throughput.landed entries" : "") +
          " archived to " +
          historyName +
          " (kept " +
          plan.kept.length +
          " most recent landed: " +
          plan.kept.map((e) => e.issue).join(", ") +
          (plan.movedThroughput.length > 0 || plan.keptThroughput.length > 0
            ? "; kept " + plan.keptThroughput.length + " most recent throughput.landed: " + plan.keptThroughput.map((e) => e.issue).join(", ")
            : "") +
          ")" +
          (plan.sizeAwareExtra > 0
            ? " [size-aware: " + plan.sizeAwareExtra + " additional landed entries archived to get below the target]"
            : "") +
          (!plan.targetMet ? " [target missed: projected " + plan.projectedLength + " bytes, above the " + plan.targetBytes + "-byte rotation target]" : ""),
      );
    }
  }
  const { ordered, ready, blocked, paused, pendingQa, landed, transitions } = orderQueueEntries(items, now);

  // Overlap (r3 speed batch item 1): the trigger lives here.
  // When a settled order is supplied, compute the assignment
  // from the ORDERED items — the next unstarted item after each
  // entry in Quality/merge, disjointness-checked. The
  // assignment is advisory (the report names it; the launcher
  // acts on it) and writes nothing to the queue file — the
  // next item is not an entry yet. When no settled order is
  // supplied, the trigger has nothing to read: nothing is
  // computed and nothing is guessed.
  let overlap: OverlapResult;
  const overlapNotes: string[] = [];
  if (run.settledOrder !== undefined) {
    const computed = computeOverlapAssignment({
      items: ordered,
      settledOrder: run.settledOrder,
      claimedFiles: run.claimedFiles,
      now,
    });
    overlap = { settledOrderSupplied: true, assignable: computed.assignable, refused: computed.refused };
    for (const a of computed.assignable) {
      overlapNotes.push(
        "overlap: " +
          a.nextIssue +
          " assignable for build while " +
          a.currentIssue +
          " is in Quality/merge (disjoint; tier-1 runs during the overlap — full form; copy fresh as of " +
          a.copyFreshAsOf +
          ")",
      );
    }
    for (const r of computed.refused) {
      overlapNotes.push(
        "overlap refused: " +
          r.currentIssue +
          " -> " +
          (r.nextIssue ?? "(no next item)") +
          ": " +
          r.reason,
      );
    }
  } else {
    overlap = { settledOrderSupplied: false, assignable: [], refused: [] };
    overlapNotes.push("overlap: no settled order supplied — the trigger has nothing to read (no assignment computed, nothing guessed)");
  }

  if (dryRun) {
    return buildLandQueueReport({
      queueId: run.queueId,
      verdict: "dry-run",
      dryRun: true,
      owner: (input as LandQueueInput).owner,
      launchedBy: (input as LandQueueInput).launchedBy,
      cancelChecked,
      cancelled,
      queuePath: run.queuePath,
      ready,
      blocked,
      paused,
      pendingQa,
      landed,
      items: ordered.length,
      updated: false,
      transitions,
      overlap,
      extraNotes: [
        "dry-run: " + ready.length + " ready, " + blocked.length + " blocked, " + paused.length + " paused, " + pendingQa.length + " pending_qa, " + landed.length + " landed — nothing written",
        ...(applied.length > 0 ? ["dry-run: updates planned, not applied: " + applied.join("; ")] : []),
        ...(added.length > 0 ? ["dry-run: additions planned, not applied: " + added.join("; ")] : []),
        ...rotationNotes,
        ...overlapNotes,
      ],
    });
  }

  // Persist: the top level is preserved whole, `items` replaced
  // by the ordered entries, `updated` set to now, and a rotation
  // this run recorded (`rotations` array + latest `rotation`).
  // When a rotation trimmed `throughput.landed`, the persist
  // writes the rotated top (the trimmed pool); otherwise the
  // read top. The write is chunked base64 + rename + read-back
  // (the dispatch pattern).
  const top = rotatedTop ?? (queueJson as JsonObject);
  const out =
    rotationRecord !== null
      ? applyRotationRecord({ ...top, items: ordered, updated: now }, rotationRecord)
      : { ...top, items: ordered, updated: now };
  // Concurrent-writer CAS (Dec 22 slice 2): re-read immediately
  // before persist; a change since this run's read refuses named
  // and writes nothing — never overwrite a concurrent update.
  const casReRead = readFileViaTrap(run.queuePath, LAND_QUEUE_READ_MAX_BYTES);
  const cas = checkQueueUnchangedSinceRead({
    firstContent: queueRead.content,
    reRead: casReRead.kind === "ok"
      ? { kind: "ok", content: casReRead.content }
      : casReRead.kind === "missing"
        ? { kind: "missing" }
        : { kind: "error", reason: casReRead.reason },
  });
  if (cas.refuse) {
    return refusedReport([cas.note ?? "land-queue: concurrent writer guard refusing, nothing written"], run.queueId);
  }
  const tmpPath = (input as LandQueueInput).project.workDir + "/tmp/land-queue.json.tmp";
  const mk = exec({ cmd: "mkdir", args: ["-p", (input as LandQueueInput).project.workDir + "/tmp"] });
  if (mk.exitCode !== 0) {
    throw new Error("land-queue: cannot create workDir tmp " + (input as LandQueueInput).project.workDir + "/tmp (rc " + mk.exitCode + ")");
  }
  writeTextFile(tmpPath, run.queuePath, JSON.stringify(out, null, 1) + "\n");

  return buildLandQueueReport({
    queueId: run.queueId,
    verdict: "ordered",
    dryRun: false,
    owner: (input as LandQueueInput).owner,
    launchedBy: (input as LandQueueInput).launchedBy,
    cancelChecked,
    cancelled,
    queuePath: run.queuePath,
    ready,
    blocked,
    paused,
    pendingQa,
    landed,
    items: ordered.length,
    updated: true,
    transitions,
    overlap,
    extraNotes: [...(applied.length > 0 ? ["updates applied: " + applied.join("; ")] : []), ...(added.length > 0 ? ["additions applied: " + added.join("; ")] : []), ...rotationNotes, ...overlapNotes],
  });
}
