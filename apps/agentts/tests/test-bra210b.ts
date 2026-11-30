#!/usr/bin/env bun
/**
 * Tests for the breakdown workflow (Linear BRA-210, Worker B).
 *
 * BRA-210's breakdown half: a feature issue becomes filed, estimated
 * tasks with acceptance criteria and code areas. The split (which
 * tasks, estimates, code areas) is supplied in the run input by the
 * launcher — the PM lead authors it; the workflow files the split,
 * it does not invent it (a workflow that invented estimates from
 * prose would be fabrication dressed as a procedure). The workflow
 * validates the parent is filed, validates the plan, files each task
 * file-first in Linear with a link to the parent (never a bare key),
 * verifies each filing by reading it back, updates the parent's
 * `## Breakdown` section, and reports the filed list with links.
 * It never closes an issue, never merges, never decides acceptance.
 * A roadmap item without a filed issue is a wish — the parent read
 * failing refuses the run. A task whose title already exists as a
 * child is already-filed, never re-filed, so a re-run after a
 * partial filing files only the missing tasks (a partial filing is
 * NOT rolled back — the v0 limit). Cancellation is enforced by the
 * driver between slices (BRA-211 check-then-act), not by an
 * in-body check: the body does not know its own run id.
 *
 *   A. The inventory check passes (suite-inventory.json agrees with
 *      run.sh's section definitions on slug + tier); the README §1
 *      row exists; the workflow file exports the entry.
 *   B. `agentts check` passes on breakdown.ts (first-run gate).
 *   C. Pure unit checks: parseLinearToolResult (valid envelope,
 *      tool error, ok:false, malformed, no content),
 *      parseLinearIssue (valid, wrapped under `issue`, missing id,
 *      missing url, malformed), parseChildList (valid, empty,
 *      missing array, entry missing title, malformed, 1,200-child
 *      volume), priorityNameToValue (each name, default, unknown),
 *      validateBreakdownInput (valid + every refusal with its exact
 *      message), buildChildDescription (full parent URL, code area,
 *      acceptance), buildBreakdownPlan (all-new, some already-filed,
 *      all already-filed), orderChildrenByPlan (filed-first input
 *      still renders in plan order; the re-run renders identically),
 *      buildParentDescription /
 *      stripBreakdownSection / renderBreakdownSection (append,
 *      already-current, stale rebuild, mid-description section
 *      moves to the end, idempotent), script shapes (the three
 *      scripts carry the tool name, the 40KB bound, and the CLI
 *      path), and the truncation case (a cut-off envelope throws
 *      "not valid JSON").
 *   D. Live runs against a stub `linear` CLI (a python script on
 *      disk in the test's scratch dir, pointed at by the run
 *      input's `linearCli`; the stub keeps state in a JSON file so
 *      the test asserts the report's verdict AND the on-disk
 *      outcome separately): D1 happy path (BRA-167, 4 planned
 *      tasks — all filed, parent updated, calls in order); D2
 *      dry-run (no save_issue calls, no children); D3 wish refusal
 *      (parent not found — no filings); D4 already-filed /
 *      idempotency (2 pre-seeded children are not re-filed; a
 *      re-run files nothing and does not re-update the parent);
 *      D5 plan refusal (duplicate titles — no Linear calls at
 *      all); D6 size bound (a 50KB parent JSON refuses loudly
 *      instead of crashing the host); D7 no-owner refusal (no
 *      Linear calls); D8 partial filing + recovery (the 2nd filing
 *      fails — 1 child on disk, run fails loudly; a re-run files
 *      the rest).
 *
 * Notes, stated plainly:
 * - Tests NEVER file issues to the real P-BRA-2 project. All §D
 *   runs go through the stub. The ONLY real filing is the
 *   acceptance run, driven by the lead after Quality passes
 *   (breakdown of BRA-167).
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
 *   "isError":false}}`) and the observed `get_issue` shape
 *   (`{id, uuid, title, description, url, status, statusType,
 *   archivedAt, canceledAt}`). The create-response shape is
 *   assumed to mirror it — the acceptance run is the proof.
 *
 *   DQUICKTS=$HOME/workspace/dquickts-build-minimal
 *   bun tests/test-bra210b.ts
 *   (run.sh sets DQUICKTS when it runs this in tier 1.)
 *   Exit 0 on PASS, 1 on any mismatch.
 *
 * Tier-1 delta (measured in the copy, post-BRA-211 baseline
 * 49 sections / 1956 OK): +1 section (bra210b), +194 OK — the
 * standalone count and the tier-1 delta agree (194 ` OK:` lines
 * in the copy's tier-1 bra210b.log).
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
  BREAKDOWN_LINEAR_OUTPUT_CAP,
  BREAKDOWN_LINEAR_CLI_DEFAULT,
  BREAKDOWN_KNOWN_LIMIT,
  type BreakdownInput,
  type PlannedTask,
  type ChildRef,
  type FiledTask,
} from "../workflows/library/breakdown";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BREAKDOWN = path.join(DIR, "..", "workflows", "library", "breakdown.ts");
const WORKDIR = process.env.BRA210B_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "bra210b-"));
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
    if (Date.now() > deadline) throw new Error("bra210b server did not come up");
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
  // (src/cli.ts) — earlier refused runs (D5/D6/D8) stay failed — so the
  // exit code is not a per-run signal. The per-run signal is this
  // run's own status line in the drive output.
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
// feature against the stub).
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

/** The planned split for BRA-167, authored from its scope text (the
 * launcher authors the split; the test authors this one). */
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
      breakdownId: "BRA-210B-TEST",
      issueId: "BRA-167",
      plannedTasks: BRA167_TASKS,
      ...(over as Record<string, unknown>),
    } as unknown as BreakdownInput["run"],
    launchedBy: "session-d",
    owner: "session-l1",
  };
}

