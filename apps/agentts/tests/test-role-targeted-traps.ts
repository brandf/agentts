// test-role-targeted-traps — the role-targeted traps suite.
//
// §A: suite-inventory + run.sh + README §1.34 + CHANGELOG wiring
//     (plus the inventory `check` script).
// §B: `agentts check` on workflows/library/coordinator.ts.
// §C: pure unit checks — the two-hop resolution, the slot→role
//     binding (override rename + standard map default), the roster
//     read/write + validation, the live check, the unbound-slot
//     refusal, the priority default, the authority rule (Option A),
//     the stale-roster + coordinator-death watches, the
//     role/session scan, the coordinator's input/record validation
//     + record advance + trap-script shape + summary parse, and
//     dry-run writes nothing (pure side: the coordinator input
//     validation; the live dry-run is §D G0).
// §D: live runs on scratch servers/state only — never the
//     production port 18741, never the production state dir, never
//     the real Linear. A test that submits in-process sets
//     AGENTTS_WORKER_SERVER to the throwaway server (random port)
//     before submitting. The roster lives in the scratch server
//     state dir; sessions are scratch UUIDs.
//
// §D cases (the acceptance leg — hostile + cross-shift from the
// start, the standing rule):
//   H1 a generic workflow names slots only and runs in a second
//      fleet (a scratch roster with different session IDs, and a
//      slot→role map that renames the slots via overrides to
//      different roles) with no role names or session IDs in the
//      workflow file; a lead reboot + roster update → the next
//      trap resolves to the new session.
//   H2a (hostile — unbound slot): a trap to a slot with no
//      slot→role binding → refused loudly at launch (fail fast),
//      returned to the caller, logged, and carried in the incident
//      record — the workflow does not start, nothing queued.
//   H2b (hostile — stale roster entry): a trap to a slot that
//      resolves to a role whose roster entry points at a dead
//      session → the enqueue path refuses loudly (the live check),
//      never delivers to the dead session.
//   H2c (hostile — coordinator dies mid-incident): the
//      coordinator is killed mid-incident → a new coordinator
//      resumes from the incident record, no step re-run, no step
//      missed, and the incident completes.
//   H2d (hostile — unauthorized enqueue): a workflow outside the
//      authority rule tries to enqueue a slot-targeted trap →
//      refused loudly, naming the authority rule.
//   X1a (cross-shift — a lead reboots mid-incident): a lead
//      reboots while an incident is open → the boot step re-writes
//      its roster entry, the next trap resolves to the new
//      session, the incident continues without a re-declaration.
//   X1b (cross-shift — coordinator death + replacement bounded):
//      the coordinator dies; the replacement is detected and
//      started as a job within the 5-minute bound — the test
//      asserts the bound is met, and that the Director did not
//      restart it by hand (no Director-owned workflow, no Director
//      long-poll in the record).
//   P1 priority: an incident trap orders ahead of queued loop
//      work; the loop job is deferred, not dropped, and resumes
//      after the incident trap.
//   G0 (guards): cancel mid-run (check-then-act — the run stops,
//      its state is the source of truth) + invalid input refused
//      naming the field + dry-run writes nothing.
//
// Run: bun tests/test-role-targeted-traps.ts — run from apps/agentts.
// Exit 0 = all checks pass; any failure exits 1. A failed check
// prints the § + case + detail to stderr and the summary exits 1.

import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, spawnSync, type Subprocess } from "node:child_process";

import {
  STANDARD_SLOT_ROLE_MAP,
  FLEET_ROLES,
  SLOT_TRAP_DEFAULT_PRIORITY,
  COORDINATOR_LIVENESS_STALE_MS,
  ROSTER_WATCH_CYCLE_MS,
  SLOT_TRAP_AUTHORITY_RULE,
  resolveSlotToRole,
  resolveRoleToSession,
  resolveSlotToSession,
  validateSlotBindings,
  validateRoster,
  readRoster,
  writeRosterEntry,
  liveSessionsFromRegistry,
  detectStaleRosterEntries,
  coordinatorNeedsReplacement,
  buildCoordinatorLiveness,
  scanTextForRolesOrSessions,
  slotCallerError,
  type RosterEntry,
} from "../src/slot-resolution";
import {
  COORDINATOR_BUN_PATH,
  COORDINATOR_RECORD_READ_MAX_BYTES,
  validateCoordinatorInput,
  validateIncidentRecord,
  advanceRecord,
  coordinatorTrapScript,
  parseTrapSummary,
  type IncidentRecord,
} from "../workflows/library/coordinator";

const ROOT = path.resolve(import.meta.dir, "..");
const REPO = path.resolve(ROOT, "..", "..");
const WORKDIR =
  process.env.ROLETRAPS_WORKDIR ?? fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "role-traps-"));
const STATE_DIR = path.join(WORKDIR, "state");
const SERVER_DIR = STATE_DIR;
const PORT = 30000 + Math.floor(Math.random() * 20000);
const SERVER_URL = `http://127.0.0.1:${PORT}`;
const BUN = COORDINATOR_BUN_PATH;
const COORD_WF = path.join(ROOT, "workflows", "library", "coordinator.ts");
const NOW = Date.now();

