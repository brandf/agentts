// merge — encode the worker-per-copy merge as a workflow (BRA-159).
//
// After the BRA-156 pilot the merge (apply a worker's diff from its copy
// to main, resolve conflicts, run tier 1) is still manual — the commit
// stage is hand-executed. This workflow encodes it. It complements
// BRA-158 (verify-fix): verification runs on the copy before the merge,
// this workflow performs the merge itself and proves the merged tree
// with a fresh tier-1 run.
//
// What the manual merge does (the spec, from the fleet-ops skill):
//
// 1. Diff copy vs live = exactly the claimed files. A live-only file
//    added after the copy was made stays; a merge must never delete it.
// 2. Copy the changed files to live; confirm the post-merge diff is
//    empty (or exactly the intended delta).
// 3. Never merge while a tier-1 runs against the live tree.
// 4. Live tier-1 with a fresh --resume-dir by default; independently
//    count via parseSectionOutput over the raw section logs and
//    compare with the driver's PASS line (an unverified
//    resume-skipped run proves nothing). A re-drive of a killed
//    merge may carry the resume dir forward instead (input
//    carryForwardResume): the journal is validated pre-apply (every
//    resumed section needs its progress.jsonl row + .done marker),
//    the resumed count is report data (`resumedSections`), and a
//    clean verified resumed run merges like a fresh one. The delta
//    vs the previous baseline is exactly the new section's checks.
// 5. Baselines byte-identical; never re-baseline without a human
//    decision. host.ts conflicts need resolution at merge time.
//
// The workflow's steps (exec traps, direct adapter):
//
// 0. Refuse loudly, writing nothing, when a tier-1 driver is in
//    flight (a run.sh process running against the live tree — the
//    refusal names the driver pid), when a real merge would submit
//    against a stale or corrupt per-section baseline record in live
//    (the stale-state guard, decision 10 — the refusal names the
//    baseline age), when a real
//    (non-dry-run) merge carries no Landing authorization or a malformed
//    one (the authorization guard — landings go through Landing first),
//    when the copy-time manifest is missing or unparsable, when the
//    diff is not confined to the claimed files, when any file
//    conflicts, or when the baselines file differs, or when the
//    resume dir is not fresh and the run did not ask to carry it
//    forward (carryForwardResume).
// 1. Compute the three-way diff IN SHELL (sparseDiffScript): the
//    manifest is read from disk and both trees are hashed inside one
//    python process, and only the SPARSE diff crosses the trap
//    boundary — the files whose base/copy/live hashes are not all
//    equal, plus the manifest's copiedAt. A full manifest (~162KB
//    for the real tree) or a full hash listing would crash the C
//    host: exec-trap stdout caps at ~60KB (Quality probe: 59,561 B
//    passes, 64,111 B crashes). Classify every claimed file
//    three-way against the manifest base (see classifyMergeFile),
//    plan the apply, then apply it (cp/rm), then re-diff in-shell
//    and verify the post-merge diff is empty except live-only files
//    and live modifications/deletions the copy never touched.
// 2. Typecheck the merged tree (bun x tsc --noEmit), its output
//    redirected to a file in workDir with only the first 4000 bytes
//    returned — the same trap-stdout cap.
// 3. Run tier 1 with a fresh --resume-dir (or the carried-forward
//    dir on a re-drive — see point 4), its output redirected to
//    a file with only the PASS summary line returned, and grep the
//    on-disk section logs for the OK count and the ^PASS count — from
//    the logs, never from the runner's summary line (the driver's
//    printed PASS line is parsed separately and compared against the
//    independent counts; a mismatch fails the verdict). Compare
//    against the pre-merge baseline and explain any delta.
// 4. Produce a merge report. The verdict is evidence, NOT acceptance:
//    Meroki reviews the report and closes. (Workers never close — that
//    rule extends to this workflow. It applies the diff — that is its
//    job — but it never decides acceptance.)
//
// Design decisions:
//
// 1. The base is a manifest, recorded at copy time by
//    scripts/record-copy-manifest.sh (one sha256 per file, same
//    exclusion set the workflow's diff uses). Without a base the
//    workflow could not tell a live-tree change since the copy was
//    made from a copy change, and copying blind would clobber live
//    work. A copy that changed after its manifest was recorded is
//    still handled: the manifest is the base, the copy is hashed
//    fresh, so post-manifest copy edits read as copy changes. The
//    manifest is read in-shell by the sparse-diff script, never
//    catted through a trap (design decision 7).
// 2. Confinement is computed on the COPY's changes vs the base (files
//    the copy changed), not on copy-vs-live differences. A file live
//    changed after the copy (or added live-only) is not the copy's
//    change, so it is never a confinement extra — it is classified
//    live-only and preserved. The same rule as verify-fix's
//    checkDiffConfinement, applied to the right change set.
// 3. Classify everything first, then apply. A conflict anywhere
//    aborts the whole apply before any file is written.
// 4. Counts come from the logs, never from a summary — the same rule
//    as verify-fix, reusing its exported parsers and its aggregation
//    script (tier1AggregationScript), so there is one counting rule
//    and one aggregation rule in the repo.
// 5. The workflow never reads process.env — every path it needs
//    arrives in the input. The tier-1 step passes DQUICKTS and TMPDIR
//    to run.sh with an `env` prefix (the exec trap has no env
//    override), because run.sh's sections build a C host internally
//    (the Makefile's default vendor dir is absent) and use mktemp
//    under TMPDIR (/tmp is a 512M tmpfs).
// 6. The tier-1-in-flight guard sees run.sh processes running
//    against the live tree: a matching pid refuses the merge only
//    when its cwd is inside liveRoot or its command line mentions
//    liveRoot. A run.sh elsewhere (the suite runner driving this
//    workflow's own test against scratch trees, an unrelated
//    run.sh) must not refuse the merge — the unscoped guard did
//    exactly that and the bra159 section could never pass under
//    tier 1. A suite driven without run.sh in its command line
//    would not be seen — recorded as a known limit, not papered
//    over.
// 7. Trap-stdout budget: exec-trap stdout caps at ~60KB (Quality probe:
//    59,561 B passes, 64,111 B crashes — the manifest cat died
//    deterministically at trap-2 on the real tree). Every exec
//    trap's stdout is therefore bounded IN SHELL, never by slicing
//    after the trap returns (too late — the host is already dead):
//    the guard returns only an exit code; the sparse-diff script
//    returns only the sparse JSON (target < 5KB for the real tree);
//    the apply echoes one APPLIED line per planned file (bounded by
//    the claim list — a merge with thousands of claimed files would
//    approach the cap, a stated bound, not a tested one); the
//    typecheck returns only the first 4000 bytes of its output; the
//    tier-1 run returns only its PASS summary line; the log
//    aggregation returns one line per section log (~1KB for 47
//    sections). No trap returns a full listing, a full manifest, a
//    full tsc log, or a full suite log.
// 8. The merge report carries the Landing authorization in its schema
//    (MergeAuthorization on the input, authorization on the report,
//    carried verbatim, null when absent) so the record itself proves
//    the landing went through Landing first. The fallback and loop
//    landings wrote the field post-hoc from the driver; this build
//    makes it structural, and the landing driver passes the
//    authorization as workflow input instead of writing the field
//    post-hoc. A real merge without an authorization refuses before
//    the diff step (brief decision 1) — a dry-run without one is
//    fine, because Landing needs the dry-run plan to verify before
//    authorizing, and requiring one there would be circular.
//    Validation is light (brief decision 2): authorizer and
//    authorizedAt must be non-empty strings; channel,
//    verificationSummary, and expectedNewBaseline must be strings
//    (empty allowed — a terse authorization is still an
//    authorization); note, when present, must be a string. A
//    malformed authorization is refused loudly at the same guard.
// 9. Tier-1 resume (merge tier-1 resume fix): a re-drive of a killed
//    merge carries the resume dir AND the copy forward (input
//    carryForwardResume; the driver reads the killed run from the
//    previous probe dir's merge-state queue.json + its
//    input-<runId>.json and passes the same copyRoot + resumeDir).
//    The journal is validated pre-apply — a resumed section counts
//    only when its progress.jsonl row + .done marker both exist —
//    and the count is report data (`resumedSections`), never a note,
//    so a clean verified resumed run merges. The verdict rule (any
//    note → "failed") is untouched; an unverified resume (sections
//    skipped via resume, nothing verified) still fails exactly as
//    before. Reconciliation is resumed + fresh == total, checked
//    three ways: the summary line (driven chunks + reused chunks),
//    the log aggregation (markers), and the journal (section rows
//    before vs after the run). A missing/corrupt carried-forward
//    journal, or a run.sh fingerprint refusal, falls back to a fresh
//    tier-1, recorded as fresh in `resumeFallback` — data, never a
//    note. A run that did not ask to carry a resume forward refuses
//    a non-fresh resume dir loudly before anything is written.
//    run.sh itself is untouched: its resume mechanism is proven and
//    the workflow only chooses which dir to pass. The verify-fix
//    parallel (its note rule + flip) is out of scope.
//    Replay-robustness (fix round): the engine may re-execute the
//    workflow after the tier-1 has grown the journal, so the
//    pre-check count and the first invocation's summary are pinned
//    durably at the resume dir's top level — `resume-pre.json`
//    (the pre-run journal count) and `resume-tier1-summary.json`
//    (the first completed invocation's summary counts + PASS line)
//    — each with the journal lineage (the first `lines` lines of
//    progress.jsonl, verified by sha256; progress.jsonl is
//    append-only) and the run key (mergeId + workDir): a replay of
//    the same run reuses the pin, while a NEW drive against the
//    same resume dir derives fresh from the grown journal (its
//    journal has legitimately accumulated since the last drive).
//    A stale pin (a different journal or a different run) is
//    overwritten; a torn pin is treated as absent. run.sh never
//    reads these files (it only writes `fingerprint` at the top
//    level), so they cannot confuse its resume or the journal
//    validation.
//    No date parsing — the field is a record, not a clock. The
//    guard's refusal records authorization null in its report:
//    there is no valid authorization of record, and carrying a
//    malformed object verbatim would violate the report's type and
//    misrepresent it as the authorization the merge ran under (the
//    brief's "every call site passes input.authorization ?? null"
//    is read as the validated authorization, null when absent or
//    refused — the one place the literal wording does not hold).
//    No other behavior changes (brief decision 3).
// 10. Stale-state guard (slice 7): a real merge that will run
//    tier-1 refuses before the diff step when live's per-section
//    baseline record is corrupt (present but unparseable, wrong
//    shape, or an unparseable/far-future updatedAt — named, never
//    crashed on, never silently treated as the bootstrap no-record
//    path) or stale (updatedAt older than
//    STALE_BASELINE_MAX_AGE_MS, 48h — one missed daily full tier-1
//    plus slack; the refusal names the baseline age, updatedAt,
//    and the run that wrote it). A missing record still passes:
//    bootstrap is legitimate and step 10b writes the record from
//    this merge's own tier-1. Staleness has a named escape —
//    input.staleBaselineOptOutReason, a non-empty reason recorded
//    on the report as data (staleBaselineOptOut), never a note —
//    because the first landing after a pause is the run that
//    refreshes the record, and refusing it outright would deadlock
//    the record stale forever. Corruption has no escape: the
//    record must be inspected/repaired in live first. The guard
//    does not fire on dry-run (a plan is not a submit; baseline age
//    is live state that moves between plan and landing) or when
//    runTier1 is false (no comparison, no record write). The
//    record is probed in-shell (baselineRecordProbeScript): only
//    present/updatedAt/runId/section-count cross the trap
//    boundary, never the whole record. The tier-1-in-flight guard
//    likewise names what it saw: the guard script echoes each
//    matching driver pid and the refusal note + report field
//    (tier1DriverPids) carry them — a dead prior driver matches
//    nothing and a live non-driver pid (reuse) is not a run.sh
//    against live, so neither refuses.
//
// 11. Main-breakage freeze guard (Dec 22 slice 1): when the input
//    carries freezeStateDir, a real merge probes
//    <freezeStateDir>/land-queue-frozen.json before the diff step.
//    An open incident refuses every merge naming the incident —
//    except the fix merge for that same incident
//    (mainBreakageIncidentId matching the marker), which is exempt
//    and recorded as data, never a note, so the freeze cannot
//    deadlock its own repair. A corrupt marker refuses all merges
//    named (its incident is unprovable, so no exemption can bind).
//    Dry-run plans pass (planning writes nothing). Absent
//    freezeStateDir = no probe (scratch runs); the builder carries
//    both fields from config so real submits declare them.
//
// Known v0 limits, carried verbatim in every report:
//
// - A partial apply IS rolled back (r2.1 slice 2): the apply
//   snapshots every planned file's prior live state first, and a
//   mid-apply or post-apply-verification failure restores it and
//   verifies the restore by hash. Completed evidence that fails
//   (typecheck failure, named failed tier-1 sections, unexplained
//   baseline) also rolls back (slice 13), guarded against live
//   moving during the evidence run. Incomplete evidence (a killed
//   tier-1 with no named failed section) does NOT roll back — the
//   merged tree stays so the resume re-drive can finish the
//   evidence on the same tree.
// - The tier-1 guard sees only run.sh processes running against
//   the live tree (cwd inside liveRoot, or liveRoot in the command
//   line).
// - A false pass — a test that passes for the wrong reason — is NOT
//   diagnosed by this workflow (same limit as BRA-126/verify-fix).
//
// Environment: the leaf execs inherit the CLI process's env, so the
// driver must export TMPDIR (scratch under /home — /tmp is a 512M
// tmpfs) before invoking the workflow when it runs tier 1; the
// workflow itself creates workDir/tmp and passes it to run.sh.

import { exec } from "../../src/agentts";
import {
  parseTierSummaryLine,
  parseTier1Aggregation,
  checkDiffConfinement,
  compareBaseline,
  compareSectionBaseline,
  tier1AggregationScript,
  type SuiteResult,
  type BaselineResult,
  type ConfinementResult,
  type TypecheckResult,
  type SuiteBaseline,
  type ExpectedAddition,
  type ExpectedSectionAddition,
} from "./verify-fix";

/** The baselines file is never merged from a copy. */
export const MERGE_BASELINES_PATH = "apps/agentts/bench/baselines.json";
/** The per-section tier-1 baseline record is never merged from a
 * copy either (BRA-155): the merge workflow reads it from live and
 * writes it into live after a successful tier-1. */
export const TIER1_SECTION_BASELINES_PATH = "apps/agentts/bench/tier1-section-baselines.json";
/** The recently-failed tier-1 sections record (two-phase tier-1,
 * D3(c)): the merge workflow writes it into live after every merge
 * tier-1, and the next merge's Phase 1 computation reads it. Lives
 * in live only (never in a copy, never merged) — like the
 * per-section baseline record, a copy that carried one would trip
 * the baselines-refusal logic as an unclaimed new file, so it
 * materializes in live on the first post-tier-1 write. */
export const RECENT_FAILURES_PATH = "apps/agentts/bench/recent-failures.json";

/** The per-section tier-1 baseline record (BRA-155). Lives in live
 * only (never in a copy, never merged). One entry per tier-1 section
 * that has run: the ok count from the last passing tier-1 that ran
 * it, with the run that produced it. */
export interface Tier1SectionBaselineRecord {
  version: 1;
  label: string;
  updatedAt: string;
  runId: string;
  sections: Record<string, { ok: number; updatedAt: string; runId: string }>;
}

/** Parse a per-section baseline record from its JSON text. Returns
 * null when the text is missing, unparseable, or the wrong shape
 * (the caller treats that as "no record" and skips the per-section
 * comparison). Pure — unit-tested directly. */
export function parseSectionBaselineRecord(text: string): Tier1SectionBaselineRecord | null {
  try {
    const r = JSON.parse(text) as Partial<Tier1SectionBaselineRecord>;
    if (r.version !== 1 || typeof r.sections !== "object" || r.sections === null) return null;
    for (const [slug, entry] of Object.entries(r.sections)) {
      if (typeof slug !== "string" || !slug) return null;
      if (typeof entry !== "object" || entry === null || typeof entry.ok !== "number") return null;
    }
    return {
      version: 1,
      label: typeof r.label === "string" ? r.label : "live tier-1 per-section baseline",
      updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : "",
      runId: typeof r.runId === "string" ? r.runId : "",
      sections: r.sections as Tier1SectionBaselineRecord["sections"],
    };
  } catch {
    return null;
  }
}

/** Merge measured per-section ok counts into a baseline record
 * (BRA-155): the sections that ran get their new ok counts (with
 * this run's id and timestamp); sections that did not run keep
 * their old entries. A null existing record starts a fresh one.
 * Pure — unit-tested directly. */
export function mergeSectionBaselineRecord(
  existing: Tier1SectionBaselineRecord | null,
  measured: { slug: string; ok: number }[],
  runId: string,
  updatedAt: string,
): Tier1SectionBaselineRecord {
  const sections: Tier1SectionBaselineRecord["sections"] = { ...(existing?.sections ?? {}) };
  for (const m of measured) {
    sections[m.slug] = { ok: m.ok, updatedAt, runId };
  }
  return {
    version: 1,
    label: "live tier-1 per-section baseline",
    updatedAt,
    runId,
    sections,
  };
}

/** The recently-failed tier-1 sections record (two-phase tier-1,
 * D3(c)). Lives in live only (never in a copy, never merged). One
 * entry per tier-1 section that failed in a merge tier-1, with the
 * run that failed it — the next merge's Phase 1 computation
 * (scripts/phase1-sections.ts) reads the entries inside the
 * 7-day window. */
export interface RecentFailuresRecord {
  version: 1;
  updatedAt: string;
  runId: string;
  failures: Record<string, { failedAt: string; runId: string }>;
}

/** Parse a recently-failed record from its JSON text. Returns null
 * when the text is missing, unparseable, or the wrong shape (the
 * caller treats that as "no record" and starts fresh). Pure —
 * unit-tested directly. */
export function parseRecentFailuresRecord(text: string): RecentFailuresRecord | null {
  try {
    const r = JSON.parse(text) as Partial<RecentFailuresRecord>;
    if (r.version !== 1 || typeof r.failures !== "object" || r.failures === null) return null;
    for (const [slug, entry] of Object.entries(r.failures)) {
      if (typeof slug !== "string" || !slug) return null;
      if (typeof entry !== "object" || entry === null || typeof entry.failedAt !== "string") return null;
    }
    return {
      version: 1,
      updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : "",
      runId: typeof r.runId === "string" ? r.runId : "",
      failures: r.failures as RecentFailuresRecord["failures"],
    };
  } catch {
    return null;
  }
}

/** Merge failed slugs into a recently-failed record: the slugs that
 * failed in this run get fresh entries (this run's id and
 * timestamp); slugs that failed earlier keep their old entries
 * (their failedAt ages out of the 7-day window on its own). A null
 * existing record starts a fresh one. Pure — unit-tested
 * directly. */
export function mergeRecentFailuresRecord(
  existing: RecentFailuresRecord | null,
  failedSlugs: string[],
  runId: string,
  failedAt: string,
): RecentFailuresRecord {
  const failures: RecentFailuresRecord["failures"] = { ...(existing?.failures ?? {}) };
  for (const slug of failedSlugs) {
    failures[slug] = { failedAt, runId };
  }
  return { version: 1, updatedAt: failedAt, runId, failures };
}

/** The atomic-write script for the recently-failed record: write
 * the given record JSON to a temp file next to the record, then
 * rename it over the record. Prints "updated" on success. Pure —
 * the script's shape is unit-tested. Mirrors
 * writeSectionBaselineRecordScript exactly (same temp+rename). */
export function writeRecentFailuresRecordScript(args: {
  recordPath: string;
  recordJson: string;
}): string {
  return [
    "RECORD=" + shellQuote(args.recordPath),
    "TMP=\"$RECORD.tmp.$$\"",
    "printf '%s' " + shellQuote(args.recordJson) + " > \"$TMP\" || exit 1",
    "mv \"$TMP\" \"$RECORD\" || exit 1",
    "echo updated",
  ].join("\n");
}

/** Parse report-tier1.json's phase fields (two-phase tier-1, D5):
 * `phase` and `phase2.status`. Returns null when the text is
 * missing, unparseable, or the wrong shape — the caller treats
 * that as "no phase information" (an old-format report, or a run
 * that never wrote one) and leaves the suite's phase fields
 * absent. Pure — unit-tested directly. */
export function parseTier1PhaseReport(text: string): {
  phase: "stopped-phase1" | "complete";
  phase2Status: "not-started" | "complete";
} | null {
  try {
    const r = JSON.parse(text) as { phase?: unknown; phase2?: { status?: unknown } };
    if (r.phase !== "stopped-phase1" && r.phase !== "complete") return null;
    const status = r.phase2?.status;
    if (status !== "not-started" && status !== "complete") return null;
    return { phase: r.phase, phase2Status: status };
  } catch {
    return null;
  }
}

/** The atomic-write script for the per-section baseline record
 * (BRA-155): write the given record JSON to a temp file next to the
 * record, then rename it over the record. Prints "updated" on
 * success. Pure — the script's shape is unit-tested. */
export function writeSectionBaselineRecordScript(args: {
  recordPath: string;
  recordJson: string;
}): string {
  return [
    "RECORD=" + shellQuote(args.recordPath),
    "TMP=\"$RECORD.tmp.$$\"",
    "printf '%s' " + shellQuote(args.recordJson) + " > \"$TMP\" || exit 1",
    "mv \"$TMP\" \"$RECORD\" || exit 1",
    "echo updated",
  ].join("\n");
}

/** Step 10b gate (defect 24): the per-section record is written
 * only when the tier-1 passed AND the baseline comparison is
 * explained. A failed comparison writes nothing, so its growth is
 * not laundered into the record — a re-drive of the same change
 * still measures the delta and still requires the declaration. A
 * skipped comparison is explained by construction
 * (uncomparedBaseline returns explained: true), so the bootstrap
 * path — no baseline given, or a wholly absent record — still
 * writes. An incomplete record no longer skips the comparison
 * (sectionBaselineComparison compares the covered subset), so a
 * covered regression under an incomplete record blocks the write
 * like any other failed comparison. Called after a tier-1 ran; a failed tier-1 writes
 * nothing (its counts would hide the regression). Pure —
 * unit-tested directly. */
export function shouldWriteSectionBaselineRecord(args: {
  allPassed: boolean;
  explained: boolean;
}): boolean {
  return args.allPassed && args.explained;
}

/** Stale-state guard limit (slice 7, header decision 10): a real
 * merge refuses to submit against a per-section baseline record
 * older than this. 48h = one missed daily full tier-1 plus slack;
 * past it the counts no longer describe live. */
export const STALE_BASELINE_MAX_AGE_MS = 48 * 60 * 60 * 1000;

/** What the in-shell probe saw of live's baseline record: presence,
 * and when present and well-formed, its updatedAt/runId/section
 * count. A present-but-corrupt record carries corruptReason — it is
 * named and refused, never crashed on and never read as absent. */
export interface BaselineRecordProbe {
  present: boolean;
  corruptReason?: string;
  updatedAt?: string;
  runId?: string;
  sections?: number;
}

/** The baseline-record probe script: one python process reads the
 * record in-shell and prints ONE bounded JSON line (present /
 * corruptReason / updatedAt / runId / section count) — the whole
 * record never crosses the trap boundary (design decision 7).
 * Always exits 0 with a JSON line; every failure mode is data.
 * Pure — the script's shape is unit-tested; §D drives it end to
 * end through the workflow. */
export function baselineRecordProbeScript(recordPath: string): string {
  const py = [
    "import json, os, sys",
    "path = sys.argv[1]",
    "def out(obj):",
    "    print(json.dumps(obj, sort_keys=True))",
    "if not os.path.exists(path):",
    "    out({\"present\": False})",
    "    raise SystemExit(0)",
    "try:",
    "    with open(path) as f:",
    "        rec = json.load(f)",
    "except Exception as e:",
    "    out({\"present\": True, \"corruptReason\": \"not valid JSON: \" + str(e)[:160]})",
    "    raise SystemExit(0)",
    "if not isinstance(rec, dict) or rec.get(\"version\") != 1 or not isinstance(rec.get(\"sections\"), dict):",
    "    out({\"present\": True, \"corruptReason\": \"wrong shape: needs version 1 and a sections object\"})",
    "    raise SystemExit(0)",
    "for slug, entry in rec[\"sections\"].items():",
    "    if not slug or not isinstance(entry, dict) or not isinstance(entry.get(\"ok\"), (int, float)) or isinstance(entry.get(\"ok\"), bool):",
    "        out({\"present\": True, \"corruptReason\": \"section \" + json.dumps(slug) + \" has no numeric ok count\"})",
    "        raise SystemExit(0)",
    "out({\"present\": True, \"updatedAt\": rec.get(\"updatedAt\") if isinstance(rec.get(\"updatedAt\"), str) else \"\", \"runId\": rec.get(\"runId\") if isinstance(rec.get(\"runId\"), str) else \"\", \"sections\": len(rec[\"sections\"])})",
  ];
  return (
    "python3 - " +
    shellQuote(recordPath) +
    " <<'MERGE_BASELINE_PROBE_PY'\n" +
    py.join("\n") +
    "\nMERGE_BASELINE_PROBE_PY"
  );
}

/** Parse the probe script's one JSON line. Hostile-safe: any
 * malformation becomes a corruptReason naming it — the guard
 * refuses on corrupt state, it never throws on it. Pure. */
export function parseBaselineRecordProbe(text: string): BaselineRecordProbe {
  let parsed: unknown;
  try {
    parsed = JSON.parse((text ?? "").trim());
  } catch {
    return { present: true, corruptReason: "baseline record probe output is not JSON: " + JSON.stringify((text ?? "").slice(0, 120)) };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { present: true, corruptReason: "baseline record probe output is not an object" };
  }
  const p = parsed as Record<string, unknown>;
  if (p.present === false) return { present: false };
  if (p.present !== true) {
    return { present: true, corruptReason: "baseline record probe output carries no present flag" };
  }
  if (typeof p.corruptReason === "string" && p.corruptReason !== "") {
    return { present: true, corruptReason: p.corruptReason.slice(0, 300) };
  }
  if (typeof p.updatedAt !== "string" || typeof p.runId !== "string" || typeof p.sections !== "number") {
    return { present: true, corruptReason: "baseline record probe output is missing updatedAt/runId/sections" };
  }
  return { present: true, updatedAt: p.updatedAt, runId: p.runId, sections: p.sections };
}

/** Plain-words age for a refusal note: minutes under an hour,
 * hours under the 48h limit, days past it. Pure. */
export function formatBaselineAge(ageMs: number): string {
  const abs = Math.abs(ageMs);
  const suffix = ageMs < 0 ? " in the future" : "";
  if (abs < 60 * 60 * 1000) return Math.round(abs / 60000) + " minutes" + suffix;
  if (abs < STALE_BASELINE_MAX_AGE_MS) return (abs / 3600000).toFixed(1) + " hours" + suffix;
  return (abs / 86400000).toFixed(1) + " days" + suffix;
}

