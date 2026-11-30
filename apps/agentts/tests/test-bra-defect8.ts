#!/usr/bin/env bun
/**
 * Leg for defect 8 (M4 — run.sh reuses a chunk's report.json even when
 * it records a failure, so a failed section is never retried).
 *
 * run.sh's workflow driver reused a chunk's report.json if the file
 * existed, never reading whether it recorded a failure — a failed
 * chunk was reused as "done" and the failed section was never
 * re-executed (observed in the bra166 case, Nov 23: chunk-1's report
 * recorded ran 32 / passed 31 / failed 1, failedSlugs ['bra166'], and
 * every re-drive reused it and failed the same way). Shape A (the
 * fix): when the driver finds a chunk report that records a failure
 * (failed > 0 or failedSlugs non-empty, or unparseable), it logs the
 * failed report, removes the chunk's report + sub-run state dir, and
 * falls through to the fresh-drive branch (re-submit + re-execute).
 * Deleting the report alone is not enough — the sub-run state
 * (state/slices/, state/journals/, the queue.json "done" entry)
 * replays the stored result without executing any leaf (re-drive 2,
 * Nov 23). A report that records no failure is still reused.
 *
 * This leg is a STANDALONE test (run directly with bun) — it is NOT
 * a tier-1 section and must never be added to suite-inventory.json
 * (the baseline stays 73 sections / 5,459 OK). It drives the REAL
 * run.sh workflow driver (not a mock) on a scoped tier-1 with a
 * scratch section (fail-then-pass via a marker file in the scratch
 * dir) and re-drives it:
 *   (a) the failed chunk is re-driven (not reused) — the section is
 *       re-executed on the re-drive and the tier-1 completes;
 *   (b) the passing path — a chunk whose report records no failure
 *       is still reused (a further re-drive does not re-execute);
 *   (c) the corrupt-report case — an unparseable chunk report is
 *       discarded and re-driven (not reused, and the combiner does
 *       not throw).
 *
 * The scratch section is a runtime fixture: the leg registers it
 * (a test file + an inventory entry + a run.sh `section` call) before
 * the first drive and restores run.sh + suite-inventory.json
 * byte-identically and deletes the test file in a finally block — the
 * leg FAILS if the restore does not match, so a dirty copy is caught
 * loudly, not silently. The marker file lives in the leg's scratch
 * dir (outside the tree), so flipping it never changes the tree
 * fingerprint between drives.
 *
 *   bun tests/test-bra-defect8.ts
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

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

const BUN = "/opt/hatch-image/bin/bun";
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), ".."); // apps/agentts
const RUNSH = path.join(ROOT, "run.sh");
const INVENTORY = path.join(ROOT, "suite-inventory.json");
const SCRATCH_TEST = path.join(ROOT, "tests", "test-defect8-scratch.ts");
const SLUG = "defect8scratch";

const HOME = os.homedir();
const TMP = fs.mkdtempSync(path.join(HOME, "tmp", "defect8-leg-"));
const MARKER = path.join(TMP, "marker");
const RESUME_DIR = path.join(TMP, "resume");
const CHUNK_REPORT = path.join(RESUME_DIR, "workflow", "tier1", "chunk-0", "report.json");
const SECTION_LOG = path.join(RESUME_DIR, "workflow", "tier1", "resume", "logs", SLUG + ".log");
const SECTION_MARKER = path.join(RESUME_DIR, "workflow", "tier1", "resume", ".done", SLUG);
const TIER1_REPORT = path.join(RESUME_DIR, "workflow", "tier1", "report-tier1.json");

const SCRATCH_TEST_SRC = `#!/usr/bin/env bun
/**
 * Scratch section for the defect-8 leg (fail-then-pass marker).
 * NOT a tier-1 section — created by the leg at runtime, deleted at the end.
 * Reads DEFECT8_MARKER: "fail" -> exit 1 with no OK lines; "pass" ->
 * one CHECK OK line + exit 0. The marker file lives in the leg's
 * scratch dir (outside the tree), so flipping it never changes the
 * tree fingerprint between drives.
 */
