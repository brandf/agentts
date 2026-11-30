// breakdown — encode the feature-breakdown procedure as a workflow (BRA-210).
//
// A feature issue (e.g. BRA-167) becomes filed, estimated tasks with
// acceptance criteria and code areas. The workflow files each task in
// Linear with a link to the parent (never a bare key), links
// parent/child, updates the parent to point at them, and reports the
// task list with Linear links. It complements triage (BRA-210,
// `triage.ts`): triage ranks the backlog, breakdown turns one ranked
// item into filed work. It never closes an issue, never merges, and
// never decides acceptance — the verdict is evidence, not acceptance.
//
// The split is supplied, not invented.
//
// The workflow holds no judgment (the set design's loop rule: a loop
// holds no judgment — the lead session reads the reports and
// decides). Which tasks a feature splits into, their estimates, and
// their code areas is the launcher's judgment — the PM lead authors
// the split and passes it in `run.plannedTasks`. The workflow's job
// is the procedure: validate the parent is filed, validate the plan,
// file each task file-first, verify each filing by reading it back,
// update the parent, and report. A workflow that invented estimates
// from prose would be fabrication dressed as a procedure.
//
// What the manual breakdown does (the spec, from the PM design):
//
// 1. Read the issue + related notes. A roadmap item without a filed
//    issue is a wish — breakdown refuses to treat it as planned work
//    until it is filed (the parent read failing is the refusal).
// 2. Split into filed, estimated tasks, each with acceptance criteria
//    and a code area (the split arrives in the run input; see above).
// 3. File each task in Linear (title, description with the parent's
//    full URL + code area + acceptance, parentId, estimate, priority,
//    and a link attachment to the parent) and link parent/child.
// 4. Output the task list with Linear links; the parent issue is
//    updated to point at them (a `## Breakdown` section in the
//    parent's description, rebuilt deterministically).
// 5. File-first (Brandon, Nov 20): filing is part of the breakdown
//    iteration, not a follow-up — the task list is not delivered
//    until the issues exist. A dry-run plans the tasks and files
//    nothing.
//
// The workflow's steps (exec traps, direct adapter):
//
// 0. Validate the input purely (no side effects before the guards
//    pass): the project config, the owner, the plan (non-empty,
//    well-formed tasks, unique titles).
// 1. Read the parent issue via the Linear CLI (`get_issue`). A tool
//    error here refuses the run as a wish — the parent is not filed.
//    A cancelled or archived parent refuses likewise. The CLI output
//    is bounded in-shell (see design decision 5).
// 2. List the parent's existing children (`list_issues` with
//    `parentId`). This is the idempotency read: a planned task whose
//    title already exists as a child is already-filed, never re-filed.
// 3. Plan: classify each planned task as to-file or already-filed.
//    A dry-run reports the plan and writes nothing.
// 4. File each to-file task, one exec trap per task (each filing is
//    a visible step). A filing whose response cannot be parsed is a
//    failure, not a silent success. A failure mid-filing throws with
//    the filed-so-far list — a partial filing is NOT rolled back
//    (v0 limit); a re-run picks the filed tasks up as already-filed.
//    A create refused with Linear's free-plan issue limit does NOT
//    throw: the refused task and every remaining unfiled task fall
//    back to the goal's BACKLOG.md (see decision 7), and the run
//    continues to verify + report.
// 5. Verify: re-list the children and confirm every Linear-filed
//    task now has a child. A filing that claimed success but left no
//    child fails loudly. Tasks filed to BACKLOG.md are verified by
//    reading BACKLOG.md back, not by the children list.
// 6. Update the parent's description (rebuild the `## Breakdown`
//    section deterministically from the Linear children only) when
//    it is missing or stale; skip the update when it is already
//    current, so a re-run is a no-op — and skip it entirely when
//    the run filed no Linear children at all (there is no section
//    to write; the BACKLOG.md entry, which names the parent, is
//    the record).
// 7. Produce a breakdown report. The verdict is evidence, NOT
//    acceptance: the PM reviews the report and closes.
//
// Design decisions:
//
// 1. Two-layer run input (mechanics §3): `{ project, run,
//    launchedBy, owner }`. `project` is the shared ProjectConfig
//    plus the one field breakdown needs, `linearTeam` (the Director's
//    rule: add fields only when a later workflow needs one —
//    breakdown files, so it needs the team; triage does not file and
//    does not need it). `run` carries `breakdownId`, `issueId`,
//    `plannedTasks`, `dryRun`, `linearCli`. The workflow never reads
//    `agentts.project.json` itself. No project-specific logic lives
//    in this file: the team, the project key, and the CLI path all
//    arrive in the input.
// 2. Owner/launcher (settled, BRA-211): the workflow takes `owner`
//    in its run input — launched by the Director with owner set to
//    the PM lead; the Director never owns. The workflow never
//    assumes launcher == owner. `owner` is required: a run launched
//    without an owner did not follow the launch contract and refuses
//    before any Linear call. `launchedBy` is provenance, recorded
//    when present, never required. Cancellation is check-then-act at
//    the driver level (BRA-211: the driver checks the run's
//    cancelled flag before each slice and never drives a cancelled
//    run past the current slice) — the workflow body performs no
//    in-body cancel check, because the body does not know its own
//    run id and the driver is the check. There is no decide step in
//    this workflow (nothing here needs a human decision mid-flight);
//    had there been one, only the owner would answer it.
// 3. Linear access is the `/opt/hatch/bin/linear` CLI via exec
//    traps (`call-tool --name <tool> --arguments-json '<json>'`).
//    The CLI prints a `{"ok":...,"result":{"content":[{"text":
//    "<inner JSON>"}]}}` envelope; `parseLinearToolResult`
//    unwraps it and throws loudly on a tool error. `save_issue`
//    takes the team, the project key, the title, the description,
//    `parentId` (the parent's identifier), `estimate` (a number),
//    `priority` (a number: 1 Urgent, 2 High, 3 Medium, 4 Low —
//    `priorityNameToValue` maps the plan's names), and `links`
//    (`[{url, title}]`, append-only) for the parent link. The
//    parent link ALSO appears in the child's description prose, so
//    the link survives even if attachments are stripped.
// 4. Idempotency is the resume story: a child is matched to a
//    planned task by exact title. A re-run after a partial filing
//    files only the missing tasks and rebuilds the parent section.
//    The parent update is deterministic (strip any existing
//    `## Breakdown` section, append a fresh one), so a re-run with
//    an already-current parent writes nothing.
// 5. Trap-stdout budget: exec-trap stdout caps at ~60KB (Quality probe:
//    59,561 B passes, 64,111 B crashes). Every Linear CLI output is
//    therefore bounded in-shell (`head -c 40000` — the bound is
//    `BREAKDOWN_LINEAR_OUTPUT_CAP`): a parent issue whose JSON
//    exceeds the bound refuses loudly with the truncation message
//    instead of crashing the host (a stated bound, not a tested
//    one — a real parent issue is a few KB). No trap returns a full
//    listing, a full log, or a full suite output.
// 6. The create-response shape is assumed to mirror `get_issue`'s
//    (`{id, url, ...}` at the top level, or under an `issue` key) —
//    the parser accepts both and throws loudly on anything else.
//    The acceptance run (a real filing, driven by the lead) is the
//    proof of the real shape; the test proves it against a stub
//    that mirrors the observed `get_issue` shape.
// 7. The BACKLOG.md fallback (backlog-md fallback decision, Nov 21,
//    05:43 PST): when a create is refused with Linear's free-plan
//    issue limit, the workflow files the unfiled remainder to the
//    goal's BACKLOG.md instead of failing the run. The refusal is
//    classified by `isLinearLimitRefusal` on the refusal text — the
//    exact real message is "You've exceeded the free issue limit
//    for this workspace" (BRA-167 acceptance run), and only its
//    stable core is matched. The BACKLOG.md path arrives in the run
//    input (`run.backlogPath`, absolute); it is optional up front
//    and a limit refusal without it stays a loud failure. The entry
//    is rendered by the pure `renderBacklogEntry` (one entry per
//    breakdown run, every task in full, keyed by the heading for
//    the idempotency read) and written via exec traps in the
//    dispatch pattern — base64 chunks to a temp file, then an
//    append that preserves the file's trailing blank line — never
//    through a trap's stdout. The idempotency read scans only the
//    entry block (bounded output), and the verify reads BACKLOG.md
//    back the same way. A non-limit refusal still throws loudly
//    with the filed-so-far list and writes nothing to BACKLOG.md.
//
// Known v0 limits, carried verbatim in every report:
//
// - A partial filing is NOT rolled back — filed-so-far stays filed
//   and a re-run picks them up as already-filed; the parent update
//   is skipped when the run dies before it, and the re-run repairs
//   it. A parent issue whose JSON exceeds the 40KB trap-output
//   bound refuses loudly. The split (which tasks, estimates, code
//   areas) is supplied in the run input by the launcher — the
//   workflow files the split, it does not invent it. Cancellation
//   is enforced by the driver between slices (BRA-211
//   check-then-act), not by an in-body check. The BACKLOG.md
//   fallback writes a markdown entry, not a transaction — a crash
//   between the Linear filings and the BACKLOG.md write leaves the
//   run failed with filed-so-far, and a re-run repairs it via the
//   idempotency reads.