/** The stale-state guard's verdict: refuse (with the named note),
 * or pass — recording the opt-out reason when staleness was
 * explicitly accepted. ageMs is null when no record exists. */
export interface StaleBaselineVerdict {
  refuse: boolean;
  note: string | null;
  ageMs: number | null;
  optOutUsed: string | null;
}

/** Decide whether a submit may proceed against the probed baseline
 * record (header decision 10). Missing record passes (bootstrap);
 * corrupt refuses with no escape; stale refuses unless a non-empty
 * opt-out reason names why landing against it is safe. A small
 * future skew passes (clock drift); a far-future updatedAt is
 * corrupt state and refuses. Never throws. Pure — unit-tested
 * directly. */
export function checkStaleBaseline(args: {
  probe: BaselineRecordProbe;
  nowMs: number;
  maxAgeMs?: number;
  optOutReason?: string;
}): StaleBaselineVerdict {
  const maxAgeMs = args.maxAgeMs ?? STALE_BASELINE_MAX_AGE_MS;
  const probe = args.probe;
  if (!probe || probe.present !== true) {
    return { refuse: false, note: null, ageMs: null, optOutUsed: null };
  }
  if (typeof probe.corruptReason === "string" && probe.corruptReason !== "") {
    return {
      refuse: true,
      ageMs: null,
      optOutUsed: null,
      note:
        "corrupt baseline record — merge refused, nothing was written: live's per-section baseline record (" +
        TIER1_SECTION_BASELINES_PATH + ") is present but corrupt (" + probe.corruptReason +
        "); a corrupt record is never read as absent and never overwritten blind — inspect/repair it in live, then resubmit",
    };
  }
  const updatedMs = typeof probe.updatedAt === "string" && probe.updatedAt !== "" ? Date.parse(probe.updatedAt) : NaN;
  if (!Number.isFinite(updatedMs)) {
    return {
      refuse: true,
      ageMs: null,
      optOutUsed: null,
      note:
        "corrupt baseline record — merge refused, nothing was written: live's per-section baseline record (" +
        TIER1_SECTION_BASELINES_PATH + ") carries no parseable updatedAt (got " +
        JSON.stringify(probe.updatedAt ?? null) +
        "), so its age is unprovable — inspect/repair it in live, then resubmit",
    };
  }
  const ageMs = args.nowMs - updatedMs;
  if (ageMs < -maxAgeMs) {
    return {
      refuse: true,
      ageMs,
      optOutUsed: null,
      note:
        "corrupt baseline record — merge refused, nothing was written: live's per-section baseline record (" +
        TIER1_SECTION_BASELINES_PATH + ") claims updatedAt " + probe.updatedAt + ", " +
        formatBaselineAge(ageMs) + " — the clock or the record is wrong, and a future-dated baseline would mask staleness; inspect/repair it in live, then resubmit",
    };
  }
  if (ageMs > maxAgeMs) {
    const optOut = typeof args.optOutReason === "string" && args.optOutReason.trim() !== "" ? args.optOutReason : null;
    if (optOut !== null) return { refuse: false, note: null, ageMs, optOutUsed: optOut };
    return {
      refuse: true,
      ageMs,
      optOutUsed: null,
      note:
        "stale baseline — merge refused, nothing was written: live's per-section baseline record (" +
        TIER1_SECTION_BASELINES_PATH + ") was last updated " + probe.updatedAt +
        (probe.runId ? " by " + probe.runId : "") + ", " + formatBaselineAge(ageMs) +
        " old, past the " + Math.round(maxAgeMs / 3600000) +
        "h limit — the comparison would run against counts that no longer describe live. Remedy: refresh the record with the daily full tier-1, or resubmit with staleBaselineOptOutReason naming why landing against this baseline is safe",
    };
  }
  return { refuse: false, note: null, ageMs, optOutUsed: null };
}

/** Parse the tier-1 guard script's stdout: one driver pid per line.
 * Hostile-safe — non-numeric lines, duplicates, and non-positive
 * pids are dropped, the list is capped; never throws. Pure. */
export function parseTier1GuardOutput(text: string): number[] {
  const pids: number[] = [];
  for (const line of (text ?? "").split("\n")) {
    const t = line.trim();
    if (!/^\d+$/.test(t)) continue;
    const pid = Number(t);
    if (!Number.isSafeInteger(pid) || pid <= 0 || pids.includes(pid)) continue;
    pids.push(pid);
    if (pids.length >= 8) break;
  }
  return pids;
}


/** Freeze marker filename (main-breakage workflow writes it). */
export const MAIN_BREAKAGE_FREEZE_MARKER = "land-queue-frozen.json";

export interface FreezeMarkerProbe {
  present: boolean;
  corruptReason?: string;
  incidentId?: string;
  frozenAt?: string;
}

/** Probe script: one bounded JSON line, always exit 0, failures are data. Pure. */
export function freezeMarkerProbeScript(stateDir: string): string {
  const marker = stateDir.replace(/\/+$/, "") + "/" + MAIN_BREAKAGE_FREEZE_MARKER;
  const py = [
    "import json, os, sys",
    "path = sys.argv[1]",
    "def out(obj):",
    "    print(json.dumps(obj, sort_keys=True))",
    "if not os.path.exists(path):",
    "    out({\"present\": False})",
    "    raise SystemExit(0)",
    "try:",
    "    with open(path) as f:",
    "        m = json.load(f)",
    "except Exception as e:",
    "    out({\"present\": True, \"corruptReason\": \"not valid JSON: \" + str(e)[:160]})",
    "    raise SystemExit(0)",
    "if not isinstance(m, dict) or not isinstance(m.get(\"incidentId\"), str) or not m.get(\"incidentId\").strip():",
    "    out({\"present\": True, \"corruptReason\": \"wrong shape: needs a non-empty incidentId string\"})",
    "    raise SystemExit(0)",
    "out({\"present\": True, \"incidentId\": m[\"incidentId\"][:200], \"frozenAt\": m.get(\"frozenAt\") if isinstance(m.get(\"frozenAt\"), str) else \"\"})",
  ];
  return "python3 - " + shellQuote(marker) + " <<'MERGE_FREEZE_PROBE_PY'\n" + py.join("\n") + "\nMERGE_FREEZE_PROBE_PY";
}

/** Hostile-safe parse: malformation = corruptReason, never throws. Pure. */
export function parseFreezeMarkerProbe(text: string): FreezeMarkerProbe {
  let parsed: unknown;
  try { parsed = JSON.parse((text ?? "").trim()); } catch {
    return { present: true, corruptReason: "freeze marker probe output is not JSON: " + JSON.stringify((text ?? "").slice(0, 120)) };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { present: true, corruptReason: "freeze marker probe output is not an object" };
  }
  const p = parsed as Record<string, unknown>;
  if (p.present === false) return { present: false };
  if (p.present !== true) return { present: true, corruptReason: "freeze marker probe output carries no present flag" };
  if (typeof p.corruptReason === "string" && p.corruptReason !== "") {
    return { present: true, corruptReason: p.corruptReason.slice(0, 300) };
  }
  if (typeof p.incidentId !== "string" || p.incidentId.trim() === "") {
    return { present: true, corruptReason: "freeze marker probe output carries no incidentId" };
  }
  return { present: true, incidentId: p.incidentId, frozenAt: typeof p.frozenAt === "string" ? p.frozenAt : "" };
}

export interface MainBreakageFreezeVerdict {
  refuse: boolean;
  note: string | null;
  /** Incident id when this merge is that incident's exempt fix merge. */
  exemptionUsed: string | null;
}

/** Decide freeze (header decision 11). Absent marker passes; corrupt
 * refuses all; open incident refuses unless input incident matches
 * exactly (trimmed), recorded as exemption data. Pure. */
export function checkMainBreakageFreeze(args: {
  probe: FreezeMarkerProbe;
  incidentId?: string;
}): MainBreakageFreezeVerdict {
  const probe = args.probe;
  if (!probe || probe.present !== true) return { refuse: false, note: null, exemptionUsed: null };
  if (typeof probe.corruptReason === "string" && probe.corruptReason !== "") {
    return { refuse: true, exemptionUsed: null, note:
      "corrupt main-breakage freeze marker — merge refused, nothing was written: " +
      MAIN_BREAKAGE_FREEZE_MARKER + " is present but corrupt (" + probe.corruptReason +
      "); which incident froze main is unprovable, so no fix-merge exemption can bind — inspect/repair the marker in the state dir, then resubmit" };
  }
  const open = (probe.incidentId ?? "").trim();
  const claimed = typeof args.incidentId === "string" ? args.incidentId.trim() : "";
  if (claimed !== "" && claimed === open) return { refuse: false, note: null, exemptionUsed: open };
  return { refuse: true, exemptionUsed: null, note:
    "main is frozen for open main-breakage incident " + open +
    (probe.frozenAt ? " (frozenAt " + probe.frozenAt + ")" : "") +
    " — merge refused, nothing was written; landings stay frozen until the incident closes, except that incident's own fix merge submitted with mainBreakageIncidentId " +
    JSON.stringify(open) };
}

/** The god-file: conflicts on it need a human at merge time. */
export const MERGE_HOST_PATH = "apps/agentts/src/host.ts";
/** The copy-time manifest, at the copy root. */
export const MERGE_MANIFEST_NAME = ".agentts-copy-manifest.json";

/** Input to the merge workflow. */
export interface MergeCopyInput {
  /** e.g. "BRA-159". */
  mergeId: string;
  /** Absolute path to the worker copy. */
  copyRoot: string;
  /** Absolute path to the live tree. */
  liveRoot: string;
  /** Absolute scratch dir (work files, TMPDIR for the suite run).
   * Created by the workflow. */
  workDir: string;
  /** --resume-dir for the tier-1 run. Fresh by default: a resumed
   * run that skips sections proves nothing (skippedViaResume > 0
   * fails the verdict) unless the resume is verified — see
   * carryForwardResume. */
  resumeDir: string;
  /** Carry forward the resume dir from a killed merge's run instead
   * of requiring it fresh. Set by the driver when it re-drives a
   * killed run (the same copyRoot + the same resumeDir as the killed
   * run): the pre-run journal validation verifies each resumed
   * section (a progress.jsonl row + a .done marker), the resumed
   * count is reported as data in `resumedSections`, and a verified
   * resumed run merges. Default false — a run that did not ask for
   * carry-forward still requires a fresh resume dir. */
  carryForwardResume?: boolean;
  /** Files the merge claims the copy changes (repo-relative paths). */
  claimedFiles: string[];
  /** dquickts tree for the C host build inside the suite run
   * (default the standard minimal tree). */
  dquicktsPath?: string;
  /** bun binary (default /opt/hatch-image/bin/bun). */
  bunPath?: string;
  /** Run `bun x tsc --noEmit` on the merged tree (default true). */
  typecheck?: boolean;
  /** Run tier 1 after the merge (default true). False skips the
   * suite step with a note — the test's scratch-tree runs use this,
   * because a scratch tree has no suite to run. */
  runTier1?: boolean;
  /** Plan the merge but write nothing and run no suite
   * (default false). */
  dryRun?: boolean;
  /** Suite tier (default 1). */
  tier?: number;
  /** Pre-merge baseline. Absent means no comparison (noted). */
  baseline?: SuiteBaseline;
  /** Growth the merge itself is expected to add (the merged fix's
   * own new section and checks). Absent means no growth expected. */
  expectedAdditions?: ExpectedAddition[];
  /** Per-section growth the merge itself is expected to add (the
   * merged fix's own checks added to an existing section, defect
   * 22). Only the change-selected branch uses it: the per-section
   * comparison treats the declared growth as expected. Absent
   * means no per-section growth expected. */
  expectedSectionAdditions?: ExpectedSectionAddition[];
  /** Changed files for a change-selected tier-1 (BRA-155): when
   * present, the tier-1 runs the always-run set plus the area tests
   * for the code areas these files map to (via
   * scripts/suite-inventory.ts), and the baseline comparison is
   * per-section against the tier-1 section-baselines record in live.
   * Absent means the full tier-1, as today. The files are
   * repo-relative paths (e.g. "apps/agentts/src/host.ts"). */
  tier1ChangedFiles?: string[];
  /** Explicit full-tier-1 opt-out (lever #2): the reason this merge
   * runs the full tier-1 instead of a change-selected one (e.g. "the
   * suite area changed" or "the engine/runner changed — both select
   * the full tier-1 by the existing area rule"). A named field, not
   * a silent absence: when a tier-1 will run, the input must declare
   * its selection — tier1ChangedFiles (change-selected), tier1Phase1
   * (two-phase full), or tier1OptOutReason (explicit full tier-1
   * with a reason) — or the merge is refused before the diff step
   * (validateTier1Selection). Must be a non-empty string to count
   * as a declaration; an empty string does not count. */
  tier1OptOutReason?: string;
  /** The Phase 1 section list for a two-phase tier-1 (D3): when
   * present, the tier-1 runs in two phases — Phase 1 first, and a
   * Phase 1 failure stops the run before Phase 2 starts. The list
   * is computed by the merge driver before the merge
   * (scripts/phase1-sections.ts) from the changed files, the
   * overlap readers, and the recently-failed set, preflight first.
   * Mutually exclusive with tier1ChangedFiles: a two-phase tier-1
   * IS the full tier-1, not a change-selected one. Absent means
   * the tier-1 runs complete in one phase, as today. */
  tier1Phase1?: string[];
  /** The Landing authorization for this landing (optional in the input
   * — a dry-run plans without one; a real merge without one is
   * refused loudly before the diff step, brief decision 1). The
   * landing driver passes the authorization Landing sent it; the
   * report carries it verbatim. */
  authorization?: MergeAuthorization;
  /** Stale-baseline opt-out (slice 7, header decision 10): a
   * non-empty reason naming why landing against a baseline record
   * older than STALE_BASELINE_MAX_AGE_MS is safe (e.g. the first
   * landing after a pause, baseline verified by hand). Recorded on
   * the report as staleBaselineOptOut when used. Absent/empty =
   * a stale baseline refuses. Never excuses a corrupt record. */
  staleBaselineOptOutReason?: string;
  /** Git landing lock (Brandon, Dec 19 2026): a real landing
   * (tier-1 ran) is not complete until the applied tree is
   * committed to main and pushed. Defaults: branch "main",
   * remote "origin". There is no opt-out field — a landing that
   * cannot commit/push reports failed. Scratch runs that skip
   * tier-1 (runTier1 false) are not landings and skip the lock. */
  gitLanding?: { branch?: string; remote?: string };
  /** Main-breakage freeze guard (decision 11): state dir holding
   * land-queue-frozen.json. Present = real merges probe it and
   * refuse while an incident is open. Absent = no probe. */
  freezeStateDir?: string;
  /** This merge is the fix merge for this main-breakage incident;
   * exempt from that incident's freeze only, recorded as data. */
  mainBreakageIncidentId?: string;
}

/** The Landing authorization for a landing: who authorized it, when,
 * through what channel, and what the authorization rested on. A
 * record, not a clock — authorizedAt is carried as a string, never
 * parsed. */
export interface MergeAuthorization {
  /** e.g. "Landing". Must be a non-empty string. */
  authorizer: string;
  /** ISO 8601, e.g. "2026-11-21T22:47:00Z". Must be a non-empty string. */
  authorizedAt: string;
  /** Where the authorization arrived, e.g. "LBR lead chat
   * (a25045a8-6678-417c-bcae-d1248594384a), direct to the
   * Implementation lead". Must be a string (empty allowed). */
  channel: string;
  /** What the authorization rested on — copy manifest, diff, legs,
   * tier-1 recount, Quality verdict. Must be a string (empty allowed). */
  verificationSummary: string;
  /** e.g. "58 sections / 3,551 OK". Must be a string (empty allowed). */
  expectedNewBaseline: string;
  /** e.g. no Linear issue exists for the build. Optional; when
   * present it must be a string. */
  note?: string;
}

/** One file's three-way classification. */
export interface FileClassification {
  file: string;
  action: "apply" | "delete" | "already-applied" | "live-only" | "conflict";
  reason: string;
}

/** One conflict: the file, and why the merge refuses it. */
export interface MergeConflict {
  file: string;
  reason: string;
}

/** The copy-time manifest (scripts/record-copy-manifest.sh). */
export interface CopyManifest {
  copiedAt: string;
  root: string;
  /** Repo-relative path -> sha256 hex. */
  files: Record<string, string>;
}

/** The merge plan: what the apply step will (and will not) do. */
export interface MergePlan {
  /** Files the copy changed vs the base (the confinement set). */
  copyChanged: string[];
  /** Files present in live only (in neither base nor copy) — preserved. */
  liveOnly: string[];
  /** Files in the base that live changed (modified or deleted) and the
   * copy did not touch — preserved, never overwritten or restored. */
  liveModified: string[];
  confinement: ConfinementResult;
  /** Files the copy's baselines differ on — refused, never merged. */
  baselinesRefused: string[];
  /** Per-file classification for every claimed file the copy changed. */
  classified: FileClassification[];
  /** Files the plan would copy to live (apply). */
  plannedApply: string[];
  /** Files the plan would remove from live (delete). */
  plannedDelete: string[];
  /** Files already identical in copy and live — nothing to do. */
  alreadyApplied: string[];
  /** Claimed files live changed and the copy did not touch — left alone. */
  liveOnlyClaimed: string[];
  /** Files both sides changed differently — the merge refuses. */
  conflicts: MergeConflict[];
  /** Live hash (null = absent) each planned apply/delete expects at
   * apply time — the TOCTOU guard: live moving between plan and
   * apply is a named conflict, never a silent overwrite. */
  expectedLive: Record<string, string | null>;
}

/** The merge report — the workflow's output, for Meroki's review + close. */
export interface MergeReport {
  mergeId: string;
  /** The Landing authorization this merge ran under, carried verbatim
   * from the input — null when the input carried none (a dry-run,
   * or a merge refused before the diff step for a missing or
   * malformed authorization). The field is present on every report
   * (never omitted), so a re-check reads it without guessing
   * whether the workflow version knows about it. */
  authorization: MergeAuthorization | null;
  /** "merged" means the apply + typecheck + tier-1 evidence checks
   * out. It is NOT acceptance: Meroki reviews this report and closes.
   * "dry-run" means the plan is clean and nothing was written.
   * "failed" means the merge did not happen or its evidence failed. */
  verdict: string;
  dryRun: boolean;
  /** A tier-1 run was in flight when the workflow started. */
  tier1InFlight: boolean;
  /** The live tier-1 driver pid(s) the guard saw — present only
   * when tier1InFlight and the guard named them (slice 7). */
  tier1DriverPids?: number[];
  /** The stale-baseline opt-out reason this merge landed under —
   * present only when the baseline was stale and the input named
   * a reason (slice 7). Data, never a note. */
  staleBaselineOptOut?: string;
  /** Open main-breakage incident this merge was exempted from the
   * freeze for (its fix merge). Data, never a note. */
  mainBreakageFreezeExemption?: string;
  /** Files copied to live (apply). Empty when nothing was written. */
  applied: string[];
  /** Files removed from live (delete). Empty when nothing was written. */
  deleted: string[];
  /** Files the dry-run plan would apply or delete. */
  planned: string[];
  /** Files already identical in copy and live — nothing was done. */
  alreadyApplied: string[];
  /** Live-only files preserved (never deleted, never overwritten). */
  liveOnlyPreserved: string[];
  conflicts: MergeConflict[];
  baselinesRefused: string[];
  confinement: ConfinementResult;
  typecheck: TypecheckResult;
  suite: SuiteResult;
  baseline: BaselineResult;
  /** The areas the change-selected tier-1 ran for (BRA-155), each
   * with its description — present only when the tier-1 was
   * change-selected. Absent on a full tier-1. */
  tier1Areas?: { area: string; description: string }[];
  /** The changed files the change-selected tier-1 was selected from
   * (BRA-155) — present only when the tier-1 was change-selected.
   * Absent on a full tier-1. */
  tier1ChangedFiles?: string[];
  /** The Phase 1 section list the two-phase tier-1 ran with (D3)
   * — present only when the tier-1 was two-phase. Absent on a
   * single-phase tier-1. */
  tier1Phase1?: string[];
  /** Whether the merge updated live's recently-failed record from
   * this tier-1 run. True when the record was written; false when
   * the tier-1 had no failures (so nothing was written) or the
   * write failed. Absent when the tier-1 did not run. A failed
   * write is data, never a note. */
  tier1RecentFailuresUpdated?: boolean;
  /** Whether the merge updated the per-section tier-1 baseline
   * record in live from this tier-1 run (BRA-155). True when the
   * record was written; false when the tier-1 did not pass (so no
   * record was written) or the write failed. Absent when the tier-1
   * did not run. A failed write is data, never a note. */
  tier1BaselineRecordUpdated?: boolean;
  /** Sections verified as resumed from the carried-forward resume
   * dir's journal (a progress.jsonl row + a .done marker each),
   * counted before the tier-1 run. 0 on a fresh run and on a
   * fallback to fresh. Data, never a note: a verified resumed run
   * merges. */
  /** Git landing lock result — present when the lock ran (a real
   * landing). commit is the HEAD hash after commit, pushed true
   * only when remote branch == HEAD and the tree is clean. */
  gitLanding?: { branch: string; commit: string; pushed: boolean };
  /** Evidence-failure rollback (r2.1 slice 13) — present only when
   * completed evidence failed after a real apply. rolledBack lists
   * hash-verified restored files; refused names why nothing was
   * restored (live moved during evidence, or rollback failed). */
  evidenceRollback?: { reasons: string[]; rolledBack: string[]; refused: string | null };
  resumedSections: number;
  /** Why a requested carried-forward resume fell back to a fresh
   * tier-1 run (missing/corrupt journal, fingerprint refusal, the
   * copy gone or different) — null when no fallback happened. A
   * fallback is data, never a note, so it never flips the verdict. */
  resumeFallback: string | null;
  /** When the manifest was recorded ("" when no manifest was read). */
  manifestCopiedAt: string;
  /** The known v0 limits, carried verbatim in every report. */
  knownLimit: string;
  /** Every discrepancy, named with its counts. Empty when merged. */
  notes: string[];
}

export const MERGE_KNOWN_LIMIT =
  "v1 limit: a partial apply is rolled back to the snapshotted prior live state and the restore is hash-verified, and completed evidence that fails (typecheck, named failed sections, unexplained baseline) rolls back too, refused by name if live moved during the evidence run; incomplete evidence (killed tier-1, no named failed section) leaves the merged tree for the resume re-drive; the tier-1 guard sees only run.sh processes running against the live tree; a false pass - a test that passes for the wrong reason - is NOT diagnosed by this workflow (same limit as BRA-126/verify-fix).";

/** Refusal for a real merge with no Landing authorization in its input
 * (brief decision 1). The exact string is asserted verbatim in the
 * test. */
export const MERGE_MISSING_AUTHORIZATION =
  "merge: no Landing authorization in the run input — landings go through Landing first";
/** Refusal for a real merge whose authorization is malformed
 * (brief decision 2). One fixed string for every malformed shape —
 * the exact string is asserted verbatim in the test. */
export const MERGE_MALFORMED_AUTHORIZATION =
  "merge: malformed Landing authorization in the run input — authorizer and authorizedAt must be non-empty strings, channel, verificationSummary, and expectedNewBaseline must be strings";

/** Validate the Landing authorization on the merge input. Pure —
 * unit-tested directly. Returns null when the authorization is
 * valid, the exact refusal string otherwise: the missing string
 * when the input carries none (undefined or null), the malformed
 * string when it carries one of the wrong shape. */
export function validateMergeAuthorization(auth: unknown): string | null {
  if (auth === undefined || auth === null) return MERGE_MISSING_AUTHORIZATION;
  if (typeof auth !== "object" || Array.isArray(auth)) return MERGE_MALFORMED_AUTHORIZATION;
  const a = auth as Record<string, unknown>;
  if (typeof a.authorizer !== "string" || a.authorizer === "") return MERGE_MALFORMED_AUTHORIZATION;
  if (typeof a.authorizedAt !== "string" || a.authorizedAt === "") return MERGE_MALFORMED_AUTHORIZATION;
  for (const k of ["channel", "verificationSummary", "expectedNewBaseline"] as const) {
    if (typeof a[k] !== "string") return MERGE_MALFORMED_AUTHORIZATION;
  }
  if (a.note !== undefined && typeof a.note !== "string") return MERGE_MALFORMED_AUTHORIZATION;
  return null;
}

/** Refusal for a merge input that declares no tier-1 selection
 * (lever #2): no tier1ChangedFiles, no tier1Phase1, and no
 * non-empty tier1OptOutReason. The exact string is asserted
 * verbatim in the test. */
export const MERGE_MISSING_TIER1_SELECTION =
  "merge: tier-1 selection must be change-selected — declare non-empty tier1ChangedFiles; full tier-1 runs only in the daily/release workflow, never per merge";

/** Validate the tier-1 selection on a merge input (lever #2).
 * Pure — unit-tested directly. Returns null when the selection is
 * declared — tier1ChangedFiles present (change-selected, matching
 * the engine's changeSelected flag, which is `!== undefined`, so
 * an empty list still counts), tier1Phase1 present (two-phase
 * full), or tier1OptOutReason a non-empty string (explicit full
 * tier-1 with a reason) — and the exact refusal string otherwise.
 * An empty opt-out reason does not count: a reason must be given. */
export function validateTier1Selection(input: {
  tier1ChangedFiles?: string[];
  tier1Phase1?: string[];
  tier1OptOutReason?: string;
}): string | null {
  // Mechanical lock (Brandon, Dec 19 2026): per-merge tier-1 is
  // change-selected ONLY. tier1Phase1 (two-phase full) and
  // tier1OptOutReason (full with a reason) are refused, not honored —
  // the full suite belongs to the daily/release workflow. An empty
  // changed-files list is also refused: it would select always-run
  // sections only and silently skip the change's own tests.
  if (input.tier1ChangedFiles !== undefined && input.tier1ChangedFiles.length > 0) return null;
  return MERGE_MISSING_TIER1_SELECTION;
}


/** Verification dispute (r2.1 slice 3): Implementation self-verify
 * and Quality independent verify can disagree. Resolution is never
 * silent and never by either disputant: agreeing verdicts stand;
 * contested verdicts resolve only through a named arbiter who is
 * neither disputant, carrying a decision + rationale. Anything
 * else is UNRESOLVED with the missing piece named — a contested
 * verdict must not land on an unnamed or self-arbitrated call. */