import * as fs from "node:fs";
const marker = process.env.DEFECT8_MARKER;
if (!marker) {
  console.error("DEFECT8_MARKER is not set");
  process.exit(1);
}
let mode = "";
try {
  mode = fs.readFileSync(marker, "utf8").trim();
} catch {
  console.error(\`cannot read marker \${marker}\`);
  process.exit(1);
}
if (mode === "fail") {
  console.log("FAIL: defect8scratch fails on purpose (marker says fail)");
  process.exit(1);
} else if (mode === "pass") {
  console.log("CHECK OK: defect8scratch passes (marker says pass)");
  process.exit(0);
} else {
  console.error(\`unknown marker mode \${JSON.stringify(mode)}\`);
  process.exit(1);
}
`;

function runSh(): { rc: number; out: string; err: string } {
  const r = spawnSync("./run.sh", ["--only", SLUG, "--resume-dir", RESUME_DIR], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
    timeout: 600_000,
    env: {
      ...process.env,
      TMPDIR: path.join(HOME, "tmp", "home-tmp"),
      DEFECT8_MARKER: MARKER,
      DQUICKTS: path.join(HOME, "workspace", "dquickts-build-minimal"),
    },
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

function readJson(p: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(p, "utf8")) as Record<string, unknown>;
}

function logMtime(): number {
  return fs.statSync(SECTION_LOG).mtimeMs;
}

// --- Fixture: save the tree files, register the scratch section ---
const savedRunSh = fs.readFileSync(RUNSH);
const savedInventory = fs.readFileSync(INVENTORY);
let restored = false;
function restore(): void {
  if (restored) return;
  restored = true;
  fs.writeFileSync(RUNSH, savedRunSh);
  fs.writeFileSync(INVENTORY, savedInventory);
  if (fs.existsSync(SCRATCH_TEST)) fs.unlinkSync(SCRATCH_TEST);
  const runShOk = fs.readFileSync(RUNSH).equals(savedRunSh);
  const invOk = fs.readFileSync(INVENTORY).equals(savedInventory);
  const scratchGone = !fs.existsSync(SCRATCH_TEST);
  check(runShOk, "RESTORE OK: run.sh is byte-identical to the pre-leg bytes");
  check(invOk, "RESTORE OK: suite-inventory.json is byte-identical to the pre-leg bytes");
  check(scratchGone, "RESTORE OK: the scratch test file is deleted");
}

try {
  fs.mkdirSync(path.join(HOME, "tmp", "home-tmp"), { recursive: true });
  fs.writeFileSync(SCRATCH_TEST, SCRATCH_TEST_SRC);

  const invText = fs.readFileSync(INVENTORY, "utf8");
  const invAnchor = `   "slug": "bra153",
   "file": "tests/test-bra153.ts",
   "tier": 1,
   "estSeconds": 120,
   "label": "direct handler tests suite (BRA-153)"
  }
 ]`;
  if (!invText.includes(invAnchor)) fail("FIXTURE: the inventory anchor (bra153 entry) was not found exactly");
  else {
    fs.writeFileSync(
      INVENTORY,
      invText.replace(
        invAnchor,
        `   "slug": "bra153",
   "file": "tests/test-bra153.ts",
   "tier": 1,
   "estSeconds": 120,
   "label": "direct handler tests suite (BRA-153)"
  },
  {
   "slug": "defect8scratch",
   "file": "tests/test-defect8-scratch.ts",
   "tier": 1,
   "estSeconds": 5,
   "label": "defect 8 scratch section (fail-then-pass marker)"
  }
 ]`,
      ),
    );
    ok("FIXTURE OK: the scratch section is registered in suite-inventory.json");
  }

  const runShText = fs.readFileSync(RUNSH, "utf8");
  const runShAnchor = `  env BRA153_WORKDIR="$SCRATCH/bra153" "$BUN" "$HOSTSRC/tests/test-bra153.ts"

# --- bench (tier 3 only; BRA-93) ---`;
  if (!runShText.includes(runShAnchor)) fail("FIXTURE: the run.sh anchor (bra153 section call) was not found exactly");
  else {
    fs.writeFileSync(
      RUNSH,
      runShText.replace(
        runShAnchor,
        `  env BRA153_WORKDIR="$SCRATCH/bra153" "$BUN" "$HOSTSRC/tests/test-bra153.ts"
section defect8scratch 1 "defect 8 scratch section (fail-then-pass marker — leg fixture, not a suite section)" \\
  "$BUN" "$HOSTSRC/tests/test-defect8-scratch.ts"

# --- bench (tier 3 only; BRA-93) ---`,
      ),
    );
    ok("FIXTURE OK: the scratch section call is added to run.sh");
  }

  const shn = spawnSync("/bin/sh", ["-n", RUNSH], { encoding: "utf8" });
  check(shn.status === 0, `FIXTURE OK: run.sh parses after the fixture edit (sh -n rc=${shn.status ?? "?"})`);
  const invCheck = spawnSync(BUN, [path.join(ROOT, "scripts", "suite-inventory.ts"), "check"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  check(
    invCheck.status === 0,
    `FIXTURE OK: the inventory check passes with the scratch section (rc=${invCheck.status ?? "?"})`,
  );

  // --- (a) The failed chunk is re-driven, not reused ---
  fs.writeFileSync(MARKER, "fail\n");
  const d1 = runSh();
  check(d1.rc === 1, `DRIVE1 OK: the first drive exits 1 (the section fails, got rc=${d1.rc})`);
  check(d1.out.includes("FAILED: defect8scratch"), "DRIVE1 OK: the first drive names the failed section");
  const r1 = readJson(CHUNK_REPORT);
  check(
    r1.ran === 1 && r1.passed === 0 && r1.failed === 1 && JSON.stringify(r1.failedSlugs) === `["${SLUG}"]`,
    `DRIVE1 OK: the chunk report records ran 1 / passed 0 / failed 1, failedSlugs ["${SLUG}"] (got ${JSON.stringify({ ran: r1.ran, passed: r1.passed, failed: r1.failed, failedSlugs: r1.failedSlugs })})`,
  );
  const log1 = fs.readFileSync(SECTION_LOG, "utf8");
  check(!log1.includes(" OK:"), "DRIVE1 OK: the failed section's log has no OK lines");
  check(!fs.existsSync(SECTION_MARKER), "DRIVE1 OK: the failed section leaves no .done marker");
  const mtime1 = logMtime();

  fs.writeFileSync(MARKER, "pass\n");
  const d2 = runSh();
  check(d2.rc === 0, `DRIVE2 OK: the re-drive exits 0 (got rc=${d2.rc})`);
  check(
    d2.out.includes(`DISCARD failed chunk 0 report (ran 1, passed 0, failed 1, failedSlugs ["${SLUG}"]) — re-driving`),
    "DRIVE2 OK: the re-drive logs the DISCARD of the failed chunk report (with ran/passed/failed/failedSlugs)",
  );
  check(d2.out.includes("1 sections ran") && d2.out.includes("skipped 0 via resume"), "DRIVE2 OK: the re-drive ran the section fresh (1 ran, skipped 0 via resume) — not reused");
  const mtime2 = logMtime();
  check(mtime2 > mtime1, `DRIVE2 OK: the section was re-executed (log mtime ${mtime1} -> ${mtime2})`);
  const log2 = fs.readFileSync(SECTION_LOG, "utf8");
  check(log2.includes("CHECK OK: defect8scratch passes"), "DRIVE2 OK: the re-executed section's log shows the pass line");
  const r2 = readJson(CHUNK_REPORT);
  check(
    r2.ran === 1 && r2.passed === 1 && r2.failed === 0 && JSON.stringify(r2.failedSlugs) === "[]",
    `DRIVE2 OK: the new chunk report records ran 1 / passed 1 / failed 0, failedSlugs [] (got ${JSON.stringify({ ran: r2.ran, passed: r2.passed, failed: r2.failed, failedSlugs: r2.failedSlugs })})`,
  );
  check(fs.existsSync(SECTION_MARKER), "DRIVE2 OK: the passing section leaves a .done marker");
  const t2 = readJson(TIER1_REPORT);
  check(
    t2.ran === 1 && t2.passed === 1 && t2.failed === 0,
    `DRIVE2 OK: report-tier1.json records ran 1 / passed 1 / failed 0 (got ${JSON.stringify({ ran: t2.ran, passed: t2.passed, failed: t2.failed })})`,
  );

  // --- (b) The passing path — a chunk whose report records no failure is still reused ---
  const d3 = runSh();
  check(d3.rc === 0, `DRIVE3 OK: the third drive exits 0 (got rc=${d3.rc})`);
  check(!d3.out.includes("DISCARD"), "DRIVE3 OK: the third drive logs no DISCARD (the passing chunk is reused)");
  check(d3.out.includes("0 sections ran") && d3.out.includes("skipped 1 via resume"), "DRIVE3 OK: the third drive reuses the chunk (0 ran, skipped 1 via resume)");
  const mtime3 = logMtime();
  check(mtime3 === mtime2, `DRIVE3 OK: the section was NOT re-executed (log mtime unchanged at ${mtime3})`);
  const r3 = readJson(CHUNK_REPORT);
  check(
    r3.ran === 1 && r3.passed === 1 && r3.failed === 0,
    `DRIVE3 OK: the chunk report is unchanged (ran 1 / passed 1 / failed 0, got ${JSON.stringify({ ran: r3.ran, passed: r3.passed, failed: r3.failed })})`,
  );

  // --- (c) The corrupt-report case — an unparseable chunk report is discarded and re-driven ---
  fs.writeFileSync(CHUNK_REPORT, "this is not json {{{");
  const d4 = runSh();
  check(d4.rc === 0, `DRIVE4 OK: the corrupt-report drive exits 0 (got rc=${d4.rc}) — the combiner does not throw`);
  check(
    d4.out.includes("DISCARD chunk 0 report (unparseable) — re-driving"),
    "DRIVE4 OK: the corrupt-report drive logs the DISCARD (unparseable)",
  );
  check(d4.out.includes("1 sections ran") && d4.out.includes("skipped 0 via resume"), "DRIVE4 OK: the corrupt-report drive re-executed the section (1 ran, skipped 0 via resume)");
  const mtime4 = logMtime();
  check(mtime4 > mtime3, `DRIVE4 OK: the section was re-executed (log mtime ${mtime3} -> ${mtime4})`);
  const r4 = readJson(CHUNK_REPORT);
  check(
    r4.ran === 1 && r4.passed === 1 && r4.failed === 0 && JSON.stringify(r4.failedSlugs) === "[]",
    `DRIVE4 OK: the new chunk report is valid and records ran 1 / passed 1 / failed 0 (got ${JSON.stringify({ ran: r4.ran, passed: r4.passed, failed: r4.failed, failedSlugs: r4.failedSlugs })})`,
  );
} finally {
  restore();
}

if (FAILURES.length > 0) {
  console.log(`\nFAIL: ${FAILURES.length} check(s) failed`);
  process.exit(1);
}
console.log("\nPASS defect 8 leg");
