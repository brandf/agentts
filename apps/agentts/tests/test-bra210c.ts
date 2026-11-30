#!/usr/bin/env bun
/**
 * Tests for the breakdown BACKLOG.md fallback (Worker I).
 *
 * When a Linear create is refused with the free-plan issue limit,
 * the breakdown workflow files the unfiled remainder to the goal's
 * BACKLOG.md in the complete form (title, priority, estimate, code
 * area, acceptance criteria, parent, source) and records the
 * backlog md as the filing location in its report (with the
 * deviation noted) — instead of failing the acceptance on a
 * platform limit. The verdict stays "broken-down"; the report
 * gains `filedToBacklog`. A non-limit refusal still fails loudly
 * with nothing half-done. A successful Linear create still files
 * to Linear. The dry-run path is unchanged.
 *
 * The ground truth for the refusal is the BRA-167 acceptance run:
 * the real filing failed on the first create with the tool error
 * `{"error":"invalid_request","message":"You've exceeded the
 * free issue limit for this workspace. Please upgrade or contact
 * sales@linear.app for a free trial.","status":400,...}` — the
 * classifier matches only the stable core of that message.
 *
 *   A. The inventory check passes (suite-inventory.json agrees with
 *      run.sh's section definitions on slug + tier); the README §1
 *      row exists; the workflow file exports the entry and the new
 *      fallback helpers.
 *   B. `agentts check` passes on breakdown.ts (first-run gate).
 *   C. Pure unit checks: isLinearLimitRefusal (exact real inner
 *      JSON, different tail, non-limit messages, empty),
 *      limitRefusalSummary (real JSON, full throw message,
 *      non-JSON fallback), renderBacklogEntry (deterministic,
 *      every task in full, heading markers, Recorded supplied by
 *      the caller, singular/plural), findBacklogEntryTitles
 *      (present, absent, different breakdownId, two-entry union),
 *      buildBreakdownReport with filedToBacklog (verdict, deviation
 *      note, default empty), script shapes (read script, chunk
 *      script, append script), validateBreakdownInput (backlogPath
 *      / now shape), and the chunk round-trip (entry survives
 *      splitHandoffChunks + base64 decode byte-identically).
 *   D. Live runs against a stub `linear` CLI (a python script on
 *      disk in the test's scratch dir, pointed at by the run
 *      input's `linearCli`; the stub keeps state in a JSON file so
 *      the test asserts the report's verdict AND the on-disk
 *      outcome separately). All fallback writes go to a scratch
 *      BACKLOG.md under the test WORKDIR — the real goal BACKLOG.md
 *      is never touched. D1 first-create limit refusal (the
 *      BRA-167 shape — all 4 to BACKLOG.md); D2 mid-filing limit
 *      refusal (2 Linear, 2 to BACKLOG.md, parent lists only the
 *      Linear children); D3 non-limit refusal stays loud (nothing
 *      to BACKLOG.md); D4 dry-run writes nothing to BACKLOG.md;
 *      D5 re-run after a fallback writes nothing new (no duplicate
 *      entry, no new Linear children); D6 successful create still
 *      files to Linear; D7 limit refusal with no backlogPath stays
 *      loud.
 *
 * Notes, stated plainly:
 * - Tests NEVER file issues to the real P-BRA-2 project. All §D
 *   runs go through the stub. The ONLY real filing is the
 *   acceptance run, driven by the lead after Quality passes.
 * - A throwaway worker server runs on a random port and
 *   AGENTTS_WORKER_SERVER points at it before any submit: a
 *   Host's notifyEvent posts to the default port 18741 otherwise
 *   — the production server — and test events must never land
 *   there (BRA-133). The state dir is wiped at startup so re-runs
 *   are hermetic (the queue registry keeps run IDs forever).
 * - The live runs' leaf execs inherit this process's env, so
 *   DQUICKTS and TMPDIR must be set (run.sh sets DQUICKTS when
 *   it runs this test; TMPDIR is set here when absent).
 *   LINEAR_STUB_DIR points the stub at its state dir; it is set
 *   on this process before each §D drive, and the CLI
 *   subprocesses inherit it.
 * - The stub mirrors the real CLI's envelope exactly
 *   (`{"ok":true,"result":{"content":[{"text":"<inner JSON>"}],
 *   "isError":false}}`) and the observed `get_issue` shape.
 *   Its limit mode refuses with the EXACT real limit inner JSON
 *   (compact, so it fits the error path's 200-character slice —
 *   the real CLI's inner JSON is compact too). The limit is a
 *   state, not a one-shot: once `creates` reaches
 *   `failCreateLimitNumber`, EVERY later create is refused —
 *   the real limit does not lift between runs, and D5's re-run
 *   depends on it.
 * - The 4 BRA-167 tasks are the same canned split bra210b
 *   authors (titles, estimates, code areas); the acceptance
 *   split file (`~/workspace/bra210-acceptance-split.json`)
 *   carries the same four with task 1's acceptance restored
 *   ("honest limits stated").
 *
 *   DQUICKTS=$HOME/workspace/dquickts-build-minimal
 *   bun tests/test-bra210c.ts
 *   (run.sh sets DQUICKTS when it runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawn, type Subprocess } from "bun";
import { spawnSync } from "node:child_process";
import breakdownIssue, {
  parseLinearToolResult,
  parseLinearIssue,
  parseChildList,
  priorityNameToValue,
  validateBreakdownInput,
  buildChildDescription,
  buildBreakdownPlan,
  orderChildrenByPlan,
  buildParentDescription,
  stripBreakdownSection,
  renderBreakdownSection,
  escapeLinkText,
  linearGetIssueScript,
  linearListChildrenScript,
  linearSaveIssueScript,
  buildBreakdownReport,
  isLinearLimitRefusal,
  limitRefusalSummary,
  backlogEntryHeading,
  renderBacklogEntry,
  findBacklogEntryTitles,
  backlogEntryReadScript,
  backlogEntryChunkScript,
  backlogAppendScript,
  LINEAR_LIMIT_REFUSAL_CORE,
  BREAKDOWN_LINEAR_OUTPUT_CAP,
  BREAKDOWN_LINEAR_CLI_DEFAULT,
  BREAKDOWN_KNOWN_LIMIT,
  type BreakdownInput,
  type PlannedTask,
  type ChildRef,
  type FiledTask,
} from "../workflows/library/breakdown";
import { splitHandoffChunks } from "../workflows/library/dispatch";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BREAKDOWN = path.join(DIR, "..", "workflows", "library", "breakdown.ts");
const WORKDIR = process.env.BRA210C_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "bra210c-"));
fs.mkdirSync(WORKDIR, { recursive: true });
fs.mkdirSync(path.join(WORKDIR, "tmp"), { recursive: true });
if (!process.env.TMPDIR) process.env.TMPDIR = path.join(WORKDIR, "tmp");
const STATE_DIR = path.join(WORKDIR, "state");
fs.rmSync(STATE_DIR, { recursive: true, force: true });
fs.mkdirSync(STATE_DIR, { recursive: true });
const PORT = 21000 + Math.floor(Math.random() * 8000);
const SERVER_URL = `http://127.0.0.1:${PORT}`;
// Point this process's notifyEvent (and every CLI subprocess's) at
// the TEST server: the default port is the production server.
process.env.AGENTTS_WORKER_SERVER = SERVER_URL;

const BUN = "/opt/hatch-image/bin/bun";

const FAILURES: string[] = [];
function fail(msg: string): void {
  console.log(`FAIL: ${msg}`);
  FAILURES.push(msg);
}
function ok(msg: string): void {
  console.log(msg);
}
function check(cond: boolean, msg: string): void {
  if (cond) ok(msg);
  else fail(msg);
}
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);

function cli(args: string[]): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

let server: Subprocess | null = null;
async function startServer(): Promise<void> {
  server = spawn([BUN, path.join(ROOT, "src", "agentts-worker.ts"), "--state-dir", STATE_DIR, "--port", String(PORT)], {
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env },
  });
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      const res = await fetch(`${SERVER_URL}/health`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error("bra210c server did not come up");
    await sleep(50);
  }
}
async function stopServer(): Promise<void> {
  if (!server) return;
  const s = server;
  server = null;
  try {
    s.kill(9);
  } catch { /* already dead */ }
  await s.exited;
}