export interface VerificationVerdict { verifier: string; verdict: "ready" | "not-ready"; evidence: string; }
export interface VerificationDisputeResolution {
  status: "agreed" | "arbitrated" | "unresolved";
  verdict: "ready" | "not-ready" | null;
  arbiter: string | null;
  note: string;
}
export function resolveVerificationDispute(args: {
  implementation: VerificationVerdict;
  quality: VerificationVerdict;
  arbiter?: { name: string; decision: "ready" | "not-ready"; rationale: string };
}): VerificationDisputeResolution {
  const { implementation: a, quality: b, arbiter } = args;
  for (const v of [a, b]) {
    if (!v.verifier || !v.evidence) return { status: "unresolved", verdict: null, arbiter: null,
      note: `unresolved: verdict from ${v.verifier || "(unnamed verifier)"} carries no ${!v.verifier ? "verifier name" : "evidence"} — contested verdicts need named, evidenced sides` };
  }
  if (a.verdict === b.verdict) return { status: "agreed", verdict: a.verdict, arbiter: null,
    note: `agreed: ${a.verifier} and ${b.verifier} both ${a.verdict}` };
  if (!arbiter || !arbiter.name) return { status: "unresolved", verdict: null, arbiter: null,
    note: `unresolved: ${a.verifier}=${a.verdict} vs ${b.verifier}=${b.verdict} — name an arbiter (neither disputant) to resolve` };
  if (arbiter.name === a.verifier || arbiter.name === b.verifier) return { status: "unresolved", verdict: null, arbiter: arbiter.name,
    note: `unresolved: arbiter ${arbiter.name} is a disputant — self-arbitration refused, name a third party` };
  if (!arbiter.rationale) return { status: "unresolved", verdict: null, arbiter: arbiter.name,
    note: `unresolved: arbiter ${arbiter.name} gave a decision with no rationale — rationale required` };
  return { status: "arbitrated", verdict: arbiter.decision, arbiter: arbiter.name,
    note: `arbitrated by ${arbiter.name}: ${arbiter.decision} (${a.verifier}=${a.verdict} vs ${b.verifier}=${b.verdict}) — ${arbiter.rationale}` };
}

/** Parallel orders in separate areas (r2.1 slice 4, lever #4):
 * orders whose claimed files are disjoint may land in parallel;
 * any shared claimed file forces the pair serial, named with the
 * shared files — never a silent collision at apply time. Lanes
 * are greedy: each order joins the first lane holding no order
 * that shares a claimed file with it, else opens a new lane.
 * Orders in different lanes are pairwise disjoint by construction.
 * Baseline/record files are not implicit claims: they merge
 * per-section (mergeSectionBaselineRecord), so disjoint orders
 * do not serialize on them. Malformed orders (empty/duplicate
 * id, no claimed files) are refused by name and take no lane. */
export interface ParallelOrder { id: string; claimedFiles: string[]; }
export interface ParallelOrderPlan {
  lanes: string[][];
  serialPairs: { a: string; b: string; sharedFiles: string[] }[];
  refused: { id: string; reason: string }[];
  note: string;
}
export function planParallelOrders(orders: ParallelOrder[]): ParallelOrderPlan {
  const refused: ParallelOrderPlan["refused"] = [];
  const seen = new Set<string>();
  const valid: ParallelOrder[] = [];
  for (const o of orders) {
    if (!o.id) { refused.push({ id: "(unnamed)", reason: "order carries no id" }); continue; }
    if (seen.has(o.id)) { refused.push({ id: o.id, reason: `duplicate order id ${o.id}` }); continue; }
    seen.add(o.id);
    const claimed = [...new Set(o.claimedFiles.filter(Boolean))];
    if (claimed.length === 0) { refused.push({ id: o.id, reason: `order ${o.id} claims no files — nothing to land, refused` }); continue; }
    valid.push({ id: o.id, claimedFiles: claimed });
  }
  const serialPairs: ParallelOrderPlan["serialPairs"] = [];
  for (let i = 0; i < valid.length; i++) {
    for (let j = i + 1; j < valid.length; j++) {
      const shared = valid[i].claimedFiles.filter((f) => valid[j].claimedFiles.includes(f)).sort();
      if (shared.length > 0) serialPairs.push({ a: valid[i].id, b: valid[j].id, sharedFiles: shared });
    }
  }
  const lanes: { ids: string[]; files: Set<string> }[] = [];
  for (const o of valid) {
    const lane = lanes.find((l) => o.claimedFiles.every((f) => !l.files.has(f)));
    if (lane) { lane.ids.push(o.id); for (const f of o.claimedFiles) lane.files.add(f); }
    else lanes.push({ ids: [o.id], files: new Set(o.claimedFiles) });
  }
  const laneIds = lanes.map((l) => l.ids);
  const note = valid.length === 0
    ? "no valid orders to plan"
    : `${valid.length} order(s) in ${laneIds.length} lane(s); ${serialPairs.length} serial pair(s) named` +
      (refused.length ? `; ${refused.length} refused` : "");
  return { lanes: laneIds, serialPairs, refused, note };
}

/** Overlap gates with next prime (r2.1 slice 5, lever #5): the
 * next prime need not idle while the current order's gate runs —
 * it may start during the gate iff (a) its claimed files are
 * disjoint from the gated order's (no apply-time collision, same
 * rule as planParallelOrders) and (b) it is based on the exact
 * tree the gate is verifying, so its verdict binds to that tree
 * hash. A prime based on any other tree would produce a verdict
 * stale by construction. When the verdict is later consumed,
 * checkGateVerdictFreshness decides: same tree = fresh; tree
 * moved only outside the prime's claimed files = fresh; tree
 * moved through a claimed file, or the intervening change set
 * is unknown, = STALE, named — re-verify, never land on it. */
export interface GateOverlapPlan {
  startNow: boolean;
  sharedFiles: string[];
  verdictTreeHash: string | null;
  note: string;
}
export function planGateOverlap(args: {
  gate: { orderId: string; claimedFiles: string[]; treeHash: string };
  nextPrime: { id: string; claimedFiles: string[]; baseTreeHash: string };
}): GateOverlapPlan {
  const { gate, nextPrime } = args;
  const wait = (note: string, sharedFiles: string[] = []): GateOverlapPlan =>
    ({ startNow: false, sharedFiles, verdictTreeHash: null, note });
  if (!gate.orderId || !nextPrime.id) return wait("wait: gate order and next prime must both be named");
  if (!gate.treeHash) return wait(`wait: gate for ${gate.orderId} carries no tree hash — verdict could not bind, prime ${nextPrime.id} must not start`);
  const gateFiles = [...new Set(gate.claimedFiles.filter(Boolean))];
  const primeFiles = [...new Set(nextPrime.claimedFiles.filter(Boolean))];
  if (gateFiles.length === 0 || primeFiles.length === 0)
    return wait(`wait: ${gateFiles.length === 0 ? gate.orderId : nextPrime.id} claims no files — overlap cannot be proven disjoint`);
  if (nextPrime.baseTreeHash !== gate.treeHash)
    return wait(`wait: prime ${nextPrime.id} is based on ${nextPrime.baseTreeHash || "(no tree)"}, gate verifies ${gate.treeHash} — rebase prime onto the gated tree first, else its verdict is stale by construction`);
  const shared = primeFiles.filter((f) => gateFiles.includes(f)).sort();
  if (shared.length > 0)
    return wait(`wait: prime ${nextPrime.id} shares claimed file(s) ${shared.join(", ")} with gated order ${gate.orderId} — serial, start after gate lands`, shared);
  return { startNow: true, sharedFiles: [], verdictTreeHash: gate.treeHash,
    note: `start now: prime ${nextPrime.id} overlaps gate for ${gate.orderId}, disjoint claimed files, verdict binds to tree ${gate.treeHash}` };
}
export interface GateVerdictFreshness { fresh: boolean; staleFiles: string[]; note: string; }
export function checkGateVerdictFreshness(args: {
  verdictTreeHash: string;
  currentTreeHash: string;
  claimedFiles: string[];
  interveningChangedFiles?: string[];
}): GateVerdictFreshness {
  const { verdictTreeHash, currentTreeHash, claimedFiles, interveningChangedFiles } = args;
  if (!verdictTreeHash || !currentTreeHash)
    return { fresh: false, staleFiles: [], note: "stale: verdict or current tree carries no hash — freshness unprovable, re-verify" };
  if (verdictTreeHash === currentTreeHash)
    return { fresh: true, staleFiles: [], note: `fresh: verdict tree ${verdictTreeHash} is the current tree` };
  if (interveningChangedFiles === undefined)
    return { fresh: false, staleFiles: [], note: `stale: tree moved ${verdictTreeHash} -> ${currentTreeHash} and intervening changes are unknown — cannot prove disjoint, re-verify` };
  const claimed = [...new Set(claimedFiles.filter(Boolean))];
  const staleFiles = [...new Set(interveningChangedFiles.filter((f) => claimed.includes(f)))].sort();
  if (staleFiles.length > 0)
    return { fresh: false, staleFiles, note: `stale: tree moved through claimed file(s) ${staleFiles.join(", ")} since verdict on ${verdictTreeHash} — re-verify on ${currentTreeHash}, never land on the stale verdict` };
  return { fresh: true, staleFiles: [], note: `fresh: tree moved ${verdictTreeHash} -> ${currentTreeHash} only outside claimed files — verdict still applies` };
}

/** Tracker outage (r2.1 slice 6, batch-2): the fleet keeps
 * working when the tracker is down — tracker-bound events queue
 * locally in sequence order and replay on return, never dropped
 * and never reordered. While down, nothing replays and every
 * valid event is held named. On return, replay is the queued
 * events in seq order minus already-acked ids (replay is
 * idempotent: an acked event never replays twice). A seq gap
 * holds everything past the gap — replaying past a missing
 * event would silently reorder history. Conflicting duplicates
 * (same id, different seq/kind; or same seq, different id) and
 * malformed events are refused by name, never guessed at. */
export interface TrackerEvent { id: string; seq: number; kind: string; }
export interface TrackerOutagePlan {
  mode: "outage-queue" | "replay";
  replay: string[];
  held: string[];
  alreadyAcked: string[];
  refused: { id: string; reason: string }[];
  note: string;
}
export function planTrackerOutage(args: {
  trackerUp: boolean;
  queued: TrackerEvent[];
  ackedIds?: string[];
}): TrackerOutagePlan {
  const refused: TrackerOutagePlan["refused"] = [];
  const byId = new Map<string, TrackerEvent>();
  const bySeq = new Map<number, TrackerEvent>();
  const poisoned = new Set<string>();
  for (const e of args.queued) {
    if (!e.id || !e.kind || !Number.isInteger(e.seq) || e.seq < 0) {
      refused.push({ id: e.id || "(unnamed)", reason: `event ${e.id || "(unnamed)"} malformed (id/kind/non-negative integer seq required) — refused, not queued` });
      continue;
    }
    const prior = byId.get(e.id);
    if (prior) {
      if (prior.seq === e.seq && prior.kind === e.kind) continue; // exact duplicate: dedupe
      poisoned.add(e.id);
      refused.push({ id: e.id, reason: `event ${e.id} queued twice with different seq/kind (${prior.seq}/${prior.kind} vs ${e.seq}/${e.kind}) — conflict refused, neither copy replays` });
      continue;
    }
    const seqPrior = bySeq.get(e.seq);
    if (seqPrior) {
      poisoned.add(e.id); poisoned.add(seqPrior.id);
      refused.push({ id: e.id, reason: `seq ${e.seq} claimed by both ${seqPrior.id} and ${e.id} — order unprovable, both refused` });
      continue;
    }
    byId.set(e.id, e); bySeq.set(e.seq, e);
  }
  const valid = [...byId.values()].filter((e) => !poisoned.has(e.id)).sort((a, b) => a.seq - b.seq);
  const acked = new Set(args.ackedIds ?? []);
  const alreadyAcked = valid.filter((e) => acked.has(e.id)).map((e) => e.id);
  const pending = valid.filter((e) => !acked.has(e.id));
  if (!args.trackerUp) {
    return { mode: "outage-queue", replay: [], held: pending.map((e) => e.id), alreadyAcked, refused,
      note: `tracker down: outage mode, ${pending.length} event(s) queued locally in seq order, fleet keeps working; replay on return` +
        (refused.length ? `; ${refused.length} refused` : "") };
  }
  const replay: string[] = []; const held: string[] = [];
  let expected: number | null = null;
  for (const e of pending) {
    if (expected !== null && e.seq !== expected) { held.push(e.id); continue; }
    if (held.length > 0) { held.push(e.id); continue; }
    replay.push(e.id); expected = e.seq + 1;
  }
  const gapNote = held.length
    ? `; seq gap before ${held[0]} — ${held.length} event(s) held past the gap, never replayed out of order`
    : "";
  return { mode: "replay", replay, held, alreadyAcked, refused,
    note: `tracker up: replaying ${replay.length} queued event(s) in seq order` +
      (alreadyAcked.length ? `, ${alreadyAcked.length} already acked skipped (idempotent)` : "") +
      gapNote + (refused.length ? `; ${refused.length} refused` : "") };
}

/** Lead goes dark (r2.1 slice 7, batch-2): a lead that stops
 * responding mid-day must not stall or lose its jobs. Detection
 * needs ALL three signals past threshold (no report, no job
 * pickup, no queue activity) — one missing signal is a slow lead,
 * never declared dark, never forked. Reassignment is the
 * Director's authority: without it, or without a fresh same-role
 * replacement booted from the role skill, the incident is
 * detected-awaiting and jobs stay named under the dark lead.
 * With both, every job — pending decides included — retags to
 * the replacement, count preserved, none lost or duplicated.
 * A malformed/partial retag summary returns a named partial
 * report (never throws mid-retag); a returning dark lead is
 * fenced to the single new owner; a duplicate incident delivery
 * dedupes by incident id. The Director going dark is the
 * director-down sibling, refused here by name. */
export interface DarkLeadJob { id: string; kind: string; }
export interface LeadGoesDarkPlan {
  mode: "alive" | "detected-awaiting-reassignment" | "reassigned" | "partial-retag" | "director-down" | "duplicate-incident";
  darkSignals: string[];
  owner: string;
  retagged: string[];
  unretagged: string[];
  note: string;
}
export function planLeadGoesDark(args: {
  incidentId: string;
  role: string;
  leadId: string;
  thresholdMin: number;
  signalsMinAgo: { report: number; pickup: number; queue: number };
  jobs: DarkLeadJob[];
  directorAuthorized?: boolean;
  replacement?: { id: string; role: string; bootedFromRoleSkill: boolean };
  existingIncidentId?: string;
  leadReturned?: boolean;
  retagFailures?: string[];
  retagSummaryMalformed?: boolean;
}): LeadGoesDarkPlan {
  const jobs = args.jobs.filter((j) => j.id);
  const all = jobs.map((j) => j.id);
  if (args.role === "director") {
    return { mode: "director-down", darkSignals: [], owner: args.leadId, retagged: [], unretagged: all,
      note: `dark role is the Director — refused here, use the director-down contingency (sibling workflow); no jobs retagged` };
  }
  const darkSignals = (["report", "pickup", "queue"] as const)
    .filter((k) => args.signalsMinAgo[k] > args.thresholdMin);
  if (darkSignals.length < 3) {
    return { mode: "alive", darkSignals, owner: args.leadId, retagged: [], unretagged: [],
      note: `not dark: only ${darkSignals.join(",") || "no"} signal(s) past ${args.thresholdMin}min — slow-but-alive lead is never declared dark or forked; near-miss recorded` };
  }
  if (args.existingIncidentId && args.existingIncidentId === args.incidentId) {
    return { mode: "duplicate-incident", darkSignals, owner: args.replacement?.id ?? args.leadId, retagged: [], unretagged: [],
      note: `incident ${args.incidentId} already open — duplicate delivery deduped, no second reassignment or double-retag` };
  }
  const r = args.replacement;
  const blocker = !args.directorAuthorized ? "Director has not authorized reassignment"
    : !r ? "no replacement session named"
    : r.role !== args.role ? `replacement role ${r.role} != dark role ${args.role}`
    : !r.bootedFromRoleSkill ? "replacement not booted from the role skill"
    : r.id === args.leadId ? "replacement is the dark lead itself" : null;
  if (blocker || !r) {
    return { mode: "detected-awaiting-reassignment", darkSignals, owner: args.leadId, retagged: [], unretagged: all,
      note: `dark lead ${args.leadId} detected (report/pickup/queue all past ${args.thresholdMin}min); awaiting reassignment: ${blocker}; ${all.length} job(s) incl. pending decides stay named under ${args.leadId}, none lost` };
  }
  const failed = new Set(args.retagFailures ?? []);
  const unretagged = all.filter((id) => failed.has(id));
  const retagged = all.filter((id) => !failed.has(id));
  if (args.retagSummaryMalformed || unretagged.length > 0) {
    return { mode: "partial-retag", darkSignals, owner: r.id, retagged, unretagged,
      note: `partial retag ${args.retagSummaryMalformed ? "(malformed reassign summary — reported, never thrown mid-retag) " : ""}to ${r.id}: retagged ${retagged.join(",") || "none"}; unretagged ${unretagged.join(",") || "none"} named for retry — no job lost or double-owned` };
  }
  return { mode: "reassigned", darkSignals, owner: r.id, retagged, unretagged: [],
    note: `dark lead ${args.leadId} reassigned to fresh ${args.role} session ${r.id} (role-skill boot, Director-authorized); all ${all.length} job(s) incl. pending decides retagged, count preserved, resume from queue+ledger durable state` +
      (args.leadReturned ? `; original lead returned — fenced, ${r.id} remains sole owner, no double-execute` : "") };
}


/** Worker quarantine (r2.1 slice 8, batch-2): a bad worker is
 * isolated — it takes NO new work and its in-flight jobs are
 * named, never silently killed or lost. Quarantine needs
 * repeated failure at/over threshold WITH named evidence: one
 * failure is a flake, and rumor without evidence quarantines
 * nobody. In-flight jobs are held for review under the
 * quarantined worker (count preserved) pending reassignment
 * authority. Quarantine persists cross-shift: an existing
 * record still blocks new work and duplicate delivery dedupes.
 * Release needs a named authority who is not the worker plus a
 * passed probe; self-release or an unproven worker stays
 * quarantined, refused by name. */
export interface WorkerQuarantinePlan {
  mode: "active" | "quarantined" | "already-quarantined" | "quarantine-refused" | "released" | "release-refused";
  acceptsNewWork: boolean;
  inFlightNamed: string[];
  blockedAssignments: string[];
  note: string;
}
export function planWorkerQuarantine(args: {
  incidentId: string;
  workerId: string;
  consecutiveFailures: number;
  failureThreshold: number;
  failureEvidence?: string[];
  inFlight: { id: string; kind: string }[];
  pendingAssignments?: string[];
  existingQuarantine?: { incidentId: string; reason: string };
  release?: { requestedBy: string; authority?: string; probePassed?: boolean };
}): WorkerQuarantinePlan {
  const inFlightNamed = args.inFlight.filter((j) => j.id).map((j) => j.id);
  const pending = (args.pendingAssignments ?? []).filter(Boolean);
  const evidence = (args.failureEvidence ?? []).filter(Boolean);
  const quarantinedNote = (verb: string) =>
    `${verb} worker ${args.workerId}: takes no new work — ${pending.length} pending assignment(s) blocked named (${pending.join(",") || "none"}), redirect to a healthy worker; ${inFlightNamed.length} in-flight job(s) named (${inFlightNamed.join(",") || "none"}) held for review, count preserved, none silently killed or lost`;
  if (args.release) {
    const r = args.release;
    const blocker = !args.existingQuarantine && args.consecutiveFailures < args.failureThreshold
      ? "worker is not quarantined — nothing to release"
      : r.requestedBy === args.workerId || r.authority === args.workerId
        ? "self-release refused — the quarantined worker cannot release itself"
        : !r.authority ? "no releasing authority named"
        : !r.probePassed ? "probe not passed — an unproven worker stays quarantined"
        : null;
    if (blocker) {
      return { mode: "release-refused", acceptsNewWork: false, inFlightNamed, blockedAssignments: pending,
        note: `release refused: ${blocker}; ` + quarantinedNote("still-quarantined") };
    }
    return { mode: "released", acceptsNewWork: true, inFlightNamed, blockedAssignments: [],
      note: `worker ${args.workerId} released by ${r.authority} after passed probe; accepts new work again; in-flight ${inFlightNamed.join(",") || "none"} named and resumed under ${args.workerId}` };
  }
  if (args.existingQuarantine) {
    return { mode: "already-quarantined", acceptsNewWork: false, inFlightNamed, blockedAssignments: pending,
      note: quarantinedNote("already-quarantined") +
        `; quarantine ${args.existingQuarantine.incidentId} (${args.existingQuarantine.reason}) persists cross-shift, duplicate incident ${args.incidentId} deduped — no second quarantine, no new work` };
  }
  if (args.consecutiveFailures < args.failureThreshold) {
    return { mode: "active", acceptsNewWork: true, inFlightNamed, blockedAssignments: [],
      note: `worker ${args.workerId} active: ${args.consecutiveFailures} consecutive failure(s) below threshold ${args.failureThreshold} — a flake is not a bad worker, not quarantined` };
  }
  if (evidence.length === 0) {
    return { mode: "quarantine-refused", acceptsNewWork: true, inFlightNamed, blockedAssignments: [],
      note: `quarantine refused: ${args.consecutiveFailures} failure(s) claimed for ${args.workerId} with no named evidence — rumor quarantines nobody; name the failures first` };
  }
  return { mode: "quarantined", acceptsNewWork: false, inFlightNamed, blockedAssignments: pending,
    note: quarantinedNote("quarantined") +
      `; trigger ${args.consecutiveFailures} consecutive failures >= threshold ${args.failureThreshold}, evidence: ${evidence.join("; ")}` };
}


/** State-loss recovery (r2.1 slice 9, batch-2): the state dir,
 * land queue, or ledger is corrupted/lost — rebuild from the
 * durable records, never from memory or invention. Rebuild
 * order is fixed: land queue first (landings stay paused until
 * it is rebuilt AND verified), then state, then ledger. Each
 * piece rebuilds only from its durable source — queue from the
 * tracker, state from merge reports, ledger from goal files; a
 * missing source refuses that rebuild by name rather than
 * fabricating entries. The rebuilt-vs-surviving diff is named
 * (added/removed/changed), conflicting duplicate records and
 * malformed records are held named, never silently dropped or
 * picked. Landings resume only after verification against BOTH
 * the tracker and the merge reports; anything less keeps them
 * paused. An empty rebuild is refused unless the sources
 * explicitly confirm empty — no records proves nothing. */
export interface StateLossPlan {
  mode: "no-loss" | "rebuild-planned" | "rebuild-refused" | "rebuilt-unverified" | "rebuilt-verified";
  landingsPaused: boolean;
  rebuildOrder: string[];
  rebuiltIds: string[];
  diffNamed: string[];
  note: string;
}
export function planStateLoss(args: {
  incidentId: string;
  lost: ("land-queue" | "state" | "ledger")[];
  sourcesAvailable: { tracker?: boolean; mergeReports?: boolean; goalFiles?: boolean };
  records: { id: string; piece: "land-queue" | "state" | "ledger"; value: string }[];
  surviving?: { id: string; value: string }[];
  sourcesConfirmEmpty?: boolean;
  verification?: { trackerMatches?: boolean; mergeReportsMatch?: boolean };
  existingIncident?: { incidentId: string };
}): StateLossPlan {
  const order = ["land-queue", "state", "ledger"].filter((p) => args.lost.includes(p as never));
  if (order.length === 0) {
    return { mode: "no-loss", landingsPaused: false, rebuildOrder: [], rebuiltIds: [], diffNamed: [],
      note: `no state lost in incident ${args.incidentId} — nothing to rebuild, landings continue` };
  }
  const sourceFor: Record<string, [boolean, string]> = {
    "land-queue": [!!args.sourcesAvailable.tracker, "tracker"],
    "state": [!!args.sourcesAvailable.mergeReports, "merge reports"],
    "ledger": [!!args.sourcesAvailable.goalFiles, "goal files"],
  };
  const missing = order.filter((p) => !sourceFor[p][0]);
  if (missing.length > 0) {
    return { mode: "rebuild-refused", landingsPaused: true, rebuildOrder: order, rebuiltIds: [], diffNamed: [],
      note: `rebuild refused: ${missing.map((p) => `${p} needs its durable source (${sourceFor[p][1]}), unavailable`).join("; ")} — state is never invented; landings paused until the source returns` };
  }
  const malformed = args.records.filter((r) => !r.id || !r.value || !order.includes(r.piece));
  const byId = new Map<string, { piece: string; value: string }>();
  const conflicts: string[] = [];
  for (const r of args.records) {
    if (!r.id || !r.value || !order.includes(r.piece)) continue;
    const prev = byId.get(r.id);
    if (prev && (prev.value !== r.value || prev.piece !== r.piece)) conflicts.push(r.id);
    else byId.set(r.id, { piece: r.piece, value: r.value });
  }
  if (malformed.length > 0 || conflicts.length > 0) {
    const held = [...malformed.map((r) => `malformed record ${r.id || "(unnamed)"}`),
      ...[...new Set(conflicts)].map((id) => `conflicting duplicate records for ${id}`)];
    return { mode: "rebuild-refused", landingsPaused: true, rebuildOrder: order, rebuiltIds: [], diffNamed: held,
      note: `rebuild refused: ${held.join("; ")} — held named, never silently dropped or picked; resolve the records first, landings paused` };
  }
  if (byId.size === 0 && !args.sourcesConfirmEmpty) {
    return { mode: "rebuild-refused", landingsPaused: true, rebuildOrder: order, rebuiltIds: [], diffNamed: [],
      note: `rebuild refused: zero durable records for ${order.join(",")} and sources do not confirm empty — an empty rebuild would fabricate an empty queue; landings paused` };
  }
  const rebuiltIds = order.flatMap((p) => [...byId.entries()].filter(([, v]) => v.piece === p).map(([id]) => id));
  const surviving = new Map((args.surviving ?? []).filter((s) => s.id).map((s) => [s.id, s.value]));
  const diffNamed = [
    ...rebuiltIds.filter((id) => !surviving.has(id)).map((id) => `added ${id}`),
    ...[...surviving.keys()].filter((id) => !byId.has(id)).map((id) => `removed ${id}`),
    ...rebuiltIds.filter((id) => surviving.has(id) && surviving.get(id) !== byId.get(id)!.value).map((id) => `changed ${id}`),
  ];
  const diffNote = `rebuilt ${order.join(" then ")} from durable records (${rebuiltIds.join(",") || "confirmed empty"}); diff vs surviving named: ${diffNamed.join("; ") || "none"}` +
    (args.existingIncident ? `; incident ${args.existingIncident.incidentId} persists cross-shift, duplicate ${args.incidentId} deduped` : "");
  const v = args.verification;
  if (!v?.trackerMatches || !v?.mergeReportsMatch) {
    const un = [!v?.trackerMatches && "tracker", !v?.mergeReportsMatch && "merge reports"].filter(Boolean).join(" and ");
    return { mode: "rebuilt-unverified", landingsPaused: true, rebuildOrder: order, rebuiltIds, diffNamed,
      note: `${diffNote}; verification against ${un} not passed — landings stay paused, resume only after verification` };
  }
  return { mode: "rebuilt-verified", landingsPaused: false, rebuildOrder: order, rebuiltIds, diffNamed,
    note: `${diffNote}; verified against tracker and merge reports — landings resume` };
}

