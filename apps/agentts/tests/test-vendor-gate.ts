#!/usr/bin/env bun
/**
 * Vendor dquickts absence gate (next-slices 2026-12-23 slice 2).
 *
 * The C host links libquickjs.a from the dquickts vendor tree:
 * $DQUICKTS when set, else packages/durablets/vendor/dquickts
 * (installed by re-vendor.sh; a fresh clone has none). Before this
 * slice the absence surfaced only at the make step — after the
 * inventory check, fingerprint, resume dir, and scratch were
 * already created — an incomplete tree (libquickjs.a without
 * quickjs.h) crashed mid-build on a raw compiler fatal, and a
 * warm host cache bypassed the missing vendor entirely (verified
 * first-hand: a seeded default-key cache + absent vendor = PASS).
 *
 * Now run.sh checks the required pieces at the first-run gate —
 * before the fingerprint, resume dir, scratch, or C host build —
 * and refuses named (VENDOR REFUSED: ... + the re-vendor/DQUICKTS
 * install hint), exit nonzero, nothing built or run. The Makefile
 * check-engine refuses the same way for a direct `make`.
 *
 *   A. Absent default: no $DQUICKTS and no vendored tree (on a
 *      machine where the tree IS vendored, the leg instead proves
 *      the default tree is accepted — named either way, never a
 *      silent skip; the override legs pin the same gate code).
 *   B. Hostile overrides: nonexistent path, empty dir, file-not-
 *      dir, lib-only, header-only, unpatched header (no
 *      JS_AbandonSuspended), garbage archive, empty lib — each
 *      refuses named with the missing piece, the install hint,
 *      and no resume/scratch state created.
 *   C. Warm-cache bypass closed: a seeded host cache for the
 *      bogus $DQUICKTS value does not let the run through.
 *   D. --help / --list need no vendor tree.
 *   E. Makefile: direct make with absent / incomplete trees
 *      refuses VENDOR REFUSED and creates no output.
 *   F. Cross-shift: the refusal is byte-identical across fresh
 *      processes, and a subsequent valid $DQUICKTS run on the
 *      same resume base passes — no poisoned state.
 *
 * Every run.sh invocation uses a private AGENTTS_RUN_RESUME_BASE
 * and TMPDIR under the workdir (never the shared resume base — a
 * concurrent tier-1 in another copy must not see these runs).
 * The valid tree comes from $DQUICKTS (run.sh forwards the proof's
 * setting), else the vendored tree, else the VM-local build trees.
 *
 * Run: bun tests/test-vendor-gate.ts (run.sh runs it in tier 1).
 * Exit 0 on PASS, 1 on any mismatch.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const REPO = path.resolve(ROOT, "..", "..");
const RUNSH = path.join(ROOT, "run.sh");
const CORE = path.join(REPO, "packages", "durablets");
const DEFAULT_VENDOR = path.join(CORE, "vendor", "dquickts");

const FAILURES: string[] = [];
function fail(msg: string): void {
  console.log(`FAIL: ${msg}`);
  FAILURES.push(msg);
}
function check(cond: boolean, msg: string): void {
  if (cond) console.log(msg);
  else fail(msg);
}

const HOME = process.env.HOME ?? os.homedir();
const WORKDIR =
  process.env.VENDOR_GATE_WORKDIR ??
  fs.mkdtempSync(path.join(HOME, "workspace", "tmp", "vendor-gate-"));
fs.mkdirSync(WORKDIR, { recursive: true });
const TMP = path.join(WORKDIR, "tmp");
fs.mkdirSync(TMP, { recursive: true });

/** A tree the gate must accept: both pieces present, archive
 * magic, BRA-42 declaration. */