import { exec } from "../../src/agentts";
import { shellQuote } from "./merge";
import { splitHandoffChunks, appendChunkScript, parseWriteSummary } from "./dispatch";

/** The linear CLI binary (default; overridable in the run input so
 * tests can point at a stub). */
export const BREAKDOWN_LINEAR_CLI_DEFAULT = "/opt/hatch/bin/linear";
/** Trap-output bound for Linear CLI responses (see decision 5). */
export const BREAKDOWN_LINEAR_OUTPUT_CAP = 40000;
/** The PM lead's chat/session id (the owner this workflow is
 * launched with). Recorded for reference; the workflow takes the
 * owner from its input, never from this constant. */
export const BREAKDOWN_PM_LEAD = "eea685c3-230e-4c26-a286-b7ea60687c70";

/** ProjectConfig (mechanics §3) plus `linearTeam` — the one field
 * breakdown needs beyond §3 (see decision 1). */
export interface ProjectConfig {
  /** Linear project key, e.g. "P-BRA-2". */
  linearProject: string;
  /** Linear team filing happens under, e.g. "Brandf". */
  linearTeam: string;
  /** Absolute path of the project's repo (the live tree). */
  repo: string;
  /** Absolute path of the project's AgentTS state dir. */
  stateDir: string;
  /** Lead roster: role -> chat/session id. */
  roster: Record<string, string>;
  /** Numeric thresholds the workflow enforces. */
  thresholds: Record<string, number>;
  /** Per-run scratch dirs, supplied by the launcher. */
  workDir: string;
  resumeDir: string;
}

/** One planned task — the split, supplied by the launcher. */
export interface PlannedTask {
  title: string;
  /** Linear story points (a number; 0 only on teams that allow it). */
  estimate: number;
  /** Code area / likely files, e.g. "workflows/rubrics". */
  codeArea: string;
  /** Acceptance criteria (goes in the filed issue's description). */
  acceptance: string;
  /** Linear priority name; absent means Medium. */
  priority?: "Urgent" | "High" | "Medium" | "Low";
}

/** Per-run input for the breakdown workflow. */
export interface BreakdownRunInput {
  /** e.g. "BRA-210-ACCEPT". */
  breakdownId: string;
  /** The parent feature issue, e.g. "BRA-167". */
  issueId: string;
  /** The split, authored by the launcher (the PM lead). */
  plannedTasks: PlannedTask[];
  /** Plan the tasks but file nothing (default false). */
  dryRun?: boolean;
  /** Path to the linear CLI (default BREAKDOWN_LINEAR_CLI_DEFAULT). */
  linearCli?: string;
  /** Absolute path to the goal's BACKLOG.md — the filing location
   * for the fallback (decision 7). Optional up front: a run that
   * files to Linear fine never needs it, and a limit refusal
   * without it stays a loud failure naming the missing path. */
  backlogPath?: string;
  /** ISO date for the fallback entry's Recorded line (default:
   * today's UTC date). The gc.ts precedent (`run.now ?? new
   * Date().toISOString()`); overridable so tests are deterministic. */
  now?: string;
}

/** Input to the breakdown workflow (two layers, mechanics §3). */
export interface BreakdownInput {
  project: ProjectConfig;
  run: BreakdownRunInput;
  /** Provenance: the session that submitted the run. */
  launchedBy?: string;
  /** The session that executes and drives the run (a lead). Required. */
  owner?: string;
}

/** A Linear issue as the workflow reads it. */
export interface LinearIssue {
  id: string;
  uuid: string;
  title: string;
  description: string;
  url: string;
  status: string;
  statusType: string;
  archivedAt: string | null;
  canceledAt: string | null;
}

/** One existing child of the parent (from list_issues). */
export interface ChildRef {
  id: string;
  uuid: string;
  title: string;
  url: string;
}

/** One task in the report — filed this run, or already filed. */
export interface FiledTask {
  issueId: string;
  url: string;
  title: string;
  estimate: number;
  codeArea: string;
  acceptance: string;
  status: "filed" | "already-filed";
}

/** The breakdown report — the workflow's output, for the PM's review. */
export interface BreakdownReport {
  breakdownId: string;
  issueId: string;
  parentTitle: string;
  parentUrl: string;
  /** "broken-down" means the tasks are filed (or already were) and
   * the parent points at them. It is NOT acceptance: the PM reviews
   * this report and closes. "dry-run" means the plan is clean and
   * nothing was filed. "failed" means the breakdown did not happen. */
  verdict: string;
  dryRun: boolean;
  /** The input plan, echoed. */
  planned: PlannedTask[];
  /** Tasks filed by this run. */
  filed: FiledTask[];
  /** Tasks that already existed as children (matched by exact title). */
  alreadyFiled: FiledTask[];
  /** Tasks filed to BACKLOG.md by the fallback (decision 7) — this
   * run, or found already filed there on a re-run. Each entry's
   * `issueId` is "" (no Linear issue exists) and its `url` is the
   * BACKLOG.md path (the filing location). Empty when Linear took
   * every task. */
  filedToBacklog: FiledTask[];
  /** Whether the parent's description was updated this run. */
  parentUpdated: boolean;
  /** The known v0 limits, carried verbatim in every report. */
  knownLimit: string;
  /** Every discrepancy, named with its counts. Empty when broken down. */
  notes: string[];
}