/** Credential-exposure response (r2.1 slice 10, batch-2): an
 * exposed credential is revoked first, replaced second, audited
 * third — in that order, never closed on a promise. Exposure
 * needs named evidence (rumor revokes nothing, but is named);
 * the secret value itself is never accepted, echoed, or stored
 * in the plan — passing one refuses by name. Consumers of the
 * credential are named and paused until a replacement is issued
 * AND distributed to every consumer; a partial distribution
 * names who is still dark. Closure requires revocation by a
 * named authority plus a usage audit by someone other than the
 * revoker covering the exposure window; suspicious use found in
 * audit escalates and can never close as clean. Duplicate
 * incidents dedupe cross-shift. */
export interface CredentialExposurePlan {
  mode: "no-exposure" | "exposed-unrevoked" | "revoked-replacement-pending" | "revoked-unaudited" | "compromised" | "closed" | "refused";
  consumersPaused: string[];
  note: string;
}
export function planCredentialExposure(args: {
  incidentId: string;
  credentialId: string;
  exposureEvidence: string[];
  consumers: string[];
  secretValue?: string;
  revocation?: { revokedBy?: string };
  replacement?: { issued?: boolean; distributedTo?: string[] };
  audit?: { auditedBy?: string; coversExposureWindow?: boolean; suspiciousUse?: string[] };
  existingIncident?: { incidentId: string };
}): CredentialExposurePlan {
  const consumers = [...new Set(args.consumers.filter(Boolean))];
  if (args.secretValue) {
    return { mode: "refused", consumersPaused: consumers,
      note: `refused: secret value for ${args.credentialId} was passed to the planner — secret values are never accepted, echoed, or stored; refer to the credential by id only, consumers ${consumers.join(",") || "none"} paused until handled by id` };
  }
  const evidence = args.exposureEvidence.filter(Boolean);
  if (evidence.length === 0) {
    return { mode: "no-exposure", consumersPaused: [],
      note: `no named exposure evidence for ${args.credentialId} in incident ${args.incidentId} — rumor revokes nothing; name where it was exposed first, consumers keep working` };
  }
  const dup = args.existingIncident ? `; incident ${args.existingIncident.incidentId} persists cross-shift, duplicate ${args.incidentId} deduped` : "";
  const exposed = `credential ${args.credentialId} exposed (${evidence.join("; ")})`;
  if (!args.revocation?.revokedBy) {
    return { mode: "exposed-unrevoked", consumersPaused: consumers,
      note: `${exposed} and NOT revoked — revoke first, before replacement or audit; consumers ${consumers.join(",") || "none"} paused, nothing uses a known-exposed credential${dup}` };
  }
  const revoked = `${exposed}; revoked by ${args.revocation.revokedBy}`;
  const distributed = new Set(args.replacement?.distributedTo ?? []);
  const dark = consumers.filter((c) => !distributed.has(c));
  if (!args.replacement?.issued || dark.length > 0) {
    return { mode: "revoked-replacement-pending", consumersPaused: dark,
      note: `${revoked}; replacement ${args.replacement?.issued ? "issued but not distributed to " + dark.join(",") : "not issued"} — consumers ${dark.join(",") || "none"} stay paused until every consumer holds the replacement, never resurrect the exposed one${dup}` };
  }
  const a = args.audit;
  if ((a?.suspiciousUse ?? []).length > 0) {
    return { mode: "compromised", consumersPaused: consumers,
      note: `${revoked}; replacement distributed to all consumers; audit found suspicious use: ${(a!.suspiciousUse!).join("; ")} — escalate, incident cannot close as clean, consumers paused pending investigation${dup}` };
  }
  if (!a?.auditedBy || a.auditedBy === args.revocation.revokedBy || !a.coversExposureWindow) {
    const why = !a?.auditedBy ? "no auditor named" : a.auditedBy === args.revocation.revokedBy ? "auditor is the revoker — audit must be independent" : "audit does not cover the exposure window";
    return { mode: "revoked-unaudited", consumersPaused: [],
      note: `${revoked}; replacement distributed to all consumers; usage audit incomplete: ${why} — incident stays open until usage over the exposure window is audited${dup}` };
  }
  return { mode: "closed", consumersPaused: [],
    note: `${revoked}; replacement distributed to all consumers (${consumers.join(",") || "none"}); usage audited by ${a.auditedBy} over the exposure window, no suspicious use — incident closed${dup}` };
}

/** Director-down recovery (r2.1 slice 11, batch-2): the fleet
 * continues without the Director — standing orders execute,
 * new decisions queue, nothing is decided headless. Loss needs
 * named evidence (rumor declares nothing). Recovery re-establishes
 * the Director from the durable record (goal, backlog, roster,
 * land queue); missing pieces are named not-recovered, never
 * silently substituted. A replacement must boot with the role
 * skill + goal context before it coordinates, and must announce
 * itself to every recipient naming what was recovered; an
 * undelivered announcement is a named open item. Single-Director
 * invariant: if the old session is alive/reappears alongside a
 * replacement, that is split-brain — both are fenced from
 * deciding until a named resolution, never concurrent
 * coordination. Decisions attempted during the outage are held
 * queued by name, never executed. Duplicate incidents dedupe
 * cross-shift. */
export interface DirectorDownPlan {
  mode: "no-loss" | "director-down" | "awaiting-recreation" | "recovered-unannounced" | "recovered" | "split-brain" | "refused";
  standingOrdersExecuting: string[];
  decisionsQueued: string[];
  note: string;
}
export function planDirectorDown(args: {
  incidentId: string;
  lossEvidence: string[];
  standingOrders: string[];
  pendingDecisions: string[];
  snapshot?: { goal?: boolean; backlog?: boolean; roster?: boolean; landQueue?: boolean };
  replacement?: { sessionId?: string; roleSkillBooted?: boolean; goalContextLoaded?: boolean };
  announcement?: { recipients?: string[]; deliveredTo?: string[] };
  oldDirectorAlive?: boolean;
  attemptedDecisions?: string[];
  existingIncident?: { incidentId: string };
}): DirectorDownPlan {
  const standing = [...new Set(args.standingOrders.filter(Boolean))];
  const queued = [...new Set([...args.pendingDecisions, ...(args.attemptedDecisions ?? [])].filter(Boolean))];
  const evidence = args.lossEvidence.filter(Boolean);
  if (evidence.length === 0) {
    return { mode: "no-loss", standingOrdersExecuting: standing, decisionsQueued: [],
      note: `no named loss evidence in incident ${args.incidentId} — rumor declares no Director loss; a slow Director is not a lost one, coordination continues normally` };
  }
  const dup = args.existingIncident ? `; incident ${args.existingIncident.incidentId} persists cross-shift, duplicate ${args.incidentId} deduped` : "";
  const down = `Director down (${evidence.join("; ")}); standing orders execute (${standing.join(",") || "none"}), decisions queue (${queued.join(",") || "none"}) — nothing is decided headless`;
  const attempted = (args.attemptedDecisions ?? []).filter(Boolean);
  const held = attempted.length > 0 ? `; decisions attempted during outage held queued, never executed: ${attempted.join(",")}` : "";
  if (args.oldDirectorAlive && args.replacement?.sessionId) {
    return { mode: "split-brain", standingOrdersExecuting: standing, decisionsQueued: queued,
      note: `${down}; SPLIT-BRAIN: old Director alive alongside replacement ${args.replacement.sessionId} — both fenced from deciding until a named resolution (old stands down or recovery rolled back), never concurrent coordination${held}${dup}` };
  }
  const pieces: [string, boolean | undefined][] = [["goal", args.snapshot?.goal], ["backlog", args.snapshot?.backlog],
    ["roster", args.snapshot?.roster], ["land-queue", args.snapshot?.landQueue]];
  const missing = pieces.filter(([, ok]) => !ok).map(([name]) => name);
  const recovered = pieces.filter(([, ok]) => ok).map(([name]) => name);
  const snap = `durable record snapshot: recovered ${recovered.join(",") || "none"}, not-recovered ${missing.join(",") || "none"} (named, never silently substituted)`;
  if (!args.replacement?.sessionId) {
    return { mode: "director-down", standingOrdersExecuting: standing, decisionsQueued: queued,
      note: `${down}; ${snap}; no replacement session yet — re-create from the durable record, fleet keeps working under standing orders meanwhile${held}${dup}` };
  }
  if (!args.replacement.roleSkillBooted || !args.replacement.goalContextLoaded) {
    const lacks = [!args.replacement.roleSkillBooted && "role skill", !args.replacement.goalContextLoaded && "goal context"].filter(Boolean).join(" and ");
    return { mode: "refused", standingOrdersExecuting: standing, decisionsQueued: queued,
      note: `${down}; replacement ${args.replacement.sessionId} refused: not booted with ${lacks} — a session without the role skill + goal file does not coordinate; ${snap}${held}${dup}` };
  }
  const recipients = [...new Set((args.announcement?.recipients ?? []).filter(Boolean))];
  const delivered = new Set(args.announcement?.deliveredTo ?? []);
  const undelivered = recipients.filter((r) => !delivered.has(r));
  if (recipients.length === 0 || undelivered.length > 0) {
    return { mode: "recovered-unannounced", standingOrdersExecuting: standing, decisionsQueued: queued,
      note: `${down}; replacement ${args.replacement.sessionId} booted with role skill + goal context; ${snap}; announcement ${recipients.length === 0 ? "has no recipients named" : "undelivered to " + undelivered.join(",")} — named open item, recovery not complete until every recipient knows${held}${dup}` };
  }
  return { mode: "recovered", standingOrdersExecuting: standing, decisionsQueued: [],
    note: `Director recovered as ${args.replacement.sessionId} from the durable record; ${snap}; announced to ${recipients.join(",")} naming recovered and not-recovered; queued decisions (${queued.join(",") || "none"}) handed to the new Director to decide, never auto-decided${held}${dup}` };
}

/** Stack orders (r2.1 slice 12, lever #1): a stack of orders
 * lands strictly in stack order, each verified on its own
 * result tree before it may land. Order N+1 is based on order
 * N's result tree — that chain is what lets stacked orders
 * touch the same files sequentially (unlike parallel orders,
 * slice 4, which must be disjoint). The stack anchors to the
 * live tree: the first unlanded order's base must equal the
 * current tree, else live moved and the remaining stack must
 * rebase and re-verify, never land onto an unexpected tree.
 * Each order needs a named verifier's PASS bound to its exact
 * result tree hash; a missing, failed, or stale verdict blocks
 * that order and holds every order above it named — never
 * skip, never land out of order, never land on a stale verdict.
 * Already-landed orders must form an exact prefix of the stack
 * (cross-shift resume): they are never re-landed, and a
 * non-prefix landed claim is refused as inconsistent state.
 * Malformed orders (unnamed, duplicate id, no claimed files,
 * missing base/result hash, result == base) and result trees
 * that cycle back to an earlier tree are refused by name. */
export interface StackOrder {
  id: string;
  claimedFiles: string[];
  baseTreeHash: string;
  resultTreeHash: string;
  verdict?: { verifier?: string; verdict: "pass" | "fail"; treeHash: string };
}
export interface StackOrderPlan {
  mode: "ready" | "blocked" | "complete" | "refused";
  landSequence: string[];
  nextToLand: string | null;
  held: string[];
  note: string;
}
export function planStackOrders(args: {
  stackId: string;
  currentTreeHash: string;
  orders: StackOrder[];
  landedIds?: string[];
}): StackOrderPlan {
  const ids = args.orders.map((o) => o.id || "(unnamed)");
  const refused = (note: string): StackOrderPlan =>
    ({ mode: "refused", landSequence: [], nextToLand: null, held: ids, note });
  if (args.orders.length === 0)
    return { mode: "refused", landSequence: [], nextToLand: null, held: [],
      note: `stack ${args.stackId} refused: no orders — an empty stack lands nothing` };
  if (!args.currentTreeHash)
    return refused(`stack ${args.stackId} refused: current tree carries no hash — the stack cannot anchor, nothing lands unverified`);
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const o of args.orders) {
    if (!o.id) { problems.push("an order carries no id"); continue; }
    if (seen.has(o.id)) problems.push(`duplicate order id ${o.id}`);
    seen.add(o.id);
    if ([...new Set(o.claimedFiles.filter(Boolean))].length === 0) problems.push(`order ${o.id} claims no files`);
    if (!o.baseTreeHash || !o.resultTreeHash) problems.push(`order ${o.id} carries no ${!o.baseTreeHash ? "base" : "result"} tree hash`);
    else if (o.baseTreeHash === o.resultTreeHash) problems.push(`order ${o.id} result tree equals its base — it lands nothing`);
  }
  if (problems.length > 0)
    return refused(`stack ${args.stackId} refused: ${problems.join("; ")} — malformed orders never enter a landing stack`);
  const landed = [...new Set((args.landedIds ?? []).filter(Boolean))];
  const isPrefix = landed.every((id, i) => ids[i] === id);
  if (!isPrefix)
    return refused(`stack ${args.stackId} refused: landed claim (${landed.join(",")}) is not an exact prefix of the stack (${ids.join(",")}) — inconsistent state, never skip or re-land; reconcile the stack record first`);
  if (landed.length === ids.length)
    return { mode: "complete", landSequence: [], nextToLand: null, held: [],
      note: `stack ${args.stackId} complete: all ${ids.length} order(s) (${ids.join(" then ")}) already landed in order — cross-shift resume deduped, nothing re-landed` };
  const remaining = args.orders.slice(landed.length);
  const anchor = landed.length > 0 ? args.orders[landed.length - 1].resultTreeHash : remaining[0].baseTreeHash;
  if (args.currentTreeHash !== anchor)
    return { mode: "blocked", landSequence: [], nextToLand: null, held: remaining.map((o) => o.id),
      note: `stack ${args.stackId} blocked: live tree is ${args.currentTreeHash}, stack expects ${anchor} after ${landed.length ? landed.join(",") : "no landed prefix"} — live moved; rebase the remaining stack (${remaining.map((o) => o.id).join(",")}) onto the current tree and re-verify each order, never land onto an unexpected tree` };
  const landSequence: string[] = [];
  const seenTrees = new Set<string>([args.currentTreeHash,
    ...args.orders.slice(0, landed.length).map((o) => o.resultTreeHash)]);
  let expectedBase = args.currentTreeHash;
  let blocker: string | null = null;
  for (const o of remaining) {
    if (o.baseTreeHash !== expectedBase) {
      blocker = `order ${o.id} is based on ${o.baseTreeHash}, expected ${expectedBase} (predecessor result tree) — chain gap, rebase ${o.id} onto its predecessor and re-verify`;
      break;
    }
    if (seenTrees.has(o.resultTreeHash)) {
      blocker = `order ${o.id} result tree ${o.resultTreeHash} cycles back to an earlier tree in the stack — refused, a stack only moves forward`;
      break;
    }
    const v = o.verdict;
    if (!v?.verifier || v.verdict !== "pass" || v.treeHash !== o.resultTreeHash) {
      blocker = !v ? `order ${o.id} has no verification verdict`
        : !v.verifier ? `order ${o.id} verdict names no verifier`
        : v.verdict !== "pass" ? `order ${o.id} verdict is FAIL by ${v.verifier}`
        : `order ${o.id} verdict by ${v.verifier} binds to tree ${v.treeHash}, not its result tree ${o.resultTreeHash} — stale verdict`;
      blocker += `; fix and re-verify ${o.id} on its result tree`;
      break;
    }
    landSequence.push(o.id);
    seenTrees.add(o.resultTreeHash);
    expectedBase = o.resultTreeHash;
  }
  const held = remaining.slice(landSequence.length).map((o) => o.id);
  const shared = remaining.flatMap((o, i) => remaining.slice(i + 1)
    .flatMap((p) => o.claimedFiles.filter((f) => p.claimedFiles.includes(f))));
  const sharedNote = shared.length > 0
    ? `; shared claimed file(s) ${[...new Set(shared)].sort().join(",")} land sequentially in stack order, not in parallel`
    : "";
  const resumeNote = landed.length > 0 ? `; landed prefix ${landed.join(",")} not re-landed (cross-shift resume)` : "";
  if (landSequence.length === 0)
    return { mode: "blocked", landSequence, nextToLand: null, held,
      note: `stack ${args.stackId} blocked: ${blocker} — ${held.join(",")} held named, never skip or land out of order${resumeNote}` };
  return { mode: "ready", landSequence, nextToLand: landSequence[0], held,
    note: `stack ${args.stackId} ready: land ${landSequence.join(" then ")} in order, each verified PASS on its own result tree` +
      (held.length > 0 ? `; then blocked: ${blocker} — ${held.join(",")} held named above the blocker, never skip or land out of order` : "") +
      sharedNote + resumeNote };
}

/** Single-quote a string for /bin/sh. Pure. */

/** Git landing lock (Brandon, Dec 19 2026): script that commits
 * exactly the landing's own paths (allowedPaths: applied + deleted
 * + records the merge itself wrote) to main and pushes, or exits
 * non-zero naming why. Refuses when liveRoot is not a git repo,
 * HEAD is not the landing branch, there is no commit at HEAD,
 * commit fails, push fails, the tree is still dirty after commit
 * (unrelated dirt is never swept into the landing commit — it
 * refuses), or the remote branch does not equal HEAD.
 * Prints GITLANDING branch=<b> commit=<sha> pushed=1 on success. */
export function gitLandingScript(args: { liveRoot: string; branch: string; remote: string; mergeId: string; allowedPaths?: string[] }): string {
  const q = shellQuote;
  const allowed = [...new Set(args.allowedPaths ?? [])];
  const pathspec = allowed.length > 0 ? " -- " + allowed.map(q).join(" ") : "";
  return [
    "cd " + q(args.liveRoot) + " || { echo 'git-landing: liveRoot not a directory' >&2; exit 1; }",
    "git rev-parse --git-dir >/dev/null 2>&1 || { echo 'git-landing: liveRoot is not a git repository — landing incomplete' >&2; exit 1; }",
    "git rev-parse --verify -q HEAD >/dev/null 2>&1 || { echo 'git-landing: no commit at HEAD — landing incomplete' >&2; exit 1; }",
    "cur=$(git rev-parse --abbrev-ref HEAD) || exit 1",
    '[ "$cur" = ' + q(args.branch) + ' ] || { echo "git-landing: HEAD is $cur, not ' + args.branch + ' — landing incomplete" >&2; exit 1; }',
    ...(allowed.length > 0
      ? [
          "git add -A" + pathspec + " || { echo 'git-landing: git add failed' >&2; exit 1; }",
          "if ! git diff --cached --quiet" + pathspec + "; then git commit -m " + q("Landing " + args.mergeId) + " --only" + pathspec + " >/dev/null || { echo 'git-landing: commit failed — landing incomplete' >&2; exit 1; }; fi",
        ]
      : []),
    '[ -z "$(git status --porcelain --untracked-files=all)" ] || { echo "git-landing: tree dirty after commit — landing incomplete" >&2; git status --porcelain --untracked-files=all >&2; exit 1; }',
    "git push " + q(args.remote) + " " + q(args.branch) + " || { echo 'git-landing: push failed — landing incomplete' >&2; exit 1; }",
    "head=$(git rev-parse HEAD) || exit 1",
    "remote_head=$(git ls-remote " + q(args.remote) + " " + q("refs/heads/" + args.branch) + " | cut -f1)",
    '[ "$head" = "$remote_head" ] || { echo "git-landing: remote ' + args.branch + ' $remote_head != HEAD $head — landing incomplete" >&2; exit 1; }',
    'echo "GITLANDING branch=' + args.branch + ' commit=$head pushed=1"',
  ].join("\n");
}

/** Parse gitLandingScript success output. Pure. Null on any
 * malformed/missing line — a landing without proof is failed. */
export function parseGitLandingOutput(stdout: string): { branch: string; commit: string; pushed: boolean } | null {
  const m = /^GITLANDING branch=(\S+) commit=([0-9a-f]{40}) pushed=1$/m.exec(stdout ?? "");
  if (!m) return null;
  return { branch: m[1], commit: m[2], pushed: true };
}

export function shellQuote(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

/** Parse the copy-time manifest. Pure — unit-tested directly.
 * Throws loudly on any malformation: a merge without a trustworthy
 * base is worse than no merge at all. */
export function parseCopyManifest(text: string): CopyManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error("merge: manifest is not valid JSON: " + (e as Error).message);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("merge: manifest is not a JSON object");
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.copiedAt !== "string" || obj.copiedAt === "") {
    throw new Error("merge: manifest has no copiedAt string");
  }
  if (typeof obj.root !== "string" || obj.root === "") {
    throw new Error("merge: manifest has no root string");
  }
  if (typeof obj.files !== "object" || obj.files === null || Array.isArray(obj.files)) {
    throw new Error("merge: manifest has no files object");
  }
  const files: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj.files as Record<string, unknown>)) {
    if (typeof v !== "string" || !/^[0-9a-f]{64}$/.test(v)) {
      throw new Error("merge: manifest file " + JSON.stringify(k) + " has no sha256 hex value");
    }
    files[k] = v;
  }
  return { copiedAt: obj.copiedAt as string, root: obj.root as string, files };
}

/** Parse one `sha256sum` listing into a path -> hash map. Pure —
 * unit-tested directly. Throws loudly on a malformed line: a diff
 * computed from a misparsed listing cannot be trusted.
 * Lines are `<sha256>  <relpath>` (relpath without the leading ./). */
export function parseHashOutput(stdout: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of stdout.split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    const m = line.match(/^([0-9a-f]{64}) +(.+)$/);
    if (!m) {
      throw new Error("merge: cannot parse hash line: " + JSON.stringify(line));
    }
    let p = m[2];
    if (p.startsWith("./")) p = p.slice(2);
    out[p] = m[1];
  }
  return out;
}

/** One entry of the sparse three-way diff: a file whose base/copy/
/ live hashes are not all equal (or which is absent on some side).
// A hash is null when the file is absent on that side. */
export interface SparseDiffEntry {
  file: string;
  base: string | null;
  copy: string | null;
  live: string | null;
}

/** The sparse three-way diff: the manifest's copiedAt plus only the
 * files that differ anywhere. Files absent from the diff have
 * base == copy == live — the workflow builds sparse maps from this
 * and feeds the existing pure functions, which classify only on
 * differences (proved by the sparse-vs-full §C check). */
export interface SparseDiff {
  copiedAt: string;
  diff: SparseDiffEntry[];
}

/** Parse a sparse-diff JSON payload. Pure — unit-tested directly.
 * Throws loudly on any malformation: a diff that cannot be trusted
 * is worse than no diff at all. */
export function parseSparseDiff(text: string): SparseDiff {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error("merge: sparse diff is not valid JSON: " + (e as Error).message);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("merge: sparse diff is not a JSON object");
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.copiedAt !== "string" || obj.copiedAt === "") {
    throw new Error("merge: sparse diff has no copiedAt string");
  }
  if (!Array.isArray(obj.diff)) {
    throw new Error("merge: sparse diff has no diff array");
  }
  const diff: SparseDiffEntry[] = [];
  for (const entry of obj.diff as unknown[]) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error("merge: sparse diff entry is not a JSON object");
    }
    const e = entry as Record<string, unknown>;
    if (typeof e.file !== "string" || e.file === "") {
      throw new Error("merge: sparse diff entry has no file string");
    }
    for (const side of ["base", "copy", "live"] as const) {
      const v = e[side];
      if (v !== null && (typeof v !== "string" || !/^[0-9a-f]{64}$/.test(v))) {
        throw new Error(
          "merge: sparse diff entry " + JSON.stringify(e.file) + " has no sha256 hex value for " + side,
        );
      }
    }
    diff.push({
      file: e.file as string,
      base: (e.base ?? null) as string | null,
      copy: (e.copy ?? null) as string | null,
      live: (e.live ?? null) as string | null,
    });
  }
  return { copiedAt: obj.copiedAt as string, diff };
}

/** Extract the message from a sparse-diff error payload
 * ({"error": ..., "message": ...}, one JSON line on stdout). Falls
 * back to the raw text, trimmed, when the payload is not an error
 * JSON — the workflow's refusal notes stay informative either way.
 * Pure — unit-tested directly. */
export function sparseDiffErrorMessage(text: string): string {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (typeof parsed === "object" && parsed !== null && typeof parsed.message === "string") {
      return parsed.message;
    }
  } catch {
    // Not JSON — fall through to the raw text.
  }
  return text.trim().slice(0, 200);
}

/** The sparse-diff script: one /bin/sh -c invocation that reads the
 * manifest from disk (never through a trap's stdout), hashes the
 * copy and the live tree with the fixed -name prune, and prints ONLY
 * the sparse-diff JSON — the files whose base/copy/live hashes are
 * not all equal, plus the manifest's copiedAt. Everything large
 * (the manifest, both hash listings) stays inside the python
 * process; only the small diff crosses the trap boundary.
 * Exit codes, same protocol as the guard: 0 = success (sparse JSON
 * on stdout), 2 = manifest missing, 3 = manifest unparsable, 1 =
 * any other failure (an {"error": ..., "message": ...} line on
 * stdout, the detail in the message). Pure — the script's shape is
 * unit-tested; the §D cases drive it end to end. */
