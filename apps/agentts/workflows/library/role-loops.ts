// role-loops.ts — the per-role thread tables for the role
// process loops (the BRA-216 umbrella: PM, Implementation,
// Quality, Landing, Fleet Ops, Knowledge).
//
// Shape (settled by the role-loops brief, do not re-decide):
// the six loops share one implementation — the generic
// role-loop skeleton (leadLoop in workflows/library/
// lead-loop.ts). Each role's loop is a named configuration
// of it: a per-role thread table as data in the run input +
// a per-role boot skill. This file carries the tables (data)
// and the builder that turns a table into a LeadLoopInput.
// It carries NO loop engine, NO interrupt machinery, and NO
// focused-workflow re-implementation — a loop that
// re-implements a focused workflow instead of calling into
// it has misunderstood the brief.
//
// One role per build: this file starts with the PM entry
// only. The other five roles' entries are added by their
// own builds (each build appends its entry + its test + its
// skill; the builder and the skeleton are shared). The
// Landing entry (second) was added by the Landing loop
// build; the Fleet Ops entry (third) was added by the Fleet
// Ops loop build; the Implementation entry (fourth) was
// added by the Implementation loop build; the Quality entry
// (fifth) was added by the Quality loop build; the Knowledge
// entry (sixth) was added by the Knowledge loop build. A
// build that adds a role entry touches only this file's
// table section + its own test + its own skill.
//
// The PM loop (first in role order: PM, Implementation,
// Quality, Landing, Fleet Ops, Knowledge) is the daily
// serial chain triage → dependency mapping → daily queue
// feed → daily brief, with the hourly self-review parallel
// to the chain. The chain serializes through `waitsOn`:
// each step consumes the previous step's output through
// launcher-supplied file paths (triage writes the ranked
// queue; mapping reads it and writes the graph; the feed
// reads the graph; the brief reads the lead reports) — the
// loop serializes the ORDER, not the data. The self-review
// is a lead job (no worker, no focused workflow, no
// dispatch-table entry): at its cron due time the loop
// records it as due and the lead does it.
//
// On-demand items are OUT of the loop: they run when the
// work that needs them arrives (a release is planned, a
// build closes), not on a cadence. The loop never calls
// them — their kinds are deliberately absent from the
// dispatch table, and the test asserts a job of each
// on-demand kind is refused.
//
// A thread is a worker thread when its kind is in the
// dispatch table (it calls into that focused workflow); a
// thread whose kind is absent from the table is a lead job
// (the lead does it — the builder derives its periodic
// leadJob entry from the thread's cron). The table never
// names a workflow file: the dispatch table carries the
// file paths dispatch resolves the kinds to, and the loop
// refuses a job on a mismatch, so the table and dispatch's
// switch can never drift silently.

import type { DispatchTableEntry, LeadLoopInput, LeadLoopProjectConfig, LoopJob, PeriodicEntry } from "./lead-loop";
import type { JsonValue } from "./dispatch";

/** One thread in a role's loop: a recurring piece of the
 * role's work, as data. */
export interface RoleThread {
  /** The thread's job id in the loop (e.g. "pm-210"). */
  id: string;
  /** The focused workflow's kind (the dispatch-table key).
   * A thread whose kind is in the dispatch table calls into
   * that focused workflow; a thread whose kind is absent
   * from the table is a lead job (the lead does it). */
  kind: string;
  /** How often the thread runs. */
  cadence: "daily" | "hourly";
  /** The cron expression for the thread. Empty when the
   * thread runs only as a chain step, driven by its waitsOn
   * (the chain's first step carries the cadence). A lead job
   * always carries a cron — it fires on it. */
  cron: string;
  /** Chain serialization: thread ids that must be collected
   * before this thread's job is claimable. */
  waitsOn?: string[];
  /** Whether the thread runs in series with its siblings
   * (the daily chain) or in parallel with them (the hourly
   * self-review). */
  grouping: "serial" | "parallel";
  /** What the lead does in this thread. */
  leadDoes: string;
  /** What the workers do in this thread ("none — the lead's
   * own job, no worker" for a lead-only thread). */
  workersDo: string;
}

/** One on-demand item: work the role does that is OUT of
 * the loop. `kind` is the label the loop would use if the
 * item were ever brought into a loop — it names no workflow
 * that exists, and the kind is deliberately absent from the
 * dispatch table, so the loop refuses a job of that kind. */
export interface RoleOnDemandItem {
  /** The item's name (e.g. "BRA-249" or "the scoping-doc
   * procedure"). */
  name: string;
  /** The kind label for the item. */
  kind: string;
  /** Why it is out of the loop (one line). */
  reason: string;
}

/** One role's loop, as data: its threads, its on-demand
 * items, its dispatch table, and its extra periodic entries
 * (periodic sub-workflows that are NOT lead jobs — the lead
 * jobs' periodic entries are derived by the builder from
 * the threads, never written here). */
export interface RoleLoopConfig {
  role: string;
  loopId: string;
  threads: RoleThread[];
  onDemand: RoleOnDemandItem[];
  dispatchTable: Record<string, DispatchTableEntry>;
  periodic: PeriodicEntry[];
}

/** The Program Management loop (BRA-210/251/252/274 +
 * hourly self-review). First in role order. */