function isValidTree(p: string | undefined): p is string {
  if (!p) return false;
  try {
    const lib = path.join(p, "libquickjs.a");
    const hdr = path.join(p, "quickjs.h");
    if (!fs.statSync(p).isDirectory()) return false;
    if (fs.statSync(lib).size === 0 || fs.statSync(hdr).size === 0) return false;
    const magic = fs.readFileSync(lib).subarray(0, 8).toString("latin1");
    if (magic !== "!<arch>\n" && magic !== "!<thin>\n") return false;
    return fs.readFileSync(hdr, "utf8").includes("JS_AbandonSuspended");
  } catch {
    return false;
  }
}
const VALID = [
  process.env.DQUICKTS,
  DEFAULT_VENDOR,
  path.join(HOME, "workspace", "dquickts-build"),
  path.join(HOME, "workspace", "dquickts-build-minimal"),
].find(isValidTree);
if (!VALID) {
  fail(
    "VENDOR-GATE SETUP: no valid dquickts tree found ($DQUICKTS, vendored tree, ~/workspace/dquickts-build[-minimal]) — the valid-run leg cannot run",
  );
  process.exit(1);
}

type RunResult = { rc: number | null; out: string; err: string };
let legN = 0;
/** Invoke run.sh with a fresh private resume base. `dquickts`
 * undefined = unset the variable entirely. */
function runSh(
  args: string[],
  dquickts: string | undefined,
  resumeBase?: string,
): RunResult & { resumeBase: string } {
  legN++;
  const base = resumeBase ?? path.join(WORKDIR, `resume-${legN}`);
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    AGENTTS_RUN_RESUME_BASE: base,
    TMPDIR: TMP,
  };
  if (dquickts === undefined) delete env.DQUICKTS;
  else env.DQUICKTS = dquickts;
  const r = spawnSync(RUNSH, args, { encoding: "utf8", env });
  return { rc: r.status, out: r.stdout ?? "", err: r.stderr ?? "", resumeBase: base };
}

const HINT = /re-vendor\.sh <pinned-commit>/;
const HINT2 = /DQUICKTS=\/path\/to\/dquickts/;
/** The shared refusal contract: named, hinted, nothing built/run,
 * no resume or scratch state created. */
function checkRefusal(
  label: string,
  r: RunResult & { resumeBase: string },
  reason: RegExp,
): void {
  const all = r.out + r.err;
  check(r.rc !== 0 && r.rc !== null, `VENDOR-GATE ${label} RC OK: exits nonzero (rc ${r.rc ?? "null"})`);
  check(
    /VENDOR REFUSED: /.test(r.err) && reason.test(r.err),
    `VENDOR-GATE ${label} NAMED OK: stderr names VENDOR REFUSED + ${reason} (got: ${r.err.split("\n")[0] ?? "(empty)"})`,
  );
  check(
    HINT.test(r.err) && HINT2.test(r.err) && /Nothing was built or run/.test(r.err),
    `VENDOR-GATE ${label} HINT OK: install hint names re-vendor.sh and the DQUICKTS override`,
  );
  check(
    !/scratch:|building the core|using cached C host|^PASS /m.test(all),
    `VENDOR-GATE ${label} NOTHING-RUN OK: no scratch, no host build, no section ran`,
  );
  check(
    !fs.existsSync(r.resumeBase),
    `VENDOR-GATE ${label} NO-STATE OK: no resume base created at ${r.resumeBase}`,
  );
  check(
    fs.readdirSync(TMP).filter((f) => f.startsWith("bra44.")).length === 0,
    `VENDOR-GATE ${label} NO-SCRATCH OK: no bra44.* scratch dir created`,
  );
}

// --- A. absent default (or vendored default accepted) ---
if (!isValidTree(DEFAULT_VENDOR)) {
  const a = runSh(["--bash", "--only", "layering"], undefined);
  checkRefusal("A ABSENT-DEFAULT", a, /vendor tree absent at .*vendor\/dquickts \(the default vendored tree\)/);
} else {
  const a = runSh(["--bash", "--only", "layering"], undefined);
  check(
    a.rc === 0 && /^PASS tier 1 /m.test(a.out),
    `VENDOR-GATE A VENDORED-DEFAULT OK: vendored tree present on this machine and accepted with no $DQUICKTS (rc ${a.rc ?? "null"})`,
  );
}

