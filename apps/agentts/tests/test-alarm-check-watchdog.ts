#!/usr/bin/env bun
/**
 * Tests for the alarm-check watchdog (defect 12, parent Fleet Ops /
 * BRA-137).
 *
 * The fleet-health alarm check writes its verdict to a per-run file;
 * six checks ran and wrote nothing (17:22, 18:52, 20:52, 22:52,
 * 23:22 Nov 23; 19:22 Nov 24). The watchdog
 * (scripts/alarm-check-watchdog.ts) is the detector: given the runs
 * that fired, it reports for each whether its per-run file exists,
 * checking BOTH filename patterns the writer uses
 * (`alarm-check-*` and `fleet-ops-alarm-check-*`).
 *
 *   A. Pure unit checks on synthetic fixture dirs (never the real
 *      goal workspace): present under each pattern, neither file,
 *      both patterns, a slot with no fired run, a third-pattern file,
 *      a malformed timestamp, the 05:22/05:52 control.
 *   B. CLI checks (spawn the script with bun): exit 0 when every
 *      fired run has a file, exit 1 naming the missing run, exit 2
 *      on a malformed timestamp or a missing dir, --runs-file.
 *   C. The probe against the real hidden_files dir (READ-ONLY —
 *      the test never writes there): the six missing instances are
 *      detected as missing, the 05:22/05:52 control is present, a
 *      sample of present Nov 23 runs is present, and the missing set
 *      over the probed runs is exactly the six.
 *
 *   ALARMCHECKWATCHDOG_WORKDIR=/tmp/... bun tests/test-alarm-check-watchdog.ts
 *   (run.sh sets the workdir when it runs this test; the default is
 *   a tmp dir. The §C probe reads
 *   ~/workspace/goals/agentts-r2-milestone/hidden_files/ — a missing
 *   dir fails loudly, because the probe needs the real record.)
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import {
  checkAlarmCheckFiles,
  expectedAlarmCheckFiles,
  isValidRunTs,
} from "../scripts/alarm-check-watchdog.ts";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const BUN = "/opt/hatch-image/bin/bun";
const SCRIPT = path.join(ROOT, "scripts", "alarm-check-watchdog.ts");
const WORKDIR =
  process.env.ALARMCHECKWATCHDOG_WORKDIR ||
  path.join(os.tmpdir(), "alarm-check-watchdog-test");
const REAL_DIR = path.join(
  os.homedir(),
  "workspace",
  "goals",
  "agentts-r2-milestone",
  "hidden_files",
);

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
function eq(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function fixture(name: string, files: string[]): string {
  const dir = path.join(WORKDIR, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const f of files) fs.writeFileSync(path.join(dir, f), `# ${f}\n`);
  return dir;
}

function runCli(args: string[]): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [SCRIPT, ...args], { encoding: "utf8" });
  return { rc: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

/** The six missing instances (verified by the lead from the files). */
const MISSING_SIX = [
  "2026-11-23-1722",
  "2026-11-23-1852",
  "2026-11-23-2052",
  "2026-11-23-2252",
  "2026-11-23-2322",
  "2026-11-24-1922",
];
/** The control: NOT missing (files exist under alarm-check-*). */
const CONTROL_TWO = ["2026-11-24-0522", "2026-11-24-0552"];