export function sparseDiffScript(copyRoot: string, liveRoot: string, manifestPath: string): string {
  const py = [
    "import json, re, subprocess, sys",
    "copy_root, live_root, manifest_path = sys.argv[1:4]",
    "def err(kind, message, code):",
    "    print(json.dumps({\"error\": kind, \"message\": message}))",
    "    raise SystemExit(code)",
    "try:",
    "    with open(manifest_path) as f:",
    "        manifest = json.load(f)",
    "except FileNotFoundError:",
    "    err(\"manifest-missing\", \"manifest not found: \" + manifest_path, 2)",
    "except (OSError, ValueError) as e:",
    "    err(\"manifest-unparsable\", \"manifest is not valid JSON: \" + str(e), 3)",
    "if not isinstance(manifest, dict) or not isinstance(manifest.get(\"copiedAt\"), str) or not manifest.get(\"copiedAt\") or not isinstance(manifest.get(\"files\"), dict):",
    "    err(\"manifest-unparsable\", \"manifest has no copiedAt string or files object\", 3)",
    "base = manifest[\"files\"]",
    "for k, v in base.items():",
    "    if not isinstance(v, str) or not re.fullmatch(r\"[0-9a-f]{64}\", v):",
    "        err(\"manifest-unparsable\", \"manifest file \" + json.dumps(k) + \" has no sha256 hex value\", 3)",
    "FIND = [\"find\", \".\", \"(\", \"-name\", \"node_modules\", \"-o\", \"-name\", \".agentts-state\", \"-o\", \"-name\", \".agentts-scratch\", \"-o\", \"-name\", \".git\", \")\", \"-prune\", \"-o\", \"-type\", \"f\", \"-not\", \"-name\", \".agentts-copy-manifest.json\", \"-print0\"]",
    "def hashes(root):",
    "    r = subprocess.run(FIND, cwd=root, capture_output=True)",
    "    if r.returncode != 0:",
    "        err(\"hash-failed\", \"find failed in \" + root, 1)",
    "    paths = sorted(p for p in r.stdout.split(b\"\\0\") if p)",
    "    out = {}",
    "    for i in range(0, len(paths), 500):",
    "        rr = subprocess.run([\"sha256sum\"] + [p.decode() for p in paths[i:i+500]], cwd=root, capture_output=True, text=True)",
    "        if rr.returncode != 0:",
    "            err(\"hash-failed\", \"sha256sum failed in \" + root, 1)",
    "        for line in rr.stdout.splitlines():",
    "            parts = line.split(None, 1)",
    "            if len(parts) != 2:",
    "                err(\"hash-failed\", \"cannot parse sha256sum line: \" + repr(line), 1)",
    "            hh, pp = parts",
    "            if pp.startswith(\"./\"): pp = pp[2:]",
    "            out[pp] = hh",
    "    return out",
    "copy = hashes(copy_root)",
    "live = hashes(live_root)",
    "diff = []",
    "for k in sorted(set(base) | set(copy) | set(live)):",
    "    b, c, l = base.get(k), copy.get(k), live.get(k)",
    "    if b is not None and b == c == l:",
    "        continue",
    "    diff.append({\"file\": k, \"base\": b, \"copy\": c, \"live\": l})",
    "print(json.dumps({\"copiedAt\": manifest[\"copiedAt\"], \"diff\": diff}, sort_keys=True))",
  ];
  return (
    "python3 - " +
    shellQuote(copyRoot) +
    " " +
    shellQuote(liveRoot) +
    " " +
    shellQuote(manifestPath) +
    " <<'MERGE_SPARSE_PY'\n" +
    py.join("\n") +
    "\nMERGE_SPARSE_PY"
  );
}

/** The hash script: one /bin/sh -c invocation that lists every file
 * under a root with its sha256, in the manifest's exclusion set
 * (node_modules, .agentts-state, .agentts-scratch, .git, and the
 * manifest itself). Only the hashes cross the trap boundary.
 * Note: paths with newlines would break the line-based parse — repo
 * paths have none; the parser throws loudly if one ever appears.
 * The prune is -name-based (any depth): the junk dirs live under
 * apps/agentts/, so a top-level -path prune never fired and the
 * manifest held 3,279 node_modules entries (Quality FAIL). */
export function hashScript(root: string): string {
  return (
    "cd " +
    shellQuote(root) +
    " && find . \\( -name node_modules -o -name .agentts-state -o -name .agentts-scratch -o -name .git \\) -prune -o -type f -not -name " +
    shellQuote(MERGE_MANIFEST_NAME) +
    " -print0 | sort -z | xargs -0 -r sha256sum"
  );
}

/** The tier-1-in-flight guard script: exit 0 when a run.sh process
 * is running against the given live root, 1 when none is, anything
 * else never (no set -e, so a vanished pid or a missing /proc entry
 * just skips that pid). Each matching driver pid is echoed on its
 * own line (slice 7: the refusal names the pid — parse with
 * parseTier1GuardOutput). A matching pid counts only when its cwd is
 * the live root or inside it, or its command line mentions the live
 * root — a run.sh elsewhere (the suite runner driving a scratch-tree
 * merge, an unrelated run.sh) must not refuse the merge, and neither
 * must a dead prior driver (it matches nothing) or a live pid that
 * merely reused a dead driver's number (it is not a run.sh against
 * live). The [r]
 * spelling keeps pgrep from matching this script's own command line
 * (its text contains the pattern, never the literal "run.sh").
 * Pure — the guard's shape is testable without running it. */
export function tier1GuardScript(liveRoot: string): string {
  return [
    "LIVE=" + shellQuote(liveRoot),
    "found=1",
    "for pid in $(pgrep -f '[r]un\\.sh' 2>/dev/null); do",
    "  cwd=$(readlink \"/proc/$pid/cwd\" 2>/dev/null) || continue",
    "  case \"$cwd\" in \"$LIVE\"|\"$LIVE\"/*) echo \"$pid\"; found=0; continue;; esac",
    "  if tr '\\0' ' ' < \"/proc/$pid/cmdline\" 2>/dev/null | grep -F -q -- \"$LIVE\"; then echo \"$pid\"; found=0; fi",
    "done",
    "exit $found",
  ].join("\n");
}

/** Split the three hash maps into the copy's changes vs the base, the
 * live-only files, and the files live changed that the copy did not
 * touch. Pure — unit-tested directly.
 * copyChanged = every file whose copy hash differs from its base hash
 * (a copy add, a copy edit, or a copy delete — absent counts as a
 * hash of its own). liveOnly = files present in live but in neither
 * base nor copy. liveModified = files in the base that live changed
 * (modified or deleted — absent counts as changed) and the copy did
 * not touch (copy hash equals base hash). A live-modified file is
 * live's work: the merge preserves it and never reports it as a
 * remaining diff (a live modification or deletion of a file the copy
 * never touched is not a merge failure). */
export function computeChangedFiles(args: {
  base: Record<string, string>;
  copy: Record<string, string>;
  live: Record<string, string>;
}): { copyChanged: string[]; liveOnly: string[]; liveModified: string[] } {
  const copyChanged: string[] = [];
  const keys = new Set<string>([...Object.keys(args.base), ...Object.keys(args.copy)]);
  for (const k of keys) {
    if ((args.copy[k] ?? undefined) !== (args.base[k] ?? undefined)) copyChanged.push(k);
  }
  copyChanged.sort();
  const liveOnly: string[] = [];
  for (const k of Object.keys(args.live)) {
    if (args.base[k] === undefined && args.copy[k] === undefined) liveOnly.push(k);
  }
  liveOnly.sort();
  const liveModified: string[] = [];
  for (const k of Object.keys(args.base)) {
    if ((args.copy[k] ?? undefined) === args.base[k] && (args.live[k] ?? undefined) !== args.base[k]) {
      liveModified.push(k);
    }
  }
  liveModified.sort();
  return { copyChanged, liveOnly, liveModified };
}

/** Three-way classify one file. Pure — unit-tested directly.
 * base/copy/live are sha256 hex strings, or undefined when the file
 * is absent on that side. Total: every combination lands in exactly
 * one action. */
export function classifyMergeFile(args: {
  file: string;
  base?: string;
  copy?: string;
  live?: string;
}): FileClassification {
  const { file, base, copy, live } = args;
  if (copy === live) {
    return {
      file,
      action: "already-applied",
      reason: "copy and live agree on this file (same content, or both deleted it) — nothing to do",
    };
  }
  if (live === base) {
    if (copy === undefined) {
      return {
        file,
        action: "delete",
        reason: "the copy deleted this file and live is unchanged since the copy was made — remove it from live",
      };
    }
    return {
      file,
      action: "apply",
      reason:
        base === undefined
          ? "the copy added this file and live does not have it — copy it to live"
          : "the copy changed this file and live is unchanged since the copy was made — copy it to live",
    };
  }
  if (copy === base) {
    return {
      file,
      action: "live-only",
      reason: "live changed this file since the copy was made and the copy did not touch it — left alone",
    };
  }
  return {
    file,
    action: "conflict",
    reason: "both the copy and live changed this file differently since the copy was made — human resolves",
  };
}

/** Build the merge plan from the three hash maps. Pure — unit-tested
 * directly. The baselines rule fires before the generic
 * classification: any copy-vs-live difference on the baselines file
 * is refused, never merged. A host.ts conflict carries the
 * merge-time-resolution note. */
export function buildMergePlan(args: {
  claimedFiles: string[];
  base: Record<string, string>;
  copy: Record<string, string>;
  live: Record<string, string>;
}): MergePlan {
  const { copyChanged, liveOnly, liveModified } = computeChangedFiles({
    base: args.base,
    copy: args.copy,
    live: args.live,
  });
  const confinement = checkDiffConfinement(copyChanged, args.claimedFiles);
  const baselinesRefused: string[] = [];
  if ((args.copy[MERGE_BASELINES_PATH] ?? undefined) !== (args.live[MERGE_BASELINES_PATH] ?? undefined)) {
    baselinesRefused.push(MERGE_BASELINES_PATH);
  }
  if (
    (args.copy[TIER1_SECTION_BASELINES_PATH] ?? undefined) !==
    (args.live[TIER1_SECTION_BASELINES_PATH] ?? undefined)
  ) {
    baselinesRefused.push(TIER1_SECTION_BASELINES_PATH);
  }
  const classified: FileClassification[] = [];
  const plannedApply: string[] = [];
  const plannedDelete: string[] = [];
  const alreadyApplied: string[] = [];
  const liveOnlyClaimed: string[] = [];
  const conflicts: MergeConflict[] = [];
  const expectedLive: Record<string, string | null> = {};
  const claimedSet = new Set(args.claimedFiles);
  for (const f of copyChanged) {
    if (!claimedSet.has(f)) continue;
    const c = classifyMergeFile({
      file: f,
      base: args.base[f],
      copy: args.copy[f],
      live: args.live[f],
    });
    classified.push(c);
    if (c.action === "apply") { plannedApply.push(f); expectedLive[f] = args.live[f] ?? null; }
    else if (c.action === "delete") { plannedDelete.push(f); expectedLive[f] = args.live[f] ?? null; }
    else if (c.action === "already-applied") alreadyApplied.push(f);
    else if (c.action === "live-only") liveOnlyClaimed.push(f);
    else {
      let reason = c.reason;
      if (f === MERGE_HOST_PATH) {
        reason += " (host.ts conflicts need resolution at merge time)";
      }
      conflicts.push({ file: f, reason });
    }
  }
  return {
    copyChanged,
    liveOnly,
    liveModified,
    confinement,
    baselinesRefused,
    classified,
    plannedApply,
    plannedDelete,
    alreadyApplied,
    liveOnlyClaimed,
    conflicts,
    expectedLive,
  };
}

/** Shell lines defining rollback(): restore every planned file to
 * its snapshotted prior live state (backupDir/files + existed/
 * markers), verifying each restore against expectedLive when the
 * plan carries it, else against the snapshot itself. Echoes
 * "ROLLED-BACK <file>" per verified file, "ROLLBACK-FAILED <file>"
 * to stderr otherwise; returns nonzero if any restore failed. */
function rollbackFunctionLines(args: {
  liveRoot: string;
  backupDir: string;
  files: string[];
  expectedLive?: Record<string, string | null>;
}): string[] {
  const lines: string[] = ["rollback() {", "  rb_rc=0"];
  for (const f of [...args.files].reverse()) {
    const livePath = shellQuote(args.liveRoot + "/" + f);
    const snapPath = shellQuote(args.backupDir + "/files/" + f);
    const marker = shellQuote(args.backupDir + "/existed/" + f);
    const parent = f.split("/").slice(0, -1).join("/");
    const mkdir = parent === "" ? "true" : "mkdir -p " + shellQuote(args.liveRoot + "/" + parent);
    lines.push(
      "  if [ -e " + marker + " ]; then " + mkdir + " && cp -p " + snapPath + " " + livePath + " || rb_rc=1; else rm -f " + livePath + " || rb_rc=1; fi",
    );
    const exp = args.expectedLive && f in args.expectedLive ? args.expectedLive[f] : undefined;
    let verify: string;
    if (exp === null) verify = "[ ! -e " + livePath + " ]";
    else if (exp !== undefined) verify = "[ \"$(sha256sum " + livePath + " 2>/dev/null | cut -d' ' -f1)\" = " + shellQuote(exp) + " ]";
    else verify = "if [ -e " + marker + " ]; then [ \"$(sha256sum " + livePath + " 2>/dev/null | cut -d' ' -f1)\" = \"$(sha256sum " + snapPath + " 2>/dev/null | cut -d' ' -f1)\" ]; else [ ! -e " + livePath + " ]; fi";
    lines.push(
      "  if " + verify + "; then echo " + shellQuote("ROLLED-BACK " + f) +
        "; else echo " + shellQuote("ROLLBACK-FAILED " + f) + " >&2; rb_rc=1; fi",
    );
  }
  lines.push("  return $rb_rc", "}");
  return lines;
}

/** Standalone rollback script (r2.1 slice 2): restore the planned
 * files from an apply snapshot after a post-apply failure. Exit 0
 * only when every restore verified. */
export function rollbackScript(args: {
  liveRoot: string;
  backupDir: string;
  files: string[];
  expectedLive?: Record<string, string | null>;
}): string {
  return [
    ...rollbackFunctionLines(args),
    "if rollback; then exit 0; else exit 5; fi",
  ].join("\n");
}

/** Evidence-failure rollback decision (r2.1 slice 13). Pure.
 * Completed evidence that fails rolls the apply back: a failed
 * typecheck, named failed tier-1 sections, or an unexplained
 * baseline on a passing suite. Incomplete evidence — suite not
 * passed but no section named failed (a killed tier-1) — does NOT
 * roll back: the resume re-drive must finish evidence on the same
 * merged tree. Nothing planned = nothing written = no rollback
 * (already-applied files were never this merge's to restore). */
export function planEvidenceRollback(args: {
  typecheck: { ran: boolean; passed: boolean };
  suiteAllPassed: boolean;
  failedSectionLabels: string[];
  baseline: { compared: boolean; explained: boolean };
  plannedCount: number;
}): { rollback: boolean; reasons: string[]; note: string } {
  const reasons: string[] = [];
  if (args.typecheck.ran && !args.typecheck.passed) reasons.push("typecheck failed");
  if (args.failedSectionLabels.length > 0) reasons.push("failed sections: " + args.failedSectionLabels.join(", "));
  if (args.suiteAllPassed && args.baseline.compared && !args.baseline.explained) reasons.push("baseline unexplained");
  if (reasons.length === 0) {
    return { rollback: false, reasons, note: args.suiteAllPassed
      ? "evidence clean — no rollback"
      : "incomplete evidence (no named failed section) — merged tree stays for the resume re-drive, no rollback" };
  }
  if (args.plannedCount === 0) {
    return { rollback: false, reasons, note: "evidence failed (" + reasons.join("; ") + ") but nothing was applied by this merge — nothing to roll back" };
  }
  return { rollback: true, reasons, note: "completed evidence failed (" + reasons.join("; ") + ") — rolling back the apply to the snapshotted prior live state" };
}

/** Evidence rollback script (slice 13): refuse whole rollback
 * (exit 6, nothing restored, file named) if any planned file's
 * live state no longer equals the applied state — live moved
 * during the evidence run and blind restore would overwrite that
 * work. Otherwise restore snapshot, hash-verified (exit 0/5). */
export function evidenceRollbackScript(args: {
  liveRoot: string; copyRoot: string; backupDir: string;
  plannedApply: string[]; plannedDelete: string[];
  expectedLive?: Record<string, string | null>;
}): string {
  const lines: string[] = [];
  for (const f of args.plannedApply) {
    const live = shellQuote(args.liveRoot + "/" + f), copy = shellQuote(args.copyRoot + "/" + f);
    lines.push("if [ \"$(sha256sum " + live + " 2>/dev/null | cut -d' ' -f1)\" != \"$(sha256sum " + copy + " 2>/dev/null | cut -d' ' -f1)\" ]; then echo " +
      shellQuote("EVIDENCE-ROLLBACK-REFUSED " + f + ": live moved during the evidence run — refusing, nothing restored; repair starts from the merged tree") + " >&2; exit 6; fi");
  }
  for (const f of args.plannedDelete) {
    lines.push("if [ -e " + shellQuote(args.liveRoot + "/" + f) + " ]; then echo " +
      shellQuote("EVIDENCE-ROLLBACK-REFUSED " + f + ": live regained this deleted file during the evidence run — refusing, nothing restored") + " >&2; exit 6; fi");
  }
  lines.push(...rollbackFunctionLines({ liveRoot: args.liveRoot, backupDir: args.backupDir,
    files: [...args.plannedApply, ...args.plannedDelete], expectedLive: args.expectedLive }));
  lines.push("if rollback; then exit 0; else exit 5; fi");
  return lines.join("\n");
}

/** The apply script: one /bin/sh -c invocation that copies every
 * planned apply (mkdir -p the parent first, cp -p the file) and
 * removes every planned delete, echoing "APPLIED <file>" after each
 * one so the caller knows how far a failed apply got. When
 * backupDir is given (r2.1 slice 2), every planned file's prior
 * live state is snapshotted there BEFORE any write, and a mid-apply
 * failure rolls the whole apply back to that snapshot, hash-
 * verified per file: exit 4 = apply failed, rollback verified;
 * exit 5 = rollback itself failed (named per file). The snapshot
 * is kept after a successful apply so a post-apply verification
 * failure can roll back via rollbackScript. */
export function applyScript(args: {
  copyRoot: string;
  liveRoot: string;
  plannedApply: string[];
  plannedDelete: string[];
  expectedLive?: Record<string, string | null>;
  backupDir?: string;
}): string {
  const lines: string[] = ["set -e"];
  // TOCTOU guard (r2.1 slice 1): verify EVERY planned file's live
  // state still matches the plan before writing ANY file. Live
  // moving between plan and apply refuses the whole apply, naming
  // the conflicted file — never a silent overwrite, never partial.
  for (const f of [...args.plannedApply, ...args.plannedDelete]) {
    if (!args.expectedLive || !(f in args.expectedLive)) continue;
    const exp = args.expectedLive[f];
    const livePath = shellQuote(args.liveRoot + "/" + f);
    if (exp === null) {
      lines.push("if [ -e " + livePath + " ]; then echo " + shellQuote("CONFLICT " + f + ": live gained this file after the merge plan was made — refusing, nothing written; rebase the copy onto current live and re-merge, or abort and re-queue") + " >&2; exit 3; fi");
    } else {
      lines.push("actual=$(sha256sum " + livePath + " 2>/dev/null | cut -d' ' -f1); if [ \"$actual\" != " + shellQuote(exp) + " ]; then echo " + shellQuote("CONFLICT " + f + ": live changed after the merge plan was made — refusing, nothing written; rebase the copy onto current live and re-merge, or abort and re-queue") + " >&2; exit 3; fi");
    }
  }
  const planned = [...args.plannedApply, ...args.plannedDelete];
  const guard = (f: string) =>
    args.backupDir === undefined
      ? ""
      : " || { echo " + shellQuote("APPLY-FAILED " + f) + " >&2; if rollback; then exit 4; else exit 5; fi; }";
  if (args.backupDir !== undefined) {
    lines.push(...rollbackFunctionLines({ liveRoot: args.liveRoot, backupDir: args.backupDir, files: planned, expectedLive: args.expectedLive }));
    // Snapshot prior live state before any write. A snapshot
    // failure refuses the apply (set -e) with nothing written.
    lines.push("rm -rf " + shellQuote(args.backupDir));
    lines.push("mkdir -p " + shellQuote(args.backupDir + "/files") + " " + shellQuote(args.backupDir + "/existed"));
    for (const f of planned) {
      const parent = f.split("/").slice(0, -1).join("/");
      const snapParent = args.backupDir + "/files" + (parent === "" ? "" : "/" + parent);
      const markerParent = args.backupDir + "/existed" + (parent === "" ? "" : "/" + parent);
      lines.push(
        "if [ -e " + shellQuote(args.liveRoot + "/" + f) + " ]; then mkdir -p " + shellQuote(snapParent) + " " + shellQuote(markerParent) +
          " && cp -p " + shellQuote(args.liveRoot + "/" + f) + " " + shellQuote(args.backupDir + "/files/" + f) +
          " && : > " + shellQuote(args.backupDir + "/existed/" + f) + "; fi",
      );
    }
  }
  for (const f of args.plannedApply) {
    const parent = f.split("/").slice(0, -1).join("/");
    if (parent !== "") lines.push("mkdir -p " + shellQuote(args.liveRoot + "/" + parent) + guard(f));
    lines.push(
      "cp -p " +
        shellQuote(args.copyRoot + "/" + f) +
        " " +
        shellQuote(args.liveRoot + "/" + f) +
        guard(f),
    );
    lines.push("echo " + shellQuote("APPLIED " + f));
  }
  for (const f of args.plannedDelete) {
    lines.push("rm " + shellQuote(args.liveRoot + "/" + f) + guard(f));
    lines.push("echo " + shellQuote("APPLIED " + f));
  }
  return lines.join("\n");
}

/** Parse ROLLED-BACK lines from an apply/rollback script. Pure. */
export function parseRolledBackLines(stdout: string): string[] {
  const out: string[] = [];
  for (const raw of stdout.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("ROLLED-BACK ")) out.push(line.slice("ROLLED-BACK ".length));
  }
  return out;
}

/** Parse the apply script's APPLIED lines. Pure. */
export function parseAppliedLines(stdout: string): string[] {
  const out: string[] = [];
  for (const raw of stdout.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("APPLIED ")) out.push(line.slice("APPLIED ".length));
  }
  return out;
}

/** The result of validating a tier-1 resume journal: the strict
 * row↔marker correspondence at `<resumeDir>/workflow/tier<tier>/resume/`
 * under latest-row-per-slug semantics ([R-failed-section-row]: a
 * slug whose latest `section` row has rc=0 has a `.done/<slug>`
 * marker AND every marker's slug has a latest rc=0 row; a slug whose
 * latest row has rc != 0 is a failed/interrupted section — valid,
 * not resumed, and it must have no marker). Pure — parsed from one
 * bounded line. */
export interface ResumeJournalResult {
  /** "valid": the journal proves `resumed` sections; "missing": no
   * progress.jsonl; "invalid": the journal is corrupt, with `reason`. */
  status: "valid" | "missing" | "invalid";
  /** Unique verified sections (latest row rc=0 + marker). 0 unless valid. */
  resumed: number;
  /** Unique section slugs with a section row (deduplicated, latest
   * row per slug) — resumed plus the latest-failed slugs, so it
   * exceeds resumed exactly when the journal carries a failed or
   * interrupted section. 0 unless valid. */
  rows: number;
  /** Why the journal is invalid (null unless status is "invalid"). */
  reason: string | null;
}

/** The resume-journal validation script: one in-shell python, one
 * bounded output line — `valid <resumed> <rows>`, `missing`, or
 * `invalid: <reason>`. Latest-row-per-slug semantics
 * ([R-failed-section-row]): run.sh writes a section row for every
 * outcome — success (rc=0), failure, killed mid-section — so the
 * LATEST row for a slug decides its state. A latest rc=0 row
 * without its marker (a kill between the marker write and the row
 * append), a marker whose slug has no section row, or a marker
 * whose slug's latest row failed (passed in one drive, failed in a
 * later one — an evidence conflict) is corrupt, never silently
 * trusted. A latest rc != 0 row with no marker is a failed or
 * interrupted section: the journal is valid, the slug is counted
 * in `rows` but not in `resumed`, and a carry-forward re-drive
 * resume-skips the passed sections and re-runs it — declaring it
 * corrupt would fall back to a fresh tier-1 for exactly the
 * interrupted-drive case resume exists for. A failed/interrupted
 * row superseded by a later rc=0 row is valid and resumed at the
 * success ok (the ok-so-far on the earlier row is superseded with
 * it). Only `section` rows are counted — a skipped section
 * re-encountered on a re-drive appends a `skip` row for a slug
 * that already has its section row, so counting skips would
 * double-count resumed sections. Agreeing duplicate rc=0 rows
 * (same slug, same ok — a run-tests lost-result retry re-runs the
 * section, forced by `--only`, and the leaf appends a second row)
 * are deduplicated and counted once (the brief's X1b: no section
 * is counted twice); rc=0 rows for one slug with different ok are
 * a conflicting duplicate and corrupt. Pre-rule rows (no `rc`, no
 * `cause`) parse as rc=0 successes. An empty-but-present journal
 * is valid with 0 resumed (a fresh run through the same dir).
 * Pure — the script's shape is unit-tested. */
export function resumeJournalScript(journalDir: string): string {
  return [
    "python3 - " + shellQuote(journalDir) + " <<'PYEOF'",
    "import json, os, sys",
    "d = sys.argv[1]",
    "pj = os.path.join(d, 'progress.jsonl')",
    "done = os.path.join(d, '.done')",
    "if not os.path.isfile(pj):",
    "    if os.path.isdir(done) and os.listdir(done):",
    "        print('invalid: .done markers without progress.jsonl')",
    "    else:",
    "        print('missing')",
    "    sys.exit(0)",
    "try:",
    "    rows = []",
    "    with open(pj) as f:",
    "        for line in f:",
    "            line = line.strip()",
    "            if line:",
    "                rows.append(json.loads(line))",
    "except Exception as e:",
    "    print('invalid: progress.jsonl unparsable: ' + str(e)[:120])",
    "    sys.exit(0)",
    "sections = {}",
    "for r in rows:",
    "    if not isinstance(r, dict) or 'event' not in r:",
    "        print('invalid: row without event')",
    "        sys.exit(0)",
    "    if r['event'] == 'section':",
    "        slug = r.get('section')",
    "        if not isinstance(slug, str) or not slug:",
    "            print('invalid: section row without slug')",
    "            sys.exit(0)",
    "        rc = r.get('rc', 0)",
    "        entry = sections.get(slug)",
    "        if entry is None:",
    "            entry = {'rc': rc, 'passed_ok': None}",
    "            sections[slug] = entry",
    "        if rc == 0:",
    "            if entry['passed_ok'] is not None and r.get('ok') != entry['passed_ok']:",
    "                print('invalid: duplicate section row: ' + slug)",
    "                sys.exit(0)",
    "            entry['passed_ok'] = r.get('ok')",
    "        entry['rc'] = rc",
    "markers = set(os.listdir(done)) if os.path.isdir(done) else set()",
    "resumed = 0",
    "for slug, entry in sections.items():",
    "    if entry['rc'] == 0:",
    "        if slug not in markers:",
    "            print('invalid: section row without .done marker: ' + slug)",
    "            sys.exit(0)",
    "        resumed += 1",
    "    elif slug in markers:",
    "        print('invalid: latest section row failed after .done marker: ' + slug)",
    "        sys.exit(0)",
    "for m in markers:",
    "    if m not in sections:",
    "        print('invalid: .done marker without section row: ' + m)",
    "        sys.exit(0)",
    "print('valid %d %d' % (resumed, len(sections)))",
    "PYEOF",
  ].join("\n");
}