// --- B. hostile overrides ---
const emptyDir = path.join(WORKDIR, "empty-tree");
fs.mkdirSync(emptyDir, { recursive: true });
const fileTree = path.join(WORKDIR, "file-tree");
fs.writeFileSync(fileTree, "not a directory\n");
const libOnly = path.join(WORKDIR, "lib-only");
fs.mkdirSync(libOnly, { recursive: true });
fs.symlinkSync(path.join(VALID, "libquickjs.a"), path.join(libOnly, "libquickjs.a"));
const headerOnly = path.join(WORKDIR, "header-only");
fs.mkdirSync(headerOnly, { recursive: true });
fs.copyFileSync(path.join(VALID, "quickjs.h"), path.join(headerOnly, "quickjs.h"));
const unpatched = path.join(WORKDIR, "unpatched");
fs.mkdirSync(unpatched, { recursive: true });
fs.symlinkSync(path.join(VALID, "libquickjs.a"), path.join(unpatched, "libquickjs.a"));
fs.writeFileSync(path.join(unpatched, "quickjs.h"), "/* upstream header, no BRA-42 */\n");
const garbage = path.join(WORKDIR, "garbage-archive");
fs.mkdirSync(garbage, { recursive: true });
fs.copyFileSync(path.join(VALID, "quickjs.h"), path.join(garbage, "quickjs.h"));
fs.writeFileSync(path.join(garbage, "libquickjs.a"), "this is not an archive\n");
const emptyLib = path.join(WORKDIR, "empty-lib");
fs.mkdirSync(emptyLib, { recursive: true });
fs.copyFileSync(path.join(VALID, "quickjs.h"), path.join(emptyLib, "quickjs.h"));
fs.writeFileSync(path.join(emptyLib, "libquickjs.a"), "");

const nonexistent = path.join(WORKDIR, "nonexistent-dquickts");
checkRefusal("B1 NONEXISTENT", runSh(["--bash", "--only", "layering"], nonexistent), /vendor tree absent at .* \(the \$DQUICKTS override\)/);
checkRefusal("B2 EMPTY-DIR", runSh(["--bash", "--only", "layering"], emptyDir), /incomplete — missing or empty: libquickjs\.a quickjs\.h/);
checkRefusal("B3 FILE-NOT-DIR", runSh(["--bash", "--only", "layering"], fileTree), /is not a directory/);
checkRefusal("B4 LIB-ONLY", runSh(["--bash", "--only", "layering"], libOnly), /incomplete — missing or empty: quickjs\.h/);
checkRefusal("B5 HEADER-ONLY", runSh(["--bash", "--only", "layering"], headerOnly), /incomplete — missing or empty: libquickjs\.a/);
checkRefusal("B6 UNPATCHED", runSh(["--bash", "--only", "layering"], unpatched), /does not declare JS_AbandonSuspended \(the BRA-42 patch is missing\)/);
checkRefusal("B7 GARBAGE-ARCHIVE", runSh(["--bash", "--only", "layering"], garbage), /libquickjs\.a is not a readable archive/);
checkRefusal("B8 EMPTY-LIB", runSh(["--bash", "--only", "layering"], emptyLib), /incomplete — missing or empty: libquickjs\.a/);

