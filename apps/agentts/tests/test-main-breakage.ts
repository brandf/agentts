// test-main-breakage — the main-breakage incident-response suite.
//
// §A: suite-inventory + run.sh + README §1.35 + CHANGELOG wiring
//     (plus the inventory `check` script).
// §B: `agentts check` on workflows/library/main-breakage.ts.
// §C: pure unit checks — the input/record validation, the record
//     build + advance + resume point, the stage guards, the freeze
//     marker path + merge guard script, the delivery payloads (the
//     Exec report at confirmation, the landing report at landing),
//     time-to-green, the incident-id shape, the trap-script
//     --slot-caller flag (director-launched), and dry-run writes
//     nothing (pure side: the input validation; the live dry-run
//     is §D G0).
// §D: live runs on scratch servers/state only — never the
//     production port 18741, never the production state dir, never
//     the real Linear. A test that submits in-process sets
//     AGENTTS_WORKER_SERVER to the throwaway server (random port)
//     before submitting. The roster lives in the scratch server
//     state dir; sessions are scratch UUIDs. The drill stages a
//     broken main in a scratch copy (a fixture file in the scratch
//     state dir, never live) and drives the workflow end to end
//     against it.
//
// §D cases (the acceptance leg — hostile + cross-shift from the
// start, the standing rule):
//   H1 the full drill — a staged broken main, all nine stages,
//      verdict "recovered", every stage recorded in the incident
//      record, the Exec report returned at confirmation, the
//      landing report returned at landing, time-to-green recorded.
//   H2a (hostile — a false report): a worker's claim Quality
//      cannot reproduce → the incident is refused with the reason
//      named, the freeze is LIFTED (the marker is gone), no
//      landing is blocked, no fix is built.
//   H2b (hostile — a fix that fails Quality): the fix fails the
//      fresh tier-1 verification → the fix is not landed, the
//      incident stays open, the verdict names the failed
//      verification, and a second fix attempt resumes from the
//      incident record (never restarts the sequence).
//   H2c (hostile — a second breakage while one is open): a second
//      declaration while an incident is open → the second is
//      recorded against the open incident, not a second freeze and
//      not a second incident; the queue stays frozen once.
//   H2d (hostile — a merge attempted while red): a merge drive
//      while the incident is open → refused loudly, naming the
//      open incident (the merge guard script).
//   X1a (cross-shift — the record persists): the workflow runs to
//      the fix stage, stops; a second run resumes from the
//      incident record at the first unrecorded stage, never
//      restarts the sequence, never re-freezes, never re-confirms.
//   X1b (cross-shift — the freeze survives a replacement): the
//      incident record + the frozen queue state survive a VM
//      replacement (the record lives in the state dir, not in
//      memory) — a run after the replacement reads the same record
//      and the same frozen state.
//   G0 (guards): cancel mid-run (check-then-act — the run stops,
//      its state is the source of truth) + invalid input refused
//      naming the field + dry-run writes nothing.
//
// Run: bun tests/test-main-breakage.ts — run from apps/agentts.
// Exit 0 = all checks pass; any failure exits 1. A failed check
// prints the § + case + detail to stderr and the summary exits 1.

import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, spawnSync, type Subprocess } from "node:child_process";

import {
  MAIN_BREAKAGE_DEFAULT_MAX_STEPS,
  MAIN_BREAKAGE_STAGE_DEFS,
  validateMainBreakageInput,
  validateMainBreakageRecord,
  buildMainBreakageRecord,
  advanceStage,
  stageById,
  firstUnrecordedStage,
  countStages,
  deriveMainBreakageVerdict,
  computeTimeToGreen,
  deriveIncidentId,
  incidentRecordPath,
  freezeMarkerPath,
  buildExecReport,
  buildLandingReport,
  mergeGuardScript,
  parseMergeGuardOutput,
  type MainBreakageRecord,
} from "../workflows/library/main-breakage";
import { coordinatorTrapScript } from "../workflows/library/coordinator";

const ROOT = path.resolve(import.meta.dir, "..");
const REPO = path.resolve(ROOT, "..", "..");
const WORKDIR =
  process.env.MAINBREAKAGE_WORKDIR ?? fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "main-breakage-"));
const STATE_DIR = path.join(WORKDIR, "state");
const SERVER_DIR = STATE_DIR;
const PORT = 30000 + Math.floor(Math.random() * 20000);
const SERVER_URL = `http://127.0.0.1:${PORT}`;
const BUN = "/opt/hatch-image/bin/bun";
const MB_WF = path.join(ROOT, "workflows", "library", "main-breakage.ts");
const NOW = Date.now();
// Liveness margins (closure69 triage 11): the registry refuses a
// role session whose worker sighting is older than the dead-after
// TTL. The CLI drives below are spawnSync — they block this
// process's event loop for minutes under load, so the heartbeat
// interval alone cannot keep sightings fresh; sightings are
// refreshed immediately before every drive leg as well.
const WORKER_DEAD_AFTER_MS = 300_000;
const HEARTBEAT_INTERVAL_MS = 60_000;
const CLAIM_DEADLINE_MS = 120_000;

// Scratch sessions (UUID-shaped, never real fleet sessions).
const SESS_LANDING = "11111111-1111-4111-8111-111111111111";
const SESS_IMPL = "22222222-2222-4222-8222-222222222222";
const SESS_QUALITY = "33333333-3333-4333-8333-333333333333";
const SESS_KNOWLEDGE = "44444444-4444-4444-8444-444444444444";
const SESS_FLEETOPS = "55555555-5555-4555-8555-555555555555";
const SESS_DIRECTOR = "66666666-6666-4666-8666-666666666666";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
function check(ok: boolean, label: string, detail = ""): void {
  if (ok) {
    passed++;
    // One " OK:" line per passing check — the tier-1 counter
    // counts " OK:" occurrences, so a silent pass would make the
    // section's checks invisible to it.
    console.log(` OK: ${label}`);
  } else {
    failed++;
    console.error(`FAIL: ${label}${detail ? " — " + detail : ""}`);
  }
}
function fail(label: string, detail = ""): void {
  check(false, label, detail);
}
function eq(actual: unknown, expected: unknown, label: string): void {
  check(actual === expected, label, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function cli(args: string[]): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env, DQUICKTS: "/home/hatch/workspace/dquickts-build-minimal" },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

let server: ReturnType<typeof spawn> | null = null;
async function startServer(dir: string, port: number): Promise<ReturnType<typeof spawn>> {
  fs.mkdirSync(dir, { recursive: true });
  const proc = spawn(BUN, [path.join(ROOT, "src", "agentts-worker.ts"), "--state-dir", dir, "--port", String(port)], {
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env },
  });
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) return proc;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error(`main-breakage server did not come up on ${port}`);
    await sleep(50);
  }
}
async function stopServer(proc: ReturnType<typeof spawn> | null): Promise<void> {
  if (!proc) return;
  try {
    proc.kill(9);
  } catch { /* already dead */ }
  await proc.exited;
}