export const PM_LOOP: RoleLoopConfig = {
  role: "program-management",
  loopId: "pm-loop",
  threads: [
    {
      id: "pm-210",
      kind: "triage",
      cadence: "daily",
      cron: "@daily",
      grouping: "serial",
      leadDoes: "judges the ranking",
      workersDo: "fetch the queue, the drift note, and the stable queue",
    },
    {
      id: "pm-251",
      kind: "dependency-mapping",
      cadence: "daily",
      cron: "",
      waitsOn: ["pm-210"],
      grouping: "serial",
      leadDoes: "verifies the order",
      workersDo: "build the dependency graph from the ranked queue",
    },
    {
      id: "pm-252",
      kind: "daily-feed",
      cadence: "daily",
      cron: "",
      waitsOn: ["pm-251"],
      grouping: "serial",
      leadDoes: "signs the feed",
      workersDo: "publish the daily queue feed from the graph",
    },
    {
      id: "pm-274",
      kind: "daily-brief",
      cadence: "daily",
      cron: "",
      waitsOn: ["pm-252"],
      grouping: "serial",
      leadDoes: "writes the must-know line and signs the brief",
      workersDo: "aggregate the lead reports into the daily brief",
    },
    {
      id: "pm-self-review",
      kind: "self-review",
      cadence: "hourly",
      cron: "@hourly",
      grouping: "parallel",
      leadDoes: "the lead's own job — writes the hourly self-review",
      workersDo: "none — the lead's own job, no worker",
    },
  ],
  onDemand: [
    {
      name: "BRA-249",
      kind: "release-planning",
      reason: "release planning is driven by the release, not by the day — it runs on demand when a release is planned",
    },
    {
      name: "BRA-250",
      kind: "backlog-grooming",
      reason: "the grooming sweep runs on demand when the backlog needs a sweep, not daily",
    },
    {
      name: "the scoping-doc procedure",
      kind: "scoping-doc",
      reason: "a scoping doc is written when a build is scoped, not on a cadence",
    },
    {
      name: "the close-check procedure",
      kind: "close-check",
      reason: "the close check runs when a build closes, not on a cadence",
    },
  ],
  dispatchTable: {
    // The workflow is the repo-relative file path dispatch
    // resolves the kind to — the loop refuses the job on a
    // mismatch, so the table and dispatch's switch can never
    // drift silently.
    triage: { workflow: "apps/agentts/workflows/library/triage.ts", parallel: false },
    "dependency-mapping": { workflow: "apps/agentts/workflows/library/dependency-mapping.ts", parallel: false },
    "daily-feed": { workflow: "apps/agentts/workflows/library/daily-feed.ts", parallel: false },
    "daily-brief": { workflow: "apps/agentts/workflows/library/daily-brief.ts", parallel: false },
    "message-check": { workflow: "apps/agentts/workflows/library/message-check.ts", parallel: true },
    "message-send": { workflow: "apps/agentts/workflows/library/message-send.ts", parallel: true },
  },
  // One extra periodic entry: the message-check poll (the
  // file-based message queue, BACKLOG.md line 3208) — a
  // periodic sub-workflow, not a thread: it re-fires on its
  // cron across runs, needs no waitsOn, and its fields ride in
  // the config (the recipient is static per role; queueDir
  // defaults in message-queue.ts and is overridden per run by
  // the launcher/test). The config guard requires the
  // dispatch-table entry (Cases 4/5 rule) — both are added
  // together.
  // The self-review's periodic leadJob entry is derived by the
  // builder from its thread.
  periodic: [
    { workflow: "message-check", cron: "@hourly", fields: { recipient: "program-management" } },
  ],
};
/** The Implementation loop. Fourth in build order (after
 * the PM, Landing, and Fleet Ops loops), second in role
 * order. All three threads are lead jobs — there is no
 * focused workflow for "prime an item" or "verify a build",
 * so no thread calls into dispatch and the dispatch table
 * is empty. The workers the loop spawns (the build worker,
 * the fix-round worker, the driver-skeleton worker) are
 * spawned BY the lead's jobs, not loop threads: the prime
 * job spawns the build worker, the fix round (on-demand)
 * spawns the fix-round worker, the driver-skeleton
 * preparation (on-demand) spawns the driver-skeleton
 * worker. The loop records the jobs as due; the lead does
 * them.
 *
 * The three lead jobs are independent — none consumes
 * another's output — so all three carry grouping
 * "parallel" and none carries waitsOn. Each fires on the
 * round cron: 2 hours by day (7am–7pm Pacific) and 4 hours
 * by night, seven days a week. The cron is evaluated in
 * UTC (lead-loop.ts `isCronDue` reads UTC fields), so the
 * thread cron carries the UTC hour list for that cadence:
 * `0 1,3,7,11,15,17,19,21,23 * * *` (minute 0; 15,17,19,
 * 21,23,1,3 UTC are 7,9,11,13,15,17,19 PST — every 2
 * hours by day — and 3,7,11 UTC are 19,23,3 PST — every 4
 * hours by night). The day window shifts by one hour at
 * the daylight-saving boundary (8am–6pm PDT); the 2-hour /
 * 4-hour cadence itself is preserved. A lead job always
 * carries a cron — it fires on it.
 *
 * The verification thread encodes the CURRENT verification
 * protocol: the lead runs the mechanical checks from the raw
 * artifacts (manifest audit, typecheck, tier-1 counts three
 * ways) and the reviewing worker does the code read — with NO
 * section re-run and NO leg re-run. Quality verifies the batch
 * by the full tier-1 result on the merged tree, not each build;
 * the acceptance leg runs once a day or before the dev branch
 * merges into main, not per build. The scoping doc's
 * wording ("tier-1 re-runs, leg re-runs") is the old
 * protocol and does not govern this thread.
 *
 * The verification thread is the place the
 * parallelize-Implementation-verification item lands: the
 * thread's work is per-build (one build = one copy + one
 * report), it carries no waitsOn, and it shares no state
 * with the prime thread — so the parallelization lands in
 * this thread alone, without touching the prime or
 * self-review threads. It lands WITHOUT a dispatch case:
 * the reviewing worker is an agent the lead's verify job
 * spawns, not a workflow the loop dispatches. The earlier
 * anticipation of a verify kind + dispatch case is
 * superseded by the reviewing-worker design.
 *
 * On-demand items are OUT of the loop: they run when the
 * work that needs them arrives (a NOT READY verdict, a
 * build reaching Quality's final verification), not on a
 * cadence. The loop never calls them — their kinds are
 * deliberately absent from the dispatch table, and the test
 * asserts a job of each on-demand kind is refused. */