// ---------------------------------------------------------------------------
// The stub `linear` CLI (python). It mirrors the real CLI's envelope
// exactly and keeps state in $LINEAR_STUB_DIR/state.json so the test
// asserts the report's verdict AND the on-disk outcome separately.
// ---------------------------------------------------------------------------
const STUB_SCRIPT = `#!/usr/bin/env python3
"""Stub linear CLI for BRA-210b §D: implements call-tool for get_issue,
list_issues, and save_issue against a JSON state file. Never touches
the real Linear workspace."""
import json, os, sys

def envelope(text, is_error=False, tool=""):
    return {"ok": True, "result": {"content": [{"text": text, "type": "text"}], "isError": is_error}, "tool_name": tool}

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
function stubLogArgv(stub: Stub): string[][] {
  const raw = fs.readFileSync(path.join(stub.dir, "log.jsonl"), "utf8");
  const out: string[][] = [];
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    try {
      out.push((JSON.parse(line) as { argv: string[] }).argv);
    } catch {
      // Ignore a torn log line.
    }
  }
  return out;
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
      check(slugs.includes("bra210b"), `INVENTORY OK: suite-inventory.json lists bra210b`);
      const runSh = fs.readFileSync(path.join(ROOT, "run.sh"), "utf8");
      check(runSh.includes("section bra210b "), `INVENTORY OK: run.sh defines section bra210b`);
      const readme = fs.readFileSync(path.join(ROOT, "workflows", "README.md"), "utf8");
      check(
        readme.includes("| breakdown | `library/breakdown.ts` | workflow | `breakdownIssue` | check |"),
        `INVENTORY OK: README §1 row exists for breakdown`,
      );
      check(readme.includes("### 1.15 `library/breakdown.ts`"), `INVENTORY OK: README §1.15 section exists`);
      check(fs.existsSync(BREAKDOWN), `INVENTORY OK: workflows/library/breakdown.ts exists`);
      check(typeof breakdownIssue === "function", `INVENTORY OK: breakdownIssue is exported as a function`);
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
    const envelope = (inner: unknown, isError = false): string =>
      JSON.stringify({
        ok: true,
        result: { content: [{ text: typeof inner === "string" ? inner : JSON.stringify(inner), type: "text" }], isError },
        tool_name: "get_issue",
      });
    const goodIssue = (): Record<string, unknown> => ({
      id: "BRA-167",
      uuid: "6688d45c-ee2c-4fe3-a2d6-def3afcbc1c4",
      title: "Presentable-doc production workflow",
      description: "parent description",
      url: BRA167_URL,
      status: "Backlog",
      statusType: "backlog",
      archivedAt: null,
      canceledAt: null,
    });
    {
      // parseLinearToolResult: valid, tool error, ok:false, malformed, no content.
      check(
        parseLinearToolResult(envelope(goodIssue())) === JSON.stringify(goodIssue()),
        `C1 OK: parseLinearToolResult unwraps a valid envelope to the inner text`,
      );
      try {
        parseLinearToolResult(envelope("Issue not found: BRA-99999", true));
        fail(`C1 OK: parseLinearToolResult throws on a tool error`);
      } catch (e) {
        check(
          (e as Error).message === "breakdown: linear tool error: Issue not found: BRA-99999",
          `C1 OK: tool error throws the exact message (got ${JSON.stringify((e as Error).message)})`,
        );
      }
      try {
        parseLinearToolResult(JSON.stringify({ ok: false, error: "boom" }));
        fail(`C1 OK: parseLinearToolResult throws when ok is false`);
      } catch (e) {
        check(
          (e as Error).message.startsWith("breakdown: linear CLI reported failure:"),
          `C1 OK: ok:false throws the reported-failure message (got ${JSON.stringify((e as Error).message.slice(0, 60))})`,
        );
      }
      try {
        parseLinearToolResult("{not json");
        fail(`C1 OK: parseLinearToolResult throws on malformed JSON`);
      } catch (e) {
        check(
          (e as Error).message.startsWith("breakdown: linear CLI output is not valid JSON:"),
          `C1 OK: malformed JSON throws the exact prefix (got ${JSON.stringify((e as Error).message.slice(0, 60))})`,
        );
      }
      try {
        parseLinearToolResult(JSON.stringify({ ok: true, result: { content: [], isError: false } }));
        fail(`C1 OK: parseLinearToolResult throws on empty content`);
      } catch (e) {
        check(
          (e as Error).message === "breakdown: linear CLI output has no content",
          `C1 OK: empty content throws the exact message (got ${JSON.stringify((e as Error).message)})`,
        );
      }
      // A truncated envelope (the head -c bound cutting mid-JSON).
      try {
        parseLinearToolResult(envelope(goodIssue()).slice(0, 100));
        fail(`C1 OK: parseLinearToolResult throws on a truncated envelope`);
      } catch (e) {
        check(
          (e as Error).message.startsWith("breakdown: linear CLI output is not valid JSON:"),
          `C1 OK: truncated envelope throws not-valid-JSON (got ${JSON.stringify((e as Error).message.slice(0, 60))})`,
        );
      }
    }
    {
      // parseLinearIssue: valid, wrapped, missing id, missing url, malformed.
      const parsed = parseLinearIssue(JSON.stringify(goodIssue()));
      check(parsed.id === "BRA-167", `C2 OK: parseLinearIssue reads the id`);
      check(parsed.url === BRA167_URL, `C2 OK: parseLinearIssue reads the url`);
      check(parsed.uuid === "6688d45c-ee2c-4fe3-a2d6-def3afcbc1c4", `C2 OK: parseLinearIssue reads the uuid`);
      check(parsed.description === "parent description", `C2 OK: parseLinearIssue reads the description`);
      check(parsed.archivedAt === null && parsed.canceledAt === null, `C2 OK: parseLinearIssue reads null archived/canceled`);
      const wrapped = parseLinearIssue(JSON.stringify({ issue: goodIssue() }));
      check(wrapped.id === "BRA-167", `C2 OK: parseLinearIssue unwraps an {issue} wrapper`);
      for (const [label, obj, want] of [
        ["missing id", { ...goodIssue(), id: undefined }, "breakdown: linear issue has no id string"],
        ["missing url", { ...goodIssue(), url: undefined }, "breakdown: linear issue has no url string"],
      ] as [string, Record<string, unknown>, string][]) {
        try {
          parseLinearIssue(JSON.stringify(obj));
          fail(`C2 OK: parseLinearIssue throws on ${label}`);
        } catch (e) {
          check((e as Error).message === want, `C2 OK: ${label} throws the exact message (got ${JSON.stringify((e as Error).message)})`);
        }
      }
      try {
        parseLinearIssue("{not json");
        fail(`C2 OK: parseLinearIssue throws on malformed JSON`);
      } catch (e) {
        check(
          (e as Error).message.startsWith("breakdown: linear issue is not valid JSON:"),
          `C2 OK: malformed JSON throws the exact prefix`,
        );
      }
      try {
        parseLinearIssue(JSON.stringify(goodIssue()).slice(0, 80));
        fail(`C2 OK: parseLinearIssue throws on a truncated issue JSON`);
      } catch (e) {
        check(
          (e as Error).message.startsWith("breakdown: linear issue is not valid JSON:"),
          `C2 OK: truncated issue JSON throws not-valid-JSON (the head -c bound refusing loudly, not crashing)`,
        );
      }
    }
    {
      // parseChildList: valid, empty, missing array, entry missing title, malformed, volume.
      const kids: ChildRef[] = [
        { id: "BRA-901", uuid: "u1", title: "Presentation-doc rubric", url: "https://linear.app/brandf/issue/BRA-901" },
        { id: "BRA-902", uuid: "u2", title: "Ad-hoc rubric loop run on the architecture page", url: "https://linear.app/brandf/issue/BRA-902" },
      ];
      const parsed = parseChildList(JSON.stringify({ issues: kids }));
      check(parsed.length === 2 && parsed[0].id === "BRA-901", `C3 OK: parseChildList reads two children`);
      check(parseChildList(JSON.stringify({ issues: [] })).length === 0, `C3 OK: parseChildList reads an empty list`);
      try {
        parseChildList(JSON.stringify({}));
        fail(`C3 OK: parseChildList throws with no issues array`);
      } catch (e) {
        check(
          (e as Error).message === "breakdown: children list has no issues array",
          `C3 OK: no issues array throws the exact message`,
        );
      }
      try {
        parseChildList(JSON.stringify({ issues: [{ id: "BRA-901", url: "https://linear.app/brandf/issue/BRA-901" }] }));
        fail(`C3 OK: parseChildList throws when a child has no title`);
      } catch (e) {
        check(
          (e as Error).message === "breakdown: children list entry has no title string",
          `C3 OK: child without a title throws the exact message`,
        );
      }
      // Volume: 1,200 children parse (the size case — the parser
      // handles volume; the trap-output bound is what refuses a
      // real over-cap payload, proved end to end in D6).
      const many = Array.from({ length: 1200 }, (_, i) => ({
        id: `BRA-${1000 + i}`,
        uuid: `u${i}`,
        title: `Task ${i}`,
        url: `https://linear.app/brandf/issue/BRA-${1000 + i}`,
      }));
      const parsedMany = parseChildList(JSON.stringify({ issues: many }));
      check(parsedMany.length === 1200, `C3 OK: parseChildList parses a 1,200-child list`);
      check(parsedMany[1199].id === "BRA-2199", `C3 OK: the 1,200th child reads correctly`);
    }
    {
      // priorityNameToValue: each name, default, unknown.
      check(priorityNameToValue(undefined) === 3, `C4 OK: no priority defaults to Medium (3)`);
      check(priorityNameToValue("Urgent") === 1, `C4 OK: Urgent maps to 1`);
      check(priorityNameToValue("High") === 2, `C4 OK: High maps to 2`);
      check(priorityNameToValue("Medium") === 3, `C4 OK: Medium maps to 3`);
      check(priorityNameToValue("Low") === 4, `C4 OK: Low maps to 4`);
      try {
        priorityNameToValue("Critical");
        fail(`C4 OK: priorityNameToValue throws on an unknown name`);
      } catch (e) {
        check(
          (e as Error).message === 'breakdown: unknown priority name: "Critical"',
          `C4 OK: unknown priority throws the exact message`,
        );
      }
    }
    {
      // validateBreakdownInput: valid + every refusal with its exact message.
      const valid = baseInput(path.join(WORKDIR, "c-valid"));
      validateBreakdownInput(valid);
      ok(`C5 OK: validateBreakdownInput accepts a valid input`);
      const cases: [string, (v: BreakdownInput) => void, string][] = [
        ["no project", (v) => { delete (v as any).project; }, "breakdown: input has no project object"],
        ["empty linearProject", (v) => { v.project.linearProject = ""; }, "breakdown: project.linearProject is empty"],
        ["empty linearTeam", (v) => { v.project.linearTeam = ""; }, "breakdown: project.linearTeam is empty"],
        ["empty workDir", (v) => { v.project.workDir = ""; }, "breakdown: project.workDir is empty"],
        ["no owner", (v) => { delete (v as any).owner; }, "breakdown: no owner in run input — the Director launches with owner set to the PM lead"],
        ["no run", (v) => { delete (v as any).run; }, "breakdown: input has no run object"],
        ["empty breakdownId", (v) => { v.run.breakdownId = ""; }, "breakdown: run.breakdownId is empty"],
        ["empty issueId", (v) => { v.run.issueId = ""; }, "breakdown: run.issueId is empty"],
        ["whitespace issueId", (v) => { v.run.issueId = "BRA 167"; }, 'breakdown: run.issueId has whitespace: "BRA 167"'],
        ["empty plannedTasks", (v) => { v.run.plannedTasks = []; }, "breakdown: run.plannedTasks is empty — a breakdown with no tasks files nothing"],
        ["task without title", (v) => { v.run.plannedTasks = [{ estimate: 3, codeArea: "x", acceptance: "y" } as any]; }, "breakdown: planned task has no title string"],
        ["task with non-integer estimate", (v) => { v.run.plannedTasks = [{ title: "T", estimate: 1.5, codeArea: "x", acceptance: "y" }]; }, 'breakdown: planned task "T" has no non-negative integer estimate'],
        ["task with negative estimate", (v) => { v.run.plannedTasks = [{ title: "T", estimate: -1, codeArea: "x", acceptance: "y" }]; }, 'breakdown: planned task "T" has no non-negative integer estimate'],
        ["task without codeArea", (v) => { v.run.plannedTasks = [{ title: "T", estimate: 3, codeArea: "", acceptance: "y" }]; }, 'breakdown: planned task "T" has no codeArea string'],
        ["task without acceptance", (v) => { v.run.plannedTasks = [{ title: "T", estimate: 3, codeArea: "x", acceptance: "" }]; }, 'breakdown: planned task "T" has no acceptance string'],
        ["duplicate titles", (v) => { v.run.plannedTasks = [BRA167_TASKS[0], { ...BRA167_TASKS[0] }]; }, 'breakdown: duplicate task title in the plan: "Presentation-doc rubric"'],
        ["unknown priority", (v) => { v.run.plannedTasks = [{ ...BRA167_TASKS[0], priority: "Critical" } as any]; }, 'breakdown: unknown priority name: "Critical"'],
      ];
      for (const [label, mutate, want] of cases) {
        const v = baseInput(path.join(WORKDIR, "c-" + label.replace(/[^a-z]+/g, "-")));
        mutate(v);
        try {
          validateBreakdownInput(v);
          fail(`C5 OK: validateBreakdownInput throws on ${label}`);
        } catch (e) {
          check((e as Error).message === want, `C5 OK: ${label} throws the exact message (got ${JSON.stringify((e as Error).message)})`);
        }
      }
    }
    {
      // buildChildDescription: full parent URL, code area, acceptance.
      const desc = buildChildDescription(BRA167_TASKS[0], BRA167_URL, "Presentable-doc production workflow");
      check(desc.includes("Parent: " + BRA167_URL), `C6 OK: the child description links the parent by full URL, never a bare key`);
      check(desc.includes("Code area: workflows/rubrics"), `C6 OK: the child description carries the code area`);
      check(desc.includes(BRA167_TASKS[0].acceptance), `C6 OK: the child description carries the acceptance criteria`);
      check(!desc.includes("BRA-167\n"), `C6 OK: the description never carries the bare key on its own line`);
    }
    {
      // buildBreakdownPlan: all-new, some already-filed, all already-filed.
      const existing: ChildRef[] = [
        { id: "BRA-901", uuid: "u1", title: "Presentation-doc rubric", url: "https://linear.app/brandf/issue/BRA-901" },
      ];
      const allNew = buildBreakdownPlan(BRA167_TASKS, []);
      check(allNew.toFile.length === 4 && allNew.alreadyFiled.length === 0, `C7 OK: no children means all four tasks are to-file`);
      const some = buildBreakdownPlan(BRA167_TASKS, existing);
      check(some.toFile.length === 3 && some.alreadyFiled.length === 1, `C7 OK: one existing child means three to-file, one already-filed`);
      check(some.alreadyFiled[0].issueId === "BRA-901" && some.alreadyFiled[0].status === "already-filed", `C7 OK: the already-filed entry keeps the existing child's id and url`);
      const allExisting = buildBreakdownPlan(BRA167_TASKS, BRA167_TASKS.map((t, i) => ({
        id: `BRA-${901 + i}`,
        uuid: `u${i}`,
        title: t.title,
        url: `https://linear.app/brandf/issue/BRA-${901 + i}`,
      })));
      check(allExisting.toFile.length === 0 && allExisting.alreadyFiled.length === 4, `C7 OK: all children existing means nothing to file`);
    }
    {
      // orderChildrenByPlan: filed-first input still renders in plan
      // order, and an all-already-filed re-run renders identically —
      // the determinism the parent section depends on (D4 re-run).
      const filed: FiledTask[] = [BRA167_TASKS[2], BRA167_TASKS[3]].map((t, i) => ({
        issueId: `BRA-${903 + i}`,
        url: `https://linear.app/brandf/issue/BRA-${903 + i}`,
        title: t.title,
        estimate: t.estimate,
        codeArea: t.codeArea,
        acceptance: t.acceptance,
        status: "filed" as const,
      }));
      const already: FiledTask[] = [BRA167_TASKS[0], BRA167_TASKS[1]].map((t, i) => ({
        issueId: `BRA-${901 + i}`,
        url: `https://linear.app/brandf/issue/BRA-${901 + i}`,
        title: t.title,
        estimate: t.estimate,
        codeArea: t.codeArea,
        acceptance: t.acceptance,
        status: "already-filed" as const,
      }));
      const ordered = orderChildrenByPlan(BRA167_TASKS, filed, already);
      check(
        ordered.map((f) => f.issueId).join(",") === "BRA-901,BRA-902,BRA-903,BRA-904",
        `C7b OK: filed-first input orders in plan order (got ${ordered.map((f) => f.issueId).join(",")})`,
      );
      const reRun = orderChildrenByPlan(BRA167_TASKS, [], [...already, ...filed.map((f) => ({ ...f, status: "already-filed" as const }))]);
      check(
        reRun.map((f) => f.issueId).join(",") === ordered.map((f) => f.issueId).join(","),
        `C7b OK: the re-run (all already-filed) renders the identical order`,
      );
    }
    {
      // buildParentDescription / strip / render: append, current, stale, move, idempotent.
      const filed: FiledTask[] = BRA167_TASKS.map((t, i) => ({
        issueId: `BRA-${901 + i}`,
        url: `https://linear.app/brandf/issue/BRA-${901 + i}`,
        title: t.title,
        estimate: t.estimate,
        codeArea: t.codeArea,
        acceptance: t.acceptance,
        status: "filed" as const,
      }));
      const section = renderBreakdownSection(filed);
      check(section.startsWith("## Breakdown\n\n"), `C8 OK: the rendered section starts with the heading`);
      check(section.includes("- [Presentation-doc rubric](https://linear.app/brandf/issue/BRA-901) — estimate 3, workflows/rubrics"), `C8 OK: the rendered section lists the first child with estimate and code area`);
      check(section.includes("- [Second presentable doc reuses the rubric + workflow](https://linear.app/brandf/issue/BRA-904) — estimate 3, workflows/library"), `C8 OK: the rendered section lists the last child`);
      const appended = buildParentDescription(BRA167_DESCRIPTION, filed);
      check(appended.changed === true, `C8 OK: a parent without the section changes`);
      check(appended.description.startsWith(BRA167_DESCRIPTION), `C8 OK: the rebuild preserves the parent description verbatim`);
      check(appended.description.includes("## Breakdown\n\n- [Presentation-doc rubric]"), `C8 OK: the rebuilt description carries the section`);
      const again = buildParentDescription(appended.description, filed);
      check(again.changed === false && again.description === appended.description, `C8 OK: rebuilding an already-current parent is a no-op`);
      const stale = buildParentDescription(appended.description, filed.slice(0, 2));
      check(stale.changed === true, `C8 OK: a parent missing two children changes`);
      check(stale.description.includes("BRA-902") && !stale.description.includes("BRA-903"), `C8 OK: the stale rebuild lists only the two current children`);
      const mid = BRA167_DESCRIPTION + "\n\n## Breakdown\n\n- [Old task](https://linear.app/brandf/issue/BRA-900) — estimate 1, x\n\n## Notes\n\nKeep these notes.\n";
      const moved = buildParentDescription(mid, filed);
      check(moved.changed === true, `C8 OK: a mid-description section changes (it moves to the end)`);
      check(moved.description.includes("## Notes\n\nKeep these notes."), `C8 OK: the move preserves the following section`);
      check(moved.description.indexOf("## Breakdown") > moved.description.indexOf("## Notes"), `C8 OK: the section is at the end after the move`);
      const movedAgain = buildParentDescription(moved.description, filed);
      check(movedAgain.changed === false, `C8 OK: the moved section is stable on the second rebuild`);
      check(stripBreakdownSection(mid).includes("## Notes") && !stripBreakdownSection(mid).includes("## Breakdown"), `C8 OK: strip removes the section and keeps the rest`);
      check(escapeLinkText("A [bracket] title") === "A \\[bracket\\] title", `C8 OK: link text escapes brackets`);
    }
    {
      // Script shapes: tool name, the 40KB bound, the CLI path, the args.
      check(BREAKDOWN_LINEAR_OUTPUT_CAP === 40000, `C9 OK: the trap-output bound is 40000`);
      const get = linearGetIssueScript("/opt/hatch/bin/linear", "BRA-167", "/w/parent.json");
      check(get.includes("call-tool --name get_issue"), `C9 OK: the get script calls get_issue`);
      check(get.includes("head -c 40000"), `C9 OK: the get script bounds its output at 40000`);
      check(get.includes("'/opt/hatch/bin/linear'"), `C9 OK: the get script carries the CLI path`);
      check(get.includes('"BRA-167"'), `C9 OK: the get script carries the issue id`);
      const list = linearListChildrenScript("/opt/hatch/bin/linear", "BRA-167", "/w/children.json");
      check(list.includes("call-tool --name list_issues"), `C9 OK: the list script calls list_issues`);
      check(list.includes('"parentId"'), `C9 OK: the list script carries parentId`);
      check(list.includes("head -c 40000"), `C9 OK: the list script bounds its output at 40000`);
      const save = linearSaveIssueScript("/opt/hatch/bin/linear", { team: "Brandf", title: "T" }, "/w/filed.json");
      check(save.includes("call-tool --name save_issue"), `C9 OK: the save script calls save_issue`);
      check(save.includes('"Brandf"') && save.includes('"T"'), `C9 OK: the save script carries the args JSON`);
      check(save.includes("head -c 40000"), `C9 OK: the save script bounds its output at 40000`);
    }
    {
      // buildBreakdownReport: verdict + notes passthrough + known limit.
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
        parentUpdated: true,
      });
      check(r.verdict === "broken-down" && r.notes.length === 0, `C10 OK: the report carries the verdict and empty notes`);
      check(r.knownLimit === BREAKDOWN_KNOWN_LIMIT, `C10 OK: the report carries the known limit verbatim`);
      const failed = buildBreakdownReport({
        breakdownId: "B1",
        issueId: "BRA-167",
        parentTitle: "",
        parentUrl: "",
        verdict: "failed",
        dryRun: false,
        planned: BRA167_TASKS,
        filed: [],
        alreadyFiled: [],
        parentUpdated: false,
        extraNotes: ["parent issue not found: BRA-99999"],
      });
      check(failed.notes.length === 1 && failed.notes[0].includes("BRA-99999"), `C10 OK: the report carries refusal notes verbatim`);
    }

    // --------------------------------------------- §D live runs (stub Linear)
    console.log("\n=== §D live runs ===");
    {
      // D1: happy path — BRA-167, 4 planned tasks, all filed, parent updated.
      const stub = makeStub("d1");
      process.env.LINEAR_STUB_DIR = stub.dir;
      const workDir = path.join(WORKDIR, "d1");
      const report = driveRun("run-bra210b-d1", baseInput(workDir, { linearCli: stub.path }));
      check(report !== null, `D1 OK: the happy-path run returns a report`);
      if (report) {
        check(report.verdict === "broken-down", `D1 OK: verdict is broken-down (got ${JSON.stringify(report.verdict)})`);
        check(report.dryRun === false, `D1 OK: dryRun is false`);
        check(Array.isArray(report.filed) && report.filed.length === 4, `D1 OK: four tasks filed (got ${JSON.stringify(report.filed?.length)})`);
        check(report.filed[0]?.issueId === "BRA-901" && report.filed[3]?.issueId === "BRA-904", `D1 OK: filed ids are BRA-901..904 in plan order`);
        check(report.filed.every((f: any) => typeof f.url === "string" && f.url.startsWith("https://linear.app/brandf/issue/BRA-")), `D1 OK: every filed task carries a full Linear URL`);
        check(report.filed[0]?.status === "filed", `D1 OK: filed tasks carry status filed`);
        check(Array.isArray(report.alreadyFiled) && report.alreadyFiled.length === 0, `D1 OK: nothing already-filed`);
        check(report.parentUpdated === true, `D1 OK: the parent was updated`);
        check(report.notes.length === 0, `D1 OK: notes are empty`);
        check(report.parentTitle.includes("Presentable-doc"), `D1 OK: the report names the parent title`);
        check(report.parentUrl === BRA167_URL, `D1 OK: the report names the parent URL`);
      }
      const tools = stubLog(stub);
      check(
        JSON.stringify(tools) === JSON.stringify(["get_issue", "list_issues", "save_issue", "save_issue", "save_issue", "save_issue", "list_issues", "save_issue"]),
        `D1 OK: the calls run in order — get, list, 4× file, verify-list, parent update (got ${JSON.stringify(tools)})`,
      );
      const argv = stubLogArgv(stub);
      const creates = argv.filter((a) => a.includes("save_issue") && !a.join(" ").includes('"id"'));
      check(creates.length === 4, `D1 OK: exactly four creates, one per task`);
      const createArgs = creates.map((a) => JSON.parse(a[a.indexOf("--arguments-json") + 1]));
      check(createArgs.every((c: any) => c.team === "Brandf" && c.project === "P-BRA-2"), `D1 OK: every create carries team Brandf and project P-BRA-2`);
      check(createArgs.every((c: any) => c.parentId === "BRA-167"), `D1 OK: every create carries parentId BRA-167`);
      check(createArgs.map((c: any) => c.estimate).join(",") === "3,5,5,3", `D1 OK: estimates ride the creates in plan order (3,5,5,3)`);
      check(createArgs.map((c: any) => c.priority).join(",") === "3,3,3,3", `D1 OK: priorities map to Medium (3)`);
      check(createArgs.every((c: any) => Array.isArray(c.links) && c.links[0]?.url === BRA167_URL), `D1 OK: every create links the parent by full URL`);
      check(createArgs.every((c: any) => typeof c.description === "string" && c.description.includes("Parent: " + BRA167_URL)), `D1 OK: every create description carries the parent URL in prose`);
      const state = stubState(stub);
      check(state.children.length === 4, `D1 OK: the stub state holds four children (on-disk outcome, separate from the report)`);
      check(state.children.every((c: any) => c.parentId === "BRA-167"), `D1 OK: every stub child names the parent`);
      check(state.parent.description.includes("## Breakdown"), `D1 OK: the parent description carries the Breakdown section`);
      check(state.parent.description.includes("BRA-904"), `D1 OK: the parent section lists the last child`);
      check(state.parent.description.startsWith(BRA167_DESCRIPTION), `D1 OK: the parent description is preserved verbatim above the section`);
    }
    {
      // D2: dry-run — the plan is reported, nothing is filed.
      const stub = makeStub("d2");
      process.env.LINEAR_STUB_DIR = stub.dir;
      const workDir = path.join(WORKDIR, "d2");
      const report = driveRun("run-bra210b-d2", baseInput(workDir, { linearCli: stub.path, dryRun: true }));
      check(report !== null, `D2 OK: the dry-run returns a report`);
      if (report) {
        check(report.verdict === "dry-run", `D2 OK: verdict is dry-run (got ${JSON.stringify(report.verdict)})`);
        check(report.dryRun === true, `D2 OK: dryRun is true`);
        check(Array.isArray(report.filed) && report.filed.length === 0, `D2 OK: nothing filed`);
        check(Array.isArray(report.planned) && report.planned.length === 4, `D2 OK: the plan is echoed (four tasks)`);
        check(report.parentUpdated === false, `D2 OK: the parent was not updated`);
      }
      check(
        JSON.stringify(stubLog(stub)) === JSON.stringify(["get_issue", "list_issues"]),
        `D2 OK: the dry-run calls only get_issue + list_issues (got ${JSON.stringify(stubLog(stub))})`,
      );
      const state = stubState(stub);
      check(state.children.length === 0, `D2 OK: the stub state holds no children`);
      check(!state.parent.description.includes("## Breakdown"), `D2 OK: the parent description is untouched`);
    }
    {
      // D3: wish refusal — the parent is not filed.
      const stub = makeStub("d3", [], { failGetIssue: true });
      process.env.LINEAR_STUB_DIR = stub.dir;
      const workDir = path.join(WORKDIR, "d3");
      const report = driveRun("run-bra210b-d3", baseInput(workDir, { linearCli: stub.path, issueId: "BRA-99999" }));
      check(report !== null, `D3 OK: the wish refusal returns a report`);
      if (report) {
        check(report.verdict === "failed", `D3 OK: verdict is failed (got ${JSON.stringify(report.verdict)})`);
        check(report.notes.some((n: string) => n.includes("parent issue not found: BRA-99999")), `D3 OK: the note names the missing parent (got ${JSON.stringify(report.notes)})`);
        check(Array.isArray(report.filed) && report.filed.length === 0, `D3 OK: nothing filed`);
      }
      check(JSON.stringify(stubLog(stub)) === JSON.stringify(["get_issue"]), `D3 OK: the refusal calls only get_issue (got ${JSON.stringify(stubLog(stub))})`);
      check(stubState(stub).children.length === 0, `D3 OK: the stub state holds no children`);
    }
    {
      // D4: already-filed / idempotency — two pre-seeded children are
      // not re-filed, and a re-run files nothing and skips the update.
      const seeded: ChildRef[] = [
        { id: "BRA-901", uuid: "stub-uuid-901", title: BRA167_TASKS[0].title, url: "https://linear.app/brandf/issue/BRA-901" },
        { id: "BRA-902", uuid: "stub-uuid-902", title: BRA167_TASKS[1].title, url: "https://linear.app/brandf/issue/BRA-902" },
      ];
      const stub = makeStub("d4", seeded);
      process.env.LINEAR_STUB_DIR = stub.dir;
      const workDir = path.join(WORKDIR, "d4");
      const report = driveRun("run-bra210b-d4", baseInput(workDir, { linearCli: stub.path }));
      check(report !== null, `D4 OK: the partial run returns a report`);
      if (report) {
        check(report.verdict === "broken-down", `D4 OK: verdict is broken-down (got ${JSON.stringify(report.verdict)})`);
        check(report.filed.length === 2, `D4 OK: two tasks filed (got ${report.filed?.length})`);
        check(report.filed[0]?.issueId === "BRA-903" && report.filed[1]?.issueId === "BRA-904", `D4 OK: the filed tasks are the two missing ones (BRA-903, BRA-904)`);
        check(report.alreadyFiled.length === 2, `D4 OK: two tasks already-filed`);
        check(report.alreadyFiled[0]?.issueId === "BRA-901" && report.alreadyFiled[1]?.issueId === "BRA-902", `D4 OK: the already-filed entries keep the seeded ids`);
        check(report.parentUpdated === true, `D4 OK: the parent was updated (the section was missing)`);
      }
      const state = stubState(stub);
      check(state.children.length === 4, `D4 OK: the stub state holds four children after the run`);
      // Re-run the same input: nothing new to file, parent already current.
      const report2 = driveRun("run-bra210b-d4b", baseInput(path.join(WORKDIR, "d4b"), { linearCli: stub.path }));
      check(report2 !== null, `D4 OK: the re-run returns a report`);
      if (report2) {
        check(report2.verdict === "broken-down", `D4 OK: the re-run verdict is broken-down`);
        check(report2.filed.length === 0, `D4 OK: the re-run files nothing`);
        check(report2.alreadyFiled.length === 4, `D4 OK: the re-run finds all four already-filed`);
        check(report2.parentUpdated === false, `D4 OK: the re-run does not re-update the parent`);
      }
      const tools2 = stubLog(stub).slice(8);
      check(!tools2.includes("save_issue"), `D4 OK: the re-run makes no save_issue calls (got ${JSON.stringify(tools2)})`);
    }
    {
      // D5: plan refusal — duplicate titles, before any Linear call.
      const stub = makeStub("d5");
      process.env.LINEAR_STUB_DIR = stub.dir;
      const workDir = path.join(WORKDIR, "d5");
      const bad = baseInput(workDir, { linearCli: stub.path });
      bad.run.plannedTasks = [BRA167_TASKS[0], { ...BRA167_TASKS[0] }];
      const out = driveExpectFail("run-bra210b-d5", bad);
      check(out.includes('duplicate task title in the plan: "Presentation-doc rubric"'), `D5 OK: the drive failure names the duplicate title (got ${JSON.stringify(out.slice(0, 300))})`);
      check(stubLog(stub).length === 0, `D5 OK: the refusal makes no Linear calls at all (got ${JSON.stringify(stubLog(stub))})`);
    }
    {
      // D6: size bound — a 50KB parent JSON refuses loudly instead of
      // crashing the host.
      const stub = makeStub("d6", [], { hugeParent: true });
      process.env.LINEAR_STUB_DIR = stub.dir;
      const workDir = path.join(WORKDIR, "d6");
      const out = driveExpectFail("run-bra210b-d6", baseInput(workDir, { linearCli: stub.path }));
      check(out.includes("parent issue output is malformed"), `D6 OK: the drive failure names the malformed parent output (got ${JSON.stringify(out.slice(0, 300))})`);
      check(out.includes("not valid JSON"), `D6 OK: the failure names the truncation (not valid JSON)`);
      check(stubState(stub).children.length === 0, `D6 OK: nothing filed after the bound refusal`);
      check(!stubLog(stub).includes("save_issue"), `D6 OK: the bound refusal makes no save_issue calls`);
    }
    {
      // D7: no-owner refusal — before any Linear call.
      const stub = makeStub("d7");
      process.env.LINEAR_STUB_DIR = stub.dir;
      const workDir = path.join(WORKDIR, "d7");
      const noOwner = baseInput(workDir, { linearCli: stub.path });
      delete (noOwner as any).owner;
      const out = driveExpectFail("run-bra210b-d7", noOwner);
      check(out.includes("no owner in run input"), `D7 OK: the drive failure names the missing owner (got ${JSON.stringify(out.slice(0, 300))})`);
      check(stubLog(stub).length === 0, `D7 OK: the refusal makes no Linear calls at all (got ${JSON.stringify(stubLog(stub))})`);
    }
    {
      // D8: partial filing + recovery — the 2nd filing fails, the run
      // fails loudly with 1 child on disk; a re-run files the rest.
      const stub = makeStub("d8", [], { failCreateNumber: 2 });
      process.env.LINEAR_STUB_DIR = stub.dir;
      const workDir = path.join(WORKDIR, "d8");
      const out = driveExpectFail("run-bra210b-d8", baseInput(workDir, { linearCli: stub.path }));
      check(out.includes("filing failed after 1 tasks"), `D8 OK: the drive failure names the filed-so-far count (got ${JSON.stringify(out.slice(0, 300))})`);
      check(out.includes("NOT rolled back"), `D8 OK: the failure names the no-rollback limit`);
      check(out.includes("BRA-901"), `D8 OK: the failure names the filed child`);
      const state = stubState(stub);
      check(state.children.length === 1 && state.children[0].id === "BRA-901", `D8 OK: exactly one child is on disk after the failure (partial filing, not rolled back)`);
      check(!state.parent.description.includes("## Breakdown"), `D8 OK: the parent was not updated after the failure`);
      // Clear the failure and re-run: the filed task is already-filed now.
      const statePath = path.join(stub.dir, "state.json");
      const cleared = { ...state, config: { ...state.config, failCreateNumber: 0 } };
      fs.writeFileSync(statePath, JSON.stringify(cleared, null, 2));
      const report = driveRun("run-bra210b-d8b", baseInput(path.join(WORKDIR, "d8b"), { linearCli: stub.path }));
      check(report !== null, `D8 OK: the recovery run returns a report`);
      if (report) {
        check(report.verdict === "broken-down", `D8 OK: the recovery verdict is broken-down`);
        check(report.filed.length === 3, `D8 OK: the recovery files the three missing tasks`);
        check(report.alreadyFiled.length === 1 && report.alreadyFiled[0]?.issueId === "BRA-901", `D8 OK: the recovery finds the first task already-filed`);
        check(report.parentUpdated === true, `D8 OK: the recovery updates the parent`);
      }
      check(stubState(stub).children.length === 4, `D8 OK: the stub state holds four children after recovery`);
    }
  } finally {
    await stopServer();
  }
  const n = FAILURES.length;
  console.log(n === 0 ? "\nPASS bra210b" : `\nFAIL bra210b: ${n} failure(s)`);
  if (n > 0) for (const f of FAILURES) console.log(`  - ${f}`);
  return n === 0 ? 0 : 1;
}

process.exit(await main());