function readJson(p: string): any | null {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

/** Drive one breakdown input through the CLI (submit + queue run +
 * result) and return the parsed result JSON, or null on a CLI failure
 * (the failure is already recorded as a check). */
function driveRun(runId: string, input: unknown): Record<string, any> | null {
  const inputFile = path.join(WORKDIR, `input-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const sub = cli([
    "run", BREAKDOWN,
    "--run-id", runId,
    "--input-file", inputFile,
    "--state-dir", STATE_DIR,
    "--adapter", "direct", "--clock", "real", "--gates", "hold",
  ]);
  check(sub.rc === 0, `SUBMIT OK: CLI run exits 0 for ${runId} (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
  check(sub.out.includes(`RUN ${runId}`), `SUBMIT OK: submit prints RUN ${runId} (got ${JSON.stringify(sub.out.slice(0, 120))})`);
  if (sub.rc !== 0) return null;
  const drive = cli(["queue", "run", "--state-dir", STATE_DIR, "--gates", "hold"]);
  // `queue run` exits 1 when ANY entry in the queue has status failed
  // (src/cli.ts) — earlier refused runs stay failed — so the exit
  // code is not a per-run signal. The per-run signal is this run's
  // own status line in the drive output.
  check(
    drive.out.includes(`done ${runId}`),
    `DRIVE OK: queue run marks ${runId} done (got rc ${drive.rc}: ${(drive.out + drive.err).slice(0, 300)})`,
  );
  if (!drive.out.includes(`done ${runId}`)) return null;
  const res = cli(["result", runId, "--state-dir", STATE_DIR]);
  check(res.rc === 0, `RESULT OK: result exits 0 for ${runId} (got ${res.rc}: ${(res.out + res.err).slice(0, 300)})`);
  if (res.rc !== 0) return null;
  try {
    return JSON.parse(res.out) as Record<string, any>;
  } catch {
    fail(`RESULT OK: result for ${runId} is not JSON (got ${JSON.stringify(res.out.slice(0, 200))})`);
    return null;
  }
}

/** Drive a run that is expected to FAIL (a refusal or a throw) and
 * return the drive's combined output for assertion. */
function driveExpectFail(runId: string, input: unknown): string {
  const inputFile = path.join(WORKDIR, `input-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const sub = cli([
    "run", BREAKDOWN,
    "--run-id", runId,
    "--input-file", inputFile,
    "--state-dir", STATE_DIR,
    "--adapter", "direct", "--clock", "real", "--gates", "hold",
  ]);
  if (sub.rc !== 0) return sub.out + sub.err;
  const drive = cli(["queue", "run", "--state-dir", STATE_DIR, "--gates", "hold"]);
  return drive.out + drive.err;
}

// ---------------------------------------------------------------------------
// Canned BRA-167 parent (the real issue, read 2026-11-21 — the stub
// serves this as get_issue's answer, so §D runs break down the real
// feature against the stub). Copied from bra210b.
// ---------------------------------------------------------------------------
const BRA167_DESCRIPTION = `Litmus test (Brandon, Nov 19, 2026): the AgentTS architecture visual page was built manually — delegated to the artifact builder, no workflow, and never run through a judge-fix loop against a rubric for what makes a good presentation document. The builder's own audit caught two accuracy overstatements after the first build (VM-replacement recovery presented as automatic; a chunking figure presented as a workflow-run bound) — exactly what a judge with a good rubric should have caught before the first build.

Scope: (1) a presentation-doc rubric (workflows/rubrics/, same shape as morning-report-rubric.md — graded criteria with 0/5/10 anchors + guided open-ended questions under perspectives, no process in the prose, threshold numeric and separate): accuracy — every claim traces to a cited source file, no invented numbers; completeness — the requested diagrams/sections present; honest limits stated; visual clarity — readable at phone width, no page-level overflow; audience fit — the Muse-vs-any-harness split where the content asks for it. (2) A doc-production workflow that composes the existing pieces: gather sources -> draft -> improve-loop against the rubric -> present/export -> check into the repo. Start ad hoc (run the loop on the architecture page with the new rubric), generalize into a library workflow on the second use — per the standing rule.

Acceptance: the architecture page passes the rubric loop (verdicts on record); a second presentable doc reuses the rubric + workflow pieces without starting from scratch.

Release: r2 — the first non-code workflow, proving the library beyond coding tasks. Not r1. The architecture artifact (docs/architecture-visual.html) is the first test case.`;
const BRA167_URL =
  "https://linear.app/brandf/issue/BRA-167/presentable-doc-production-workflow-presentation-doc-rubric-first-non";
const BRA167_PARENT: Record<string, unknown> = {
  id: "BRA-167",
  uuid: "6688d45c-ee2c-4fe3-a2d6-def3afcbc1c4",
  title: "Presentable-doc production workflow + presentation-doc rubric (first non-code workflow)",
  description: BRA167_DESCRIPTION,
  url: BRA167_URL,
  status: "Backlog",
  statusType: "backlog",
  archivedAt: null,
  canceledAt: null,
};

/** The planned split for BRA-167 (same canned split bra210b authors). */
const BRA167_TASKS: PlannedTask[] = [
  {
    title: "Presentation-doc rubric",
    estimate: 3,
    codeArea: "workflows/rubrics",
    acceptance:
      "Rubric file exists at workflows/rubrics/presentation-doc-rubric.md with graded criteria (accuracy, completeness, visual clarity, audience fit), 0/5/10 anchors + guided open-ended questions under perspectives, threshold numeric and separate.",
    priority: "Medium",
  },
  {
    title: "Ad-hoc rubric loop run on the architecture page",
    estimate: 5,
    codeArea: "workflows/library",
    acceptance:
      "The architecture page (docs/architecture-visual.html) has been run through gather -> draft -> improve-loop against the new rubric -> present/export, with verdicts on record; the two known accuracy overstatements (VM-replacement recovery, chunking figure) are caught or confirmed fixed.",
    priority: "Medium",
  },
  {
    title: "Generalize the ad-hoc loop into a library doc-production workflow",
    estimate: 5,
    codeArea: "workflows/library",
    acceptance:
      "A library workflow composes gather -> draft -> improve-loop -> present/export -> check-in, following the merge.ts canonical shape; the ad-hoc run's steps map onto it without duplication.",
    priority: "Medium",
  },
  {
    title: "Second presentable doc reuses the rubric + workflow",
    estimate: 3,
    codeArea: "workflows/library",
    acceptance:
      "A second presentable doc is produced through the rubric + workflow without starting from scratch, proving reuse; its rubric verdicts are on record.",
    priority: "Medium",
  },
];

/** The exact real limit refusal, as the real CLI returned it on the
 * BRA-167 acceptance run (bd-driver.log line 52). The stub emits
 * this inner JSON (compact) for its limit mode. */
const REAL_LIMIT_INNER = JSON.stringify({
  error: "invalid_request",
  message:
    "You've exceeded the free issue limit for this workspace. Please upgrade or contact sales@linear.app for a free trial.",
  status: 400,
  requestId: "a5e008115d89d7d9",
});
const REAL_LIMIT_THROW = "breakdown: linear tool error: " + REAL_LIMIT_INNER;

/** A fixed run date for §D (the Recorded line is deterministic). */
const FIXED_NOW = "2026-11-21T00:00:00.000Z";

function baseProject(workDir: string): Record<string, unknown> {
  return {
    linearProject: "P-BRA-2",
    linearTeam: "Brandf",
    repo: ROOT,
    stateDir: STATE_DIR,
    roster: { "program-management": "eea685c3-230e-4c26-a286-b7ea60687c70" },
    thresholds: {},
    workDir,
    resumeDir: path.join(workDir, "resume"),
  };
}

function baseInput(workDir: string, over: Record<string, unknown> = {}): BreakdownInput {
  return {
    project: baseProject(workDir) as unknown as BreakdownInput["project"],
    run: {
      breakdownId: "BRA-210C-TEST",
      issueId: "BRA-167",
      plannedTasks: BRA167_TASKS,
      now: FIXED_NOW,
      ...(over as Record<string, unknown>),
    } as unknown as BreakdownInput["run"],
    launchedBy: "session-d",
    owner: "session-l1",
  };
}

/** Seed content for the scratch BACKLOG.md files: an existing entry
 * under a different heading, so §D proves the append preserves the
 * existing tail (and the spacing) instead of overwriting it. */
const BACKLOG_SEED =
  "# Backlog\n\n## Unfiled: something else entirely\n\n- **Recorded:** Nov 20, by hand.\n- **Source:** a placeholder.\n- **What:** nothing to do here.\n";

/** Make a scratch BACKLOG.md under the test WORKDIR and return its path. */
function makeBacklog(name: string, seed: string = BACKLOG_SEED): string {
  const p = path.join(WORKDIR, `backlog-${name}.md`);
  fs.writeFileSync(p, seed);
  return p;
}
function readBacklog(p: string): string {
  return fs.readFileSync(p, "utf8");
}
function countHeading(text: string, heading: string): number {
  return text.split("\n").filter((l) => l.trim() === heading).length;
}

// ---------------------------------------------------------------------------
// The stub `linear` CLI (python). A copy of bra210b's stub, extended
// with a limit-refusal mode: config `failCreateLimitNumber` — once
// the create count reaches it, EVERY later create is refused with
// the EXACT real limit inner JSON (compact, so it fits the error
// path's 200-character slice — the real CLI's inner JSON is compact
// too). The limit is a state, not a one-shot: the real limit does
// not lift between runs, and D5's re-run depends on it. The generic
// `failCreateNumber` stays a one-shot transient failure.
// ---------------------------------------------------------------------------
const STUB_SCRIPT = `#!/usr/bin/env python3
"""Stub linear CLI for BRA-210c §D: implements call-tool for get_issue,
list_issues, and save_issue against a JSON state file. Never touches
the real Linear workspace."""
import json, os, sys

def envelope(text, is_error=False, tool=""):
    return {"ok": True, "result": {"content": [{"text": text, "type": "text"}], "isError": is_error}, "tool_name": tool}

LIMIT_MESSAGE = "You've exceeded the free issue limit for this workspace. Please upgrade or contact sales@linear.app for a free trial."

def main():
    stub_dir = os.environ["LINEAR_STUB_DIR"]
    state_path = os.path.join(stub_dir, "state.json")
    with open(state_path) as f:
        state = json.load(f)
    with open(os.path.join(stub_dir, "log.jsonl"), "a") as f:
        f.write(json.dumps({"argv": sys.argv[1:]}) + "\\n")
    args = sys.argv[1:]
    name = None
    args_json = "{}"
    i = 0
    while i < len(args):
        if args[i] == "--name":
            name = args[i + 1]
            i += 2
        elif args[i] == "--arguments-json":
            args_json = args[i + 1]
            i += 2
        else:
            i += 1
    try:
        params = json.loads(args_json)
    except ValueError:
        print(json.dumps(envelope("invalid arguments JSON", True, name or "")))
        return 0
    config = state.get("config", {})
    if name == "get_issue":
        if config.get("failGetIssue"):
            print(json.dumps(envelope("Issue not found: " + str(params.get("id", "")), True, name)))
            return 0
        parent = dict(state["parent"])
        if config.get("hugeParent"):
            parent["description"] = "x" * 50000
        print(json.dumps(envelope(json.dumps(parent), False, name)))
        return 0
    if name == "list_issues":
        parent_id = params.get("parentId")
        children = [c for c in state.get("children", []) if c.get("parentId") == parent_id] if parent_id else list(state.get("children", []))
        print(json.dumps(envelope(json.dumps({"issues": children}), False, name)))
        return 0
    if name == "save_issue":
        if "id" in params and params["id"]:
            # Update: only the parent's description is ever updated.
            if params["id"] == state["parent"]["id"] and "description" in params:
                state["parent"]["description"] = params["description"]
                with open(state_path, "w") as f:
                    json.dump(state, f)
                print(json.dumps(envelope(json.dumps(state["parent"]), False, name)))
                return 0
            print(json.dumps(envelope("cannot update unknown issue: " + str(params["id"]), True, name)))
            return 0
        # Create.
        creates = state.get("creates", 0) + 1
        state["creates"] = creates
        limit_on = config.get("failCreateLimitNumber", 0)
        if limit_on and creates >= limit_on:
            with open(state_path, "w") as f:
                json.dump(state, f)
            inner = {"error": "invalid_request", "message": LIMIT_MESSAGE, "status": 400, "requestId": "stub-%d" % creates}
            print(json.dumps(envelope(json.dumps(inner, separators=(",", ":")), True, name)))
            return 0
        fail_on = config.get("failCreateNumber", 0)
        if fail_on and creates == fail_on:
            with open(state_path, "w") as f:
                json.dump(state, f)
            print(json.dumps(envelope("simulated filing failure", True, name)))
            return 0
        n = state["nextN"]
        state["nextN"] = n + 1
        child = {
            "id": "BRA-%d" % n,
            "uuid": "stub-uuid-%d" % n,
            "title": params.get("title", ""),
            "description": params.get("description", ""),
            "url": "https://linear.app/brandf/issue/BRA-%d" % n,
            "status": "Backlog",
            "statusType": "backlog",
            "parentId": params.get("parentId"),
            "estimate": params.get("estimate"),
            "priority": params.get("priority"),
            "archivedAt": None,
            "canceledAt": None,
        }
        state.setdefault("children", []).append(child)
        with open(state_path, "w") as f:
            json.dump(state, f)
        print(json.dumps(envelope(json.dumps(child), False, name)))
        return 0
    print(json.dumps(envelope("unknown tool: " + str(name), True, name or "")))
    return 0

if __name__ == "__main__":
    main()
`;

interface Stub {
  dir: string;
  path: string;
}
function makeStub(name: string, seedChildren: ChildRef[] = [], config: Record<string, unknown> = {}): Stub {
  const dir = path.join(WORKDIR, "stub-" + name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const stubPath = path.join(dir, "linear");
  fs.writeFileSync(stubPath, STUB_SCRIPT);
  fs.chmodSync(stubPath, 0o755);
  const state = {
    parent: BRA167_PARENT,
    children: seedChildren.map((c) => ({
      id: c.id,
      uuid: c.uuid,
      title: c.title,
      url: c.url,
      status: "Backlog",
      statusType: "backlog",
      parentId: "BRA-167",
      estimate: 3,
      priority: 3,
      archivedAt: null,
      canceledAt: null,
    })),
    nextN: 901 + seedChildren.length,
    creates: 0,
    config,
  };
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(state, null, 2));
  fs.writeFileSync(path.join(dir, "log.jsonl"), "");
  return { dir, path: stubPath };
}
function stubState(stub: Stub): any {
  return readJson(path.join(stub.dir, "state.json"));
}
function stubLog(stub: Stub): string[] {
  const raw = fs.readFileSync(path.join(stub.dir, "log.jsonl"), "utf8");
  const tools: string[] = [];
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const entry = JSON.parse(line) as { argv: string[] };
      const idx = entry.argv.indexOf("--name");
      if (idx >= 0) tools.push(entry.argv[idx + 1] as string);
    } catch {
      // Ignore a torn log line.
    }
  }
  return tools;
}

async function main(): Promise<number> {
  await startServer();
  try {
    // --------------------------------------------- §A inventory check
    console.log("\n=== §A inventory check ===");
    {
      const r = spawnSync(BUN, [path.join(ROOT, "scripts", "suite-inventory.ts"), "check"], {
        encoding: "utf8",
        cwd: ROOT,
        env: { ...process.env },
      });
      check(r.status === 0, `INVENTORY OK: suite-inventory check exits 0 (got ${r.status}: ${(r.stdout + r.stderr).slice(0, 200)})`);
      check(
        /inventory check passed: \d+ sections, run\.sh agrees/.test(r.stdout ?? ""),
        `INVENTORY OK: check prints the agreement line (got ${JSON.stringify((r.stdout ?? "").slice(0, 120))})`,
      );
      const inv = readJson(path.join(ROOT, "suite-inventory.json"));
      const slugs = Array.isArray(inv?.sections) ? inv.sections.map((s: any) => s.slug) : [];
      check(slugs.includes("bra210c"), `INVENTORY OK: suite-inventory.json lists bra210c`);
      const runSh = fs.readFileSync(path.join(ROOT, "run.sh"), "utf8");
      check(runSh.includes("section bra210c "), `INVENTORY OK: run.sh defines section bra210c`);
      const readme = fs.readFileSync(path.join(ROOT, "workflows", "README.md"), "utf8");
      check(
        readme.includes("| breakdown | `library/breakdown.ts` | workflow | `breakdownIssue` | check |"),
        `INVENTORY OK: README §1 row exists for breakdown`,
      );
      check(readme.includes("### 1.15 `library/breakdown.ts`"), `INVENTORY OK: README §1.15 section exists`);
      check(readme.includes("backlogPath"), `INVENTORY OK: README §1.15 names backlogPath`);
      check(readme.includes("filedToBacklog"), `INVENTORY OK: README §1.15 names filedToBacklog`);
      check(fs.existsSync(BREAKDOWN), `INVENTORY OK: workflows/library/breakdown.ts exists`);
      check(typeof breakdownIssue === "function", `INVENTORY OK: breakdownIssue is exported as a function`);
      check(typeof isLinearLimitRefusal === "function", `INVENTORY OK: isLinearLimitRefusal is exported`);
      check(typeof renderBacklogEntry === "function", `INVENTORY OK: renderBacklogEntry is exported`);
      check(typeof findBacklogEntryTitles === "function", `INVENTORY OK: findBacklogEntryTitles is exported`);
      check(BREAKDOWN_LINEAR_CLI_DEFAULT === "/opt/hatch/bin/linear", `INVENTORY OK: default linear CLI is /opt/hatch/bin/linear`);
    }

    // --------------------------------------------- §B agentts check
    console.log("\n=== §B agentts check ===");
    {
      const r = cli(["check", BREAKDOWN, "--state-dir", STATE_DIR]);
      check(r.rc === 0, `CHECK OK: agentts check exits 0 on breakdown.ts (got ${r.rc}: ${(r.out + r.err).slice(0, 200)})`);
      check(r.out.includes("CHECK OK"), `CHECK OK: check prints CHECK OK (got ${JSON.stringify(r.out.slice(0, 160))})`);
      check(r.out.includes("breakdownIssue(BreakdownInput)"), `CHECK OK: entry is breakdownIssue(BreakdownInput) (got ${JSON.stringify(r.out.slice(0, 160))})`);
    }

    // --------------------------------------------- §C pure unit checks
    console.log("\n=== §C pure unit checks ===");
    {
      // C1: isLinearLimitRefusal — the exact real inner JSON, a
      // different tail, the full throw message, non-limit messages.
      check(LINEAR_LIMIT_REFUSAL_CORE === "exceeded the free issue limit", `C1 OK: the classifier core is the stable substring`);
      check(isLinearLimitRefusal(REAL_LIMIT_INNER) === true, `C1 OK: the exact real inner JSON classifies as a limit refusal`);
      check(isLinearLimitRefusal(REAL_LIMIT_THROW) === true, `C1 OK: the full throw message classifies as a limit refusal`);
      check(
        isLinearLimitRefusal(
          JSON.stringify({
            error: "invalid_request",
            message: "You've exceeded the free issue limit for this workspace.",
            status: 403,
          }),
        ) === true,
        `C1 OK: the same core with a different tail and status still classifies as a limit refusal`,
      );
      check(isLinearLimitRefusal("simulated filing failure") === false, `C1 OK: the generic stub failure is NOT a limit refusal`);
      check(isLinearLimitRefusal("Issue not found: BRA-99999") === false, `C1 OK: a not-found error is NOT a limit refusal`);
      check(isLinearLimitRefusal("ECONNREFUSED 127.0.0.1:443") === false, `C1 OK: a network error is NOT a limit refusal`);
      check(isLinearLimitRefusal("") === false, `C1 OK: an empty message is NOT a limit refusal`);
      check(
        isLinearLimitRefusal("rate limit exceeded: too many requests") === false,
        `C1 OK: a different limit (rate limit) is NOT a free-issue-limit refusal`,
      );
    }
    {
      // C2: limitRefusalSummary — the sentence carrying the core.
      check(
        limitRefusalSummary(REAL_LIMIT_INNER) === "You've exceeded the free issue limit for this workspace.",
        `C2 OK: the real inner JSON reduces to the core sentence (got ${JSON.stringify(limitRefusalSummary(REAL_LIMIT_INNER))})`,
      );
      check(
        limitRefusalSummary(REAL_LIMIT_THROW) === "You've exceeded the free issue limit for this workspace.",
        `C2 OK: the full throw message reduces to the core sentence`,
      );
      check(
        limitRefusalSummary(
          'breakdown: linear tool error: {"error":"invalid_request","message":"You have exceeded the free issue limit.","status":400}',
        ) === "You have exceeded the free issue limit.",
        `C2 OK: a differently-worded core sentence is kept whole`,
      );
      const plain = "network down while filing";
      check(limitRefusalSummary(plain) === plain, `C2 OK: a non-JSON message falls back to the raw text`);
      const long = "x".repeat(300);
      check(limitRefusalSummary(long).length === 200, `C2 OK: a long non-JSON message is sliced to 200 characters`);
    }
    {
      // C3: renderBacklogEntry — deterministic, every task in full,
      // heading markers, Recorded supplied by the caller.
      const args = {
        breakdownId: "BRA-210C-TEST",
        issueId: "BRA-167",
        parentTitle: "Presentable-doc production workflow",
        parentUrl: BRA167_URL,
        recorded: "2026-11-21, by the breakdown workflow (BACKLOG.md fallback — Linear's free-plan issue limit)",
        refusal: "You've exceeded the free issue limit for this workspace.",
        backlogPath: "/tmp/scratch/BACKLOG.md",
        tasks: BRA167_TASKS,
      };
      const entry = renderBacklogEntry(args);
      const entry2 = renderBacklogEntry(args);
      check(entry === entry2, `C3 OK: rendering the same inputs twice is byte-identical`);
      check(
        entry.startsWith("## Filed here (fallback): BRA-167 breakdown — BRA-210C-TEST\n"),
        `C3 OK: the entry starts with the heading carrying parent + breakdownId`,
      );
      check(entry.includes("- **Recorded:** 2026-11-21, by the breakdown workflow"), `C3 OK: the entry carries the caller-supplied Recorded line`);
      check(
        entry.includes('Linear refused the create with "You\'ve exceeded the free issue limit for this workspace."'),
        `C3 OK: the entry carries the refusal sentence in its Source line`,
      );
      check(entry.includes("- **What — the 4 tasks, in full (parent BRA-167):**"), `C3 OK: the entry names the task count and parent`);
      for (const t of BRA167_TASKS) {
        check(entry.includes("**" + t.title + "** — est " + t.estimate + ", code area `" + t.codeArea + "`"), `C3 OK: the entry carries task "${t.title}" with estimate + code area`);
        check(entry.includes(t.acceptance), `C3 OK: the entry carries the full acceptance of "${t.title}"`);
      }
      check(entry.includes("- **Parent:** BRA-167 (" + BRA167_URL + ")"), `C3 OK: the entry names the parent with its full URL`);
      check(entry.includes("- **Filing location:** /tmp/scratch/BACKLOG.md"), `C3 OK: the entry names the filing location`);
      check(entry.includes("- **Related:** BRA-167."), `C3 OK: the entry names the related issue`);
      check(entry.endsWith("\n") && !entry.endsWith("\n\n"), `C3 OK: the entry ends with exactly one newline`);
      // The Recorded line is the ONLY caller-supplied date: render
      // twice with different Recorded lines and show only that line differs.
      const other = renderBacklogEntry({ ...args, recorded: "2026-11-22, by the breakdown workflow (test)" });
      const diffLines = entry
        .split("\n")
        .filter((l, i) => l !== other.split("\n")[i]);
      check(
        diffLines.length === 1 && diffLines[0].startsWith("- **Recorded:**"),
        `C3 OK: changing Recorded changes exactly one line (got ${JSON.stringify(diffLines)})`,
      );
      // Singular.
      const single = renderBacklogEntry({ ...args, tasks: BRA167_TASKS.slice(0, 1) });
      check(single.includes("- **What — the 1 task, in full (parent BRA-167):**"), `C3 OK: one task renders the singular`);
      check(single.includes("  1. **Presentation-doc rubric**"), `C3 OK: the single task is numbered 1`);
    }
    {
      // C4: findBacklogEntryTitles — present, absent, wrong
      // breakdownId, two-entry union.
      const entry = renderBacklogEntry({
        breakdownId: "BRA-210C-TEST",
        issueId: "BRA-167",
        parentTitle: "P",
        parentUrl: BRA167_URL,
        recorded: "2026-11-21, by the breakdown workflow (test)",
        refusal: "You've exceeded the free issue limit for this workspace.",
        backlogPath: "/tmp/scratch/BACKLOG.md",
        tasks: BRA167_TASKS,
      });
      const text = BACKLOG_SEED + "\n" + entry + "\n## Unfiled: later entry\n\n- **Recorded:** later.\n";
      const found = findBacklogEntryTitles(text, "BRA-167", "BRA-210C-TEST");
      check(
        JSON.stringify(found) === JSON.stringify(BRA167_TASKS.map((t) => t.title)),
        `C4 OK: the matcher returns all four titles in plan order (got ${JSON.stringify(found)})`,
      );
      check(findBacklogEntryTitles(BACKLOG_SEED, "BRA-167", "BRA-210C-TEST").length === 0, `C4 OK: text without the entry returns no titles`);
      check(
        findBacklogEntryTitles(text, "BRA-167", "BRA-210C-OTHER").length === 0,
        `C4 OK: a different breakdownId returns no titles (the negative case)`,
      );
      check(
        findBacklogEntryTitles(text, "BRA-999", "BRA-210C-TEST").length === 0,
        `C4 OK: a different parent returns no titles`,
      );
      // The BRA-167 hand-filed entry shape (a different heading, the
      // same task titles) never matches this breakdown's heading.
      const handFiled =
        "## Filed here (fallback): triage report misstates cancelChecked on late refusals (defect, fixed)\n\n" +
        BRA167_TASKS.map((t, i) => `  ${i + 1}. **${t.title}** — est ${t.estimate}`).join("\n") +
        "\n";
      check(
        findBacklogEntryTitles(handFiled, "BRA-167", "BRA-210C-TEST").length === 0,
        `C4 OK: the hand-filed BRA-167 entry shape never matches (different heading)`,
      );
      // Two entries under the same heading union their titles (the
      // changed-plan re-run shape).
      const entry2 = renderBacklogEntry({
        breakdownId: "BRA-210C-TEST",
        issueId: "BRA-167",
        parentTitle: "P",
        parentUrl: BRA167_URL,
        recorded: "2026-11-22, by the breakdown workflow (test)",
        refusal: "You've exceeded the free issue limit for this workspace.",
        backlogPath: "/tmp/scratch/BACKLOG.md",
        tasks: BRA167_TASKS.slice(0, 2),
      });
      const union = findBacklogEntryTitles(entry + "\n" + entry2, "BRA-167", "BRA-210C-TEST");
      check(
        union.length === 6 && union[0] === BRA167_TASKS[0].title && union[5] === BRA167_TASKS[1].title,
        `C4 OK: two entries under one heading union to six titles (got ${union.length})`,
      );
    }
    {
      // C5: buildBreakdownReport with filedToBacklog.
      const backlogFiled: FiledTask[] = BRA167_TASKS.slice(0, 2).map((t) => ({
        issueId: "",
        url: "/tmp/scratch/BACKLOG.md",
        title: t.title,
        estimate: t.estimate,
        codeArea: t.codeArea,
        acceptance: t.acceptance,
        status: "filed" as const,
      }));
      const r = buildBreakdownReport({
        breakdownId: "B1",
        issueId: "BRA-167",
        parentTitle: "P",
        parentUrl: BRA167_URL,
        verdict: "broken-down",
        dryRun: false,
        planned: BRA167_TASKS,
        filed: [],
        alreadyFiled: [],
        filedToBacklog: backlogFiled,
        parentUpdated: false,
        extraNotes: ["Linear refused the filing with the free-issue limit after 0 task(s) filed in Linear; 2 task(s) filed to BACKLOG.md (/tmp/scratch/BACKLOG.md) instead"],
      });
      check(r.verdict === "broken-down", `C5 OK: a fallback report keeps verdict broken-down`);
      check(r.filedToBacklog.length === 2, `C5 OK: the report carries the two backlog-filed tasks`);
      check(r.filedToBacklog[0].issueId === "" && r.filedToBacklog[0].url === "/tmp/scratch/BACKLOG.md", `C5 OK: a backlog-filed task carries no issue id and the BACKLOG.md path as its location`);
      check(r.notes.length === 1 && r.notes[0].includes("free-issue limit"), `C5 OK: the report carries the deviation note`);
      check(r.knownLimit === BREAKDOWN_KNOWN_LIMIT, `C5 OK: the report carries the known limit verbatim`);
      const plain = buildBreakdownReport({
        breakdownId: "B1",
        issueId: "BRA-167",
        parentTitle: "P",
        parentUrl: BRA167_URL,
        verdict: "broken-down",
        dryRun: false,
        planned: BRA167_TASKS,
        filed: [],
        alreadyFiled: [],
        parentUpdated: true,
      });
      check(Array.isArray(plain.filedToBacklog) && plain.filedToBacklog.length === 0, `C5 OK: filedToBacklog defaults to empty when Linear takes every task`);
    }
    {
      // C6: script shapes + validateBreakdownInput on backlogPath/now.
      const heading = backlogEntryHeading("BRA-167", "BRA-210C-TEST");
      check(heading === "## Filed here (fallback): BRA-167 breakdown — BRA-210C-TEST", `C6 OK: the entry heading carries parent + breakdownId`);
      const read = backlogEntryReadScript("/tmp/scratch/BACKLOG.md", "BRA-167", "BRA-210C-TEST");
      check(read.includes("if [ ! -f '/tmp/scratch/BACKLOG.md' ]; then exit 0; fi"), `C6 OK: the read script guards a missing file`);
      check(read.includes("awk -v h=") && read.includes(heading), `C6 OK: the read script passes the heading to awk`);
      check(read.includes("$0 == h { f = 1 }"), `C6 OK: the read script matches the heading literally`);
      check(read.includes("f && /^## / && $0 != h { exit }"), `C6 OK: the read script stops at the next heading`);
      const chunk0 = backlogEntryChunkScript("QUJD", 0, "/w/entry.md");
      const chunk1 = backlogEntryChunkScript("REVG", 1, "/w/entry.md");
      check(chunk0.startsWith(": > '/w/entry.md'\n"), `C6 OK: chunk 0 truncates the temp entry file`);
      check(!chunk1.startsWith(": >"), `C6 OK: chunk 1 does not truncate`);
      check(chunk0.includes("printf '%s' 'QUJD' | base64 -d >> '/w/entry.md'"), `C6 OK: chunk 0 decodes its base64 into the temp file`);
      check(chunk0.includes('echo "CHUNK 0"') && chunk1.includes('echo "CHUNK 1"'), `C6 OK: each chunk prints its CHUNK line`);
      const app = backlogAppendScript("/w/entry.md", "/tmp/scratch/BACKLOG.md");
      check(app.includes("last2=$(tail -c 2 '/tmp/scratch/BACKLOG.md'"), `C6 OK: the append script inspects the last two bytes`);
      check(app.includes("0a0a) ;;"), `C6 OK: the append script leaves a file ending in a blank line alone`);
      check(app.includes("cat '/w/entry.md' >> '/tmp/scratch/BACKLOG.md'"), `C6 OK: the append script cats the entry onto BACKLOG.md`);
      check(app.includes("printf 'WROTE %s %s\\n'"), `C6 OK: the append script prints the WROTE summary`);
      // validateBreakdownInput: backlogPath / now shape.
      const badPath = baseInput(path.join(WORKDIR, "c-badpath"), { backlogPath: "" });
      try {
        validateBreakdownInput(badPath);
        fail(`C6 OK: validateBreakdownInput throws on an empty backlogPath`);
      } catch (e) {
        check(
          (e as Error).message === "breakdown: run.backlogPath must be a non-empty string when present",
          `C6 OK: empty backlogPath throws the exact message (got ${JSON.stringify((e as Error).message)})`,
        );
      }
      const badNow = baseInput(path.join(WORKDIR, "c-badnow"), { now: 42 as any });
      try {
        validateBreakdownInput(badNow);
        fail(`C6 OK: validateBreakdownInput throws on a non-string now`);
      } catch (e) {
        check(
          (e as Error).message === "breakdown: run.now must be a string when present",
          `C6 OK: non-string now throws the exact message`,
        );
      }
      const good = baseInput(path.join(WORKDIR, "c-good"), { backlogPath: "/tmp/scratch/BACKLOG.md" });
      validateBreakdownInput(good);
      ok(`C6 OK: validateBreakdownInput accepts a present backlogPath`);
    }
    {
      // C7: the entry survives the chunk round-trip byte-identically
      // (splitHandoffChunks + base64 decode in this process — Buffer
      // exists here; the workflow host has no Buffer, the decode
      // side runs in-shell).
      const entry = renderBacklogEntry({
        breakdownId: "BRA-210C-TEST",
        issueId: "BRA-167",
        parentTitle: "P",
        parentUrl: BRA167_URL,
        recorded: "2026-11-21, by the breakdown workflow (test)",
        refusal: "You've exceeded the free issue limit for this workspace.",
        backlogPath: "/tmp/scratch/BACKLOG.md",
        tasks: BRA167_TASKS,
      });
      const chunks = splitHandoffChunks(entry);
      check(chunks.length === 1, `C7 OK: a 4-task entry fits in one chunk (got ${chunks.length})`);
      const decoded = Buffer.from(chunks[0], "base64").toString("utf8");
      check(decoded === entry, `C7 OK: the chunk decodes back to the entry byte-identically`);
      const big = renderBacklogEntry({
        breakdownId: "BRA-210C-BIG",
        issueId: "BRA-167",
        parentTitle: "P",
        parentUrl: BRA167_URL,
        recorded: "2026-11-21, by the breakdown workflow (test)",
        refusal: "You've exceeded the free issue limit for this workspace.",
        backlogPath: "/tmp/scratch/BACKLOG.md",
        tasks: Array.from({ length: 200 }, (_, i) => ({
          title: `Task number ${i} with a reasonably long title`,
          estimate: 3,
          codeArea: "workflows/library",
          acceptance: "Acceptance criteria for this task, written out in full as a real task would carry it.",
          priority: "Medium" as const,
        })),
      });
      const bigChunks = splitHandoffChunks(big);
      check(bigChunks.length > 1, `C7 OK: a 200-task entry splits into multiple chunks (got ${bigChunks.length})`);
      const bigDecoded = bigChunks.map((c) => Buffer.from(c, "base64").toString("utf8")).join("");
      check(bigDecoded === big, `C7 OK: the multi-chunk entry decodes back byte-identically`);
    }

    // --------------------------------------------- §D live runs (stub Linear)
    console.log("\n=== §D live runs ===");
    const EXPECTED_RECORDED = "2026-11-21, by the breakdown workflow (BACKLOG.md fallback — Linear's free-plan issue limit)";
    const EXPECTED_REFUSAL = "You've exceeded the free issue limit for this workspace.";
    {
      // D1: first-create limit refusal (the BRA-167 shape) — all four
      // tasks fall back to BACKLOG.md; the parent is not updated.
      const stub = makeStub("d1", [], { failCreateLimitNumber: 1 });
      process.env.LINEAR_STUB_DIR = stub.dir;
      const backlogPath = makeBacklog("d1");
      const workDir = path.join(WORKDIR, "d1");
      const report = driveRun(
        "run-bra210c-d1",
        baseInput(workDir, { linearCli: stub.path, backlogPath }),
      );
      check(report !== null, `D1 OK: the first-create refusal returns a report`);
      if (report) {
        check(report.verdict === "broken-down", `D1 OK: verdict is broken-down (got ${JSON.stringify(report.verdict)})`);
        check(report.dryRun === false, `D1 OK: dryRun is false`);
        check(Array.isArray(report.filed) && report.filed.length === 0, `D1 OK: nothing filed in Linear`);
        check(Array.isArray(report.filedToBacklog) && report.filedToBacklog.length === 4, `D1 OK: four tasks filed to BACKLOG.md (got ${JSON.stringify(report.filedToBacklog?.length)})`);
        check(
          report.filedToBacklog.map((f: any) => f.title).join("|") === BRA167_TASKS.map((t) => t.title).join("|"),
          `D1 OK: the backlog-filed tasks are all four in plan order`,
        );
        check(
          report.filedToBacklog.every((f: any) => f.status === "filed" && f.issueId === "" && f.url === backlogPath),
          `D1 OK: every backlog-filed task carries status filed, no issue id, and the BACKLOG.md path as its location`,
        );
        check(Array.isArray(report.alreadyFiled) && report.alreadyFiled.length === 0, `D1 OK: nothing already-filed`);
        check(report.parentUpdated === false, `D1 OK: the parent was NOT updated (no Linear children)`);
        check(
          report.notes.some((n: string) => n.includes("free-issue limit") && n.includes("4 task(s) filed to BACKLOG.md")),
          `D1 OK: the notes name the deviation (got ${JSON.stringify(report.notes)})`,
        );
        check(
          report.notes.some((n: string) => n.includes(backlogPath)),
          `D1 OK: the notes name the filing location`,
        );
        check(
          report.notes.some((n: string) => n.includes("parent not updated")),
          `D1 OK: the notes say the parent was not updated`,
        );
      }
      check(
        JSON.stringify(stubLog(stub)) === JSON.stringify(["get_issue", "list_issues", "save_issue", "list_issues"]),
        `D1 OK: the calls run get, list, 1 refused create, verify-list — and no parent update (got ${JSON.stringify(stubLog(stub))})`,
      );
      const state = stubState(stub);
      check(state.children.length === 0, `D1 OK: the stub state holds no children (on-disk outcome, separate from the report)`);
      check(!state.parent.description.includes("## Breakdown"), `D1 OK: the parent description carries no Breakdown section`);
      check(state.creates === 1, `D1 OK: exactly one create was attempted (the refused one)`);
      const expectedEntry = renderBacklogEntry({
        breakdownId: "BRA-210C-TEST",
        issueId: "BRA-167",
        parentTitle: "Presentable-doc production workflow + presentation-doc rubric (first non-code workflow)",
        parentUrl: BRA167_URL,
        recorded: EXPECTED_RECORDED,
        refusal: EXPECTED_REFUSAL,
        backlogPath,
        tasks: BRA167_TASKS,
      });
      const backlogText = readBacklog(backlogPath);
      check(
        backlogText === BACKLOG_SEED + "\n" + expectedEntry,
        `D1 OK: BACKLOG.md is the seed + one blank line + the exact rendered entry (byte-identical)`,
      );
      check(countHeading(backlogText, backlogEntryHeading("BRA-167", "BRA-210C-TEST")) === 1, `D1 OK: exactly one fallback entry in BACKLOG.md`);
      check(backlogText.startsWith(BACKLOG_SEED), `D1 OK: the seed entry is preserved verbatim at the top`);
    }
    {
      // D2: mid-filing limit refusal — 2 Linear, 2 to BACKLOG.md.
      const stub = makeStub("d2", [], { failCreateLimitNumber: 3 });
      process.env.LINEAR_STUB_DIR = stub.dir;
      const backlogPath = makeBacklog("d2");
      const workDir = path.join(WORKDIR, "d2");
      const report = driveRun(
        "run-bra210c-d2",
        baseInput(workDir, { linearCli: stub.path, backlogPath }),
      );
      check(report !== null, `D2 OK: the mid-filing refusal returns a report`);
      if (report) {
        check(report.verdict === "broken-down", `D2 OK: verdict is broken-down (got ${JSON.stringify(report.verdict)})`);
        check(report.filed.length === 2, `D2 OK: two tasks filed in Linear (got ${report.filed?.length})`);
        check(report.filed[0]?.issueId === "BRA-901" && report.filed[1]?.issueId === "BRA-902", `D2 OK: the Linear tasks are the first two (BRA-901, BRA-902)`);
        check(report.filedToBacklog.length === 2, `D2 OK: two tasks filed to BACKLOG.md (got ${report.filedToBacklog?.length})`);
        check(
          report.filedToBacklog.map((f: any) => f.title).join("|") === BRA167_TASKS.slice(2).map((t) => t.title).join("|"),
          `D2 OK: the backlog-filed tasks are the last two in plan order`,
        );
        check(report.filedToBacklog.every((f: any) => f.status === "filed"), `D2 OK: the backlog-filed tasks carry status filed`);
        check(report.parentUpdated === true, `D2 OK: the parent WAS updated (it has Linear children)`);
        check(
          report.notes.some((n: string) => n.includes("free-issue limit") && n.includes("2 task(s) filed to BACKLOG.md")),
          `D2 OK: the notes name the deviation`,
        );
      }
      check(
        JSON.stringify(stubLog(stub)) ===
          JSON.stringify(["get_issue", "list_issues", "save_issue", "save_issue", "save_issue", "list_issues", "save_issue"]),
        `D2 OK: the calls run get, list, 2 creates + 1 refused create, verify-list, parent update (got ${JSON.stringify(stubLog(stub))})`,
      );
      const state = stubState(stub);
      check(state.children.length === 2, `D2 OK: the stub state holds two children`);
      check(
        state.parent.description.includes("BRA-901") && state.parent.description.includes("BRA-902"),
        `D2 OK: the parent section lists the two Linear children`,
      );
      check(
        !state.parent.description.includes("BRA-903") && !state.parent.description.includes("BRA-904"),
        `D2 OK: the parent section does NOT list the BACKLOG.md tasks`,
      );
      const expectedEntry = renderBacklogEntry({
        breakdownId: "BRA-210C-TEST",
        issueId: "BRA-167",
        parentTitle: "Presentable-doc production workflow + presentation-doc rubric (first non-code workflow)",
        parentUrl: BRA167_URL,
        recorded: EXPECTED_RECORDED,
        refusal: EXPECTED_REFUSAL,
        backlogPath,
        tasks: BRA167_TASKS.slice(2),
      });
      const backlogText = readBacklog(backlogPath);
      check(
        backlogText === BACKLOG_SEED + "\n" + expectedEntry,
        `D2 OK: BACKLOG.md is the seed + the exact rendered entry for tasks 3–4 only (byte-identical)`,
      );
      check(
        !backlogText.includes(BRA167_TASKS[0].title) || backlogText.indexOf(BRA167_TASKS[0].title) < backlogText.indexOf("## Filed here"),
        `D2 OK: the fallback entry does not carry the Linear-filed tasks`,
      );
    }
    {
      // D3: non-limit refusal stays loud — nothing to BACKLOG.md.
      const stub = makeStub("d3", [], { failCreateNumber: 2 });
      process.env.LINEAR_STUB_DIR = stub.dir;
      const backlogPath = makeBacklog("d3");
      const before = readBacklog(backlogPath);
      const workDir = path.join(WORKDIR, "d3");
      const out = driveExpectFail(
        "run-bra210c-d3",
        baseInput(workDir, { linearCli: stub.path, backlogPath }),
      );
      check(out.includes("filing failed after 1 tasks"), `D3 OK: the drive failure names the filed-so-far count (got ${JSON.stringify(out.slice(0, 300))})`);
      check(out.includes("NOT rolled back"), `D3 OK: the failure names the no-rollback limit`);
      check(out.includes("BRA-901"), `D3 OK: the failure names the filed child`);
      check(out.includes("simulated filing failure"), `D3 OK: the failure names the non-limit refusal`);
      check(readBacklog(backlogPath) === before, `D3 OK: BACKLOG.md is byte-identical before/after (no entry written)`);
      const state = stubState(stub);
      check(state.children.length === 1 && state.children[0].id === "BRA-901", `D3 OK: exactly one child is on disk after the failure (partial filing, not rolled back)`);
      check(!state.parent.description.includes("## Breakdown"), `D3 OK: the parent was not updated after the failure`);
    }
    {
      // D4: dry-run writes nothing to BACKLOG.md.
      const stub = makeStub("d4", [], { failCreateLimitNumber: 1 });
      process.env.LINEAR_STUB_DIR = stub.dir;
      const backlogPath = makeBacklog("d4");
      const before = readBacklog(backlogPath);
      const workDir = path.join(WORKDIR, "d4");
      const report = driveRun(
        "run-bra210c-d4",
        baseInput(workDir, { linearCli: stub.path, backlogPath, dryRun: true }),
      );
      check(report !== null, `D4 OK: the dry-run returns a report`);
      if (report) {
        check(report.verdict === "dry-run", `D4 OK: verdict is dry-run (got ${JSON.stringify(report.verdict)})`);
        check(Array.isArray(report.filedToBacklog) && report.filedToBacklog.length === 0, `D4 OK: nothing filed to BACKLOG.md`);
      }
      check(readBacklog(backlogPath) === before, `D4 OK: BACKLOG.md is byte-identical before/after`);
      check(
        JSON.stringify(stubLog(stub)) === JSON.stringify(["get_issue", "list_issues"]),
        `D4 OK: the dry-run calls only get_issue + list_issues (got ${JSON.stringify(stubLog(stub))})`,
      );
    }
    {
      // D5: re-run after a fallback writes nothing new.
      const stub = makeStub("d5", [], { failCreateLimitNumber: 1 });
      process.env.LINEAR_STUB_DIR = stub.dir;
      const backlogPath = makeBacklog("d5");
      const workDir = path.join(WORKDIR, "d5");
      const report1 = driveRun(
        "run-bra210c-d5",
        baseInput(workDir, { linearCli: stub.path, backlogPath }),
      );
      check(report1 !== null && report1.verdict === "broken-down", `D5 OK: the first run breaks down (got ${JSON.stringify(report1?.verdict)})`);
      const afterFirst = readBacklog(backlogPath);
      const createsAfterFirst = stubLog(stub).filter((t) => t === "save_issue").length;
      check(createsAfterFirst === 1, `D5 OK: the first run attempted exactly one create (got ${createsAfterFirst})`);
      // Re-run the identical input (same breakdownId, same plan, same
      // stub state, same BACKLOG.md) — a fresh workDir, as a re-run has.
      const report2 = driveRun(
        "run-bra210c-d5b",
        baseInput(path.join(WORKDIR, "d5b"), { linearCli: stub.path, backlogPath }),
      );
      check(report2 !== null, `D5 OK: the re-run returns a report`);
      if (report2) {
        check(report2.verdict === "broken-down", `D5 OK: the re-run verdict is broken-down (got ${JSON.stringify(report2.verdict)})`);
        check(report2.filed.length === 0, `D5 OK: the re-run files nothing in Linear`);
        check(report2.filedToBacklog.length === 4, `D5 OK: the re-run finds all four filed to BACKLOG.md`);
        check(
          report2.filedToBacklog.every((f: any) => f.status === "already-filed"),
          `D5 OK: the re-run marks all four already-filed (the array says WHERE, the status says WHEN)`,
        );
        check(report2.parentUpdated === false, `D5 OK: the re-run does not update the parent`);
      }
      check(readBacklog(backlogPath) === afterFirst, `D5 OK: BACKLOG.md is byte-identical after the re-run (no duplicate entry)`);
      check(
        countHeading(readBacklog(backlogPath), backlogEntryHeading("BRA-167", "BRA-210C-TEST")) === 1,
        `D5 OK: BACKLOG.md holds exactly one fallback entry for this breakdown`,
      );
      check(stubState(stub).children.length === 0, `D5 OK: the stub state still holds no Linear children`);
      const createsAfterSecond = stubLog(stub).filter((t) => t === "save_issue").length;
      check(
        createsAfterSecond === 2,
        `D5 OK: the re-run attempted exactly one more create — the refused first create, which is how it discovers the limit is still in force (got ${createsAfterSecond} total save_issue calls)`,
      );
    }
    {
      // D6: successful create still files to Linear.
      const stub = makeStub("d6");
      process.env.LINEAR_STUB_DIR = stub.dir;
      const backlogPath = makeBacklog("d6");
      const before = readBacklog(backlogPath);
      const workDir = path.join(WORKDIR, "d6");
      const report = driveRun(
        "run-bra210c-d6",
        baseInput(workDir, { linearCli: stub.path, backlogPath }),
      );
      check(report !== null, `D6 OK: the happy-path run returns a report`);
      if (report) {
        check(report.verdict === "broken-down", `D6 OK: verdict is broken-down (got ${JSON.stringify(report.verdict)})`);
        check(report.filed.length === 4, `D6 OK: four tasks filed in Linear`);
        check(Array.isArray(report.filedToBacklog) && report.filedToBacklog.length === 0, `D6 OK: nothing filed to BACKLOG.md`);
        check(report.parentUpdated === true, `D6 OK: the parent was updated`);
      }
      check(readBacklog(backlogPath) === before, `D6 OK: BACKLOG.md is byte-identical before/after`);
      const state = stubState(stub);
      check(state.children.length === 4, `D6 OK: the stub state holds four children`);
      check(
        ["BRA-901", "BRA-902", "BRA-903", "BRA-904"].every((id) => state.parent.description.includes(id)),
        `D6 OK: the parent section lists all four children`,
      );
    }
    {
      // D7: limit refusal with no backlogPath stays loud.
      const stub = makeStub("d7", [], { failCreateLimitNumber: 1 });
      process.env.LINEAR_STUB_DIR = stub.dir;
      const scratchBacklog = makeBacklog("d7");
      const before = readBacklog(scratchBacklog);
      const workDir = path.join(WORKDIR, "d7");
      const input = baseInput(workDir, { linearCli: stub.path });
      delete (input.run as any).backlogPath;
      const out = driveExpectFail("run-bra210c-d7", input);
      check(out.includes("free-issue limit"), `D7 OK: the drive failure names the free-issue limit (got ${JSON.stringify(out.slice(0, 300))})`);
      check(out.includes("no backlogPath in the run input"), `D7 OK: the failure names the missing backlogPath`);
      check(out.includes("filing failed after 0 tasks") || out.includes("after 0 tasks"), `D7 OK: the failure names the filed-so-far count (0 tasks)`);
      check(readBacklog(scratchBacklog) === before, `D7 OK: the scratch BACKLOG.md is byte-identical (no default-location write)`);
      check(stubState(stub).children.length === 0, `D7 OK: the stub state holds no children`);
      check(!stubState(stub).parent.description.includes("## Breakdown"), `D7 OK: the parent was not updated`);
    }
  } finally {
    await stopServer();
  }
  const n = FAILURES.length;
  console.log(n === 0 ? "\nPASS bra210c" : `\nFAIL bra210c: ${n} failure(s)`);
  if (n > 0) for (const f of FAILURES) console.log(`  - ${f}`);
  return n === 0 ? 0 : 1;
}

process.exit(await main());