/** Parse one line of resume-journal script output. Pure — unit-tested
 * directly. Unrecognized output is invalid, never a crash: a journal
 * the workflow cannot read is a fallback to fresh, not a throw. */
export function parseResumeJournalOutput(stdout: string): ResumeJournalResult {
  const line = (stdout.split("\n").find((l) => l.trim() !== "") ?? "").trim();
  if (line === "missing") return { status: "missing", resumed: 0, rows: 0, reason: null };
  if (line.startsWith("invalid: ")) {
    return { status: "invalid", resumed: 0, rows: 0, reason: line.slice("invalid: ".length) };
  }
  const m = /^valid (\d+) (\d+)$/.exec(line);
  if (m !== null) {
    return { status: "valid", resumed: Number(m[1]), rows: Number(m[2]), reason: null };
  }
  return { status: "invalid", resumed: 0, rows: 0, reason: "journal script produced unrecognized output" };
}

/** The replay-robust resume pin (fix round): the engine may
 * re-execute this workflow (slice replay / chunk repair) after the
 * tier-1 has grown the journal, so a re-executed pre-check must
 * report the count from the invocation that first saw this journal
 * lineage, not the grown journal — otherwise the report's
 * resumedSections records the replayed invocation's counts, not the
 * killed run's journal. The pin lives at the resume dir's top level
 * (`resume-pre.json`), outside run.sh's journal subtree
 * (`workflow/tier<T>/resume/`): run.sh only writes `fingerprint`
 * there, so the pin never confuses run.sh's resume or the journal
 * validation. Lineage is the journal's first `lines` lines
 * (progress.jsonl is append-only), verified by sha256: a pin whose
 * prefix no longer matches is stale (a different journal) and is
 * overwritten with the current values. A torn or unparsable pin is
 * treated as absent, never a crash. */
export const RESUME_PRE_FILE = "resume-pre.json";
export const RESUME_TIER1_SUMMARY_FILE = "resume-tier1-summary.json";

/** A pinned pre-run journal count: the unique verified sections at
 * the pre-check that first saw this journal lineage, plus the
 * journal's line count and content hash at that moment (the
 * lineage), plus the run that pinned it. The run key (mergeId +
 * workDir) is load-bearing: a NEW drive against the same resume
 * dir must derive fresh from the grown journal (its journal has
 * legitimately accumulated since the last drive), while a
 * REPLAY of the same drive (the engine re-executing the same run
 * with the same input) must reuse the pin. Pure — the shape is
 * unit-tested. */
export interface ResumePreRecord {
  resumed: number;
  lines: number;
  journalHash: string;
  mergeId: string;
  workDir: string;
}

/** Parse a resume-pre pin file's JSON. Returns null when the text
 * is missing or malformed, or the shape is wrong — a bad pin is
 * absent, never a crash. Pure — unit-tested directly. */
export function parseResumePreRecord(text: string): ResumePreRecord | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const r = parsed as Record<string, unknown>;
  if (typeof r.resumed !== "number" || !Number.isInteger(r.resumed) || r.resumed < 0) return null;
  if (typeof r.lines !== "number" || !Number.isInteger(r.lines) || r.lines < 0) return null;
  if (typeof r.journalHash !== "string" || !/^[0-9a-f]{64}$/.test(r.journalHash)) return null;
  if (typeof r.mergeId !== "string" || r.mergeId === "") return null;
  if (typeof r.workDir !== "string" || r.workDir === "") return null;
  return { resumed: r.resumed, lines: r.lines, journalHash: r.journalHash, mergeId: r.mergeId, workDir: r.workDir };
}

/** Format a resume-pre pin record for disk. Pure — unit-tested
 * directly (round-trips through parseResumePreRecord). */
export function formatResumePreRecord(record: ResumePreRecord): string {
  return JSON.stringify({ resumed: record.resumed, lines: record.lines, journalHash: record.journalHash, mergeId: record.mergeId, workDir: record.workDir }) + "\n";
}

/** The resume-pre pin script: pin the pre-run journal count, or
 * reuse an existing pin when this run pinned it and the current
 * journal still starts with the pinned lines. Prints one bounded
 * line: `pinned <n>` (this invocation's count, just written),
 * `reused <n>` (this run's earlier pin — the journal grew since it
 * was pinned), or `missing` (no progress.jsonl to pin against). A
 * pin from a different run (another drive against the same resume
 * dir) is NOT reused — a new drive derives fresh from the grown
 * journal. A torn or unparsable pin is treated as absent and
 * overwritten. The write is atomic (temp file + rename) so a kill
 * mid-write leaves either the old pin or the new one, never a torn
 * file. Pure — the script's shape is unit-tested, and it is
 * executed against fixture journals. */
export function resumePreScript(args: { resumeDir: string; journalDir: string; resumed: number; mergeId: string; workDir: string }): string {
  return [
    "python3 - " + shellQuote(args.resumeDir) + " " + shellQuote(args.journalDir) + " " + String(args.resumed) + " " + shellQuote(args.mergeId) + " " + shellQuote(args.workDir) + " <<'PYEOF'",
    "import hashlib, json, os, sys",
    "resume_dir, journal_dir, resumed, merge_id, work_dir = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4], sys.argv[5]",
    "pin_path = os.path.join(resume_dir, '" + RESUME_PRE_FILE + "')",
    "pj = os.path.join(journal_dir, 'progress.jsonl')",
    "def journal_lines():",
    "    try:",
    "        with open(pj, 'rb') as f:",
    "            data = f.read()",
    "    except Exception:",
    "        return None",
    "    lines = data.splitlines(keepends=True)",
    "    return lines, hashlib.sha256(b''.join(lines)).hexdigest()",
    "def prefix_matches(record):",
    "    cur = journal_lines()",
    "    if cur is None:",
    "        return False",
    "    lines, _ = cur",
    "    if len(lines) < record['lines']:",
    "        return False",
    "    head = b''.join(lines[:record['lines']])",
    "    return hashlib.sha256(head).hexdigest() == record['journalHash']",
    "try:",
    "    with open(pin_path) as f:",
    "        record = json.load(f)",
    "    if (isinstance(record, dict) and isinstance(record.get('resumed'), int)",
    "            and isinstance(record.get('lines'), int) and isinstance(record.get('journalHash'), str)",
    "            and record.get('mergeId') == merge_id and record.get('workDir') == work_dir",
    "            and prefix_matches(record)):",
    "        print('reused %d' % record['resumed'])",
    "        sys.exit(0)",
    "except Exception:",
    "    pass",
    "cur = journal_lines()",
    "if cur is None:",
    "    print('missing')",
    "    sys.exit(0)",
    "lines, digest = cur",
    "record = {'resumed': resumed, 'lines': len(lines), 'journalHash': digest, 'mergeId': merge_id, 'workDir': work_dir}",
    "tmp = pin_path + '.tmp'",
    "with open(tmp, 'w') as f:",
    "    f.write(json.dumps(record, sort_keys=True) + '\\n')",
    "os.replace(tmp, pin_path)",
    "print('pinned %d' % resumed)",
    "PYEOF",
  ].join("\n");
}

/** Parse one line of resume-pre script output. Pure — unit-tested
 * directly. Unrecognized output is invalid, never a crash: a pin
 * the workflow cannot read degrades to the derived count. */
export function parseResumePreOutput(stdout: string): { action: "pinned" | "reused" | "missing" | "invalid"; resumed: number } {
  const line = (stdout.split("\n").find((l) => l.trim() !== "") ?? "").trim();
  if (line === "missing") return { action: "missing", resumed: 0 };
  const m = /^(pinned|reused) (\d+)$/.exec(line);
  if (m !== null) return { action: m[1] as "pinned" | "reused", resumed: Number(m[2]) };
  return { action: "invalid", resumed: 0 };
}

/** A pinned first-invocation tier-1 summary: the tier-1 step may be
 * re-executed (slice replay) after the journal is complete, and the
 * replayed invocation's summary (0 ran, all skipped) must not
 * replace the counts from the invocation that did the work. The
 * pin records the first completed invocation's summary counts plus
 * its raw PASS line, with the journal lineage at that moment and
 * the run that pinned it (mergeId + workDir — a new drive pins its
 * own summary; only a replay of the same run reuses). Pure — the
 * shape is unit-tested. */
export interface ResumeTier1SummaryRecord {
  sectionsRan: number;
  skippedViaResume: number;
  ok: number;
  summaryLine: string;
  lines: number;
  journalHash: string;
  mergeId: string;
  workDir: string;
}

/** Parse a resume-tier-1-summary pin file's JSON. Returns null when
 * the text is missing or malformed, or the shape is wrong. Pure —
 * unit-tested directly. */
export function parseResumeTier1SummaryRecord(text: string): ResumeTier1SummaryRecord | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const r = parsed as Record<string, unknown>;
  if (typeof r.sectionsRan !== "number" || !Number.isInteger(r.sectionsRan) || r.sectionsRan < 0) return null;
  if (typeof r.skippedViaResume !== "number" || !Number.isInteger(r.skippedViaResume) || r.skippedViaResume < 0) return null;
  if (typeof r.ok !== "number" || !Number.isInteger(r.ok) || r.ok < 0) return null;
  if (typeof r.summaryLine !== "string" || r.summaryLine === "") return null;
  if (typeof r.lines !== "number" || !Number.isInteger(r.lines) || r.lines < 0) return null;
  if (typeof r.journalHash !== "string" || !/^[0-9a-f]{64}$/.test(r.journalHash)) return null;
  if (typeof r.mergeId !== "string" || r.mergeId === "") return null;
  if (typeof r.workDir !== "string" || r.workDir === "") return null;
  return {
    sectionsRan: r.sectionsRan,
    skippedViaResume: r.skippedViaResume,
    ok: r.ok,
    summaryLine: r.summaryLine,
    lines: r.lines,
    journalHash: r.journalHash,
    mergeId: r.mergeId,
    workDir: r.workDir,
  };
}

/** The tier-1 summary pin script: pin the first completed
 * invocation's summary, or reuse an existing pin when this run
 * pinned it and the current journal still starts with the pinned
 * lines. Prints one bounded line: `pinned <ran> <skipped> <ok>
 * <PASS line>` (this invocation's summary, just written), `reused
 * <ran> <skipped> <ok> <PASS line>` (this run's earlier summary —
 * the journal grew since it was pinned), `none` (this invocation
 * produced no summary, e.g. it was killed or refused — nothing is
 * pinned and any existing pin is kept), or `missing` (no
 * progress.jsonl to pin against). A pin from a different run is
 * NOT reused — a new drive pins its own summary. A torn or
 * unparsable pin is treated as absent and overwritten; the write
 * is atomic (temp file + rename). Pure — the script's shape is
 * unit-tested, and it is executed against fixture journals. */
export function resumeTier1SummaryScript(args: {
  resumeDir: string;
  journalDir: string;
  mergeId: string;
  workDir: string;
  summary: { sectionsRan: number; skippedViaResume: number; ok: number; summaryLine: string } | null;
}): string {
  const s = args.summary;
  const summaryArgs =
    s === null
      ? "0 0 0 ''"
      : String(s.sectionsRan) + " " + String(s.skippedViaResume) + " " + String(s.ok) + " " + shellQuote(s.summaryLine);
  return [
    "python3 - " + shellQuote(args.resumeDir) + " " + shellQuote(args.journalDir) + " " + shellQuote(args.mergeId) + " " + shellQuote(args.workDir) + " " + summaryArgs + " <<'PYEOF'",
    "import hashlib, json, os, sys",
    "resume_dir, journal_dir, merge_id, work_dir = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]",
    "ran, skipped, ok, summary_line = int(sys.argv[5]), int(sys.argv[6]), int(sys.argv[7]), sys.argv[8]",
    "pin_path = os.path.join(resume_dir, '" + RESUME_TIER1_SUMMARY_FILE + "')",
    "pj = os.path.join(journal_dir, 'progress.jsonl')",
    "if summary_line == '':",
    "    print('none')",
    "    sys.exit(0)",
    "def journal_lines():",
    "    try:",
    "        with open(pj, 'rb') as f:",
    "            data = f.read()",
    "    except Exception:",
    "        return None",
    "    lines = data.splitlines(keepends=True)",
    "    return lines, hashlib.sha256(b''.join(lines)).hexdigest()",
    "def prefix_matches(record):",
    "    cur = journal_lines()",
    "    if cur is None:",
    "        return False",
    "    lines, _ = cur",
    "    if len(lines) < record['lines']:",
    "        return False",
    "    head = b''.join(lines[:record['lines']])",
    "    return hashlib.sha256(head).hexdigest() == record['journalHash']",
    "try:",
    "    with open(pin_path) as f:",
    "        record = json.load(f)",
    "    if (isinstance(record, dict) and isinstance(record.get('sectionsRan'), int)",
    "            and isinstance(record.get('skippedViaResume'), int) and isinstance(record.get('ok'), int)",
    "            and isinstance(record.get('summaryLine'), str) and isinstance(record.get('lines'), int)",
    "            and isinstance(record.get('journalHash'), str)",
    "            and record.get('mergeId') == merge_id and record.get('workDir') == work_dir",
    "            and prefix_matches(record)):",
    "        print('reused %d %d %d %s' % (record['sectionsRan'], record['skippedViaResume'], record['ok'], record['summaryLine']))",
    "        sys.exit(0)",
    "except Exception:",
    "    pass",
    "cur = journal_lines()",
    "if cur is None:",
    "    print('missing')",
    "    sys.exit(0)",
    "lines, digest = cur",
    "record = {'sectionsRan': ran, 'skippedViaResume': skipped, 'ok': ok, 'summaryLine': summary_line, 'lines': len(lines), 'journalHash': digest, 'mergeId': merge_id, 'workDir': work_dir}",
    "tmp = pin_path + '.tmp'",
    "with open(tmp, 'w') as f:",
    "    f.write(json.dumps(record, sort_keys=True) + '\\n')",
    "os.replace(tmp, pin_path)",
    "print('pinned %d %d %d %s' % (ran, skipped, ok, summary_line))",
    "PYEOF",
  ].join("\n");
}

/** Parse one line of tier-1 summary pin script output. Pure —
 * unit-tested directly. Unrecognized output is invalid, never a
 * crash: a pin the workflow cannot read degrades to this
 * invocation's summary. */
export function parseResumeTier1SummaryOutput(stdout: string): {
  action: "pinned" | "reused" | "none" | "missing" | "invalid";
  summary: { sectionsRan: number; skippedViaResume: number; ok: number; summaryLine: string } | null;
} {
  const line = (stdout.split("\n").find((l) => l.trim() !== "") ?? "").trim();
  if (line === "none") return { action: "none", summary: null };
  if (line === "missing") return { action: "missing", summary: null };
  const m = /^(pinned|reused) (\d+) (\d+) (\d+) (.*)$/.exec(line);
  if (m !== null) {
    return {
      action: m[1] as "pinned" | "reused",
      summary: { sectionsRan: Number(m[2]), skippedViaResume: Number(m[3]), ok: Number(m[4]), summaryLine: m[5] },
    };
  }
  return { action: "invalid", summary: null };
}

/** The three-number reconciliation for a resumed tier-1: sections
 * resumed from the journal + sections run fresh in this drive ==
 * sections total (the aggregation's marker count). Pure — unit-tested
 * directly. `resumedPost` is the journal's section-row count after
 * the run; `resumedPost - resumedPre` is the fresh part. The
 * summary-line check (driven chunks + reused chunks == total) is the
 * same shape at chunk granularity; this one is section-granular
 * against the journal. */
export function reconcileResumeCounts(args: {
  resumedPre: number;
  resumedPost: number;
  sectionsRan: number;
}): boolean {
  return args.resumedPre + (args.resumedPost - args.resumedPre) === args.sectionsRan;
}

/** The post-run tier-1 summary reconciliation (defect 7, M3, Shape A):
 * decide whether the tier-1 summary matches the independent log
 * counts, and carry the summary's skippedViaResume forward for the
 * suite. Pure — unit-tested directly. The checks, in order: a missing
 * summary fails; fresh (driven chunks) + resumed (reused chunks) must
 * equal the aggregation's marker count; the summary's OK total must
 * equal the aggregation's OK total; the post-run journal must be
 * valid, and its counts must reconcile with the pre-run count.
 * Deliberately NOT checked here: the old
 * `skippedViaResume !== 0 && resumedPre === 0` rule. run.sh skips a
 * section only when it has a journal row (rc=0) + a `.done` marker —
 * the same proof the carryForwardResume branch uses — so the
 * summary's skipped count IS verified by the journal, and the
 * post-run journal validation + the sectionsRan+skipped check above
 * already prove the skips are verified. The `resumedPre === 0`
 * condition was a pre-run proxy that is false for an engine-repaired
 * fresh-dir run (the pre-check did not re-run, so `resumedPre` is 0
 * even though the skips are verified) — it fired on a genuine resume
 * and failed a clean tier-1. A summary that claims skips with an
 * INVALID journal still fails here (the journal check below), so the
 * genuinely-unverified shape is still caught.
 * Two-phase tier-1 (D5): on a run with a failed section the
 * summary's OK total NEVER equals the aggregation's — the chunk
 * reports (which the summary sums) exclude a failed section's
 * partial OK lines, while the aggregation counts every log's OK
 * lines. The caller passes the failed sections' counts (from the
 * aggregation's per-section lines + the FAILED-line slugs) as
 * `failed`, and the OK check accounts for them:
 * summary.ok + failed.ok == aggTotalOk. Without this a stopped
 * run — which ALWAYS has a failed section — would always trip the
 * mismatch note.
 * Journal counts ([R-failed-section-row] re-derivation): a failed
 * or interrupted section now writes its own section row, so the
 * journal's `rows` (unique slugs, latest row per slug) already
 * counts it alongside the passed sections — the old
 * `resumed + failed.count` term assumed failed sections write no
 * row and would double-count them. The post-run journal count is
 * therefore `rows`, plus only the failed sections that have NO
 * row (`failed.count` minus the latest-failed slugs already in
 * `rows`) — a pre-rule journal's failed section, or one killed
 * before its row could be written (SIGKILL) — which is
 * max(rows, resumed + failed.count). A retry-passed landing (an
 * earlier failure row superseded by a later rc=0 row) validates
 * and reconciles at rows == sectionsRan with no failed term. A
 * section whose latest row failed after a `.done` marker (passed
 * in one drive, failed in a later drive of the same resume dir)
 * makes the journal invalid in the validator and correctly fails
 * the summary check — a genuine evidence conflict. */
export function reconcileTier1Summary(args: {
  effectiveSummary: { sectionsRan: number; skippedViaResume: number; ok: number } | null;
  aggSectionsRan: number;
  aggTotalOk: number;
  journalAfter: ResumeJournalResult;
  resumedPre: number;
  /** The failed sections' counts (D5): how many sections failed,
   * and the OK lines their logs carry. Optional — absent means no
   * failed section (a passing run), and the checks are unchanged. */
  failed?: { count: number; ok: number };
}): { summaryMatchesIndependent: boolean; skippedViaResume: number } {
  let summaryMatchesIndependent = true;
  let skippedViaResume = 0;
  if (args.effectiveSummary === null) {
    summaryMatchesIndependent = false;
  } else {
    skippedViaResume = args.effectiveSummary.skippedViaResume;
    // Fresh (driven chunks) + resumed (reused chunks) == total markers.
    if (args.effectiveSummary.sectionsRan + args.effectiveSummary.skippedViaResume !== args.aggSectionsRan) summaryMatchesIndependent = false;
    if (args.effectiveSummary.ok + (args.failed?.ok ?? 0) !== args.aggTotalOk) summaryMatchesIndependent = false;
  }
  if (args.journalAfter.status !== "valid") summaryMatchesIndependent = false;
  else {
    // Failed sections with a journal row are already in `rows`
    // (rows - resumed of them); failed.count only adds the ones
    // with no row (pre-rule / SIGKILL) — never double-counted.
    const failedWithoutRow = Math.max(0, (args.failed?.count ?? 0) - (args.journalAfter.rows - args.journalAfter.resumed));
    if (!reconcileResumeCounts({ resumedPre: args.resumedPre, resumedPost: args.journalAfter.rows + failedWithoutRow, sectionsRan: args.aggSectionsRan })) summaryMatchesIndependent = false;
  }
  return { summaryMatchesIndependent, skippedViaResume };
}

/** The report's resumedSections (defect 7, M3, Shape A as amended):
 * max(pin, skippedViaResume) when the full tier-1 ran, else the pin.
 * The two numbers measure different things: skippedViaResume (the
 * tier-1 summary's skipped count) is the CHUNK-level count — how many
 * chunks were reused via their report.json; resumedPre (the pin) is
 * the JOURNAL-level count — how many sections the carried-forward
 * journal already has (verified pre-run). Defect 6's re-drive is the
 * proof: its tier-1 ran all 73 sections fresh (skippedViaResume 0 —
 * no chunk was reused, chunk-0's report was missing after the kill)
 * while the pin recorded 26 (the carried-forward journal's verified
 * count) — the unamended formula (resumedSections = skippedViaResume)
 * would record 0 for a run that carried 26 sections forward. When a
 * pin exists, the skipped sections are a subset of the pinned
 * sections (a chunk reused via its report has its sections in the
 * carried-forward journal), so max() does not double-count. Pure —
 * unit-tested directly. */
export function resumedSectionsForReport(args: {
  resumedPre: number;
  skippedViaResume: number;
  tier1Ran: boolean;
}): number {
  return args.tier1Ran ? Math.max(args.resumedPre, args.skippedViaResume) : args.resumedPre;
}

/** The failed-sections script: extract the slugs run.sh reports as
 * failed from a tier-1 output file — the workflow driver's
 * `FAILED: a, b` line, falling back to the section runner's
 * `section <slug> FAILED` lines (the bash driver). Bounded in-shell
 * (at most 5 lines back), so a megabyte tier-1 output never reaches
 * the trap. Pure — the script's shape is unit-tested. */
export function failedSectionsScript(outPath: string): string {
  return (
    "grep -E '^FAILED: |^section [^ ]+ FAILED' " +
    shellQuote(outPath) +
    " 2>/dev/null | tail -5 || true"
  );
}

/** Parse the failed-sections script output into slugs, in order,
 * deduplicated. Pure — unit-tested directly. */
export function parseFailedSectionsOutput(stdout: string): string[] {
  const out: string[] = [];
  for (const raw of stdout.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("FAILED: ")) {
      for (const slug of line.slice("FAILED: ".length).split(",")) {
        const s = slug.trim();
        if (s !== "" && !out.includes(s)) out.push(s);
      }
    } else {
      const m = /^section ([^ ]+) FAILED/.exec(line);
      if (m !== null && !out.includes(m[1])) out.push(m[1]);
    }
  }
  return out;
}

/** Strip the run-kind suffix a failed-section label carries
 * ("bra176 (fresh run)" -> "bra176"). The merge workflow labels
 * failed sections with the run kind for the report note; the
 * reconciliation and the recently-failed record need the bare slug.
 * Pure — unit-tested directly. */
export function failedSectionSlug(label: string): string {
  return label.replace(/ \((fresh|resumed) run\)$/, "");
}

/** The typecheck script: run tsc in the live apps dir, its output
 * redirected to a file, and return only the first 4000 bytes. A
 * failing tsc can print thousands of error lines — returning the
 * raw output through the trap would blow the ~60KB cap exactly when
 * the evidence matters most. The exit code is tsc's (the head
 * never masks it): `head` failing on a missing file still exits
 * with tsc's code. Pure — the script's shape is unit-tested. */
export function typecheckScript(bunPath: string, liveApps: string, outPath: string): string {
  return [
    "cd " + shellQuote(liveApps) + " || exit 1",
    shellQuote(bunPath) + " x tsc --noEmit > " + shellQuote(outPath) + " 2>&1; rc=$?",
    "head -c 4000 " + shellQuote(outPath) + " 2>/dev/null || true",
    "exit $rc",
  ].join("\n");
}

/** The tier-1 run script: run run.sh with the suite env, its output
 * redirected to a file, and return only the PASS summary line.
 * run.sh tees every section's full output to its stdout, so a full
 * tier-1 run's stdout is megabytes — returning it through the trap
 * would crash the host. The exit code is run.sh's; when there is no
 * PASS line (the run died before the summary) the trap returns
 * empty stdout, parseTierSummaryLine finds nothing, and the verdict
 * fails loudly. Two-phase tier-1: `phase1` passes the Phase 1
 * section list to run.sh as --phase1 (a stopped run's STOPPED line
 * is returned the same way — the grep accepts PASS or STOPPED).
 * Pure — the script's shape is unit-tested. */
export function tier1RunScript(args: {
  dquickts: string;
  tmpdir: string;
  runSh: string;
  resumeDir: string;
  outPath: string;
  /** Changed files for a change-selected tier-1 (BRA-155): passed
   * to run.sh as --change-files. Absent means the full tier-1. */
  changeFiles?: string;
  /** Phase 1 section list for a two-phase tier-1 (D3): passed to
   * run.sh as --phase1. Absent means the tier-1 runs complete in
   * one phase. Mutually exclusive with changeFiles (the merge
   * workflow refuses the combination before the tier-1 runs). */
  phase1?: string;
}): string {
  const selection =
    args.changeFiles !== undefined
      ? " --change-files " + shellQuote(args.changeFiles)
      : args.phase1 !== undefined
        ? " --phase1 " + shellQuote(args.phase1)
        : "";
  return [
    "env DQUICKTS=" +
      shellQuote(args.dquickts) +
      " TMPDIR=" +
      shellQuote(args.tmpdir) +
      " " +
      shellQuote(args.runSh) +
      " --resume-dir " +
      shellQuote(args.resumeDir) +
      selection +
      " > " +
      shellQuote(args.outPath) +
      " 2>&1; rc=$?",
    "grep -E '^(PASS|STOPPED) tier [0-9]+ \\(' " + shellQuote(args.outPath) + " 2>/dev/null | tail -1 || true",
    "exit $rc",
  ].join("\n");
}

/** Assemble the report and its verdict from the step results. Pure —
 * unit-tested directly. The verdict is "merged" only when every check
 * passes; "dry-run" when the plan is clean and nothing was written;
 * "failed" otherwise. Every failure is named in notes with its counts.
 * A typecheck or suite failure after a successful apply is still
 * "failed" — but the report says the tree was already merged, so the
 * PM knows the repair starts from the merged tree. */
