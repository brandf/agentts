/**
 * Plain-words run timeline (backlog slice 21 — the run
 * timeline UI demoted to a plain-words CLI verb only; no
 * web/UI surface is built or implied).
 *
 * `agentts timeline <runId>` prints what happened, in the order it
 * was recorded: each step the workflow asked for, how long it took,
 * every retry, and every failure — in plain words, from the same
 * records `agentts status` reads (latest queue entry + journal).
 * `agentts profile` remains the detailed profiler view (counters,
 * call sites, branch journals, HTML); this is the readable story.
 *
 * Records are evidence, never a script (the run-summary rule):
 * anything missing, partial, or unrecognized is named as such, a
 * duration is shown only when the journal carries the timestamps
 * or the measured wallMs to prove it, and hostile record shapes
 * never throw and never invent an outcome. Every recorded attempt
 * under the run id is shown, labelled — an earlier attempt is
 * history, and the closing status line (from summarizeRun, so the
 * two verbs can never disagree) reflects the latest segment.
 *
 * Branch (fork) steps live in separate journals, which this view
 * does not read; a fork is named and pointed at `agentts profile`.
 * The rendered entries are bounded so a huge journal cannot blow a
 * caller's stdout budget; the closing counts always cover every
 * recorded event, shown or not.
 */
import { plainStepType, summarizeRun, type RunSummaryInput } from "./run-summary";

export interface RunTimeline {
  /** Plain status word, identical to summarizeRun's. */
  status: string;
  /** The full multi-line plain-words timeline. */
  text: string;
  /** True when no record of the run exists at all. */
  missing: boolean;
}

/** Rendered step/standalone entries cap (counts still cover all). */
const MAX_ENTRIES = 200;

type Ev = Record<string, unknown>;

function isEv(v: unknown): v is Ev {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
function str(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}
function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}
/** Recorded text, made safe to print on one line: whitespace
 * collapsed (a recorded string must not forge timeline lines),
 * length clipped. */
function clean(s: string, n = 200): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
}
function wallTs(ev: Ev): number | undefined {
  const t = str(ev.wallTs);
  if (!t) return undefined;
  const ms = Date.parse(t);
  return Number.isFinite(ms) ? ms : undefined;
}
/** Plain duration: "850ms", "1.2 seconds", "3 minutes 5 seconds". */
export function plainDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) {
    const r = Math.round(s * 10) / 10;
    return `${Number.isInteger(r) ? r.toFixed(0) : r} second${r === 1 ? "" : "s"}`;
  }
  const m = Math.floor(s / 60);
  const rs = Math.round(s % 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"}${rs ? ` ${rs} second${rs === 1 ? "" : "s"}` : ""}`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  if (h < 48) return `${h} hour${h === 1 ? "" : "s"}${rm ? ` ${rm} minute${rm === 1 ? "" : "s"}` : ""}`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? "" : "s"}${h % 24 ? ` ${h % 24} hour${h % 24 === 1 ? "" : "s"}` : ""}`;
}

/** What a step asked for, in plain words, from its recorded arg.
 * Only the identifying field is shown (spec / command / question /
 * wait length) — never the whole arg blob. */
function stepSubject(type: string, arg: unknown): string {
  if (!isEv(arg)) return "";
  const spec = str(arg.spec);
  if (spec) return ` "${clean(spec, 120)}"`;
  const cmd = str(arg.cmd);
  if (cmd) {
    const args = Array.isArray(arg.args)
      ? arg.args.filter((a): a is string => typeof a === "string").join(" ")
      : "";
    const env = str(arg.environment);
    return ` "${clean(args ? `${cmd} ${args}` : cmd, 160)}"${env ? ` in environment "${clean(env, 80)}"` : ""}`;
  }
  const question = str(arg.question);
  if (question) return ` "${clean(question, 160)}"`;
  const ms = num(arg.ms);
  if (ms !== undefined && ms >= 0) return ` for ${plainDuration(ms)}`;
  const at = str(arg.at);
  if (at) return ` until ${clean(at, 60)}`;
  const artifactName = str(arg.name);
  if (type === "artifact" && artifactName) {
    const op = str(arg.op);
    return ` ${op === "get" ? "reading" : op === "put" ? "publishing" : "passing"} "${clean(artifactName, 120)}"`;
  }
  if (type === "saga") {
    const sagaName = str(arg.saga);
    const op = str(arg.op);
    const stepName = str(arg.step);
    if (sagaName) return ` "${clean(sagaName, 80)}"${op ? ` ${clean(op, 40)}` : ""}${stepName ? ` step "${clean(stepName, 80)}"` : ""}`;
  }
  if (type === "lifecycle") {
    const op = str(arg.op);
    const changeId = str(arg.changeId);
    if (op) return ` ${clean(op, 60)}${changeId ? ` "${clean(changeId, 80)}"` : ""}`;
  }
  if (type === "fanout") {
    const fanoutName = str(arg.fanout);
    const op = str(arg.op);
    const branchId = str(arg.branchId);
    if (fanoutName) return ` "${clean(fanoutName, 80)}"${op ? ` ${clean(op, 40)}` : ""}${branchId ? ` branch "${clean(branchId, 80)}"` : ""}`;
  }
  const environment = str(arg.environment);
  const workflow = str(arg.workflow) ?? str(arg.workflowPath) ?? str(arg.path);
  if (workflow) return ` "${clean(workflow, 160)}"`;
  if (environment) return ` in environment "${clean(environment, 80)}"`;
  void type;
  return "";
}

/** Error text from a recorded value of unknown shape. */
function errorText(v: unknown): string | undefined {
  const s = str(v);
  if (s) return clean(s, 300);
  if (isEv(v)) {
    const m = str(v.message) ?? str(v.error);
    if (m) return clean(m, 300);
  }
  return undefined;
}

interface Step {
  kind: "step";
  n: number;
  trapId: string | undefined;
  type: string;
  subject: string;
  startedWall: number | undefined;
  outcome: "answered" | "host-answered" | "failed" | "unanswered";
  durationMs: number | undefined;
  gateHoldMs: number | undefined;
  virtualMs: number;
  error: string | undefined;
  sub: string[];
}
interface Standalone {
  kind: "line";
  text: string;
}
type Entry = Step | Standalone;

interface Attempt {
  /** 1-based attempt number, or 0 for records before any start. */
  n: number;
  startedAt: string | undefined;
  entries: Entry[];
  suspends: number;
  outcome: string;
  firstWall: number | undefined;
  lastWall: number | undefined;
}