async function main(): Promise<number> {
  fs.rmSync(WORKDIR, { recursive: true, force: true });
  fs.mkdirSync(WORKDIR, { recursive: true });

  // §A — the pure function on synthetic fixture dirs.
  {
    const dir = fixture("a-current", ["alarm-check-2026-11-24-0522.md"]);
    const r = checkAlarmCheckFiles({ runs: ["2026-11-24-0522"], dir });
    check(eq(r.present, ["2026-11-24-0522"]) && eq(r.missing, []),
      `ALARM-CHECK OK: fired run with a file under alarm-check-* is present (found ${r.found["2026-11-24-0522"]})`);
  }
  {
    const dir = fixture("a-old", ["fleet-ops-alarm-check-2026-11-23-1752.md"]);
    const r = checkAlarmCheckFiles({ runs: ["2026-11-23-1752"], dir });
    check(eq(r.present, ["2026-11-23-1752"]) && eq(r.missing, []),
      `ALARM-CHECK OK: fired run with a file under fleet-ops-alarm-check-* is present (found ${r.found["2026-11-23-1752"]})`);
  }
  {
    const dir = fixture("a-empty", []);
    const r = checkAlarmCheckFiles({ runs: ["2026-11-23-1722"], dir });
    check(eq(r.missing, ["2026-11-23-1722"]) && eq(r.present, []),
      `ALARM-CHECK OK: fired run with neither file is missing (checked ${expectedAlarmCheckFiles("2026-11-23-1722").join(", ")})`);
  }
  {
    const dir = fixture("a-both", [
      "alarm-check-2026-11-23-1752.md",
      "fleet-ops-alarm-check-2026-11-23-1752.md",
    ]);
    const r = checkAlarmCheckFiles({ runs: ["2026-11-23-1752"], dir });
    check(eq(r.present, ["2026-11-23-1752"]) && r.found["2026-11-23-1752"] === "alarm-check-2026-11-23-1752.md",
      `ALARM-CHECK OK: fired run with both patterns present is present (current pattern wins: ${r.found["2026-11-23-1752"]})`);
  }
  {
    const dir = fixture("a-unlisted", ["alarm-check-2026-11-23-1752.md"]);
    const r = checkAlarmCheckFiles({ runs: ["2026-11-23-1722"], dir });
    check(eq(r.runs, ["2026-11-23-1722"]) && eq(r.missing, ["2026-11-23-1722"]) && !("2026-11-23-1752" in r.found),
      `ALARM-CHECK OK: a slot with no fired run is not flagged (only listed runs are checked)`);
  }
  {
    const dir = fixture("a-third", ["check-2026-11-24-1922.md"]);
    const r = checkAlarmCheckFiles({ runs: ["2026-11-24-1922"], dir });
    check(eq(r.missing, ["2026-11-24-1922"]),
      `ALARM-CHECK OK: a file under a third pattern does not count (check-2026-11-24-1922.md is not a writer pattern)`);
  }
  {
    let threw = "";
    try {
      checkAlarmCheckFiles({ runs: ["not-a-timestamp"], dir: WORKDIR });
    } catch (e) {
      threw = (e as Error).message;
    }
    check(/malformed run timestamp/.test(threw) && !isValidRunTs("not-a-timestamp") && isValidRunTs("2026-11-24-1922"),
      `ALARM-CHECK OK: a malformed timestamp is refused loudly (threw: ${threw.slice(0, 60)})`);
  }
  {
    const dir = fixture("a-control", [
      "alarm-check-2026-11-24-0522.md",
      "alarm-check-2026-11-24-0552.md",
    ]);
    const r = checkAlarmCheckFiles({ runs: CONTROL_TWO, dir });
    check(eq(r.present, CONTROL_TWO) && eq(r.missing, []),
      `ALARM-CHECK OK: the 05:22/05:52 control is present under alarm-check-* (not missing)`);
  }

  // §B — the CLI (spawn the script with bun).
  {
    const dir = fixture("b-present", [
      "alarm-check-2026-11-24-0522.md",
      "alarm-check-2026-11-24-0552.md",
    ]);
    const r = runCli(["--dir", dir, "--runs", CONTROL_TWO.join(",")]);
    check(r.rc === 0 && /all 2 fired run\(s\) have a per-run file/.test(r.out),
      `ALARM-CHECK OK: CLI exits 0 when every fired run has a file (rc ${r.rc})`);
  }
  {
    const dir = fixture("b-missing", []);
    const r = runCli(["--dir", dir, "--runs", "2026-11-23-1722"]);
    check(r.rc === 1 && /MISSING 2026-11-23-1722/.test(r.out),
      `ALARM-CHECK OK: CLI exits 1 and names the missing run (rc ${r.rc})`);
  }
  {
    const dir = fixture("b-badts", []);
    const r = runCli(["--dir", dir, "--runs", "bogus"]);
    check(r.rc === 2 && /malformed run timestamp/.test(r.err + r.out),
      `ALARM-CHECK OK: CLI refuses a malformed timestamp with exit 2 (rc ${r.rc})`);
  }
  {
    const dir = fixture("b-runsfile", [
      "alarm-check-2026-11-24-0522.md",
      "alarm-check-2026-11-24-0552.md",
    ]);
    const runsFile = path.join(WORKDIR, "b-runs.txt");
    fs.writeFileSync(runsFile, CONTROL_TWO.join("\n") + "\n");
    const r = runCli(["--dir", dir, "--runs-file", runsFile]);
    check(r.rc === 0 && /all 2 fired run\(s\) have a per-run file/.test(r.out),
      `ALARM-CHECK OK: CLI --runs-file reads one timestamp per line (rc ${r.rc})`);
  }
  {
    const r = runCli(["--dir", path.join(WORKDIR, "no-such-dir"), "--runs", "2026-11-24-0522"]);
    check(r.rc === 2 && /does not exist/.test(r.err + r.out),
      `ALARM-CHECK OK: CLI refuses a missing dir with exit 2 (rc ${r.rc})`);
  }

  // §C — the probe against the real hidden_files dir (READ-ONLY).
  if (!fs.existsSync(REAL_DIR) || !fs.statSync(REAL_DIR).isDirectory()) {
    fail(`ALARM-CHECK probe: the real hidden_files dir is missing (${REAL_DIR}) — the probe needs the real record`);
  } else {
    const r6 = checkAlarmCheckFiles({ runs: MISSING_SIX, dir: REAL_DIR });
    check(eq([...r6.missing].sort(), [...MISSING_SIX].sort()) && eq(r6.present, []),
      `ALARM-CHECK OK: the six missing instances are detected as missing (${r6.missing.join(", ")})`);
    const rc = checkAlarmCheckFiles({ runs: CONTROL_TWO, dir: REAL_DIR });
    check(eq(rc.present, CONTROL_TWO) && eq(rc.missing, []),
      `ALARM-CHECK OK: the 05:22/05:52 control is present in the real dir (not missing)`);
    const sample = ["2026-11-23-1752", "2026-11-23-1822", "2026-11-23-1922", "2026-11-23-2022"];
    const rs = checkAlarmCheckFiles({ runs: sample, dir: REAL_DIR });
    check(eq(rs.present, sample) && eq(rs.missing, []),
      `ALARM-CHECK OK: present Nov 23 runs are detected as present (${rs.present.join(", ")})`);
    const all = [...MISSING_SIX, ...CONTROL_TWO, ...sample];
    const ra = checkAlarmCheckFiles({ runs: all, dir: REAL_DIR });
    check(eq([...ra.missing].sort(), [...MISSING_SIX].sort()),
      `ALARM-CHECK OK: the missing set over the probed runs is exactly the six (no extra missing)`);
  }

  console.log("");
  if (FAILURES.length) {
    console.log(`ALARM-CHECK FAIL: ${FAILURES.length} check(s) failed`);
    for (const f of FAILURES) console.log(`  - ${f}`);
    return 1;
  }
  console.log("PASS alarm-check-watchdog (pure unit checks, CLI checks, real-record probe — all through the watchdog script, read-only on the real dir)");
  return 0;
}

process.exit(await main());