export const IMPLEMENTATION_LOOP: RoleLoopConfig = {
  role: "implementation",
  loopId: "implementation-loop",
  threads: [
    {
      id: "implementation-prime",
      kind: "prime",
      cadence: "hourly",
      cron: "0 1,3,7,11,15,17,19,21,23 * * *",
      grouping: "parallel",
      leadDoes: "reads the scoping doc + the code, writes the brief, spawns the worker — the priming is not complete until the worker is spawned and briefed",
      workersDo: "none — the lead's own job, no worker",
    },
    {
      id: "implementation-verify",
      kind: "verify",
      cadence: "hourly",
      cron: "0 1,3,7,11,15,17,19,21,23 * * *",
      grouping: "parallel",
      leadDoes: "runs the mechanical checks from the raw artifacts (manifest audit, typecheck, tier-1 counts three ways — no section re-run, no leg re-run), spawns a reviewing worker per build when the implementing worker's report lands, judges the review (reads the review + spot-checks the highest-risk hunks), coordinates the bounce (BLOCKING findings go back to the implementing worker to fix, the reviewer re-reviews only the changed hunks + the findings, capped at two review rounds, then the lead adjudicates), and hands it to Quality READY — the code read is the reviewing worker's, not the lead's; the final READY judgment is always the lead's",
      workersDo: "the reviewing worker reads the diff in full and returns findings classified BLOCKING (a defect, a deviation from the brief, a broken invariant, a vacuous test, a wrong design answer — must fix before READY) or NOTE (style, a suggestion, a question)",
    },
    {
      id: "implementation-self-review",
      kind: "self-review",
      cadence: "hourly",
      cron: "0 1,3,7,11,15,17,19,21,23 * * *",
      grouping: "parallel",
      leadDoes: "the lead's own job — writes the hourly self-review",
      workersDo: "none — the lead's own job, no worker",
    },
  ],
  onDemand: [
    {
      name: "the fix round",
      kind: "fix-round",
      reason: "it runs when Quality verifies NOT READY (triggered by the verdict), not on the round cadence — the lead verifies the finding from the raw files, spawns a fix-round worker, re-verifies, and hands it back to Quality",
    },
    {
      name: "the driver-skeleton preparation",
      kind: "driver-skeleton",
      reason: "it runs during Quality's final verification of a build (triggered by the build reaching that stage), not on the round cadence",
    },
  ],
  dispatchTable: {
    // No thread calls into a focused workflow — the workers
    // the loop spawns are spawned by the lead's jobs, not
    // dispatched by the loop. The table carries two entries
    // only: the message-check poll (the file-based message
    // queue, BACKLOG.md line 3208) — a periodic entry, not a
    // thread (see periodic below) — and the message-send entry
    // (the sender-wiring build, BACKLOG.md line 3258), an
    // on-demand send a lead's workflow dispatches, with no
    // periodic of its own. The parallelize-verification
    // item lands WITHOUT a dispatch case: the reviewing worker
    // is an agent the lead's verify job spawns, not a workflow
    // the loop dispatches (the loop's dispatch path submits
    // workflow runs through the scheduler and has no path to
    // spawn an agent and collect its report). The earlier
    // anticipation of a verify kind + dispatch case is
    // superseded by the reviewing-worker design.
    "message-check": { workflow: "apps/agentts/workflows/library/message-check.ts", parallel: true },
    "message-send": { workflow: "apps/agentts/workflows/library/message-send.ts", parallel: true },
  },
  // One extra periodic entry: the message-check poll (the
  // file-based message queue, BACKLOG.md line 3208) — a
  // periodic sub-workflow, not a thread: it re-fires on its
  // cron across runs, needs no waitsOn, and its fields ride in
  // the config (the recipient is static per role; queueDir
  // defaults in message-queue.ts and is overridden per run by
  // the launcher/test). The config guard requires the
  // dispatch-table entry (Cases 4/5 rule) — both are added
  // together.
  // The three lead jobs' periodic leadJob entries are derived
  // by the builder from their threads.
  periodic: [
    { workflow: "message-check", cron: "@hourly", fields: { recipient: "implementation" } },
  ],
};
/** The Quality loop. Fifth in build order (after the PM,
 * Landing, Fleet Ops, and Implementation loops), third in
 * role order. Both threads are lead jobs — Quality's work
 * is judgment (reading artifacts, verifying from the raw
 * files, deciding READY or NOT READY), and there is no
 * focused workflow for "verify a build" or "verify a
 * batch", so no thread calls into dispatch and the
 * dispatch table is empty. The section re-run is done by
 * a verification worker the lead spawns per build (in a
 * fresh resume dir; journal + log agree), and the lead
 * reviews its evidence — it is not a dispatched workflow,
 * and it is not the lead's own run.
 *
 * The two lead jobs are independent — neither consumes
 * the other's output — so both carry grouping "parallel"
 * and neither carries waitsOn. Each fires on the round
 * cron: 2 hours by day (7am–7pm Pacific) and 4 hours by
 * night, seven days a week. The cron is evaluated in UTC
 * (lead-loop.ts `isCronDue` reads UTC fields), so the
 * thread cron carries the UTC hour list for that cadence:
 * `0 1,3,7,11,15,17,19,21,23 * * *` (minute 0; 15,17,19,
 * 21,23,1,3 UTC are 7,9,11,13,15,17,19 PST — every 2
 * hours by day — and 3,7,11 UTC are 19,23,3 PST — every 4
 * hours by night). The day window shifts by one hour at
 * the daylight-saving boundary (8am–6pm PDT); the 2-hour /
 * 4-hour cadence itself is preserved. A lead job always
 * carries a cron — it fires on it.
 *
 * The verify thread encodes Quality's INDEPENDENT READ
 * (the verification protocol for Quality, not for
 * Implementation): the lead runs the grounding (the filing
 * + the brief + the scoping doc read in full), the copy
 * audit (the copy's manifest is authoritative, the diff
 * is exactly the claimed files, the manifest's base is the
 * rebased tree), and the diffs read in full, spawns a
 * verification worker per build for the section re-run
 * (in a fresh resume dir; journal + log agree), reviews
 * its evidence, and issues the verdict; tsc NOT re-run by
 * Quality (the Director's decision — the lead's tsc
 * stands, the copy's source did not change after it),
 * the leg re-run where applicable. This is NOT
 * Implementation's self-verify (manifest audit, code read,
 * typecheck — without a section re-run, without a leg
 * re-run): the two verifications are different, and the
 * section re-run IS part of Quality's — now done by the
 * verification worker, not by the lead directly. A build
 * verified NOT READY names the finding, the file, and the
 * line, verified from the raw files.
 *
 * On-demand items are OUT of the loop: they run when the
 * work that needs them arrives (a tier-1 result lands, a
 * fix-round build lands), not on a cadence. The loop never
 * calls them — their kinds are deliberately absent from
 * the dispatch table, and the test asserts a job of each
 * on-demand kind is refused. */