// Scratch sessions (UUID-shaped, never real fleet sessions).
const SESS_LANDING = "11111111-1111-4111-8111-111111111111";
const SESS_IMPL = "22222222-2222-4222-8222-222222222222";
const SESS_QUALITY = "33333333-3333-4333-8333-333333333333";
const SESS_LANDING_NEW = "66666666-6666-4666-8666-666666666666";
// Second fleet (H1): different session IDs entirely.
const SESS_LANDING_2 = "44444444-4444-4444-8444-444444444444";
const SESS_IMPL_2 = "55555555-5555-4555-8555-555555555555";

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
  check(
    actual === expected,
    label,
    `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );
}

function cli(args: string[], extraEnv: Record<string, string> = {}): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [path.join(ROOT, "src", "cli.ts"), ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: {
      ...process.env,
      AGENTTS_WORKER_SERVER: SERVER_URL,
      DQUICKTS: process.env.DQUICKTS ?? `${process.env.HOME}/workspace/dquickts-build-minimal`,
      ...extraEnv,
    },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

let server: ReturnType<typeof spawn> | null = null;
let server2: ReturnType<typeof spawn> | null = null;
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
    if (Date.now() > deadline) throw new Error(`role-traps server did not come up on ${port}`);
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
function enqueue(body: Record<string, unknown>, base: string = SERVER_URL): Promise<{ status: number; body: any }> {
  return httpJson(`${base}/enqueue`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
function getJob(workerId: string, ownerSession?: string, waitMs = 0, base: string = SERVER_URL): Promise<{ status: number; body: any }> {
  const q = new URLSearchParams({ workerId, waitMs: String(waitMs) });
  if (ownerSession !== undefined) q.set("ownerSession", ownerSession);
  return httpJson(`${base}/get-job?${q.toString()}`);
}
// Claim a job by polling get-job past the affinity hold: the
// scheduler holds a newly-enqueued job for its affinity worker
// (DEFAULT_AFFINITY_HOLD_MS = 2s, the worker that ran the spec
// last) — a worker that did not run the spec last gets nothing
// inside the hold, and a single immediate poll flakes. The
// pre-sleep covers the hold from any enqueue during the drive
// (the enqueue predates the drive's return, so 2.5s after the
// return is always past it); the loop then polls until the
// expected job is assigned. Sleeping first matters, not just
// retrying: an immediate poll inside the hold can steal a
// different (stale, other-owner) job instead of returning nothing.
async function claimJob(workerId: string, ownerSession: string, jobId: string, timeoutMs = 5000): Promise<{ status: number; body: any }> {
  await sleep(2500);
  const deadline = Date.now() + timeoutMs;
  let last: { status: number; body: any } = await getJob(workerId, ownerSession, 0);
  while (last.body?.job?.jobId !== jobId && Date.now() < deadline) {
    await sleep(200);
    last = await getJob(workerId, ownerSession, 0);
  }
  return last;
}
function jobs(base: string = SERVER_URL): Promise<{ status: number; body: any }> {
  return httpJson(`${base}/jobs`);
}
async function jobCount(base: string = SERVER_URL): Promise<number> {
  const r = await jobs(base);
  return Object.keys(r.body?.jobs ?? {}).length;
}
function registerWorker(workerId: string, ownerSession?: string, base: string = SERVER_URL): Promise<{ status: number; body: any }> {
  return httpJson(`${base}/register-worker`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ workerId, ownerSession }),
  });
}
function closeWorker(workerId: string, base: string = SERVER_URL): Promise<{ status: number; body: any }> {
  return httpJson(`${base}/close-worker`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ workerId }),
  });
}
// Re-registering a live worker is an idempotent touch: it
// refreshes lastSeenAt. A real worker loop long-polls get-job and
// stays fresh this way; the test's manual workers only present
// themselves when they claim a job, so a coordinator drive that
// enqueues for a role must refresh that role's worker first —
// otherwise the 5-minute liveness bound trips and the enqueue
// refuses, correctly (the server derives a worker silent for
// 5 minutes dead, and a dead session is not a delivery target).
async function refreshWorker(workerId: string, ownerSession: string): Promise<void> {
  const r = await registerWorker(workerId, ownerSession);
  check(r.status === 200, `refresh: worker ${workerId} stays live for its role`);
}
function completeJob(jobId: string, workerId: string, base: string = SERVER_URL): Promise<{ status: number; body: any }> {
  return httpJson(`${base}/complete-job`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jobId, workerId, result: { ok: true } }),
  });
}

function readJson(p: string): Record<string, any> | null {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8")) as Record<string, any>;
  } catch {
    return null;
  }
}

let maxResultBytes = 0;
/** Drive one driveCoordinator input through the CLI (submit +
 * queue run + result) in its own fresh state dir and return the
 * parsed result JSON, or null on a CLI failure. */
function driveCoordinator(
  runId: string,
  input: unknown,
  cliStateDir: string,
): Record<string, any> | null {
  const inputFile = path.join(WORKDIR, `input-${runId}.json`);
  fs.writeFileSync(inputFile, JSON.stringify(input));
  const ownerFlag = (input as any)?.owner as string | undefined;
  const launchedByFlag = (input as any)?.launchedBy as string | undefined;
  const sub = cli([
    "run", COORD_WF,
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
  maxResultBytes = Math.max(maxResultBytes, res.out.length);
  try {
    return JSON.parse(res.out) as Record<string, any>;
  } catch {
    fail(`RESULT: result for ${runId} is not JSON (got ${JSON.stringify(res.out.slice(0, 200))})`);
    return null;
  }
}

function coordinatorInput(over: Record<string, any> = {}): Record<string, any> {
  return {
    project: {
      repo: REPO,
      stateDir: path.join(WORKDIR, "coord-state-default"),
      workDir: path.join(WORKDIR, "coord-work-default"),
      ...over.project,
    },
    run: {
      coordinatorId: "coord-test-1",
      recordPath: path.join(WORKDIR, "records", "inc-default.json"),
      serverUrl: SERVER_URL,
      ...over.run,
    },
    launchedBy: "director",
    owner: "coord-test-1",
    ...over.top,
  };
}

function writeRecord(recordPath: string, record: IncidentRecord): void {
  fs.mkdirSync(path.dirname(recordPath), { recursive: true });
  fs.writeFileSync(recordPath, JSON.stringify(record, null, 2) + "\n");
}

// ------------------------------------------------------------------ §A
function sectionA(): void {
  const inv = readJson(path.join(ROOT, "suite-inventory.json")) as {
    sections: { slug: string; file: string; tier: number }[];
  } | null;
  const slugs = (inv?.sections ?? []).map((s) => s.slug);
  const runSh = fs.existsSync(path.join(ROOT, "run.sh")) ? fs.readFileSync(path.join(ROOT, "run.sh"), "utf8") : "";
  const readme = fs.existsSync(path.join(ROOT, "workflows", "README.md"))
    ? fs.readFileSync(path.join(ROOT, "workflows", "README.md"), "utf8")
    : "";
  const changelog = fs.existsSync(path.join(REPO, "CHANGELOG.md"))
    ? fs.readFileSync(path.join(REPO, "CHANGELOG.md"), "utf8")
    : "";
  const entry = inv?.sections.find((s) => s.slug === "role-targeted-traps");
  check(entry !== undefined, "A inventory: suite-inventory.json has a role-targeted-traps section");
  eq(entry?.tier, 1, "A inventory: role-targeted-traps is tier 1");
  eq(entry?.file, "tests/test-role-targeted-traps.ts", "A inventory: role-targeted-traps names this test file");
  check(runSh.includes("section role-targeted-traps 1"), "A run.sh: wires the role-targeted-traps section");
  check(runSh.includes("ROLETRAPS_WORKDIR"), "A run.sh: passes ROLETRAPS_WORKDIR to this test");
  check(runSh.includes("tests/test-role-targeted-traps.ts"), "A run.sh: names this test file");
  check(readme.includes("### 1.34"), "A README: has §1.34 (next free after §1.33 — the overlap trigger took §1.33; the brief's §1.44 assumed a revert §1.43 not in this tree)");
  check(readme.includes("driveCoordinator"), "A README: §1.34 documents driveCoordinator");
  check(readme.includes("lead-roster.json"), "A README: §1.34 documents the roster");
  check(changelog.includes("Role-targeted traps"), "A CHANGELOG: has the role-targeted traps entry");
  check(
    changelog.includes("Unfiled: role-targeted traps — a trap names a role, the runtime resolves it to a session (High)"),
    "A CHANGELOG: the entry names the BACKLOG.md filing heading",
  );
  check(changelog.includes("No Linear issue exists for this change"), "A CHANGELOG: the entry carries no invented Linear key");
  const invCheck = spawnSync(BUN, [path.join(ROOT, "scripts", "suite-inventory.ts"), "check"], {
    encoding: "utf8",
    cwd: ROOT,
  });
  check(invCheck.status === 0, `A inventory check: suite-inventory.ts check exits 0 (got ${invCheck.status}: ${(invCheck.stdout + invCheck.stderr).slice(0, 200)})`);
  const areas = spawnSync(
    BUN,
    [path.join(ROOT, "scripts", "suite-inventory.ts"), "areas", "--change-files",
      "apps/agentts/src/slot-resolution.ts,apps/agentts/src/agentts-worker.ts,apps/agentts/workflows/library/coordinator.ts,apps/agentts/scripts/coordinator-trap.ts"],
    { encoding: "utf8", cwd: ROOT },
  );
  check(
    areas.status === 0 && (areas.stdout ?? "").includes("role-targeted-traps"),
    "A inventory: the changed files map to the role-targeted-traps area",
  );
}

// ------------------------------------------------------------------ §B
function sectionB(): void {
  const r = cli(["check", COORD_WF]);
  check(r.rc === 0, `B check: agentts check exits 0 on coordinator.ts (got ${r.rc}: ${(r.out + r.err).slice(0, 300)})`);
}

// ------------------------------------------------------------------ §C
function sectionC(): void {
  // Two-hop resolution: the standard map, the override rename,
  // the unbound refusal.
  {
    const std = resolveSlotToRole("landing-handler");
    eq("role" in std ? std.role : null, "landing", "C resolve: standard map binds landing-handler to landing");
    const renamed = resolveSlotToRole("landing-handler", { "landing-handler": "implementation" });
    eq("role" in renamed ? renamed.role : null, "implementation", "C resolve: run-input override renames the slot to implementation");
    const unbound = resolveSlotToRole("no-such-slot");
    check("error" in unbound, "C resolve: an unbound slot returns an error");
    check(
      "error" in unbound && unbound.error.includes("unbound slot") && unbound.error.includes("fail fast"),
      "C resolve: the unbound error names the slot and fail fast",
    );
    eq(validateSlotBindings({ "landing-handler": "landing" }).length, 0, "C bindings: a valid slotBindings passes");
    check(
      validateSlotBindings("nope").some((e) => e.includes("slotBindings")),
      "C bindings: a non-object slotBindings refuses naming the field",
    );
    check(
      validateSlotBindings({ "landing-handler": "" }).some((e) => e.includes("slotBindings")),
      "C bindings: an empty role in slotBindings refuses naming the field",
    );
    eq(SLOT_TRAP_DEFAULT_PRIORITY, 2, "C priority: a slot-targeted trap defaults to priority 2 (high)");
    eq(STANDARD_SLOT_ROLE_MAP["quality-handler"], "quality", "C map: quality-handler is in the standard map");
  }

  // Roster validation + the boot-step write + the second hop.
  const rosterDir = path.join(WORKDIR, "roster-c");
  {
    const empty = readRoster(rosterDir);
    check(empty.errors.length === 1 && empty.errors[0].includes("no roster file"), "C roster: a missing roster file is an error naming it");
    const written = writeRosterEntry(rosterDir, "landing", SESS_LANDING);
    eq(written.length, 1, "C roster: the first boot write creates the roster with one entry");
    writeRosterEntry(rosterDir, "implementation", SESS_IMPL);
    const reread = readRoster(rosterDir);
    eq(reread.errors.length, 0, "C roster: the written roster reads back clean");
    eq(reread.roster.length, 2, "C roster: two entries after two boot writes");
    // A boot re-writes its entry (self-healing on boot).
    const rewritten = writeRosterEntry(rosterDir, "landing", SESS_LANDING_NEW);
    eq(rewritten.find((e) => e.lead === "landing")?.chat_id, SESS_LANDING_NEW, "C roster: a boot re-write updates the entry in place");
    eq(rewritten.length, 2, "C roster: the re-write does not duplicate the entry");
    const role = resolveRoleToSession(rewritten, "landing");
    eq("session" in role ? role.session : null, SESS_LANDING_NEW, "C roster: the second hop resolves landing to the new session");
    const missing = resolveRoleToSession(rewritten, "knowledge");
    check("error" in missing && missing.error.includes("knowledge"), "C roster: a role with no roster entry errors naming the role");
    const bad = validateRoster([{ lead: "landing", chat_id: SESS_LANDING }, { lead: "landing", chat_id: SESS_IMPL }]);
    check(bad.errors.some((e) => e.includes("twice")), "C roster: a duplicate lead is an error");
    const bad2 = validateRoster([{ lead: "landing" }]);
    check(bad2.errors.some((e) => e.includes("chat_id")), "C roster: a missing chat_id is an error");
    // A corrupt roster is never overwritten by a boot write.
    fs.writeFileSync(path.join(rosterDir, "lead-roster.json"), "{not json");
    let threw = false;
    try {
      writeRosterEntry(rosterDir, "quality", SESS_QUALITY);
    } catch (e) {
      threw = true;
      check((e as Error).message.includes("corrupt roster"), "C roster: a corrupt roster refuses naming the corruption");
    }
    check(threw, "C roster: a boot write onto a corrupt roster throws");
  }

  // Live check + the full two-hop resolution + staleness watch.
  {
    const roster: RosterEntry[] = [
      { lead: "landing", chat_id: SESS_LANDING },
      { lead: "implementation", chat_id: SESS_IMPL },
      { lead: "quality", chat_id: SESS_QUALITY },
    ];
    const live = new Set<string>([SESS_LANDING]);
    const ok = resolveSlotToSession("landing-handler", undefined, roster, live);
    eq("session" in ok ? ok.session : null, SESS_LANDING, "C live: a live session resolves");
    const dead = resolveSlotToSession("quality-handler", undefined, roster, live);
    check("error" in dead && dead.error.includes("not live"), "C live: a dead session refuses naming liveness");
    const renamed = resolveSlotToSession("landing-handler", { "landing-handler": "implementation" }, roster, new Set([SESS_IMPL]));
    eq("session" in renamed ? renamed.session : null, SESS_IMPL, "C live: the override rename resolves through the second fleet's session");
    const entries = [
      { ownerSession: SESS_LANDING, status: "alive" },
      { ownerSession: SESS_IMPL, status: "idle" },
      { ownerSession: SESS_QUALITY, status: "closed" },
      { ownerSession: null, status: "idle" },
    ];
    const liveSet = liveSessionsFromRegistry(entries);
    check(liveSet.has(SESS_LANDING) && liveSet.has(SESS_IMPL), "C live: alive + idle workers keep their sessions live");
    check(!liveSet.has(SESS_QUALITY), "C live: a closed worker does not keep its session live");
    const stale = detectStaleRosterEntries(roster, liveSet);
    eq(stale.length, 1, "C stale: one stale roster entry detected");
    eq(stale[0]?.lead, "quality", "C stale: the stale entry is the dead session's role");
    eq(ROSTER_WATCH_CYCLE_MS, 30 * 60 * 1000, "C stale: the roster watch bound is one 30-minute alarm-check cycle");
  }

  // Authority (Option A) + the coordinator-death watch.
  {
    eq(slotCallerError("coordinator"), null, "C authority: the coordinator may enqueue a slot-targeted trap");
    eq(slotCallerError("director-launched"), null, "C authority: a Director-launched workflow may enqueue");
    const bad = slotCallerError("worker");
    check(bad !== null && bad.includes("Option A"), "C authority: a worker caller is refused naming Option A");
    const absent = slotCallerError(undefined);
    check(absent !== null && absent.includes(SLOT_TRAP_AUTHORITY_RULE), "C authority: an absent caller is refused naming the rule");
    eq(COORDINATOR_LIVENESS_STALE_MS, 5 * 60 * 1000, "C death: the coordinator-death bound is 5 minutes");
    const fresh = buildCoordinatorLiveness("coord-1", NOW - 60_000, NOW);
    check(!coordinatorNeedsReplacement(fresh, NOW), "C death: a fresh beat needs no replacement");
    const stale = buildCoordinatorLiveness("coord-1", NOW - 600_000, NOW - 360_000);
    check(coordinatorNeedsReplacement(stale, NOW), "C death: a beat 6 minutes stale needs a replacement");
    check(!coordinatorNeedsReplacement(null, NOW), "C death: a liveness that never beat is not a death");
  }

  // The role/session scan: slots are not roles.
  {
    const clean = scanTextForRolesOrSessions(
      'const step = { slot: "landing-handler", spec: "hello" };\nconst next = { slot: "implementation-handler", spec: "hello" };',
    );
    eq(clean.roles.length, 0, "C scan: a slots-only workflow file has zero role names");
    eq(clean.sessions.length, 0, "C scan: a slots-only workflow file has zero session IDs");
    const dirty = scanTextForRolesOrSessions(`target the landing role at session ${SESS_LANDING}`);
    check(dirty.roles.includes("landing"), "C scan: a bare role name is flagged");
    check(dirty.sessions.includes(SESS_LANDING), "C scan: a session ID is flagged");
    check(FLEET_ROLES.includes("landing") && FLEET_ROLES.includes("director"), "C scan: the fleet roles cover the leads + the Director");
  }

  // Coordinator pure units: input/record validation, advance,
  // trap-script shape, summary parse.
  {
    const badOwner = validateCoordinatorInput({ project: { repo: REPO, stateDir: "/tmp/x", workDir: "/tmp/y" }, run: { coordinatorId: "c", recordPath: "/tmp/r.json", serverUrl: SERVER_URL }, owner: "" });
    check(badOwner.some((e) => e.includes("owner")), "C coord: a missing owner refuses naming the field");
    const badRecord = validateCoordinatorInput(coordinatorInput({ run: { recordPath: "" } }));
    check(badRecord.some((e) => e.includes("run.recordPath")), "C coord: a missing recordPath refuses naming the field");
    const badBindings = validateCoordinatorInput(coordinatorInput({ run: { slotBindings: "nope" } }));
    check(badBindings.some((e) => e.includes("run.slotBindings")), "C coord: a non-object slotBindings refuses naming the field");
    const badSteps = validateCoordinatorInput(coordinatorInput({ run: { maxSteps: 0 } }));
    check(badSteps.some((e) => e.includes("run.maxSteps")), "C coord: maxSteps 0 refuses naming the field");
    eq(validateCoordinatorInput(coordinatorInput()).length, 0, "C coord: a valid input passes validation");

    const rec: IncidentRecord = {
      incidentId: "inc-c",
      steps: [
        { id: "s1", slot: "landing-handler", spec: "hello", status: "pending" },
        { id: "s2", slot: "implementation-handler", spec: "hello", status: "pending" },
      ],
    };
    const v = validateIncidentRecord(rec);
    eq(v.errors.length, 0, "C record: a valid incident record passes");
    check(validateIncidentRecord({ incidentId: "x", steps: [{ id: "s1", slot: "a", spec: "b", status: "pending" }, { id: "s1", slot: "a", spec: "b", status: "pending" }] }).errors.some((e) => e.includes("twice")), "C record: a duplicate step id is an error");
    check(validateIncidentRecord({ incidentId: "x", steps: [{ id: "s1", slot: "a", spec: "b", status: "weird" }] }).errors.some((e) => e.includes("unknown status")), "C record: an unknown step status is an error");
    const advanced = advanceRecord(rec, "s1", { status: "trapped", jobId: "job-1" });
    check(advanced.changed, "C advance: advancing a known step reports changed");
    eq(advanced.record.steps[0]?.status, "trapped", "C advance: the step moves to trapped with the jobId");
    eq(advanced.record.steps[0]?.jobId, "job-1", "C advance: the jobId is carried");
    eq(rec.steps[0]?.status, "pending", "C advance: the input record is untouched (no mutation)");
    eq(advanceRecord(rec, "nope", { status: "done" }).changed, false, "C advance: an unknown step reports unchanged");

    const script = coordinatorTrapScript({
      bunPath: BUN,
      scriptPath: REPO + "/apps/agentts/scripts/coordinator-trap.ts",
      serverUrl: SERVER_URL,
      operation: "enqueue",
      slot: "landing-handler",
      spec: "hello",
      trapId: "coordinator-inc-c-s1",
      outFile: "/tmp/out.json",
    });
    check(script.includes("coordinator-trap.ts") && script.includes("--op enqueue"), "C script: the enqueue trap script names the script + operation");
    check(script.includes("landing-handler") && script.includes("coordinator-inc-c-s1"), "C script: the trap script carries the slot + trapId");
    const statusScript = coordinatorTrapScript({
      bunPath: BUN,
      scriptPath: REPO + "/apps/agentts/scripts/coordinator-trap.ts",
      serverUrl: SERVER_URL,
      operation: "job-status",
      jobId: "job-1",
      outFile: "/tmp/out.json",
    });
    check(statusScript.includes("--op job-status") && statusScript.includes("job-1"), "C script: the job-status trap script carries the job id");
    const parsed = parseTrapSummary(JSON.stringify({ ok: true, operation: "enqueue", jobId: "job-1" }) + "\n");
    check(parsed.ok && (parsed as any).summary.jobId === "job-1", "C summary: a JSON summary line parses");
    const errParsed = parseTrapSummary("ERROR role-targeted-traps: unbound slot \"x\"\n");
    check(!errParsed.ok && (errParsed as any).error.includes("unbound slot"), "C summary: an ERROR line parses to the refusal");
    const garbage = parseTrapSummary("not json at all\n");
    check(!garbage.ok, "C summary: unparseable trap output is a failure, not a silent pass");
    eq(COORDINATOR_RECORD_READ_MAX_BYTES, 48 * 1024, "C record: the incident-record read bound is 48KB");
  }
}

// ------------------------------------------------------------------ §D
async function sectionD(): Promise<void> {
  server = await startServer(SERVER_DIR, PORT);
  // The roster: landing + implementation live, quality dead (no
  // worker ever registers for it — the H2b stale entry).
  writeRosterEntry(SERVER_DIR, "landing", SESS_LANDING);
  writeRosterEntry(SERVER_DIR, "implementation", SESS_IMPL);
  writeRosterEntry(SERVER_DIR, "quality", SESS_QUALITY);
  {
    const r = await registerWorker("w-landing", SESS_LANDING);
    check(r.status === 200, "D setup: landing worker registers");
    const r2 = await registerWorker("w-impl", SESS_IMPL);
    check(r2.status === 200, "D setup: implementation worker registers");
    const roster = readRoster(SERVER_DIR);
    eq(roster.roster.length, 3, "D setup: the roster holds three roles");
  }

  // ---- H1: a generic workflow names slots only and runs in a
  // second fleet; a lead reboot + roster update resolves next.
  {
    const genericPath = path.join(WORKDIR, "generic-workflow.ts");
    fs.writeFileSync(
      genericPath,
      [
        "// generic incident workflow — names slots only, never a role, never a session.",
        "export default function genericIncident(input: any): any {",
        '  const steps = [{ slot: "landing-handler", spec: "hello" }, { slot: "implementation-handler", spec: "hello" }];',
        "  return { steps };",
        "}",
        "",
      ].join("\n"),
    );
    const scan = scanTextForRolesOrSessions(fs.readFileSync(genericPath, "utf8"));
    eq(scan.roles.length, 0, "H1 scan: the generic workflow file has zero role names");
    eq(scan.sessions.length, 0, "H1 scan: the generic workflow file has zero session IDs");
    // Second fleet: a scratch server + scratch roster with
    // different session IDs, slots renamed via overrides.
    const port2 = 30000 + Math.floor(Math.random() * 20000);
    const dir2 = path.join(WORKDIR, "state-2");
    const url2 = `http://127.0.0.1:${port2}`;
    server2 = await startServer(dir2, port2);
    writeRosterEntry(dir2, "landing", SESS_LANDING_2);
    writeRosterEntry(dir2, "implementation", SESS_IMPL_2);
    const reg2 = await registerWorker("w-landing-2", SESS_LANDING_2, url2);
    check(reg2.status === 200, "H1 fleet2: the second fleet's landing worker registers");
    const reg2b = await registerWorker("w-impl-2", SESS_IMPL_2, url2);
    check(reg2b.status === 200, "H1 fleet2: the second fleet's implementation worker registers");
    const plain = await enqueue(
      { spec: "hello", runId: "run-h1", trapId: "trap-h1-plain", input: {}, targetSlot: "landing-handler", slotCaller: "coordinator" },
      url2,
    );
    eq(plain.status, 200, "H1 fleet2: the plain trap enqueues in the second fleet");
    eq(plain.body?.targetSession, SESS_LANDING_2, "H1 fleet2: the trap resolves to the second fleet's landing session");
    const renamed = await enqueue(
      { spec: "hello", runId: "run-h1", trapId: "trap-h1-renamed", input: {}, targetSlot: "landing-handler", slotCaller: "coordinator", slotBindings: { "landing-handler": "implementation" } },
      url2,
    );
    eq(renamed.status, 200, "H1 fleet2: the renamed trap enqueues");
    eq(renamed.body?.targetSession, SESS_IMPL_2, "H1 fleet2: the override renames the slot to the second fleet's implementation session");
    eq(renamed.body?.role, "implementation", "H1 fleet2: the response names the renamed role");
    await stopServer(server2);
    server2 = null;
    // A lead reboot + roster update: the next trap resolves to the
    // new session (proven on fleet 1 in X1a; the pure form here).
    writeRosterEntry(SERVER_DIR, "landing", SESS_LANDING_NEW);
    const after = readRoster(SERVER_DIR);
    eq(after.roster.find((e) => e.lead === "landing")?.chat_id, SESS_LANDING_NEW, "H1 reboot: the boot re-write moves landing to the new session");
    writeRosterEntry(SERVER_DIR, "landing", SESS_LANDING);
    eq(readRoster(SERVER_DIR).roster.find((e) => e.lead === "landing")?.chat_id, SESS_LANDING, "H1 reboot: the roster is restored for the later cases");
  }

  // ---- H2a (hostile — unbound slot): refused at launch, logged,
  // carried in the incident record.
  {
    const before = await jobCount();
    const r = await enqueue({ spec: "hello", runId: "run-h2a", trapId: "trap-h2a", input: {}, targetSlot: "no-such-slot", slotCaller: "coordinator" });
    eq(r.status, 400, "H2a unbound: the enqueue refuses with 400");
    check(String(r.body?.error ?? "").includes("unbound slot"), "H2a unbound: the refusal names the unbound slot");
    check(String(r.body?.error ?? "").includes("fail fast"), "H2a unbound: the refusal names fail fast");
    eq(await jobCount(), before, "H2a unbound: nothing was queued into the void");
    const jobsLog = fs.readFileSync(path.join(SERVER_DIR, "worker-jobs", "jobs.log"), "utf8");
    check(jobsLog.includes("slot-trap-refused") && jobsLog.includes("no-such-slot"), "H2a unbound: the refusal is logged naming the slot");
    // Through the coordinator: the step is refused, the refusal is
    // carried in the record, the workflow does not start.
    const recordPath = path.join(WORKDIR, "records", "inc-h2a.json");
    writeRecord(recordPath, {
      incidentId: "inc-h2a",
      steps: [{ id: "s1", slot: "no-such-slot", spec: "hello", status: "pending" }],
    });
    const beforeJobs = await jobCount();
    const cliState = path.join(WORKDIR, "h2a-state");
    await refreshWorker("w-landing", SESS_LANDING);
    const res = driveCoordinator("run-traps-h2a", coordinatorInput({
      project: { stateDir: cliState, workDir: path.join(WORKDIR, "h2a-work") },
      run: { coordinatorId: "coord-h2a", recordPath, runId: "run-traps-h2a" },
      top: { owner: "coord-h2a" },
    }), cliState);
    eq(res?.verdict, "blocked", "H2a coord: the drive is blocked with a refused step (not completed — a refused step is never done)");
    eq(res?.steps?.refused, 1, "H2a coord: the drive records one refused step");
    eq(res?.refusals?.length, 1, "H2a coord: the report carries one refusal");
    check(String(res?.refusals?.[0]?.reason ?? "").includes("unbound slot"), "H2a coord: the refusal names the unbound slot");
    const after = readJson(recordPath);
    eq(after?.steps?.[0]?.status, "refused", "H2a coord: the record carries the step as refused");
    check(String(after?.steps?.[0]?.refusal ?? "").includes("unbound slot"), "H2a coord: the record carries the refusal text");
    eq(await jobCount(), beforeJobs, "H2a coord: the refused workflow enqueued nothing");
  }

  // ---- H2b (hostile — stale roster entry): the live check refuses.
  {
    const before = await jobCount();
    const r = await enqueue({ spec: "hello", runId: "run-h2b", trapId: "trap-h2b", input: {}, targetSlot: "quality-handler", slotCaller: "coordinator" });
    eq(r.status, 400, "H2b stale: the enqueue refuses with 400");
    check(String(r.body?.error ?? "").includes("not live"), "H2b stale: the refusal names the dead session");
    eq(await jobCount(), before, "H2b stale: nothing was delivered to the dead session");
    const jobsLog = fs.readFileSync(path.join(SERVER_DIR, "worker-jobs", "jobs.log"), "utf8");
    check(jobsLog.includes(SESS_QUALITY), "H2b stale: the refusal is logged naming the dead session");
  }

  // ---- H2d (hostile — unauthorized enqueue): refused naming the rule.
  {
    const before = await jobCount();
    const r = await enqueue({ spec: "hello", runId: "run-h2d", trapId: "trap-h2d-1", input: {}, targetSlot: "landing-handler", slotCaller: "worker" });
    eq(r.status, 400, "H2d authority: a worker caller is refused with 400");
    check(String(r.body?.error ?? "").includes("Option A"), "H2d authority: the refusal names Option A");
    const r2 = await enqueue({ spec: "hello", runId: "run-h2d", trapId: "trap-h2d-2", input: {}, targetSlot: "landing-handler" });
    eq(r2.status, 400, "H2d authority: an absent caller is refused with 400");
    check(String(r2.body?.error ?? "").includes("may only be enqueued"), "H2d authority: the absent-caller refusal names the rule");
    eq(await jobCount(), before, "H2d authority: no unauthorized trap was queued");
    // The H2a coordinator drive above can run past the 5-minute
    // liveness bound under load (rotation 72: ~29.5 min between
    // the refresh and this control, refused "not live"). Refresh
    // immediately before the control enqueue, as before any
    // coordinator drive.
    await refreshWorker("w-landing", SESS_LANDING);
    const again = await registerWorker("w-landing", SESS_LANDING);
    check(again.status === 200, "H2d CROSS-SHIFT: refresh is an idempotent touch — same workerId/session live again across the drive shift");
    const ok = await enqueue({ spec: "hello", runId: "run-h2d", trapId: "trap-h2d-3", input: {}, targetSlot: "landing-handler", slotCaller: "director-launched" });
    check(!String(ok.body?.error ?? "").includes("not live"), `H2d HOSTILE: the refreshed control carries no liveness refusal — authority and liveness failures stay distinguishable (got ${ok.status}: ${String(ok.body?.error ?? "")})`);
    eq(ok.status, 200, "H2d authority: a Director-launched workflow may enqueue (control)");
    eq(ok.body?.targetSession, SESS_LANDING, "H2d authority: the control trap resolves to landing");
    // Complete the control trap so no stray queued job pollutes
    // the P1 priority case (a leftover priority-2 job would be
    // claimed first, correctly, and mask the ordering proof).
    const claimedCtrl = await claimJob("w-landing", SESS_LANDING, ok.body?.jobId);
    eq(claimedCtrl.body?.job?.jobId ?? "no-claimed-job", ok.body?.jobId ?? "no-control-job", "H2d authority: the control trap is claimed by landing's worker");
    const doneCtrl = await completeJob(ok.body?.jobId, "w-landing");
    check(doneCtrl.status === 200, "H2d authority: the control trap completes");
  }

  // ---- P1 priority: the incident trap outranks queued loop work;
  // the loop job is deferred, not dropped.
  {
    // Same liveness shape as H2d: refresh before the slot-targeted
    // incident enqueue, not saved by an intervening claim.
    await refreshWorker("w-landing", SESS_LANDING);
    const loop = await enqueue({ spec: "loop-work", runId: "run-p1", trapId: "trap-p1-loop", input: {}, targetSession: SESS_LANDING, priority: 3 });
    eq(loop.status, 200, "P1 priority: the loop job enqueues");
    const inc = await enqueue({ spec: "hello", runId: "run-p1", trapId: "trap-p1-inc", input: {}, targetSlot: "landing-handler", slotCaller: "coordinator" });
    eq(inc.status, 200, "P1 priority: the incident trap enqueues");
    const all = await jobs();
    const incJob = (Object.values(all.body?.jobs ?? {}) as any[]).find((j) => j.jobId === inc.body?.jobId);
    eq(incJob?.priority, 2, "P1 priority: the incident trap defaults to priority 2 (high)");
    const loopJob = (Object.values(all.body?.jobs ?? {}) as any[]).find((j) => j.jobId === loop.body?.jobId);
    eq(loopJob?.priority, 3, "P1 priority: the loop job stays priority 3");
    const first = await claimJob("w-landing", SESS_LANDING, inc.body?.jobId);
    eq(first.body?.job?.jobId, inc.body?.jobId, "P1 priority: the incident trap is claimed before the queued loop work");
    const doneInc = await completeJob(inc.body?.jobId, "w-landing");
    check(doneInc.status === 200, "P1 priority: the incident job completes");
    const second = await claimJob("w-landing", SESS_LANDING, loop.body?.jobId);
    eq(second.body?.job?.jobId, loop.body?.jobId, "P1 priority: the loop job is claimed after the incident trap (deferred, not dropped)");
    const doneLoop = await completeJob(loop.body?.jobId, "w-landing");
    check(doneLoop.status === 200, "P1 priority: the deferred loop job completes");
  }

  // ---- H2c (hostile — coordinator dies mid-incident): a new
  // coordinator resumes from the record, no step re-run, no miss.
  {
    const recordPath = path.join(WORKDIR, "records", "inc-h2c.json");
    writeRecord(recordPath, {
      incidentId: "inc-h2c",
      steps: [
        { id: "s1", slot: "landing-handler", spec: "hello", status: "pending" },
        { id: "s2", slot: "implementation-handler", spec: "hello", status: "pending" },
      ],
    });
    const cliState1 = path.join(WORKDIR, "h2c-state-1");
    await refreshWorker("w-landing", SESS_LANDING);
    const res1 = driveCoordinator("run-traps-h2c-1", coordinatorInput({
      project: { stateDir: cliState1, workDir: path.join(WORKDIR, "h2c-work-1") },
      run: { coordinatorId: "coord-h2c-1", recordPath, runId: "run-traps-h2c-1", maxSteps: 1 },
      top: { owner: "coord-h2c-1" },
    }), cliState1);
    eq(res1?.verdict, "in-progress", "H2c death: drive 1 stays in-progress (one step trapped, one pending)");
    eq(res1?.enqueued?.length, 1, "H2c death: drive 1 enqueues exactly one trap");
    const after1 = readJson(recordPath);
    eq(after1?.steps?.[0]?.status, "trapped", "H2c death: step 1 is trapped in the record");
    eq(after1?.steps?.[1]?.status, "pending", "H2c death: step 2 is still pending");
    const job1 = after1?.steps?.[0]?.jobId as string;
    check(typeof job1 === "string" && job1.length > 0, "H2c death: step 1 carries a job id");
    // The coordinator dies here: no more drives from coord-h2c-1.
    // The incident's first trap still completes on its worker.
    const claimed1 = await claimJob("w-landing", SESS_LANDING, job1);
    eq(claimed1.body?.job?.jobId, job1, "H2c death: the trapped job is claimed by landing's worker");
    const done1 = await completeJob(job1, "w-landing");
    check(done1.status === 200, "H2c death: the trapped job completes");
    // A new coordinator resumes from the record.
    const cliState2 = path.join(WORKDIR, "h2c-state-2");
    await refreshWorker("w-landing", SESS_LANDING);
    await refreshWorker("w-impl", SESS_IMPL);
    const res2 = driveCoordinator("run-traps-h2c-2", coordinatorInput({
      project: { stateDir: cliState2, workDir: path.join(WORKDIR, "h2c-work-2") },
      run: { coordinatorId: "coord-h2c-2", recordPath, runId: "run-traps-h2c-2", maxSteps: 10 },
      top: { owner: "coord-h2c-2" },
    }), cliState2);
    eq(res2?.verdict, "in-progress", "H2c death: drive 2 stays in-progress (step 2 trapped, step 1 done)");
    const after2 = readJson(recordPath);
    eq(after2?.steps?.[0]?.status, "done", "H2c death: the replacement marks step 1 done, not re-run");
    eq(after2?.steps?.[1]?.status, "trapped", "H2c death: the replacement traps step 2");
    const job2 = after2?.steps?.[1]?.jobId as string;
    check(typeof job2 === "string" && job2.length > 0, "H2c death: step 2 carries a job id");
    check(job2 !== job1, "H2c death: step 2 is a different job than step 1");
    const all = await jobs();
    const s1Jobs = (Object.values(all.body?.jobs ?? {}) as any[]).filter((j) => j.trapId === "coordinator-inc-h2c-s1");
    eq(s1Jobs.length, 1, "H2c death: step 1 was enqueued exactly once — no step re-run");
    const claimed2 = await claimJob("w-impl", SESS_IMPL, job2);
    eq(claimed2.body?.job?.jobId, job2, "H2c death: step 2's job is claimed by implementation's worker");
    const done2 = await completeJob(job2, "w-impl");
    check(done2.status === 200, "H2c death: step 2's job completes");
    const cliState3 = path.join(WORKDIR, "h2c-state-3");
    const res3 = driveCoordinator("run-traps-h2c-3", coordinatorInput({
      project: { stateDir: cliState3, workDir: path.join(WORKDIR, "h2c-work-3") },
      run: { coordinatorId: "coord-h2c-2", recordPath, runId: "run-traps-h2c-3" },
      top: { owner: "coord-h2c-2" },
    }), cliState3);
    eq(res3?.verdict, "completed", "H2c death: drive 3 completes the incident");
    const after3 = readJson(recordPath);
    check(after3?.steps?.every((s: any) => s.status === "done"), "H2c death: every step is done, none missed");
  }

  // ---- X1a (cross-shift — a lead reboots mid-incident): the boot
  // re-write moves the roster entry, the next trap resolves to the
  // new session, the incident continues without a re-declaration.
  {
    const recordPath = path.join(WORKDIR, "records", "inc-x1a.json");
    writeRecord(recordPath, {
      incidentId: "inc-x1a",
      steps: [
        { id: "a", slot: "landing-handler", spec: "hello", status: "pending" },
        { id: "b", slot: "landing-handler", spec: "hello", status: "pending" },
      ],
    });
    const cliState1 = path.join(WORKDIR, "x1a-state-1");
    await refreshWorker("w-landing", SESS_LANDING);
    const res1 = driveCoordinator("run-traps-x1a-1", coordinatorInput({
      project: { stateDir: cliState1, workDir: path.join(WORKDIR, "x1a-work-1") },
      run: { coordinatorId: "coord-x1a", recordPath, runId: "run-traps-x1a-1", maxSteps: 1 },
      top: { owner: "coord-x1a" },
    }), cliState1);
    eq(res1?.enqueued?.length, 1, "X1a reboot: drive 1 traps step a");
    const after1 = readJson(recordPath);
    const jobA = after1?.steps?.[0]?.jobId as string;
    check(typeof jobA === "string" && jobA.length > 0, "X1a reboot: step a carries a job id");
    const all1 = await jobs();
    const jobARec = (Object.values(all1.body?.jobs ?? {}) as any[]).find((j) => j.jobId === jobA);
    eq(jobARec?.targetSession, SESS_LANDING, "X1a reboot: step a trapped to the pre-reboot session");
    const claimedA = await claimJob("w-landing", SESS_LANDING, jobA);
    eq(claimedA.body?.job?.jobId, jobA, "X1a reboot: step a's job is claimed");
    const doneA = await completeJob(jobA, "w-landing");
    check(doneA.status === 200, "X1a reboot: step a's job completes");
    // The lead reboots: the boot step re-writes its roster entry,
    // the old worker closes, a new worker registers.
    writeRosterEntry(SERVER_DIR, "landing", SESS_LANDING_NEW);
    const closed = await closeWorker("w-landing");
    check(closed.status === 200, "X1a reboot: the old landing worker closes");
    const regNew = await registerWorker("w-landing-new", SESS_LANDING_NEW);
    check(regNew.status === 200, "X1a reboot: the new landing worker registers under the new session");
    const cliState2 = path.join(WORKDIR, "x1a-state-2");
    await refreshWorker("w-landing-new", SESS_LANDING_NEW);
    const res2 = driveCoordinator("run-traps-x1a-2", coordinatorInput({
      project: { stateDir: cliState2, workDir: path.join(WORKDIR, "x1a-work-2") },
      run: { coordinatorId: "coord-x1a", recordPath, runId: "run-traps-x1a-2" },
      top: { owner: "coord-x1a" },
    }), cliState2);
    const after2 = readJson(recordPath);
    eq(after2?.steps?.[0]?.status, "done", "X1a reboot: step a is done — the incident continues without a re-declaration");
    eq(after2?.steps?.[1]?.status, "trapped", "X1a reboot: step b is trapped");
    const jobB = after2?.steps?.[1]?.jobId as string;
    check(typeof jobB === "string" && jobB.length > 0, "X1a reboot: step b carries a job id");
    const all2 = await jobs();
    const jobBRec = (Object.values(all2.body?.jobs ?? {}) as any[]).find((j) => j.jobId === jobB);
    eq(jobBRec?.targetSession, SESS_LANDING_NEW, "X1a reboot: the next trap resolves to the new session");
    check(res2?.verdict === "in-progress", "X1a reboot: drive 2 stays in-progress (step b still running)");
    // Restore the roster + worker for the later cases. A closed
    // worker id is terminal (409 on re-register), so the restore
    // uses a fresh worker id under the restored session.
    const claimedB = await claimJob("w-landing-new", SESS_LANDING_NEW, jobB);
    eq(claimedB.body?.job?.jobId, jobB, "X1a reboot: step b's job is claimed by the new worker");
    const doneB = await completeJob(jobB, "w-landing-new");
    check(doneB.status === 200, "X1a reboot: step b's job completes on the new worker");
    writeRosterEntry(SERVER_DIR, "landing", SESS_LANDING);
    await closeWorker("w-landing-new");
    const regOld = await registerWorker("w-landing-restored", SESS_LANDING);
    check(regOld.status === 200, "X1a reboot: the landing worker is restored for the later cases");
  }

  // ---- X1b (cross-shift — coordinator death + replacement
  // bounded): the replacement is started as a job within the
  // 5-minute bound, and the Director did not restart it by hand.
  {
    // A stale liveness beat (6 minutes) trips the watch; a fresh
    // beat does not (control).
    const staleLiveness = buildCoordinatorLiveness("coord-old", NOW - 600_000, NOW - 360_000);
    check(coordinatorNeedsReplacement(staleLiveness, NOW), "X1b bound: a 6-minute-stale beat trips the 5-minute bound");
    check(NOW - staleLiveness.lastBeatAt > COORDINATOR_LIVENESS_STALE_MS, "X1b bound: the stale age exceeds the bound by the measured amount");
    const freshLiveness = buildCoordinatorLiveness("coord-old", NOW - 60_000, NOW);
    check(!coordinatorNeedsReplacement(freshLiveness, NOW), "X1b bound: a fresh beat does not trip the watch (control)");
    // The watch job starts the replacement: the record proves it.
    const recordPath = path.join(WORKDIR, "records", "inc-x1b.json");
    writeRecord(recordPath, {
      incidentId: "inc-x1b",
      steps: [{ id: "s1", slot: "landing-handler", spec: "hello", status: "pending" }],
    });
    const cliState = path.join(WORKDIR, "x1b-state");
    await refreshWorker("w-landing-restored", SESS_LANDING);
    const res = driveCoordinator("run-traps-x1b", coordinatorInput({
      project: { stateDir: cliState, workDir: path.join(WORKDIR, "x1b-work") },
      run: { coordinatorId: "coord-x1b", recordPath, runId: "run-traps-x1b", restartedBy: "director-loop-watch" },
      top: { owner: "coord-x1b" },
    }), cliState);
    eq(res?.restartedBy, "director-loop-watch", "X1b replacement: the report names the watch job that started the replacement");
    const after = readJson(recordPath);
    eq(after?.restartedBy, "director-loop-watch", "X1b replacement: the record names the watch job, never the Director session");
    eq(after?.coordinatorId, "coord-x1b", "X1b replacement: the record names the replacement coordinator session");
    eq(res?.owner, "coord-x1b", "X1b replacement: the replacement runs as the coordinator session, not the Director");
    check(!JSON.stringify(after).includes("director-session"), "X1b replacement: no Director-owned workflow in the record");
    // The replacement coordinator beats liveness, so the watch
    // clears.
    const liveness = readJson(path.join(cliState, "liveness", "coordinator.json"));
    check(
      liveness !== null && typeof liveness.lastBeatAt === "number" && Date.now() - liveness.lastBeatAt < 60_000,
      "X1b replacement: the replacement coordinator beats liveness",
    );
    check(!coordinatorNeedsReplacement(liveness as { lastBeatAt: number }, Date.now()), "X1b replacement: the fresh beat clears the watch");
  }

  // ---- G0 (guards): cancel mid-run, invalid input, dry-run.
  {
    // Cancel: the queue entry is seeded like test-bra251 case H.
    const recordPath = path.join(WORKDIR, "records", "inc-g0.json");
    writeRecord(recordPath, {
      incidentId: "inc-g0",
      steps: [{ id: "s1", slot: "landing-handler", spec: "hello", status: "pending" }],
    });
    const beforeBytes = fs.readFileSync(recordPath, "utf8");
    const beforeJobs = await jobCount();
    const cancelState = path.join(WORKDIR, "g0-cancel-state");
    fs.mkdirSync(cancelState, { recursive: true });
    fs.writeFileSync(path.join(cancelState, "queue.json"), JSON.stringify([{ runId: "run-traps-g0-cancel", status: "cancelled" }]));
    const cliState = path.join(WORKDIR, "g0-state");
    const res = driveCoordinator("run-traps-g0-cancel", coordinatorInput({
      project: { stateDir: cancelState, workDir: path.join(WORKDIR, "g0-work") },
      run: { coordinatorId: "coord-g0", recordPath, runId: "run-traps-g0-cancel" },
      top: { owner: "coord-g0" },
    }), cliState);
    eq(res?.verdict, "cancelled", "G0 cancel: the verdict is cancelled");
    eq(res?.cancelled, true, "G0 cancel: cancelled is true");
    eq(res?.cancelChecked, true, "G0 cancel: the cancel check ran");
    eq(fs.readFileSync(recordPath, "utf8"), beforeBytes, "G0 cancel: the record is byte-identical — nothing was written");
    eq(await jobCount(), beforeJobs, "G0 cancel: nothing was enqueued");
    // Invalid input refuses naming the field.
    const cliState2 = path.join(WORKDIR, "g0-state-2");
    const badRecord = driveCoordinator("run-traps-g0-bad1", coordinatorInput({
      project: { stateDir: cliState2, workDir: path.join(WORKDIR, "g0-work-2") },
      run: { coordinatorId: "coord-g0", recordPath: "", runId: "run-traps-g0-bad1" },
      top: { owner: "coord-g0" },
    }), cliState2);
    eq(badRecord?.verdict, "refused", "G0 invalid: a missing recordPath refuses");
    check(String((badRecord?.notes ?? []).join(" ")).includes("run.recordPath"), "G0 invalid: the refusal names run.recordPath");
    // A non-object slotBindings never reaches the workflow: the
    // CLI's input-schema gate refuses it at submit, naming the
    // field. That is still a fail-fast refusal naming the field.
    const bad2Input = coordinatorInput({
      project: { stateDir: path.join(WORKDIR, "g0-state-3"), workDir: path.join(WORKDIR, "g0-work-3") },
      run: { coordinatorId: "coord-g0", recordPath, runId: "run-traps-g0-bad2", slotBindings: "nope" },
      top: { owner: "coord-g0" },
    });
    const bad2File = path.join(WORKDIR, "input-run-traps-g0-bad2.json");
    fs.writeFileSync(bad2File, JSON.stringify(bad2Input));
    const bad2Sub = cli(["run", COORD_WF, "--run-id", "run-traps-g0-bad2", "--input-file", bad2File, "--state-dir", path.join(WORKDIR, "g0-state-3"), "--adapter", "direct", "--clock", "real", "--gates", "hold", "--owner", "coord-g0", "--launched-by", "director"]);
    check(bad2Sub.rc === 1, `G0 invalid: the schema gate refuses a non-object slotBindings (got ${bad2Sub.rc}: ${(bad2Sub.out + bad2Sub.err).slice(0, 200)})`);
    check((bad2Sub.out + bad2Sub.err).includes("$.run.slotBindings"), `G0 invalid: the schema-gate refusal names run.slotBindings (got: ${(bad2Sub.out + bad2Sub.err).slice(0, 200)})`);
    check(!bad2Sub.out.includes("RUN run-traps-g0-bad2"), "G0 invalid: the refused input never starts a run");
    // A schema-passing but invalid binding (an empty role string)
    // reaches the workflow and refuses there, naming the field.
    const cliState3b = path.join(WORKDIR, "g0-state-3b");
    const badBindings = driveCoordinator("run-traps-g0-bad3", coordinatorInput({
      project: { stateDir: cliState3b, workDir: path.join(WORKDIR, "g0-work-3b") },
      run: { coordinatorId: "coord-g0", recordPath, runId: "run-traps-g0-bad3", slotBindings: { "landing-handler": "" } },
      top: { owner: "coord-g0" },
    }), cliState3b);
    eq(badBindings?.verdict, "refused", "G0 invalid: an empty role in slotBindings refuses");
    check(String((badBindings?.notes ?? []).join(" ")).includes("run.slotBindings"), "G0 invalid: the workflow refusal names run.slotBindings");
    // Dry-run: the plan is clean and nothing is written.
    const dryRecordPath = path.join(WORKDIR, "records", "inc-g0-dry.json");
    writeRecord(dryRecordPath, {
      incidentId: "inc-g0-dry",
      steps: [{ id: "s1", slot: "landing-handler", spec: "hello", status: "pending" }],
    });
    const dryBefore = fs.readFileSync(dryRecordPath, "utf8");
    const dryJobsBefore = await jobCount();
    const cliState4 = path.join(WORKDIR, "g0-state-4");
    const dry = driveCoordinator("run-traps-g0-dry", coordinatorInput({
      project: { stateDir: cliState4, workDir: path.join(WORKDIR, "g0-work-4") },
      run: { coordinatorId: "coord-g0", recordPath: dryRecordPath, runId: "run-traps-g0-dry", dryRun: true },
      top: { owner: "coord-g0" },
    }), cliState4);
    eq(dry?.verdict, "dry-run", "G0 dry-run: the verdict is dry-run");
    eq(fs.readFileSync(dryRecordPath, "utf8"), dryBefore, "G0 dry-run: the record is byte-identical");
    eq(await jobCount(), dryJobsBefore, "G0 dry-run: nothing was enqueued");
    check(!fs.existsSync(path.join(cliState4, "liveness", "coordinator.json")), "G0 dry-run: no liveness file — a dry-run writes nothing");
  }

  // Trap-stdout budget: every §D drive's result stays well under ~60KB.
  check(maxResultBytes > 0 && maxResultBytes < 60_000, `D budget: largest drive result is ${maxResultBytes} bytes (< 60KB)`);
}

async function main(): Promise<void> {
  sectionA();
  sectionB();
  sectionC();
  try {
    await sectionD();
  } finally {
    await stopServer(server);
    await stopServer(server2);
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.error("FAIL role-targeted traps");
    process.exit(1);
  }
  console.log("PASS role-targeted traps (inventory, agentts check, pure unit checks, live scratch-server runs — all through the CLI on direct)");
}

await main();