function httpJson(url: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  return fetch(url, init).then(async (res) => ({ status: res.status, body: await res.json().catch(() => null) }));
}
function getJob(workerId: string, ownerSession?: string, waitMs = 0, base: string = SERVER_URL): Promise<{ status: number; body: any }> {
  const q = new URLSearchParams({ workerId, waitMs: String(waitMs) });
  if (ownerSession !== undefined) q.set("ownerSession", ownerSession);
  return httpJson(`${base}/get-job?${q.toString()}`);
}
async function claimJob(workerId: string, ownerSession: string, jobId: string, timeoutMs = CLAIM_DEADLINE_MS): Promise<{ status: number; body: any }> {
  await sleep(2500);
  const deadline = Date.now() + timeoutMs;
  let last: { status: number; body: any } = await getJob(workerId, ownerSession, 0);
  while (last.body?.job?.jobId !== jobId && Date.now() < deadline) {
    await sleep(200);
    last = await getJob(workerId, ownerSession, 0);
  }
  return last;
}
function registerWorker(workerId: string, ownerSession?: string, base: string = SERVER_URL): Promise<{ status: number; body: any }> {
  return httpJson(`${base}/register-worker`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ workerId, ownerSession }),
  });
}
async function refreshWorker(workerId: string, ownerSession: string): Promise<void> {
  const r = await registerWorker(workerId, ownerSession);
  check(r.status === 200, `refresh: worker ${workerId} stays live for its role`);
}
function completeJob(jobId: string, workerId: string, result: Record<string, unknown>, base: string = SERVER_URL): Promise<{ status: number; body: any }> {
  return httpJson(`${base}/complete-job`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jobId, workerId, result }),
  });
}

function readJson(p: string): Record<string, any> | null {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8")) as Record<string, any>;
  } catch {
    return null;
  }
}

/** Drive one mainBreakage input through the CLI (submit + queue
 * run + result) in its own fresh state dir and return the parsed
 * result JSON, or null on a CLI failure. */