export const QUALITY_LOOP: RoleLoopConfig = {
  role: "quality",
  loopId: "quality-loop",
  threads: [
    {
      id: "quality-verify-build",
      kind: "verify-build",
      cadence: "hourly",
      cron: "0 1,3,7,11,15,17,19,21,23 * * *",
      grouping: "parallel",
      leadDoes: "runs the grounding + copy audit + diffs read in full from the raw artifacts, spawns a verification worker per build when the build is handed to Quality, reviews the worker's re-run evidence (the section log + journal + counts, verified from the raw artifacts — journal + log agree — tsc NOT re-run by Quality), and hands it back READY or NOT READY — the section re-run is the verification worker's, not the lead's; the final READY judgment is always the lead's",
      workersDo: "the verification worker re-runs one build's section in a fresh resume dir (the section re-run + the leg where applicable) and returns the evidence (the section log + journal + counts + the .done marker)",
    },
    {
      id: "quality-self-review",
      kind: "self-review",
      cadence: "hourly",
      cron: "0 1,3,7,11,15,17,19,21,23 * * *",
      grouping: "parallel",
      leadDoes: "the lead's own job — writes the hourly self-review",
      workersDo: "none — the lead's own job, no worker",
    },
  ],
  onDemand: [
    {
      name: "the batch verification",
      kind: "verify-batch",
      reason: "it runs when Landing drives the batch's full tier-1 and sends Quality the result — triggered by the tier-1 landing, not the round cadence; the verification is owed as a re-check and does not sit while the landings move",
    },
    {
      name: "the fix-round verification",
      kind: "fix-round-verify",
      reason: "it runs when Quality verifies NOT READY and Implementation runs the fix round and hands the fix-round build back — triggered by the fix-round build landing, not the round cadence",
    },
  ],
  dispatchTable: {
    // No thread calls into a focused workflow — the section
    // re-run is part of the verify thread's lead work, not a
    // dispatched workflow. The table carries two entries only:
    // the message-check poll (the file-based message queue,
    // BACKLOG.md line 3208) — a periodic entry, not a thread
    // (see periodic below) — and the message-send entry (the
    // sender-wiring build, BACKLOG.md line 3258), an on-demand
    // send a lead's workflow dispatches, with no periodic of
    // its own.
    "message-check": { workflow: "apps/agentts/workflows/library/message-check.ts", parallel: true },
    "message-send": { workflow: "apps/agentts/workflows/library/message-send.ts", parallel: true },
  },
  // One extra periodic entry: the message-check poll (the
  // file-based message queue, BACKLOG.md line 3208) — a
  // periodic sub-workflow, not a thread: it re-fires on its
  // cron across runs, needs no waitsOn, and its fields ride in
  // the config (the recipient is static per role; queueDir
  // defaults in message-queue.ts and is overridden per run by
  // the launcher/test). The config guard requires the
  // dispatch-table entry (Cases 4/5 rule) — both are added
  // together.
  // The two lead jobs' periodic leadJob entries are derived
  // by the builder from their threads.
  periodic: [
    { workflow: "message-check", cron: "@hourly", fields: { recipient: "quality" } },
  ],
};
/** The Landing loop (BRA-262/263/261/260). Second in build
 * order (after the PM loop), fourth in role order. The daily
 * landing chain: rebase + test batching in parallel (both
 * chain heads — neither waits on the other; the loop's
 * iteration is always in input order, so the heads submit
 * one per iteration, in input order, and "parallel" here is
 * independence, not simultaneity) → land queue serial after
 * both → push serial after the landing. The chain serializes
 * through `waitsOn`: the land-queue step consumes the rebase
 * + batching results, the push step consumes the landing (the
 * merge report). A step whose predecessor was refused or
 * failed stalls the chain for the lead, never runs on missing
 * input.
 *
 * On-demand items are OUT of the loop: they run when the
 * work that needs them arrives (a release is planned, a
 * cleanup is due), not on a cadence. The loop never calls
 * them — their kinds are deliberately absent from the
 * dispatch table, and the test asserts a job of each
 * on-demand kind is refused.
 *
 * The dispatch table's `parallel` flag is the skeleton's
 * per-kind parallelism, not the thread grouping: a
 * parallel=true kind may have several sub-runs in flight
 * (rebase works on the copy, batching runs the suites —
 * different copies, different state), while a parallel=false
 * kind waits while its sub-run is pending (the queue file is
 * a single writer — two concurrent land-queue runs would
 * race on it; the push writes the dev branch — two
 * concurrent pushes would race on the branch). */