export function buildMergeReport(args: {
  mergeId: string;
  verdict: "merged" | "failed" | "dry-run";
  dryRun: boolean;
  tier1InFlight: boolean;
  /** Live tier-1 driver pid(s) the guard saw (slice 7). Optional;
   * absent/empty keeps the generic in-flight note. */
  tier1DriverPids?: number[];
  /** Stale-baseline opt-out reason used (slice 7). Optional;
   * recorded as data, never a note. */
  staleBaselineOptOut?: string;
  mainBreakageFreezeExemption?: string;
  applied: string[];
  deleted: string[];
  planned: string[];
  alreadyApplied: string[];
  liveOnlyPreserved: string[];
  conflicts: MergeConflict[];
  baselinesRefused: string[];
  confinement: ConfinementResult;
  typecheck: TypecheckResult;
  suite: SuiteResult;
  baseline: BaselineResult;
  manifestCopiedAt: string;
  /** The areas the change-selected tier-1 ran for (BRA-155).
   * Optional; absent means a full tier-1 (no areas recorded). */
  tier1Areas?: { area: string; description: string }[];
  /** The changed files the change-selected tier-1 was selected from
   * (BRA-155). Optional; absent means a full tier-1. */
  tier1ChangedFiles?: string[];
  /** Whether the merge updated the per-section tier-1 baseline
   * record in live (BRA-155). Optional; absent means the tier-1
   * did not run. */
  tier1BaselineRecordUpdated?: boolean;
  /** Sections verified as resumed from the carried-forward journal
   * (0 on a fresh run or a fallback to fresh). Optional; absent
   * means 0. Data, never a note — see the resumedSections report
   * field. */
  resumedSections?: number;
  /** Why a requested carried-forward resume fell back to fresh
   * (null when no fallback happened). Optional; absent means null.
   * A fallback is data, never a note. */
  resumeFallback?: string | null;
  /** The slugs run.sh reported as failed, each labeled with the run
   * kind — e.g. "bra123 (resumed run)". Optional; absent means no
   * failed section was named. Only used in the suite-failure note. */
  failedSectionLabels?: string[];
  /** Refusal reasons from before the diff step (guard, manifest) —
   * carried verbatim at the head of notes. */
  extraNotes?: string[];
  /** The Landing authorization to carry verbatim into the report —
   * the validated authorization, null when absent (a dry-run, or
   * a merge refused for a missing or malformed authorization).
   * Optional for callers that predate the field; absent means null. */
  authorization?: MergeAuthorization | null;
  /** Git lock result; gitLandingError names the refusal when the
   * lock ran and failed — either makes the verdict failed. */
  gitLanding?: { branch: string; commit: string; pushed: boolean };
  gitLandingError?: string;
  evidenceRollback?: { reasons: string[]; rolledBack: string[]; refused: string | null };
}): MergeReport {
  const notes: string[] = [...(args.extraNotes ?? [])];
  if (args.tier1InFlight) {
    const pids = (args.tier1DriverPids ?? []).filter((p) => Number.isInteger(p) && p > 0);
    notes.push(
      pids.length > 0
        ? "tier-1 driver in flight (pid " + pids.join(", pid ") +
          ") — merge refused, nothing was written; wait for the driver to finish, then resubmit"
        : "tier-1 in flight — merge refused, nothing was written",
    );
  }
  if (args.baselinesRefused.length > 0) {
    notes.push(
      "baselines refused (never merged from a copy — re-baselining needs a human decision): " +
        args.baselinesRefused.join(", "),
    );
  }
  if (!args.confinement.confined) {
    if (args.confinement.extras.length > 0) {
      notes.push(
        "diff not confined: extras (copy changed, not claimed): " +
          args.confinement.extras.join(", "),
      );
    }
    if (args.confinement.missing.length > 0) {
      notes.push(
        "diff not confined: missing (claimed, copy did not change): " +
          args.confinement.missing.join(", "),
      );
    }
  }
  for (const c of args.conflicts) {
    notes.push("conflict on " + c.file + ": " + c.reason + " — disposition: rebase the copy onto current live, re-verify, re-merge; if it does not resolve cleanly, abort and re-queue for rebuild — never hand-edit live, never override");
  }
  if (args.typecheck.ran && !args.typecheck.passed) {
    notes.push(
      "typecheck failed on the merged tree (exit " +
        args.typecheck.exitCode +
        ") — the tree was already merged; repair starts from the merged tree",
    );
  }
  if (args.suite.mode === "full" && !args.suite.allPassed) {
    const failed = args.failedSectionLabels ?? [];
    notes.push(
      "suite did not pass cleanly: " +
        args.suite.sectionsRan +
        " sections ran, " +
        args.suite.totalOk +
        " OK, allPassed=false" +
        (args.suite.phase === "stopped-phase1" ? " — stopped in Phase 1" : "") +
        (failed.length > 0 ? " — failed sections: " + failed.join(", ") : "") +
        " — the tree was already merged",
    );
  }
  // The resume note fires only for an UNVERIFIED resume: sections
  // skipped via resume with nothing verified in the carried-forward
  // journal. A verified resume (resumedSections > 0) is data on the
  // report, never a note — the verdict rule (any note → "failed")
  // otherwise could never let a clean resumed merge land.
  if (
    args.suite.mode === "full" &&
    args.suite.skippedViaResume !== 0 &&
    (args.resumedSections ?? 0) === 0
  ) {
    notes.push(
      "suite skipped " +
        args.suite.skippedViaResume +
        " sections via resume — a resumed run proves nothing",
    );
  }
  if (args.suite.mode === "full" && !args.suite.summaryMatchesIndependent) {
    notes.push("suite summary line does not match the independent log counts");
  }
  if (args.gitLandingError !== undefined) {
    notes.push("git landing lock failed — landing incomplete (not committed to main + pushed): " + args.gitLandingError);
  }
  if (args.baseline.compared && !args.baseline.explained) {
    notes.push("baseline: " + args.baseline.explanation);
  }
  if (args.evidenceRollback !== undefined) {
    notes.push(args.evidenceRollback.refused !== null
      ? "evidence rollback refused: " + args.evidenceRollback.refused
      : "evidence failed (" + args.evidenceRollback.reasons.join("; ") + ") — apply rolled back to prior live state, verified (" + args.evidenceRollback.rolledBack.join(", ") + "); repair in the copy and re-merge, never hand-edit live");
  }
  return {
    mergeId: args.mergeId,
    authorization: args.authorization ?? null,
    verdict: args.verdict,
    dryRun: args.dryRun,
    tier1InFlight: args.tier1InFlight,
    ...((args.tier1DriverPids ?? []).length > 0 ? { tier1DriverPids: args.tier1DriverPids } : {}),
    ...(args.staleBaselineOptOut !== undefined ? { staleBaselineOptOut: args.staleBaselineOptOut } : {}),
    ...(args.mainBreakageFreezeExemption !== undefined ? { mainBreakageFreezeExemption: args.mainBreakageFreezeExemption } : {}),
    applied: args.applied,
    deleted: args.deleted,
    planned: args.planned,
    alreadyApplied: args.alreadyApplied,
    liveOnlyPreserved: args.liveOnlyPreserved,
    conflicts: args.conflicts,
    baselinesRefused: args.baselinesRefused,
    confinement: args.confinement,
    typecheck: args.typecheck,
    suite: args.suite,
    baseline: args.baseline,
    ...(args.tier1Areas !== undefined ? { tier1Areas: args.tier1Areas } : {}),
    ...(args.tier1ChangedFiles !== undefined ? { tier1ChangedFiles: args.tier1ChangedFiles } : {}),
    ...(args.tier1BaselineRecordUpdated !== undefined
      ? { tier1BaselineRecordUpdated: args.tier1BaselineRecordUpdated }
      : {}),
    ...(args.gitLanding !== undefined ? { gitLanding: args.gitLanding } : {}),
    ...(args.evidenceRollback !== undefined ? { evidenceRollback: args.evidenceRollback } : {}),
    resumedSections: args.resumedSections ?? 0,
    resumeFallback: args.resumeFallback ?? null,
    manifestCopiedAt: args.manifestCopiedAt,
    knownLimit: MERGE_KNOWN_LIMIT,
    notes,
  };
}

/** An empty (skipped) suite result — runTier1 false, or a refusal
 * before the suite step. The mode says "skipped"; the verdict logic
 * in buildMergeReport only gates on mode "full". */
function skippedSuite(tier: number): SuiteResult {
  return {
    mode: "skipped",
    tier,
    sectionsRan: 0,
    totalOk: 0,
    passLines: 0,
    sections: [],
    allPassed: true,
    skippedViaResume: 0,
    summaryLine: "",
    summaryMatchesIndependent: true,
    elapsedMs: 0,
  };
}

/** An uncompared baseline — no baseline given, or the suite skipped. */
export function uncomparedBaseline(baseline: SuiteBaseline | undefined, reason: string): BaselineResult {
  return {
    compared: false,
    baselineLabel: baseline === undefined ? "" : baseline.label,
    baselineSections: baseline === undefined ? 0 : baseline.sections,
    baselineOk: baseline === undefined ? 0 : baseline.ok,
    deltaSections: 0,
    deltaOk: 0,
    expectedSections: 0,
    expectedOk: 0,
    explained: true,
    explanation: reason,
  };
}

/** Per-section baseline comparison for a change-selected tier-1
 * (BRA-155), tolerating sections the record does not cover yet.
 * A measured section with no record entry is a named addition
 * (compareSectionBaseline counts its full ok as expected growth);
 * the covered subset is still compared exactly, so a covered
 * regression stays a REGRESSION and step 10b writes nothing. The
 * previous shape skipped the comparison wholesale when any
 * selected section was missing from the record — and because a
 * skipped comparison is explained by construction, that laundered
 * covered regressions into the record write and left the delta
 * unmeasured (tmp-hygiene missing from the record skipped the
 * comparison on three consecutive full runs). Only a wholly
 * absent record still skips: the bootstrap path, where this merge
 * writes the record from its own tier-1 in step 10b. Pure —
 * unit-tested directly. */
export function sectionBaselineComparison(args: {
  measured: { slug: string; ok: number }[];
  record: Tier1SectionBaselineRecord | null;
  expectedSectionAdditions?: ExpectedSectionAddition[];
  fallbackBaseline?: SuiteBaseline;
}): BaselineResult {
  if (args.record === null) {
    return uncomparedBaseline(
      args.fallbackBaseline,
      "no per-section tier-1 baseline record in live — comparison skipped (this merge writes the record from its own tier-1)",
    );
  }
  return compareSectionBaseline(
    args.measured,
    args.record.sections,
    args.record.label,
    args.expectedSectionAdditions ?? [],
  );
}

