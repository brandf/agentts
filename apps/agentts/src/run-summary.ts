/**
 * Plain-words run status summary (slice 6, Dec 21 2026).
 *
 * `agentts status <runId>` used to print jargon keys alone
 * (launchedBy/owner/events) plus a raw JSON dump of the last journal
 * events — a reader could not tell what ran, what failed, why, or
 * what to do next without knowing the journal schema. This module
 * turns the run's records (its latest queue entry + its journal
 * events) into four plain lines: what ran, what failed, why, and
 * the next step.
 *
 * Records are evidence, never a script: anything missing, partial,
 * or unrecognized is named as such — the summary never invents a
 * workflow, a cause, or an outcome the records do not carry, and it
 * never throws on hostile record shapes. Only the latest drive
 * segment (from the last lifecycle "started") decides the outcome,
 * so a prior attempt under the same runId — a cancel, a failure —
 * is reported as history, never as the current run's fate
 * (cross-shift: records written by an earlier process/run).
 */

export interface RunSummaryInput {
  runId: string;
  stateDir: string;
  /** Latest queue entry for the run, or null when none was found. */
  queueEntry: Record<string, unknown> | null;
  /** Why the queue could not be read (corrupt queue.json), if so. */
  queueError?: string;
  /** Journal events as loaded (already corrupt-line-filtered). */
  events: unknown[];
  /** Corrupt journal lines quarantined while loading, if any. */
  corruptJournalLines?: number;
  launchedBy?: string;
  owner?: string;
}

export interface RunSummary {
  /** Plain status word: done/continued-as-new/failed/held/queued/running/cancelled/unknown. */
  status: string;
  /** The full multi-line plain-words summary. */
  text: string;
  /** True when no record of the run exists at all. */
  missing: boolean;
}

type Ev = Record<string, unknown>;

function isEv(v: unknown): v is Ev {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}
function clip(s: string, n = 300): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

/** Plain name for a trap (work-request) type. Unknown types keep
 * their recorded name — named, never relabeled by guesswork. */
export function plainStepType(type: string): string {
  switch (type) {
    case "job": return "work request to a worker";
    case "decide": return "decision";
    case "exec": return "command";
    case "gate": return "human checkpoint";
    case "sleep": return "wait";
    case "cron": return "wait until a set time";
    case "run": return "child run";
    case "artifact": return "named output pass";
    case "saga": return "rollback checkpoint";
    case "fanout": return "parallel fanout checkpoint";
    case "lifecycle": return "run lifecycle step";
    default: return `step of recorded type "${type}"`;
  }
}