export const LANDING_LOOP: RoleLoopConfig = {
  role: "landing",
  loopId: "landing-loop",
  threads: [
    {
      id: "landing-262",
      kind: "rebase",
      cadence: "daily",
      cron: "@daily",
      grouping: "parallel",
      leadDoes: "verifies the rebased tree",
      workersDo: "run the rebase of each copy onto the latest tree",
    },
    {
      id: "landing-263",
      kind: "test-batching",
      cadence: "daily",
      cron: "@daily",
      grouping: "parallel",
      leadDoes: "verifies the batch results",
      workersDo: "batch + run the higher-tier suites for each change",
    },
    {
      id: "landing-261",
      kind: "land-queue",
      cadence: "daily",
      cron: "",
      waitsOn: ["landing-262", "landing-263"],
      grouping: "serial",
      leadDoes: "orders the queue and authorizes the landing — the authorization is Landing's own",
      workersDo: "run the land-queue workflow and drive the merge for the authorized entry",
    },
    {
      id: "landing-260",
      kind: "push",
      cadence: "daily",
      cron: "",
      waitsOn: ["landing-261"],
      grouping: "serial",
      leadDoes: "verifies the push landed in dev",
      workersDo: "push the manifest to dev",
    },
  ],
  onDemand: [
    {
      name: "BRA-264",
      kind: "release",
      reason: "a release is tagged + branched at release boundaries, not daily",
    },
    {
      name: "BRA-265",
      kind: "branch-coordination",
      reason: "branch coordination + stale-path cleanup is periodic cleanup, not daily",
    },
  ],
  dispatchTable: {
    // The workflow is the repo-relative file path dispatch
    // resolves the kind to — the loop refuses the job on a
    // mismatch, so the table and dispatch's switch can never
    // drift silently.
    rebase: { workflow: "apps/agentts/workflows/library/rebase.ts", parallel: true },
    "test-batching": { workflow: "apps/agentts/workflows/library/test-batching.ts", parallel: true },
    "land-queue": { workflow: "apps/agentts/workflows/library/land-queue.ts", parallel: false },
    push: { workflow: "apps/agentts/workflows/library/push.ts", parallel: false },
    "message-check": { workflow: "apps/agentts/workflows/library/message-check.ts", parallel: true },
    "message-send": { workflow: "apps/agentts/workflows/library/message-send.ts", parallel: true },
  },
  // One extra periodic entry: the message-check poll (the
  // file-based message queue, BACKLOG.md line 3208) — a
  // periodic sub-workflow, not a thread: it re-fires on its
  // cron across runs, needs no waitsOn, and its fields ride in
  // the config (the recipient is static per role; queueDir
  // defaults in message-queue.ts and is overridden per run by
  // the launcher/test). The config guard requires the
  // dispatch-table entry (Cases 4/5 rule) — both are added
  // together.
  // Landing has no lead-job thread (every thread calls into a
  // focused workflow).
  periodic: [
    { workflow: "message-check", cron: "@hourly", fields: { recipient: "landing" } },
  ],
};
/** The Fleet Ops loop (BRA-247/248 + hourly self-review). Third
 * in build order (after the PM and Landing loops), fifth in role
 * order. The round chain: throughput-report → bottleneck-detect
 * (serial — the detect step cross-checks the report the
 * throughput step wrote, so it waits on it) + the hourly
 * self-review in parallel (a lead job — the lead writes the
 * hourly report: the bottleneck + the fix, the handoff-latency
 * table, the VM-replacement verification, the alarm status). The
 * chain serializes through `waitsOn`: the bottleneck step
 * consumes the throughput report; a step whose predecessor was
 * refused or failed stalls the chain for the lead, never runs on
 * missing input.
 *
 * The round cadence is 2 hours by day (7am–7pm Pacific) and 4
 * hours by night, seven days a week. The cron is evaluated in
 * UTC (lead-loop.ts `isCronDue` reads UTC fields), so the thread
 * cron carries the UTC hour list for that cadence: `0
 * 1,3,7,11,15,17,19,21,23 * * *` (minute 0; 15,17,19,21,23,1,3
 * UTC are 7,9,11,13,15,17,19 PST — every 2 hours by day — and
 * 3,7,11 UTC are 19,23,3 PST — every 4 hours by night). The day
 * window shifts by one hour at the daylight-saving boundary
 * (8am–6pm PDT); the 2-hour / 4-hour cadence itself is
 * preserved. A lead job always carries a cron — it fires on it.
 *
 * On-demand items are OUT of the loop: they run when the work
 * that needs them arrives, not on a cadence. The loop never calls
 * them — their kinds are deliberately absent from the dispatch
 * table, and the test asserts a job of each on-demand kind is
 * refused.
 *
 * The dispatch table's `parallel` flag is the skeleton's
 * per-kind parallelism, not the thread grouping: both kinds are
 * parallel=false — the throughput report writes one dated report
 * file and the bottleneck run appends P0 filings to BACKLOG.md,
 * both single-writer files two concurrent runs would race on. */