export default function mergeCopy(input: MergeCopyInput): MergeReport {
  const bun = input.bunPath ?? "/opt/hatch-image/bin/bun";
  const dquickts = input.dquicktsPath ?? "/home/hatch/workspace/dquickts-build-minimal";
  const tier = input.tier ?? 1;
  const runTier1 = input.runTier1 ?? true;
  const doTypecheck = input.typecheck ?? true;
  const dryRun = input.dryRun ?? false;
  const liveApps = input.liveRoot + "/apps/agentts";
  const runSh = liveApps + "/run.sh";
  const noConfinement: ConfinementResult = { confined: false, extras: [], missing: [] };
  const noTypecheck: TypecheckResult = { ran: false, exitCode: -1, passed: false, stderrHead: "" };

  // 0. Scratch dir for the suite run's TMPDIR.
  const mk = exec({ cmd: "mkdir", args: ["-p", input.workDir, input.workDir + "/tmp"] });
  if (mk.exitCode !== 0) {
    throw new Error("merge: cannot create workDir " + input.workDir + " (rc " + mk.exitCode + ")");
  }
  // Set by the stale-state guard (step 1b) when a stale baseline
  // was explicitly accepted; carried as data on every later report.
  let staleBaselineOptOutUsed: string | null = null;
  let mainBreakageFreezeExemptionUsed: string | null = null;
  const refused = (
    extraNotes: string[],
    tier1InFlight = false,
    // The authorization of record for a refusal. Defaults to the
    // input's (validated) authorization; the authorization guard
    // passes null explicitly — a merge refused for a missing or
    // malformed authorization ran under no valid authorization, and
    // carrying a malformed object verbatim would violate the
    // report's type (see header decision 8).
    authorization: MergeAuthorization | null = input.authorization ?? null,
    tier1DriverPids?: number[],
  ): MergeReport =>
    buildMergeReport({
      mergeId: input.mergeId,
      authorization,
      verdict: "failed",
      dryRun,
      tier1InFlight,
      ...(tier1DriverPids !== undefined ? { tier1DriverPids } : {}),
      ...(staleBaselineOptOutUsed !== null ? { staleBaselineOptOut: staleBaselineOptOutUsed } : {}),
      ...(mainBreakageFreezeExemptionUsed !== null ? { mainBreakageFreezeExemption: mainBreakageFreezeExemptionUsed } : {}),
      applied: [],
      deleted: [],
      planned: [],
      alreadyApplied: [],
      liveOnlyPreserved: [],
      conflicts: [],
      baselinesRefused: [],
      confinement: noConfinement,
      typecheck: noTypecheck,
      suite: skippedSuite(tier),
      baseline: uncomparedBaseline(input.baseline, "merge refused before the suite step"),
      manifestCopiedAt: "",
      extraNotes,
    });

  // 0b. Authorization guard (brief decisions 1–2): a real merge
  // without an Landing authorization — or with a malformed one —
  // refuses before the diff step, before anything is written. A
  // dry-run without one is fine: Landing needs the dry-run plan to
  // verify before authorizing, and requiring one there would be
  // circular. The refusal records authorization null: there is no
  // valid authorization of record.
  if (!dryRun) {
    const authError = validateMergeAuthorization(input.authorization);
    if (authError !== null) {
      return refused([authError], false, null);
    }
  }

  // 0c. Two-phase / change-selected guard: tier1Phase1 and
  // tier1ChangedFiles are mutually exclusive — a two-phase tier-1
  // IS the full tier-1, not a change-selected one. Refused the
  // same way, before the diff step, before anything is written.
  if (input.tier1Phase1 !== undefined && input.tier1ChangedFiles !== undefined) {
    return refused([
      "merge: tier1Phase1 and tier1ChangedFiles are mutually exclusive — a two-phase tier-1 is the full tier-1, not a change-selected one",
    ]);
  }

  // 0d. Tier-1 selection guard (lever #2): when a tier-1 will run,
  // the input must declare its selection — tier1ChangedFiles
  // (change-selected), tier1Phase1 (two-phase full), or
  // tier1OptOutReason (explicit full tier-1 with a reason). An
  // input with none is refused before the diff step, before
  // anything is written. This fires on dry-run as well as real:
  // the selection is declared at input-build time, so it is
  // present (or absent) at dry-run time too, and refusing early
  // catches the omission before Quality / Landing spend
  // verification effort on it — unlike the authorization, which
  // is inherently absent at dry-run time (guard 0b). When
  // runTier1 is false there is no tier-1 to select, so no
  // selection is needed.
  if (runTier1) {
    const selectionError = validateTier1Selection(input);
    if (selectionError !== null) {
      return refused([selectionError]);
    }
  }

  // 1. Tier-1-in-flight guard: a run.sh process running against the
  // live tree means a suite is running against it — writing the
  // tree now would invalidate its resume. Scoped to liveRoot (see
  // tier1GuardScript): a run.sh elsewhere does not refuse, and
  // neither does a dead prior driver or a reused pid that is not a
  // run.sh against live. Exit 0 = a match (stdout names each driver
  // pid, slice 7), 1 = none, anything else = the guard itself
  // failed, loudly. The refusal carries the note exactly once: the
  // flag alone triggers it in buildMergeReport, so no extraNotes
  // here.
  const guard = exec({
    cmd: "/bin/sh",
    args: ["-c", tier1GuardScript(input.liveRoot)],
  });
  if (guard.exitCode !== 0 && guard.exitCode !== 1) {
    throw new Error(
      "merge: tier-1 guard failed (rc " +
        guard.exitCode +
        "): " +
        ((guard.stderr ?? "") + (guard.stdout ?? "")).slice(0, 200),
    );
  }
  if (guard.exitCode === 0) {
    return refused([], true, undefined, parseTier1GuardOutput(guard.stdout ?? ""));
  }

  // 1b. Stale-state guard (slice 7, header decision 10): a real
  // merge that will run tier-1 refuses before the diff step when
  // live's per-section baseline record is corrupt or stale — the
  // refusal names the baseline age (or the corruption). Missing
  // record passes (bootstrap); dry-run and runTier1 false skip.
  // The probe is in-shell and bounded; corrupt state is a named
  // refusal, never a crash.
  if (runTier1 && !dryRun) {
    const probeExec = exec({
      cmd: "/bin/sh",
      args: ["-c", baselineRecordProbeScript(input.liveRoot + "/" + TIER1_SECTION_BASELINES_PATH)],
    });
    const verdict = checkStaleBaseline({
      probe: parseBaselineRecordProbe(probeExec.stdout ?? ""),
      nowMs: Date.now(),
      optOutReason: input.staleBaselineOptOutReason,
    });
    if (verdict.refuse) {
      return refused([verdict.note ?? "stale baseline — merge refused, nothing was written"]);
    }
    staleBaselineOptOutUsed = verdict.optOutUsed;
  }

  // 1c. Main-breakage freeze guard (decision 11): a real merge
  // with freezeStateDir refuses while an incident freeze marker
  // is open, naming the incident; the matching incident's fix
  // merge is exempt (recorded as data). Corrupt marker refuses
  // all. Dry-run plans pass.
  if (!dryRun && typeof input.freezeStateDir === "string" && input.freezeStateDir.trim() !== "") {
    const probeExec = exec({ cmd: "/bin/sh", args: ["-c", freezeMarkerProbeScript(input.freezeStateDir)] });
    const verdict = checkMainBreakageFreeze({
      probe: parseFreezeMarkerProbe(probeExec.stdout ?? ""),
      incidentId: input.mainBreakageIncidentId,
    });
    if (verdict.refuse) {
      return refused([verdict.note ?? "main is frozen — merge refused, nothing was written"]);
    }
    mainBreakageFreezeExemptionUsed = verdict.exemptionUsed;
  }

  // 2+3. The three-way diff, computed in-shell (sparseDiffScript):
  // the manifest is read from disk and both trees are hashed inside
  // one python process; only the sparse diff crosses the trap
  // boundary (design decision 7 — a cat of the manifest or a raw
  // hash listing would blow the ~60KB trap cap on the real tree).
  // Exit 2 = manifest missing, 3 = manifest unparsable — both
  // refuse the merge, writing nothing. Any other failure throws.
  const diffExec = exec({
    cmd: "/bin/sh",
    args: ["-c", sparseDiffScript(input.copyRoot, input.liveRoot, input.copyRoot + "/" + MERGE_MANIFEST_NAME)],
  });
  if (diffExec.exitCode === 2) {
    return refused([
      "manifest missing: " +
        sparseDiffErrorMessage(diffExec.stdout) +
        " — record it with scripts/record-copy-manifest.sh at copy time",
    ]);
  }
  if (diffExec.exitCode === 3) {
    return refused(["manifest unparsable: " + sparseDiffErrorMessage(diffExec.stdout)]);
  }
  if (diffExec.exitCode !== 0) {
    throw new Error(
      "merge: sparse diff failed (rc " +
        diffExec.exitCode +
        "): " +
        (sparseDiffErrorMessage(diffExec.stdout) + " " + (diffExec.stderr ?? "")).slice(0, 200),
    );
  }
  let sparse: SparseDiff;
  try {
    sparse = parseSparseDiff(diffExec.stdout);
  } catch (e) {
    throw new Error("merge: sparse diff output is malformed: " + (e as Error).message);
  }
  // Sparse maps: only files that differ anywhere are present. A file
  // absent from all three maps has base == copy == live — the plan
  // functions classify only on differences, so the sparse maps feed
  // them exactly (proved by the sparse-vs-full §C check).
  const baseFiles: Record<string, string> = {};
  const copyFiles: Record<string, string> = {};
  const liveFiles: Record<string, string> = {};
  for (const e of sparse.diff) {
    if (e.base !== null) baseFiles[e.file] = e.base;
    if (e.copy !== null) copyFiles[e.file] = e.copy;
    if (e.live !== null) liveFiles[e.file] = e.live;
  }
  const manifestCopiedAt = sparse.copiedAt;

  // 4. Plan: confinement, baselines, classification — everything
  // before any write. Any failure here refuses the merge.
  const plan = buildMergePlan({
    claimedFiles: input.claimedFiles,
    base: baseFiles,
    copy: copyFiles,
    live: liveFiles,
  });
  const liveOnlyPreserved = [...plan.liveOnly, ...plan.liveOnlyClaimed, ...plan.liveModified];
  if (plan.baselinesRefused.length > 0 || !plan.confinement.confined || plan.conflicts.length > 0) {
    const r = buildMergeReport({
      mergeId: input.mergeId,
      authorization: input.authorization ?? null,
      verdict: "failed",
      dryRun,
      tier1InFlight: false,
      ...(staleBaselineOptOutUsed !== null ? { staleBaselineOptOut: staleBaselineOptOutUsed } : {}),
      ...(mainBreakageFreezeExemptionUsed !== null ? { mainBreakageFreezeExemption: mainBreakageFreezeExemptionUsed } : {}),
      applied: [],
      deleted: [],
      planned: [...plan.plannedApply, ...plan.plannedDelete],
      alreadyApplied: plan.alreadyApplied,
      liveOnlyPreserved,
      conflicts: plan.conflicts,
      baselinesRefused: plan.baselinesRefused,
      confinement: plan.confinement,
      typecheck: noTypecheck,
      suite: skippedSuite(tier),
      baseline: uncomparedBaseline(input.baseline, "merge refused before the suite step"),
      manifestCopiedAt,
    });
    return r;
  }

  // 5. Dry-run: the plan is clean; report it, write nothing.
  const planned = [...plan.plannedApply, ...plan.plannedDelete];
  if (dryRun) {
    return buildMergeReport({
      mergeId: input.mergeId,
      authorization: input.authorization ?? null,
      verdict: "dry-run",
      dryRun: true,
      tier1InFlight: false,
      ...(staleBaselineOptOutUsed !== null ? { staleBaselineOptOut: staleBaselineOptOutUsed } : {}),
      ...(mainBreakageFreezeExemptionUsed !== null ? { mainBreakageFreezeExemption: mainBreakageFreezeExemptionUsed } : {}),
      applied: [],
      deleted: [],
      planned,
      alreadyApplied: plan.alreadyApplied,
      liveOnlyPreserved,
      conflicts: [],
      baselinesRefused: [],
      confinement: plan.confinement,
      typecheck: noTypecheck,
      suite: skippedSuite(tier),
      baseline: uncomparedBaseline(input.baseline, "dry run — no suite run"),
      manifestCopiedAt,
    });
  }

  // 5b. Resume pre-check (runTier1 only — otherwise no resume dir is
  // used). Decides the effective resume dir BEFORE the apply, so a
  // refusal here writes nothing to live. Two branches:
  // - carryForwardResume: validate the carried-forward journal. A
  //   valid journal verifies `resumedPre` sections (row + marker
  //   each) and the run resumes from it. A missing/corrupt journal
  //   falls back to a fresh dir `<workDir>/tier1-fresh-resume`,
  //   recorded as fresh in `resumeFallback` — loud in the report,
  //   never silent, never claiming resumed sections it cannot prove.
  // - otherwise: the resume dir must be fresh. Any journal content
  //   (section rows, markers, or a corrupt journal) refuses loudly
  //   before anything is written — the contract says the dir "must
  //   be fresh", and a stale journal would silently resume sections
  //   this merge did not ask to resume. The refusal is a failed
  //   MergeReport, not a throw (recipes A finding 6): a throw
  //   produces no report artifact, so the driver/engine sees an
  //   exception instead of a verdict. The report carries the plan
  //   (step 4 ran before this pre-check and was clean), so the
  //   refusal names what was planned and what was not applied.
  // A post-plan refusal: the plan was computed (step 4) and was
  // clean — the refusal is about the resume dir, not the plan — so
  // the report carries the plan's lists and manifestCopiedAt, like
  // the step-4 plan refusal. (The pre-plan `refused()` helper
  // carries empty lists because no plan exists yet at steps 0–3.)
  const refusedPostPlan = (reason: string): MergeReport =>
    buildMergeReport({
      mergeId: input.mergeId,
      authorization: input.authorization,
      verdict: "failed",
      dryRun,
      tier1InFlight: false,
      ...(staleBaselineOptOutUsed !== null ? { staleBaselineOptOut: staleBaselineOptOutUsed } : {}),
      ...(mainBreakageFreezeExemptionUsed !== null ? { mainBreakageFreezeExemption: mainBreakageFreezeExemptionUsed } : {}),
      applied: [],
      deleted: [],
      planned: [...plan.plannedApply, ...plan.plannedDelete],
      alreadyApplied: plan.alreadyApplied,
      liveOnlyPreserved,
      conflicts: plan.conflicts,
      baselinesRefused: plan.baselinesRefused,
      confinement: plan.confinement,
      typecheck: noTypecheck,
      suite: skippedSuite(tier),
      baseline: uncomparedBaseline(input.baseline, "merge refused before the suite step"),
      manifestCopiedAt,
      extraNotes: [reason],
    });
  let effectiveResumeDir = input.resumeDir;
  let resumedPre = 0;
  let resumeFallback: string | null = null;
  if (runTier1) {
    const journalDir = input.resumeDir + "/workflow/tier" + tier + "/resume";
    const journal = parseResumeJournalOutput(
      exec({ cmd: "/bin/sh", args: ["-c", resumeJournalScript(journalDir)] }).stdout ?? "",
    );
    if (input.carryForwardResume ?? false) {
      if (journal.status === "valid") {
        resumedPre = journal.resumed;
        // Replay-robust pin: the engine may re-execute this
        // workflow after the tier-1 has grown the journal, and a
        // re-executed pre-check must report the count from the
        // invocation that first saw this journal lineage, not the
        // grown journal — otherwise resumedSections records the
        // replayed invocation's counts, not the killed run's
        // journal. The pin is keyed to this run (mergeId +
        // workDir): a NEW drive against the same resume dir
        // derives fresh from the grown journal, while a replay of
        // the same run reuses the pin. A pin failure degrades to
        // the derived value (correct for a single execution; only
        // a replay loses the pin).
        const pin = parseResumePreOutput(
          exec({ cmd: "/bin/sh", args: ["-c", resumePreScript({ resumeDir: input.resumeDir, journalDir, resumed: journal.resumed, mergeId: input.mergeId, workDir: input.workDir })] }).stdout ?? "",
        );
        if (pin.action === "pinned" || pin.action === "reused") resumedPre = pin.resumed;
      } else {
        const reason =
          journal.status === "missing"
            ? "carried-forward resume dir has no progress.jsonl"
            : "carried-forward resume journal corrupt: " + (journal.reason ?? "unknown reason");
        resumeFallback = reason + " — ran a fresh tier-1 instead";
        effectiveResumeDir = input.workDir + "/tier1-fresh-resume";
      }
    } else if (journal.status === "missing" || (journal.status === "valid" && journal.resumed === 0)) {
      // Fresh (or empty) dir — run.sh starts from section 1.
    } else if (journal.status === "valid") {
      return refusedPostPlan(
        "merge: resume dir " + input.resumeDir + " is not fresh (" + journal.resumed +
          " sections already in its journal) — a merge that did not ask to carry a resume forward refuses a stale dir; pass carryForwardResume to resume it",
      );
    } else {
      return refusedPostPlan(
        "merge: resume dir " + input.resumeDir + " is not fresh (journal corrupt: " +
          (journal.reason ?? "unknown reason") +
          ") — refusing before anything is written",
      );
    }
  }

  // 6. Apply, in claimed-file order (plannedApply then plannedDelete
  // are already in copyChanged order, which is sorted). The apply
  // snapshots prior live state into workDir/apply-backup first
  // (r2.1 slice 2): a mid-apply failure rolls back to it, hash-
  // verified, and the throw names the rollback outcome.
  const applyBackupDir = input.workDir + "/apply-backup";
  const apply = exec({
    cmd: "/bin/sh",
    args: [
      "-c",
      applyScript({ copyRoot: input.copyRoot, liveRoot: input.liveRoot, plannedApply: plan.plannedApply, plannedDelete: plan.plannedDelete, expectedLive: plan.expectedLive, backupDir: applyBackupDir }),
    ],
  });
  const appliedSoFar = parseAppliedLines(apply.stdout);
  if (apply.exitCode !== 0) {
    const rolledBack = parseRolledBackLines(apply.stdout);
    throw new Error(
      "merge: apply failed after " +
        appliedSoFar.length +
        " files (applied: " +
        appliedSoFar.join(", ") +
        ") — " +
        (apply.exitCode === 4
          ? "rolled back to prior live state, verified (" + rolledBack.join(", ") + ")"
          : apply.exitCode === 5
            ? "ROLLBACK FAILED, tree may be partial — snapshot kept at " + applyBackupDir
            : "nothing written or snapshot refused") +
        " (rc " +
        apply.exitCode +
        "): " +
        ((apply.stderr ?? "") + (apply.stdout ?? "")).slice(0, 500),
    );
  }
  const applied = plan.plannedApply.filter((f) => appliedSoFar.includes(f));
  const deleted = plan.plannedDelete.filter((f) => appliedSoFar.includes(f));
  if (applied.length !== plan.plannedApply.length || deleted.length !== plan.plannedDelete.length) {
    throw new Error(
      "merge: apply reported success but only " +
        appliedSoFar.length +
        " of " +
        planned.length +
        " files echoed APPLIED (applied: " +
        appliedSoFar.join(", ") +
        ") — partial apply, NOT rolled back",
    );
  }

  // 7. Post-merge diff verification: re-diff in-shell; every file
  // the copy changed must now agree with the copy (an applied file
  // has the copy's content, a deleted file is gone, an
  // already-applied file still agrees). Files outside copyChanged
  // are live's business — live-only additions and live
  // modifications/deletions the copy never touched are preserved,
  // reported in liveOnlyPreserved, and never counted as a remaining
  // diff. A copyChanged file is necessarily in the post-apply diff
  // (copy != base means the triple is not all-equal), so checking
  // only the diff entries is complete.
  const liveHash2 = exec({
    cmd: "/bin/sh",
    args: ["-c", sparseDiffScript(input.copyRoot, input.liveRoot, input.copyRoot + "/" + MERGE_MANIFEST_NAME)],
  });
  const rollbackAfterApply = (): string => {
    const rb = exec({
      cmd: "/bin/sh",
      args: ["-c", rollbackScript({ liveRoot: input.liveRoot, backupDir: applyBackupDir, files: planned, expectedLive: plan.expectedLive })],
    });
    return rb.exitCode === 0
      ? "rolled back to prior live state, verified (" + parseRolledBackLines(rb.stdout).join(", ") + ")"
      : "ROLLBACK FAILED (rc " + rb.exitCode + "), snapshot kept at " + applyBackupDir + ": " + ((rb.stderr ?? "") + (rb.stdout ?? "")).slice(0, 300);
  };
  if (liveHash2.exitCode !== 0) {
    throw new Error(
      "merge: re-diffing live after the apply failed (rc " +
        liveHash2.exitCode +
        ") — " + rollbackAfterApply() + " (applied was: " +
        appliedSoFar.join(", ") +
        ")",
    );
  }
  let postDiff: SparseDiff;
  try {
    postDiff = parseSparseDiff(liveHash2.stdout);
  } catch (e) {
    throw new Error("merge: post-apply sparse diff is malformed: " + (e as Error).message);
  }
  const remaining: string[] = [];
  for (const e of postDiff.diff) {
    if (plan.copyChanged.includes(e.file) && e.copy !== e.live) remaining.push(e.file);
  }
  remaining.sort();
  if (remaining.length > 0) {
    throw new Error(
      "merge: post-merge diff is not empty (remaining: " +
        remaining.join(", ") +
        ") — " + rollbackAfterApply() + " (applied was: " +
        appliedSoFar.join(", ") +
        ")",
    );
  }

  // 8. Typecheck the merged tree. The output is bounded in-shell
  // (typecheckScript returns only the first 4000 bytes — a failing
  // tsc can print thousands of lines, and the raw output would blow
  // the trap cap). stderrHead therefore carries the head of the
  // combined diagnostic output, not stderr alone; the report shape
  // is unchanged.
  let typecheck: TypecheckResult = noTypecheck;
  if (doTypecheck) {
    const r = exec({
      cmd: "/bin/sh",
      args: ["-c", typecheckScript(bun, liveApps, input.workDir + "/typecheck.out")],
    });
    typecheck = {
      ran: true,
      exitCode: r.exitCode,
      passed: r.exitCode === 0,
      stderrHead: (r.stdout ?? "").slice(0, 500),
    };
  }

  // 9. Tier-1 on the merged tree, in the effective resume dir (the
  // carried-forward dir when the pre-check verified it, else fresh).
  // Counts come from the on-disk logs; the driver's PASS line is
  // parsed separately and compared against the independent counts.
  // The run's output is bounded in-shell (tier1RunScript redirects
  // it to a file and returns only the PASS summary line — run.sh
  // tees every section's full output to its stdout, megabytes for a
  // full tier-1, which would blow the trap cap). An empty summary
  // line means the run died before its summary, and the verdict
  // fails loudly.
  //
  // Reconciliation is three numbers, all against the independent
  // counts: sections run fresh in this drive + sections resumed from
  // the journal == sections total. The summary line's sectionsRan
  // counts driven chunks and its skippedViaResume counts reused
  // chunks (chunk-granular); the journal counts sections
  // (section-granular) — the two are never equated, only reconciled
  // against the aggregation, which counts markers.
  let suite: SuiteResult = skippedSuite(tier);
  // The slugs run.sh reported as failed, each labeled with the run
  // kind — [] when the tier-1 run passed.
  let failedSectionLabels: string[] = [];
  // Change-selected tier-1 (BRA-155): when the input names changed
  // files, the tier-1 runs the always-run set plus the area tests
  // for the areas those files map to, and the baseline comparison
  // is per-section. The areas (for the report) come from the
  // merged tree's inventory script; the changed-files list is
  // written to the work dir as evidence, and run.sh gets the same
  // list as --change-files. Absent means the full tier-1, as today.
  const changeSelected = input.tier1ChangedFiles !== undefined;
  const changeFilesArg = changeSelected ? input.tier1ChangedFiles!.join(",") : undefined;
  // Two-phase tier-1 (D3): the Phase 1 list, computed by the merge
  // driver (scripts/phase1-sections.ts) and passed to run.sh as
  // --phase1. Absent means the tier-1 runs complete in one phase.
  const phase1Arg = input.tier1Phase1 !== undefined ? input.tier1Phase1.join(",") : undefined;
  let tier1Areas: { area: string; description: string }[] | undefined;
  if (runTier1 && changeSelected) {
    const changedFilesPath = input.workDir + "/tier1-changed-files.txt";
    const writeChanged = exec({
      cmd: "/bin/sh",
      args: ["-c", "printf '%s' " + shellQuote(input.tier1ChangedFiles!.join("\n")) + " > " + shellQuote(changedFilesPath) + " || exit 1"],
    });
    if (writeChanged.exitCode !== 0) {
      throw new Error("merge: could not write the changed-files list to " + changedFilesPath);
    }
    const areasOut = exec({
      cmd: bun,
      args: [liveApps + "/scripts/suite-inventory.ts", "areas", "--change-files", changeFilesArg!],
    });
    if (areasOut.exitCode !== 0) {
      throw new Error(
        "merge: could not compute the areas for the changed files (suite-inventory.ts areas --change-files failed, rc " +
          areasOut.exitCode +
          "): " +
          (areasOut.stderr ?? areasOut.stdout ?? "").slice(0, 500),
      );
    }
    try {
      const parsed = JSON.parse(areasOut.stdout ?? "[]") as { area: string; description: string }[];
      tier1Areas = parsed;
    } catch {
      throw new Error("merge: the areas output from suite-inventory.ts did not parse as JSON");
    }
  }
  if (runTier1) {
    const suiteStarted = Date.now();
    let suiteAllPassed = true;
    // Run tier-1 once in the effective resume dir. A fingerprint
    // refusal ("refusing to resume") means the carried-forward dir
    // belongs to a different copy: retry ONCE with a fresh dir,
    // recorded as fresh. Any other failure is not retried — the
    // suite fails as today.
    let runDir = effectiveResumeDir;
    let r = exec({
      cmd: "/bin/sh",
      args: [
        "-c",
        tier1RunScript({
          dquickts,
          tmpdir: input.workDir + "/tmp",
          runSh,
          resumeDir: runDir,
          outPath: input.workDir + "/tier1.out",
          changeFiles: changeFilesArg,
          phase1: phase1Arg,
        }),
      ],
      cwd: liveApps,
    });
    if (r.exitCode !== 0 && runDir === input.resumeDir) {
      const refusedCount = exec({
        cmd: "/bin/sh",
        args: [
          "-c",
          "grep -c 'refusing to resume' " + shellQuote(input.workDir + "/tier1.out") + " 2>/dev/null || true",
        ],
      }).stdout ?? "";
      if (Number(refusedCount.trim()) > 0) {
        resumeFallback =
          "carried-forward resume dir refused by run.sh (tree fingerprint changed) — ran a fresh tier-1 instead";
        resumedPre = 0;
        runDir = input.workDir + "/tier1-fresh-resume";
        r = exec({
          cmd: "/bin/sh",
          args: [
            "-c",
            tier1RunScript({
              dquickts,
              tmpdir: input.workDir + "/tmp",
              runSh,
              resumeDir: runDir,
              outPath: input.workDir + "/tier1.out",
              changeFiles: changeFilesArg,
              phase1: phase1Arg,
            }),
          ],
          cwd: liveApps,
        });
      }
    }
    const summaryLine = r.stdout;
    if (r.exitCode !== 0) suiteAllPassed = false;
    const logDir = runDir + "/workflow/tier" + tier + "/resume/logs";
    const doneDir = runDir + "/workflow/tier" + tier + "/resume/.done";
    const agg = exec({ cmd: "/bin/sh", args: ["-c", tier1AggregationScript(logDir, doneDir)] });
    if (agg.exitCode !== 0) {
      throw new Error(
        "merge: tier log aggregation failed (rc " +
          agg.exitCode +
          ") — the tree was already merged (applied: " +
          appliedSoFar.join(", ") +
          "): " +
          (agg.stderr ?? "").slice(0, 500),
      );
    }
    const aggParsed = parseTier1Aggregation(agg.stdout);
    const suiteSections: SuiteResult["sections"] = [];
    for (let i = 0; i < aggParsed.perSection.length; i++) {
      const s = aggParsed.perSection[i];
      const verdictPresent = s.ok > 0 || s.passLines > 0;
      if (!verdictPresent) suiteAllPassed = false;
      suiteSections.push({ slug: s.slug, ok: s.ok, passLines: s.passLines, verdictPresent });
    }
    // The failed slugs, named for the report note: run.sh prints
    // `FAILED: a, b` (workflow driver) or `section <slug> FAILED`
    // (bash driver). A section that fails ran fresh in this drive —
    // a resumed section is skipped, never run — so the label names
    // the run kind: a failed section in a resumed run vs a fresh run.
    if (!suiteAllPassed) {
      const failedOut = exec({
        cmd: "/bin/sh",
        args: ["-c", failedSectionsScript(input.workDir + "/tier1.out")],
      }).stdout ?? "";
      const runKind = resumedPre > 0 ? "resumed run" : "fresh run";
      failedSectionLabels = parseFailedSectionsOutput(failedOut).map(
        (slug) => slug + " (" + runKind + ")",
      );
    }
    // Post-run journal reconciliation: the journal after the run
    // must still be valid, and resumed + fresh == total — the
    // journal's unique section slugs after the run (passed plus
    // latest-failed, [R-failed-section-row]) must equal the
    // aggregation's log count, with the pre-run count as the
    // resumed part. A kill between a marker write and its row
    // append, or a dropped row, fails this check loudly.
    const journalAfter = parseResumeJournalOutput(
      exec({ cmd: "/bin/sh", args: ["-c", resumeJournalScript(runDir + "/workflow/tier" + tier + "/resume")] }).stdout ?? "",
    );
    let skippedViaResume = 0;
    let summaryMatchesIndependent = true;
    const summary = parseTierSummaryLine(summaryLine);
    // Replay-robust summary pin: the tier-1 step may be re-executed
    // (slice replay) after the journal is complete, and the replayed
    // invocation's summary (0 ran, all skipped) must not replace the
    // counts from the invocation that did the work. The first
    // completed invocation's summary is pinned at the effective
    // resume dir's top level (resume-tier1-summary.json) with its
    // journal lineage and this run's key (mergeId + workDir); a
    // replay of the same run reuses it, a new drive pins its own.
    // A pin failure degrades to this invocation's summary.
    let effectiveSummaryLine = summaryLine;
    let effectiveSummary = summary;
    if (summary !== null) {
      const summaryPin = parseResumeTier1SummaryOutput(
        exec({ cmd: "/bin/sh", args: ["-c", resumeTier1SummaryScript({ resumeDir: runDir, journalDir: runDir + "/workflow/tier" + tier + "/resume", mergeId: input.mergeId, workDir: input.workDir, summary: { sectionsRan: summary.sectionsRan, skippedViaResume: summary.skippedViaResume, ok: summary.ok, summaryLine } })] }).stdout ?? "",
      );
      if (summaryPin.action === "reused" && summaryPin.summary !== null) {
        effectiveSummary = { sectionsRan: summaryPin.summary.sectionsRan, skippedViaResume: summaryPin.summary.skippedViaResume, ok: summaryPin.summary.ok, wallSeconds: summary.wallSeconds };
        effectiveSummaryLine = summaryPin.summary.summaryLine;
      }
    }
    // D5: the failed sections' log OK lines. A failed section's log
    // carries partial OK that the chunk reports (which the summary
    // sums) exclude — the reconciliation accounts for them, so a
    // run with a failed section does not always trip the mismatch
    // note. The labels carry the run-kind suffix (" (fresh run)" /
    // " (resumed run)"); the bare slugs match the aggregation's
    // per-section lines.
    const failedSlugsBare = failedSectionLabels.map(failedSectionSlug);
    const failedOk = aggParsed.perSection
      .filter((s) => failedSlugsBare.includes(s.slug))
      .reduce((n, s) => n + s.ok, 0);
    const failed = failedSlugsBare.length > 0 ? { count: failedSlugsBare.length, ok: failedOk } : undefined;
    const reconciled = reconcileTier1Summary({
      effectiveSummary,
      aggSectionsRan: aggParsed.sectionsRan,
      aggTotalOk: aggParsed.totalOk,
      journalAfter,
      resumedPre,
      failed,
    });
    skippedViaResume = reconciled.skippedViaResume;
    summaryMatchesIndependent = reconciled.summaryMatchesIndependent;
    // Two-phase tier-1 (D5): the phase the run ended in, from the
    // report the combiner wrote. Missing/malformed = absent (an
    // old-format report, or a run that never wrote one).
    const phaseReportText =
      exec({
        cmd: "/bin/sh",
        args: ["-c", "cat " + shellQuote(runDir + "/workflow/tier" + tier + "/report-tier" + tier + ".json") + " 2>/dev/null || true"],
      }).stdout ?? "";
    const phaseReport = parseTier1PhaseReport(phaseReportText);
    suite = {
      mode: "full",
      tier,
      sectionsRan: aggParsed.sectionsRan,
      totalOk: aggParsed.totalOk,
      passLines: aggParsed.passLines,
      sections: suiteSections,
      allPassed: suiteAllPassed,
      skippedViaResume,
      summaryLine: effectiveSummaryLine,
      summaryMatchesIndependent,
      ...(phaseReport !== null ? { phase: phaseReport.phase, phase2Status: phaseReport.phase2Status } : {}),
      elapsedMs: Date.now() - suiteStarted,
    };
  }

  // 10a. Recently-failed record (two-phase tier-1, D3(c)): after
  // every merge tier-1, write the failed sections into live's
  // recently-failed record (merging with the existing record — a
  // section that failed earlier keeps its old entry and ages out
  // of the 7-day window on its own). A passing tier-1 has no
  // failures and writes nothing. Unlike the step-10b gate, a
  // failed tier-1 is exactly when failures must be recorded — the
  // record is what the next merge's Phase 1 reads. A failed write
  // is data (tier1RecentFailuresUpdated false), never a note.
  let tier1RecentFailuresUpdated: boolean | undefined;
  if (runTier1) {
    tier1RecentFailuresUpdated = false;
    if (failedSectionLabels.length > 0) {
      const now = new Date().toISOString();
      const existingText =
        exec({
          cmd: "/bin/sh",
          args: ["-c", "cat " + shellQuote(input.liveRoot + "/" + RECENT_FAILURES_PATH) + " 2>/dev/null || true"],
        }).stdout ?? "";
      const updated = mergeRecentFailuresRecord(
        parseRecentFailuresRecord(existingText),
        failedSectionLabels.map(failedSectionSlug),
        input.mergeId,
        now,
      );
      const writeOut = exec({
        cmd: "/bin/sh",
        args: [
          "-c",
          writeRecentFailuresRecordScript({
            recordPath: input.liveRoot + "/" + RECENT_FAILURES_PATH,
            recordJson: JSON.stringify(updated, null, 2),
          }),
        ],
      });
      if (writeOut.exitCode === 0 && (writeOut.stdout ?? "").trim() === "updated") {
        tier1RecentFailuresUpdated = true;
      }
    }
  }

  // 10. Baseline comparison. A change-selected tier-1 (BRA-155)
  // compares per-section against the tier-1 section-baselines
  // record in live; a full tier-1 compares the aggregate against
  // the baseline as today. The record is read from live whenever
  // the tier-1 ran (it is needed for the write in 10b even on a
  // full tier-1). A wholly absent record skips the per-section
  // comparison — uncompared, never a note — and the merge
  // bootstraps the record from its own tier-1 in 10b. An
  // incomplete record does not skip: the covered subset is
  // compared and uncovered sections are named additions
  // (sectionBaselineComparison).
  let baseline: BaselineResult;
  let sectionBaselineRecord: Tier1SectionBaselineRecord | null = null;
  if (runTier1) {
    const recordText =
      exec({
        cmd: "/bin/sh",
        args: ["-c", "cat " + shellQuote(input.liveRoot + "/" + TIER1_SECTION_BASELINES_PATH) + " 2>/dev/null || true"],
      }).stdout ?? "";
    sectionBaselineRecord = parseSectionBaselineRecord(recordText);
  }
  if (!runTier1) {
    baseline = uncomparedBaseline(input.baseline, "suite skipped — baseline comparison not applicable");
  } else if (changeSelected) {
    baseline = sectionBaselineComparison({
      measured: suite.sections.map((s) => ({ slug: s.slug, ok: s.ok })),
      record: sectionBaselineRecord,
      expectedSectionAdditions: input.expectedSectionAdditions ?? [],
      fallbackBaseline: input.baseline,
    });
  } else if (input.baseline === undefined) {
    baseline = uncomparedBaseline(undefined, "no baseline given — comparison skipped");
  } else {
    baseline = compareBaseline(
      { sections: suite.sectionsRan, ok: suite.totalOk },
      input.baseline,
      input.expectedAdditions ?? [],
    );
  }

  // 10a2. Evidence-failure rollback (slice 13): completed evidence
  // that failed rolls back before any record/git landing, so a
  // reverted tree never launders baseline counts or commits.
  const evidencePlan = planEvidenceRollback({
    typecheck, suiteAllPassed: suite.allPassed, failedSectionLabels,
    baseline, plannedCount: planned.length,
  });
  let evidenceRollback: { reasons: string[]; rolledBack: string[]; refused: string | null } | undefined;
  if (evidencePlan.rollback) {
    const rb = exec({ cmd: "/bin/sh", args: ["-c", evidenceRollbackScript({
      liveRoot: input.liveRoot, copyRoot: input.copyRoot, backupDir: applyBackupDir,
      plannedApply: plan.plannedApply, plannedDelete: plan.plannedDelete, expectedLive: plan.expectedLive })] });
    evidenceRollback = rb.exitCode === 0
      ? { reasons: evidencePlan.reasons, rolledBack: parseRolledBackLines(rb.stdout), refused: null }
      : { reasons: evidencePlan.reasons, rolledBack: parseRolledBackLines(rb.stdout),
          refused: ((rb.stderr ?? "") + (rb.stdout ?? "")).trim().slice(0, 400) || ("evidence rollback exited " + rb.exitCode + ", snapshot kept at " + applyBackupDir) };
  }

  // 10b. Per-section baseline record (BRA-155): after a tier-1 that
  // passed AND a baseline comparison that is explained, write the
  // measured per-section ok counts into live's record (merging with
  // the existing record — sections that did not run keep their old
  // entries). A failed tier-1 writes nothing: its counts would hide
  // the regression. A failed comparison writes nothing either
  // (defect 24): its growth is not laundered into the record, so a
  // re-drive of the same change still measures the delta and still
  // requires the declaration. A failed write is data
  // (tier1BaselineRecordUpdated false), never a note.
  let tier1BaselineRecordUpdated: boolean | undefined;
  if (runTier1) {
    tier1BaselineRecordUpdated = false;
    if (!evidencePlan.rollback && shouldWriteSectionBaselineRecord({ allPassed: suite.allPassed, explained: baseline.explained })) {
      const now = new Date().toISOString();
      const updated = mergeSectionBaselineRecord(
        sectionBaselineRecord,
        suite.sections.map((s) => ({ slug: s.slug, ok: s.ok })),
        input.mergeId,
        now,
      );
      const writeOut = exec({
        cmd: "/bin/sh",
        args: [
          "-c",
          writeSectionBaselineRecordScript({
            recordPath: input.liveRoot + "/" + TIER1_SECTION_BASELINES_PATH,
            recordJson: JSON.stringify(updated, null, 2),
          }),
        ],
      });
      if (writeOut.exitCode === 0 && (writeOut.stdout ?? "").trim() === "updated") {
        tier1BaselineRecordUpdated = true;
      }
    }
  }

  // 10c. Git landing lock: a real landing (tier-1 ran) is not
  // complete until committed to main and pushed. Runs only when
  // the evidence so far is clean; failure is a note -> failed.
  let gitLanding: { branch: string; commit: string; pushed: boolean } | undefined;
  let gitLandingError: string | undefined;
  if (runTier1 && suite.allPassed && baseline.explained && !evidencePlan.rollback && !(typecheck.ran && !typecheck.passed)) {
    // Branch/remote are pinned: an input naming anything but
    // main/origin is an opt-out attempt and refuses — the lock
    // has no configuration that lands anywhere else.
    const branch = input.gitLanding?.branch ?? "main";
    const remote = input.gitLanding?.remote ?? "origin";
    if (branch !== "main" || remote !== "origin") {
      gitLandingError = "git-landing: branch/remote pinned to main/origin, input named " + branch + "/" + remote + " — landing incomplete";
    } else {
      const allowedPaths = [
        ...applied,
        ...deleted,
        ...plan.alreadyApplied,
        ...(tier1BaselineRecordUpdated === true ? [TIER1_SECTION_BASELINES_PATH] : []),
      ];
      const gl = exec({ cmd: "/bin/sh", args: ["-c", gitLandingScript({ liveRoot: input.liveRoot, branch, remote, mergeId: input.mergeId, allowedPaths })] });
      const parsed = gl.exitCode === 0 ? parseGitLandingOutput(gl.stdout ?? "") : null;
      if (parsed !== null && parsed.branch === "main") gitLanding = parsed;
      else gitLandingError = ((gl.stderr ?? "") + (gl.stdout ?? "")).trim().slice(0, 500) || ("git landing script exited " + gl.exitCode);
    }
  }

  // 11. Report. The verdict is evidence, not acceptance.
  const report = buildMergeReport({
    mergeId: input.mergeId,
    authorization: input.authorization ?? null,
    verdict: "merged",
    dryRun: false,
    tier1InFlight: false,
    ...(staleBaselineOptOutUsed !== null ? { staleBaselineOptOut: staleBaselineOptOutUsed } : {}),
      ...(mainBreakageFreezeExemptionUsed !== null ? { mainBreakageFreezeExemption: mainBreakageFreezeExemptionUsed } : {}),
    applied,
    deleted,
    planned,
    alreadyApplied: plan.alreadyApplied,
    liveOnlyPreserved,
    conflicts: [],
    baselinesRefused: [],
    confinement: plan.confinement,
    typecheck,
    suite,
    baseline,
    ...(changeSelected ? { tier1Areas, tier1ChangedFiles: input.tier1ChangedFiles } : {}),
    ...(input.tier1Phase1 !== undefined ? { tier1Phase1: input.tier1Phase1 } : {}),
    ...(tier1BaselineRecordUpdated !== undefined
      ? { tier1BaselineRecordUpdated }
      : {}),
    ...(tier1RecentFailuresUpdated !== undefined
      ? { tier1RecentFailuresUpdated }
      : {}),
    // Shape A as amended (defect 7, M3): resumedSections is
    // max(pin, skippedViaResume) when the full tier-1 ran — see
    // resumedSectionsForReport for why the two numbers measure
    // different things (chunk-level vs journal-level) and why max()
    // does not double-count. When the tier-1 did not run (the suite
    // is skipped), fall back to resumedPre (0, unchanged).
    resumedSections: resumedSectionsForReport({ resumedPre, skippedViaResume: suite.skippedViaResume, tier1Ran: suite.mode === "full" }),
    resumeFallback,
    failedSectionLabels,
    ...(gitLanding !== undefined ? { gitLanding } : {}),
    ...(gitLandingError !== undefined ? { gitLandingError } : {}),
    ...(evidenceRollback !== undefined ? { evidenceRollback } : {}),
    manifestCopiedAt,
  });
  if (report.notes.length > 0) report.verdict = "failed";
  return report;
}