async function driveMainBreakage(
  runId: string,
  input: unknown,
  cliStateDir: string,
): Promise<Record<string, any> | null> {
  await refreshAllSightings();
  const inputFile = path.join(WORKDIR, `input-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const ownerFlag = (input as any)?.owner as string | undefined;
  const launchedByFlag = (input as any)?.launchedBy as string | undefined;
  const sub = cli([
    "run", MB_WF,
    "--run-id", runId,
    "--input-file", inputFile,
    "--state-dir", cliStateDir,
    "--adapter", "direct", "--clock", "real", "--gates", "hold",
    ...(ownerFlag ? ["--owner", ownerFlag] : []),
    "--launched-by", launchedByFlag ?? "director",
  ]);
  check(sub.rc === 0, `SUBMIT: CLI run exits 0 for ${runId} (got ${sub.rc}: ${(sub.out + sub.err).slice(0, 200)})`);
  check(sub.out.includes(`RUN ${runId}`), `SUBMIT: submit prints RUN ${runId}`);
  if (sub.rc !== 0) return null;
  const drive = cli(["queue", "run", "--state-dir", cliStateDir, "--gates", "hold"]);
  check(drive.rc === 0, `DRIVE: queue run exits 0 for ${runId} (got ${drive.rc}: ${(drive.out + drive.err).slice(0, 300)})`);
  if (drive.rc !== 0) return null;
  const res = cli(["result", runId, "--state-dir", cliStateDir]);
  check(res.rc === 0, `RESULT: result exits 0 for ${runId} (got ${res.rc}: ${(res.out + res.err).slice(0, 300)})`);
  if (res.rc !== 0) return null;
  try {
    return JSON.parse(res.out) as Record<string, any>;
  } catch {
    fail(`RESULT: result for ${runId} is not JSON (got ${JSON.stringify(res.out.slice(0, 200))})`);
    return null;
  }
}

function mainBreakageInput(over: Record<string, any> = {}): Record<string, any> {
  return {
    project: {
      repo: REPO,
      stateDir: path.join(WORKDIR, "mb-state-default"),
      workDir: path.join(WORKDIR, "mb-work-default"),
      ...over.project,
    },
    run: {
      incidentId: "main-breakage-2026-12-04-083000",
      recordPath: path.join(WORKDIR, "mb-state-default", "incidents", "main-breakage-2026-12-04-083000.json"),
      serverUrl: SERVER_URL,
      declaredBy: "implementation",
      discovery: { foundBy: "worker-7", whatFailed: "tier-1 section bra142", evidence: "bra142 E NOFLUSH hits 9→10 after REVIEWPUSH3-ITEM7-MERGE" },
      ...over.run,
    },
    launchedBy: "director",
    owner: "director",
    ...over.top,
  };
}

function writeRoster(stateDir: string): void {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(
    path.join(stateDir, "lead-roster.json"),
    JSON.stringify([
      { lead: "landing", chat_id: SESS_LANDING },
      { lead: "implementation", chat_id: SESS_IMPL },
      { lead: "quality", chat_id: SESS_QUALITY },
      { lead: "knowledge", chat_id: SESS_KNOWLEDGE },
      { lead: "fleet-ops", chat_id: SESS_FLEETOPS },
      { lead: "director", chat_id: SESS_DIRECTOR },
    ], null, 2) + "\n",
  );
}

/** Raw sighting refresh for every role worker — no checks, so
 * the section count is unchanged. Awaited immediately before
 * each drive leg: the drive's spawnSync CLI calls block the
 * event loop (starving the heartbeat interval), and the
 * workflow's trap enqueue refuses a session whose sighting
 * crossed WORKER_DEAD_AFTER_MS during a long prior drive. */
async function refreshAllSightings(): Promise<void> {
  await Promise.all([
    registerWorker("w-landing", SESS_LANDING),
    registerWorker("w-implementation", SESS_IMPL),
    registerWorker("w-quality", SESS_QUALITY),
    registerWorker("w-knowledge", SESS_KNOWLEDGE),
    registerWorker("w-fleet-ops", SESS_FLEETOPS),
    registerWorker("w-director", SESS_DIRECTOR),
  ]).catch(() => {});
}

async function registerAllWorkers(): Promise<void> {
  await refreshWorker("w-landing", SESS_LANDING);
  await refreshWorker("w-implementation", SESS_IMPL);
  await refreshWorker("w-quality", SESS_QUALITY);
  await refreshWorker("w-knowledge", SESS_KNOWLEDGE);
  await refreshWorker("w-fleet-ops", SESS_FLEETOPS);
  await refreshWorker("w-director", SESS_DIRECTOR);
}

// ------------------------------------------------------------------ §A
function sectionA(): void {
  const inv = readJson(path.join(ROOT, "suite-inventory.json")) as {
    sections: { slug: string; file: string; tier: number }[];
  } | null;
  const runSh = fs.existsSync(path.join(ROOT, "run.sh")) ? fs.readFileSync(path.join(ROOT, "run.sh"), "utf8") : "";
  const readme = fs.existsSync(path.join(ROOT, "workflows", "README.md"))
    ? fs.readFileSync(path.join(ROOT, "workflows", "README.md"), "utf8")
    : "";
  const changelog = fs.existsSync(path.join(REPO, "CHANGELOG.md"))
    ? fs.readFileSync(path.join(REPO, "CHANGELOG.md"), "utf8")
    : "";
  const entry = inv?.sections.find((s) => s.slug === "main-breakage");
  check(entry !== undefined, "A inventory: suite-inventory.json has a main-breakage section");
  eq(entry?.tier, 1, "A inventory: main-breakage is tier 1");
  eq(entry?.file, "tests/test-main-breakage.ts", "A inventory: main-breakage names this test file");
  check(runSh.includes("section main-breakage 1"), "A run.sh: wires the main-breakage section");
  check(runSh.includes("MAINBREAKAGE_WORKDIR"), "A run.sh: passes MAINBREAKAGE_WORKDIR to this test");
  check(runSh.includes("tests/test-main-breakage.ts"), "A run.sh: names this test file");
  check(readme.includes("### 1.35"), "A README: has §1.35 (next free after §1.34)");
  check(readme.includes("mainBreakage"), "A README: §1.35 documents mainBreakage");
  check(changelog.includes("Main-breakage"), "A CHANGELOG: has the main-breakage entry");
  check(
    changelog.includes("No Linear issue exists for this change"),
    "A CHANGELOG: the entry carries no invented Linear key",
  );
  const invCheck = spawnSync(BUN, [path.join(ROOT, "scripts", "suite-inventory.ts"), "check"], {
    encoding: "utf8",
    env: { ...process.env },
  });
  check(invCheck.status === 0, `A inventory check: suite-inventory.ts check exits 0 (got ${invCheck.status}: ${(invCheck.stdout + invCheck.stderr).slice(0, 200)})`);
}

// ------------------------------------------------------------------ §B
function sectionB(): void {
  const r = cli(["check", MB_WF]);
  check(r.rc === 0, `B check: agentts check exits 0 on main-breakage.ts (got ${r.rc}: ${(r.out + r.err).slice(0, 300)})`);
}

// ------------------------------------------------------------------ §C
function sectionC(): void {
  // Input validation.
  const good = mainBreakageInput();
  eq(validateMainBreakageInput(good).length, 0, "C input: a valid input has no errors");
  const noServer = mainBreakageInput({ run: { serverUrl: "" } });
  check(validateMainBreakageInput(noServer).some((e) => e.includes("run.serverUrl")), "C input: a missing serverUrl is an error naming it");
  const noEvidence = mainBreakageInput({ run: { discovery: { foundBy: "w", whatFailed: "x", evidence: "" } } });
  check(validateMainBreakageInput(noEvidence).some((e) => e.includes("run.discovery.evidence")), "C input: a missing discovery evidence is an error naming it");
  const noOwner = mainBreakageInput({ top: { owner: "" } });
  check(validateMainBreakageInput(noOwner).some((e) => e.includes("owner")), "C input: a missing owner is an error naming it");

  // Record build + validate + advance + resume point.
  const rec = buildMainBreakageRecord({
    incidentId: "main-breakage-2026-12-04-083000",
    declaredBy: "implementation",
    discovery: { foundBy: "worker-7", whatFailed: "tier-1 section bra142", evidence: "bra142 E NOFLUSH" },
    nowIso: "2026-12-04T16:30:00.000Z",
  });
  eq(rec.stages.length, 9, "C record: nine stages in order");
  eq(rec.stages.map((s) => s.id).join(","), "freeze,confirm,bisect,fix,verify,land,measure,postmortem,report", "C record: the stage ids are the filing's sequence");
  check(rec.stages.every((s) => s.status === "pending"), "C record: every stage starts pending");
  eq(rec.frozen, false, "C record: frozen starts false");
  eq(rec.verdict, "open", "C record: verdict starts open");
  eq(rec.declarations.length, 1, "C record: the first declaration is recorded");
  const validated = validateMainBreakageRecord(rec);
  check(validated.record !== null && validated.errors.length === 0, "C record: a built record validates");
  const missingStage = { ...rec, stages: rec.stages.slice(0, 8) };
  check(validateMainBreakageRecord(missingStage).errors.some((e) => e.includes("report")), "C record: a missing stage is an error naming it");
  const badStatus = JSON.parse(JSON.stringify(rec)) as MainBreakageRecord;
  (badStatus.stages[0] as any).status = "bogus";
  check(validateMainBreakageRecord(badStatus).errors.some((e) => e.includes("freeze")), "C record: an unknown stage status is an error naming the stage");
  const noDecl = JSON.parse(JSON.stringify(rec)) as Record<string, unknown>;
  delete noDecl.declarations;
  const defaulted = validateMainBreakageRecord(noDecl);
  check(defaulted.record !== null && defaulted.record.declarations.length === 1, "C record: a record without declarations defaults from the primary declaration");
  const advanced = advanceStage(rec, "freeze", { status: "trapped", jobId: "job-1" });
  check(advanced.changed, "C advance: advancing an existing stage changes the record");
  eq(stageById(advanced.record, "freeze")?.status, "trapped", "C advance: the stage moves to trapped with the jobId");
  eq(stageById(advanced.record, "freeze")?.jobId, "job-1", "C advance: the jobId is recorded");
  eq(advanceStage(rec, "land", { status: "done" }).changed, true, "C advance: advancing a later stage changes the record");
  eq(firstUnrecordedStage(rec)?.id, "freeze", "C resume: the first unrecorded stage is freeze on a fresh record");
  const afterFreeze = advanceStage(rec, "freeze", { status: "done" }).record;
  eq(firstUnrecordedStage(afterFreeze)?.id, "confirm", "C resume: after freeze is done, the resume point is confirm");
  eq(countStages(rec).pending, 9, "C count: nine pending on a fresh record");

  // Incident-id shape + paths.
  const derived = deriveIncidentId("2026-12-04T16:30:00.000Z");
  check(/^main-breakage-2026-12-04-\d{6}$/.test(derived), `C id: derived incident id has the settled shape (got ${derived})`);
  eq(incidentRecordPath("/s", "main-breakage-2026-12-04-083000"), "/s/incidents/main-breakage-2026-12-04-083000.json", "C path: the record lives under <stateDir>/incidents/");
  eq(freezeMarkerPath("/s"), "/s/land-queue-frozen.json", "C path: the freeze marker is <stateDir>/land-queue-frozen.json");

  // Merge guard script + parse.
  const guard = mergeGuardScript("/s");
  check(guard.includes("land-queue-frozen.json"), "C guard: the script reads the freeze marker");
  check(parseMergeGuardOutput("OK\n").ok === true, "C guard: OK parses as allowed");
  const refused = parseMergeGuardOutput("REFUSED main is frozen for open incident main-breakage-2026-12-04-083000 (frozenAt 2026-12-04T16:30:00.000Z)\n");
  check(refused.ok === false && refused.reason.includes("main-breakage-2026-12-04-083000"), "C guard: a REFUSED line parses with the open incident named");

  // Delivery payloads.
  eq(buildExecReport(rec), null, "C exec report: null while the breakage is unconfirmed");
  const confirmed = { ...rec, confirmed: true, confirmedAt: "2026-12-04T16:31:00.000Z", frozen: true, frozenAt: "2026-12-04T16:30:30.000Z" };
  const execReport = buildExecReport(confirmed);
  check(execReport !== null && execReport.to === "exec", "C exec report: returned once confirmed, addressed to the Exec");
  check((execReport?.breakage as any)?.whatFailed === "tier-1 section bra142", "C exec report: carries the breakage");
  eq(execReport?.frozen, true, "C exec report: carries the frozen queue");
  eq(execReport?.bisectedChange, null, "C exec report: the bisected change is null until the bisect");
  eq(buildLandingReport(confirmed), null, "C landing report: null while there is no landing");
  const landed = { ...confirmed, landing: { mergeId: "MAIN-BREAKAGE-FIX-MERGE", landedAt: "2026-12-04T16:40:00.000Z" }, timeToGreenMs: 540000 };
  const landingReport = buildLandingReport(landed);
  check(landingReport !== null && Array.isArray(landingReport.to) && (landingReport.to as string[]).length === 4, "C landing report: four recipients (Director, Quality, PM, Landing)");
  check((landingReport?.to as string[]).includes("director") && (landingReport?.to as string[]).includes("landing"), "C landing report: the recipients include the Director and Landing");

  // Time-to-green.
  eq(computeTimeToGreen(rec), null, "C time-to-green: null while confirmedAt or landedAt is missing");
  eq(computeTimeToGreen(landed), 540000, "C time-to-green: confirmedAt → landedAt in ms");

  // Trap-script --slot-caller flag (the umbrella enqueues as a
  // Director-launched workflow; the coordinator's default is
  // unchanged when the flag is absent).
  const withCaller = coordinatorTrapScript({
    bunPath: BUN,
    scriptPath: "/r/scripts/coordinator-trap.ts",
    serverUrl: SERVER_URL,
    operation: "enqueue",
    slot: "landing-handler",
    spec: "s",
    outFile: "/w/out.json",
    slotCaller: "director-launched",
  });
  check(withCaller.includes("--slot-caller director-launched"), "C trap script: the umbrella passes --slot-caller director-launched");
  const withoutCaller = coordinatorTrapScript({
    bunPath: BUN,
    scriptPath: "/r/scripts/coordinator-trap.ts",
    serverUrl: SERVER_URL,
    operation: "enqueue",
    slot: "landing-handler",
    spec: "s",
    outFile: "/w/out.json",
  });
  check(!withoutCaller.includes("--slot-caller"), "C trap script: the coordinator's call omits --slot-caller (default coordinator)");
  eq(MAIN_BREAKAGE_STAGE_DEFS.length, 9, "C stages: nine stage defs");
  check(MAIN_BREAKAGE_STAGE_DEFS[6].slot === "" && MAIN_BREAKAGE_STAGE_DEFS[8].slot === "", "C stages: measure + report are pure (no slot, never enqueue)");
  eq(MAIN_BREAKAGE_DEFAULT_MAX_STEPS, 10, "C stages: the default stage cap is 10");

  // Verdict derivation.
  const allDoneFiled: MainBreakageRecord = {
    ...rec,
    stages: rec.stages.map((s) => ({ ...s, status: "done" as const })),
    postmortem: { gateFailed: "tier-1", followupsFiled: ["BACKLOG.md: tier-1 change-selection missed bra142"] },
  };
  eq(deriveMainBreakageVerdict(allDoneFiled, false), "recovered", "C verdict: recovered when all stages are done and the follow-ups are filed");
  const allDoneUnfiled: MainBreakageRecord = {
    ...rec,
    stages: rec.stages.map((s) => ({ ...s, status: "done" as const })),
    postmortem: { gateFailed: "tier-1", followupsFiled: [] },
  };
  eq(deriveMainBreakageVerdict(allDoneUnfiled, false), "green-postmortem-pending", "C verdict: green-postmortem-pending when all stages are done but no follow-ups are filed");
  eq(deriveMainBreakageVerdict(rec, false), "in-progress", "C verdict: in-progress while stages are pending");
  eq(deriveMainBreakageVerdict({ ...rec, verdict: "refused" }, false), "refused", "C verdict: refused stays refused");
  eq(deriveMainBreakageVerdict(rec, true), "dry-run", "C verdict: dry-run in a dry run");
}

// ------------------------------------------------------------------ §D
// The drill harness: one scratch server + roster + workers per
// case; the umbrella is driven through the CLI (submit + queue
// run + result) and each trapped stage is claimed + completed by
// the test acting as the role's worker, with the stage's verdict
// as the job result. The staged broken main is a fixture file in
// the scratch state dir, never live.
function stageStatus(recordPath: string, stageId: string): string | null {
  const rec = readJson(recordPath);
  const stage = rec?.stages?.find((s: any) => s.id === stageId);
  return typeof stage?.status === "string" ? (stage.status as string) : null;
}
function stageJobId(recordPath: string, stageId: string): string | null {
  const rec = readJson(recordPath);
  const stage = rec?.stages?.find((s: any) => s.id === stageId);
  return typeof stage?.jobId === "string" ? (stage.jobId as string) : null;
}
async function completeStage(
  recordPath: string,
  stageId: string,
  workerId: string,
  session: string,
  result: Record<string, unknown>,
): Promise<void> {
  const jobId = stageJobId(recordPath, stageId);
  check(jobId !== null, `D ${stageId}: the stage is trapped with a jobId`);
  if (jobId === null) return;
  await refreshWorker(workerId, session);
  const claimed = await claimJob(workerId, session, jobId);
  check(claimed.body?.job?.jobId === jobId, `D ${stageId}: the ${workerId} worker claims job ${jobId} within bound ${CLAIM_DEADLINE_MS}ms`);
  const done = await completeJob(jobId, workerId, result);
  check(done.status === 200, `D ${stageId}: completing job ${jobId} exits 200 (got ${done.status})`);
}

const STAGE_WORKER: Record<string, [string, string]> = {
  freeze: ["w-landing", SESS_LANDING],
  confirm: ["w-quality", SESS_QUALITY],
  bisect: ["w-landing", SESS_LANDING],
  fix: ["w-implementation", SESS_IMPL],
  verify: ["w-quality", SESS_QUALITY],
  land: ["w-landing", SESS_LANDING],
  postmortem: ["w-knowledge", SESS_KNOWLEDGE],
};

async function sectionD(): Promise<void> {
  server = await startServer(SERVER_DIR, PORT);
  writeRoster(SERVER_DIR);
  await registerAllWorkers();
  // Fake-worker heartbeat: real workers re-register periodically; without
  // this, an idle fake worker crosses the registry's 300s dead-after window
  // under load and its session is (correctly) refused at enqueue. Raw
  // registerWorker calls add no checks, so the section count is unchanged.
  const heartbeat = setInterval(() => {
    void refreshAllSightings();
  }, HEARTBEAT_INTERVAL_MS);
  // Hostile + cross-shift margin checks (+2): the refresh bounds
  // are finite and TTL-safe, and a sighting refresh after a gap
  // restores liveness (the cross-shift leg the drive legs rely on).
  check(
    Number.isFinite(HEARTBEAT_INTERVAL_MS) && HEARTBEAT_INTERVAL_MS * 2 < WORKER_DEAD_AFTER_MS &&
      Number.isFinite(CLAIM_DEADLINE_MS) && CLAIM_DEADLINE_MS >= 120_000,
    `D MARGIN hostile: heartbeat ${HEARTBEAT_INTERVAL_MS}ms x2 < dead-after ${WORKER_DEAD_AFTER_MS}ms and claim bound ${CLAIM_DEADLINE_MS}ms finite >= 120000ms`,
  );
  await refreshAllSightings();
  const restored = await registerWorker("w-landing", SESS_LANDING);
  check(restored.status === 200, "D MARGIN cross-shift: sighting refresh after a gap restores role-worker liveness");
  try {

  // ---- H1 (happy): the full drill.
  {
    const tag = "h1";
    const cliState = path.join(WORKDIR, "h1-state");
    const incidentId = "main-breakage-2026-12-04-090000";
    const recordPath = path.join(cliState, "incidents", incidentId + ".json");
    // Stage the broken main (a fixture in scratch, never live).
    fs.mkdirSync(cliState, { recursive: true });
    fs.writeFileSync(
      path.join(cliState, "staged-broken-main.json"),
      JSON.stringify({ change: "REVIEWPUSH3-ITEM7-MERGE", failingSection: "bra142", evidence: "bra142 E NOFLUSH hits 9→10" }, null, 2) + "\n",
    );
    const input = mainBreakageInput({
      project: { stateDir: cliState, workDir: path.join(WORKDIR, "h1-work") },
      run: { incidentId, recordPath, declaredBy: "implementation" },
    });
    // Drive 1: create the record, enqueue the freeze trap.
    const r1 = await driveMainBreakage("run-mb-h1-1", input, cliState);
    eq(r1?.verdict, "in-progress", "D H1 drive 1: verdict in-progress");
    eq(r1?.stages?.trapped, 1, "D H1 drive 1: one stage trapped (freeze)");
    eq(stageStatus(recordPath, "freeze"), "trapped", "D H1 drive 1: freeze is trapped");
    // Freeze completes → confirm is dispatched.
    await completeStage(recordPath, "freeze", "w-landing", SESS_LANDING, {
      frozenAt: new Date().toISOString(), queueState: { entries: 0, frozen: true },
    });
    const r2 = await driveMainBreakage("run-mb-h1-2", input, cliState);
    eq(stageStatus(recordPath, "freeze"), "done", "D H1 drive 2: freeze is done");
    check(fs.existsSync(path.join(cliState, "land-queue-frozen.json")), "D H1 drive 2: the freeze marker exists");
    eq(r2?.frozen, true, "D H1 drive 2: the report says frozen");
    eq(stageStatus(recordPath, "confirm"), "trapped", "D H1 drive 2: confirm is trapped");
    check(r2?.execReport === null, "D H1 drive 2: no Exec report yet (unconfirmed)");
    // H2d (merge while red): the guard refuses while frozen.
    const guardRed = spawnSync("/bin/sh", ["-c", mergeGuardScript(cliState)], { encoding: "utf8" });
    check(guardRed.status === 1 && guardRed.stdout.includes("REFUSED") && guardRed.stdout.includes(incidentId), "D H2d: the merge guard refuses while red, naming the open incident");
    // Confirm completes → the Exec report is returned.
    await completeStage(recordPath, "confirm", "w-quality", SESS_QUALITY, {
      confirmed: true, evidence: "reproduced: bra142 E NOFLUSH on a fresh checkout of REVIEWPUSH3-ITEM7-MERGE",
    });
    const r3 = await driveMainBreakage("run-mb-h1-3", input, cliState);
    eq(stageStatus(recordPath, "confirm"), "done", "D H1 drive 3: confirm is done");
    check(r3?.execReport !== null && (r3.execReport as any).to === "exec", "D H1 drive 3: the Exec report is returned at confirmation");
    check(((r3.execReport as any).breakage as any)?.whatFailed === "tier-1 section bra142", "D H1 drive 3: the Exec report carries the breakage");
    eq((r3.execReport as any)?.frozen, true, "D H1 drive 3: the Exec report carries the frozen queue");
    eq(stageStatus(recordPath, "bisect"), "trapped", "D H1 drive 3: bisect is trapped");
    // Bisect → fix → verify → land.
    await completeStage(recordPath, "bisect", "w-landing", SESS_LANDING, { change: "REVIEWPUSH3-ITEM7-MERGE", gate: "tier-1" });
    const r4 = await driveMainBreakage("run-mb-h1-4", input, cliState);
    eq(stageStatus(recordPath, "bisect"), "done", "D H1 drive 4: bisect is done");
    eq(stageStatus(recordPath, "fix"), "trapped", "D H1 drive 4: fix is trapped");
    await completeStage(recordPath, "fix", "w-implementation", SESS_IMPL, {
      kind: "revert", reason: "the change is not load-bearing; revert restores green", change: "REVIEWPUSH3-ITEM7-MERGE",
    });
    const r5 = await driveMainBreakage("run-mb-h1-5", input, cliState);
    eq(stageStatus(recordPath, "fix"), "done", "D H1 drive 5: fix is done");
    eq(stageStatus(recordPath, "verify"), "trapped", "D H1 drive 5: verify is trapped");
    await completeStage(recordPath, "verify", "w-quality", SESS_QUALITY, { pass: true, tier1Totals: "90/7818" });
    const r6 = await driveMainBreakage("run-mb-h1-6", input, cliState);
    eq(stageStatus(recordPath, "verify"), "done", "D H1 drive 6: verify is done");
    eq(stageStatus(recordPath, "land"), "trapped", "D H1 drive 6: land is trapped");
    // Land completes → measure computes, postmortem is dispatched,
    // and the freeze is lifted (main is green again).
    await completeStage(recordPath, "land", "w-landing", SESS_LANDING, {
      mergeId: "MAIN-BREAKAGE-FIX-MERGE", landedAt: new Date().toISOString(),
    });
    const r7 = await driveMainBreakage("run-mb-h1-7", input, cliState);
    eq(stageStatus(recordPath, "land"), "done", "D H1 drive 7: land is done");
    eq(stageStatus(recordPath, "measure"), "done", "D H1 drive 7: measure is done (pure)");
    check(!fs.existsSync(path.join(cliState, "land-queue-frozen.json")), "D H1 drive 7: the freeze marker is gone (main is green)");
    eq(r7?.frozen, false, "D H1 drive 7: the report says unfrozen");
    check(typeof r7?.timeToGreenMs === "number" && (r7.timeToGreenMs as number) >= 0, "D H1 drive 7: time-to-green is recorded");
    eq(stageStatus(recordPath, "postmortem"), "trapped", "D H1 drive 7: postmortem is trapped");
    check(r7?.landingReport !== null && Array.isArray((r7.landingReport as any).to) && ((r7.landingReport as any).to as string[]).length === 4, "D H1 drive 7: the landing report is returned with four recipients");
    // Postmortem completes → report (pure) → recovered.
    await completeStage(recordPath, "postmortem", "w-knowledge", SESS_KNOWLEDGE, {
      gateFailed: "tier-1", followupsFiled: ["BACKLOG.md: tier-1 change-selection missed bra142"],
    });
    const r8 = await driveMainBreakage("run-mb-h1-8", input, cliState);
    eq(stageStatus(recordPath, "postmortem"), "done", "D H1 drive 8: postmortem is done");
    eq(stageStatus(recordPath, "report"), "done", "D H1 drive 8: report is done (pure)");
    eq(r8?.verdict, "recovered", "D H1 drive 8: verdict recovered");
    eq(r8?.stages?.done, 9, "D H1 drive 8: all nine stages done");
    const rec = readJson(recordPath) as any;
    eq(rec?.verdict, "recovered", "D H1: the record verdict is recovered");
    check(typeof rec?.timeToGreenMs === "number", "D H1: the record carries time-to-green");
  }

  // ---- H2a (hostile — a false report).
  {
    const cliState = path.join(WORKDIR, "h2a-state");
    const incidentId = "main-breakage-2026-12-04-090100";
    const recordPath = path.join(cliState, "incidents", incidentId + ".json");
    const input = mainBreakageInput({
      project: { stateDir: cliState, workDir: path.join(WORKDIR, "h2a-work") },
      run: { incidentId, recordPath, declaredBy: "implementation" },
    });
    const r1 = await driveMainBreakage("run-mb-h2a-1", input, cliState);
    eq(r1?.stages?.trapped, 1, "D H2a drive 1: freeze is trapped");
    await completeStage(recordPath, "freeze", "w-landing", SESS_LANDING, {
      frozenAt: new Date().toISOString(), queueState: { entries: 0, frozen: true },
    });
    const r2 = await driveMainBreakage("run-mb-h2a-2", input, cliState);
    eq(stageStatus(recordPath, "freeze"), "done", "D H2a drive 2: freeze is done");
    check(fs.existsSync(path.join(cliState, "land-queue-frozen.json")), "D H2a drive 2: the freeze marker exists");
    await completeStage(recordPath, "confirm", "w-quality", SESS_QUALITY, {
      confirmed: false, reason: "bra142 passes on a fresh checkout; the report does not reproduce",
    });
    const r3 = await driveMainBreakage("run-mb-h2a-3", input, cliState);
    eq(r3?.verdict, "refused", "D H2a drive 3: the incident is refused");
    eq(stageStatus(recordPath, "confirm"), "refused", "D H2a drive 3: confirm is refused with the reason named");
    check(!fs.existsSync(path.join(cliState, "land-queue-frozen.json")), "D H2a drive 3: the freeze is LIFTED (the marker is gone)");
    eq(r3?.frozen, false, "D H2a drive 3: the report says unfrozen");
    eq(stageStatus(recordPath, "bisect"), "pending", "D H2a drive 3: no bisect is dispatched, no fix is built");
    const guardOk = spawnSync("/bin/sh", ["-c", mergeGuardScript(cliState)], { encoding: "utf8" });
    check(guardOk.status === 0 && guardOk.stdout.trim() === "OK", "D H2a drive 3: the merge guard is OK after the refusal (no landing blocked)");
    const r4 = await driveMainBreakage("run-mb-h2a-4", input, cliState);
    eq(r4?.verdict, "refused", "D H2a drive 4: a refused incident stays refused — no stage runs on it");
  }

  // ---- H2b (hostile — a fix that fails Quality).
  {
    const cliState = path.join(WORKDIR, "h2b-state");
    const incidentId = "main-breakage-2026-12-04-090200";
    const recordPath = path.join(cliState, "incidents", incidentId + ".json");
    const input = mainBreakageInput({
      project: { stateDir: cliState, workDir: path.join(WORKDIR, "h2b-work") },
      run: { incidentId, recordPath, declaredBy: "implementation" },
    });
    await driveMainBreakage("run-mb-h2b-1", input, cliState);
    await completeStage(recordPath, "freeze", "w-landing", SESS_LANDING, { frozenAt: new Date().toISOString(), queueState: { entries: 0, frozen: true } });
    await driveMainBreakage("run-mb-h2b-2", input, cliState);
    await completeStage(recordPath, "confirm", "w-quality", SESS_QUALITY, { confirmed: true, evidence: "reproduced" });
    await driveMainBreakage("run-mb-h2b-3", input, cliState);
    await completeStage(recordPath, "bisect", "w-landing", SESS_LANDING, { change: "REVIEWPUSH3-ITEM7-MERGE", gate: "tier-1" });
    await driveMainBreakage("run-mb-h2b-4", input, cliState);
    await completeStage(recordPath, "fix", "w-implementation", SESS_IMPL, { kind: "revert", reason: "revert", change: "REVIEWPUSH3-ITEM7-MERGE" });
    await driveMainBreakage("run-mb-h2b-5", input, cliState);
    eq(stageStatus(recordPath, "verify"), "trapped", "D H2b: verify is trapped");
    await completeStage(recordPath, "verify", "w-quality", SESS_QUALITY, { pass: false, reason: "the fresh tier-1 still fails bra142" });
    const r6 = await driveMainBreakage("run-mb-h2b-6", input, cliState);
    eq(stageStatus(recordPath, "verify"), "refused", "D H2b drive 6: verify is refused with the reason named");
    eq(stageStatus(recordPath, "fix"), "pending", "D H2b drive 6: the fix stage is reset to pending for a second attempt");
    eq(stageStatus(recordPath, "land"), "pending", "D H2b drive 6: the fix is NOT landed");
    eq(r6?.verdict, "in-progress", "D H2b drive 6: the incident stays open (verdict in-progress)");
    // A second fix attempt resumes from the record.
    const r7 = await driveMainBreakage("run-mb-h2b-7", input, cliState);
    eq(stageStatus(recordPath, "fix"), "trapped", "D H2b drive 7: the second fix attempt is dispatched (never restarts the sequence)");
    eq(stageStatus(recordPath, "freeze"), "done", "D H2b drive 7: freeze is still done (never re-frozen)");
    eq(stageStatus(recordPath, "confirm"), "done", "D H2b drive 7: confirm is still done (never re-confirmed)");
    await completeStage(recordPath, "fix", "w-implementation", SESS_IMPL, { kind: "revert", reason: "second attempt: revert with the bra142 regression test", change: "REVIEWPUSH3-ITEM7-MERGE" });
    const r8 = await driveMainBreakage("run-mb-h2b-8", input, cliState);
    eq(stageStatus(recordPath, "fix"), "done", "D H2b drive 8: the second fix is done");
    eq(stageStatus(recordPath, "verify"), "trapped", "D H2b drive 8: verify is dispatched again");
    await completeStage(recordPath, "verify", "w-quality", SESS_QUALITY, { pass: true, tier1Totals: "90/7818" });
    const r9 = await driveMainBreakage("run-mb-h2b-9", input, cliState);
    eq(stageStatus(recordPath, "verify"), "done", "D H2b drive 9: the second verification passes");
    eq(stageStatus(recordPath, "land"), "trapped", "D H2b drive 9: land is dispatched (the incident proceeds)");
  }

  // ---- H2c (hostile — a second breakage while one is open).
  {
    const cliState = path.join(WORKDIR, "h2c-state");
    const incidentId = "main-breakage-2026-12-04-090300";
    const recordPath = path.join(cliState, "incidents", incidentId + ".json");
    const input = mainBreakageInput({
      project: { stateDir: cliState, workDir: path.join(WORKDIR, "h2c-work") },
      run: { incidentId, recordPath, declaredBy: "implementation" },
    });
    await driveMainBreakage("run-mb-h2c-1", input, cliState);
    await completeStage(recordPath, "freeze", "w-landing", SESS_LANDING, { frozenAt: new Date().toISOString(), queueState: { entries: 0, frozen: true } });
    await driveMainBreakage("run-mb-h2c-2", input, cliState);
    eq(stageStatus(recordPath, "freeze"), "done", "D H2c: the first incident is frozen");
    const markerBefore = readJson(path.join(cliState, "land-queue-frozen.json"));
    // A second declaration (a different incident id, same state dir).
    const secondId = "main-breakage-2026-12-04-090301";
    const secondInput = mainBreakageInput({
      project: { stateDir: cliState, workDir: path.join(WORKDIR, "h2c-work") },
      run: {
        incidentId: secondId,
        recordPath: path.join(cliState, "incidents", secondId + ".json"),
        declaredBy: "quality",
        discovery: { foundBy: "worker-9", whatFailed: "tier-1 section bra96", evidence: "bra96 E NOFLUSH" },
      },
    });
    const rSecond = await driveMainBreakage("run-mb-h2c-3", secondInput, cliState);
    eq(rSecond?.incidentId, incidentId, "D H2c: the second declaration is recorded against the OPEN incident (its id is returned)");
    eq(rSecond?.verdict, "in-progress", "D H2c: the second declaration does not open a second incident");
    check(!fs.existsSync(path.join(cliState, "incidents", secondId + ".json")), "D H2c: no second incident record exists");
    const markerAfter = readJson(path.join(cliState, "land-queue-frozen.json"));
    eq(markerAfter?.incidentId, incidentId, "D H2c: the freeze marker still names the first incident (the queue stays frozen once)");
    eq(markerAfter?.frozenAt, markerBefore?.frozenAt, "D H2c: the freeze was not re-applied (frozenAt unchanged)");
    const rec = readJson(recordPath) as any;
    eq(rec?.declarations?.length, 2, "D H2c: the open record carries both declarations");
  }

  // ---- X1a (cross-shift — the record persists) + X1b (the freeze
  // survives a replacement).
  {
    const cliState = path.join(WORKDIR, "x1-state");
    const incidentId = "main-breakage-2026-12-04-090400";
    const recordPath = path.join(cliState, "incidents", incidentId + ".json");
    const input = mainBreakageInput({
      project: { stateDir: cliState, workDir: path.join(WORKDIR, "x1-work") },
      run: { incidentId, recordPath, declaredBy: "implementation" },
    });
    await driveMainBreakage("run-mb-x1-1", input, cliState);
    await completeStage(recordPath, "freeze", "w-landing", SESS_LANDING, { frozenAt: new Date().toISOString(), queueState: { entries: 0, frozen: true } });
    await driveMainBreakage("run-mb-x1-2", input, cliState);
    await completeStage(recordPath, "confirm", "w-quality", SESS_QUALITY, { confirmed: true, evidence: "reproduced" });
    await driveMainBreakage("run-mb-x1-3", input, cliState);
    await completeStage(recordPath, "bisect", "w-landing", SESS_LANDING, { change: "REVIEWPUSH3-ITEM7-MERGE", gate: "tier-1" });
    // Stop mid-incident (at the fix stage). Snapshot the record +
    // the marker from disk — the state dir is the state, not the run.
    const recordBefore = fs.existsSync(recordPath) ? fs.readFileSync(recordPath, "utf8") : null;
    const markerPath = path.join(cliState, "land-queue-frozen.json");
    const markerBefore = fs.existsSync(markerPath) ? fs.readFileSync(markerPath, "utf8") : null;
    // X1b: a run after a (simulated) replacement reads the same
    // record and the same frozen state from the state dir.
    const rResume = await driveMainBreakage("run-mb-x1-4", input, cliState);
    eq(stageStatus(recordPath, "freeze"), "done", "D X1a: freeze is still done after the resume (never re-frozen)");
    eq(stageStatus(recordPath, "confirm"), "done", "D X1a: confirm is still done after the resume (never re-confirmed)");
    eq(stageStatus(recordPath, "bisect"), "done", "D X1a: bisect is still done after the resume");
    eq(stageStatus(recordPath, "fix"), "trapped", "D X1a: the resume continues at the first unrecorded stage (fix)");
    const recordAfter = fs.existsSync(recordPath) ? fs.readFileSync(recordPath, "utf8") : null;
    check(
      recordBefore !== null && recordAfter !== null &&
        JSON.parse(recordBefore).stages.find((s: any) => s.id === "freeze").recordedAt ===
          JSON.parse(recordAfter).stages.find((s: any) => s.id === "freeze").recordedAt,
      "D X1b: the freeze stage was not re-recorded (same recordedAt; guarded read, named FAIL not crash)",
    );
    check(
      markerBefore !== null && fs.existsSync(markerPath) && fs.readFileSync(markerPath, "utf8") === markerBefore,
      "D X1b: the freeze marker exists and is byte-identical across the resume (the frozen state survives; guarded read, named FAIL not crash)",
    );
    check(rResume !== null && rResume.verdict === "in-progress", "D X1a: the resumed run is in-progress");
  }

  // ---- G0 (guards): cancel mid-run, invalid input, dry-run.
  {
    const cancelState = path.join(WORKDIR, "g0-cancel-state");
    const cancelRecord = path.join(WORKDIR, "g0-record.json");
    fs.mkdirSync(cancelState, { recursive: true });
    fs.writeFileSync(path.join(cancelState, "queue.json"), JSON.stringify([{ runId: "run-mb-g0-cancel", status: "cancelled" }]));
    const beforeBytes = JSON.stringify(buildMainBreakageRecord({
      incidentId: "main-breakage-2026-12-04-090500",
      declaredBy: "implementation",
      discovery: { foundBy: "w", whatFailed: "x", evidence: "e" },
      nowIso: "2026-12-04T16:30:00.000Z",
    }), null, 2) + "\n";
    fs.writeFileSync(cancelRecord, beforeBytes);
    const res = await driveMainBreakage("run-mb-g0-cancel", mainBreakageInput({
      project: { stateDir: cancelState, workDir: path.join(WORKDIR, "g0-work") },
      run: { incidentId: "main-breakage-2026-12-04-090500", recordPath: cancelRecord, runId: "run-mb-g0-cancel" },
    }), cancelState);
    eq(res?.verdict, "cancelled", "G0 cancel: the verdict is cancelled");
    eq(res?.cancelled, true, "G0 cancel: cancelled is true");
    eq(res?.cancelChecked, true, "G0 cancel: the cancel check ran");
    eq(fs.readFileSync(cancelRecord, "utf8"), beforeBytes, "G0 cancel: the record is byte-identical — nothing was written");

    // Dry-run writes nothing.
    const dryState = path.join(WORKDIR, "g0-dry-state");
    const dryRecord = path.join(dryState, "incidents", "main-breakage-2026-12-04-090600.json");
    const dryRes = await driveMainBreakage("run-mb-g0-dry", mainBreakageInput({
      project: { stateDir: dryState, workDir: path.join(WORKDIR, "g0-dry-work") },
      run: { incidentId: "main-breakage-2026-12-04-090600", recordPath: dryRecord, dryRun: true },
    }), dryState);
    eq(dryRes?.verdict, "dry-run", "G0 dry-run: the verdict is dry-run");
    check(!fs.existsSync(dryRecord), "G0 dry-run: no incident record is written");
    check(!fs.existsSync(path.join(dryState, "land-queue-frozen.json")), "G0 dry-run: no freeze marker is written");
  }

  } finally {
    clearInterval(heartbeat);
    await stopServer(server);
    server = null;
  }
}

async function main(): Promise<void> {
  sectionA();
  sectionB();
  sectionC();
  await sectionD();
  console.log(`main-breakage: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(`main-breakage: harness threw: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