export const FLEET_OPS_LOOP: RoleLoopConfig = {
  role: "fleet-ops",
  loopId: "fleet-ops-loop",
  threads: [
    {
      id: "fleet-ops-247",
      kind: "throughput-report",
      cadence: "hourly",
      cron: "0 1,3,7,11,15,17,19,21,23 * * *",
      grouping: "serial",
      leadDoes: "names the bottleneck from the numbers in the hourly report",
      workersDo: "read the stage times, the queue, and the ledger, and write the throughput report",
    },
    {
      id: "fleet-ops-248",
      kind: "bottleneck-detect",
      cadence: "hourly",
      cron: "",
      waitsOn: ["fleet-ops-247"],
      grouping: "serial",
      leadDoes: "judges the bottleneck call and the fix",
      workersDo: "cross-check the throughput report, name the bottleneck, and file the fix when the P0 bar passes",
    },
    {
      id: "fleet-ops-self-review",
      kind: "self-review",
      cadence: "hourly",
      cron: "0 1,3,7,11,15,17,19,21,23 * * *",
      grouping: "parallel",
      leadDoes: "the lead's own job — writes the hourly self-review",
      workersDo: "none — the lead's own job, no worker",
    },
  ],
  onDemand: [
    {
      name: "the driver-skeleton preparation",
      kind: "driver-skeleton",
      reason: "it runs during Quality's final verification of a build (triggered by the build reaching that stage), not on the round cadence",
    },
    {
      name: "the handoff-latency fix",
      kind: "handoff-latency-fix",
      reason: "it runs when Alarm 5 fires (the handoff gap exceeds 5 minutes), not on the round cadence — the loop measures the gap each round and carries the table, but the fix is driven by the alarm",
    },
  ],
  dispatchTable: {
    // The workflow is the repo-relative file path dispatch
    // resolves the kind to — the loop refuses the job on a
    // mismatch, so the table and dispatch's switch can never
    // drift silently.
    "throughput-report": { workflow: "apps/agentts/workflows/library/throughput-report.ts", parallel: false },
    "bottleneck-detect": { workflow: "apps/agentts/workflows/library/bottleneck-detect.ts", parallel: false },
    "message-check": { workflow: "apps/agentts/workflows/library/message-check.ts", parallel: true },
    "message-send": { workflow: "apps/agentts/workflows/library/message-send.ts", parallel: true },
  },
  // One extra periodic entry: the message-check poll (the
  // file-based message queue, BACKLOG.md line 3208) — a
  // periodic sub-workflow, not a thread: it re-fires on its
  // cron across runs, needs no waitsOn, and its fields ride in
  // the config (the recipient is static per role; queueDir
  // defaults in message-queue.ts and is overridden per run by
  // the launcher/test). The config guard requires the
  // dispatch-table entry (Cases 4/5 rule) — both are added
  // together.
  // The self-review's periodic leadJob entry is derived by the
  // builder from its thread.
  periodic: [
    { workflow: "message-check", cron: "@hourly", fields: { recipient: "fleet-ops" } },
  ],
};
/** The Knowledge loop. Sixth in build order (after the PM,
 * Landing, Fleet Ops, Implementation, and Quality loops),
 * sixth in role order. Both threads are lead jobs —
 * Knowledge's work is judgment + writing (reading what
 * landed, judging whether the docs reflect it, tracking
 * trends, writing the review), and there is no focused
 * workflow for "keep the knowledge current" or "review a
 * landing", so no thread calls into dispatch and the
 * dispatch table is empty. The blind A/B rubric instrument
 * is Knowledge's analytical tool, not a loop thread: no
 * focused workflow exists for it in the dispatch table
 * (rubric-review.ts is a library workflow that judges a
 * rubric against the meta-rubric — it is not routable via
 * dispatch, and it is not the blind A/B instrument).
 *
 * The two lead jobs are independent — neither consumes
 * the other's output — so both carry grouping "parallel"
 * and neither carries waitsOn. Each fires on the round
 * cron: 2 hours by day (7am–7pm Pacific) and 4 hours by
 * night, seven days a week. The cron is evaluated in UTC
 * (lead-loop.ts `isCronDue` reads UTC fields), so the
 * thread cron carries the UTC hour list for that cadence:
 * `0 1,3,7,11,15,17,19,21,23 * * *` (minute 0; 15,17,19,
 * 21,23,1,3 UTC are 7,9,11,13,15,17,19 PST — every 2
 * hours by day — and 3,7,11 UTC are 19,23,3 PST — every 4
 * hours by night). The day window shifts by one hour at
 * the daylight-saving boundary (8am–6pm PDT); the 2-hour /
 * 4-hour cadence itself is preserved. A lead job always
 * carries a cron — it fires on it.
 *
 * There is NO build-verification thread in this loop:
 * Knowledge does not verify builds (Quality is the sole
 * verifier; Implementation self-verifies first). The
 * loop's check is the retroactive review (does the
 * documentation reflect what landed, do the trends hold).
 * No thread encodes a build-verification protocol
 * (manifest audit, code read, tsc, section re-run) — that
 * protocol belongs to Implementation's self-verify and
 * Quality's independent read, not to Knowledge.
 *
 * On-demand items are OUT of the loop: they run when the
 * work that needs them arrives (a landing is reported, a
 * cutover calls for the instrument), not on a cadence. The
 * loop never calls them — their kinds are deliberately
 * absent from the dispatch table, and the test asserts a
 * job of each on-demand kind is refused. */