export function renderRunTimeline(input: RunSummaryInput): RunTimeline {
  const { runId, stateDir } = input;
  const summary = summarizeRun(input);
  const q = isEv(input.queueEntry) ? input.queueEntry : null;
  const rawEvents = Array.isArray(input.events) ? input.events : [];
  const all = rawEvents.filter(isEv);
  const unrecognized = rawEvents.length - all.length;

  if (summary.missing) {
    return {
      status: summary.status,
      missing: true,
      text: [
        `No record of run ${runId} was found in ${stateDir}.`,
        "Nothing ran under this run id here — there is no queue entry and no journal for it, so there is no timeline to show.",
        "The run id may be mistyped, or the run may live in a different state directory; nothing in these records says which.",
        `Next step: check the run id, or list what is here with: agentts runs --state-dir ${stateDir}`,
        `status: ${summary.status}`,
      ].join("\n"),
    };
  }

  // ---- split into attempts at each lifecycle "started"
  const attempts: Attempt[] = [];
  let cur: Attempt | null = null;
  let attemptNo = 0;
  const ensure = (): Attempt => {
    if (!cur) {
      cur = { n: 0, startedAt: undefined, entries: [], suspends: 0, outcome: "", firstWall: undefined, lastWall: undefined };
      attempts.push(cur);
    }
    return cur;
  };

  let stepNo = 0;
  let steps = 0;
  let answered = 0;
  let failedSteps = 0;
  let retries = 0;
  let failures = 0;
  let lastFailure: string | undefined;
  let sawFork = false;
  let backwardsClocks = 0;
  let progressEvents = 0;
  // Steps still awaiting an answer, by trapId (queue: a trapId may
  // legitimately recur across attempts, and hostile journals may
  // repeat one inside an attempt — earliest unanswered wins).
  const pending = new Map<string, Step[]>();
  const latestByTrap = new Map<string, Step>();
  const gateHeldAt = new Map<string, number | undefined>();

  const attach = (trapId: string | undefined, line: string): boolean => {
    const step = trapId ? latestByTrap.get(trapId) : undefined;
    if (!step) return false;
    step.sub.push(line);
    return true;
  };

  for (const ev of all) {
    const kind = str(ev.event);
    if (kind === "lifecycle" && ev.lifecycle === "started") {
      attemptNo++;
      cur = {
        n: attemptNo,
        startedAt: str(ev.wallTs),
        entries: [],
        suspends: 0,
        outcome: "",
        firstWall: wallTs(ev),
        lastWall: wallTs(ev),
      };
      attempts.push(cur);
      pending.clear();
      latestByTrap.clear();
      gateHeldAt.clear();
      continue;
    }
    const att = ensure();
    const w = wallTs(ev);
    if (w !== undefined) {
      if (att.firstWall === undefined) att.firstWall = w;
      att.lastWall = w;
    }
    const trapId = str(ev.trapId);

    switch (kind) {
      case "lifecycle": {
        const lc = str(ev.lifecycle) ?? "unrecorded";
        if (lc === "suspended") att.suspends++;
        else if (lc === "resumed") { /* counted via suspends */ }
        else if (lc === "completed") att.outcome = "finished successfully";
        else if (lc === "failed") {
          const err = errorText(ev.error);
          att.outcome = err ? `failed: ${err}` : "failed (no error message recorded)";
          failures++;
          lastFailure = err ?? "the run failed with no error message recorded";
        } else {
          att.entries.push({ kind: "line", text: `the run recorded a lifecycle state "${clean(lc, 60)}"` });
        }
        break;
      }
      case "trap": {
        stepNo++;
        steps++;
        const type = str(ev.type) ?? "unrecorded";
        const step: Step = {
          kind: "step",
          n: stepNo,
          trapId,
          type,
          subject: stepSubject(type, ev.arg),
          startedWall: w,
          outcome: "unanswered",
          durationMs: undefined,
          gateHoldMs: undefined,
          virtualMs: 0,
          error: undefined,
          sub: [],
        };
        att.entries.push(step);
        if (trapId) {
          const queue = pending.get(trapId) ?? [];
          queue.push(step);
          pending.set(trapId, queue);
          latestByTrap.set(trapId, step);
        }
        break;
      }
      case "trap-dispatch": {
        if (ev.redispatched === true) {
          const step = trapId ? latestByTrap.get(trapId) : undefined;
          if (step?.type === "gate") {
            // A held checkpoint re-dispatches when the human
            // answer arrives — that is the designed resume,
            // not a retry of a failed dispatch.
            step.sub.push("resumed after the human answer was delivered");
          } else {
            retries++;
            const line = "retry: this step was sent out again after an earlier dispatch did not finish";
            if (!attach(trapId, line)) att.entries.push({ kind: "line", text: `${line} (step id ${trapId ? clean(trapId, 80) : "not recorded"})` });
          }
        }
        break;
      }
      case "trap-dispatched": {
        // The host recorded the answer; the workflow's receipt is
        // the trap-result that normally follows. Only settle the
        // step on this alone when no result ever arrives (the
        // outcome is downgraded at render if still host-answered).
        const step = trapId ? pending.get(trapId)?.[0] : undefined;
        if (step && step.outcome === "unanswered") {
          step.outcome = "host-answered";
          const wallMs = num(ev.wallMs);
          if (wallMs !== undefined && wallMs >= 0) step.durationMs = wallMs;
          const err = isEv(ev.result) ? errorText(ev.result.error) : undefined;
          const exitCode = isEv(ev.result) ? num(ev.result.exitCode) : undefined;
          if (err) step.error = err;
          else if (exitCode !== undefined && exitCode !== 0) step.error = `the command exited with code ${exitCode}`;
        }
        break;
      }
      case "trap-result":
      case "trap-error": {
        const queue = trapId ? pending.get(trapId) : undefined;
        const step = queue?.shift();
        if (!step) {
          const err = kind === "trap-error" ? errorText(ev.error) : undefined;
          att.entries.push({
            kind: "line",
            text: `an answer was recorded for step id ${trapId ? clean(trapId, 80) : "(not recorded)"} with no matching step before it in the journal${err ? ` — it reported an error: ${err}` : ""}`,
          });
          if (err) { failures++; lastFailure = err; }
          break;
        }
        if (trapId) latestByTrap.set(trapId, step);
        // Duration: the measured wallMs when recorded, else the
        // wall-clock difference step -> answer, else unknown.
        const wallMs = num(ev.wallMs);
        if (wallMs !== undefined && wallMs >= 0) step.durationMs = wallMs;
        else if (step.startedWall !== undefined && w !== undefined) {
          if (w >= step.startedWall) step.durationMs = w - step.startedWall;
          else backwardsClocks++;
        }
        if (trapId && gateHeldAt.has(trapId)) {
          const held = gateHeldAt.get(trapId);
          if (held !== undefined && w !== undefined && w >= held) step.gateHoldMs = w - held;
        }
        const exitCode = isEv(ev.result) ? num(ev.result.exitCode) : undefined;
        const resultErr =
          kind === "trap-error"
            ? (errorText(ev.error) ?? errorText(ev.result) ?? "the step reported an error with no message recorded")
            : isEv(ev.result)
              ? (errorText(ev.result.error) ??
                (ev.result.ok === false
                  ? "the answer reported ok=false"
                  : exitCode !== undefined && exitCode !== 0
                    ? `the command exited with code ${exitCode}${str(ev.result.stderr) ? `: ${clean(ev.result.stderr as string, 200)}` : ""}`
                    : undefined))
              : undefined;
        if (resultErr) {
          step.outcome = "failed";
          step.error = resultErr;
          failedSteps++;
          failures++;
          lastFailure = resultErr;
        } else {
          step.outcome = "answered";
          answered++;
        }
        break;
      }
      case "gate-held": {
        if (trapId) gateHeldAt.set(trapId, w);
        const question = str(ev.question);
        const line = `paused at a human checkpoint${question ? ` — asked: "${clean(question, 200)}"` : " (the question was not recorded)"}`;
        if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
        break;
      }
      case "job-requeued": {
        retries++;
        const reason = str(ev.reason);
        const line = `retry: the work was put back in the queue${reason ? ` — ${clean(reason, 200)}` : " (no reason recorded)"}`;
        if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
        break;
      }
      case "job-attempt": {
        retries++;
        const attemptsCount = num(ev.attempts);
        const worker = str(ev.workerId) ?? str(ev.worker);
        const line = `retry: a new attempt started${worker ? ` on worker ${clean(worker, 80)}` : ""}${attemptsCount !== undefined ? ` (recorded attempt count ${attemptsCount})` : ""}`;
        if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
        break;
      }
      case "job-nudged": {
        const silent = num(ev.silentMs);
        const line = `the worker went quiet and was nudged${silent !== undefined && silent >= 0 ? ` after ${plainDuration(silent)} of silence` : ""}`;
        if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
        break;
      }
      case "validation-error": {
        retries++;
        const phase = str(ev.phase);
        const attempt = num(ev.attempt);
        const first = Array.isArray(ev.errors) ? ev.errors.find(isEv) : undefined;
        const detail = first ? (str(first.message) ?? str(first.issue) ?? str(first.code)) : undefined;
        const line = `retry: the answer was rejected${phase ? ` by the ${clean(phase, 40)} check` : ""}${attempt !== undefined ? ` (repair attempt ${attempt})` : ""} and sent back for repair${detail ? ` — ${clean(detail, 200)}` : ""}`;
        if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
        break;
      }
      case "clock-advance": {
        const from = str(ev.from);
        const to = str(ev.to);
        const delta = from && to ? Date.parse(to) - Date.parse(from) : NaN;
        // A clock advance inside a pending wait step belongs to
        // that step (virtual wait, not real time); otherwise it
        // stands on its own line.
        const pendingSteps = [...pending.values()].flat();
        const waitStep = pendingSteps.find((s) => s.type === "sleep" && s.outcome === "unanswered");
        if (waitStep && Number.isFinite(delta) && delta > 0) {
          waitStep.virtualMs += delta;
        } else {
          const reason = str(ev.reason);
          att.entries.push({
            kind: "line",
            text: `the run's clock advanced${Number.isFinite(delta) && delta > 0 ? ` by ${plainDuration(delta)}` : ""}${reason ? ` (${clean(reason, 80)})` : ""} — virtual time, not real waiting`,
          });
        }
        break;
      }
      case "fork": {
        sawFork = true;
        const branches = num(ev.branches);
        att.entries.push({
          kind: "line",
          text: `split into ${branches !== undefined ? branches : "an unrecorded number of"} parallel branch${branches === 1 ? "" : "es"}`,
        });
        break;
      }
      case "join":
        att.entries.push({ kind: "line", text: "the parallel branches rejoined" });
        break;
      case "run-child": {
        const child = str(ev.childRunId) ?? str(ev.runId);
        att.entries.push({ kind: "line", text: `started a child run${child && child !== runId ? ` ${clean(child, 80)}` : ""}` });
        break;
      }
      case "run-child-cancelled":
        att.entries.push({ kind: "line", text: "a child run was cancelled" });
        break;
      case "run-cancelled": {
        const reason = str(ev.reason);
        att.outcome = `cancelled${reason ? `: ${clean(reason, 200)}` : ""}`;
        att.entries.push({ kind: "line", text: `the run was cancelled${reason ? ` — ${clean(reason, 200)}` : " (no reason recorded)"}` });
        break;
      }
      case "host-crash": {
        failures++;
        const detail = errorText(ev.error) ?? str(ev.reason) ?? str(ev.detail);
        lastFailure = detail ? clean(detail, 300) : "the host process crashed mid-run";
        att.entries.push({ kind: "line", text: `the host process crashed mid-run${detail ? ` — ${clean(detail, 200)}` : ""}` });
        break;
      }
      case "host-crash-resumed":
        att.entries.push({ kind: "line", text: "the run resumed after the host crash" });
        break;
      case "queue-repaired": {
        const reason = str(ev.reason);
        att.entries.push({ kind: "line", text: `the queue entry was repaired${reason ? ` — ${clean(reason, 200)}` : ""}` });
        break;
      }
      case "drive-cap":
        att.entries.push({ kind: "line", text: "the drive stopped at its step cap and will resume on a later drive" });
        break;
      case "trap-code-mismatch": {
        failures++;
        const file = str(ev.file);
        lastFailure = "the workflow code changed after submit and a step was refused";
        att.entries.push({ kind: "line", text: `a step was refused because the workflow code changed after submit${file ? ` (${clean(file, 160)})` : ""}` });
        break;
      }
      case "engine-version-mismatch":
        att.entries.push({ kind: "line", text: "the run's snapshot was written by a different engine version" });
        break;
      case "artifact-put":
      case "artifact-get": {
        const name = str(ev.name);
        const version = num(ev.version);
        const line = kind === "artifact-put"
          ? `published named output${name ? ` "${clean(name, 120)}"` : ""}${version !== undefined ? ` (version ${version})` : ""}${ev.idempotent === true ? " — already recorded, not duplicated" : ""}`
          : `read named output${name ? ` "${clean(name, 120)}"` : ""}${version !== undefined ? ` (version ${version})` : ""}`;
        if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
        break;
      }
      case "environment-use":
      case "environment-approved":
      case "environment-denied": {
        const env = str(ev.environment);
        const line = kind === "environment-use"
          ? `used protected environment${env ? ` "${clean(env, 80)}"` : ""} (secret values are never shown)`
          : kind === "environment-approved"
            ? `a human approved use of environment${env ? ` "${clean(env, 80)}"` : ""} for this run`
            : `a human denied use of environment${env ? ` "${clean(env, 80)}"` : ""} — that command did not run`;
        if (kind === "environment-denied") { failures++; lastFailure = line; }
        if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
        break;
      }
      case "version-marker": {
        const changeId = str(ev.changeId);
        const version = num(ev.version);
        const branch = str(ev.branch);
        const line = `took the ${branch ? clean(branch, 40) : version !== undefined && version < 0 ? "old" : "new"} branch for change${changeId ? ` "${clean(changeId, 80)}"` : ""}${version !== undefined ? ` (recorded version ${version})` : ""}`;
        if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
        break;
      }
      case "search-attributes-updated": {
        const set = Array.isArray(ev.set) ? ev.set.filter((x): x is string => typeof x === "string") : [];
        const deleted = Array.isArray(ev.deleted) ? ev.deleted.filter((x): x is string => typeof x === "string") : [];
        const parts = [
          ...(set.length ? [`set ${set.slice(0, 8).map((k) => clean(k, 60)).join(", ")}`] : []),
          ...(deleted.length ? [`removed ${deleted.slice(0, 8).map((k) => clean(k, 60)).join(", ")}`] : []),
        ];
        const line = `updated the run's search labels${parts.length ? ` (${parts.join("; ")})` : ""}`;
        if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
        break;
      }
      case "state-set":
      case "state-edited": {
        // Keys only, never values: the timeline is plain
        // words for a human; the journal diff holds values.
        const diff = ev.diff && typeof ev.diff === "object" && !Array.isArray(ev.diff)
          ? Object.keys(ev.diff as Record<string, unknown>).sort()
          : [];
        const by = str(ev.editedBy);
        const bound = ev.boundLocals === true;
        const line = kind === "state-set"
          ? bound
            ? `bound its snapshot locals to its working state${diff.length ? ` (${diff.slice(0, 8).map((k) => clean(k, 60)).join(", ")})` : ""} — a held-state edit refreshes them in place on resume`
            : `published its working state${diff.length ? ` (${diff.slice(0, 8).map((k) => clean(k, 60)).join(", ")})` : ""}`
          : `a human${by ? ` (${clean(by, 60)})` : ""} edited the held run's state before resume${diff.length ? ` (${diff.slice(0, 8).map((k) => clean(k, 60)).join(", ")})` : ""}${bound ? " — the bound snapshot locals refresh in place on resume" : ""} — the diff is in the journal`;
        if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
        break;
      }
      case "store-put":
      case "store-delete": {
        // Key + revision only, never the value (slice 6).
        const key = str(ev.key);
        const revision = num(ev.revision);
        const line = kind === "store-put"
          ? `remembered${key ? ` "${clean(key, 120)}"` : " a memory"} in the cross-thread store${revision !== undefined ? ` (revision ${revision})` : ""} — later runs can retrieve it`
          : `forgot${key ? ` "${clean(key, 120)}"` : " a memory"} from the cross-thread store`;
        if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
        break;
      }
      case "continued-as-new": {
        const successor = str(ev.successorRunId);
        const generation = num(ev.generation);
        const carried = Array.isArray(ev.carriedStateKeys)
          ? ev.carriedStateKeys.filter((k): k is string => typeof k === "string")
          : [];
        const line = `continued as a fresh run${successor ? ` ${clean(successor, 100)}` : ""}${generation !== undefined ? ` (generation ${generation})` : ""} — this run ends here and the successor carries on${carried.length ? `, carrying its state document (${carried.slice(0, 8).map((k) => clean(k, 60)).join(", ")})` : ""}`;
        att.outcome = att.outcome || `continued as ${successor ? clean(successor, 100) : "a fresh run"}`;
        if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
        break;
      }
      case "timer-fired":
        att.entries.push({ kind: "line", text: "a durable timer fired and the run woke" });
        break;
      case "durability-recovery": {
        const recorded = num(ev.recordedTraps);
        att.entries.push({
          kind: "line",
          text: `async durability recovery: the driver was killed before the buffered journal tail flushed, so the run restarted from its input${recorded !== undefined ? ` reusing ${recorded} recorded step answer${recorded === 1 ? "" : "s"}` : ""} and re-running unrecorded steps`,
        });
        break;
      }
      case "sleep-deadline": {
        const wakeAt = str(ev.wakeAt) ?? str(ev.at) ?? str(ev.deadline);
        att.entries.push({ kind: "line", text: `went to sleep durably${wakeAt ? ` until ${clean(wakeAt, 60)}` : ""} — a restart wakes it from the recorded deadline` });
        break;
      }
      case "gate-answered":
      case "signal-delivered":
      case "chat-workflow-approved": {
        const name = str(ev.name) ?? str(ev.signal);
        const line = kind === "chat-workflow-approved"
          ? "a human approved the from-chat workflow, so its steps may run"
          : `a human answer was delivered${name ? ` for "${clean(name, 80)}"` : ""}`;
        if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
        break;
      }
      case "cancel-requested":
      case "cancel-delivered": {
        const reason = str(ev.reason);
        const line = kind === "cancel-requested"
          ? `cancellation was requested${reason ? ` — ${clean(reason, 200)}` : ""}; the run gets to clean up at its next step`
          : "the cancellation was delivered to the workflow";
        att.entries.push({ kind: "line", text: line });
        break;
      }
      case "cost-budget-parked":
      case "cost-budget-updated": {
        const detail = str(ev.detail) ?? str(ev.reason);
        const line = kind === "cost-budget-parked"
          ? `paused at its cost budget${detail ? ` — ${clean(detail, 200)}` : ""}`
          : "its cost budget was changed";
        if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
        break;
      }
      case "automation-fired":
      case "automation-failed": {
        const rule = str(ev.rule) ?? str(ev.name);
        const line = kind === "automation-fired"
          ? `an automation rule${rule ? ` "${clean(rule, 80)}"` : ""} fired from this run`
          : `an automation rule${rule ? ` "${clean(rule, 80)}"` : ""} failed to fire`;
        if (kind === "automation-failed") { failures++; lastFailure = line; }
        att.entries.push({ kind: "line", text: line });
        break;
      }
      case "run-child-detached": {
        const child = str(ev.childRunId);
        att.entries.push({ kind: "line", text: `a child run${child ? ` ${clean(child, 80)}` : ""} was left running independently` });
        break;
      }
      case "parent-close-policy": {
        const policy = str(ev.policy) ?? str(ev.parentClosePolicy);
        att.entries.push({ kind: "line", text: `recorded what happens to its children when it ends${policy ? `: ${clean(policy, 60)}` : ""}` });
        break;
      }
      case "fork-seed":
        att.entries.push({ kind: "line", text: "this run was forked from an earlier run's recorded steps" });
        break;
      case "fork-divergence": {
        failures++;
        lastFailure = "the forked run diverged from its recorded steps";
        att.entries.push({ kind: "line", text: "the forked run diverged from the steps it was seeded with" });
        break;
      }
      case "queue-started":
        att.entries.push({ kind: "line", text: "the queue driver picked this run up" });
        break;
      case "trap-timeout": {
        // Timeout taxonomy in plain words: which bound, parked
        // (heartbeat — held for a resume decision, not a
        // failure) or settled (the step threw TrapTimeout).
        const tkind = str(ev.kind);
        const plain =
          tkind === "schedule-to-start"
            ? "schedule-to-start timeout — the step sat queued too long before it started, so it never ran"
            : tkind === "start-to-close"
              ? "start-to-close timeout — the step ran too long without finishing, so its late answer was discarded"
              : tkind === "heartbeat"
                ? "heartbeat timeout — the step went quiet too long without a progress signal"
                : `timeout of recorded kind "${clean(tkind ?? "unrecorded", 40)}"`;
        const bound = num(ev.boundMs);
        const observed = num(ev.observedMs);
        const numbers =
          bound !== undefined && observed !== undefined
            ? ` (bound ${plainDuration(bound)}, observed ${plainDuration(observed)})`
            : "";
        const line = ev.action === "parked"
          ? `${plain}${numbers} — the run parked held here, not failed; resume it from the parked inbox for a fresh attempt`
          : `${plain}${numbers} — the step settled with that named timeout`;
        if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
        break;
      }
      case "trap-timeout-resumed": {
        const line = "the heartbeat park was resumed from the inbox — the step re-dispatches as a fresh attempt";
        if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
        break;
      }
      case "trap-timeout-refused": {
        failures++;
        const detail = str(ev.detail);
        const line = `a step's timeout bounds were refused as invalid${detail ? ` — ${clean(detail, 200)}` : ""}; nothing was dispatched`;
        lastFailure = line;
        if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
        break;
      }
      case "trap-progress":
      case "trap-progress-dropped":
        // Streaming progress can be voluminous; the step line
        // already carries the outcome. Counted in totals via
        // the journal, never rendered one-per-event.
        progressEvents++;
        break;
      case "job-name-resolved":
      case "job-owner-resolved":
        break;
      case "note": {
        const text = str(ev.text) ?? str(ev.message) ?? str(ev.note);
        if (text) att.entries.push({ kind: "line", text: `note: ${clean(text, 200)}` });
        break;
      }
      case undefined:
        att.entries.push({ kind: "line", text: "a journal entry with no recorded event type (not interpreted here)" });
        break;
      default: {
        if (kind.startsWith("saga-")) {
          const op = kind.slice("saga-".length);
          const sagaName = str(ev.saga);
          const stepName = str(ev.step);
          const detail = str(ev.detail);
          const plain: Record<string, string> = {
            begin: "started a rollback-guarded section",
            step: "completed a guarded step (its undo is registered)",
            hook: "registered an undo hook",
            compensate: "ran an undo",
            compensated: "finished undoing",
            "compensation-failed": "an undo FAILED",
            done: "finished the rollback-guarded section cleanly",
            failed: "the rollback-guarded section failed and rolled back",
          };
          const line = `${plain[op] ?? `recorded a rollback event "${clean(op, 40)}"`}${sagaName ? ` in "${clean(sagaName, 80)}"` : ""}${stepName ? ` (step "${clean(stepName, 80)}")` : ""}${detail ? ` — ${clean(detail, 200)}` : ""}`;
          if (op === "compensation-failed" || op === "failed") { failures++; lastFailure = line; }
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("fanout-")) {
          const op = kind.slice("fanout-".length);
          const fanoutName = str(ev.fanout);
          const branchId = str(ev.branchId);
          const count = num(ev.count);
          const policy = str(ev.policy);
          const succeeded = num(ev.succeeded);
          const failedCount = num(ev.failed);
          const detail = str(ev.detail);
          const plain: Record<string, string> = {
            begin: `fanned out into ${count ?? "?"} parallel branch${count === 1 ? "" : "es"}${policy ? ` (${clean(policy, 40)})` : ""}`,
            "branch-ok": "a fanout branch finished",
            "branch-failed": "a fanout branch FAILED",
            done: `the fanout finished (${succeeded ?? "?"} ok, ${failedCount ?? "?"} failed)`,
            failed: "the fanout failed fast",
          };
          const line = `${plain[op] ?? `recorded a fanout event "${clean(op, 40)}"`}${fanoutName ? ` in "${clean(fanoutName, 80)}"` : ""}${branchId ? ` (branch "${clean(branchId, 80)}")` : ""}${detail ? ` — ${clean(detail, 200)}` : ""}`;
          if (op === "branch-failed" || op === "failed") { failures++; lastFailure = line; }
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("tool-call-")) {
          const op = kind.slice("tool-call-".length);
          const toolName = str(ev.tool);
          const attempt = num(ev.attempt) ?? num(ev.attempts);
          const failure = str(ev.failure);
          const plain: Record<string, string> = {
            attempt: failure ? `tool attempt ${attempt ?? "?"} FAILED (${clean(failure, 160)})` : `tool attempt ${attempt ?? "?"} succeeded`,
            done: ev.cacheHit === true ? "tool result served from cache (tool did not run)" : `tool finished after ${attempt ?? "?"} attempt(s)`,
            failed: `tool FAILED after ${attempt ?? "?"} attempt(s)${failure ? ` (${clean(failure, 160)})` : ""}`,
            "cache-corrupt": "tool cache entry was corrupt — treated as a miss",
          };
          const line = `${plain[op] ?? `recorded a tool-call event "${clean(op, 40)}"`}${toolName ? ` — tool "${clean(toolName, 80)}"` : ""}`;
          if (op === "failed") { failures++; lastFailure = line; }
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("model-call-")) {
          const op = kind.slice("model-call-".length);
          const providerName = str(ev.provider);
          const modelName = str(ev.model);
          const attempt = num(ev.attempt) ?? num(ev.attempts);
          const failure = str(ev.failure);
          const usage = ev.usage && typeof ev.usage === "object"
            ? `usage ${num((ev.usage as any).inputTokens) ?? "?"} in / ${num((ev.usage as any).outputTokens) ?? "?"} out tokens`
            : "usage unknown (provider reported none)";
          const plain: Record<string, string> = {
            attempt: failure ? `model attempt ${attempt ?? "?"} FAILED (${clean(failure, 160)})` : `model attempt ${attempt ?? "?"} succeeded (${usage})`,
            done: ev.cacheHit === true ? `model result served from cache (provider did not run; ${usage})` : `model finished after ${attempt ?? "?"} attempt(s) (${usage})`,
            failed: `model FAILED after ${attempt ?? "?"} attempt(s)${failure ? ` (${clean(failure, 160)})` : ""}`,
            "cache-corrupt": "model cache entry was corrupt — treated as a miss",
          };
          const line = `${plain[op] ?? `recorded a model-call event "${clean(op, 40)}"`}${providerName ? ` — provider "${clean(providerName, 80)}"` : ""}${modelName ? ` model "${clean(modelName, 80)}"` : ""}`;
          if (op === "failed") { failures++; lastFailure = line; }
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("handoff-")) {
          const op = kind.slice("handoff-".length);
          const to = str(ev.to);
          const agent = str(ev.agent);
          const detail = str(ev.detail);
          const plain: Record<string, string> = {
            begin: "handed off",
            return: "handoff returned",
            failed: "handoff FAILED",
          };
          const line = `${plain[op] ?? `recorded a handoff event "${clean(op, 40)}"`}${to ? ` to "${clean(to, 120)}"` : ""}${agent ? ` (agent "${clean(agent, 80)}")` : ""}${detail ? ` — ${clean(detail, 200)}` : ""}`;
          if (op === "failed") { failures++; lastFailure = line; }
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("eval-")) {
          const op = kind.slice("eval-".length);
          const evalName = str(ev.name);
          const score = num(ev.score);
          const threshold = num(ev.threshold);
          const plain: Record<string, string> = {
            scored: `eval passed (${score ?? "?"} >= ${threshold ?? "?"})`,
            parked: `eval below threshold (${score ?? "?"} < ${threshold ?? "?"}) — parked for override/fail`,
            overridden: `eval override accepted (${score ?? "?"} < ${threshold ?? "?"})`,
            failed: `eval FAILED (${score ?? "?"} < ${threshold ?? "?"})`,
          };
          const line = `${plain[op] ?? `recorded an eval event "${clean(op, 40)}"`}${evalName ? ` — eval "${clean(evalName, 80)}"` : ""}`;
          if (op === "failed") { failures++; lastFailure = line; }
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "version-pinned" || kind === "version-drift") {
          const line = kind === "version-pinned"
            ? `pinned prompt "${clean(str(ev.promptName) ?? "?", 80)}@${clean(str(ev.promptVersion) ?? "?", 40)}" + model "${clean(str(ev.modelName) ?? "?", 80)}@${clean(str(ev.modelVersion) ?? "?", 40)}"${ev.registryChecked === true ? " (registry checked)" : " (no registry)"}`
            : `version DRIFT refused — ${clean(str(ev.source) ?? "pin", 120)} pins ${clean(str(ev.expected) ?? "?", 160)}, presented ${clean(str(ev.presented) ?? "?", 160)}`;
          if (kind === "version-drift") { failures++; lastFailure = line; }
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("structured-")) {
          const op = kind.slice("structured-".length);
          const sName = str(ev.name);
          const attempt = num(ev.attempt) ?? num(ev.attempts);
          const plain: Record<string, string> = {
            repair: `structured output repair attempt ${attempt ?? "?"}`,
            validated: `structured output valid after ${attempt ?? "?"} attempt(s)${ev.repaired === true ? " (repaired)" : ""}`,
            parked: "structured output invalid — parked for accept/fail",
            accepted: "structured output accepted despite invalidity",
            failed: "structured output FAILED validation",
          };
          const line = `${plain[op] ?? `recorded a structured event "${clean(op, 40)}"`}${sName ? ` — "${clean(sName, 80)}"` : ""}`;
          if (op === "failed") { failures++; lastFailure = line; }
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("guardrail-")) {
          const op = kind.slice("guardrail-".length);
          const ruleName = str(ev.rule);
          const dir = str(ev.direction);
          const count = num(ev.count) ?? num(ev.matches);
          const plain: Record<string, string> = {
            checked: `guardrail checked ${dir ?? "?"} text (${Array.isArray(ev.checked) ? ev.checked.length : "?"} rule(s), ${num(ev.redactionCount) ?? 0} redaction(s))`,
            redacted: `guardrail redacted ${count ?? "?"} match(es) in ${dir ?? "?"} text`,
            blocked: `guardrail BLOCKED ${dir ?? "?"} text (${count ?? "?"} match(es)) — content did not pass`,
          };
          const line = `${plain[op] ?? `recorded a guardrail event "${clean(op, 40)}"`}${ruleName ? ` — rule "${clean(ruleName, 80)}"` : ""}`;
          if (op === "blocked") { failures++; lastFailure = line; }
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("grounded-answer-")) {
          const op = kind.slice("grounded-answer-".length);
          const cited = `${num(ev.citedCount) ?? "?"}/${num(ev.claimCount) ?? "?"} claim(s) cited`;
          const plain: Record<string, string> = {
            checked: `grounded answer checked — ${cited} from ${num(ev.sourceCount) ?? "?"} source(s)`,
            parked: `grounded answer PARKED uncited — ${cited}, uncited claim(s) [${Array.isArray(ev.uncitedClaimIndexes) ? ev.uncitedClaimIndexes.join(", ") : "?"}] — override or fail?`,
            overridden: `grounded answer overridden despite uncited claims — ${cited}`,
            failed: `grounded answer FAILED — uncited claims did not pass (${cited})`,
          };
          const line = plain[op] ?? `recorded a grounded-answer event "${clean(op, 40)}"`;
          if (op === "failed") { failures++; lastFailure = line; }
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("approval-")) {
          const op = kind.slice("approval-".length);
          const who = clean(str(ev.approver) ?? "?", 80);
          const chain = Array.isArray(ev.chain) ? ev.chain.join(" -> ") : "?";
          const plain: Record<string, string> = {
            parked: `approval requested from ${who} (chain ${clean(chain, 160)}) — approve or reject?`,
            escalated: `approval ESCALATED from ${clean(str(ev.fromApprover) ?? "?", 80)} to ${who} (level ${num(ev.level) ?? "?"}) — no answer in time`,
            approved: `approval APPROVED by ${who} (level ${num(ev.level) ?? "?"}, ${num(ev.escalations) ?? 0} escalation(s))`,
            rejected: `approval REJECTED by ${who} (level ${num(ev.level) ?? "?"})`,
            expired: `approval EXPIRED with no decision (last approver ${who}, level ${num(ev.level) ?? "?"}) — did not pass`,
          };
          const line = plain[op] ?? `recorded an approval event "${clean(op, 40)}"`;
          if (op === "expired" || op === "rejected") { failures++; lastFailure = line; }
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "trace-span-started" || kind === "trace-span-ended") {
          const depth = Math.min(32, Math.max(0, num(ev.depth) ?? 0));
          const indent = "  ".repeat(depth);
          const spanName = clean(str(ev.name) ?? "?", 80);
          const attrs = ev.attributes && typeof ev.attributes === "object"
            ? Object.entries(ev.attributes as Record<string, unknown>)
                .map(([k, v]) => `${clean(k, 40)}=${clean(String(v), 60)}`).join(" ")
            : "";
          const line = kind === "trace-span-started"
            ? `${indent}span "${spanName}" started${attrs ? ` (${attrs})` : ""}`
            : `${indent}span "${spanName}" ended ${clean(str(ev.status) ?? "ok", 20)} in ${num(ev.durationMs) ?? "?"}ms${attrs ? ` (${attrs})` : ""}`;
          if (kind === "trace-span-ended" && ev.status === "error") { failures++; lastFailure = line; }
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "feedback-parked" || kind === "feedback-recorded") {
          const scale = `${num(ev.minRating) ?? 1}-${num(ev.maxRating) ?? 5}`;
          const line = kind === "feedback-parked"
            ? `feedback requested on output (${num(ev.outputChars) ?? "?"} chars, rating ${scale}) — waiting for a human`
            : `feedback recorded — rating ${num(ev.rating) ?? "?"}/${num(ev.maxRating) ?? 5} by ${clean(str(ev.by) ?? "operator", 80)}${str(ev.comment) ? `: "${clean(str(ev.comment)!, 120)}"` : ""}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "plan-created" || kind === "plan-updated") {
          const planName = str(ev.name);
          const line = kind === "plan-created"
            ? `plan${planName ? ` "${clean(planName, 80)}"` : ""} created — ${Array.isArray(ev.steps) ? ev.steps.length : "?"} step(s): ${Array.isArray(ev.steps) ? ev.steps.map((s: any) => clean(String(s?.id ?? "?"), 40)).join(", ") : "?"}`
            : `plan step "${clean(str(ev.stepId) ?? "?", 60)}" ${clean(str(ev.from) ?? "?", 20)} -> ${clean(str(ev.to) ?? "?", 20)}${str(ev.note) ? ` — ${clean(str(ev.note)!, 120)}` : ""}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }

        if (kind === "retrieval-done" || kind === "retrieval-failed") {
          const hits = Array.isArray(ev.hits) ? ev.hits : [];
          const line = kind === "retrieval-done"
            ? `retrieval finished — retriever "${clean(str(ev.retriever) ?? "?", 60)}", ${hits.length} hit(s)${hits.length ? `: ${hits.map((h: any) => `${clean(String(h?.id ?? "?"), 40)} (${typeof h?.score === "number" ? h.score : "?"})`).join(", ")}` : ""}${ev.cacheHit ? " (cache hit)" : ""}`
            : `retrieval failed — retriever "${clean(str(ev.retriever) ?? "?", 60)}": ${clean(str(ev.failure) ?? "?", 160)}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }

        if (kind === "memory-remembered" || kind === "memory-recalled") {
          const hits = Array.isArray(ev.hits) ? ev.hits : [];
          const line = kind === "memory-remembered"
            ? `memory remembered${str(ev.key) ? ` "${clean(str(ev.key)!, 60)}"` : ""} (${num(ev.textChars) ?? "?"} chars${Array.isArray(ev.tags) && ev.tags.length ? `, tags: ${ev.tags.map((t: any) => clean(String(t), 40)).join(", ")}` : ""})`
            : `memory recalled — ${hits.length} hit(s)${hits.length ? `: ${hits.map((h: any) => `${clean(String(h?.memoryId ?? "?"), 40)} from run ${clean(String(h?.runId ?? "?"), 40)} (${typeof h?.score === "number" ? h.score : "?"})`).join(", ")}` : ""}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }

        if (kind === "budget-alert" || kind === "budget-parked" || kind === "budget-raised") {
          const spend = `$${typeof ev.costUsd === "number" ? ev.costUsd : "?"} / ${num(ev.tokens) ?? "?"} tokens`;
          const caps = `cap $${typeof ev.capUsd === "number" ? ev.capUsd : "—"} / ${num(ev.capTokens) ?? "—"} tokens`;
          const line = kind === "budget-alert"
            ? `budget "${clean(str(ev.name) ?? "?", 60)}" warning (${clean(str(ev.kind) ?? "?", 30)}) — spent ${spend}, ${caps}`
            : kind === "budget-parked"
              ? `budget "${clean(str(ev.name) ?? "?", 60)}" hard cap reached — parked held, spent ${spend}, ${caps}`
              : `budget "${clean(str(ev.name) ?? "?", 60)}" cap raised by ${clean(str(ev.by) ?? "operator", 40)} — spent ${spend}, ${caps}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }

        if (kind === "checkpoint-saved" || kind === "checkpoint-restored" || kind === "checkpoint-forked") {
          const line = kind === "checkpoint-saved"
            ? `checkpoint "${clean(str(ev.name) ?? "?", 60)}" saved (${num(ev.stateBytes) ?? "?"} bytes, sha256 ${clean(str(ev.stateHash) ?? "?", 12)}…)`
            : kind === "checkpoint-restored"
              ? `checkpoint "${clean(str(ev.name) ?? "?", 60)}" restored (saved by run ${clean(str(ev.savedByRunId) ?? "?", 40)})`
              : `checkpoint "${clean(str(ev.name) ?? "?", 60)}" forked from "${clean(str(ev.from) ?? "?", 60)}"`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }

        if (kind === "delegation-begin" || kind === "delegation-return" || kind === "delegation-failed") {
          const line = kind === "delegation-begin"
            ? `delegated to role "${clean(str(ev.role) ?? "?", 60)}" (${num(ev.taskChars) ?? "?"}-char task)`
            : kind === "delegation-return"
              ? `delegation to role "${clean(str(ev.role) ?? "?", 60)}" returned (${num(ev.wallMs) ?? "?"}ms)`
              : `delegation to role "${clean(str(ev.role) ?? "?", 60)}" failed (${clean(str(ev.kind) ?? "?", 30)}): ${clean(str(ev.failure) ?? "?", 140)}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }

        if (kind === "observation-recorded") {
          const attrs = ev.attributes && typeof ev.attributes === "object"
            ? Object.entries(ev.attributes).map(([k, v]) => `${clean(k, 40)}=${clean(String(v), 40)}`).join(", ")
            : "";
          const line = ev.kind === "metric"
            ? `observation metric "${clean(str(ev.name) ?? "?", 60)}" = ${typeof ev.value === "number" ? ev.value : "?"}${str(ev.unit) ? ` ${clean(str(ev.unit)!, 20)}` : ""}${attrs ? ` (${attrs})` : ""}`
            : `observation event "${clean(str(ev.name) ?? "?", 60)}" — ${clean(str(ev.message) ?? "?", 140)}${attrs ? ` (${attrs})` : ""}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }

        if (kind === "retry-attempt" || kind === "retry-exhausted") {
          const line = kind === "retry-exhausted"
            ? `retry "${clean(str(ev.name) ?? "?", 60)}" exhausted at attempt ${num(ev.attempt) ?? "?"}/${num(ev.maxAttempts) ?? "?"} (${clean(str(ev.reason) ?? "?", 30)})`
            : ev.outcome === "succeeded"
              ? `retry "${clean(str(ev.name) ?? "?", 60)}" attempt ${num(ev.attempt) ?? "?"}/${num(ev.maxAttempts) ?? "?"} succeeded`
              : ev.retry
                ? `retry "${clean(str(ev.name) ?? "?", 60)}" attempt ${num(ev.attempt) ?? "?"}/${num(ev.maxAttempts) ?? "?"} failed — retrying after ${num(ev.delayMs) ?? "?"}ms backoff${str(ev.error) ? ` (${clean(str(ev.error)!, 100)})` : ""}`
                : `retry "${clean(str(ev.name) ?? "?", 60)}" attempt ${num(ev.attempt) ?? "?"}/${num(ev.maxAttempts) ?? "?"} failed — no retry (${clean(str(ev.reason) ?? "?", 30)})`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "circuit-call" || kind === "circuit-opened" ||
            kind === "circuit-half-open" || kind === "circuit-closed" ||
            kind === "circuit-refused") {
          const line = kind === "circuit-opened"
            ? `circuit breaker "${clean(str(ev.key) ?? "?", 60)}" opened after ${num(ev.failures) ?? "?"} failure(s) (threshold ${num(ev.failureThreshold) ?? "?"}, cooldown ${num(ev.cooldownMs) ?? "?"}ms)`
            : kind === "circuit-half-open"
              ? `circuit breaker "${clean(str(ev.key) ?? "?", 60)}" half-open — cooldown elapsed, one probe admitted`
              : kind === "circuit-closed"
                ? `circuit breaker "${clean(str(ev.key) ?? "?", 60)}" closed — probe succeeded, failures reset`
                : kind === "circuit-refused"
                  ? `circuit breaker "${clean(str(ev.key) ?? "?", 60)}" refused "${clean(str(ev.outcome) ?? "?", 20)}" while ${clean(str(ev.state) ?? "open", 20)} (${clean(str(ev.reason) ?? "?", 30)}${num(ev.retryAfterMs) ? `, retry after ${num(ev.retryAfterMs)}ms` : ""})`
                  : `circuit breaker "${clean(str(ev.key) ?? "?", 60)}" ${clean(str(ev.outcome) ?? "?", 20)} — ${clean(str(ev.stateBefore) ?? "?", 20)} -> ${clean(str(ev.stateAfter) ?? "?", 20)}, failures ${num(ev.failures) ?? "?"}/${num(ev.failureThreshold) ?? "?"} (${clean(str(ev.reason) ?? "?", 30)})${str(ev.error) ? ` (${clean(str(ev.error)!, 100)})` : ""}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "fallback-attempt" || kind === "fallback-won" ||
            kind === "fallback-exhausted") {
          const line = kind === "fallback-won"
            ? `fallback chain "${clean(str(ev.name) ?? "?", 60)}" won by "${clean(str(ev.candidate) ?? "?", 60)}" after ${num(ev.attempts) ?? "?"} attempt(s)`
            : kind === "fallback-exhausted"
              ? `fallback chain "${clean(str(ev.name) ?? "?", 60)}" exhausted — all ${num(ev.total) ?? "?"} candidate(s) failed`
              : ev.outcome === "succeeded"
                ? `fallback chain "${clean(str(ev.name) ?? "?", 60)}" candidate "${clean(str(ev.candidate) ?? "?", 60)}" succeeded`
                : str(ev.next)
                  ? `fallback chain "${clean(str(ev.name) ?? "?", 60)}" candidate "${clean(str(ev.candidate) ?? "?", 60)}" failed — trying next fallback "${clean(str(ev.next)!, 60)}"${str(ev.error) ? ` (${clean(str(ev.error)!, 100)})` : ""}`
                  : `fallback chain "${clean(str(ev.name) ?? "?", 60)}" candidate "${clean(str(ev.candidate) ?? "?", 60)}" failed — no fallbacks left${str(ev.error) ? ` (${clean(str(ev.error)!, 100)})` : ""}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "consensus-vote" || kind === "consensus-decided" ||
            kind === "consensus-parked") {
          const line = kind === "consensus-decided"
            ? `consensus vote "${clean(str(ev.name) ?? "?", 60)}" passed — quorum ${num(ev.quorum) ?? "?"} reached (${num(ev.approvals) ?? "?"} approve, ${num(ev.rejections) ?? "?"} reject)`
            : kind === "consensus-parked"
              ? `consensus vote "${clean(str(ev.name) ?? "?", 60)}" parked (${clean(str(ev.reason) ?? "?", 60)}) — quorum ${num(ev.quorum) ?? "?"} unreachable (${num(ev.approvals) ?? "?"} approve, ${num(ev.rejections) ?? "?"} reject)`
              : `consensus vote "${clean(str(ev.name) ?? "?", 60)}" voter "${clean(str(ev.voter) ?? "?", 60)}" voted ${clean(str(ev.vote) ?? "?", 60)} (${num(ev.approvals) ?? "?"} approve, ${num(ev.rejections) ?? "?"} reject, quorum ${num(ev.quorum) ?? "?"})`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "reflection-round" || kind === "reflection-accepted" ||
            kind === "reflection-exhausted") {
          const line = kind === "reflection-accepted"
            ? `reflection "${clean(str(ev.name) ?? "?", 60)}" accepted on round ${num(ev.round) ?? "?"} of ${num(ev.maxRounds) ?? "?"} — stopped (accepted)`
            : kind === "reflection-exhausted"
              ? `reflection "${clean(str(ev.name) ?? "?", 60)}" stopped at max rounds (${num(ev.round) ?? "?"} of ${num(ev.maxRounds) ?? "?"}, max-rounds) without acceptance`
              : `reflection "${clean(str(ev.name) ?? "?", 60)}" round ${num(ev.round) ?? "?"} of ${num(ev.maxRounds) ?? "?"}: ${clean(str(ev.verdict) ?? "?", 60)}${ev.score !== null && ev.score !== undefined ? ` (score ${num(ev.score) ?? "?"})` : ""}${ev.stopped ? ` — stopped (${clean(str(ev.reason) ?? "?", 60)})` : ` — ${num(ev.remaining) ?? "?"} rounds left`}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "file-watch-started" || kind === "file-watch-changed" ||
            kind === "file-watch-timeout") {
          const line = kind === "file-watch-started"
            ? `file watch "${clean(str(ev.name) ?? "?", 60)}" waiting on ${clean(str(ev.path) ?? "?", 120)} (bound ${num(ev.timeoutMs) ?? "?"}ms)`
            : kind === "file-watch-changed"
              ? `file watch "${clean(str(ev.name) ?? "?", 60)}" ${clean(str(ev.reason) ?? "changed", 60)}: ${clean(str(ev.path) ?? "?", 120)} after ${num(ev.waitedMs) ?? "?"}ms (${num(ev.polls) ?? "?"} polls)`
              : `file watch "${clean(str(ev.name) ?? "?", 60)}" timed out after ${num(ev.timeoutMs) ?? "?"}ms waiting on ${clean(str(ev.path) ?? "?", 120)} (timeout)`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "dependency-wait-started" ||
            kind === "dependency-wait-satisfied" ||
            kind === "dependency-wait-failed" ||
            kind === "dependency-wait-timeout") {
          const deps = Array.isArray(ev.dependencies)
            ? ev.dependencies.map((d: any) =>
                `${clean(str(d?.kind) ?? "?", 20)} "${clean(str(d?.id) ?? "?", 80)}"` +
                (d?.desired ? ` (${clean(str(d.desired) ?? "", 40)})` : "") +
                (d?.state ? ` is ${clean(str(d.state) ?? "", 20)}` : "")).join(", ")
            : "?";
          const line = kind === "dependency-wait-started"
            ? `dependency wait "${clean(str(ev.name) ?? "?", 60)}" waiting on ${deps} (bound ${num(ev.timeoutMs) ?? "?"}ms)`
            : kind === "dependency-wait-satisfied"
              ? `dependency wait "${clean(str(ev.name) ?? "?", 60)}" satisfied: ${deps} after ${num(ev.waitedMs) ?? "?"}ms (${num(ev.polls) ?? "?"} polls)`
              : kind === "dependency-wait-failed"
                ? `dependency wait "${clean(str(ev.name) ?? "?", 60)}" failed: ${deps} after ${num(ev.waitedMs) ?? "?"}ms (failed)`
                : `dependency wait "${clean(str(ev.name) ?? "?", 60)}" timed out after ${num(ev.timeoutMs) ?? "?"}ms waiting on ${deps} (timeout)`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "lineage-recorded") {
          const rec = Array.isArray(ev.recorded)
            ? ev.recorded.map((x: any) =>
                `"${clean(str(x?.from) ?? "?", 80)}" -> "${clean(str(x?.to) ?? "?", 80)}"`).join(", ")
            : "?";
          const anc = Array.isArray(ev.ancestors)
            ? ev.ancestors.map((a: any) => clean(str(a) ?? "?", 80)).join(", ")
            : "?";
          const line =
            `lineage "${clean(str(ev.name) ?? "?", 60)}" recorded ${rec || "no new edges"} ` +
            `(${num(ev.edgeCount) ?? "?"} edges, ${num(ev.nodeCount) ?? "?"} nodes; ` +
            `ancestors of "${clean(str(ev.query) ?? "?", 80)}": [${anc}])`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "lease-acquired" || kind === "lease-renewed" ||
            kind === "lease-released" || kind === "lease-status") {
          const line =
            `lease "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(6)} ` +
            `holder=${clean(str(ev.holder) ?? "none", 60)}` +
            (str(ev.reclaimedFrom)
              ? ` reclaimed from "${clean(str(ev.reclaimedFrom)!, 60)}"` : "") +
            (num(ev.expiresAtMs) !== undefined
              ? ` expires ${new Date(num(ev.expiresAtMs)!).toISOString()}` : "");
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "barrier-arrived" || kind === "barrier-released" ||
            kind === "barrier-timeout") {
          const arr = Array.isArray(ev.arrived)
            ? ev.arrived.map((a: any) => clean(str(a) ?? "?", 60)).join(", ")
            : "?";
          const line = kind === "barrier-released"
            ? `barrier "${clean(str(ev.name) ?? "?", 60)}" released at quorum ` +
              `${num(ev.quorum) ?? "?"} (arrived [${arr}])`
            : kind === "barrier-timeout"
              ? `barrier "${clean(str(ev.name) ?? "?", 60)}" timed out ` +
                `(arrived [${arr}], quorum ${num(ev.quorum) ?? "?"} unreached)`
              : `barrier "${clean(str(ev.name) ?? "?", 60)}" arrival ` +
                `"${clean(str(ev.party) ?? "?", 60)}"${ev.duplicate ? " (duplicate)" : ""} ` +
                `arrived [${arr}] status=${clean(str(ev.status) ?? "?", 20)}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("priority-queue-")) {
          const pend = Array.isArray(ev.pending)
            ? ev.pending.map((a: any) => clean(str(a) ?? "?", 60)).join(", ")
            : "?";
          const line =
            `priority-queue "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} ` +
            `item=${clean(str(ev.item) ?? "none", 60)}` +
            (str(ev.deliveryId) ? ` delivery=${clean(str(ev.deliveryId)!, 80)}` : "") +
            ` pending=[${pend}]`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "sampling-sampled") {
          const sample = Array.isArray(ev.sample)
            ? ev.sample.map((a: any) => clean(str(a) ?? "?", 60)).join(", ")
            : "?";
          const line =
            `sampling "${clean(str(ev.name) ?? "?", 60)}" seed=${clean(str(ev.seed) ?? "?", 60)} ` +
            `drew ${num(ev.count) ?? "?"}: [${sample}]`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "diff-computed") {
          const paths = Array.isArray(ev.changes)
            ? ev.changes.map((c: any) =>
                `${clean(str(c?.kind) ?? "?", 20)} ${clean(str(c?.path) ?? "?", 80)}`).join(", ")
            : "?";
          const line =
            `diff "${clean(str(ev.name) ?? "?", 60)}" ${num(ev.total) ?? "?"} changes ` +
            `(+${num(ev.added) ?? "?"} -${num(ev.removed) ?? "?"} ~${num(ev.changed) ?? "?"})` +
            (ev.identical ? " identical" : `: ${paths}`);
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("assertion-")) {
          const line =
            `assertion "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)}: ` +
            clean(str(ev.message) ?? "?", 160) +
            (str(ev.by) ? ` (by ${clean(str(ev.by)!, 60)}` +
              (str(ev.reason) ? `: ${clean(str(ev.reason)!, 120)}` : "") + ")" : "");
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "routing-routed") {
          const line =
            `routing "${clean(str(ev.name) ?? "?", 60)}" -> ` +
            `${clean(str(ev.target) ?? "?", 60)} ` +
            (num(ev.matchedRuleIndex) !== undefined && num(ev.matchedRuleIndex)! >= 0
              ? `(rule ${num(ev.matchedRuleIndex)})`
              : `(${clean(str(ev.reason) ?? "?", 20)})`);
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "deduplication-seen" || kind === "deduplication-duplicate") {
          const line =
            `deduplication "${clean(str(ev.name) ?? "?", 60)}" ` +
            `${clean(str(ev.item) ?? "?", 60)} ` +
            (kind === "deduplication-duplicate" ? "duplicate suppressed" : "first seen") +
            ` (seen ${num(ev.seenCount) ?? "?"}/${num(ev.window) ?? "?"})`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("batching-")) {
          const batch = Array.isArray(ev.batch)
            ? ev.batch.map((a: any) => clean(str(a) ?? "?", 60)).join(", ")
            : "";
          const line =
            `batching "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)}` +
            (kind === "batching-flushed"
              ? ` [${batch}] (${clean(str(ev.flushReason) ?? "?", 20)}${ev.partial ? ", partial" : ""})`
              : kind === "batching-added"
                ? ` ${clean(str(ev.item) ?? "?", 60)} pending=${num(ev.pendingCount) ?? "?"}`
                : ` pending=${num(ev.pendingCount) ?? "?"}`);
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "aggregation-computed") {
          const line =
            `aggregation "${clean(str(ev.name) ?? "?", 60)}" ` +
            `count=${num(ev.count) ?? "?"} sum=${num(ev.sum) ?? "?"} ` +
            `min=${num(ev.min) ?? "?"} max=${num(ev.max) ?? "?"} avg=${num(ev.avg) ?? "?"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "ranking-ranked") {
          const ranked = Array.isArray(ev.ranked)
            ? ev.ranked.map((r: any) =>
                `${num(r?.rank) ?? "?"}:${clean(str(r?.name) ?? "?", 60)}=${num(r?.score) ?? "?"}`).join(" ")
            : "?";
          const line =
            `ranking "${clean(str(ev.name) ?? "?", 60)}" ${ranked}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("join-")) {
          const keys = (v: unknown): string => Array.isArray(v)
            ? v.map((a: any) => clean(str(a) ?? "?", 60)).join(", ")
            : "?";
          const line =
            `join "${clean(str(ev.name) ?? "?", 60)}" ` +
            (kind === "join-joined"
              ? `joined ${clean(str(ev.key) ?? "?", 60)}: ` +
                `${clean(str(ev.leftItem) ?? "?", 60)}+${clean(str(ev.rightItem) ?? "?", 60)}`
              : kind === "join-arrived"
                ? `${clean(str(ev.side) ?? "?", 20)} ${clean(str(ev.key) ?? "?", 60)}=` +
                  `${clean(str(ev.item) ?? "?", 60)}${ev.matched ? " matched" : ""}`
                : kind === "join-closed"
                  ? `closed unmatchedLeft=[${keys(ev.unmatchedLeft)}] ` +
                    `unmatchedRight=[${keys(ev.unmatchedRight)}]`
                  : `status pendingLeft=[${keys(ev.pendingLeft)}] ` +
                    `pendingRight=[${keys(ev.pendingRight)}]`);
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("window-counter-")) {
          const line =
            `window-counter "${clean(str(ev.name) ?? "?", 60)}" ` +
            `${clean(str(ev.mode) ?? "?", 20)} count=${num(ev.count) ?? "?"}/${num(ev.limit) ?? "?"} ` +
            (kind === "window-counter-refused" ? "over-limit refused"
              : kind === "window-counter-status" ? "status" : "hit allowed");
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("semaphore-")) {
          const holders = Array.isArray(ev.holders)
            ? ev.holders.map((a: any) => clean(str(a) ?? "?", 60)).join(", ")
            : "?";
          const line =
            `semaphore "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} ` +
            `${clean(str(ev.holder) ?? "?", 60)} holders=[${holders}] ` +
            `available=${num(ev.available) ?? "?"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }

        if (kind.startsWith("cache-")) {
          const line =
            `cache "${clean(str(ev.name) ?? "?", 60)}" ` +
            `${clean(str(ev.key) ?? "?", 60)} ${kind.slice(6)} ` +
            `${clean(str(ev.status) ?? "?", 60)} ` +
            `version=${num(ev.version) ?? "?"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }

        if (kind.startsWith("pagination-")) {
          const line =
            `pagination "${clean(str(ev.name) ?? "?", 60)}" ` +
            `${kind.slice(11)} ${clean(str(ev.status) ?? "?", 60)} ` +
            `offset=${num(ev.offset) ?? "?"}->${num(ev.nextOffset) ?? "?"}` +
            `/${num(ev.total) ?? "?"} done=${ev.done === true}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }

        if (kind.startsWith("debounce-")) {
          const line =
            `debounce "${clean(str(ev.name) ?? "?", 60)}" ` +
            `${kind.slice(9)} pending=${num(ev.pending) ?? "?"} ` +
            `burst=${num(ev.burst) ?? "?"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }

        if (kind.startsWith("fencing-")) {
          const line =
            `fencing "${clean(str(ev.name) ?? "?", 60)}" ` +
            `${kind.slice(8)} ${clean(str(ev.holder) ?? "?", 60)} ` +
            `token=${num(ev.token) ?? "?"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }

        if (kind.startsWith("outbox-")) {
          const line =
            `outbox "${clean(str(ev.name) ?? "?", 60)}" ` +
            `${kind.slice(7)} ${clean(str(ev.id) ?? "-", 60)} ` +
            `pending=${num(ev.pending) ?? "?"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }

        if (kind.startsWith("feature-flag-")) {
          const line =
            `feature-flag "${clean(str(ev.name) ?? "?", 60)}" ` +
            `${kind.slice(13)} ${clean(str(ev.flag) ?? "-", 60)} ` +
            `${clean(str(ev.subject) ?? "-", 60)} ` +
            `enabled=${ev.enabled === null || ev.enabled === undefined ? "null" : ev.enabled === true}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }

        if (kind.startsWith("schema-migration-")) {
          const line =
            `schema-migration "${clean(str(ev.name) ?? "?", 60)}" ` +
            `${kind.slice(17)} ${num(ev.fromVersion) ?? "null"}` +
            `->${num(ev.toVersion) ?? "null"} ` +
            `current=${num(ev.currentVersion) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("quota-")) {
          const line =
            `quota "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(6)} used=${num(ev.used) ?? "?"}/${num(ev.limit) ?? "null"} remaining=${num(ev.remaining) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("snapshot-diff-")) {
          const line =
            `snapshot-diff "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} snapshot=${str(ev.snapshot) ?? "null"} against=${str(ev.against) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("vector-clock-")) {
          const line =
            `vector-clock "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} node=${str(ev.node) ?? "null"} relation=${str(ev.relation) ?? "null"} ticks=${num(ev.ticks) ?? "?"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("leader-election-")) {
          const line =
            `leader-election "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} leader=${str(ev.leader) ?? "null"} term=${num(ev.term) ?? "?"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("merkle-proof-")) {
          const line =
            `merkle-proof "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} leaves=${num(ev.leaves) ?? "?"} valid=${ev.valid === null || ev.valid === undefined ? "null" : String(ev.valid)}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("blackboard-")) {
          const line =
            `blackboard "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} id=${str(ev.id) ?? "null"} claimedBy=${str(ev.claimedBy) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("drift-detection-")) {
          const line =
            `drift-detection "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} mean=${num(ev.mean) ?? "null"} shift=${num(ev.shift) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bloom-filter-")) {
          const line =
            `bloom-filter "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} item=${str(ev.item) ?? "null"} items=${num(ev.items) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hyperloglog-")) {
          const line =
            `hyperloglog "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} item=${str(ev.item) ?? "null"} estimate=${num(ev.estimate) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("escrow-")) {
          const line =
            `escrow "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(7)} amount=${num(ev.amount) ?? "null"} settles=${num(ev.settles) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("auction-")) {
          const line =
            `auction "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(8)} item=${str(ev.item) ?? "null"} highBid=${num(ev.highBid) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("invite-")) {
          const line =
            `invite "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(7)} uses=${num(ev.uses) ?? "null"} remaining=${num(ev.remaining) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("streak-")) {
          const line =
            `streak "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(7)} currentFailures=${num(ev.currentFailures) ?? "null"} alert=${ev.alert === true}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("calibration-")) {
          const line =
            `calibration "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} records=${num(ev.records) ?? "null"} brier=${num(ev.brier) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("count-min-sketch-")) {
          const line =
            `count-min-sketch "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} item=${str(ev.item) ?? "null"} estimate=${num(ev.estimate) ?? "null"} total=${num(ev.total) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("reservoir-")) {
          const line =
            `reservoir "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} item=${str(ev.item) ?? "null"} seen=${num(ev.seen) ?? "null"} replacements=${num(ev.replacements) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("gossip-")) {
          const line =
            `gossip "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(7)} peer=${str(ev.peer) ?? "null"} version=${num(ev.version) ?? "null"} peers=${num(ev.peers) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("anti-entropy-")) {
          const line =
            `anti-entropy "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} entries=${num(ev.entries) ?? "null"} digest=${str(ev.digest) ?? "null"} divergent=${num(ev.divergent) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("two-phase-commit-")) {
          const line =
            `two-phase-commit "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} participants=${num(ev.participants) ?? "null"} yes=${num(ev.yesVotes) ?? "null"} no=${num(ev.noVotes) ?? "null"} decision=${str(ev.decision) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("log-replication-")) {
          const line =
            `log-replication "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} index=${num(ev.index) ?? "null"} entries=${num(ev.entries) ?? "null"} commitIndex=${num(ev.commitIndex) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("crdt-counter-")) {
          const line =
            `crdt-counter "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} replica=${str(ev.replica) ?? "null"} total=${num(ev.total) ?? "null"} replicas=${num(ev.replicas) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bulkhead-")) {
          const line =
            `bulkhead "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("token-bucket-")) {
          const line =
            `token-bucket "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("consistent-hash-")) {
          const line =
            `consistent-hash "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("quorum-read-")) {
          const line =
            `quorum-read "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("shard-map-")) {
          const line =
            `shard-map "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("minhash-")) {
          const line =
            `minhash "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(8)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("t-digest-")) {
          const line =
            `t-digest "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("ucb-bandit-")) {
          const line =
            `ucb-bandit "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("beam-search-")) {
          const line =
            `beam-search "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("union-find-")) {
          const line =
            `union-find "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("inverted-index-")) {
          const line =
            `inverted-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("watermark-")) {
          const line =
            `watermark "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("mvcc-")) {
          const line =
            `mvcc "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(5)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("or-set-")) {
          const line =
            `or-set "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(7)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("capability-attenuation-")) {
          const line =
            `capability-attenuation "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hash-chain-audit-")) {
          const line =
            `hash-chain-audit "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("policy-decision-")) {
          const line =
            `policy-decision "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("edf-scheduler-")) {
          const line =
            `edf-scheduler "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("weighted-fair-queue-")) {
          const line =
            `weighted-fair-queue "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("a-star-planner-")) {
          const line =
            `a-star-planner "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("topological-plan-")) {
          const line =
            `topological-plan "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("knapsack-")) {
          const line =
            `knapsack "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("stable-matching-")) {
          const line =
            `stable-matching "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("aho-corasick-")) {
          const line =
            `aho-corasick "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("trie-")) {
          const line =
            `trie "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(5)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("viterbi-")) {
          const line =
            `viterbi "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(8)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pagerank-")) {
          const line =
            `pagerank "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("singleflight-")) {
          const line =
            `singleflight "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("edit-distance-")) {
          const line =
            `edit-distance "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("interval-scheduling-")) {
          const line =
            `interval-scheduling "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("huffman-")) {
          const line =
            `huffman "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(8)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kruskal-wallis-")) {
          const line =
            `kruskal-wallis "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kruskal-")) {
          const line =
            `kruskal "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(8)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("k-means-")) {
          const line =
            `k-means "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(8)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("naive-bayes-")) {
          const line =
            `naive-bayes "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kalman-filter-")) {
          const line =
            `kalman-filter "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("dijkstra-")) {
          const line =
            `dijkstra "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("fenwick-tree-")) {
          const line =
            `fenwick-tree "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kmp-")) {
          const line =
            `kmp "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(4)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("lcs-")) {
          const line =
            `lcs "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(4)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("convex-hull-")) {
          const line =
            `convex-hull "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("matrix-chain-")) {
          const line =
            `matrix-chain "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bipartite-matching-")) {
          const line =
            `bipartite-matching "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bellman-ford-")) {
          const line =
            `bellman-ford "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("segment-tree-")) {
          const line =
            `segment-tree "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("rabin-karp-")) {
          const line =
            `rabin-karp "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("suffix-array-")) {
          const line =
            `suffix-array "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("tarjan-scc-")) {
          const line =
            `tarjan-scc "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("max-flow-")) {
          const line =
            `max-flow "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("assignment-")) {
          const line =
            `assignment "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("floyd-warshall-")) {
          const line =
            `floyd-warshall "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("welford-")) {
          const line =
            `welford "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(8)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("linear-regression-")) {
          const line =
            `linear-regression "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("decision-tree-")) {
          const line =
            `decision-tree "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("min-cost-flow-")) {
          const line =
            `min-cost-flow "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("longest-increasing-subsequence-")) {
          const line =
            `longest-increasing-subsequence "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(31)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("closest-pair-")) {
          const line =
            `closest-pair "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("traveling-salesman-")) {
          const line =
            `traveling-salesman "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("k-nearest-neighbors-")) {
          const line =
            `k-nearest-neighbors "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("dbscan-")) {
          const line =
            `dbscan "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(7)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("exponential-smoothing-")) {
          const line =
            `exponential-smoothing "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("markov-chain-")) {
          const line =
            `markov-chain "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("gradient-descent-")) {
          const line =
            `gradient-descent "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("graph-coloring-")) {
          const line =
            `graph-coloring "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("perceptron-")) {
          const line =
            `perceptron "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("logistic-regression-")) {
          const line =
            `logistic-regression "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("principal-component-")) {
          const line =
            `principal-component "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("dynamic-time-warping-")) {
          const line =
            `dynamic-time-warping "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("monte-carlo-tree-search-")) {
          const line =
            `monte-carlo-tree-search "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bayesian-optimization-")) {
          const line =
            `bayesian-optimization "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kolmogorov-smirnov-")) {
          const line =
            `kolmogorov-smirnov "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("word2vec-")) {
          const line =
            `word2vec "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("fisher-exact-")) {
          const line =
            `fisher-exact "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("one-way-anova-")) {
          const line =
            `one-way-anova "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("quadratic-discriminant-analysis-")) {
          const line =
            `quadratic-discriminant-analysis "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(32)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("matrix-completion-")) {
          const line =
            `matrix-completion "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("label-propagation-")) {
          const line =
            `label-propagation "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cma-es-")) {
          const line =
            `cma-es "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(7)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("smote-")) {
          const line =
            `smote "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(6)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("student-t-test-")) {
          const line =
            `student-t-test "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("friedman-test-")) {
          const line =
            `friedman-test "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("mcnemar-test-")) {
          const line =
            `mcnemar-test "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cochran-q-")) {
          const line =
            `cochran-q "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sign-test-")) {
          const line =
            `sign-test "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("runs-test-")) {
          const line =
            `runs-test "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kernel-ridge-")) {
          const line =
            `kernel-ridge "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("ransac-")) {
          const line =
            `ransac "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(7)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("theil-sen-")) {
          const line =
            `theil-sen "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("poisson-regression-")) {
          const line =
            `poisson-regression "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("probit-")) {
          const line =
            `probit "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(7)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("nelson-aalen-")) {
          const line =
            `nelson-aalen "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("log-rank-")) {
          const line =
            `log-rank "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("mann-whitney-")) {
          const line =
            `mann-whitney "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("levene-")) {
          const line =
            `levene "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(7)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("durbin-watson-")) {
          const line =
            `durbin-watson "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("jarque-bera-")) {
          const line =
            `jarque-bera "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("ljung-box-")) {
          const line =
            `ljung-box "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("breusch-pagan-")) {
          const line =
            `breusch-pagan "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hodges-lehmann-")) {
          const line =
            `hodges-lehmann "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bartlett-")) {
          const line =
            `bartlett "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("ansari-bradley-")) {
          const line =
            `ansari-bradley "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("box-pierce-")) {
          const line =
            `box-pierce "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("chow-test-")) {
          const line =
            `chow-test "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("dickey-fuller-")) {
          const line =
            `dickey-fuller "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cronbach-alpha-")) {
          const line =
            `cronbach-alpha "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cohens-d-")) {
          const line =
            `cohens-d "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hedges-g-")) {
          const line =
            `hedges-g "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("glass-delta-")) {
          const line =
            `glass-delta "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("omega-squared-")) {
          const line =
            `omega-squared "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("point-biserial-")) {
          const line =
            `point-biserial "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cramers-v-")) {
          const line =
            `cramers-v "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("phi-coefficient-")) {
          const line =
            `phi-coefficient "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cliffs-delta-")) {
          const line =
            `cliffs-delta "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("partial-eta-squared-")) {
          const line =
            `partial-eta-squared "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("rank-biserial-")) {
          const line =
            `rank-biserial "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("somers-d-")) {
          const line =
            `somers-d "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("goodman-kruskal-gamma-")) {
          const line =
            `goodman-kruskal-gamma "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("yule-q-")) {
          const line =
            `yule-q "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(7)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("epsilon-squared-")) {
          const line =
            `epsilon-squared "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("adjusted-r-squared-")) {
          const line =
            `adjusted-r-squared "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cohens-f-")) {
          const line =
            `cohens-f "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("fleiss-kappa-")) {
          const line =
            `fleiss-kappa "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("scotts-pi-")) {
          const line =
            `scotts-pi "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bland-altman-")) {
          const line =
            `bland-altman "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("aicc-")) {
          const line =
            `aicc "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(5)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("mallows-cp-")) {
          const line =
            `mallows-cp "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cooks-distance-")) {
          const line =
            `cooks-distance "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("variance-inflation-")) {
          const line =
            `variance-inflation "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("press-statistic-")) {
          const line =
            `press-statistic "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pseudo-r-squared-")) {
          const line =
            `pseudo-r-squared "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("gini-coefficient-")) {
          const line =
            `gini-coefficient "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("theils-u-")) {
          const line =
            `theils-u "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("studentized-residual-")) {
          const line =
            `studentized-residual "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("leverage-hat-")) {
          const line =
            `leverage-hat "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("holm-bonferroni-")) {
          const line =
            `holm-bonferroni "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("dffits-")) {
          const line =
            `dffits "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(7)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hosmer-lemeshow-")) {
          const line =
            `hosmer-lemeshow "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("matthews-correlation-")) {
          const line =
            `matthews-correlation "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("intraclass-correlation-")) {
          const line =
            `intraclass-correlation "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("goldfeld-quandt-")) {
          const line =
            `goldfeld-quandt "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("youden-index-")) {
          const line =
            `youden-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("welch-t-test-")) {
          const line =
            `welch-t-test "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sidak-correction-")) {
          const line =
            `sidak-correction "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hochberg-stepup-")) {
          const line =
            `hochberg-stepup "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("diagnostic-odds-ratio-")) {
          const line =
            `diagnostic-odds-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("risk-ratio-")) {
          const line =
            `risk-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("number-needed-to-treat-")) {
          const line =
            `number-needed-to-treat "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cohens-h-")) {
          const line =
            `cohens-h "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("attributable-fraction-")) {
          const line =
            `attributable-fraction "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("population-attributable-fraction-")) {
          const line =
            `population-attributable-fraction "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(33)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("benjamini-yekutieli-")) {
          const line =
            `benjamini-yekutieli "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cohens-w-")) {
          const line =
            `cohens-w "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("spearman-brown-")) {
          const line =
            `spearman-brown "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bowker-symmetry-")) {
          const line =
            `bowker-symmetry "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("wald-test-")) {
          const line =
            `wald-test "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("score-test-")) {
          const line =
            `score-test "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("moods-median-")) {
          const line =
            `moods-median "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cochran-armitage-")) {
          const line =
            `cochran-armitage "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("jonckheere-terpstra-")) {
          const line =
            `jonckheere-terpstra "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("grubbs-test-")) {
          const line =
            `grubbs-test "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("dixon-q-")) {
          const line =
            `dixon-q "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(8)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hartley-fmax-")) {
          const line =
            `hartley-fmax "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("vanderweele-evalue-")) {
          const line =
            `vanderweele-evalue "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("win-ratio-")) {
          const line =
            `win-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("mantel-haenszel-")) {
          const line =
            `mantel-haenszel "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("egger-test-")) {
          const line =
            `egger-test "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("dersimonian-laird-")) {
          const line =
            `dersimonian-laird "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("wilson-interval-")) {
          const line =
            `wilson-interval "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("decision-curve-")) {
          const line =
            `decision-curve "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("clopper-pearson-")) {
          const line =
            `clopper-pearson "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hartung-knapp-")) {
          const line =
            `hartung-knapp "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("begg-test-")) {
          const line =
            `begg-test "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("peto-odds-ratio-")) {
          const line =
            `peto-odds-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("breslow-day-")) {
          const line =
            `breslow-day "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("fragility-index-")) {
          const line =
            `fragility-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("brier-score-")) {
          const line =
            `brier-score "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("krippendorff-alpha-")) {
          const line =
            `krippendorff-alpha "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("gwet-ac1-")) {
          const line =
            `gwet-ac1 "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("concordance-correlation-")) {
          const line =
            `concordance-correlation "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("deming-regression-")) {
          const line =
            `deming-regression "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("net-reclassification-")) {
          const line =
            `net-reclassification "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("integrated-discrimination-")) {
          const line =
            `integrated-discrimination "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("restricted-mean-survival-")) {
          const line =
            `restricted-mean-survival "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pabak-")) {
          const line =
            `pabak "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(6)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("weighted-kappa-")) {
          const line =
            `weighted-kappa "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("average-precision-")) {
          const line =
            `average-precision "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("partial-auc-")) {
          const line =
            `partial-auc "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("f-beta-")) {
          const line =
            `f-beta "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(7)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("adjusted-rand-index-")) {
          const line =
            `adjusted-rand-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("normalized-mutual-information-")) {
          const line =
            `normalized-mutual-information "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(30)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("silhouette-score-")) {
          const line =
            `silhouette-score "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("jensen-shannon-divergence-")) {
          const line =
            `jensen-shannon-divergence "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("wasserstein-distance-")) {
          const line =
            `wasserstein-distance "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("expected-calibration-error-")) {
          const line =
            `expected-calibration-error "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(27)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("balanced-accuracy-")) {
          const line =
            `balanced-accuracy "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("fowlkes-mallows-index-")) {
          const line =
            `fowlkes-mallows-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("davies-bouldin-index-")) {
          const line =
            `davies-bouldin-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("calinski-harabasz-index-")) {
          const line =
            `calinski-harabasz-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("dunn-index-")) {
          const line =
            `dunn-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("homogeneity-score-")) {
          const line =
            `homogeneity-score "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("completeness-score-")) {
          const line =
            `completeness-score "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("v-measure-")) {
          const line =
            `v-measure "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("adjusted-mutual-information-")) {
          const line =
            `adjusted-mutual-information "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(28)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hellinger-distance-")) {
          const line =
            `hellinger-distance "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kullback-leibler-divergence-")) {
          const line =
            `kullback-leibler-divergence "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(28)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("total-variation-distance-")) {
          const line =
            `total-variation-distance "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("dice-coefficient-")) {
          const line =
            `dice-coefficient "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("overlap-coefficient-")) {
          const line =
            `overlap-coefficient "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("tversky-index-")) {
          const line =
            `tversky-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("ochiai-coefficient-")) {
          const line =
            `ochiai-coefficient "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kulczynski-similarity-")) {
          const line =
            `kulczynski-similarity "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("renyi-divergence-")) {
          const line =
            `renyi-divergence "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bray-curtis-dissimilarity-")) {
          const line =
            `bray-curtis-dissimilarity "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("canberra-distance-")) {
          const line =
            `canberra-distance "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pielou-evenness-")) {
          const line =
            `pielou-evenness "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("margalef-index-")) {
          const line =
            `margalef-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("berger-parker-index-")) {
          const line =
            `berger-parker-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("atkinson-index-")) {
          const line =
            `atkinson-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("theil-index-")) {
          const line =
            `theil-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hoover-index-")) {
          const line =
            `hoover-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("palma-ratio-")) {
          const line =
            `palma-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("menhinick-index-")) {
          const line =
            `menhinick-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("chao1-richness-")) {
          const line =
            `chao1-richness "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hill-number-")) {
          const line =
            `hill-number "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("tsallis-entropy-")) {
          const line =
            `tsallis-entropy "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("simpson-index-")) {
          const line =
            `simpson-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("shannon-index-")) {
          const line =
            `shannon-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("brillouin-index-")) {
          const line =
            `brillouin-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("fisher-alpha-")) {
          const line =
            `fisher-alpha "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("renyi-entropy-")) {
          const line =
            `renyi-entropy "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hartley-entropy-")) {
          const line =
            `hartley-entropy "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("min-entropy-")) {
          const line =
            `min-entropy "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("mcintosh-index-")) {
          const line =
            `mcintosh-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("gleason-index-")) {
          const line =
            `gleason-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("morisita-index-")) {
          const line =
            `morisita-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("horn-index-")) {
          const line =
            `horn-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("simpson-evenness-")) {
          const line =
            `simpson-evenness "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("heip-evenness-")) {
          const line =
            `heip-evenness "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("camargo-evenness-")) {
          const line =
            `camargo-evenness "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("buzas-evenness-")) {
          const line =
            `buzas-evenness "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("alatalo-evenness-")) {
          const line =
            `alatalo-evenness "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("smith-wilson-evenness-")) {
          const line =
            `smith-wilson-evenness "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bulla-evenness-")) {
          const line =
            `bulla-evenness "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sorensen-index-")) {
          const line =
            `sorensen-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("renkonen-index-")) {
          const line =
            `renkonen-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("whittaker-beta-")) {
          const line =
            `whittaker-beta "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("jaccard-similarity-")) {
          const line =
            `jaccard-similarity "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cody-beta-")) {
          const line =
            `cody-beta "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("lande-beta-")) {
          const line =
            `lande-beta "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("baselga-turnover-")) {
          const line =
            `baselga-turnover "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("goods-coverage-")) {
          const line =
            `goods-coverage "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("jackknife-richness-")) {
          const line =
            `jackknife-richness "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("ace-richness-")) {
          const line =
            `ace-richness "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("rarefaction-richness-")) {
          const line =
            `rarefaction-richness "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bootstrap-richness-")) {
          const line =
            `bootstrap-richness "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("ruzicka-similarity-")) {
          const line =
            `ruzicka-similarity "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("rao-quadratic-entropy-")) {
          const line =
            `rao-quadratic-entropy "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hardy-weinberg-")) {
          const line =
            `hardy-weinberg "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("wright-fst-")) {
          const line =
            `wright-fst "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("nei-distance-")) {
          const line =
            `nei-distance "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("levins-niche-breadth-")) {
          const line =
            `levins-niche-breadth "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pianka-overlap-")) {
          const line =
            `pianka-overlap "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("morisita-horn-similarity-")) {
          const line =
            `morisita-horn-similarity "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("inbreeding-coefficient-")) {
          const line =
            `inbreeding-coefficient "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("watterson-theta-")) {
          const line =
            `watterson-theta "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("nucleotide-diversity-")) {
          const line =
            `nucleotide-diversity "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("linkage-disequilibrium-")) {
          const line =
            `linkage-disequilibrium "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("narrow-sense-heritability-")) {
          const line =
            `narrow-sense-heritability "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("effective-population-size-")) {
          const line =
            `effective-population-size "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("tajima-d-")) {
          const line =
            `tajima-d "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("haldane-mapping-")) {
          const line =
            `haldane-mapping "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("breeders-equation-")) {
          const line =
            `breeders-equation "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("net-reproductive-rate-")) {
          const line =
            `net-reproductive-rate "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("lotka-volterra-")) {
          const line =
            `lotka-volterra "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kosambi-mapping-")) {
          const line =
            `kosambi-mapping "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("mutation-selection-balance-")) {
          const line =
            `mutation-selection-balance "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(27)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("genetic-drift-variance-")) {
          const line =
            `genetic-drift-variance "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("levins-patch-occupancy-")) {
          const line =
            `levins-patch-occupancy "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("species-area-relationship-")) {
          const line =
            `species-area-relationship "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("ricker-model-")) {
          const line =
            `ricker-model "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("fst-fixation-index-")) {
          const line =
            `fst-fixation-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("beverton-holt-recruitment-")) {
          const line =
            `beverton-holt-recruitment "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("holling-functional-response-")) {
          const line =
            `holling-functional-response "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(28)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("von-bertalanffy-growth-")) {
          const line =
            `von-bertalanffy-growth "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kimura-fixation-probability-")) {
          const line =
            `kimura-fixation-probability "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(28)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("coalescent-ancestor-time-")) {
          const line =
            `coalescent-ancestor-time "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("nernst-potential-")) {
          const line =
            `nernst-potential "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("q10-temperature-coefficient-")) {
          const line =
            `q10-temperature-coefficient "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(28)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("logistic-population-growth-")) {
          const line =
            `logistic-population-growth "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(27)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("michaelis-menten-kinetics-")) {
          const line =
            `michaelis-menten-kinetics "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("alveolar-gas-equation-")) {
          const line =
            `alveolar-gas-equation "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("henderson-hasselbalch-equation-")) {
          const line =
            `henderson-hasselbalch-equation "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(31)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kleiber-metabolic-rate-")) {
          const line =
            `kleiber-metabolic-rate "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("nicholson-bailey-model-")) {
          const line =
            `nicholson-bailey-model "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hamilton-rule-")) {
          const line =
            `hamilton-rule "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cobb-douglas-production-")) {
          const line =
            `cobb-douglas-production "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("solow-steady-state-")) {
          const line =
            `solow-steady-state "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("gordon-growth-model-")) {
          const line =
            `gordon-growth-model "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("capital-asset-pricing-model-")) {
          const line =
            `capital-asset-pricing-model "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(28)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("macaulay-duration-")) {
          const line =
            `macaulay-duration "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("little-law-queue-")) {
          const line =
            `little-law-queue "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("erlang-b-blocking-")) {
          const line =
            `erlang-b-blocking "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("black-scholes-option-")) {
          const line =
            `black-scholes-option "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sharpe-ratio-")) {
          const line =
            `sharpe-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sortino-ratio-")) {
          const line =
            `sortino-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("treynor-ratio-")) {
          const line =
            `treynor-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("information-ratio-")) {
          const line =
            `information-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("jensen-alpha-")) {
          const line =
            `jensen-alpha "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kelly-criterion-")) {
          const line =
            `kelly-criterion "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("calmar-ratio-")) {
          const line =
            `calmar-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("omega-ratio-")) {
          const line =
            `omega-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("ulcer-index-")) {
          const line =
            `ulcer-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pain-index-")) {
          const line =
            `pain-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sterling-ratio-")) {
          const line =
            `sterling-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("burke-ratio-")) {
          const line =
            `burke-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("martin-ratio-")) {
          const line =
            `martin-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("gain-to-pain-ratio-")) {
          const line =
            `gain-to-pain-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("rachev-ratio-")) {
          const line =
            `rachev-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("upside-potential-ratio-")) {
          const line =
            `upside-potential-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("appraisal-ratio-")) {
          const line =
            `appraisal-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("modigliani-performance-")) {
          const line =
            `modigliani-performance "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("diversification-ratio-")) {
          const line =
            `diversification-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("effective-number-assets-")) {
          const line =
            `effective-number-assets "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("active-share-")) {
          const line =
            `active-share "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("tracking-error-")) {
          const line =
            `tracking-error "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("current-ratio-")) {
          const line =
            `current-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("quick-ratio-")) {
          const line =
            `quick-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("debt-equity-ratio-")) {
          const line =
            `debt-equity-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("return-on-equity-")) {
          const line =
            `return-on-equity "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("portfolio-turnover-")) {
          const line =
            `portfolio-turnover "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("return-on-assets-")) {
          const line =
            `return-on-assets "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("gross-margin-")) {
          const line =
            `gross-margin "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("operating-margin-")) {
          const line =
            `operating-margin "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("interest-coverage-")) {
          const line =
            `interest-coverage "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cash-ratio-")) {
          const line =
            `cash-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("debt-ratio-")) {
          const line =
            `debt-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("dividend-payout-")) {
          const line =
            `dividend-payout "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("net-margin-")) {
          const line =
            `net-margin "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("asset-turnover-")) {
          const line =
            `asset-turnover "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("inventory-turnover-")) {
          const line =
            `inventory-turnover "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("receivables-turnover-")) {
          const line =
            `receivables-turnover "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("equity-multiplier-")) {
          const line =
            `equity-multiplier "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("price-earnings-")) {
          const line =
            `price-earnings "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("dividend-yield-")) {
          const line =
            `dividend-yield "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("price-book-")) {
          const line =
            `price-book "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("price-sales-")) {
          const line =
            `price-sales "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("earnings-yield-")) {
          const line =
            `earnings-yield "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("debt-service-coverage-")) {
          const line =
            `debt-service-coverage "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("fixed-charge-coverage-")) {
          const line =
            `fixed-charge-coverage "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("free-cash-flow-yield-")) {
          const line =
            `free-cash-flow-yield "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("return-on-invested-capital-")) {
          const line =
            `return-on-invested-capital "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(27)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("ebitda-margin-")) {
          const line =
            `ebitda-margin "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("return-on-capital-employed-")) {
          const line =
            `return-on-capital-employed "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(27)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("book-value-per-share-")) {
          const line =
            `book-value-per-share "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cash-conversion-cycle-")) {
          const line =
            `cash-conversion-cycle "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cash-flow-margin-")) {
          const line =
            `cash-flow-margin "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pretax-margin-")) {
          const line =
            `pretax-margin "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("tangible-book-value-")) {
          const line =
            `tangible-book-value "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("enterprise-value-multiple-")) {
          const line =
            `enterprise-value-multiple "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("price-to-cash-flow-")) {
          const line =
            `price-to-cash-flow "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("operating-cash-flow-ratio-")) {
          const line =
            `operating-cash-flow-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("fixed-asset-turnover-")) {
          const line =
            `fixed-asset-turnover "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("debt-to-ebitda-")) {
          const line =
            `debt-to-ebitda "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("dupont-decomposition-")) {
          const line =
            `dupont-decomposition "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sustainable-growth-rate-")) {
          const line =
            `sustainable-growth-rate "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("altman-z-score-")) {
          const line =
            `altman-z-score "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cash-flow-to-debt-")) {
          const line =
            `cash-flow-to-debt "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("debt-to-capital-")) {
          const line =
            `debt-to-capital "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("retained-earnings-ratio-")) {
          const line =
            `retained-earnings-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("dividend-coverage-")) {
          const line =
            `dividend-coverage "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("capex-to-sales-")) {
          const line =
            `capex-to-sales "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sales-to-working-capital-")) {
          const line =
            `sales-to-working-capital "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("days-sales-outstanding-")) {
          const line =
            `days-sales-outstanding "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("days-inventory-outstanding-")) {
          const line =
            `days-inventory-outstanding "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(27)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("days-payables-outstanding-")) {
          const line =
            `days-payables-outstanding "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("net-debt-to-ebitda-")) {
          const line =
            `net-debt-to-ebitda "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("equity-to-assets-")) {
          const line =
            `equity-to-assets "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("price-to-free-cash-flow-")) {
          const line =
            `price-to-free-cash-flow "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sales-per-employee-")) {
          const line =
            `sales-per-employee "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("profit-per-employee-")) {
          const line =
            `profit-per-employee "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("loan-to-value-ratio-")) {
          const line =
            `loan-to-value-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("loan-to-deposit-ratio-")) {
          const line =
            `loan-to-deposit-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("capital-adequacy-ratio-")) {
          const line =
            `capital-adequacy-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("liquidity-coverage-ratio-")) {
          const line =
            `liquidity-coverage-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("net-interest-margin-")) {
          const line =
            `net-interest-margin "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cost-to-income-ratio-")) {
          const line =
            `cost-to-income-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("nonperforming-loan-ratio-")) {
          const line =
            `nonperforming-loan-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("provision-coverage-ratio-")) {
          const line =
            `provision-coverage-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("net-stable-funding-ratio-")) {
          const line =
            `net-stable-funding-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("efficiency-ratio-")) {
          const line =
            `efficiency-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("texas-ratio-")) {
          const line =
            `texas-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("leverage-ratio-tier-one-")) {
          const line =
            `leverage-ratio-tier-one "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("return-on-average-assets-")) {
          const line =
            `return-on-average-assets "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("return-on-average-equity-")) {
          const line =
            `return-on-average-equity "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cost-of-funds-")) {
          const line =
            `cost-of-funds "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("yield-on-earning-assets-")) {
          const line =
            `yield-on-earning-assets "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("deposit-beta-")) {
          const line =
            `deposit-beta "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("loan-loss-reserve-ratio-")) {
          const line =
            `loan-loss-reserve-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("core-deposit-ratio-")) {
          const line =
            `core-deposit-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("wholesale-funding-ratio-")) {
          const line =
            `wholesale-funding-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cash-reserve-ratio-")) {
          const line =
            `cash-reserve-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("statutory-liquidity-ratio-")) {
          const line =
            `statutory-liquidity-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("priority-sector-lending-ratio-")) {
          const line =
            `priority-sector-lending-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(30)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("credit-deposit-ratio-")) {
          const line =
            `credit-deposit-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("investment-deposit-ratio-")) {
          const line =
            `investment-deposit-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("casa-ratio-")) {
          const line =
            `casa-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("advance-deposit-ratio-")) {
          const line =
            `advance-deposit-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("combined-ratio-")) {
          const line =
            `combined-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("loss-ratio-")) {
          const line =
            `loss-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("expense-ratio-")) {
          const line =
            `expense-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("solvency-margin-ratio-")) {
          const line =
            `solvency-margin-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("premium-to-surplus-ratio-")) {
          const line =
            `premium-to-surplus-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("reserves-to-premium-ratio-")) {
          const line =
            `reserves-to-premium-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("ceded-premium-ratio-")) {
          const line =
            `ceded-premium-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("retention-ratio-")) {
          const line =
            `retention-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("underwriting-margin-ratio-")) {
          const line =
            `underwriting-margin-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("claim-frequency-ratio-")) {
          const line =
            `claim-frequency-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("claim-severity-ratio-")) {
          const line =
            `claim-severity-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("reinsurance-recoverable-ratio-")) {
          const line =
            `reinsurance-recoverable-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(30)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("investment-income-ratio-")) {
          const line =
            `investment-income-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("policyholder-surplus-ratio-")) {
          const line =
            `policyholder-surplus-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(27)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("unearned-premium-ratio-")) {
          const line =
            `unearned-premium-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("agents-balance-ratio-")) {
          const line =
            `agents-balance-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("salvage-subrogation-ratio-")) {
          const line =
            `salvage-subrogation-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("policy-loan-ratio-")) {
          const line =
            `policy-loan-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("surrender-ratio-")) {
          const line =
            `surrender-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("lapse-ratio-")) {
          const line =
            `lapse-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("persistency-ratio-")) {
          const line =
            `persistency-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("mortality-ratio-")) {
          const line =
            `mortality-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("morbidity-ratio-")) {
          const line =
            `morbidity-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("commission-ratio-")) {
          const line =
            `commission-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("acquisition-cost-ratio-")) {
          const line =
            `acquisition-cost-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("claims-settlement-ratio-")) {
          const line =
            `claims-settlement-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("reinsurance-dependence-ratio-")) {
          const line =
            `reinsurance-dependence-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(29)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("investment-yield-ratio-")) {
          const line =
            `investment-yield-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("net-premium-ratio-")) {
          const line =
            `net-premium-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("incurred-loss-ratio-")) {
          const line =
            `incurred-loss-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("reserve-development-ratio-")) {
          const line =
            `reserve-development-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("renewal-ratio-")) {
          const line =
            `renewal-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("churn-ratio-")) {
          const line =
            `churn-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("quote-conversion-ratio-")) {
          const line =
            `quote-conversion-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bind-ratio-")) {
          const line =
            `bind-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hit-ratio-")) {
          const line =
            `hit-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("close-ratio-")) {
          const line =
            `close-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("submission-ratio-")) {
          const line =
            `submission-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("declination-ratio-")) {
          const line =
            `declination-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("endorsement-ratio-")) {
          const line =
            `endorsement-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("reinstatement-ratio-")) {
          const line =
            `reinstatement-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cancellation-ratio-")) {
          const line =
            `cancellation-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("audit-ratio-")) {
          const line =
            `audit-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("inspection-ratio-")) {
          const line =
            `inspection-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("survey-ratio-")) {
          const line =
            `survey-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("loss-control-ratio-")) {
          const line =
            `loss-control-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("premium-audit-ratio-")) {
          const line =
            `premium-audit-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("safety-ratio-")) {
          const line =
            `safety-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("compliance-ratio-")) {
          const line =
            `compliance-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("training-ratio-")) {
          const line =
            `training-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("licensing-ratio-")) {
          const line =
            `licensing-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("staffing-ratio-")) {
          const line =
            `staffing-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("backlog-ratio-")) {
          const line =
            `backlog-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("escalation-ratio-")) {
          const line =
            `escalation-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("resolution-ratio-")) {
          const line =
            `resolution-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("remediation-ratio-")) {
          const line =
            `remediation-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("onboarding-ratio-")) {
          const line =
            `onboarding-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("attrition-ratio-")) {
          const line =
            `attrition-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("engagement-ratio-")) {
          const line =
            `engagement-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("utilization-ratio-")) {
          const line =
            `utilization-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("productivity-ratio-")) {
          const line =
            `productivity-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("quality-ratio-")) {
          const line =
            `quality-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("delivery-ratio-")) {
          const line =
            `delivery-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("activation-ratio-")) {
          const line =
            `activation-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("adoption-ratio-")) {
          const line =
            `adoption-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("satisfaction-ratio-")) {
          const line =
            `satisfaction-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("referral-ratio-")) {
          const line =
            `referral-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("accuracy-ratio-")) {
          const line =
            `accuracy-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("throughput-ratio-")) {
          const line =
            `throughput-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("availability-ratio-")) {
          const line =
            `availability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("reliability-ratio-")) {
          const line =
            `reliability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("durability-ratio-")) {
          const line =
            `durability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("maintainability-ratio-")) {
          const line =
            `maintainability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("observability-ratio-")) {
          const line =
            `observability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("recoverability-ratio-")) {
          const line =
            `recoverability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("portability-ratio-")) {
          const line =
            `portability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("interoperability-ratio-")) {
          const line =
            `interoperability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("scalability-ratio-")) {
          const line =
            `scalability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("elasticity-ratio-")) {
          const line =
            `elasticity-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("testability-ratio-")) {
          const line =
            `testability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("modularity-ratio-")) {
          const line =
            `modularity-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("reusability-ratio-")) {
          const line =
            `reusability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("extensibility-ratio-")) {
          const line =
            `extensibility-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("configurability-ratio-")) {
          const line =
            `configurability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("deployability-ratio-")) {
          const line =
            `deployability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("monitorability-ratio-")) {
          const line =
            `monitorability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("supportability-ratio-")) {
          const line =
            `supportability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("upgradability-ratio-")) {
          const line =
            `upgradability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("diagnosability-ratio-")) {
          const line =
            `diagnosability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("learnability-ratio-")) {
          const line =
            `learnability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("installability-ratio-")) {
          const line =
            `installability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("auditability-ratio-")) {
          const line =
            `auditability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("traceability-ratio-")) {
          const line =
            `traceability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("reproducibility-ratio-")) {
          const line =
            `reproducibility-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("accessibility-ratio-")) {
          const line =
            `accessibility-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("compatibility-ratio-")) {
          const line =
            `compatibility-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("flexibility-ratio-")) {
          const line =
            `flexibility-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("adaptability-ratio-")) {
          const line =
            `adaptability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("understandability-ratio-")) {
          const line =
            `understandability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("controllability-ratio-")) {
          const line =
            `controllability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("repeatability-ratio-")) {
          const line =
            `repeatability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("verifiability-ratio-")) {
          const line =
            `verifiability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("serviceability-ratio-")) {
          const line =
            `serviceability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("discoverability-ratio-")) {
          const line =
            `discoverability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("replaceability-ratio-")) {
          const line =
            `replaceability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("debuggability-ratio-")) {
          const line =
            `debuggability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("inspectability-ratio-")) {
          const line =
            `inspectability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("restartability-ratio-")) {
          const line =
            `restartability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("resumability-ratio-")) {
          const line =
            `resumability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cancellability-ratio-")) {
          const line =
            `cancellability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("interchangeability-ratio-")) {
          const line =
            `interchangeability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("substitutability-ratio-")) {
          const line =
            `substitutability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("undoability-ratio-")) {
          const line =
            `undoability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("rollbackability-ratio-")) {
          const line =
            `rollbackability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("replayability-ratio-")) {
          const line =
            `replayability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("forkability-ratio-")) {
          const line =
            `forkability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("mergeability-ratio-")) {
          const line =
            `mergeability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("checkpointability-ratio-")) {
          const line =
            `checkpointability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pausability-ratio-")) {
          const line =
            `pausability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("schedulability-ratio-")) {
          const line =
            `schedulability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("retryability-ratio-")) {
          const line =
            `retryability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("shardability-ratio-")) {
          const line =
            `shardability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cacheability-ratio-")) {
          const line =
            `cacheability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("batchability-ratio-")) {
          const line =
            `batchability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("streamability-ratio-")) {
          const line =
            `streamability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("parallelizability-ratio-")) {
          const line =
            `parallelizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("vectorizability-ratio-")) {
          const line =
            `vectorizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("memoizability-ratio-")) {
          const line =
            `memoizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("compressibility-ratio-")) {
          const line =
            `compressibility-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("deduplicability-ratio-")) {
          const line =
            `deduplicability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("indexability-ratio-")) {
          const line =
            `indexability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("queryability-ratio-")) {
          const line =
            `queryability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("filterability-ratio-")) {
          const line =
            `filterability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sortability-ratio-")) {
          const line =
            `sortability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("rankability-ratio-")) {
          const line =
            `rankability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("groupability-ratio-")) {
          const line =
            `groupability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("aggregability-ratio-")) {
          const line =
            `aggregability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pivotability-ratio-")) {
          const line =
            `pivotability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("searchability-ratio-")) {
          const line =
            `searchability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("browsability-ratio-")) {
          const line =
            `browsability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("navigability-ratio-")) {
          const line =
            `navigability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("findability-ratio-")) {
          const line =
            `findability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("shareability-ratio-")) {
          const line =
            `shareability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("printability-ratio-")) {
          const line =
            `printability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("exportability-ratio-")) {
          const line =
            `exportability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("importability-ratio-")) {
          const line =
            `importability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("embeddability-ratio-")) {
          const line =
            `embeddability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("linkability-ratio-")) {
          const line =
            `linkability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bookmarkability-ratio-")) {
          const line =
            `bookmarkability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("annotatability-ratio-")) {
          const line =
            `annotatability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("commentability-ratio-")) {
          const line =
            `commentability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("subscribability-ratio-")) {
          const line =
            `subscribability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("followability-ratio-")) {
          const line =
            `followability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("mentionability-ratio-")) {
          const line =
            `mentionability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("taggability-ratio-")) {
          const line =
            `taggability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pinnability-ratio-")) {
          const line =
            `pinnability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("archivability-ratio-")) {
          const line =
            `archivability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("reactability-ratio-")) {
          const line =
            `reactability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("rateability-ratio-")) {
          const line =
            `rateability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("flaggability-ratio-")) {
          const line =
            `flaggability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("quotability-ratio-")) {
          const line =
            `quotability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("highlightability-ratio-")) {
          const line =
            `highlightability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("collapsibility-ratio-")) {
          const line =
            `collapsibility-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("expandability-ratio-")) {
          const line =
            `expandability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("resizability-ratio-")) {
          const line =
            `resizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("draggability-ratio-")) {
          const line =
            `draggability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hoverability-ratio-")) {
          const line =
            `hoverability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("clickability-ratio-")) {
          const line =
            `clickability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("scrollability-ratio-")) {
          const line =
            `scrollability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("zoomability-ratio-")) {
          const line =
            `zoomability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("selectability-ratio-")) {
          const line =
            `selectability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("focusability-ratio-")) {
          const line =
            `focusability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("swipeability-ratio-")) {
          const line =
            `swipeability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("tappability-ratio-")) {
          const line =
            `tappability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pressability-ratio-")) {
          const line =
            `pressability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pinchability-ratio-")) {
          const line =
            `pinchability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("rotatability-ratio-")) {
          const line =
            `rotatability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("flippability-ratio-")) {
          const line =
            `flippability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("foldability-ratio-")) {
          const line =
            `foldability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("dockability-ratio-")) {
          const line =
            `dockability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("minimizability-ratio-")) {
          const line =
            `minimizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("maximizability-ratio-")) {
          const line =
            `maximizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("closability-ratio-")) {
          const line =
            `closability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hidability-ratio-")) {
          const line =
            `hidability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("showability-ratio-")) {
          const line =
            `showability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("lockability-ratio-")) {
          const line =
            `lockability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("unlockability-ratio-")) {
          const line =
            `unlockability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("mutability-ratio-")) {
          const line =
            `mutability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("unmutability-ratio-")) {
          const line =
            `unmutability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("dimmability-ratio-")) {
          const line =
            `dimmability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("copyability-ratio-")) {
          const line =
            `copyability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pasteability-ratio-")) {
          const line =
            `pasteability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cutability-ratio-")) {
          const line =
            `cutability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("movability-ratio-")) {
          const line =
            `movability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("deletability-ratio-")) {
          const line =
            `deletability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("renamability-ratio-")) {
          const line =
            `renamability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("uploadability-ratio-")) {
          const line =
            `uploadability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("downloadability-ratio-")) {
          const line =
            `downloadability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("syncability-ratio-")) {
          const line =
            `syncability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("backupability-ratio-")) {
          const line =
            `backupability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("restorability-ratio-")) {
          const line =
            `restorability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("migratability-ratio-")) {
          const line =
            `migratability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("clonability-ratio-")) {
          const line =
            `clonability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("snapshotability-ratio-")) {
          const line =
            `snapshotability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("versionability-ratio-")) {
          const line =
            `versionability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("branchability-ratio-")) {
          const line =
            `branchability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("diffability-ratio-")) {
          const line =
            `diffability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("patchability-ratio-")) {
          const line =
            `patchability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("revertability-ratio-")) {
          const line =
            `revertability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("serializability-ratio-")) {
          const line =
            `serializability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("deserializability-ratio-")) {
          const line =
            `deserializability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("encodability-ratio-")) {
          const line =
            `encodability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("decodability-ratio-")) {
          const line =
            `decodability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hashability-ratio-")) {
          const line =
            `hashability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("comparability-ratio-")) {
          const line =
            `comparability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("orderability-ratio-")) {
          const line =
            `orderability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("enumerability-ratio-")) {
          const line =
            `enumerability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("iterability-ratio-")) {
          const line =
            `iterability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("traversability-ratio-")) {
          const line =
            `traversability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("materializability-ratio-")) {
          const line =
            `materializability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("chunkability-ratio-")) {
          const line =
            `chunkability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("paginability-ratio-")) {
          const line =
            `paginability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cursorability-ratio-")) {
          const line =
            `cursorability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("seekability-ratio-")) {
          const line =
            `seekability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("addressability-ratio-")) {
          const line =
            `addressability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("routability-ratio-")) {
          const line =
            `routability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("fetchability-ratio-")) {
          const line =
            `fetchability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("savability-ratio-")) {
          const line =
            `savability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("renderability-ratio-")) {
          const line =
            `renderability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("parsability-ratio-")) {
          const line =
            `parsability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("compilability-ratio-")) {
          const line =
            `compilability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("executability-ratio-")) {
          const line =
            `executability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("transpilability-ratio-")) {
          const line =
            `transpilability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("inlinability-ratio-")) {
          const line =
            `inlinability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("optimizability-ratio-")) {
          const line =
            `optimizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("quantizability-ratio-")) {
          const line =
            `quantizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("prunability-ratio-")) {
          const line =
            `prunability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("distillability-ratio-")) {
          const line =
            `distillability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("trainability-ratio-")) {
          const line =
            `trainability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("calibratability-ratio-")) {
          const line =
            `calibratability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("regularizability-ratio-")) {
          const line =
            `regularizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sparsifiability-ratio-")) {
          const line =
            `sparsifiability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("augmentability-ratio-")) {
          const line =
            `augmentability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("labelability-ratio-")) {
          const line =
            `labelability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("samplability-ratio-")) {
          const line =
            `samplability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("tokenizability-ratio-")) {
          const line =
            `tokenizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("promptability-ratio-")) {
          const line =
            `promptability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("groundability-ratio-")) {
          const line =
            `groundability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("steerability-ratio-")) {
          const line =
            `steerability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("explainability-ratio-")) {
          const line =
            `explainability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("generalizability-ratio-")) {
          const line =
            `generalizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("transferability-ratio-")) {
          const line =
            `transferability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("corrigibility-ratio-")) {
          const line =
            `corrigibility-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("legibility-ratio-")) {
          const line =
            `legibility-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("contestability-ratio-")) {
          const line =
            `contestability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("appealability-ratio-")) {
          const line =
            `appealability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("overridability-ratio-")) {
          const line =
            `overridability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("interruptibility-ratio-")) {
          const line =
            `interruptibility-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("shutdownability-ratio-")) {
          const line =
            `shutdownability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("governability-ratio-")) {
          const line =
            `governability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("constrainability-ratio-")) {
          const line =
            `constrainability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("alignability-ratio-")) {
          const line =
            `alignability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sandboxability-ratio-")) {
          const line =
            `sandboxability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("revocability-ratio-")) {
          const line =
            `revocability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("attestability-ratio-")) {
          const line =
            `attestability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("vetoability-ratio-")) {
          const line =
            `vetoability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("ratifiability-ratio-")) {
          const line =
            `ratifiability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("endorsability-ratio-")) {
          const line =
            `endorsability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("certifiability-ratio-")) {
          const line =
            `certifiability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("licensability-ratio-")) {
          const line =
            `licensability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("delegatability-ratio-")) {
          const line =
            `delegatability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("escalatability-ratio-")) {
          const line =
            `escalatability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("deescalatability-ratio-")) {
          const line =
            `deescalatability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("adjudicability-ratio-")) {
          const line =
            `adjudicability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("arbitrability-ratio-")) {
          const line =
            `arbitrability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("mediability-ratio-")) {
          const line =
            `mediability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("enforceability-ratio-")) {
          const line =
            `enforceability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("waivability-ratio-")) {
          const line =
            `waivability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("severability-ratio-")) {
          const line =
            `severability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("indemnifiability-ratio-")) {
          const line =
            `indemnifiability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("subrogability-ratio-")) {
          const line =
            `subrogability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("garnishability-ratio-")) {
          const line =
            `garnishability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("attachability-ratio-")) {
          const line =
            `attachability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("foreclosability-ratio-")) {
          const line =
            `foreclosability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("redeemability-ratio-")) {
          const line =
            `redeemability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("forfeitability-ratio-")) {
          const line =
            `forfeitability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("escheatability-ratio-")) {
          const line =
            `escheatability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("leviability-ratio-")) {
          const line =
            `leviability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("distrainability-ratio-")) {
          const line =
            `distrainability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sequestrability-ratio-")) {
          const line =
            `sequestrability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("impoundability-ratio-")) {
          const line =
            `impoundability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("lienability-ratio-")) {
          const line =
            `lienability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("mortgageability-ratio-")) {
          const line =
            `mortgageability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pledgeability-ratio-")) {
          const line =
            `pledgeability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hypothecability-ratio-")) {
          const line =
            `hypothecability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("collateralizability-ratio-")) {
          const line =
            `collateralizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("escrowability-ratio-")) {
          const line =
            `escrowability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("repleviability-ratio-")) {
          const line =
            `repleviability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bondability-ratio-")) {
          const line =
            `bondability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("insurability-ratio-")) {
          const line =
            `insurability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("underwritability-ratio-")) {
          const line =
            `underwritability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("reinsurability-ratio-")) {
          const line =
            `reinsurability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("retrocedability-ratio-")) {
          const line =
            `retrocedability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("securitizability-ratio-")) {
          const line =
            `securitizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("factorability-ratio-")) {
          const line =
            `factorability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("discountability-ratio-")) {
          const line =
            `discountability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("negotiability-ratio-")) {
          const line =
            `negotiability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("guaranteeability-ratio-")) {
          const line =
            `guaranteeability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("warrantability-ratio-")) {
          const line =
            `warrantability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cosignability-ratio-")) {
          const line =
            `cosignability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("countersignability-ratio-")) {
          const line =
            `countersignability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("novatability-ratio-")) {
          const line =
            `novatability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("setoffability-ratio-")) {
          const line =
            `setoffability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("nettingability-ratio-")) {
          const line =
            `nettingability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("marginability-ratio-")) {
          const line =
            `marginability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("voidability-ratio-")) {
          const line =
            `voidability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("rescindability-ratio-")) {
          const line =
            `rescindability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("terminability-ratio-")) {
          const line =
            `terminability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("renewability-ratio-")) {
          const line =
            `renewability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("extendability-ratio-")) {
          const line =
            `extendability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("exercisability-ratio-")) {
          const line =
            `exercisability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("vestability-ratio-")) {
          const line =
            `vestability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("lapsability-ratio-")) {
          const line =
            `lapsability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("expirability-ratio-")) {
          const line =
            `expirability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("reinstatability-ratio-")) {
          const line =
            `reinstatability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("convertibility-ratio-")) {
          const line =
            `convertibility-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("refundability-ratio-")) {
          const line =
            `refundability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("chargeability-ratio-")) {
          const line =
            `chargeability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("billability-ratio-")) {
          const line =
            `billability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("invoicability-ratio-")) {
          const line =
            `invoicability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("payability-ratio-")) {
          const line =
            `payability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("receivability-ratio-")) {
          const line =
            `receivability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("collectability-ratio-")) {
          const line =
            `collectability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("disbursability-ratio-")) {
          const line =
            `disbursability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("reimbursability-ratio-")) {
          const line =
            `reimbursability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("creditability-ratio-")) {
          const line =
            `creditability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("debitability-ratio-")) {
          const line =
            `debitability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("settleability-ratio-")) {
          const line =
            `settleability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("clearability-ratio-")) {
          const line =
            `clearability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("remittability-ratio-")) {
          const line =
            `remittability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("withdrawability-ratio-")) {
          const line =
            `withdrawability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("depositability-ratio-")) {
          const line =
            `depositability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("allocability-ratio-")) {
          const line =
            `allocability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("distributability-ratio-")) {
          const line =
            `distributability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("contributability-ratio-")) {
          const line =
            `contributability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("apportionability-ratio-")) {
          const line =
            `apportionability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("capitalizability-ratio-")) {
          const line =
            `capitalizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("amortizability-ratio-")) {
          const line =
            `amortizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("depreciability-ratio-")) {
          const line =
            `depreciability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("expensability-ratio-")) {
          const line =
            `expensability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("deductibility-ratio-")) {
          const line =
            `deductibility-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("taxability-ratio-")) {
          const line =
            `taxability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("assessability-ratio-")) {
          const line =
            `assessability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("appraisability-ratio-")) {
          const line =
            `appraisability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("reconciliability-ratio-")) {
          const line =
            `reconciliability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("matchability-ratio-")) {
          const line =
            `matchability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("validatability-ratio-")) {
          const line =
            `validatability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("confirmability-ratio-")) {
          const line =
            `confirmability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("corroborability-ratio-")) {
          const line =
            `corroborability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("substantiability-ratio-")) {
          const line =
            `substantiability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("provability-ratio-")) {
          const line =
            `provability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("demonstrability-ratio-")) {
          const line =
            `demonstrability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("falsifiability-ratio-")) {
          const line =
            `falsifiability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("refutability-ratio-")) {
          const line =
            `refutability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("reviewability-ratio-")) {
          const line =
            `reviewability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("scrutinizability-ratio-")) {
          const line =
            `scrutinizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("examinability-ratio-")) {
          const line =
            `examinability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("detectability-ratio-")) {
          const line =
            `detectability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("measurability-ratio-")) {
          const line =
            `measurability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("quantifiability-ratio-")) {
          const line =
            `quantifiability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("benchmarkability-ratio-")) {
          const line =
            `benchmarkability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("profilability-ratio-")) {
          const line =
            `profilability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("estimability-ratio-")) {
          const line =
            `estimability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("forecastability-ratio-")) {
          const line =
            `forecastability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("scorability-ratio-")) {
          const line =
            `scorability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("tunability-ratio-")) {
          const line =
            `tunability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("trackability-ratio-")) {
          const line =
            `trackability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("loggability-ratio-")) {
          const line =
            `loggability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("alertability-ratio-")) {
          const line =
            `alertability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("reportability-ratio-")) {
          const line =
            `reportability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("dashboardability-ratio-")) {
          const line =
            `dashboardability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("visualizability-ratio-")) {
          const line =
            `visualizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("chartability-ratio-")) {
          const line =
            `chartability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("graphability-ratio-")) {
          const line =
            `graphability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("plottability-ratio-")) {
          const line =
            `plottability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("mappability-ratio-")) {
          const line =
            `mappability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("summarizability-ratio-")) {
          const line =
            `summarizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("digestibility-ratio-")) {
          const line =
            `digestibility-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("tabulability-ratio-")) {
          const line =
            `tabulability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("listability-ratio-")) {
          const line =
            `listability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("narratability-ratio-")) {
          const line =
            `narratability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("translatability-ratio-")) {
          const line =
            `translatability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("paraphrasability-ratio-")) {
          const line =
            `paraphrasability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("citability-ratio-")) {
          const line =
            `citability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("referencability-ratio-")) {
          const line =
            `referencability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("excerptability-ratio-")) {
          const line =
            `excerptability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("footnotability-ratio-")) {
          const line =
            `footnotability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("glossability-ratio-")) {
          const line =
            `glossability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("crossreferencability-ratio-")) {
          const line =
            `crossreferencability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(27)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bibliographability-ratio-")) {
          const line =
            `bibliographability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("catalogability-ratio-")) {
          const line =
            `catalogability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("shelveability-ratio-")) {
          const line =
            `shelveability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("lendability-ratio-")) {
          const line =
            `lendability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("borrowability-ratio-")) {
          const line =
            `borrowability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("reservability-ratio-")) {
          const line =
            `reservability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("recallability-ratio-")) {
          const line =
            `recallability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("holdability-ratio-")) {
          const line =
            `holdability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("waitlistability-ratio-")) {
          const line =
            `waitlistability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("checkinability-ratio-")) {
          const line =
            `checkinability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("checkoutability-ratio-")) {
          const line =
            `checkoutability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("fineability-ratio-")) {
          const line =
            `fineability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("accessionability-ratio-")) {
          const line =
            `accessionability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("deaccessionability-ratio-")) {
          const line =
            `deaccessionability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("interlibraryloanability-ratio-")) {
          const line =
            `interlibraryloanability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(30)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("weedingability-ratio-")) {
          const line =
            `weedingability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("circulationability-ratio-")) {
          const line =
            `circulationability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("preservationability-ratio-")) {
          const line =
            `preservationability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("digitizability-ratio-")) {
          const line =
            `digitizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("microfilmability-ratio-")) {
          const line =
            `microfilmability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bindingability-ratio-")) {
          const line =
            `bindingability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("restorationability-ratio-")) {
          const line =
            `restorationability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("conservationability-ratio-")) {
          const line =
            `conservationability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("provenanceability-ratio-")) {
          const line =
            `provenanceability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("classificationability-ratio-")) {
          const line =
            `classificationability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(28)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("deacidifiability-ratio-")) {
          const line =
            `deacidifiability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("rebindability-ratio-")) {
          const line =
            `rebindability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("inventoryability-ratio-")) {
          const line =
            `inventoryability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("shelfreadability-ratio-")) {
          const line =
            `shelfreadability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("relabelability-ratio-")) {
          const line =
            `relabelability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("repairability-ratio-")) {
          const line =
            `repairability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("mendability-ratio-")) {
          const line =
            `mendability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("laminatability-ratio-")) {
          const line =
            `laminatability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("encapsulationability-ratio-")) {
          const line =
            `encapsulationability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(27)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("fumigability-ratio-")) {
          const line =
            `fumigability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("quarantinability-ratio-")) {
          const line =
            `quarantinability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("exhibitionability-ratio-")) {
          const line =
            `exhibitionability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("displayability-ratio-")) {
          const line =
            `displayability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("storageability-ratio-")) {
          const line =
            `storageability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("retrievalability-ratio-")) {
          const line =
            `retrievalability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("transportability-ratio-")) {
          const line =
            `transportability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("shippability-ratio-")) {
          const line =
            `shippability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("deliverability-ratio-")) {
          const line =
            `deliverability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("packagability-ratio-")) {
          const line =
            `packagability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("palletizability-ratio-")) {
          const line =
            `palletizability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("crateability-ratio-")) {
          const line =
            `crateability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("insulatability-ratio-")) {
          const line =
            `insulatability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("refrigerability-ratio-")) {
          const line =
            `refrigerability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("freezability-ratio-")) {
          const line =
            `freezability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("thawability-ratio-")) {
          const line =
            `thawability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("coolability-ratio-")) {
          const line =
            `coolability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("warmability-ratio-")) {
          const line =
            `warmability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("chillability-ratio-")) {
          const line =
            `chillability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("defrostability-ratio-")) {
          const line =
            `defrostability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("meltability-ratio-")) {
          const line =
            `meltability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("boilability-ratio-")) {
          const line =
            `boilability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("steamability-ratio-")) {
          const line =
            `steamability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bakeability-ratio-")) {
          const line =
            `bakeability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("roastability-ratio-")) {
          const line =
            `roastability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("toastability-ratio-")) {
          const line =
            `toastability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("grillability-ratio-")) {
          const line =
            `grillability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("fryability-ratio-")) {
          const line =
            `fryability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("simmerability-ratio-")) {
          const line =
            `simmerability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("poachability-ratio-")) {
          const line =
            `poachability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("braisability-ratio-")) {
          const line =
            `braisability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("searability-ratio-")) {
          const line =
            `searability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("stewability-ratio-")) {
          const line =
            `stewability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("blanchability-ratio-")) {
          const line =
            `blanchability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("broilability-ratio-")) {
          const line =
            `broilability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sauteability-ratio-")) {
          const line =
            `sauteability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("microwaveability-ratio-")) {
          const line =
            `microwaveability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("parboilability-ratio-")) {
          const line =
            `parboilability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("scaldability-ratio-")) {
          const line =
            `scaldability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("stirfryability-ratio-")) {
          const line =
            `stirfryability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("deepfryability-ratio-")) {
          const line =
            `deepfryability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("airfryability-ratio-")) {
          const line =
            `airfryability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pressurecookability-ratio-")) {
          const line =
            `pressurecookability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("slowcookability-ratio-")) {
          const line =
            `slowcookability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sousvidability-ratio-")) {
          const line =
            `sousvidability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("smokeability-ratio-")) {
          const line =
            `smokeability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("charability-ratio-")) {
          const line =
            `charability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cureability-ratio-")) {
          const line =
            `cureability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("fermentability-ratio-")) {
          const line =
            `fermentability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pickleability-ratio-")) {
          const line =
            `pickleability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("dehydratability-ratio-")) {
          const line =
            `dehydratability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("canningability-ratio-")) {
          const line =
            `canningability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("brineability-ratio-")) {
          const line =
            `brineability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("marinatability-ratio-")) {
          const line =
            `marinatability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("saltability-ratio-")) {
          const line =
            `saltability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("jellyability-ratio-")) {
          const line =
            `jellyability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bottlingability-ratio-")) {
          const line =
            `bottlingability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("jamability-ratio-")) {
          const line =
            `jamability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("jarringability-ratio-")) {
          const line =
            `jarringability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("freezedryability-ratio-")) {
          const line =
            `freezedryability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sugaringability-ratio-")) {
          const line =
            `sugaringability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("waxability-ratio-")) {
          const line =
            `waxability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sealability-ratio-")) {
          const line =
            `sealability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("vacuumsealability-ratio-")) {
          const line =
            `vacuumsealability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("freezeability-ratio-")) {
          const line =
            `freezeability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("proofability-ratio-")) {
          const line =
            `proofability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kneadability-ratio-")) {
          const line =
            `kneadability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("slicability-ratio-")) {
          const line =
            `slicability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("diceability-ratio-")) {
          const line =
            `diceability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("grateability-ratio-")) {
          const line =
            `grateability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("peelability-ratio-")) {
          const line =
            `peelability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("chopability-ratio-")) {
          const line =
            `chopability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("minceability-ratio-")) {
          const line =
            `minceability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("grindability-ratio-")) {
          const line =
            `grindability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("siftability-ratio-")) {
          const line =
            `siftability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("whiskability-ratio-")) {
          const line =
            `whiskability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("stirrability-ratio-")) {
          const line =
            `stirrability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("blendability-ratio-")) {
          const line =
            `blendability-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("erlang-c-waiting-")) {
          const line =
            `erlang-c-waiting "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kingman-waiting-approximation-")) {
          const line =
            `kingman-waiting-approximation "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(30)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("black-76-call-")) {
          const line =
            `black-76-call "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("put-call-parity-")) {
          const line =
            `put-call-parity "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pollaczek-khinchine-waiting-")) {
          const line =
            `pollaczek-khinchine-waiting "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(28)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("value-at-risk-parametric-")) {
          const line =
            `value-at-risk-parametric "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cash-or-nothing-call-")) {
          const line =
            `cash-or-nothing-call "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kappa-ratio-")) {
          const line =
            `kappa-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("lake-ratio-")) {
          const line =
            `lake-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("tobin-q-")) {
          const line =
            `tobin-q "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(8)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("piotroski-f-score-")) {
          const line =
            `piotroski-f-score "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("beneish-m-score-")) {
          const line =
            `beneish-m-score "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("graham-number-")) {
          const line =
            `graham-number "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("peg-ratio-")) {
          const line =
            `peg-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("farinelli-tibiletti-ratio-")) {
          const line =
            `farinelli-tibiletti-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(26)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bernardo-ledoit-ratio-")) {
          const line =
            `bernardo-ledoit-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("stutzer-index-")) {
          const line =
            `stutzer-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("adjusted-sharpe-peizer-white-")) {
          const line =
            `adjusted-sharpe-peizer-white "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(29)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("probabilistic-sharpe-ratio-")) {
          const line =
            `probabilistic-sharpe-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(27)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("deflated-sharpe-ratio-")) {
          const line =
            `deflated-sharpe-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("minimum-track-record-length-")) {
          const line =
            `minimum-track-record-length "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(28)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("generalized-rachev-ratio-")) {
          const line =
            `generalized-rachev-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("conditional-sharpe-ratio-")) {
          const line =
            `conditional-sharpe-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kappa-3-ratio-")) {
          const line =
            `kappa-3-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kappa-4-ratio-")) {
          const line =
            `kappa-4-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sortino-satchell-ratio-")) {
          const line =
            `sortino-satchell-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("gain-loss-ratio-")) {
          const line =
            `gain-loss-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("prospect-ratio-")) {
          const line =
            `prospect-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cer-ratio-")) {
          const line =
            `cer-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("upr-ratio-")) {
          const line =
            `upr-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hpm-ratio-")) {
          const line =
            `hpm-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("lpm-ratio-")) {
          const line =
            `lpm-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sharpe-lpm-ratio-")) {
          const line =
            `sharpe-lpm-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("omega-lpm-ratio-")) {
          const line =
            `omega-lpm-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("omega-excess-return-")) {
          const line =
            `omega-excess-return "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("slugging-ratio-")) {
          const line =
            `slugging-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("win-loss-ratio-")) {
          const line =
            `win-loss-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("downside-risk-adjusted-return-")) {
          const line =
            `downside-risk-adjusted-return "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(30)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("risk-of-ruin-")) {
          const line =
            `risk-of-ruin "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("expectancy-ratio-")) {
          const line =
            `expectancy-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kelly-growth-rate-")) {
          const line =
            `kelly-growth-rate "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("recovery-factor-")) {
          const line =
            `recovery-factor "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("gamblers-ruin-")) {
          const line =
            `gamblers-ruin "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("optimal-f-")) {
          const line =
            `optimal-f "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kelly-fractional-")) {
          const line =
            `kelly-fractional "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("half-kelly-")) {
          const line =
            `half-kelly "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("drawdown-duration-")) {
          const line =
            `drawdown-duration "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("ulcer-performance-index-")) {
          const line =
            `ulcer-performance-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("time-under-water-")) {
          const line =
            `time-under-water "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("average-drawdown-")) {
          const line =
            `average-drawdown "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("conditional-drawdown-at-risk-")) {
          const line =
            `conditional-drawdown-at-risk "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(29)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("drawdown-at-risk-")) {
          const line =
            `drawdown-at-risk "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("max-drawdown-duration-")) {
          const line =
            `max-drawdown-duration "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pain-duration-")) {
          const line =
            `pain-duration "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("recovery-time-ratio-")) {
          const line =
            `recovery-time-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("expected-shortfall-drawdown-")) {
          const line =
            `expected-shortfall-drawdown "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(28)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("tail-ratio-")) {
          const line =
            `tail-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("expected-tail-loss-")) {
          const line =
            `expected-tail-loss "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("loss-frequency-")) {
          const line =
            `loss-frequency "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("gain-frequency-")) {
          const line =
            `gain-frequency "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("downside-frequency-")) {
          const line =
            `downside-frequency "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("drawdown-volatility-")) {
          const line =
            `drawdown-volatility "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("tail-gain-loss-ratio-")) {
          const line =
            `tail-gain-loss-ratio "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cornish-fisher-var-")) {
          const line =
            `cornish-fisher-var "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("modified-var-")) {
          const line =
            `modified-var "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("historical-var-")) {
          const line =
            `historical-var "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("monte-carlo-var-")) {
          const line =
            `monte-carlo-var "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("delta-normal-var-")) {
          const line =
            `delta-normal-var "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("skewness-adjusted-var-")) {
          const line =
            `skewness-adjusted-var "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("incremental-var-")) {
          const line =
            `incremental-var "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("monte-carlo-")) {
          const line =
            `monte-carlo "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("simulated-annealing-")) {
          const line =
            `simulated-annealing "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("prim-mst-")) {
          const line =
            `prim-mst "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("random-forest-")) {
          const line =
            `random-forest "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("support-vector-")) {
          const line =
            `support-vector "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("adaboost-")) {
          const line =
            `adaboost "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hidden-markov-")) {
          const line =
            `hidden-markov "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("q-learning-")) {
          const line =
            `q-learning "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("thompson-sampling-")) {
          const line =
            `thompson-sampling "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("fourier-transform-")) {
          const line =
            `fourier-transform "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("genetic-algorithm-")) {
          const line =
            `genetic-algorithm "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("alpha-beta-search-")) {
          const line =
            `alpha-beta-search "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("autocorrelation-")) {
          const line =
            `autocorrelation "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("ridge-regression-")) {
          const line =
            `ridge-regression "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("set-cover-")) {
          const line =
            `set-cover "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("articulation-points-")) {
          const line =
            `articulation-points "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("roc-auc-")) {
          const line =
            `roc-auc "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(8)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cross-validation-")) {
          const line =
            `cross-validation "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("confusion-matrix-")) {
          const line =
            `confusion-matrix "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("boyer-moore-majority-")) {
          const line =
            `boyer-moore-majority "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("max-subarray-")) {
          const line =
            `max-subarray "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("manacher-palindrome-")) {
          const line =
            `manacher-palindrome "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("range-minimum-query-")) {
          const line =
            `range-minimum-query "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("linear-programming-")) {
          const line =
            `linear-programming "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("binary-heap-")) {
          const line =
            `binary-heap "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("skip-list-")) {
          const line =
            `skip-list "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("treap-")) {
          const line =
            `treap "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(6)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("binary-lifting-lca-")) {
          const line =
            `binary-lifting-lca "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("eulerian-path-")) {
          const line =
            `eulerian-path "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bridges-")) {
          const line =
            `bridges "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(8)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("chinese-remainder-")) {
          const line =
            `chinese-remainder "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("miller-rabin-")) {
          const line =
            `miller-rabin "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("extended-euclid-")) {
          const line =
            `extended-euclid "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("modular-inverse-")) {
          const line =
            `modular-inverse "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("sieve-")) {
          const line =
            `sieve "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(6)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("z-algorithm-")) {
          const line =
            `z-algorithm "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("avl-tree-")) {
          const line =
            `avl-tree "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cuckoo-hashing-")) {
          const line =
            `cuckoo-hashing "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("shamir-secret-sharing-")) {
          const line =
            `shamir-secret-sharing "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hamming-code-")) {
          const line =
            `hamming-code "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("crc32-")) {
          const line =
            `crc32 "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(6)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("burrows-wheeler-")) {
          const line =
            `burrows-wheeler "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("alias-method-")) {
          const line =
            `alias-method "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("space-saving-")) {
          const line =
            `space-saving "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("rendezvous-hashing-")) {
          const line =
            `rendezvous-hashing "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("reed-solomon-")) {
          const line =
            `reed-solomon "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("arithmetic-coding-")) {
          const line =
            `arithmetic-coding "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("b-tree-")) {
          const line =
            `b-tree "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(7)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("red-black-tree-")) {
          const line =
            `red-black-tree "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pairing-heap-")) {
          const line =
            `pairing-heap "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("suffix-automaton-")) {
          const line =
            `suffix-automaton "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("wavelet-tree-")) {
          const line =
            `wavelet-tree "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("fibonacci-heap-")) {
          const line =
            `fibonacci-heap "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("splay-tree-")) {
          const line =
            `splay-tree "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kd-tree-")) {
          const line =
            `kd-tree "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(8)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("byte-pair-encoding-")) {
          const line =
            `byte-pair-encoding "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("fm-index-")) {
          const line =
            `fm-index "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(9)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("geohash-")) {
          const line =
            `geohash "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(8)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("lamport-clock-")) {
          const line =
            `lamport-clock "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("interval-tree-")) {
          const line =
            `interval-tree "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("radix-tree-")) {
          const line =
            `radix-tree "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cartesian-tree-")) {
          const line =
            `cartesian-tree "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("binomial-heap-")) {
          const line =
            `binomial-heap "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("quotient-filter-")) {
          const line =
            `quotient-filter "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("rope-")) {
          const line =
            `rope "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(5)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("delta-encoding-")) {
          const line =
            `delta-encoding "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("run-length-encoding-")) {
          const line =
            `run-length-encoding "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("lzw-compression-")) {
          const line =
            `lzw-compression "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("b-plus-tree-")) {
          const line =
            `b-plus-tree "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("ternary-search-tree-")) {
          const line =
            `ternary-search-tree "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("robin-hood-hashing-")) {
          const line =
            `robin-hood-hashing "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("linear-probing-")) {
          const line =
            `linear-probing "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("persistent-array-")) {
          const line =
            `persistent-array "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("counting-bloom-filter-")) {
          const line =
            `counting-bloom-filter "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(22)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hilbert-curve-")) {
          const line =
            `hilbert-curve "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("quad-tree-")) {
          const line =
            `quad-tree "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("piece-table-")) {
          const line =
            `piece-table "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("elias-fano-encoding-")) {
          const line =
            `elias-fano-encoding "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("front-coding-")) {
          const line =
            `front-coding "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("jump-consistent-hash-")) {
          const line =
            `jump-consistent-hash "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("simhash-")) {
          const line =
            `simhash "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(8)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bm25-")) {
          const line =
            `bm25 "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(5)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("misra-gries-")) {
          const line =
            `misra-gries "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("count-sketch-")) {
          const line =
            `count-sketch "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("multiplicative-weights-")) {
          const line =
            `multiplicative-weights "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("successive-halving-")) {
          const line =
            `successive-halving "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("gumbel-topk-")) {
          const line =
            `gumbel-topk "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("epsilon-greedy-")) {
          const line =
            `epsilon-greedy "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("nucleus-sampling-")) {
          const line =
            `nucleus-sampling "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("attention-")) {
          const line =
            `attention "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("particle-filter-")) {
          const line =
            `particle-filter "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pid-controller-")) {
          const line =
            `pid-controller "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("xor-filter-")) {
          const line =
            `xor-filter "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("smith-waterman-")) {
          const line =
            `smith-waterman "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("tf-idf-")) {
          const line =
            `tf-idf "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(7)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cosine-similarity-")) {
          const line =
            `cosine-similarity "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("gaussian-elimination-")) {
          const line =
            `gaussian-elimination "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("needleman-wunsch-")) {
          const line =
            `needleman-wunsch "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hierarchical-clustering-")) {
          const line =
            `hierarchical-clustering "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("apriori-")) {
          const line =
            `apriori "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(8)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("isolation-forest-")) {
          const line =
            `isolation-forest "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("power-iteration-")) {
          const line =
            `power-iteration "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("conjugate-gradient-")) {
          const line =
            `conjugate-gradient "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cholesky-decomposition-")) {
          const line =
            `cholesky-decomposition "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("karatsuba-multiplication-")) {
          const line =
            `karatsuba-multiplication "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("strassen-multiplication-")) {
          const line =
            `strassen-multiplication "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(24)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("gauss-seidel-")) {
          const line =
            `gauss-seidel "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("lasso-regression-")) {
          const line =
            `lasso-regression "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("qr-decomposition-")) {
          const line =
            `qr-decomposition "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("gradient-boosting-")) {
          const line =
            `gradient-boosting "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("adam-optimizer-")) {
          const line =
            `adam-optimizer "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("mutual-information-")) {
          const line =
            `mutual-information "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("pollard-rho-")) {
          const line =
            `pollard-rho "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("delaunay-triangulation-")) {
          const line =
            `delaunay-triangulation "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("baby-step-giant-step-")) {
          const line =
            `baby-step-giant-step "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("dpll-sat-solver-")) {
          const line =
            `dpll-sat-solver "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("newton-raphson-")) {
          const line =
            `newton-raphson "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("shapley-value-")) {
          const line =
            `shapley-value "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("critical-path-method-")) {
          const line =
            `critical-path-method "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("bin-packing-")) {
          const line =
            `bin-packing "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("conformal-prediction-")) {
          const line =
            `conformal-prediction "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("reciprocal-rank-fusion-")) {
          const line =
            `reciprocal-rank-fusion "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("isotonic-regression-")) {
          const line =
            `isotonic-regression "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("nash-equilibrium-")) {
          const line =
            `nash-equilibrium "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kaplan-meier-")) {
          const line =
            `kaplan-meier "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cubic-spline-")) {
          const line =
            `cubic-spline "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("halton-sequence-")) {
          const line =
            `halton-sequence "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(16)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("differential-evolution-")) {
          const line =
            `differential-evolution "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cusum-changepoint-")) {
          const line =
            `cusum-changepoint "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cohens-kappa-")) {
          const line =
            `cohens-kappa "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(13)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("benjamini-hochberg-")) {
          const line =
            `benjamini-hochberg "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(19)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("betweenness-centrality-")) {
          const line =
            `betweenness-centrality "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("gaussian-mixture-")) {
          const line =
            `gaussian-mixture "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kendall-tau-")) {
          const line =
            `kendall-tau "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("local-outlier-factor-")) {
          const line =
            `local-outlier-factor "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("tabu-search-")) {
          const line =
            `tabu-search "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("spearman-correlation-")) {
          const line =
            `spearman-correlation "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("wilcoxon-signed-rank-")) {
          const line =
            `wilcoxon-signed-rank "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("chi-squared-test-")) {
          const line =
            `chi-squared-test "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("particle-swarm-")) {
          const line =
            `particle-swarm "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(15)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("nelder-mead-")) {
          const line =
            `nelder-mead "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("spectral-clustering-")) {
          const line =
            `spectral-clustering "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("mean-shift-")) {
          const line =
            `mean-shift "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("affinity-propagation-")) {
          const line =
            `affinity-propagation "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(21)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("gaussian-process-")) {
          const line =
            `gaussian-process "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("birch-clustering-")) {
          const line =
            `birch-clustering "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(17)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("hdbscan-")) {
          const line =
            `hdbscan "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(8)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("local-linear-embedding-")) {
          const line =
            `local-linear-embedding "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(23)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("k-medoids-")) {
          const line =
            `k-medoids "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(10)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("fuzzy-c-means-")) {
          const line =
            `fuzzy-c-means "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("optics-clustering-")) {
          const line =
            `optics-clustering "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(18)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("kernel-pca-")) {
          const line =
            `kernel-pca "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(11)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("non-negative-matrix-factorization-")) {
          const line =
            `non-negative-matrix-factorization "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(34)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("latent-dirichlet-allocation-")) {
          const line =
            `latent-dirichlet-allocation "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(28)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("isomap-")) {
          const line =
            `isomap "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(7)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("diffusion-map-")) {
          const line =
            `diffusion-map "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("truncated-svd-")) {
          const line =
            `truncated-svd "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(14)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("t-sne-")) {
          const line =
            `t-sne "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(6)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("umap-")) {
          const line =
            `umap "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(5)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("self-organizing-map-")) {
          const line =
            `self-organizing-map "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("independent-component-analysis-")) {
          const line =
            `independent-component-analysis "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(31)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("linear-discriminant-analysis-")) {
          const line =
            `linear-discriminant-analysis "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(29)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("elastic-net-")) {
          const line =
            `elastic-net "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(12)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("cox-proportional-hazards-")) {
          const line =
            `cox-proportional-hazards "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("metropolis-hastings-")) {
          const line =
            `metropolis-hastings "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("multidimensional-scaling-")) {
          const line =
            `multidimensional-scaling "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(25)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind.startsWith("quantile-regression-")) {
          const line =
            `quantile-regression "${clean(str(ev.name) ?? "?", 60)}" ${kind.slice(20)} key=${str(ev.key) ?? "null"} total=${num(ev.total) ?? "null"} count=${num(ev.count) ?? "null"}`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "context-compacted" || kind === "context-retrieved") {
          const line = kind === "context-compacted"
            ? `compacted context "${clean(str(ev.name) ?? "?", 80)}" (${num(ev.messageCount) ?? "?"} messages, ${num(ev.originalChars) ?? "?"} -> ${num(ev.summaryChars) ?? "?"} chars, original retained)`
            : `retrieved compacted original (${num(ev.messageCount) ?? "?"} messages)`;
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        if (kind === "sandbox-exec" || kind === "sandbox-cap") {
          const line = kind === "sandbox-exec"
            ? `sandbox exec "${clean(str(ev.cmd) ?? "?", 80)}" exit ${num(ev.exitCode) ?? "?"} in ${num(ev.wallMs) ?? "?"}ms`
            : `sandbox cap TRIPPED (${clean(str(ev.cap) ?? "?", 40)}): ${clean(str(ev.detail) ?? "", 160)}`;
          if (kind === "sandbox-cap") { failures++; lastFailure = line; }
          if (!attach(trapId, line)) att.entries.push({ kind: "line", text: line });
          break;
        }
        att.entries.push({ kind: "line", text: `recorded an event of type "${clean(kind, 60)}" (not interpreted here)` });
        break;
      }
    }
  }

  // Steps the host answered but whose receipt never journaled
  // count as answered, named as such on their line.
  let hostAnswered = 0;
  let hostFailed = 0;
  for (const att of attempts) {
    for (const e of att.entries) {
      if (e.kind === "step" && e.outcome === "host-answered") {
        hostAnswered++;
        if (e.error) hostFailed++;
      }
    }
  }
  const unanswered = steps - answered - failedSteps - hostAnswered;

  // ---- render
  const lines: string[] = [`Timeline for run ${runId}:`];
  const workflow = str(q?.workflowPath);
  const enqueuedAt = str(q?.enqueuedAt);
  if (workflow) lines.push(`Workflow: ${clean(workflow, 200)}${enqueuedAt ? ` (submitted at ${clean(enqueuedAt, 60)})` : ""}`);
  else if (q) lines.push("Workflow: its path was not recorded on its queue entry.");
  else if (all.length) lines.push("Workflow: no queue entry survives, so its path is not recorded here.");
  if (q) {
    lines.push(
      q.durability === "async"
        ? "Durability: async — journal records batched in driver memory, flushed at the batch bound, at the end of the run, and on a clean driver exit; a driver kill may lose the unflushed tail (recovery restarts from the input, recorded answers reused)."
        : "Durability: sync (default) — journal records written as they happen and flushed at every suspension and at the end of the run; a driver kill loses no recorded step.",
    );
  }
  const continuedFrom = isEv(q?.continuedFrom) ? q.continuedFrom : null;
  if (continuedFrom && str(continuedFrom.runId)) {
    const gen = num(continuedFrom.generation);
    const carried = isEv(q?.carriedRunState) ? Object.keys(q.carriedRunState).sort() : [];
    lines.push(
      `Continued from: ${clean(str(continuedFrom.runId)!, 100)}${gen !== undefined ? ` (generation ${gen})` : ""} — fresh history${carried.length ? `, carrying its state document (${carried.slice(0, 8).map((k) => clean(k, 60)).join(", ")})` : ""}.`,
    );
  }

  if (all.length === 0) {
    lines.push(
      summary.status === "queued"
        ? "No steps yet — the run is queued and has not started."
        : "No journal survives for this run, so no steps can be shown — this rests on the queue entry alone.",
    );
  }

  let shown = 0;
  let hidden = 0;
  for (const att of attempts) {
    if (shown >= MAX_ENTRIES) { hidden += att.entries.length; continue; }
    const span =
      att.firstWall !== undefined && att.lastWall !== undefined && att.lastWall >= att.firstWall
        ? plainDuration(att.lastWall - att.firstWall)
        : undefined;
    const head =
      att.n === 0
        ? "Records before any recorded start:"
        : `Attempt ${att.n}${attempts.some((a) => a.n > att.n) ? " (earlier attempt — history, not the current outcome)" : ""}: started ${att.startedAt ? clean(att.startedAt, 60) : "at a time the journal does not record"}${att.outcome ? `, ${att.outcome}` : ", no final outcome recorded"}${span ? `; recorded span ${span}` : "; recorded span unknown (timestamps missing)"}${att.suspends ? `; paused and resumed ${att.suspends} time${att.suspends === 1 ? "" : "s"} while steps ran` : ""}`;
    lines.push(head);
    if (!att.entries.length) lines.push("  (no steps recorded)");
    for (const e of att.entries) {
      if (shown >= MAX_ENTRIES) { hidden++; continue; }
      shown++;
      if (e.kind === "line") {
        lines.push(`  - ${e.text}`);
        continue;
      }
      const dur = e.durationMs !== undefined ? ` in ${plainDuration(e.durationMs)}` : "";
      const gate = e.gateHoldMs !== undefined ? `; waited ${plainDuration(e.gateHoldMs)} for the human answer` : "";
      const virt = e.virtualMs > 0 ? `; advanced the run's clock by ${plainDuration(e.virtualMs)} (virtual wait, not real time)` : "";
      let outcome: string;
      if (e.outcome === "answered") outcome = `answered${dur || " (duration not recorded)"}`;
      else if (e.outcome === "host-answered" && e.error)
        outcome = `FAILED${dur}: ${e.error} — the host recorded the answer, but the workflow's receipt is not in the journal`;
      else if (e.outcome === "host-answered")
        outcome = `answered${dur || " (duration not recorded)"} — the host recorded the answer, but the workflow's receipt is not in the journal`;
      else if (e.outcome === "failed") outcome = `FAILED${dur}: ${e.error ?? "no error message recorded"}`;
      else outcome = "no answer recorded yet";
      lines.push(`  ${e.n}. ${plainStepType(e.type)}${e.subject} — ${outcome}${gate}${virt}`);
      for (const sub of e.sub.slice(0, 20)) lines.push(`     ${sub}`);
      if (e.sub.length > 20) lines.push(`     … ${e.sub.length - 20} more recorded notes on this step not shown`);
    }
  }
  if (hidden > 0) {
    lines.push(`… ${hidden} more recorded entr${hidden === 1 ? "y" : "ies"} not shown (timeline bounded at ${MAX_ENTRIES}); the counts below cover every recorded event.`);
  }

  if (all.length) {
    const parts = [
      `${steps} step${steps === 1 ? "" : "s"}: ${answered + hostAnswered - hostFailed} answered, ${failedSteps + hostFailed} failed, ${unanswered} with no answer recorded`,
      `${retries} retr${retries === 1 ? "y" : "ies"}`,
      `${failures} failure${failures === 1 ? "" : "s"} recorded`,
    ];
    lines.push(`In total: ${parts.join("; ")}.${lastFailure && failures ? ` Last failure: ${lastFailure}.` : ""}`);
  }
  if (progressEvents) {
    lines.push(`Note: ${progressEvents} streaming progress update${progressEvents === 1 ? "" : "s"} were recorded while steps ran; they are counted here, not listed one by one.`);
  }
  if (sawFork) {
    lines.push(`Note: parallel-branch steps live in separate journals and are not shown here; see them with: agentts profile ${runId} --state-dir ${stateDir}`);
  }
  if (backwardsClocks) {
    lines.push(`Record warning: timestamps go backwards on ${backwardsClocks} step${backwardsClocks === 1 ? "" : "s"} — those durations are shown as not recorded rather than guessed.`);
  }
  if (input.queueError) {
    lines.push(`Record warning: the queue file could not be read (${clean(input.queueError, 200)}) — this timeline rests on the journal alone and may miss queue-only facts.`);
  } else if (!q && all.length) {
    lines.push("Record warning: no queue entry survives for this run — this timeline rests on the journal alone.");
  }
  if (input.corruptJournalLines) {
    lines.push(`Record warning: ${input.corruptJournalLines} corrupt journal line${input.corruptJournalLines === 1 ? " was" : "s were"} skipped while reading (see corruption.log in the state directory) — the timeline covers the readable records only.`);
  }
  if (unrecognized > 0) {
    lines.push(`Record warning: ${unrecognized} journal entr${unrecognized === 1 ? "y was" : "ies were"} not in a recognizable shape and ${unrecognized === 1 ? "was" : "were"} ignored.`);
  }
  lines.push(`status: ${summary.status}`);
  return { status: summary.status, text: lines.join("\n"), missing: false };
}