export const BREAKDOWN_KNOWN_LIMIT =
  "v0 limit: a partial filing is NOT rolled back - filed-so-far stays filed and a re-run picks them up as already-filed; the parent update is skipped when the run dies before it, and the re-run repairs it; a parent issue whose JSON exceeds the 40KB trap-output bound refuses loudly; the split (which tasks, estimates, code areas) is supplied in the run input by the launcher - the workflow files the split, it does not invent it; cancellation is enforced by the driver between slices (BRA-211 check-then-act), not by an in-body check; the create-response shape is assumed to mirror get_issue's ({id, url, ...} at top level or under `issue`) - the acceptance run is the proof; the BACKLOG.md fallback writes a markdown entry, not a transaction - a crash between the Linear filings and the BACKLOG.md write leaves the run failed with filed-so-far, and a re-run repairs it via the idempotency reads.";

/** Map a priority name to Linear's numeric priority. Pure. */
export function priorityNameToValue(name: string | undefined): number {
  if (name === undefined) return 3;
  if (name === "Urgent") return 1;
  if (name === "High") return 2;
  if (name === "Medium") return 3;
  if (name === "Low") return 4;
  throw new Error("breakdown: unknown priority name: " + JSON.stringify(name));
}

/** Unwrap the linear CLI's envelope and return the inner text.
 * Pure — unit-tested directly. Throws loudly on a malformed
 * envelope; a tool-level error (isError) throws with the
 * "breakdown: linear tool error:" prefix, which the workflow body
 * converts to a refusal only for the parent read. */
export function parseLinearToolResult(text: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error("breakdown: linear CLI output is not valid JSON: " + (e as Error).message);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("breakdown: linear CLI output is not a JSON object");
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.ok === false) {
    throw new Error("breakdown: linear CLI reported failure: " + JSON.stringify(obj).slice(0, 200));
  }
  const result = obj.result as Record<string, unknown> | undefined;
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    throw new Error("breakdown: linear CLI output has no result object");
  }
  const content = result.content as unknown[];
  if (!Array.isArray(content) || content.length === 0) {
    throw new Error("breakdown: linear CLI output has no content");
  }
  const first = content[0] as Record<string, unknown>;
  if (typeof first !== "object" || first === null || typeof first.text !== "string") {
    throw new Error("breakdown: linear CLI output content has no text");
  }
  if (result.isError === true) {
    throw new Error("breakdown: linear tool error: " + first.text.slice(0, 200));
  }
  return first.text;
}

/** Parse one Linear issue from the inner JSON of a get_issue or
 * save_issue response. Accepts the issue at the top level or under
 * an `issue` key (the create-response shape is assumed to mirror
 * get_issue's — see decision 6). Pure — unit-tested directly.
 * Requires `id` and `url`; everything else defaults when absent. */
export function parseLinearIssue(text: string): LinearIssue {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error("breakdown: linear issue is not valid JSON: " + (e as Error).message);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("breakdown: linear issue is not a JSON object");
  }
  let obj = parsed as Record<string, unknown>;
  if (typeof obj.issue === "object" && obj.issue !== null && !Array.isArray(obj.issue)) {
    obj = obj.issue as Record<string, unknown>;
  }
  if (typeof obj.id !== "string" || obj.id === "") {
    throw new Error("breakdown: linear issue has no id string");
  }
  if (typeof obj.url !== "string" || obj.url === "") {
    throw new Error("breakdown: linear issue has no url string");
  }
  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  const nullableStr = (v: unknown): string | null =>
    v === null || v === undefined ? null : typeof v === "string" ? v : null;
  return {
    id: obj.id as string,
    uuid: str(obj.uuid),
    title: str(obj.title),
    description: str(obj.description),
    url: obj.url as string,
    status: str(obj.status),
    statusType: str(obj.statusType),
    archivedAt: nullableStr(obj.archivedAt),
    canceledAt: nullableStr(obj.canceledAt),
  };
}

/** Parse a list_issues inner JSON (`{issues: [...]}`) into child
 * refs. Pure — unit-tested directly. Requires `id`, `title`, and
 * `url` per child (the title is the dedup key; a child without one
 * cannot be matched, so the list is malformed). */
export function parseChildList(text: string): ChildRef[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error("breakdown: children list is not valid JSON: " + (e as Error).message);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("breakdown: children list is not a JSON object");
  }
  const issues = (parsed as Record<string, unknown>).issues;
  if (!Array.isArray(issues)) {
    throw new Error("breakdown: children list has no issues array");
  }
  const out: ChildRef[] = [];
  for (const entry of issues as unknown[]) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error("breakdown: children list entry is not a JSON object");
    }
    const e = entry as Record<string, unknown>;
    if (typeof e.id !== "string" || e.id === "") {
      throw new Error("breakdown: children list entry has no id string");
    }
    if (typeof e.title !== "string" || e.title === "") {
      throw new Error("breakdown: children list entry has no title string");
    }
    if (typeof e.url !== "string" || e.url === "") {
      throw new Error("breakdown: children list entry has no url string");
    }
    out.push({
      id: e.id as string,
      uuid: typeof e.uuid === "string" ? e.uuid : "",
      title: e.title as string,
      url: e.url as string,
    });
  }
  return out;
}

/** Validate the whole input purely, before any trap runs. Throws
 * loudly with the exact refusal reason. A missing owner refuses:
 * the launch contract is Director-launches with owner set to the
 * PM lead, and a run without an owner did not follow it. */
