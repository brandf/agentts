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
 *      defect-28 proof case work); the unresolved bucket holds only
 *      the documented residual gaps.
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
  // The counts include the message-queue and two-phase sections
  // (each reads the inventory and spawns run.sh) — 28 and 32,
  // not 27/31.
  check(
    invReaders.length === 28,
    `A MAP OK: exactly 28 sections read suite-inventory.json (got ${invReaders.length})`,
  );
  const runShReaders = Object.entries(map.sections)
    .filter(([, reads]) => reads.includes("apps/agentts/run.sh"))
    .map(([slug]) => slug);
  check(
    runShReaders.length === 32,
    `A MAP OK: exactly 32 sections read run.sh (got ${runShReaders.length})`,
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
      // bra159 was in this list only for the copy-manifest path segment
      // (`cases/K-size/copy/.agentts-copy-manifest.json`), a copy-only
      // artifact the scanner no longer indexes — the scanner fix drops
      // bra159 from `unresolved` entirely (it has no other entry).
      JSON.stringify(["bench", "bra132", "bra138", "bra178", "bra179", "bra89", "host", "ref"]),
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
      ovJson.readersByFile["apps/agentts/suite-inventory.json"]?.length === 28,
      `B OVERLAP OK: all 28 readers of suite-inventory.json are selected (got ${ovJson.readersByFile["apps/agentts/suite-inventory.json"]?.length})`,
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

  console.log("");
  if (FAILURES.length) {
    console.log(`PREFLIGHT FAIL: ${FAILURES.length} check(s) failed`);
    for (const f of FAILURES) console.log(`  - ${f}`);
    return 1;
  }
  console.log("PASS preflight batch pre-flight suite (reads map, overlap selection, empty set, drive-time diff, expected-additions check, verdict attribution)");
  return 0;
}

process.exit(await main());