export const KNOWLEDGE_LOOP: RoleLoopConfig = {
  role: "knowledge",
  loopId: "knowledge-loop",
  threads: [
    {
      id: "knowledge-keep-current",
      kind: "keep-current",
      cadence: "hourly",
      cron: "0 1,3,7,11,15,17,19,21,23 * * *",
      grouping: "parallel",
      leadDoes: "maintains the project's memory each round — checks whether the GOAL.md current-state lines, the BACKLOG.md record, and the design docs reflect the current state, and updates what drifted",
      workersDo: "none — the lead's own job, no worker",
    },
    {
      id: "knowledge-self-review",
      kind: "self-review",
      cadence: "hourly",
      cron: "0 1,3,7,11,15,17,19,21,23 * * *",
      grouping: "parallel",
      leadDoes: "the lead's own job — writes the hourly self-review",
      workersDo: "none — the lead's own job, no worker",
    },
  ],
  onDemand: [
    {
      name: "the landing review",
      kind: "landing-review",
      reason: "it runs when Landing notifies Knowledge at landing — triggered by the landing, not the round cadence; Knowledge is retroactive, so the review waits for the landing, it does not run on the round",
    },
    {
      name: "the rubric instrument run",
      kind: "rubric-run",
      reason: "it runs when the BRA-111 cutover decision calls for it — triggered by the cutover, not the round cadence",
    },
  ],
  dispatchTable: {
    // No thread calls into a focused workflow — the blind A/B
    // rubric instrument is Knowledge's analytical tool, not a
    // dispatched workflow. The table carries two entries only:
    // the message-check poll (the file-based message queue,
    // BACKLOG.md line 3208) — a periodic entry, not a thread
    // (see periodic below) — and the message-send entry (the
    // sender-wiring build, BACKLOG.md line 3258), an on-demand
    // send a lead's workflow dispatches, with no periodic of
    // its own.
    "message-check": { workflow: "apps/agentts/workflows/library/message-check.ts", parallel: true },
    "message-send": { workflow: "apps/agentts/workflows/library/message-send.ts", parallel: true },
  },
  // One extra periodic entry: the message-check poll (the
  // file-based message queue, BACKLOG.md line 3208) — a
  // periodic sub-workflow, not a thread: it re-fires on its
  // cron across runs, needs no waitsOn, and its fields ride in
  // the config (the recipient is static per role; queueDir
  // defaults in message-queue.ts and is overridden per run by
  // the launcher/test). The config guard requires the
  // dispatch-table entry (Cases 4/5 rule) — both are added
  // together.
  // The two lead jobs' periodic leadJob entries are derived
  // by the builder from their threads.
  periodic: [
    { workflow: "message-check", cron: "@hourly", fields: { recipient: "knowledge" } },
  ],
};

/** Validate a role's loop config (pure). Returns the error
 * strings; empty means the table is sound. Checks: thread
 * ids are unique; every waitsOn names a thread in the
 * table; every worker thread's kind is in the dispatch
 * table and every lead job's kind is NOT in it (a lead job
 * needs no dispatch-table entry) and carries a cron;
 * every on-demand kind is absent from the dispatch table
 * (the loop never calls it); every periodic entry's
 * workflow is in the dispatch table unless it is a lead
 * job. */