export function validateBreakdownInput(input: BreakdownInput): void {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("breakdown: input is not a JSON object");
  }
  const project = (input as unknown as Record<string, unknown>).project as Record<string, unknown> | undefined;
  if (typeof project !== "object" || project === null || Array.isArray(project)) {
    throw new Error("breakdown: input has no project object");
  }
  if (typeof project.linearProject !== "string" || project.linearProject === "") {
    throw new Error("breakdown: project.linearProject is empty");
  }
  if (typeof project.linearTeam !== "string" || project.linearTeam === "") {
    throw new Error("breakdown: project.linearTeam is empty");
  }
  if (typeof project.workDir !== "string" || project.workDir === "") {
    throw new Error("breakdown: project.workDir is empty");
  }
  if (typeof input.owner !== "string" || input.owner === "") {
    throw new Error("breakdown: no owner in run input — the Director launches with owner set to the PM lead");
  }
  const run = (input as unknown as Record<string, unknown>).run as Record<string, unknown> | undefined;
  if (typeof run !== "object" || run === null || Array.isArray(run)) {
    throw new Error("breakdown: input has no run object");
  }
  if (typeof run.breakdownId !== "string" || run.breakdownId === "") {
    throw new Error("breakdown: run.breakdownId is empty");
  }
  if (typeof run.issueId !== "string" || run.issueId === "") {
    throw new Error("breakdown: run.issueId is empty");
  }
  if (/\s/.test(run.issueId as string)) {
    throw new Error("breakdown: run.issueId has whitespace: " + JSON.stringify(run.issueId));
  }
  if (run.backlogPath !== undefined && (typeof run.backlogPath !== "string" || run.backlogPath === "")) {
    throw new Error("breakdown: run.backlogPath must be a non-empty string when present");
  }
  if (run.now !== undefined && typeof run.now !== "string") {
    throw new Error("breakdown: run.now must be a string when present");
  }
  const tasks = run.plannedTasks as unknown;
  if (!Array.isArray(tasks) || tasks.length === 0) {
    throw new Error("breakdown: run.plannedTasks is empty — a breakdown with no tasks files nothing");
  }
  const titles = new Set<string>();
  for (const t of tasks as unknown[]) {
    if (typeof t !== "object" || t === null || Array.isArray(t)) {
      throw new Error("breakdown: planned task is not a JSON object");
    }
    const task = t as Record<string, unknown>;
    if (typeof task.title !== "string" || task.title === "") {
      throw new Error("breakdown: planned task has no title string");
    }
    if (titles.has(task.title as string)) {
      throw new Error("breakdown: duplicate task title in the plan: " + JSON.stringify(task.title));
    }
    titles.add(task.title as string);
    if (typeof task.estimate !== "number" || !Number.isInteger(task.estimate) || task.estimate < 0) {
      throw new Error(
        "breakdown: planned task " + JSON.stringify(task.title) + " has no non-negative integer estimate",
      );
    }
    if (typeof task.codeArea !== "string" || task.codeArea === "") {
      throw new Error("breakdown: planned task " + JSON.stringify(task.title) + " has no codeArea string");
    }
    if (typeof task.acceptance !== "string" || task.acceptance === "") {
      throw new Error("breakdown: planned task " + JSON.stringify(task.title) + " has no acceptance string");
    }
    // Validates the priority name (throws on an unknown one).
    priorityNameToValue(task.priority as string | undefined);
  }
}

/** Build the description for a filed child: the parent's full URL
 * (never a bare key), the code area, and the acceptance criteria.
 * Pure — unit-tested directly. */
export function buildChildDescription(task: PlannedTask, parentUrl: string, parentTitle: string): string {
  return (
    "Parent: " +
    parentUrl +
    (parentTitle !== "" ? " (" + parentTitle + ")" : "") +
    "\n\nCode area: " +
    task.codeArea +
    "\n\nAcceptance:\n" +
    task.acceptance +
    "\n"
  );
}

/** The stable core of Linear's free-plan limit refusal — the exact
 * message the real CLI returned on the BRA-167 acceptance run:
 * "You've exceeded the free issue limit for this workspace. Please
 * upgrade or contact sales@linear.app for a free trial."
 * (bd-driver.log line 52). Pure. */
export const LINEAR_LIMIT_REFUSAL_CORE = "exceeded the free issue limit";

/** A filing refusal is a LIMIT refusal iff its text contains the
 * stable core above — the upgrade/trial tail may vary and is not
 * part of the match. Pure — unit-tested directly. */
export function isLinearLimitRefusal(message: string): boolean {
  return typeof message === "string" && message.includes(LINEAR_LIMIT_REFUSAL_CORE);
}

/** Reduce a limit refusal to the sentence carrying the core, for
 * the BACKLOG.md entry's Source line ("the limit message,
 * truncated to its stable core"). The refusal text is the tool
 * error's inner JSON (`{"error":...,"message":"...","status":...}`),
 * so parse it and take the first sentence of its message; a
 * non-JSON refusal falls back to the raw text, sliced to 200
 * characters (the file's truncation convention). Pure. */
export function limitRefusalSummary(message: string): string {
  const prefix = "breakdown: linear tool error: ";
  const inner = message.startsWith(prefix) ? message.slice(prefix.length) : message;
  try {
    const obj = JSON.parse(inner) as Record<string, unknown>;
    if (typeof obj.message === "string") {
      const first = obj.message.split(". ")[0];
      return first.endsWith(".") ? first : first + ".";
    }
  } catch {
    // Not JSON — fall through to the raw text.
  }
  return inner.slice(0, 200);
}

/** The heading of one fallback entry in BACKLOG.md. The entry is
 * keyed by (parent issueId, breakdownId) — the idempotency read
 * finds it by this exact heading. Pure. */
export function backlogEntryHeading(issueId: string, breakdownId: string): string {
  return "## Filed here (fallback): " + issueId + " breakdown — " + breakdownId;
}

/** Render one fallback BACKLOG.md entry for the given tasks, in the
 * same complete form as the hand-filed entries (every task in full:
 * title, estimate, code area, acceptance, priority; parent +
 * source + filing location). Pure and deterministic given its
 * inputs: the Recorded line is supplied by the caller (the body
 * passes the run date), never generated here. One physical line
 * per task, so the idempotency matcher can read the titles back. */
export function renderBacklogEntry(args: {
  breakdownId: string;
  issueId: string;
  parentTitle: string;
  parentUrl: string;
  recorded: string;
  refusal: string;
  backlogPath: string;
  tasks: PlannedTask[];
}): string {
  const lines: string[] = [];
  lines.push(backlogEntryHeading(args.issueId, args.breakdownId));
  lines.push("");
  lines.push("- **Recorded:** " + args.recorded);
  lines.push(
    "- **Source:** the breakdown workflow (BACKLOG.md fallback — Linear's free-plan issue limit): parent " +
      args.issueId +
      (args.parentTitle !== "" ? " (" + args.parentTitle + ")" : "") +
      ", breakdown " +
      args.breakdownId +
      "; Linear refused the create with \"" +
      args.refusal +
      "\".",
  );
  lines.push(
    "- **What — the " +
      args.tasks.length +
      " task" +
      (args.tasks.length === 1 ? "" : "s") +
      ", in full (parent " +
      args.issueId +
      "):**",
  );
  args.tasks.forEach((t, i) => {
    lines.push(
      "  " +
        (i + 1) +
        ". **" +
        t.title +
        "** — est " +
        t.estimate +
        ", code area `" +
        t.codeArea +
        "`, priority " +
        (t.priority ?? "Medium") +
        ". Acceptance: " +
        t.acceptance,
    );
  });
  lines.push("- **Parent:** " + args.issueId + " (" + args.parentUrl + ")");
  lines.push("- **Filing location:** " + args.backlogPath);
  lines.push("- **Related:** " + args.issueId + ".");
  return lines.join("\n") + "\n";
}

/** Find the task titles recorded under the fallback entries for
 * (issueId, breakdownId) in a BACKLOG.md text. Pure: scans every
 * block headed by the exact heading (a changed-plan re-run may
 * have appended a second entry under the same heading — the
 * titles union), takes lines through the next `## ` heading (or
 * EOF), and extracts the bold titles from the numbered task
 * lines. Returns [] when no such entry exists — the BRA-167
 * hand-filed entry carries a different heading, so it never
 * matches. Titles are matched by exact string, as with Linear
 * children; a title containing markdown bold markers would
 * misparse (same class of edge as a title containing a newline,
 * which already breaks the parent-section rendering). */
