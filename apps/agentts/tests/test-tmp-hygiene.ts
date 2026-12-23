#!/usr/bin/env bun
/**
 * /tmp hygiene regression test (BACKLOG.md heading 9633, "Unfiled:
 * /tmp hygiene — the tier-1 runner / merge driver cleans scratch on
 * success, or runs use a workspace overlay (High)").
 *
 * The problem (measured twice, Dec 5, 2026): /tmp is a 512M tmpfs.
 * The tier-1 runner's scratch dirs (/tmp/bra44.*, ~49M each) used to
 * accumulate there, and a full /tmp failed a full tier-1 (Dec 5,
 * ~00:47 PST: 90 ran, 71 passed, 19 failed, 18 sections never
 * started) and later threatened the order-80 driver spawn at 98%.
 * A first failure keeps its scratch dir, kept scratch accumulates,
 * later runs fail at mktemp — the cascade.
 *
 * The fix (Option A, primary): a direct run.sh invocation with no
 * TMPDIR defaults it to the workspace overlay ($HOME/workspace/tmp
 * — the same dir the resume base already uses) instead of /tmp.
 * Option B (the runner cleans its scratch on success, keeps it on
 * failure and names it) already exists in run.sh's EXIT trap; this
 * test pins it too, so a regression of either half fails here.
 *
 *   A. Default overlay: run.sh --bash --only bra103 with TMPDIR
 *      unset. The run passes, its `scratch:` line names a dir under
 *      $HOME/workspace/tmp, no new /tmp/bra44.* dir appears, and the
 *      scratch dir is gone afterwards (success cleans it).
 *   B. Failure keeps + names: the same run against a gate-passing
 *      but unbuildable vendor tree (archive magic + BRA-42 header
 *      declaration, nothing else — the vendor gate accepts it, the
 *      C compile then fails). rc != 0, stderr names the kept
 *      scratch under the overlay ("scratch kept for inspection: ..."),
 *      and the named dir still exists afterwards. (A bogus
 *      DQUICKTS no longer reaches scratch creation: the vendor
 *      gate refuses it named first — tests/test-vendor-gate.ts.)
 *   C. Mid-run degrade: the same run inside a private mount
 *      namespace whose /tmp is a 16M tmpfs filled to 100% (the Dec 5
 *      cascade, replayed in miniature — a failed run's scratch
 *      would have filled it). The run still passes: its scratch
 *      lives in the overlay, never in /tmp. The namespace is
 *      private (unshare -rm), so the shared /tmp is untouched.
 *      The degrade is verified real before the run: a 1M write to
 *      the namespaced /tmp must fail, or the test refuses loudly
 *      instead of passing on a fake degrade.
 *
 * All run.sh invocations use a private AGENTTS_RUN_RESUME_BASE under
 * the test's workdir (never the shared resume base — a concurrent
 * tier-1 in another copy must not see these runs' markers or host
 * cache). Check A warms the C host cache; check C reuses it, so no
 * C build runs inside the namespaced /tmp. The workdir itself lives
 * under the overlay ($HOME/workspace/tmp), never under /tmp — the
 * namespaced /tmp hides the real one, so a workdir under /tmp would
 * be unreachable inside the namespace.
 *
 * Run: bun tests/test-tmp-hygiene.ts (run.sh runs it in tier 1).
 * Exit 0 on PASS, 1 on any mismatch.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const RUNSH = path.join(ROOT, "run.sh");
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

const HOME = process.env.HOME;
if (!HOME) {
  fail("TMP-HYGIENE SETUP: $HOME is unset — the workspace overlay path cannot be computed");
  process.exit(1);
}
const OVERLAY = path.join(HOME, "workspace", "tmp");
fs.mkdirSync(OVERLAY, { recursive: true });

// The C host build needs a patched dquickts tree: the merge driver
// always passes DQUICKTS explicitly (its default is the minimal
// tree below), and an unset DQUICKTS makes run.sh's vendor gate
// fall back to the vendored tree, which is absent — so a direct
// run.sh invocation without DQUICKTS is VENDOR REFUSED before any
// section runs. Pass it through (honoring an env override) for the
// passing runs; check B overrides it with an unbuildable tree on
// purpose.
const DQUICKTS = process.env.DQUICKTS ?? "/home/hatch/workspace/dquickts-build-minimal";

const WORKDIR = fs.mkdtempSync(path.join(OVERLAY, "tmp-hygiene-"));
const RESUME_BASE = path.join(WORKDIR, "resume-base");
fs.mkdirSync(RESUME_BASE, { recursive: true });

// run.sh's RCFILE lands at /.rc-<slug> when its mktemp fails and
// leaves SCRATCH empty (root can write /); a pre-fix degrade run
// would create it. Track pre-existence so the cleanup below only
// removes a file this test's run created.
const RCFILE = "/.rc-bra103";
const RCFILE_PREEXISTED = fs.existsSync(RCFILE);

const bra44Dirs = (): string[] =>
  fs
    .readdirSync("/tmp")
    .filter((f) => f.startsWith("bra44."))
    .sort();
const scratchOf = (out: string): string | null => {
  const m = out.match(/^scratch: (\S+)$/m);
  return m ? m[1] : null;
};

type RunResult = { rc: number | null; out: string };
const runSh = (args: string[], extraEnv: Record<string, string>): RunResult => {
  const r = spawnSync("/usr/bin/env", ["-u", "TMPDIR", RUNSH, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...extraEnv },
  });
  return { rc: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};

try {
  // A. Default overlay: TMPDIR unset, passing run.
  const beforeA = bra44Dirs();
  const resumeA = path.join(WORKDIR, "resume-a");
  const a = runSh(["--bash", "--only", "bra103", "--resume-dir", resumeA], {
    AGENTTS_RUN_RESUME_BASE: RESUME_BASE,
    DQUICKTS,
  });
  const scratchA = scratchOf(a.out);
  check(a.rc === 0, `TMP-HYGIENE A RUN OK: run.sh --only bra103 with TMPDIR unset passes (rc ${a.rc ?? "null"})`);
  check(
    !!scratchA && scratchA.startsWith(OVERLAY + "/"),
    `TMP-HYGIENE A OVERLAY OK: scratch lives under the workspace overlay ${OVERLAY} (got ${scratchA ?? "(no scratch: line)"})`,
  );
  check(
    !!scratchA && scratchA.includes("/bra44."),
    `TMP-HYGIENE A SCRATCH OK: scratch dir is a bra44.* dir (got ${scratchA ?? "(no scratch: line)"})`,
  );
  check(
    /^PASS tier 1 /m.test(a.out),
    `TMP-HYGIENE A PASS OK: run prints a tier-1 PASS line`,
  );
  check(
    JSON.stringify(bra44Dirs()) === JSON.stringify(beforeA),
    `TMP-HYGIENE A TMP-UNTOUCHED OK: no new /tmp/bra44.* dir appeared (before ${JSON.stringify(beforeA)}, after ${JSON.stringify(bra44Dirs())})`,
  );
  check(
    !scratchA || !fs.existsSync(scratchA),
    `TMP-HYGIENE A CLEANED OK: successful run's scratch is gone afterwards (${scratchA ?? "(no scratch: line)"})`,
  );

  // B. Failure keeps scratch and names it. The vendor tree passes
  // the gate (archive magic + quickjs.h declaring
  // JS_AbandonSuspended) but cannot build the C host (the header
  // declares nothing else), so the compile fails after scratch is
  // created — the failure this leg pins.
  const fakeTree = path.join(WORKDIR, "unbuildable-dquickts");
  fs.mkdirSync(fakeTree, { recursive: true });
  fs.writeFileSync(path.join(fakeTree, "libquickjs.a"), "!<arch>\n");
  fs.writeFileSync(
    path.join(fakeTree, "quickjs.h"),
    "void JS_AbandonSuspended(void);\n",
  );
  const resumeB = path.join(WORKDIR, "resume-b");
  const b = runSh(["--bash", "--only", "bra103", "--resume-dir", resumeB], {
    AGENTTS_RUN_RESUME_BASE: RESUME_BASE,
    DQUICKTS: fakeTree,
  });
  const keptB = b.out.match(/^scratch kept for inspection: (\S+)$/m)?.[1] ?? null;
  check(b.rc !== 0, `TMP-HYGIENE B FAILS OK: run with an unbuildable vendor tree exits non-zero (rc ${b.rc ?? "null"})`);
  check(
    !!keptB && keptB.startsWith(OVERLAY + "/"),
    `TMP-HYGIENE B KEPT-OVERLAY OK: kept scratch is under the workspace overlay ${OVERLAY} (got ${keptB ?? "(no 'scratch kept' line)"})`,
  );
  check(
    !!keptB && fs.existsSync(keptB),
    `TMP-HYGIENE B KEPT-EXISTS OK: failed run's scratch still exists for debugging (${keptB ?? "(no 'scratch kept' line)"})`,
  );
  if (keptB && fs.existsSync(keptB)) fs.rmSync(keptB, { recursive: true, force: true });

  // C. Mid-run degrade: /tmp is a 16M tmpfs filled to 100% inside
  // a private mount namespace; the run must still pass.
  const whichUnshare = spawnSync("which", ["unshare"], { encoding: "utf8" });
  if (whichUnshare.status !== 0) {
    fail("TMP-HYGIENE C SETUP: `unshare` is not on PATH — the private-namespace degrade cannot run");
  } else {
    const resumeC = path.join(WORKDIR, "resume-c");
    const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
    const script = [
      "set -u",
      "mount -t tmpfs -o size=16M tmpfs /tmp || exit 3",
      "dd if=/dev/zero of=/tmp/fill bs=1M count=16 2>/dev/null",
      // The degrade is real only when a 1M write to /tmp fails.
      "if dd if=/dev/zero of=/tmp/probe-write bs=1M count=1 2>/dev/null; then echo DEGRADE-NOT-REAL; rm -f /tmp/probe-write; exit 4; fi",
      `env -u TMPDIR AGENTTS_RUN_RESUME_BASE=${q(RESUME_BASE)} DQUICKTS=${q(DQUICKTS)} ${q(RUNSH)} --bash --only bra103 --resume-dir ${q(resumeC)}`,
    ].join("\n");
    const c = spawnSync("unshare", ["-rm", "sh", "-c", script], {
      encoding: "utf8",
      env: { ...process.env },
    });
    const outC = `${c.stdout ?? ""}${c.stderr ?? ""}`;
    const scratchC = scratchOf(outC);
    check(
      c.status === 0,
      `TMP-HYGIENE C DEGRADE OK: run passes with /tmp 100% full in a private namespace (rc ${c.status ?? "null"}; ${outC.includes("DEGRADE-NOT-REAL") ? "the degrade was NOT real" : c.status === 3 ? "the tmpfs mount failed" : "see log"})`,
    );
    check(
      !!scratchC && scratchC.startsWith(OVERLAY + "/"),
      `TMP-HYGIENE C OVERLAY OK: scratch under the full /tmp still lives in the overlay ${OVERLAY} (got ${scratchC ?? "(no scratch: line)"})`,
    );
    check(
      /^PASS tier 1 /m.test(outC),
      `TMP-HYGIENE C PASS OK: degraded run prints a tier-1 PASS line`,
    );
    check(
      !scratchC || !fs.existsSync(scratchC),
      `TMP-HYGIENE C CLEANED OK: degraded run's scratch is gone afterwards (${scratchC ?? "(no scratch: line)"})`,
    );
  }
} finally {
  fs.rmSync(WORKDIR, { recursive: true, force: true });
  if (!RCFILE_PREEXISTED && fs.existsSync(RCFILE)) fs.rmSync(RCFILE, { force: true });
}

if (FAILURES.length) {
  console.log(`\nFAIL tmp-hygiene suite (${FAILURES.length} failure(s))`);
  process.exit(1);
}
console.log("\nPASS tmp-hygiene suite (/tmp hygiene: direct runs use the workspace overlay; failure keeps + names scratch; runs survive a full /tmp)");