export function validateRoleLoopConfig(config: RoleLoopConfig): string[] {
  const errors: string[] = [];
  if (typeof config.role !== "string" || config.role === "") {
    errors.push("role-loop: config needs a non-empty role");
  }
  if (typeof config.loopId !== "string" || config.loopId === "") {
    errors.push("role-loop: config needs a non-empty loopId");
  }
  const threadIds = new Set<string>();
  for (const t of config.threads ?? []) {
    if (typeof t.id !== "string" || t.id === "") {
      errors.push("role-loop: a thread needs a non-empty id");
      continue;
    }
    if (threadIds.has(t.id)) {
      errors.push("role-loop: duplicate thread id " + t.id);
    }
    threadIds.add(t.id);
    if (typeof t.kind !== "string" || t.kind === "") {
      errors.push("role-loop: thread " + t.id + " needs a non-empty kind");
      continue;
    }
    if (config.dispatchTable[t.kind] !== undefined) {
      // A worker thread: it calls into the focused workflow.
      if (t.cron !== "" && typeof t.cron !== "string") {
        errors.push("role-loop: thread " + t.id + " has a non-string cron");
      }
    } else {
      // A lead job: no dispatch-table entry, and it fires on
      // its cron — so it must carry one.
      if (typeof t.cron !== "string" || t.cron === "") {
        errors.push("role-loop: thread " + t.id + " is a lead job but carries no cron to fire on");
      }
    }
    if (typeof t.leadDoes !== "string" || t.leadDoes === "") {
      errors.push("role-loop: thread " + t.id + " needs a leadDoes line");
    }
    if (typeof t.workersDo !== "string" || t.workersDo === "") {
      errors.push("role-loop: thread " + t.id + " needs a workersDo line");
    }
  }
  for (const t of config.threads ?? []) {
    for (const w of t.waitsOn ?? []) {
      if (typeof w !== "string" || w === "") {
        errors.push("role-loop: thread " + t.id + " has a non-string waitsOn entry");
      } else if (!threadIds.has(w)) {
        errors.push("role-loop: thread " + t.id + " waitsOn " + w + ", which is not a thread in the table");
      }
    }
  }
  for (const o of config.onDemand ?? []) {
    if (typeof o.name !== "string" || o.name === "") {
      errors.push("role-loop: an on-demand item needs a non-empty name");
    }
    if (typeof o.kind !== "string" || o.kind === "") {
      errors.push("role-loop: on-demand item " + String(o.name) + " needs a non-empty kind");
    } else if (config.dispatchTable[o.kind] !== undefined) {
      errors.push("role-loop: on-demand item " + o.name + " (kind " + o.kind + ") is in the dispatch table — the loop would call it");
    }
    if (typeof o.reason !== "string" || o.reason === "") {
      errors.push("role-loop: on-demand item " + String(o.name) + " needs a reason it is out of the loop");
    }
  }
  for (const p of config.periodic ?? []) {
    if (p.leadJob === true) {
      if (config.dispatchTable[p.workflow] !== undefined) {
        errors.push("role-loop: periodic lead job " + p.workflow + " has a dispatch-table entry — a lead job needs none");
      }
    } else if (config.dispatchTable[p.workflow] === undefined) {
      errors.push("role-loop: periodic entry " + p.workflow + " has no dispatch-table entry");
    }
  }
  return errors;
}

/** The run-level options the launcher supplies for a role
 * loop run. */
export interface RoleLoopRunOptions {
  /** Absolute scratch dir (work files). Created by the workflow. */
  workDir: string;
  /** State dir the cancel check + progress check read. */
  stateDir: string;
  /** BACKLOG.md path for the file-first step. Absent:
   * file-first items are recorded unfiled, never dropped. */
  backlogPath?: string;
  /** Worker-server URL for the parked /health step. Absent:
   * the health step is skipped with a note. */
  serverUrl?: string;
  /** Cap iterations (default: unbounded — the loop runs
   * until cancelled). Scratch/test runs set it. */
  maxIterations?: number;
  /** ISO "now" for the periodic cron evaluation + liveness
   * timestamps. Absent: the wall clock is read once per
   * iteration. Tests set it for determinism. */
  now?: string;
  /** Plan the loop but write nothing (default false). */
  dryRun?: boolean;
  /** Launching session (provenance). */
  launchedBy?: string;
  /** The loop run's own id — when present, the workflow
   * checks the run's cancelled flag before advancing each
   * iteration. */
  runId?: string;
}

/** Build a LeadLoopInput from a role's loop config (pure).
 * One job per worker thread (a lead job becomes a periodic
 * leadJob entry, never a job — derived here from the
 * thread's cron); the launcher supplies each job's fields
 * (the file paths the chain steps read and write) in
 * `jobFields`, keyed by thread id. Throws on an invalid
 * config (a broken table, not a runtime surprise). */
export function buildRoleLoopInput(
  config: RoleLoopConfig,
  project: LeadLoopProjectConfig,
  owner: string,
  jobFields: Record<string, Record<string, JsonValue>>,
  opts: RoleLoopRunOptions,
): LeadLoopInput {
  const errors = validateRoleLoopConfig(config);
  if (errors.length > 0) {
    throw new Error("role-loop: invalid config for " + config.loopId + ": " + errors.join("; "));
  }
  const jobs: LoopJob[] = [];
  const periodic: PeriodicEntry[] = [...config.periodic];
  for (const t of config.threads) {
    if (config.dispatchTable[t.kind] !== undefined) {
      jobs.push({
        jobId: t.id,
        kind: t.kind,
        owner,
        bucket: "ready",
        fields: jobFields[t.id] ?? {},
        ...(t.waitsOn !== undefined ? { waitsOn: [...t.waitsOn] } : {}),
      });
    } else {
      // A lead job: it fires as a periodic leadJob entry,
      // derived from the thread — never a job, never
      // dispatched.
      periodic.push({ workflow: t.kind, cron: t.cron, leadJob: true });
    }
  }
  return {
    project,
    run: {
      loopId: config.loopId,
      role: config.role,
      jobs,
      dispatchTable: config.dispatchTable,
      periodic,
      workDir: opts.workDir,
      stateDir: opts.stateDir,
      ...(opts.backlogPath !== undefined ? { backlogPath: opts.backlogPath } : {}),
      ...(opts.serverUrl !== undefined ? { serverUrl: opts.serverUrl } : {}),
      ...(opts.maxIterations !== undefined ? { maxIterations: opts.maxIterations } : {}),
      ...(opts.now !== undefined ? { now: opts.now } : {}),
      ...(opts.dryRun !== undefined ? { dryRun: opts.dryRun } : {}),
      ...(opts.runId !== undefined ? { runId: opts.runId } : {}),
    },
    ...(opts.launchedBy !== undefined ? { launchedBy: opts.launchedBy } : {}),
    owner,
  };
}