export function findBacklogEntryTitles(text: string, issueId: string, breakdownId: string): string[] {
  const heading = backlogEntryHeading(issueId, breakdownId);
  const titles: string[] = [];
  const lines = text.split("\n");
  let inBlock = false;
  for (const line of lines) {
    if (line.trim() === heading) {
      inBlock = true;
      continue;
    }
    if (inBlock && /^## /.test(line)) {
      inBlock = false;
      continue;
    }
    if (!inBlock) continue;
    const m = /^\s*\d+\. \*\*(.+?)\*\* — est \d+/.exec(line);
    if (m) titles.push(m[1]);
  }
  return titles;
}

/** The BACKLOG.md read script: print only the fallback entry
 * block(s) for (issueId, breakdownId) — never the whole file, so
 * the trap output stays bounded by the entry size. A missing file
 * is no entry (exit 0, empty output). Pure — the script's shape
 * is unit-tested. */
export function backlogEntryReadScript(backlogPath: string, issueId: string, breakdownId: string): string {
  const heading = backlogEntryHeading(issueId, breakdownId);
  return [
    "if [ ! -f " + shellQuote(backlogPath) + " ]; then exit 0; fi",
    "awk -v h=" + shellQuote(heading) + " '",
    "  $0 == h { f = 1 }",
    "  f && /^## / && $0 != h { exit }",
    "  f { print }",
    "' " + shellQuote(backlogPath),
  ].join("\n");
}

/** The script for one chunk of the entry write: append one base64
 * chunk (decoded) to the temp entry file, in the dispatch pattern
 * (`splitHandoffChunks` + `appendChunkScript`). The first chunk
 * truncates the temp file; later chunks append. Pure. */
export function backlogEntryChunkScript(chunkB64: string, index: number, tmpPath: string): string {
  const truncate = index === 0 ? ": > " + shellQuote(tmpPath) + "\n" : "";
  return truncate + appendChunkScript(chunkB64, index, tmpPath);
}

/** The append script: append the temp entry file onto BACKLOG.md
 * (creating it when missing), ensuring exactly one blank line
 * separates the new entry from the existing tail, then print one
 * `WROTE <bytes> <path>` line (the dispatch summary format,
 * parsed by `parseWriteSummary`). Exit codes: 0 = appended;
 * 1 = the append failed. Pure — the script's shape is
 * unit-tested. */
export function backlogAppendScript(entryPath: string, backlogPath: string): string {
  return [
    "if [ -s " + shellQuote(backlogPath) + " ]; then",
    "  last2=$(tail -c 2 " + shellQuote(backlogPath) + " | od -An -tx1 | tr -d ' \\n')",
    "  case \"$last2\" in",
    "    0a0a) ;;",
    "    *0a) printf '\\n' >> " + shellQuote(backlogPath) + " ;;",
    "    *) printf '\\n\\n' >> " + shellQuote(backlogPath) + " ;;",
    "  esac",
    "fi",
    "cat " + shellQuote(entryPath) + " >> " + shellQuote(backlogPath) + " || exit 1",
    "bytes=$(wc -c < " + shellQuote(backlogPath) + ")",
    "printf 'WROTE %s %s\\n' \"$bytes\" " + shellQuote(backlogPath),
  ].join("\n");
}

/** The breakdown plan: which planned tasks to file, and which
 * already exist as children (matched by exact title). Pure —
 * unit-tested directly. */
export interface BreakdownPlan {
  toFile: PlannedTask[];
  alreadyFiled: FiledTask[];
}
export function buildBreakdownPlan(planned: PlannedTask[], existing: ChildRef[]): BreakdownPlan {
  const toFile: PlannedTask[] = [];
  const alreadyFiled: FiledTask[] = [];
  for (const t of planned) {
    const match = existing.find((c) => c.title === t.title);
    if (match) {
      alreadyFiled.push({
        issueId: match.id,
        url: match.url,
        title: t.title,
        estimate: t.estimate,
        codeArea: t.codeArea,
        acceptance: t.acceptance,
        status: "already-filed",
      });
    } else {
      toFile.push(t);
    }
  }
  return { toFile, alreadyFiled };
}

/** Order the filed + already-filed tasks in PLAN order for the
 * parent's `## Breakdown` section. Pure — unit-tested directly.
 * Filed-first order would render a different section on a re-run
 * (the filed list is empty then, every task already-filed), so the
 * re-run would "update" the parent every time; plan order is the
 * same on every run, which is what makes the section deterministic. */
export function orderChildrenByPlan(
  planned: PlannedTask[],
  filed: FiledTask[],
  alreadyFiled: FiledTask[],
): FiledTask[] {
  const byTitle = new Map<string, FiledTask>();
  for (const f of [...filed, ...alreadyFiled]) byTitle.set(f.title, f);
  return planned.map((t) => byTitle.get(t.title) as FiledTask);
}

export function escapeLinkText(s: string): string {
  return s.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
}

/** Render the `## Breakdown` section for the given children. Pure. */
export function renderBreakdownSection(children: FiledTask[]): string {
  const lines = children.map(
    (c) =>
      "- [" +
      escapeLinkText(c.title) +
      "](" +
      c.url +
      ") — estimate " +
      c.estimate +
      ", " +
      c.codeArea,
  );
  return "## Breakdown\n\n" + lines.join("\n") + "\n";
}

/** Strip any existing `## Breakdown` section from a description.
 * Pure — the section is found by its heading line and removed
 * through the next `## ` heading (or the end of the text). */
export function stripBreakdownSection(text: string): string {
  const lines = text.split("\n");
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === "## Breakdown") {
      start = i;
      break;
    }
  }
  if (start === -1) return text;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^## /.test(lines[i])) {
      end = i;
      break;
    }
  }
  const kept = [...lines.slice(0, start), ...lines.slice(end)];
  while (kept.length > 0 && kept[kept.length - 1].trim() === "") kept.pop();
  return kept.join("\n");
}

/** Rebuild the parent's description with a fresh `## Breakdown`
 * section listing every child. The section is always rebuilt from
 * the current children and always appended at the end, so the
 * result is deterministic: a re-run with an already-current parent
 * returns `changed: false` and writes nothing. Pure — unit-tested
 * directly. */
export function buildParentDescription(
  current: string,
  children: FiledTask[],
): { description: string; changed: boolean } {
  const stripped = stripBreakdownSection(current);
  const section = renderBreakdownSection(children);
  const description = (stripped === "" ? "" : stripped + "\n\n") + section;
  return { description, changed: description !== current };
}

/** The get_issue script: run the CLI, write the raw envelope to a
 * file, and return at most BREAKDOWN_LINEAR_OUTPUT_CAP bytes — the
 * trap-output bound (see decision 5). The exit code is the CLI's:
 * a failed CLI throws in the body before any parse. Pure — the
 * script's shape is unit-tested. */