export function summarizeRun(input: RunSummaryInput): RunSummary {
  const { runId, stateDir } = input;
  const q = isEv(input.queueEntry) ? input.queueEntry : null;
  const all = (Array.isArray(input.events) ? input.events : []).filter(isEv);
  const unrecognized = (Array.isArray(input.events) ? input.events.length : 0) - all.length;

  // Latest drive segment decides; earlier segments are history.
  let segmentStart = 0;
  let starts = 0;
  for (let i = 0; i < all.length; i++) {
    if (all[i].event === "lifecycle" && all[i].lifecycle === "started") {
      segmentStart = i;
      starts++;
    }
  }
  const seg = all.slice(segmentStart);
  const priorAttempts = Math.max(0, starts - 1);

  const lifecycle = seg.filter((e) => e.event === "lifecycle");
  const lastLifecycle = lifecycle[lifecycle.length - 1];
  const cancelledEv = seg.find((e) => e.event === "run-cancelled");
  const failedEv = [...seg].reverse().find(
    (e) => e.event === "lifecycle" && e.lifecycle === "failed",
  );
  const gateEv = [...seg].reverse().find((e) => e.event === "gate-held");
  const queueStatus = str(q?.status);
  // Continue-as-new close (next-slices 2026-12-23 slice 5):
  // a run that rolled over is closed named, not plain done —
  // the journal link names the successor it continued as.
  const continuedEv = [...seg].reverse().find((e) => e.event === "continued-as-new");
  const successorRunId = str(continuedEv?.successorRunId);
  const continuedFrom = isEv(q?.continuedFrom) ? q.continuedFrom : null;
  const carriedKeys = isEv(q?.carriedRunState)
    ? Object.keys(q.carriedRunState).sort()
    : [];
  const budgetHold = isEv(q?.budgetHold) ? q.budgetHold : null;
  const costPark = isEv(q?.costPark) ? q.costPark : null;
  const heartbeatPark = isEv(q?.heartbeatPark) ? q.heartbeatPark : null;

  // Outcome: queue entry is the settled record when present (it is
  // what result() reads); the journal segment is the fallback for
  // runs with no queue entry (legacy/stepwise/partial records).
  let status: string;
  if (continuedEv && (queueStatus === "done" || (!queueStatus && lastLifecycle?.lifecycle === "completed")))
    status = "continued-as-new";
  else if (queueStatus) status = queueStatus === "held" ? "held" : queueStatus;
  else if (cancelledEv) status = "cancelled";
  else if (lastLifecycle?.lifecycle === "completed") status = "done";
  else if (lastLifecycle?.lifecycle === "failed") status = "failed";
  else if (lastLifecycle?.lifecycle === "suspended") status = gateEv ? "held" : "suspended";
  else if (seg.length) status = "running";
  else status = "unknown";

  const missing = !q && seg.length === 0 && !input.queueError;

  // ---- what ran
  const workflow = str(q?.workflowPath);
  const enqueuedAt = str(q?.enqueuedAt);
  const launchedBy = input.launchedBy ?? str(q?.launchedBy);
  const owner = input.owner ?? str(q?.owner);
  const traps = seg.filter((e) => e.event === "trap");
  const byType = new Map<string, number>();
  for (const t of traps) {
    const type = str(t.type) ?? "unrecorded";
    byType.set(type, (byType.get(type) ?? 0) + 1);
  }
  const stepDesc = [...byType.entries()]
    .map(([type, n]) => `${n} ${plainStepType(type)}${n === 1 ? "" : "s"}`)
    .join(", ");
  const answered = seg.filter((e) => e.event === "trap-result").length;
  // A step error is a trap-error, or a trap-result whose answer
  // itself reports failure (ok=false, an error field, or a
  // command's non-zero exit code) — the same reading the
  // timeline verb gives, so the two verbs never disagree.
  const stepErrors = seg.filter((e) => {
    if (e.event === "trap-error") return true;
    if (e.event !== "trap-result" || !isEv(e.result)) return false;
    if (str(e.result.error) || e.result.ok === false) return true;
    return typeof e.result.exitCode === "number" && e.result.exitCode !== 0;
  });

  const ranParts: string[] = [];
  if (workflow) ranParts.push(`the workflow ${workflow}`);
  else if (q) ranParts.push("a workflow whose path was not recorded on its queue entry");
  else if (seg.length) ranParts.push("a workflow (no queue entry survives, so its path is not recorded here)");
  if (enqueuedAt) ranParts.push(`submitted at ${enqueuedAt}`);
  if (launchedBy) ranParts.push(`submitted by ${launchedBy}`);
  if (owner) ranParts.push(`driven by ${owner}`);
  if (traps.length) {
    ranParts.push(`it recorded ${traps.length} step${traps.length === 1 ? "" : "s"} (${stepDesc})${answered ? `, ${answered} answered` : ""}`);
  } else if (seg.length) {
    ranParts.push(`it recorded ${seg.length} journal event${seg.length === 1 ? "" : "s"} and no work steps yet`);
  }
  // Durability mode (next-slices 2026-12-23 slice 6): named
  // plainly whenever a queue entry survives — absent field
  // is the sync default, named as such, never invented for
  // journal-only records.
  if (q) {
    ranParts.push(
      q.durability === "async"
        ? "its durability is async (journal records batched in driver memory, flushed at the batch bound, at the end of the run, and on a clean driver exit — a clean exit loses nothing, a driver kill may lose the unflushed tail and recovery restarts from the input reusing recorded answers)"
        : "its durability is sync (the default: journal records written as they happen and flushed at every suspension and at the end of the run — a driver kill loses no recorded step)",
    );
  }
  const recoveries = all.filter((e) => e.event === "durability-recovery").length;
  if (recoveries > 0) {
    ranParts.push(
      `it recovered from ${recoveries} async journal tail loss${recoveries === 1 ? "" : "es"} (driver killed before the buffered tail flushed; restarted from the input, recorded answers reused, unrecorded steps re-ran — see the durability-recovery journal event)`,
    );
  }
  if (continuedFrom && str(continuedFrom.runId)) {
    const gen = typeof continuedFrom.generation === "number" ? continuedFrom.generation : undefined;
    ranParts.push(
      `it is the fresh-history successor ${str(continuedFrom.runId)} continued as${gen !== undefined ? ` (generation ${gen})` : ""}` +
        (carriedKeys.length
          ? `, carrying that run's state document (${carriedKeys.slice(0, 8).join(", ")})`
          : ""),
    );
  }
  if (priorAttempts > 0) {
    ranParts.push(`this is attempt ${starts} under this run id — ${priorAttempts} earlier attempt${priorAttempts === 1 ? "" : "s"} in the same journal ${priorAttempts === 1 ? "is" : "are"} history, not this run's outcome`);
  }

  // ---- what failed / why / next step
  const queueErrorText = str(q?.error);
  const failError =
    str(failedEv?.error) ?? (status === "failed" ? queueErrorText : undefined);
  let headline: string;
  let failedLine: string;
  let whyLine: string;
  let nextLine: string;

  if (missing) {
    headline = `No record of run ${runId} was found in ${stateDir}.`;
    failedLine = "nothing ran under this run id here — there is no queue entry and no journal for it.";
    whyLine = "the run id may be mistyped, or the run may live in a different state directory; nothing in these records says which.";
    nextLine = `check the run id, or list what is here with: agentts runs --state-dir ${stateDir}`;
  } else if (status === "continued-as-new") {
    const gen = typeof continuedEv?.generation === "number" ? continuedEv.generation : undefined;
    const keys = Array.isArray(continuedEv?.carriedStateKeys)
      ? continuedEv.carriedStateKeys.filter((k): k is string => typeof k === "string")
      : [];
    headline = `Run ${runId} continued as a fresh run${successorRunId ? ` ${successorRunId}` : ""} — this run is closed, its successor carries on.`;
    failedLine = "nothing failed — the workflow rolled itself over to a fresh history on purpose, and this run's history ends here.";
    whyLine =
      `continue-as-new${gen !== undefined ? ` (generation ${gen})` : ""} started the successor with fresh, bounded history` +
      (keys.length ? `, carrying this run's state document (${keys.slice(0, 8).join(", ")})` : "") +
      "; this run is not plain done and will not run again.";
    nextLine = successorRunId
      ? `follow the successor with: agentts status ${successorRunId} --state-dir ${stateDir} (this run's output: agentts result ${runId} --state-dir ${stateDir})`
      : `read its output with: agentts result ${runId} --state-dir ${stateDir}`;
  } else if (status === "done") {
    headline = `Run ${runId} finished successfully.`;
    failedLine = stepErrors.length
      ? `${stepErrors.length} step${stepErrors.length === 1 ? "" : "s"} reported an error along the way, but the run recovered and completed.`
      : "nothing — every recorded step completed.";
    whyLine = "the workflow ran to its end and recorded a completed outcome.";
    nextLine = `read its output with: agentts result ${runId} --state-dir ${stateDir}`;
  } else if (status === "failed") {
    headline = `Run ${runId} failed.`;
    failedLine = failError
      ? `the run stopped with this error: ${clip(failError)}`
      : "the run recorded a failure but no error message survives in its records.";
    whyLine = failError
      ? "that error is the recorded cause; the records do not say more about why it happened."
      : "the cause is not in the surviving records — do not guess it from the status alone.";
    nextLine = successorRunId
      ? `a successor ${successorRunId} already started before this failure — follow it with: agentts status ${successorRunId} --state-dir ${stateDir}; do not resubmit this run.`
      : "fix the cause named above, then submit the workflow again as a new run.";
  } else if (status === "held" && costPark) {
    headline = `Run ${runId} is paused mid-run: it hit its cost budget.`;
    failedLine = "nothing failed — the next step's dispatch was refused because it would cross the run's token/time cap, and the run parked there.";
    whyLine = clip(str(costPark.detail) ?? "the cost park record carries no detail.");
    nextLine = `raise the cap with: agentts budget ${runId} --max-tokens N --max-wall-ms N --state-dir ${stateDir} — then drive the queue with: agentts queue run --state-dir ${stateDir}`;
  } else if (status === "held" && heartbeatPark) {
    headline = `Run ${runId} is paused mid-run: a step went quiet too long (heartbeat timeout).`;
    failedLine = "nothing failed — the step produced no progress signal inside its heartbeat bound, so the run parked held at that step and the attempt's answer was discarded.";
    whyLine = clip(str(heartbeatPark.detail) ?? "the heartbeat park record carries no detail.");
    nextLine = `resume it for a fresh attempt with: agentts inbox resume ${runId} --state-dir ${stateDir} — then drive the queue with: agentts queue run --state-dir ${stateDir}`;
  } else if (status === "held" && budgetHold) {
    headline = `Run ${runId} is paused before starting, waiting on a budget decision.`;
    failedLine = "nothing failed — the run was held because its expected cost did not fit the budget check.";
    whyLine = clip(str(budgetHold.detail) ?? str(budgetHold.reason) ?? "the budget hold record carries no detail.");
    nextLine = "raise the budget, or wait for token reporting, then release the hold (there is no CLI release verb yet).";
  } else if (status === "held" || status === "suspended") {
    const question = str(gateEv?.question);
    headline = `Run ${runId} is paused, waiting for a human answer.`;
    failedLine = "nothing failed — the workflow reached a checkpoint and stopped there on purpose.";
    whyLine = question
      ? `the checkpoint asked: ${clip(question)}`
      : "the checkpoint question was not recorded in the surviving journal.";
    nextLine = `answer it with: agentts deliver-gate ${runId} '{"answer":"yes"}' --state-dir ${stateDir} — then drive the queue with: agentts queue run --state-dir ${stateDir}`;
  } else if (status === "cancelled") {
    const reason = str(cancelledEv?.reason) ?? str(q?.cancelReason);
    headline = `Run ${runId} was cancelled.`;
    failedLine = "nothing failed on its own — the run was stopped by a cancel.";
    whyLine = reason ? `the recorded reason: ${clip(reason)}` : "no cancel reason was recorded.";
    nextLine = "nothing is owed; submit the workflow again as a new run if the work is still wanted.";
  } else if (status === "queued") {
    headline = `Run ${runId} is queued and has not started yet.`;
    failedLine = "nothing — it has not run yet.";
    whyLine = "it is waiting for the queue to be driven.";
    nextLine = `drive the queue with: agentts queue run --state-dir ${stateDir}`;
  } else if (status === "running") {
    headline = `Run ${runId} is in progress (or was, when its records were last written).`;
    failedLine = stepErrors.length
      ? `${stepErrors.length} step${stepErrors.length === 1 ? "" : "s"} reported an error so far; no final outcome is recorded yet.`
      : "nothing so far, and no final outcome is recorded yet.";
    whyLine = "the journal ends mid-run — either it is still working or its driver stopped without recording an outcome.";
    nextLine = `check again shortly; if it never moves, drive the queue with: agentts queue run --state-dir ${stateDir}`;
  } else {
    headline = `Run ${runId} has records, but they do not settle what happened.`;
    failedLine = "unknown — the surviving records name no outcome.";
    whyLine = `the recorded queue status is ${queueStatus ? `"${queueStatus}"` : "absent"} and the journal carries no completed, failed, held, or cancelled outcome.`;
    nextLine = `inspect the records under ${stateDir} (queue.json and journals/) before acting on this run.`;
  }

  // ---- record-quality caveats, named never hidden
  const caveats: string[] = [];
  if (input.queueError) {
    caveats.push(`the queue file could not be read (${clip(input.queueError, 200)}) — this summary rests on the journal alone and may miss queue-only facts.`);
  } else if (!q && seg.length) {
    caveats.push("no queue entry survives for this run — this summary rests on the journal alone.");
  }
  if (q && seg.length === 0 && status !== "queued") {
    caveats.push("no journal survives for this run — step-by-step detail is unavailable, so this summary rests on the queue entry alone.");
  }
  if (input.corruptJournalLines) {
    caveats.push(`${input.corruptJournalLines} corrupt journal line${input.corruptJournalLines === 1 ? " was" : "s were"} skipped while reading (see corruption.log in the state directory) — the summary covers the readable records only.`);
  }
  if (unrecognized > 0) {
    caveats.push(`${unrecognized} journal entr${unrecognized === 1 ? "y was" : "ies were"} not in a recognizable shape and ${unrecognized === 1 ? "was" : "were"} ignored.`);
  }

  const lines = [
    headline,
    `What ran: ${ranParts.length ? ranParts.join("; ") : "nothing is recorded as having run"}.`,
    `What failed: ${failedLine}`,
    `Why: ${whyLine}`,
    `Next step: ${nextLine}`,
    ...caveats.map((c) => `Record warning: ${c}`),
    `status: ${status}`,
  ];
  return { status, text: lines.join("\n"), missing };
}