// --- C. warm-cache bypass closed ---
// Seed the host cache exactly as run.sh keys it (durablets.c hash
// + $DQUICKTS string hash) for the bogus tree; the gate must
// still refuse before the cache is ever consulted.
{
  const cHash = createHash("sha256")
    .update(fs.readFileSync(path.join(CORE, "src", "durablets.c")))
    .digest("hex")
    .slice(0, 16);
  const dqHash = createHash("sha256").update(nonexistent).digest("hex").slice(0, 8);
  const key = `${cHash}-${dqHash}`;
  const base = path.join(WORKDIR, "resume-warm-cache");
  const cacheDir = path.join(base, "host-cache", key);
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(path.join(cacheDir, "durablets"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  fs.writeFileSync(path.join(cacheDir, "key"), `${key}\n`);
  const c = runSh(["--bash", "--only", "layering"], nonexistent, base);
  check(
    c.rc !== 0 && /VENDOR REFUSED: /.test(c.err) && !/using cached C host/.test(c.out + c.err),
    `VENDOR-GATE C WARM-CACHE OK: seeded host cache (${key}) does not bypass the gate (rc ${c.rc ?? "null"})`,
  );
}

// --- D. --help / --list need no vendor ---
{
  const help = runSh(["--help"], nonexistent);
  check(
    help.rc === 0 && /VENDOR GATE/.test(help.out),
    `VENDOR-GATE D HELP OK: --help works with an absent vendor and documents the gate (rc ${help.rc ?? "null"})`,
  );
  const list = runSh(["--list"], nonexistent);
  check(
    list.rc === 0 && /^vendor-gate\s/m.test(list.out),
    `VENDOR-GATE D LIST OK: --list works with an absent vendor and lists vendor-gate (rc ${list.rc ?? "null"})`,
  );
}

// --- E. Makefile check-engine ---
{
  const make = (dquickts: string, outDir: string): RunResult => {
    const r = spawnSync(
      "make",
      ["-C", CORE, `DQUICKTS=${dquickts}`, `OUT_DIR=${outDir}`, "durablets"],
      { encoding: "utf8", env: { ...process.env } },
    );
    return { rc: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
  };
  const outE1 = path.join(WORKDIR, "make-out-absent");
  const e1 = make(nonexistent, outE1);
  check(
    e1.rc !== 0 && /VENDOR REFUSED: dquickts vendor tree absent/.test(e1.err) && HINT.test(e1.err),
    `VENDOR-GATE E1 MAKE-ABSENT OK: direct make refuses named with the hint (rc ${e1.rc ?? "null"})`,
  );
  check(
    !fs.existsSync(path.join(outE1, "durablets")),
    `VENDOR-GATE E1 MAKE-NO-OUTPUT OK: no binary built on refusal`,
  );
  const outE2 = path.join(WORKDIR, "make-out-lib-only");
  const e2 = make(libOnly, outE2);
  check(
    e2.rc !== 0 && /VENDOR REFUSED: .*incomplete — missing or empty: quickjs\.h/.test(e2.err),
    `VENDOR-GATE E2 MAKE-INCOMPLETE OK: lib-only tree refuses named, no compiler crash (rc ${e2.rc ?? "null"})`,
  );
  check(
    !fs.existsSync(path.join(outE2, "durablets")),
    `VENDOR-GATE E2 MAKE-NO-OUTPUT OK: no binary built on refusal`,
  );
}

// --- F. cross-shift: deterministic refusal, then valid succeeds ---
{
  const base = path.join(WORKDIR, "resume-cross-shift");
  const f1 = runSh(["--bash", "--only", "layering"], nonexistent, base);
  const f2 = runSh(["--bash", "--only", "layering"], nonexistent, base);
  check(
    f1.rc !== 0 && f2.rc !== 0 && f1.err === f2.err && f1.out === f2.out,
    `VENDOR-GATE F DETERMINISTIC OK: refusal byte-identical across fresh processes`,
  );
  check(
    !fs.existsSync(base),
    `VENDOR-GATE F NO-POISON OK: refused attempts created no resume state to poison the next run`,
  );
  const f3 = runSh(["--bash", "--only", "layering"], VALID, base);
  check(
    f3.rc === 0 && /^PASS tier 1 .*--only layering/m.test(f3.out),
    `VENDOR-GATE F VALID-AFTER-REFUSAL OK: valid $DQUICKTS run on the same resume base passes (rc ${f3.rc ?? "null"})`,
  );
  // Warm path still fast-paths: second valid run reuses the cache.
  const f4 = runSh(["--bash", "--only", "layering"], VALID, base);
  check(
    f4.rc === 0 && /using cached C host/.test(f4.out),
    `VENDOR-GATE F WARM-CACHE OK: valid tree + warm cache still takes the fast path (rc ${f4.rc ?? "null"})`,
  );
}

if (FAILURES.length) {
  console.log(`\nFAIL vendor-gate suite (${FAILURES.length} failure(s))`);
  process.exit(1);
}
console.log(
  "\nPASS vendor-gate suite (absent/incomplete dquickts vendor tree refused named at the first-run gate with install hint, nothing built or run; warm cache does not bypass; valid run after refusal passes)",
);