export function linearGetIssueScript(linearCli: string, issueId: string, outFile: string): string {
  return [
    shellQuote(linearCli) +
      " call-tool --name get_issue --arguments-json " +
      shellQuote(JSON.stringify({ id: issueId })) +
      " > " +
      shellQuote(outFile) +
      " 2> " +
      shellQuote(outFile + ".err") +
      "; rc=$?",
    "head -c " + BREAKDOWN_LINEAR_OUTPUT_CAP + " " + shellQuote(outFile) + " 2>/dev/null || true",
    "exit $rc",
  ].join("\n");
}

/** The list-children script: `list_issues` with `parentId`, bounded
 * the same way. Pure — the script's shape is unit-tested. */
export function linearListChildrenScript(linearCli: string, parentId: string, outFile: string): string {
  return [
    shellQuote(linearCli) +
      " call-tool --name list_issues --arguments-json " +
      shellQuote(JSON.stringify({ parentId, limit: 200 })) +
      " > " +
      shellQuote(outFile) +
      " 2> " +
      shellQuote(outFile + ".err") +
      "; rc=$?",
    "head -c " + BREAKDOWN_LINEAR_OUTPUT_CAP + " " + shellQuote(outFile) + " 2>/dev/null || true",
    "exit $rc",
  ].join("\n");
}

/** The save_issue script (create when `args` has no `id`, update
 * when it does): run the CLI with the args JSON, bounded the same
 * way. Pure — the script's shape is unit-tested. */
export function linearSaveIssueScript(
  linearCli: string,
  args: Record<string, unknown>,
  outFile: string,
): string {
  return [
    shellQuote(linearCli) +
      " call-tool --name save_issue --arguments-json " +
      shellQuote(JSON.stringify(args)) +
      " > " +
      shellQuote(outFile) +
      " 2> " +
      shellQuote(outFile + ".err") +
      "; rc=$?",
    "head -c " + BREAKDOWN_LINEAR_OUTPUT_CAP + " " + shellQuote(outFile) + " 2>/dev/null || true",
    "exit $rc",
  ].join("\n");
}

/** Assemble the report and its verdict from the step results. Pure —
 * unit-tested directly. The verdict is "broken-down" only when every
 * planned task is filed or already filed and the parent points at
 * them; "dry-run" when the plan is clean and nothing was filed;
 * "failed" otherwise. Every failure is named in notes. */
export function buildBreakdownReport(args: {
  breakdownId: string;
  issueId: string;
  parentTitle: string;
  parentUrl: string;
  verdict: "broken-down" | "dry-run" | "failed";
  dryRun: boolean;
  planned: PlannedTask[];
  filed: FiledTask[];
  alreadyFiled: FiledTask[];
  filedToBacklog?: FiledTask[];
  parentUpdated: boolean;
  extraNotes?: string[];
}): BreakdownReport {
  const notes: string[] = [...(args.extraNotes ?? [])];
  return {
    breakdownId: args.breakdownId,
    issueId: args.issueId,
    parentTitle: args.parentTitle,
    parentUrl: args.parentUrl,
    verdict: args.verdict,
    dryRun: args.dryRun,
    planned: args.planned,
    filed: args.filed,
    alreadyFiled: args.alreadyFiled,
    filedToBacklog: args.filedToBacklog ?? [],
    parentUpdated: args.parentUpdated,
    knownLimit: BREAKDOWN_KNOWN_LIMIT,
    notes,
  };
}

