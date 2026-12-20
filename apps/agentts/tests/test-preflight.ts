#!/usr/bin/env bun
/**
 * Tests for the batch pre-flight (scripts/preflight.ts +
 * section-reads.json).
 *
 *   A. The reads map is current and complete: a re-scan
 *      byte-matches the checked-in map; every inventory section is
 *      in it; bra176 reads suite-inventory.json (the transitive
 *      case — via a spawned `scripts/suite-inventory.ts check` —
 *      which a literal grep misses, and which is what makes the
 *      defect-28 proof case work); the reader counts derive from
 *      the fresh re-scan, not from fixed literals, so a section
 *      addition that regenerates the map needs no test update; the
 *      unresolved bucket holds only the documented residual gaps.
 *   B. Overlap selection on a loops-batch-shaped input: the files
 *      modified by 2+ items are the overlap set; the readers of
 *      suite-inventory.json include bra176; a file modified by one
 *      item only does not overlap.
 *   C. Empty overlap set: `run` prints
 *      "empty overlap set, 0 sections run, pass" and exits 0
 *      without invoking run.sh.
 *   D. Drive-time tree-vs-live diff on synthetic mini trees:
 *      identical trees pass; a live-side modification, addition,
 *      or deletion outside the claimed files is named and refused;
 *      a claimed file differing is not drift.
 *   E. Drive-time expected-additions check on synthetic reports:
 *      the ready report governs (a superseded build report with a
 *      different count is noted, not fatal); a stale driver note,
 *      a conflicting later report, wrong driver arithmetic, and an
 *      unparseable note all refuse with the item, slug, driver
 *      value, and report value named.
 *   F. Verdict attribution for a crashed section (log, no journal
 *      row, no .done marker): the verdict still names the section,
 *      the overlap files it reads, and the overlapping items.
 *   G. The `check` subcommand: a current map passes; an inventory
 *      section with no reads entry is named and refused; stale
 *      reads are named and refused.
 *   H. [R-run-end-row-names-cause] run.sh run-end rows name their
 *      cause (section-chunk-complete / failure / interrupted);
 *      pre-cause rows still parse.
 *   I. [R-failed-section-row] failed/killed sections write their
 *      own section row (rc, ok-so-far, cause); defect-18 grep
 *      requires rc 0.
 *   J. Section-level rc137 retry (BACKLOG heading 12521): the leaf
 *      retries a SIGKILLed section exactly once after a bounded
 *      memory-headroom wait; real failures and TERM never retry.
 *
 * Hermetic: everything runs in PREFLIGHT_WORKDIR (or a mkdtemp);
 * no run.sh tier-1 is invoked (the only `run` call has an empty
 * overlap set and exits before it), nothing is submitted, and the
 * checked-in map is never overwritten (the re-scan writes to a
 * temp file).
 *
 *   DQUICKTS=$HOME/workspace/dquickts-build-minimal
 *   bun tests/test-preflight.ts
 *   Exit 0 on PASS, 1 on any mismatch.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { spawnSync } from "node:child_process";
import { computeVerdict } from "../scripts/preflight";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const COPY_ROOT = path.resolve(ROOT, "..", "..");
const WORKDIR = process.env.PREFLIGHT_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "preflight-"));
fs.mkdirSync(WORKDIR, { recursive: true });
if (!process.env.TMPDIR) process.env.TMPDIR = path.join(WORKDIR, "tmp");
fs.mkdirSync(process.env.TMPDIR, { recursive: true });

const BUN = "/opt/hatch-image/bin/bun";
const SCRIPT = path.join(ROOT, "scripts", "preflight.ts");
const MAP = path.join(ROOT, "section-reads.json");
const INVENTORY = path.join(ROOT, "suite-inventory.json");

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

function preflight(args: string[]): { rc: number; out: string; err: string } {
  const r = spawnSync(BUN, [SCRIPT, ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: { ...process.env },
    maxBuffer: 64 * 1024 * 1024,
  });
  return { rc: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}
function writeJson(p: string, v: unknown): void {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 2) + "\n");
}
function write(p: string, s: string): void {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, s);
}

async function main(): Promise<number> {
  // ------------------------------------------------------------ §A map
  console.log("\n=== A. the reads map is current and complete ===");
  const map = JSON.parse(fs.readFileSync(MAP, "utf8")) as {
    version: number;
    sections: Record<string, string[]>;
    unresolved: Record<string, string[]>;
    scratch: Record<string, string[]>;
  };
  const inventory = JSON.parse(fs.readFileSync(INVENTORY, "utf8")) as {
    sections: { slug: string; tier: number }[];
  };
  const rescanned = path.join(WORKDIR, "rescanned.json");
  const scan = preflight(["scan-reads", "--tree", COPY_ROOT, "--out", rescanned]);
  check(scan.rc === 0, `A MAP OK: scan-reads exits 0 (got ${scan.rc}: ${(scan.out + scan.err).slice(0, 200)})`);
  check(
    scan.rc === 0 && fs.readFileSync(rescanned, "utf8") === fs.readFileSync(MAP, "utf8"),
    `A MAP OK: a re-scan byte-matches the checked-in section-reads.json`,
  );
  check(map.version === 1, `A MAP OK: map version is 1 (got ${map.version})`);
  const invSlugs = inventory.sections.map((s) => s.slug).sort();
  const mapSlugs = Object.keys(map.sections).sort();
  check(
    JSON.stringify(invSlugs) === JSON.stringify(mapSlugs),
    `A MAP OK: the map covers every inventory section (${invSlugs.length} sections)`,
  );
  const invReaders = Object.entries(map.sections)
    .filter(([, reads]) => reads.includes("apps/agentts/suite-inventory.json"))
    .map(([slug]) => slug);
  check(
    invReaders.includes("bra176"),
    `A MAP OK: bra176 reads suite-inventory.json (the transitive case — ${invReaders.length} sections read it)`,
  );
  check(
    invReaders.includes("bra159"),
    `A MAP OK: bra159 reads suite-inventory.json (the merge section runs the inventory check)`,
  );
  // The reader counts derive from the fresh re-scan, not from fixed
  // literals: when a section that reads the inventory (or run.sh)
  // is added and the map is regenerated, the counts move with it
  // and this check still passes — no test update is owed. A stale
  // map fails the byte-match above; a map whose counts disagree
  // with the tree fails here, naming both counts.
  const fresh = JSON.parse(fs.readFileSync(rescanned, "utf8")) as {
    sections: Record<string, string[]>;
  };
  const freshInvReaders = Object.entries(fresh.sections)
    .filter(([, reads]) => reads.includes("apps/agentts/suite-inventory.json"))
    .map(([slug]) => slug);
  const freshRunShReaders = Object.entries(fresh.sections)
    .filter(([, reads]) => reads.includes("apps/agentts/run.sh"))
    .map(([slug]) => slug);
  check(
    invReaders.length === freshInvReaders.length,
    `A MAP OK: the checked-in map's suite-inventory.json reader count matches the fresh re-scan (${invReaders.length} vs ${freshInvReaders.length})`,
  );
  const runShReaders = Object.entries(map.sections)
    .filter(([, reads]) => reads.includes("apps/agentts/run.sh"))
    .map(([slug]) => slug);
  check(
    runShReaders.length === freshRunShReaders.length,
    `A MAP OK: the checked-in map's run.sh reader count matches the fresh re-scan (${runShReaders.length} vs ${freshRunShReaders.length})`,
  );
  const dispatchReaders = Object.entries(map.sections)
    .filter(([, reads]) => reads.includes("apps/agentts/workflows/library/dispatch.ts"))
    .map(([slug]) => slug);
  check(
    JSON.stringify(dispatchReaders) === JSON.stringify(["layering"]),
    `A MAP OK: dispatch.ts is read only by layering (the lint reads every .ts file; code deps are covered by areas, not reads — got ${JSON.stringify(dispatchReaders)})`,
  );
  const noReads = Object.entries(map.sections).filter(([, reads]) => reads.length === 0).map(([slug]) => slug);
  check(
    JSON.stringify(noReads) === JSON.stringify(["bench"]),
    `A MAP OK: the only section with no reads is bench, the tier-3 benchmark section with no test file (got ${JSON.stringify(noReads)})`,
  );
  const unresolvedSections = Object.keys(map.unresolved).sort();
  check(
    JSON.stringify(unresolvedSections) ===
      // Dropped from this list as false positives, not lost reads:
      // bra159 (copy-manifest path segment — a copy-only artifact the
      // scanner no longer indexes); bra138 (its only entry was the
      // WORKDIR scratch copy of the plan fixture, whose basename
      // matched the fixture — the fixture itself is in bra138's
      // reads, and the identity-suffixed scratch name no longer
      // collides); host and ref (WORKDIR scratch journal/blob paths
      // classified unresolved only because gitignored test-runs
      // runtime artifacts shared their basenames — the scanner now
      // prunes those dirs, so they land in `scratch` in clean and
      // dirty trees alike).
      JSON.stringify(["bench", "bra132", "bra178", "bra179", "bra89"]),
    `A MAP OK: the unresolved bucket holds only the documented residual gaps (got ${JSON.stringify(unresolvedSections)})`,
  );

  // ------------------------------------------------------------ §B overlap
  console.log("\n=== B. overlap selection on a loops-batch-shaped input ===");
  const loopsBatch = {
    batch: "loops-batch",
    tree: COPY_ROOT,
    items: [
      { key: "loops-a", files: ["apps/agentts/suite-inventory.json", "apps/agentts/tests/test-bra176.ts"], reports: [], readyReport: "" },
      { key: "loops-b", files: ["apps/agentts/suite-inventory.json", "apps/agentts/workflows/library/dispatch.ts"], reports: [], readyReport: "" },
      { key: "loops-c", files: ["apps/agentts/suite-inventory.json"], reports: [], readyReport: "" },
      { key: "loops-d", files: ["apps/agentts/tests/test-bra176.ts"], reports: [], readyReport: "" },
    ],
  };
  const loopsPath = path.join(WORKDIR, "loops-batch.json");
  writeJson(loopsPath, loopsBatch);
  const ov = preflight(["overlap", "--batch", loopsPath, "--tree", COPY_ROOT, "--json"]);
  check(ov.rc === 0, `B OVERLAP OK: overlap exits 0 (got ${ov.rc}: ${(ov.out + ov.err).slice(0, 200)})`);
  let ovJson: { sharedFiles: string[]; readersByFile: Record<string, string[]>; tier1Readers: string[]; tier2Readers: string[] } | null = null;
  try {
    ovJson = JSON.parse(ov.out) as typeof ovJson;
  } catch {
    fail(`B OVERLAP: overlap --json output does not parse (got ${JSON.stringify(ov.out.slice(0, 200))})`);
  }
  if (ovJson) {
    check(
      JSON.stringify(ovJson.sharedFiles) === JSON.stringify(["apps/agentts/suite-inventory.json", "apps/agentts/tests/test-bra176.ts"]),
      `B OVERLAP OK: the shared files are exactly [suite-inventory.json, test-bra176.ts] (got ${JSON.stringify(ovJson.sharedFiles)})`,
    );
    check(
      ovJson.tier1Readers.includes("bra176"),
      `B OVERLAP OK: bra176 is selected as a tier-1 reader of the overlap (tier-1 readers: ${ovJson.tier1Readers.join(", ")})`,
    );
    check(
      ovJson.readersByFile["apps/agentts/suite-inventory.json"]?.length === invReaders.length,
      `B OVERLAP OK: all ${invReaders.length} readers of suite-inventory.json are selected (got ${ovJson.readersByFile["apps/agentts/suite-inventory.json"]?.length})`,
    );
    check(
      JSON.stringify(ovJson.readersByFile["apps/agentts/tests/test-bra176.ts"]) === JSON.stringify(["bra176"]),
      `B OVERLAP OK: test-bra176.ts is read only by bra176 (got ${JSON.stringify(ovJson.readersByFile["apps/agentts/tests/test-bra176.ts"])})`,
    );
    check(
      !ovJson.sharedFiles.includes("apps/agentts/workflows/library/dispatch.ts"),
      `B OVERLAP OK: dispatch.ts does not overlap — only one item modifies it`,
    );
    const tierOf = new Map(inventory.sections.map((s) => [s.slug, s.tier]));
    const expectedT1 = ovJson.readersByFile["apps/agentts/suite-inventory.json"].filter((s) => tierOf.get(s) === 1).sort();
    check(
      JSON.stringify(ovJson.tier1Readers) === JSON.stringify(expectedT1),
      `B OVERLAP OK: the tier-1 readers are exactly the tier-1 sections among the inventory readers (${ovJson.tier1Readers.length})`,
    );
  }
  const ovHuman = preflight(["overlap", "--batch", loopsPath, "--tree", COPY_ROOT]);
  check(
    ovHuman.rc === 0 && ovHuman.out.includes("bra176"),
    `B OVERLAP OK: the human overlap output names bra176`,
  );

  // ------------------------------------------------------------ §C empty
  console.log("\n=== C. empty overlap set ===");
  const emptyBatch = {
    batch: "empty-batch",
    tree: COPY_ROOT,
    items: [
      { key: "item-a", files: ["apps/agentts/src/cli.ts"], reports: [], readyReport: "" },
      { key: "item-b", files: ["apps/agentts/src/host.ts"], reports: [], readyReport: "" },
    ],
  };
  const emptyPath = path.join(WORKDIR, "empty-batch.json");
  writeJson(emptyPath, emptyBatch);
  const emptyRun = preflight(["run", "--batch", emptyPath, "--tree", COPY_ROOT]);
  check(
    emptyRun.rc === 0 && emptyRun.out.includes("empty overlap set, 0 sections run, pass"),
    `C EMPTY OK: run with no shared files prints "empty overlap set, 0 sections run, pass" and exits 0 (got rc ${emptyRun.rc}: ${JSON.stringify(emptyRun.out.slice(0, 200))})`,
  );
  check(
    !emptyRun.out.includes("running "),
    `C EMPTY OK: the empty run invokes no sections`,
  );

  // ------------------------------------------------------------ §D diff
  console.log("\n=== D. drive-time tree-vs-live diff ===");
  const dTree = path.join(WORKDIR, "diff-tree");
  const dLive = path.join(WORKDIR, "diff-live");
  const diffBatch = {
    batch: "diff-batch",
    items: [{ key: "item-a", files: ["a.txt"], reports: [], readyReport: "" }],
  };
  const diffBatchPath = path.join(WORKDIR, "diff-batch.json");
  writeJson(diffBatchPath, diffBatch);
  const mkTrees = (): void => {
    fs.rmSync(dTree, { recursive: true, force: true });
    fs.rmSync(dLive, { recursive: true, force: true });
    write(path.join(dTree, "a.txt"), "claimed\n");
    write(path.join(dTree, "sub", "b.txt"), "shared\n");
    write(path.join(dLive, "a.txt"), "claimed\n");
    write(path.join(dLive, "sub", "b.txt"), "shared\n");
  };
  const diff = (extra: string[] = []): { rc: number; out: string; err: string } =>
    preflight(["diff", "--tree", dTree, "--live", dLive, "--batch", diffBatchPath, ...extra]);
  mkTrees();
  const d1 = diff();
  check(
    d1.rc === 0 && d1.out.includes("no drift"),
    `D DIFF OK: identical trees pass with no drift (got rc ${d1.rc}: ${JSON.stringify(d1.out.slice(0, 200))})`,
  );
  mkTrees();
  write(path.join(dLive, "sub", "b.txt"), "live moved\n");
  const d2 = diff();
  check(
    d2.rc === 1 && d2.out.includes("sub/b.txt"),
    `D DIFF OK: a live-side modification is named and refused (got rc ${d2.rc}: ${JSON.stringify(d2.out.slice(0, 200))})`,
  );
  mkTrees();
  write(path.join(dLive, "new.txt"), "added after copy time\n");
  const d3 = diff();
  check(
    d3.rc === 1 && d3.out.includes("new.txt"),
    `D DIFF OK: a live-side addition is named and refused (got rc ${d3.rc})`,
  );
  mkTrees();
  fs.rmSync(path.join(dLive, "sub", "b.txt"));
  const d4 = diff();
  check(
    d4.rc === 1 && d4.out.includes("sub/b.txt"),
    `D DIFF OK: a live-side deletion is named and refused (got rc ${d4.rc})`,
  );
  mkTrees();
  write(path.join(dLive, "a.txt"), "claimed, changed by the batch\n");
  const d5 = diff();
  check(
    d5.rc === 0,
    `D DIFF OK: a claimed file differing is not drift (got rc ${d5.rc}: ${JSON.stringify(d5.out.slice(0, 200))})`,
  );

  // ------------------------------------------------------------ §E additions
  console.log("\n=== E. drive-time expected-additions check ===");
  const eDir = path.join(WORKDIR, "additions");
  write(path.join(eDir, "build.md"), "# defect 99 build report\n\n**Verdict: READY.** The bra999 section passes green at base + 3 (10 → 13), verified three ways.\n");
  write(path.join(eDir, "fixround.md"), "# defect 99 fix-round report\n\n**Verdict: READY.** The bra999 section passes green at base + 8 (10 → 18), verified three ways.\n");
  write(path.join(eDir, "rereview.md"), "# defect 99 re-review report\n\nThe bra999 section passes green at base + 8 (10 → 18), verified three ways.\n");
  const eBatch = {
    batch: "additions-batch",
    items: [
      {
        key: "defect-99",
        files: ["apps/agentts/tests/test-bra999.ts"],
        reports: ["build.md", "fixround.md", "rereview.md"],
        readyReport: "fixround.md",
      },
    ],
  };
  const eBatchPath = path.join(eDir, "batch.json");
  writeJson(eBatchPath, eBatch);
  const checkAdd = (note: string, okDelta: number): { rc: number; out: string; err: string } => {
    const inputPath = path.join(eDir, "input.json");
    writeJson(inputPath, { expectedAdditions: [{ sections: 0, ok: okDelta, note }], expectedSectionAdditions: [] });
    return preflight(["check-additions", "--input", inputPath, "--batch", eBatchPath]);
  };
  const e1 = checkAdd("defect 99: bra999 10 -> 18 (fix round)", 8);
  check(
    e1.rc === 0 && e1.out.includes("passed"),
    `E ADDITIONS OK: the correct input passes against the ready report (got rc ${e1.rc}: ${JSON.stringify(e1.out.slice(0, 200))})`,
  );
  const e2 = checkAdd("defect 99: bra999 10 -> 13 (build round)", 3);
  check(
    e2.rc === 1 && e2.out.includes("defect-99") && e2.out.includes("bra999") && e2.out.includes("10 -> 13") && e2.out.includes("10 -> 18"),
    `E ADDITIONS OK: a stale driver note (10 -> 13) is refused naming the item, the slug, the driver value, and the report value (got rc ${e2.rc})`,
  );
  const e3 = checkAdd("defect 99: bra999 10 -> 18 (fix round)", 7);
  check(
    e3.rc === 1 && e3.out.includes("arithmetic"),
    `E ADDITIONS OK: wrong driver arithmetic (delta 8, ok 7) is refused (got rc ${e3.rc})`,
  );
  const e4 = checkAdd("defect 99 bra999 10 -> 18", 8);
  check(
    e4.rc === 1 && e4.out.includes("cannot parse"),
    `E ADDITIONS OK: an unparseable note is refused (got rc ${e4.rc})`,
  );
  const e5 = checkAdd("defect 98: bra999 10 -> 18 (unknown item)", 8);
  check(
    e5.rc === 1 && e5.out.includes("no batch item matches"),
    `E ADDITIONS OK: an entry naming no batch item is refused (got rc ${e5.rc})`,
  );
  // A report listed AFTER the ready report with a different count conflicts.
  write(path.join(eDir, "rereview.md"), "# defect 99 re-review report\n\nThe bra999 section passes green at base + 10 (10 → 20), verified three ways.\n");
  const e6 = checkAdd("defect 99: bra999 10 -> 18 (fix round)", 8);
  check(
    e6.rc === 1 && e6.out.includes("conflicting counts"),
    `E ADDITIONS OK: a later report stating a different count conflicts and refuses (got rc ${e6.rc})`,
  );

  // The real report shapes: a table row (base | fixed), an
  // after-only statement, and an unchanged count.
  write(path.join(eDir, "table.md"), "# defect 100 report\n\n| bra1000 | **20** | `base` | **24** | `fixed` |\n");
  write(path.join(eDir, "afteronly.md"), "# defect 101 report\n\n**Verdict: READY.** The bra1001 section passes green at 30 OK, rc 0.\n");
  write(path.join(eDir, "unchanged.md"), "# defect 102 report\n\n**Verdict: READY.** The bra1002 section passes at 40 OK, ok count unchanged.\n");
  const eBatch2 = {
    batch: "additions-batch-2",
    items: [
      { key: "defect-100", files: ["apps/agentts/tests/test-bra1000.ts"], reports: ["table.md"], readyReport: "table.md" },
      { key: "defect-101", files: ["apps/agentts/tests/test-bra1001.ts"], reports: ["afteronly.md"], readyReport: "afteronly.md" },
      { key: "defect-102", files: ["apps/agentts/tests/test-bra1002.ts"], reports: ["unchanged.md"], readyReport: "unchanged.md" },
    ],
  };
  const eBatch2Path = path.join(eDir, "batch2.json");
  writeJson(eBatch2Path, eBatch2);
  const checkAdd2 = (note: string, okDelta: number): { rc: number; out: string; err: string } => {
    const inputPath = path.join(eDir, "input2.json");
    writeJson(inputPath, { expectedAdditions: [{ sections: 0, ok: okDelta, note }], expectedSectionAdditions: [] });
    return preflight(["check-additions", "--input", inputPath, "--batch", eBatch2Path]);
  };
  const e7 = checkAdd2("defect 100: bra1000 20 -> 24", 4);
  check(
    e7.rc === 0 && e7.out.includes("passed"),
    `E ADDITIONS OK: a table-row count (20 | 24) verifies (got rc ${e7.rc}: ${JSON.stringify(e7.out.slice(0, 200))})`,
  );
  const e8 = checkAdd2("defect 101: bra1001 27 -> 30", 3);
  check(
    e8.rc === 0 && e8.out.includes("passed") && e8.out.includes("before 27 is unverified"),
    `E ADDITIONS OK: an after-only report verifies the fixed count and notes the unverified before (got rc ${e8.rc})`,
  );
  const e9 = checkAdd2("defect 101: bra1001 27 -> 31", 4);
  check(
    e9.rc === 1 && e9.out.includes("states only the fixed count 30"),
    `E ADDITIONS OK: an after-only report refuses a driver after that does not match (got rc ${e9.rc})`,
  );
  const e10 = checkAdd2("defect 102: bra1002 40 -> 40", 0);
  check(
    e10.rc === 0 && e10.out.includes("passed"),
    `E ADDITIONS OK: an unchanged count (40 -> 40) verifies (got rc ${e10.rc})`,
  );

  // ------------------------------------------------------------ §F verdict
  // A section that CRASHES with an uncaught exception leaves a log but no
  // journal row and no .done marker (bra176's `throw` in the pre-fix drill:
  // 96 OK lines, then "no minimal fields for throughput-report", rc 1).
  // The verdict must still name bra176, the overlap files it reads, and the
  // overlapping items — not "(no section row...)".
  const fDir = path.join(WORKDIR, "verdict-crash");
  const fLogs = path.join(fDir, "logs");
  const fDone = path.join(fDir, ".done");
  fs.mkdirSync(fLogs, { recursive: true });
  fs.mkdirSync(fDone, { recursive: true });
  fs.writeFileSync(
    path.join(fDir, "progress.jsonl"),
    [
      JSON.stringify({ event: "section", section: "bra159", ok: 281, rc: 0 }),
      JSON.stringify({ event: "section", section: "bra214", ok: 68, rc: 0 }),
      JSON.stringify({ event: "run-end", rc: 1 }),
    ].join("\n") + "\n",
  );
  fs.writeFileSync(path.join(fLogs, "bra159.log"), "x\n");
  fs.writeFileSync(path.join(fLogs, "bra214.log"), "x\n");
  fs.writeFileSync(path.join(fDone, "bra159"), "ok=281\n");
  fs.writeFileSync(path.join(fDone, "bra214"), "ok=68\n");
  const bra176CrashLog = Array.from({ length: 96 }, () => " OK: case passes").join("\n") +
    "\nerror: no minimal fields for throughput-report\n      at minimalFields (tests/test-bra176.ts:400:17)\n";
  fs.writeFileSync(path.join(fLogs, "bra176.log"), bra176CrashLog);
  const fOv = {
    sharedFiles: ["apps/agentts/suite-inventory.json", "apps/agentts/tests/test-bra176.ts"],
    readersByFile: {
      "apps/agentts/suite-inventory.json": ["bra176"],
      "apps/agentts/tests/test-bra176.ts": ["bra176"],
    },
    tier1Readers: ["bra159", "bra214", "bra176"],
    tier2Readers: [],
  };
  const fMap = {
    version: 1 as const,
    generatedBy: "test-preflight §F",
    sections: {
      bra159: ["apps/agentts/run.sh"],
      bra214: ["apps/agentts/run.sh"],
      bra176: [
        "apps/agentts/run.sh",
        "apps/agentts/scripts/suite-inventory.ts",
        "apps/agentts/suite-inventory.json",
        "apps/agentts/tests/test-bra176.ts",
      ],
    },
    unresolved: {},
    scratch: {},
  };
  const fBatch = {
    batch: "loops-batch",
    items: [
      { key: "loops-item-1", files: ["apps/agentts/suite-inventory.json", "apps/agentts/tests/test-bra176.ts"], reports: [], readyReport: "" },
      { key: "loops-item-2", files: ["apps/agentts/suite-inventory.json"], reports: [], readyReport: "" },
      { key: "loops-item-3", files: ["apps/agentts/suite-inventory.json"], reports: [], readyReport: "" },
      { key: "loops-item-4", files: ["apps/agentts/tests/test-bra176.ts"], reports: [], readyReport: "" },
    ],
  };
  const fv = computeVerdict(fDir, fOv, fMap, fBatch, 1);
  check(
    !fv.pass && fv.failing === "bra176",
    `F VERDICT OK: a crashed section (log, no journal row, no marker) is named as the failing section (got ${JSON.stringify(fv.failing)})`,
  );
  check(
    fv.failingOverlap.length === 2 &&
      fv.failingOverlap.includes("apps/agentts/suite-inventory.json") &&
      fv.failingOverlap.includes("apps/agentts/tests/test-bra176.ts"),
    `F VERDICT OK: the verdict names both overlap files the failing section reads (got ${JSON.stringify(fv.failingOverlap)})`,
  );
  check(
    fv.owners.size === 4 && ["loops-item-1", "loops-item-2", "loops-item-3", "loops-item-4"].every((k) => fv.owners.has(k)),
    `F VERDICT OK: the verdict routes to all four overlapping items' builders (got ${JSON.stringify([...fv.owners])})`,
  );
  check(
    fv.okTotal === 349 && fv.ranCount === 2,
    `F VERDICT OK: completed sections still count (okTotal 349, ran 2 — got ${fv.okTotal}, ${fv.ranCount})`,
  );
  check(
    fv.logPath.endsWith(path.join("logs", "bra176.log")),
    `F VERDICT OK: the verdict points at the failing section's log (got ${fv.logPath})`,
  );
  // A failed journal row (rc != 0) still names the section (primary path).
  const fDir2 = path.join(WORKDIR, "verdict-row");
  fs.mkdirSync(path.join(fDir2, "logs"), { recursive: true });
  fs.writeFileSync(
    path.join(fDir2, "progress.jsonl"),
    [
      JSON.stringify({ event: "section", section: "bra159", ok: 281, rc: 0 }),
      JSON.stringify({ event: "section", section: "bra176", ok: 96, rc: 1 }),
      JSON.stringify({ event: "run-end", rc: 1 }),
    ].join("\n") + "\n",
  );
  fs.writeFileSync(path.join(fDir2, "logs", "bra176.log"), "x\n");
  const fv2 = computeVerdict(fDir2, fOv, fMap, fBatch, 1);
  check(
    !fv2.pass && fv2.failing === "bra176" && fv2.okTotal === 377 && fv2.ranCount === 2,
    `F VERDICT OK: a failed journal row names the section (got ${fv2.failing}, okTotal ${fv2.okTotal})`,
  );
  // A passing run passes, and a run that fails before the first section
  // still reports the before-first-section fallback.
  const fDir3 = path.join(WORKDIR, "verdict-pass");
  fs.mkdirSync(path.join(fDir3, "logs"), { recursive: true });
  fs.writeFileSync(
    path.join(fDir3, "progress.jsonl"),
    [
      JSON.stringify({ event: "section", section: "bra159", ok: 281, rc: 0 }),
      JSON.stringify({ event: "section", section: "bra176", ok: 214, rc: 0 }),
      JSON.stringify({ event: "run-end", rc: 0 }),
    ].join("\n") + "\n",
  );
  const fv3 = computeVerdict(fDir3, fOv, fMap, fBatch, 0);
  check(
    fv3.pass && fv3.ranCount === 2 && fv3.okTotal === 495,
    `F VERDICT OK: a passing run passes with its counts (got pass ${fv3.pass}, okTotal ${fv3.okTotal})`,
  );
  const fDir4 = path.join(WORKDIR, "verdict-nostart");
  fs.mkdirSync(path.join(fDir4, "logs"), { recursive: true });
  const fv4 = computeVerdict(fDir4, fOv, fMap, fBatch, 1);
  check(
    !fv4.pass && fv4.failing.includes("failed before the first section"),
    `F VERDICT OK: a run with no journal and no logs keeps the before-first-section fallback (got ${JSON.stringify(fv4.failing)})`,
  );

  // ------------------------------------------------------------ §G check
  // The `check` subcommand on synthetic mini trees: a current map
  // passes; an inventory section with no reads entry is named and
  // refused; stale reads (the test file gains a resolving read
  // after the map was recorded) are named and refused.
  console.log("\n=== G. reads-map check subcommand ===");
  const gRoot = path.join(WORKDIR, "check-tree");
  const gApps = path.join(gRoot, "apps", "agentts");
  const gInv = { sections: [{ slug: "alpha", file: "tests/test-alpha.ts", tier: 1 }] };
  write(path.join(gApps, "suite-inventory.json"), JSON.stringify(gInv, null, 2) + "\n");
  write(
    path.join(gApps, "tests", "test-alpha.ts"),
    `import * as fs from "node:fs";\nconst inv = fs.readFileSync("suite-inventory.json", "utf8");\nconsole.log(inv.length);\n`,
  );
  write(path.join(gApps, "run.sh"), "#!/bin/sh\n# minimal run.sh for the scanner (no section calls)\n");
  const gScan = preflight(["scan-reads", "--tree", gRoot, "--out", path.join(gApps, "section-reads.json")]);
  check(
    gScan.rc === 0,
    `G CHECK OK: scan-reads builds the mini-tree map (got rc ${gScan.rc}: ${(gScan.out + gScan.err).slice(0, 200)})`,
  );
  const gCheck = (): { rc: number; out: string; err: string } => preflight(["check", "--tree", gRoot]);
  const g1 = gCheck();
  check(
    g1.rc === 0 && g1.out.includes("passed"),
    `G CHECK OK: a current map passes (got rc ${g1.rc}: ${JSON.stringify(g1.out.slice(0, 200))})`,
  );
  // A section with no reads entry: add beta to the inventory
  // without regenerating the map.
  const gInv2 = {
    sections: [...gInv.sections, { slug: "beta", file: "tests/test-beta.ts", tier: 1 }],
  };
  write(path.join(gApps, "suite-inventory.json"), JSON.stringify(gInv2, null, 2) + "\n");
  write(path.join(gApps, "tests", "test-beta.ts"), `console.log("beta");\n`);
  const g2 = gCheck();
  check(
    g2.rc === 1 && g2.out.includes("beta") && g2.out.includes("no reads entry"),
    `G CHECK OK: an inventory section with no reads entry is named and refused (got rc ${g2.rc}: ${JSON.stringify(g2.out.slice(0, 200))})`,
  );
  // Regenerate the map (beta now covered) and confirm it passes
  // again — the regeneration path is the recovery from G2.
  const gScan2 = preflight(["scan-reads", "--tree", gRoot, "--out", path.join(gApps, "section-reads.json")]);
  check(
    gScan2.rc === 0,
    `G CHECK OK: re-scan after adding beta succeeds (got rc ${gScan2.rc})`,
  );
  const g2b = gCheck();
  check(
    g2b.rc === 0 && g2b.out.includes("passed"),
    `G CHECK OK: the regenerated map passes again (got rc ${g2b.rc})`,
  );
  // Stale reads: alpha's test gains a resolving read of run.sh
  // after the map was recorded, so the map no longer matches the
  // tree. (run.sh exists in the mini tree and is on the scanner's
  // well-known-name list, so the new read resolves.)
  write(
    path.join(gApps, "tests", "test-alpha.ts"),
    `import * as fs from "node:fs";\nconst inv = fs.readFileSync("suite-inventory.json", "utf8");\nconst sh = fs.readFileSync("run.sh", "utf8");\nconsole.log(inv.length + sh.length);\n`,
  );
  const g3 = gCheck();
  check(
    g3.rc === 1 && g3.out.includes("alpha") && g3.out.includes("stale"),
    `G CHECK OK: stale reads are named and refused (got rc ${g3.rc}: ${JSON.stringify(g3.out.slice(0, 200))})`,
  );

  // ------------------------------------------------- §H run-end cause
  // [R-run-end-row-names-cause] progress.jsonl run-end rows name
  // their cause at write time (section-chunk-complete / failure /
  // interrupted), not just rc, so rc counters read directly instead
  // of mixing chunk completions with kills. Simulated by extracting
  // run.sh's record_attempt/cleanup/on_kill block verbatim and
  // driving each exit path in sh with stubbed jsonl/clock/boot.
  console.log("\n=== H. run-end rows name their cause ===");
  const runSh = fs.readFileSync(path.join(ROOT, "run.sh"), "utf8");
  const blockStart = runSh.indexOf("RECORDED=0");
  const blockEndMarker = "trap 'on_kill 130' INT";
  const blockEnd = runSh.indexOf(blockEndMarker);
  check(
    blockStart >= 0 && blockEnd > blockStart,
    `H CAUSE OK: run.sh carries the record_attempt trap block (start ${blockStart}, end ${blockEnd})`,
  );
  const block = runSh.slice(blockStart, blockEnd + blockEndMarker.length);
  const hDir = path.join(WORKDIR, "run-end-cause");
  fs.mkdirSync(hDir, { recursive: true });
  const causeRun = (name: string, body: string): Record<string, unknown>[] => {
    const journal = path.join(hDir, `${name}.jsonl`);
    const script = [
      `BOOT_ID=test-boot`,
      `PROC1_START=1`,
      `TIER=1`,
      `RESUME_DIR=${hDir}`,
      `SCRATCH=`,
      `TS_NOW() { echo 2026-12-09T00:00:00Z; }`,
      `jsonl() { echo "$1" >> ${journal}; }`,
      block,
      body,
    ].join("\n");
    const scriptPath = path.join(hDir, `${name}.sh`);
    fs.writeFileSync(scriptPath, script + "\n");
    spawnSync("sh", [scriptPath], { encoding: "utf8", env: { ...process.env } });
    if (!fs.existsSync(journal)) return [];
    return fs
      .readFileSync(journal, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  };
  const complete = causeRun("complete", "exit 0");
  check(
    complete.length === 1 && complete[0].event === "run-end" && complete[0].rc === 0 &&
      complete[0].cause === "section-chunk-complete",
    `H CAUSE OK: clean exit writes one run-end row, cause section-chunk-complete (got ${JSON.stringify(complete)})`,
  );
  const failure = causeRun("failure", "exit 1");
  check(
    failure.length === 1 && failure[0].rc === 1 && failure[0].cause === "failure",
    `H CAUSE OK: nonzero exit writes cause failure, distinct from a kill (got ${JSON.stringify(failure)})`,
  );
  // Hostile: a killed run must name interrupted, never failure, and
  // the TERM handler exiting through the EXIT trap must not double
  // the row.
  const killed = causeRun("killed", "kill -TERM $$");
  check(
    killed.length === 1 && killed[0].rc === 143 && killed[0].cause === "interrupted",
    `H CAUSE OK: TERM-killed run writes exactly one run-end row, cause interrupted (got ${JSON.stringify(killed)})`,
  );
  const interrupted = causeRun("int", "kill -INT $$");
  check(
    interrupted.length === 1 && interrupted[0].rc === 130 && interrupted[0].cause === "interrupted",
    `H CAUSE OK: INT-interrupted run writes cause interrupted (got ${JSON.stringify(interrupted)})`,
  );
  // Cross-shift: rows written before the cause field existed still
  // parse, and a cause counter over a mixed journal reads directly.
  const mixed = [
    `{"event":"run-end","rc":0,"boot":"b","proc1":1,"tier":1,"ts":"2026-12-08T00:00:00Z"}`,
    `{"event":"run-end","rc":143,"boot":"b","proc1":1,"tier":1,"ts":"2026-12-08T01:00:00Z"}`,
    ...complete.map((r) => JSON.stringify(r)),
    ...killed.map((r) => JSON.stringify(r)),
  ].map((l) => JSON.parse(l) as Record<string, unknown>);
  const byCause = (c: string) => mixed.filter((r) => r.cause === c).length;
  check(
    mixed.length === 4 && mixed[0].cause === undefined &&
      byCause("section-chunk-complete") === 1 && byCause("interrupted") === 1,
    `H CAUSE OK: pre-cause rows still parse; mixed journal counters read by cause (complete ${byCause("section-chunk-complete")}, interrupted ${byCause("interrupted")})`,
  );

  // ------------------------------------------------- §I failed rows
  // [R-failed-section-row] A failed section writes its own section
  // row (rc≠0, ok-so-far, cause failure); a section killed
  // mid-flight writes cause interrupted, distinct from failure,
  // before the run-end row; no section in flight writes none.
  // Simulated like §H: extract record_section_row + the trap
  // block verbatim, stub jsonl/clock.
  console.log("\n=== I. failed sections write their own row ===");
  const recStart = runSh.indexOf("record_section_row() {");
  const recEnd = runSh.indexOf("\n}", recStart);
  check(
    recStart >= 0 && recEnd > recStart,
    `I ROW OK: run.sh carries record_section_row (start ${recStart}, end ${recEnd})`,
  );
  const recBlock = runSh.slice(recStart, recEnd + 2);
  const iDir = path.join(WORKDIR, "failed-section-row");
  fs.mkdirSync(iDir, { recursive: true });
  const iLog = path.join(iDir, "alpha.log");
  fs.writeFileSync(iLog, "one OK: a\ntwo OK: b\nFAIL: c\n");
  const rowRun = (name: string, body: string): Record<string, unknown>[] => {
    const journal = path.join(iDir, `${name}.jsonl`);
    const script = [
      `BOOT_ID=test-boot`,
      `PROC1_START=1`,
      `TIER=1`,
      `RESUME_DIR=${iDir}`,
      `SCRATCH=`,
      `CURRENT_SLUG=""`,
      `CURRENT_LOG=""`,
      `CURRENT_START=0`,
      `TS_NOW() { echo 2026-12-09T00:00:00Z; }`,
      `jsonl() { echo "$1" >> ${journal}; }`,
      recBlock,
      block,
      body,
    ].join("\n");
    const scriptPath = path.join(iDir, `${name}.sh`);
    fs.writeFileSync(scriptPath, script + "\n");
    spawnSync("sh", [scriptPath], { encoding: "utf8", env: { ...process.env } });
    if (!fs.existsSync(journal)) return [];
    return fs
      .readFileSync(journal, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  };
  const failed = rowRun("failed", `record_section_row alpha 2 7 1 failure; exit 1`);
  check(
    failed.length === 2 && failed[0].event === "section" && failed[0].section === "alpha" &&
      failed[0].ok === 2 && failed[0].rc === 1 && failed[0].cause === "failure" &&
      failed[1].event === "run-end" && failed[1].cause === "failure",
    `I ROW OK: failed section writes its own row (rc 1, ok-so-far 2) before run-end (got ${JSON.stringify(failed)})`,
  );
  const success = rowRun("success", `record_section_row alpha 9 3 0 section-complete; exit 0`);
  check(
    success.length === 2 && success[0].rc === 0 && success[0].cause === "section-complete",
    `I ROW OK: success row carries cause section-complete (got ${JSON.stringify(success)})`,
  );
  // Hostile: killed mid-section is interrupted, never failure, and
  // its section row precedes the run-end row with ok-so-far counted
  // from the section log.
  const killedMid = rowRun(
    "killed-mid",
    `CURRENT_SLUG=alpha; CURRENT_LOG=${iLog}; CURRENT_START=$(( $(date +%s) - 5 )); kill -TERM $$`,
  );
  check(
    killedMid.length === 2 && killedMid[0].event === "section" && killedMid[0].rc === 143 &&
      killedMid[0].cause === "interrupted" && killedMid[0].ok === 2 &&
      killedMid[1].event === "run-end" && killedMid[1].cause === "interrupted",
    `I ROW OK: killed section writes interrupted row (ok-so-far 2) before run-end, distinct from failure (got ${JSON.stringify(killedMid)})`,
  );
  const killedIdle = rowRun("killed-idle", `kill -TERM $$`);
  check(
    killedIdle.length === 1 && killedIdle[0].event === "run-end",
    `I ROW OK: kill with no section in flight writes no section row (got ${JSON.stringify(killedIdle)})`,
  );
  // Cross-shift: pre-rule journals (success rows only, no cause)
  // parse; a failed counter over a mixed journal reads directly.
  const mixedRows = [
    `{"event":"section","section":"alpha","ok":9,"elapsed_s":3,"rc":0,"ts":"2026-12-08T00:00:00Z"}`,
    ...failed.map((r) => JSON.stringify(r)),
    ...killedMid.map((r) => JSON.stringify(r)),
  ].map((l) => JSON.parse(l) as Record<string, unknown>);
  const sectionRows = mixedRows.filter((r) => r.event === "section");
  check(
    sectionRows.length === 3 && sectionRows[0].cause === undefined &&
      sectionRows.filter((r) => r.rc !== 0).length === 2,
    `I ROW OK: pre-rule rows parse; mixed journal failed counter reads 2 of 3 section rows`,
  );
  // The defect-18 completion grep must require rc 0: a journal
  // holding only a failed row never satisfies it.
  const grepLine = runSh.split("\n").find((l) => l.includes("grep -q -E")) ?? "";
  const patStart = grepLine.indexOf('grep -q -E "') + 'grep -q -E "'.length;
  const patEnd = grepLine.indexOf('" "$RESUME_DIR/progress.jsonl"');
  const pattern = grepLine.slice(patStart, patEnd).replaceAll('\\"', '"').replaceAll("$slug", "alpha");
  const failedJournal = path.join(iDir, "failed.jsonl");
  const grepFailed = spawnSync("grep", ["-q", "-E", pattern, failedJournal], { encoding: "utf8" });
  const successJournal = path.join(iDir, "success.jsonl");
  const grepSuccess = spawnSync("grep", ["-q", "-E", pattern, successJournal], { encoding: "utf8" });
  check(
    pattern.includes('"rc":0,') && grepFailed.status === 1 && grepSuccess.status === 0,
    `I ROW OK: defect-18 grep requires rc 0 — failed-only journal refused, success journal accepted (pattern ${JSON.stringify(pattern)})`,
  );

  // ------------------------------------------------- §J rc137 retry
  // Section-level bounded rc137 retry (BACKLOG heading 12521,
  // widened Dec 11): the section process itself SIGKILLed
  // mid-section (bare `Killed` after passing checks) never runs
  // test-internal retry code, and the workflow driver never
  // retries a section that produced a verdict — so the leaf
  // (run.sh section(), shared by both drivers) retries exactly
  // once, only on rc 137, after a bounded memory-headroom wait.
  // Simulated like §H/§I: extract the wait + section() verbatim,
  // stub globals, drive stub section commands that really kill
  // themselves (forced regime, not a classifier pin).
  console.log("\n=== J. section-level rc137 retry ===");
  const waitStart = runSh.indexOf("SECTION_RC137_WAIT_BUDGET_S=");
  const secStart = runSh.indexOf("\nsection() {");
  const secEndMarker = "\n}\n\n# --- per-attempt record";
  const secEnd = runSh.indexOf(secEndMarker);
  const waitBlock = runSh.slice(waitStart, secStart);
  const sectionBlock = runSh.slice(secStart + 1, secEnd + 2);
  const jDir = path.join(WORKDIR, "section-rc137-retry");
  fs.mkdirSync(jDir, { recursive: true });
  const stubCmd = (name: string, body: string): string => {
    const cmdPath = path.join(jDir, `${name}.sh`);
    fs.writeFileSync(cmdPath, body + "\n");
    return cmdPath;
  };
  const countOf = (name: string): number => {
    const f = path.join(jDir, `${name}.count`);
    return fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).length : 0;
  };
  const sectionRun = (name: string, cmdPath: string, mode: "reachable" | "unreachable" | "descend" | "sustain-refuse" | "sustain-pass" = "reachable"): { rc: number; out: string; rows: Record<string, unknown>[]; resume: string } => {
    const resume = path.join(jDir, name);
    fs.mkdirSync(path.join(resume, "logs"), { recursive: true });
    fs.mkdirSync(path.join(resume, ".done"), { recursive: true });
    const scratch = path.join(jDir, `${name}-scratch`);
    fs.mkdirSync(scratch, { recursive: true });
    const script = [
      `ONLY=""`,
      `TIER=1`,
      `RESUME_DIR=${resume}`,
      `SCRATCH=${scratch}`,
      `REFDIR=${resume}/work/ref`,
      `MOCKDIR=${resume}/work/mock`,
      `HOSTDIR=${resume}/work/host`,
      `RAN=0`,
      `SKIPPED_RESUME=0`,
      `SKIPPED_TIER=0`,
      `TOTAL_OK=0`,
      `RAN_SLUGS=""`,
      `CURRENT_SLUG=""`,
      `CURRENT_LOG=""`,
      `CURRENT_START=0`,
      `TS_NOW() { echo 2026-12-11T00:00:00Z; }`,
      `jsonl() { echo "$1" >> "$RESUME_DIR/progress.jsonl"; }`,
      recBlock,
      waitBlock,
      sectionBlock,
      // Injection flip (staged headroom): retry-allowed cases use
      // reachable floors (0) at every stage; "unreachable" forces
      // below-final-floor expiry (refusal); "descend" expires the
      // first stage of each retry then meets the floor later.
      `SECTION_RC137_RETRY_POLL_S=1`,
      `SECTION_RC137_WAIT_BUDGET_S=3600`,
      // Injection flip (recurrence-raised sustain): existing cases
      // inject sustain=0 (named); sustain modes inject real windows.
      ...(mode === "sustain-refuse"
        ? [`SECTION_RC137_RETRY1_SUSTAIN_S=10`, `SECTION_RC137_RETRY2_SUSTAIN_S=10`]
        : mode === "sustain-pass"
          ? [`SECTION_RC137_RETRY1_SUSTAIN_S=2`, `SECTION_RC137_RETRY2_SUSTAIN_S=3`]
          : [`SECTION_RC137_RETRY1_SUSTAIN_S=0`, `SECTION_RC137_RETRY2_SUSTAIN_S=0`]),
      `SECTION_RC137_RETRY1_STAGE1_DEADLINE_S=${mode === "sustain-pass" ? 15 : 1}`,
      `SECTION_RC137_RETRY1_STAGE2_DEADLINE_S=${mode === "sustain-pass" ? 15 : 1}`,
      `SECTION_RC137_RETRY2_STAGE1_DEADLINE_S=${mode === "sustain-pass" ? 15 : 1}`,
      `SECTION_RC137_RETRY2_STAGE2_DEADLINE_S=${mode === "sustain-pass" ? 15 : 1}`,
      `SECTION_RC137_RETRY2_STAGE3_DEADLINE_S=${mode === "sustain-pass" ? 15 : 1}`,
      ...(mode === "unreachable"
        ? [
            `SECTION_RC137_RETRY1_STAGE1_FLOOR_KB=999999999`,
            `SECTION_RC137_RETRY1_STAGE2_FLOOR_KB=999999999`,
            `SECTION_RC137_RETRY2_STAGE1_FLOOR_KB=999999999`,
            `SECTION_RC137_RETRY2_STAGE2_FLOOR_KB=999999999`,
            `SECTION_RC137_RETRY2_STAGE3_FLOOR_KB=999999999`,
          ]
        : mode === "descend"
          ? [
              `SECTION_RC137_RETRY1_STAGE1_FLOOR_KB=999999999`,
              `SECTION_RC137_RETRY1_STAGE2_FLOOR_KB=0`,
              `SECTION_RC137_RETRY2_STAGE1_FLOOR_KB=999999999`,
              `SECTION_RC137_RETRY2_STAGE2_FLOOR_KB=0`,
              `SECTION_RC137_RETRY2_STAGE3_FLOOR_KB=0`,
            ]
          : [
              `SECTION_RC137_RETRY1_STAGE1_FLOOR_KB=0`,
              `SECTION_RC137_RETRY1_STAGE2_FLOOR_KB=0`,
              `SECTION_RC137_RETRY2_STAGE1_FLOOR_KB=0`,
              `SECTION_RC137_RETRY2_STAGE2_FLOOR_KB=0`,
              `SECTION_RC137_RETRY2_STAGE3_FLOOR_KB=0`,
            ]),
      `section alpha 1 "alpha label" sh ${cmdPath}`,
    ].join("\n");
    const scriptPath = path.join(jDir, `${name}-run.sh`);
    fs.writeFileSync(scriptPath, script + "\n");
    const r = spawnSync("sh", [scriptPath], { encoding: "utf8", env: { ...process.env } });
    const journal = path.join(resume, "progress.jsonl");
    const rows = fs.existsSync(journal)
      ? fs.readFileSync(journal, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)
      : [];
    return { rc: r.status ?? 1, out: (r.stdout ?? "") + (r.stderr ?? ""), rows, resume };
  };
  // Hostile: a real failure (rc 1 + FAIL line) and a TERM death
  // (rc 143) never retry; a section SIGKILLed twice retries
  // exactly once and then fails with both kills named as rows.
  const failCmd = stubCmd("fail", `echo x >> ${jDir}/fail.count\necho "one OK: a"\necho "FAIL: b"\nexit 1`);
  const termCmd = stubCmd("term", `echo x >> ${jDir}/term.count\necho "one OK: a"\nkill -TERM $$`);
  const killCmd = stubCmd("kill9", `echo x >> ${jDir}/kill9.count\necho "one OK: a"\nkill -9 $$`);
  const failRun = sectionRun("fail", failCmd);
  const termRun = sectionRun("term", termCmd);
  const killRun = sectionRun("kill9", killCmd);
  check(
    waitStart >= 0 && secStart > waitStart && secEnd > secStart &&
      failRun.rc === 1 && countOf("fail") === 1 && failRun.rows.length === 1 && failRun.rows[0].rc === 1 &&
      termRun.rc === 1 && countOf("term") === 1 && termRun.rows.length === 1 && termRun.rows[0].rc === 143 &&
      killRun.rc === 1 && countOf("kill9") === 3 && killRun.rows.length === 3 &&
      killRun.rows[0].rc === 137 && killRun.rows[0].cause === "failure" &&
      killRun.rows[1].rc === 137 && killRun.rows[1].cause === "failure" &&
      killRun.rows[2].rc === 137 && killRun.rows[2].cause === "failure",
    `J RETRY OK: hostile — rc1/FAIL and rc143 never retry (1 attempt each), triple SIGKILL exhausts at exactly 3 attempts (rows ${JSON.stringify(killRun.rows)})`,
  );
  // Cross-shift: SIGKILLed first attempt, passing retry — the kill
  // is named in progress (rc 137 failure row, ok-so-far, attempt-1
  // log preserved), the retry's marker + rc 0 row are the latest
  // record a fresh reader (resume-green / merge) sees, and the ok
  // count is the retry's alone, never summed across attempts.
  const flakyCmd = stubCmd(
    "flaky",
    `echo x >> ${jDir}/flaky.count\nn=$(wc -l < ${jDir}/flaky.count)\necho "one OK: a"\nif [ "$n" -eq 1 ]; then kill -9 $$; fi\necho "two OK: b"\nexit 0`,
  );
  const flakyRun = sectionRun("flaky", flakyCmd);
  const marker = fs.existsSync(path.join(flakyRun.resume, ".done", "alpha"))
    ? fs.readFileSync(path.join(flakyRun.resume, ".done", "alpha"), "utf8")
    : "";
  const attempt1Log = path.join(flakyRun.resume, "logs", "alpha.rc137-attempt1.log");
  const latest = flakyRun.rows[flakyRun.rows.length - 1];
  check(
    flakyRun.rc === 0 && countOf("flaky") === 2 && flakyRun.rows.length === 2 &&
      flakyRun.rows[0].rc === 137 && flakyRun.rows[0].cause === "failure" && flakyRun.rows[0].ok === 1 &&
      latest !== undefined && latest.rc === 0 && latest.cause === "section-complete" && latest.ok === 2 &&
      marker.includes("ok=2") &&
      fs.existsSync(attempt1Log) && fs.readFileSync(attempt1Log, "utf8").includes("one OK: a") &&
      flakyRun.out.includes("SIGKILLed (rc=137"),
    `J RETRY OK: cross-shift — killed attempt named in progress, passing retry is the latest record (rows ${JSON.stringify(flakyRun.rows)}, marker ${JSON.stringify(marker)})`,
  );
  // Hostile +2: budget named 3, second-retry escalation named.
  check(
    runSh.includes("SECTION_RC137_MAX_ATTEMPTS=3") &&
      runSh.includes("SECTION_RC137_WAIT_BUDGET_S=3600") &&
      runSh.includes("SECTION_RC137_RETRY2_STAGE1_DEADLINE_S=600") &&
      runSh.includes("SECTION_RC137_RETRY1_STAGE1_FLOOR_KB=2097152") &&
      runSh.includes("SECTION_RC137_RETRY2_STAGE1_FLOOR_KB=3145728") &&
      runSh.includes("SECTION_RC137_RETRY2_STAGE2_FLOOR_KB=2097152") &&
      runSh.includes("SECTION_RC137_RETRY1_SUSTAIN_S=60") &&
      runSh.includes("SECTION_RC137_RETRY2_SUSTAIN_S=120") &&
      runSh.includes("SECTION_RC137_RETRY2_STAGE3_FLOOR_KB=1048576") &&
      !runSh.includes("retrying anyway") &&
      !runSh.includes("rc137-attempt2.log"),
    `J RETRY OK: hostile — budget 3 + second-retry escalation named, no attempt2 log namespace`,
  );
  // Cross-shift +2: kill, kill, pass.
  const flaky2Cmd = stubCmd(
    "flaky2",
    `echo x >> ${jDir}/flaky2.count\nn=$(wc -l < ${jDir}/flaky2.count)\necho "one OK: a"\nif [ "$n" -le 2 ]; then kill -9 $$; fi\necho "two OK: b"\nexit 0`,
  );
  const flaky2Run = sectionRun("flaky2", flaky2Cmd);
  const marker2 = fs.existsSync(path.join(flaky2Run.resume, ".done", "alpha"))
    ? fs.readFileSync(path.join(flaky2Run.resume, ".done", "alpha"), "utf8") : "";
  const attempt1Log2 = path.join(flaky2Run.resume, "logs", "alpha.rc137-attempt1.log");
  const latest2 = flaky2Run.rows[flaky2Run.rows.length - 1];
  check(
    flaky2Run.rc === 0 && countOf("flaky2") === 3 && flaky2Run.rows.length === 3 &&
      latest2 !== undefined && latest2.rc === 0 && latest2.ok === 2 && marker2.includes("ok=2") &&
      fs.existsSync(attempt1Log2) && fs.readFileSync(attempt1Log2, "utf8").includes("rc137 attempt 2 log"),
    `J RETRY OK: cross-shift — kill,kill,pass latest rc0 ok alone, preserved log has both kills (rows ${JSON.stringify(flaky2Run.rows)})`,
  );

  // Hostile +2 (staged headroom): below-final-floor expiry at
  // every stage refuses — no re-run, named refusal, exit rc137,
  // telemetry in the preserved log asserted from file.
  const refuseCmd = stubCmd("killrefuse", `echo x >> ${jDir}/killrefuse.count\necho "one OK: a"\nkill -9 $$`);
  const refuseRun = sectionRun("killrefuse", refuseCmd, "unreachable");
  const refuseLogPath = path.join(refuseRun.resume, "logs", "alpha.rc137-attempt1.log");
  const refuseLog = fs.existsSync(refuseLogPath) ? fs.readFileSync(refuseLogPath, "utf8") : "";
  const refuseTelemetry = refuseLog.split("\n").filter((l) => l.includes("rc137 wait telemetry:"));
  fs.rmSync(path.join(jDir, "killrefuse-scratch"), { recursive: true, force: true });
  const refuseLogAfterWipe = fs.existsSync(refuseLogPath) ? fs.readFileSync(refuseLogPath, "utf8") : "";
  check(
    refuseRun.rc === 137 && countOf("killrefuse") === 1 &&
      refuseRun.rows.length === 1 && refuseRun.rows[0].rc === 137 && refuseRun.rows[0].cause === "failure" &&
      refuseRun.out.includes("rc137 retry refused") && !refuseRun.out.includes("retrying anyway") &&
      refuseTelemetry.length === 2 &&
      refuseTelemetry[0].includes("attempt=1 retry=1 stage=1") && refuseTelemetry[0].includes("outcome=stage-expired-descend") &&
      refuseTelemetry[1].includes("attempt=1 retry=1 stage=2") && refuseTelemetry[1].includes("outcome=final-expiry-refusal") &&
      refuseTelemetry[1].includes("next_attempt=none") && refuseTelemetry[1].includes("floor_kb=999999999") &&
      refuseTelemetry[1].includes("cumulative_wait_s=") && refuseTelemetry[1].includes("mem_available_start_kb=") &&
      refuseLog.includes("rc137 retry refused") && refuseLogAfterWipe === refuseLog,
    `J RETRY OK: hostile — below-final-floor expiry refuses, no re-run, rc137, telemetry in preserved log (telemetry ${JSON.stringify(refuseTelemetry)})`,
  );
  // Cross-shift +2 (staged headroom): kill,kill,pass with floor
  // met on a later stage each retry; attempt env 1->2->3;
  // telemetry survives chunk-state wipe + skip-as-done re-invoke
  // byte-identical.
  const flaky3Cmd = stubCmd(
    "flaky3",
    `echo "$AGENTTS_SECTION_ATTEMPT" >> ${jDir}/flaky3.count\nn=$(wc -l < ${jDir}/flaky3.count)\necho "one OK: a"\nif [ "$n" -le 2 ]; then kill -9 $$; fi\necho "two OK: b"\nexit 0`,
  );
  const flaky3Run = sectionRun("flaky3", flaky3Cmd, "descend");
  const marker3 = fs.existsSync(path.join(flaky3Run.resume, ".done", "alpha"))
    ? fs.readFileSync(path.join(flaky3Run.resume, ".done", "alpha"), "utf8") : "";
  const attempt1Log3 = path.join(flaky3Run.resume, "logs", "alpha.rc137-attempt1.log");
  const preserved3 = fs.existsSync(attempt1Log3) ? fs.readFileSync(attempt1Log3, "utf8") : "";
  const telemetry3 = preserved3.split("\n").filter((l) => l.includes("rc137 wait telemetry:"));
  const attemptsSeen = fs.existsSync(path.join(jDir, "flaky3.count"))
    ? fs.readFileSync(path.join(jDir, "flaky3.count"), "utf8").trim().split("\n") : [];
  const latest3 = flaky3Run.rows[flaky3Run.rows.length - 1];
  fs.rmSync(path.join(jDir, "flaky3-scratch"), { recursive: true, force: true });
  const flaky3Rerun = sectionRun("flaky3", flaky3Cmd, "descend");
  const preserved3After = fs.existsSync(attempt1Log3) ? fs.readFileSync(attempt1Log3, "utf8") : "";
  const telemetry3After = preserved3After.split("\n").filter((l) => l.includes("rc137 wait telemetry:"));
  check(
    flaky3Run.rc === 0 && attemptsSeen.join(",") === "1,2,3" &&
      flaky3Run.rows.length === 3 && latest3 !== undefined && latest3.rc === 0 && latest3.ok === 2 &&
      marker3.includes("ok=2") && preserved3.includes("rc137 attempt 2 log") &&
      !fs.readdirSync(path.join(flaky3Run.resume, "logs")).some((f) => f.includes("rc137-attempt2")) &&
      telemetry3.length === 4 &&
      telemetry3[0].includes("outcome=stage-expired-descend") && telemetry3[1].includes("outcome=floor-met") &&
      telemetry3[1].includes("stage=2") && telemetry3[2].includes("outcome=stage-expired-descend") &&
      telemetry3[3].includes("outcome=floor-met") && telemetry3[3].includes("next_attempt=3") &&
      flaky3Rerun.rc === 0 && flaky3Rerun.out.includes("SKIP alpha") &&
      telemetry3After.length === telemetry3.length && preserved3After === preserved3,
    `J RETRY OK: cross-shift — kill,kill,pass floor met later stage, attempt env 1->2->3, telemetry survives wipe+skip byte-identical (telemetry ${JSON.stringify(telemetry3)})`,
  );

  // Hostile +2 (recurrence-raised sustain): floor met from wait
  // start but sustain window unelapsed at every stage deadline —
  // descend then final refusal, no re-run, rc137, telemetry
  // sustain_s below the required window in the preserved log.
  const sustainRefuseCmd = stubCmd("killsustain", `echo x >> ${jDir}/killsustain.count\necho "one OK: a"\nkill -9 $$`);
  const sustainRefuseRun = sectionRun("killsustain", sustainRefuseCmd, "sustain-refuse");
  const sustainRefuseLogPath = path.join(sustainRefuseRun.resume, "logs", "alpha.rc137-attempt1.log");
  const sustainRefuseLog = fs.existsSync(sustainRefuseLogPath) ? fs.readFileSync(sustainRefuseLogPath, "utf8") : "";
  const sustainRefuseTelemetry = sustainRefuseLog.split("\n").filter((l) => l.includes("rc137 wait telemetry:"));
  check(
    sustainRefuseRun.rc === 137 && countOf("killsustain") === 1 &&
      sustainRefuseRun.rows.length === 1 && sustainRefuseRun.rows[0].rc === 137 &&
      sustainRefuseRun.out.includes("rc137 retry refused") &&
      sustainRefuseTelemetry.length === 2 &&
      sustainRefuseTelemetry[0].includes("outcome=stage-expired-descend") &&
      sustainRefuseTelemetry[1].includes("outcome=final-expiry-refusal") &&
      sustainRefuseTelemetry.every((l) => /sustain_s=\d+/.test(l) && Number(/sustain_s=(\d+)/.exec(l)?.[1]) < 10),
    `J RETRY OK: hostile — floor met but sustain unelapsed refuses, no instant re-entry (telemetry ${JSON.stringify(sustainRefuseTelemetry)})`,
  );
  // Cross-shift +2 (recurrence-raised sustain): kill,kill,pass
  // with sustain windows elapsed per retry; telemetry wait_s >=
  // sustain per retry; attempt env 1->2->3; wipe + skip-as-done
  // re-invoke byte-identical.
  const flaky4Cmd = stubCmd(
    "flaky4",
    `echo "$AGENTTS_SECTION_ATTEMPT" >> ${jDir}/flaky4.count\nn=$(wc -l < ${jDir}/flaky4.count)\necho "one OK: a"\nif [ "$n" -le 2 ]; then kill -9 $$; fi\necho "two OK: b"\nexit 0`,
  );
  const flaky4Run = sectionRun("flaky4", flaky4Cmd, "sustain-pass");
  const marker4 = fs.existsSync(path.join(flaky4Run.resume, ".done", "alpha"))
    ? fs.readFileSync(path.join(flaky4Run.resume, ".done", "alpha"), "utf8") : "";
  const attempt1Log4 = path.join(flaky4Run.resume, "logs", "alpha.rc137-attempt1.log");
  const preserved4 = fs.existsSync(attempt1Log4) ? fs.readFileSync(attempt1Log4, "utf8") : "";
  const telemetry4 = preserved4.split("\n").filter((l) => l.includes("rc137 wait telemetry:"));
  const attemptsSeen4 = fs.existsSync(path.join(jDir, "flaky4.count"))
    ? fs.readFileSync(path.join(jDir, "flaky4.count"), "utf8").trim().split("\n") : [];
  const latest4 = flaky4Run.rows[flaky4Run.rows.length - 1];
  fs.rmSync(path.join(jDir, "flaky4-scratch"), { recursive: true, force: true });
  const flaky4Rerun = sectionRun("flaky4", flaky4Cmd, "sustain-pass");
  const preserved4After = fs.existsSync(attempt1Log4) ? fs.readFileSync(attempt1Log4, "utf8") : "";
  check(
    flaky4Run.rc === 0 && attemptsSeen4.join(",") === "1,2,3" &&
      flaky4Run.rows.length === 3 && latest4 !== undefined && latest4.rc === 0 && latest4.ok === 2 &&
      marker4.includes("ok=2") && telemetry4.length === 2 &&
      telemetry4.every((l) => l.includes("outcome=floor-met")) &&
      Number(/sustain_s=(\d+)/.exec(telemetry4[0])?.[1]) >= 2 &&
      Number(/sustain_s=(\d+)/.exec(telemetry4[1])?.[1]) >= 3 &&
      Number(/wait_s=(\d+)/.exec(telemetry4[0])?.[1]) >= 2 &&
      Number(/wait_s=(\d+)/.exec(telemetry4[1])?.[1]) >= 3 &&
      flaky4Rerun.rc === 0 && flaky4Rerun.out.includes("SKIP alpha") &&
      preserved4After === preserved4,
    `J RETRY OK: cross-shift — kill,kill,pass sustain elapsed per retry, telemetry survives wipe+skip byte-identical (telemetry ${JSON.stringify(telemetry4)})`,
  );

  console.log("");
  if (FAILURES.length) {
    console.log(`PREFLIGHT FAIL: ${FAILURES.length} check(s) failed`);
    for (const f of FAILURES) console.log(`  - ${f}`);
    return 1;
  }
  console.log("PASS preflight batch pre-flight suite (reads map, overlap selection, empty set, drive-time diff, expected-additions check, verdict attribution, reads-map check, run-end cause, failed-section row, section rc137 retry)");
  return 0;
}

process.exit(await main());