export default function breakdownIssue(input: BreakdownInput): BreakdownReport {
  // 0. Pure validation first — no side effects before the guards pass.
  validateBreakdownInput(input);
  const project = input.project;
  const run = input.run;
  const linearCli = run.linearCli ?? BREAKDOWN_LINEAR_CLI_DEFAULT;
  const dryRun = run.dryRun ?? false;
  const workDir = project.workDir;
  const mk = exec({ cmd: "mkdir", args: ["-p", workDir] });
  if (mk.exitCode !== 0) {
    throw new Error("breakdown: cannot create workDir " + workDir + " (rc " + mk.exitCode + ")");
  }
  const refused = (extraNotes: string[]): BreakdownReport =>
    buildBreakdownReport({
      breakdownId: run.breakdownId,
      issueId: run.issueId,
      parentTitle: "",
      parentUrl: "",
      verdict: "failed",
      dryRun,
      planned: run.plannedTasks,
      filed: [],
      alreadyFiled: [],
      parentUpdated: false,
      extraNotes,
    });

  // 1. Read the parent issue. A tool error here is the wish refusal:
  // the parent is not filed, so there is nothing to break down.
  const getOut = workDir + "/parent.json";
  const get = exec({
    cmd: "/bin/sh",
    args: ["-c", linearGetIssueScript(linearCli, run.issueId, getOut)],
  });
  if (get.exitCode !== 0) {
    throw new Error(
      "breakdown: linear CLI failed reading the parent issue " +
        run.issueId +
        " (rc " +
        get.exitCode +
        "): " +
        ((get.stderr ?? "") + (get.stdout ?? "")).slice(0, 200),
    );
  }
  let parent: LinearIssue;
  try {
    parent = parseLinearIssue(parseLinearToolResult(get.stdout));
  } catch (e) {
    const msg = (e as Error).message;
    if (msg.startsWith("breakdown: linear tool error:")) {
      return refused(["parent issue not found: " + run.issueId + " — " + msg]);
    }
    throw new Error("breakdown: parent issue output is malformed: " + msg);
  }
  if (parent.canceledAt !== null) {
    return refused(["parent issue is cancelled: " + run.issueId]);
  }
  if (parent.archivedAt !== null) {
    return refused(["parent issue is archived: " + run.issueId]);
  }

  // 2. List the parent's existing children — the idempotency read.
  const listOut = workDir + "/children.json";
  const list = exec({
    cmd: "/bin/sh",
    args: ["-c", linearListChildrenScript(linearCli, parent.id, listOut)],
  });
  if (list.exitCode !== 0) {
    throw new Error(
      "breakdown: linear CLI failed listing children of " +
        run.issueId +
        " (rc " +
        list.exitCode +
        "): " +
        ((list.stderr ?? "") + (list.stdout ?? "")).slice(0, 200),
    );
  }
  let existing: ChildRef[];
  try {
    existing = parseChildList(parseLinearToolResult(list.stdout));
  } catch (e) {
    throw new Error("breakdown: children list output is malformed: " + (e as Error).message);
  }

  // 3. Plan: which tasks to file, which already exist.
  const plan = buildBreakdownPlan(run.plannedTasks, existing);

  // 4. Dry-run: the plan is clean; report it, file nothing.
  if (dryRun) {
    return buildBreakdownReport({
      breakdownId: run.breakdownId,
      issueId: run.issueId,
      parentTitle: parent.title,
      parentUrl: parent.url,
      verdict: "dry-run",
      dryRun: true,
      planned: run.plannedTasks,
      filed: [],
      alreadyFiled: plan.alreadyFiled,
      parentUpdated: false,
    });
  }

  // 5. File each to-file task, one exec trap per task. A failure
  // mid-filing throws with the filed-so-far list — a partial filing
  // is NOT rolled back (v0 limit); a re-run picks the filed tasks
  // up as already-filed. EXCEPT a create refused with Linear's
  // free-plan issue limit (decision 7): the loop stops there and
  // the refused task + every remaining unfiled task fall back to
  // BACKLOG.md below, instead of throwing.
  const filed: FiledTask[] = [];
  let filedToBacklog: FiledTask[] = [];
  let fallbackNote: string | null = null;
  let limitRefusal: { index: number; message: string } | null = null;
  for (let i = 0; i < plan.toFile.length; i++) {
    const task = plan.toFile[i];
    const args: Record<string, unknown> = {
      team: project.linearTeam,
      project: project.linearProject,
      title: task.title,
      description: buildChildDescription(task, parent.url, parent.title),
      parentId: parent.id,
      estimate: task.estimate,
      priority: priorityNameToValue(task.priority),
      links: [{ url: parent.url, title: "Parent: " + parent.title }],
    };
    const outFile = workDir + "/filed-" + filed.length + ".json";
    const r = exec({
      cmd: "/bin/sh",
      args: ["-c", linearSaveIssueScript(linearCli, args, outFile)],
    });
    if (r.exitCode !== 0) {
      throw new Error(
        "breakdown: filing failed after " +
          filed.length +
          " tasks (filed: " +
          filed.map((f) => f.issueId).join(", ") +
          ") — partial filing, NOT rolled back (rc " +
          r.exitCode +
          "): " +
          ((r.stderr ?? "") + (r.stdout ?? "")).slice(0, 200),
      );
    }
    let toolResult: string;
    try {
      toolResult = parseLinearToolResult(r.stdout);
    } catch (e) {
      const msg = (e as Error).message;
      if (msg.startsWith("breakdown: linear tool error:")) {
        if (isLinearLimitRefusal(msg)) {
          // The limit refusal (decision 7): stop filing to Linear.
          // The refused task + the rest fall back to BACKLOG.md
          // below; the already-filed tasks stay filed.
          limitRefusal = { index: i, message: msg };
          break;
        }
        // The tool refused the filing (exit 0, isError envelope) —
        // that is a filing failure, not a malformed response.
        throw new Error(
          "breakdown: filing failed after " +
            filed.length +
            " tasks (filed: " +
            filed.map((f) => f.issueId).join(", ") +
            ") — partial filing, NOT rolled back: " +
            msg,
        );
      }
      throw new Error(
        "breakdown: filing response for " +
          JSON.stringify(task.title) +
          " is malformed after " +
          filed.length +
          " tasks (filed: " +
          filed.map((f) => f.issueId).join(", ") +
          ") — partial filing, NOT rolled back: " +
          msg,
      );
    }
    let created: LinearIssue;
    try {
      created = parseLinearIssue(toolResult);
    } catch (e) {
      throw new Error(
        "breakdown: filing response for " +
          JSON.stringify(task.title) +
          " is malformed after " +
          filed.length +
          " tasks (filed: " +
          filed.map((f) => f.issueId).join(", ") +
          ") — partial filing, NOT rolled back: " +
          (e as Error).message,
      );
    }
    filed.push({
      issueId: created.id,
      url: created.url,
      title: task.title,
      estimate: task.estimate,
      codeArea: task.codeArea,
      acceptance: task.acceptance,
      status: "filed",
    });
  }

  // 5b. The limit fallback (decision 7): the refused task + every
  // remaining unfiled task go to BACKLOG.md. The tasks already
  // filed in Linear stay filed. A limit refusal with no backlogPath
  // stays a loud failure naming the missing path.
  if (limitRefusal !== null) {
    const remaining = plan.toFile.slice(limitRefusal.index);
    if (typeof run.backlogPath !== "string" || run.backlogPath === "") {
      throw new Error(
        "breakdown: Linear refused the filing with the free-issue limit after " +
          filed.length +
          " tasks (filed: " +
          filed.map((f) => f.issueId).join(", ") +
          ") — no backlogPath in the run input, so there is nowhere to fall back to — partial filing, NOT rolled back: " +
          limitRefusal.message,
      );
    }
    const backlogPath = run.backlogPath;
    // Idempotency read: which of the remaining tasks are already in
    // BACKLOG.md under this breakdown's entry?
    const scan = exec({
      cmd: "/bin/sh",
      args: ["-c", backlogEntryReadScript(backlogPath, run.issueId, run.breakdownId)],
    });
    if (scan.exitCode !== 0) {
      throw new Error(
        "breakdown: BACKLOG.md scan failed (rc " +
          scan.exitCode +
          ") — the filing may have happened (filed: " +
          filed.map((f) => f.issueId).join(", ") +
          "): " +
          ((scan.stderr ?? "") + (scan.stdout ?? "")).slice(0, 200),
      );
    }
    const alreadyTitles = findBacklogEntryTitles(scan.stdout, run.issueId, run.breakdownId);
    const toBacklog = remaining.filter((t) => !alreadyTitles.includes(t.title));
    const alreadyBacklog: FiledTask[] = remaining
      .filter((t) => alreadyTitles.includes(t.title))
      .map((t) => ({
        issueId: "",
        url: backlogPath,
        title: t.title,
        estimate: t.estimate,
        codeArea: t.codeArea,
        acceptance: t.acceptance,
        status: "already-filed" as const,
      }));
    filedToBacklog = [...alreadyBacklog];
    if (toBacklog.length > 0) {
      const recorded =
        (run.now ?? new Date().toISOString()).slice(0, 10) +
        ", by the breakdown workflow (BACKLOG.md fallback — Linear's free-plan issue limit)";
      const entry = renderBacklogEntry({
        breakdownId: run.breakdownId,
        issueId: run.issueId,
        parentTitle: parent.title,
        parentUrl: parent.url,
        recorded,
        refusal: limitRefusalSummary(limitRefusal.message),
        backlogPath,
        tasks: toBacklog,
      });
      const entryPath = workDir + "/backlog-entry.md";
      const chunks = splitHandoffChunks(entry);
      for (let ci = 0; ci < chunks.length; ci++) {
        const w = exec({
          cmd: "/bin/sh",
          args: ["-c", backlogEntryChunkScript(chunks[ci], ci, entryPath)],
        });
        if (w.exitCode !== 0) {
          throw new Error(
            "breakdown: writing the BACKLOG.md entry failed at chunk " +
              ci +
              " (rc " +
              w.exitCode +
              ") — the filing may have happened (filed: " +
              filed.map((f) => f.issueId).join(", ") +
              ")",
          );
        }
      }
      const app = exec({
        cmd: "/bin/sh",
        args: ["-c", backlogAppendScript(entryPath, backlogPath)],
      });
      if (app.exitCode !== 0) {
        throw new Error(
          "breakdown: appending the BACKLOG.md entry failed (rc " +
            app.exitCode +
            ") — the filing may have happened (filed: " +
            filed.map((f) => f.issueId).join(", ") +
            "): " +
            ((app.stderr ?? "") + (app.stdout ?? "")).slice(0, 200),
        );
      }
      let appended: { bytes: number; path: string };
      try {
        appended = parseWriteSummary(app.stdout);
      } catch (e) {
        throw new Error("breakdown: BACKLOG.md append summary is malformed: " + (e as Error).message);
      }
      if (appended.path !== backlogPath) {
        throw new Error(
          "breakdown: BACKLOG.md append wrote the wrong path: " + JSON.stringify(appended.path),
        );
      }
      filedToBacklog = [
        ...alreadyBacklog,
        ...toBacklog.map((t) => ({
          issueId: "",
          url: backlogPath,
          title: t.title,
          estimate: t.estimate,
          codeArea: t.codeArea,
          acceptance: t.acceptance,
          status: "filed" as const,
        })),
      ];
      // Verify by reading back: every remaining task must now be in
      // BACKLOG.md under this breakdown's entry.
      const verifyBacklog = exec({
        cmd: "/bin/sh",
        args: ["-c", backlogEntryReadScript(backlogPath, run.issueId, run.breakdownId)],
      });
      if (verifyBacklog.exitCode !== 0) {
        throw new Error(
          "breakdown: BACKLOG.md verification scan failed (rc " +
            verifyBacklog.exitCode +
            ") — the filing may have happened (filed: " +
            filed.map((f) => f.issueId).join(", ") +
            ")",
        );
      }
      const afterTitles = findBacklogEntryTitles(verifyBacklog.stdout, run.issueId, run.breakdownId);
      const missingBacklog = remaining.filter((t) => !afterTitles.includes(t.title)).map((t) => t.title);
      if (missingBacklog.length > 0) {
        throw new Error(
          "breakdown: BACKLOG.md verification failed — no entry found for: " +
            missingBacklog.join(", ") +
            " — the fallback claimed success but the tasks are not there (filed: " +
            filed.map((f) => f.issueId).join(", ") +
            ")",
        );
      }
    }
    const newlyBacklog = filedToBacklog.filter((f) => f.status === "filed").length;
    const alreadyBacklogCount = filedToBacklog.filter((f) => f.status === "already-filed").length;
    fallbackNote =
      "Linear refused the filing with the free-issue limit after " +
      filed.length +
      " task(s) filed in Linear; " +
      newlyBacklog +
      " task(s) filed to BACKLOG.md (" +
      backlogPath +
      ") instead" +
      (alreadyBacklogCount > 0 ? ", " + alreadyBacklogCount + " already there" : "") +
      " — deviation: the filing location is split, BACKLOG.md is the filing location for the remainder";
  }

  // 6. Verify: re-list the children and confirm every Linear-filed
  // task now has a child. A filing that claimed success but left no
  // child fails loudly. Tasks filed to BACKLOG.md are NOT expected
  // as children — they were verified by the BACKLOG.md read-back
  // above.
  const verifyOut = workDir + "/children-after.json";
  const verify = exec({
    cmd: "/bin/sh",
    args: ["-c", linearListChildrenScript(linearCli, parent.id, verifyOut)],
  });
  if (verify.exitCode !== 0) {
    throw new Error(
      "breakdown: linear CLI failed verifying children of " +
        run.issueId +
        " (rc " +
        verify.exitCode +
        ") — the filing may have happened (filed: " +
        filed.map((f) => f.issueId).join(", ") +
        ")",
    );
  }
  let after: ChildRef[];
  try {
    after = parseChildList(parseLinearToolResult(verify.stdout));
  } catch (e) {
    throw new Error("breakdown: verification children list is malformed: " + (e as Error).message);
  }
  const linearTasks: FiledTask[] = [...filed, ...plan.alreadyFiled];
  const missing: string[] = [];
  for (const f of linearTasks) {
    if (!after.some((c) => c.title === f.title)) missing.push(f.title);
  }
  if (missing.length > 0) {
    throw new Error(
      "breakdown: verification failed — no child found for: " +
        missing.join(", ") +
        " — the filing claimed success but the children are not there (filed: " +
        filed.map((f) => f.issueId).join(", ") +
        ")",
    );
  }

  // 7. Update the parent's description when the Breakdown section is
  // missing or stale; skip the update when it is already current, so
  // a re-run is a no-op. The section lists the LINEAR children only,
  // in PLAN order (not filed-first): on a re-run the filed list is
  // empty and every task is already-filed, so a filed-first order
  // would render a different section and the re-run would "update"
  // the parent every time. Plan order is the same on every run, so
  // the section is deterministic and a re-run with an already-current
  // parent writes nothing. Tasks filed to BACKLOG.md have no Linear
  // URL and are not listed here — the BACKLOG.md entry, which names
  // the parent, is their record. A run with no Linear children at
  // all skips the update entirely.
  const linearPlanned = run.plannedTasks.filter(
    (t) => filed.some((f) => f.title === t.title) || plan.alreadyFiled.some((f) => f.title === t.title),
  );
  const allChildren: FiledTask[] = orderChildrenByPlan(linearPlanned, filed, plan.alreadyFiled);
  let parentUpdated = false;
  if (allChildren.length === 0) {
    // No Linear children: there is no section to write. The parent
    // is left untouched and the report says so (see step 8).
    parentUpdated = false;
  } else {
    const { description: newDescription, changed } = buildParentDescription(parent.description, allChildren);
    if (changed) {
      const upd = exec({
        cmd: "/bin/sh",
        args: [
          "-c",
          linearSaveIssueScript(
            linearCli,
            { id: parent.id, description: newDescription },
            workDir + "/parent-update.json",
          ),
        ],
      });
      if (upd.exitCode !== 0) {
        throw new Error(
          "breakdown: parent update failed (rc " +
            upd.exitCode +
            ") — the tasks are filed (filed: " +
            filed.map((f) => f.issueId).join(", ") +
            "), the parent was not updated: " +
            ((upd.stderr ?? "") + (upd.stdout ?? "")).slice(0, 200),
        );
      }
      try {
        parseLinearIssue(parseLinearToolResult(upd.stdout));
      } catch (e) {
        throw new Error("breakdown: parent update response is malformed: " + (e as Error).message);
      }
      parentUpdated = true;
    }
  }

  // 8. Report. The verdict is evidence, not acceptance.
  const extraNotes: string[] = [];
  if (fallbackNote !== null) extraNotes.push(fallbackNote);
  if (limitRefusal !== null && allChildren.length === 0) {
    extraNotes.push(
      "parent not updated: no Linear children — all " +
        run.plannedTasks.length +
        " planned task(s) filed to BACKLOG.md (" +
        (run.backlogPath ?? "") +
        "), the parent's Breakdown section is left untouched",
    );
  }
  return buildBreakdownReport({
    breakdownId: run.breakdownId,
    issueId: run.issueId,
    parentTitle: parent.title,
    parentUrl: parent.url,
    verdict: "broken-down",
    dryRun: false,
    planned: run.plannedTasks,
    filed,
    alreadyFiled: plan.alreadyFiled,
    filedToBacklog,
    parentUpdated,
    extraNotes,
  });
}
