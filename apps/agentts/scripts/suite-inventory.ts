// suite-inventory — the single source for the test-suite inventory.
//
// suite-inventory.json (next to run.sh) holds slug / tier / estimate /
// label for every section. run.sh reads it for --list, tier selection,
// and the workflow driver; the run-tests workflow takes its section
// list from it (via the driver). The per-section COMMAND stays in
// run.sh's `section` definitions — this file owns the metadata, run.sh
// owns the commands, and `check` proves the two agree, so the list
// cannot drift between the two readers.
//
// Areas (BRA-155, the tier-1 re-tiering): every section also carries
// an `area` (the code area it covers) and `alwaysRun` (whether it runs
// in every change-selected tier-1). The tier-1 run for a change is the
// always-run set plus the area tests for the code areas the change
// touches; the full tier-1 (all 73 sections) still runs when the
// runner or the engine changes, or when no selection is given. The
// AREAS table below is the definition of the areas; `areasForFiles`
// maps changed files to areas. A file that maps to no area is
// reported (loud, on stderr) and contributes nothing — the run is
// the always-run set only. The `suite` area means "the runner or
// the engine changed" and selects the full tier-1. The `test-batching`
// area is excluded from change-selected runs (its single section
// exceeds the whole budget) and is named loudly when it would have
// been selected.
//
// Usage (plain bun, no node_modules needed):
//   bun scripts/suite-inventory.ts list [--tier N]
//     Print the 5-column table (slug, tier, est-seconds or —, label,
//     area) in the layout run.sh --list has always used.
//   bun scripts/suite-inventory.ts check
//     Validate the JSON (shape + unique slugs + areas) and that
//     run.sh's `section <slug> <tier>` call sites agree with it on
//     slug set and tier. Exit 0 on agreement, 1 with the mismatches
//     listed. Labels are NOT compared: the JSON carries the short
//     label for --list, while the section call carries the long label
//     for the section header — different strings by design.
//   bun scripts/suite-inventory.ts sections --tier N [--only a,b]
//     Print JSON [{slug, label}] for the tier (tier <= N), or exactly
//     the --only slugs (loud error on an unknown slug). The workflow
//     driver feeds this to the run-tests workflow as its input.
//   bun scripts/suite-inventory.ts sections --areas a,b
//     Print JSON [{slug, label}] for the tier-1 sections of the named
//     areas plus the always-run set, in inventory order, deduped.
//     An unknown area is a loud error (exit 1). The `suite` area
//     selects the full tier-1. An excluded area (test-batching) is
//     selected out and named loudly on stderr.
//   bun scripts/suite-inventory.ts sections --change-files f,g
//     Print JSON [{slug, label}] for the tier-1 sections selected by
//     the changed files (the always-run set plus the areas the files
//     map to), in inventory order, deduped. Files that map to no area
//     are named loudly on stderr and contribute nothing.
//   bun scripts/suite-inventory.ts areas --change-files f,g
//     Print JSON [{area, description}] for the areas the changed
//     files map to (for the merge workflow's report). Files that map
//     to no area are named loudly on stderr.

import * as fs from "node:fs";
import * as path from "node:path";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const INVENTORY = path.join(ROOT, "suite-inventory.json");
const RUNSH = path.join(ROOT, "run.sh");

interface Section {
  slug: string;
  tier: number;
  estSeconds: number | null;
  label: string;
  /** The code area this section covers (BRA-155). */
  area: string;
  /** Whether the section runs in every change-selected tier-1. */
  alwaysRun: boolean;
  /** The test file, when the section declares one. */
  file?: string;
}

/** The areas (BRA-155). `excluded` means the area is never selected
 * into a change-selected tier-1 — its sections still run in the full
 * tier-1, and the selection names the exclusion loudly. `suite` is
 * not a code area but the runner/engine itself: selecting it means
 * "run the full tier-1". */
export const AREAS: Record<string, { description: string; excluded?: boolean }> = {
  "core-plugin": { description: "the plugin/driver + host core" },
  "core-checker": { description: "the checker + bundle validation" },
  "core-gate": { description: "the gate / deliver / run-lifecycle path" },
  "core-adapter": { description: "adapters + notify" },
  "core-lint": { description: "verbatim-copy + layering lint" },
  "core-exec": { description: "exec / trap / callback path" },
  "core-snapshot": { description: "snapshot format + convert" },
  "core-trap": { description: "large trap-result delivery" },
  "core-spawn": { description: "spawn / input delivery" },
  "core-cli": { description: "CLI e2e for library workflows" },
  "core-direct": { description: "CLI / direct e2e for engine features" },
  "core-worker": { description: "bugfix worker + run-tests driver" },
  dispatch: { description: "the dispatch workflow" },
  scheduler: { description: "the dynamic scheduler" },
  workers: { description: "long-lived workers" },
  attribution: { description: "launch-attribution + owner-resolution" },
  triage: { description: "the triage workflow" },
  breakdown: { description: "the breakdown workflow" },
  deps: { description: "dependency mapping" },
  feed: { description: "the daily queue feed" },
  ledger: { description: "the run ledger" },
  gc: { description: "garbage collection" },
  merge: { description: "the merge workflow" },
  "land-queue": { description: "the land-queue workflow" },
  rebase: { description: "the rebase workflow" },
  push: { description: "the push workflow" },
  "lead-loop": { description: "the lead-loop workflow" },
  "daily-brief": { description: "the daily-brief workflow" },
  briefing: { description: "briefing content" },
  throughput: { description: "the throughput report" },
  bottleneck: { description: "bottleneck detection" },
  "verify-fix": { description: "the verify-fix workflow + audit" },
  "dual-report": { description: "dual-report verification" },
  "server-restart": { description: "server auto-restart" },
  "vm-recovery": { description: "VM-replacement recovery" },
  "alarm-check": { description: "the alarm-check watchdog" },
  "test-batching": { description: "the test-batching workflow", excluded: true },
  suite: { description: "the suite runner itself (run.sh / inventory / bench / engine) — selects the full tier-1" },
};

/** Exact file -> area(s), by repo-relative path. A file may map to
 * several areas. The runner and the engine map to `suite` (a change
 * there selects the full tier-1). The `test-<slug>.ts` files are NOT
 * listed here — they are resolved from the inventory (the section's
 * `file` field, then the slug) below. */
const FILE_AREA_EXACT: Record<string, string[]> = {
  "apps/agentts/run.sh": ["suite"],
  "apps/agentts/suite-inventory.json": ["suite"],
  "apps/agentts/scripts/suite-inventory.ts": ["suite"],
  "apps/agentts/scripts/alarm-check-watchdog.ts": ["alarm-check"],
  "apps/agentts/package.json": ["suite"],
  "apps/agentts/tsconfig.json": ["suite"],
  "apps/agentts/bun.lock": ["suite"],
  "apps/agentts/src/adapter.ts": ["core-plugin"],
  "apps/agentts/src/admittance.ts": ["scheduler"],
  "apps/agentts/src/agentts.ts": ["core-plugin"],
  "apps/agentts/src/checker.ts": ["core-checker"],
  "apps/agentts/src/cli.ts": ["core-cli", "core-direct"],
  "apps/agentts/src/corruption.ts": ["core-snapshot"],
  "apps/agentts/src/cost-model.ts": ["ledger"],
  "apps/agentts/src/decision-model.ts": ["dispatch"],
  "apps/agentts/src/extract.ts": ["core-checker"],
  "apps/agentts/src/gate.ts": ["core-gate"],
  "apps/agentts/src/host.ts": ["core-plugin"],
  "apps/agentts/src/profiler.ts": ["core-plugin"],
  "apps/agentts/src/quotas.ts": ["scheduler"],
  "apps/agentts/src/run-ledger.ts": ["ledger"],
  "apps/agentts/src/scheduler.ts": ["scheduler"],
  "apps/agentts/src/snapshot-convert.ts": ["core-snapshot"],
  "apps/agentts/src/task-backend.ts": ["dispatch"],
  "apps/agentts/src/validate.ts": ["core-direct"],
  "apps/agentts/src/wait-hub.ts": ["core-exec"],
  "apps/agentts/src/watchdog.ts": ["server-restart"],
  "apps/agentts/src/worker-http.ts": ["workers"],
  "apps/agentts/src/worker-protocol.ts": ["workers"],
  "apps/agentts/src/worker-registry.ts": ["workers"],
  "apps/agentts/src/agentts-worker.ts": ["server-restart"],
  "apps/agentts/src/workflow-audit.ts": ["verify-fix"],
  "apps/agentts/workflows/library/bottleneck-detect.ts": ["bottleneck"],
  "apps/agentts/workflows/library/breakdown.ts": ["breakdown"],
  "apps/agentts/workflows/library/consequence-rank.ts": ["briefing"],
  "apps/agentts/workflows/library/daily-brief.ts": ["daily-brief"],
  "apps/agentts/workflows/library/daily-feed.ts": ["feed"],
  "apps/agentts/workflows/library/dependency-mapping.ts": ["deps"],
  "apps/agentts/workflows/library/diagnosis.ts": ["core-cli"],
  "apps/agentts/workflows/library/dispatch.ts": ["dispatch"],
  "apps/agentts/workflows/library/dual-report.ts": ["dual-report"],
  "apps/agentts/workflows/library/gc.ts": ["gc"],
  "apps/agentts/workflows/library/hello.ts": ["core-cli"],
  "apps/agentts/workflows/library/improve-loop.ts": ["core-cli"],
  "apps/agentts/workflows/library/judge-fix-loop.ts": ["core-cli"],
  "apps/agentts/workflows/library/land-queue.ts": ["land-queue"],
  "apps/agentts/workflows/library/lead-loop.ts": ["lead-loop"],
  "apps/agentts/workflows/library/merge.ts": ["merge"],
  "apps/agentts/workflows/library/phase-review.ts": ["core-cli"],
  "apps/agentts/workflows/library/plan-driven-work.ts": ["core-cli"],
  "apps/agentts/workflows/library/pool-promotion.ts": ["workers"],
  "apps/agentts/workflows/library/presentations.ts": ["core-cli"],
  "apps/agentts/workflows/library/push.ts": ["push"],
  "apps/agentts/workflows/library/rebase.ts": ["rebase"],
  "apps/agentts/workflows/library/role-loops.ts": ["lead-loop"],
  "apps/agentts/workflows/library/rubric-review.ts": ["core-cli"],
  "apps/agentts/workflows/library/run-tests.ts": ["core-worker"],
  "apps/agentts/workflows/library/scheduler.ts": ["scheduler"],
  "apps/agentts/workflows/library/server-restart.ts": ["server-restart"],
  "apps/agentts/workflows/library/test-batching.ts": ["test-batching"],
  "apps/agentts/workflows/library/throughput-report.ts": ["throughput"],
  "apps/agentts/workflows/library/triage.ts": ["triage"],
  "apps/agentts/workflows/library/verify-fix.ts": ["verify-fix"],
  "apps/agentts/workflows/library/vm-recovery.ts": ["vm-recovery"],
  "apps/agentts/workflows/library/worker-lifecycle.ts": ["workers"],
  "apps/agentts/workflows/library/worker.ts": ["workers"],
  "apps/agentts/tests/run-mock-suite.ts": ["core-plugin"],
  "apps/agentts/tests/run-host-suite.ts": ["core-plugin"],
  "apps/agentts/tests/swap-test-host.ts": ["core-plugin"],
  "apps/agentts/tests/run-worker-pool-suite.ts": ["workers"],
  "apps/agentts/tests/test-tick-driver.ts": ["dispatch"],
  "apps/agentts/tests/test-improve-loop.ts": ["core-cli"],
  "apps/agentts/tests/test-rubric-review.ts": ["core-cli"],
};

/** Map changed files (repo-relative paths) to areas. Returns the
 * areas (in first-seen order), the files that map to no area, and the
 * excluded areas that were selected (test-batching). Resolution order
 * per file: the exact table; a section's `file` field; the
 * `test-<slug>.ts` slug (then the slug with hyphens stripped, for
 * test-bra124-pool.ts -> bra124pool); the prefix rules (plugins ->
 * core-plugin, bench -> suite, the engine -> suite); docs (`.md`,
 * workflow docs) map to nothing. Anything else is unmapped. */
export function areasForFiles(
  files: string[],
  sections: Section[],
): { areas: string[]; unmapped: string[]; excluded: string[] } {
  const areas: string[] = [];
  const unmapped: string[] = [];
  const excluded: string[] = [];
  const add = (a: string) => {
    if (AREAS[a]?.excluded) {
      if (!excluded.includes(a)) excluded.push(a);
      return;
    }
    if (!areas.includes(a)) areas.push(a);
  };
  const byFile = new Map<string, Section>();
  for (const s of sections) if (s.file) byFile.set(s.file, s);
  const bySlug = new Map(sections.map((s) => [s.slug, s]));
  for (const f of files) {
    // Normalize to a repo-relative path: the caller may pass paths
    // relative to apps/agentts/ instead of the repo root.
    const p =
      f.startsWith("apps/agentts/") || f.startsWith("packages/")
        ? f
        : "apps/agentts/" + f;
    const exact = FILE_AREA_EXACT[p];
    if (exact) {
      for (const a of exact) add(a);
      continue;
    }
    if (p.startsWith("apps/agentts/tests/test-") && p.endsWith(".ts")) {
      const fromFile = byFile.get(p.replace(/^apps\/agentts\//, ""));
      if (fromFile) {
        add(fromFile.area);
        continue;
      }
      const slug = p.slice("apps/agentts/tests/test-".length, -".ts".length);
      const bySlugHit = bySlug.get(slug) ?? bySlug.get(slug.replace(/-/g, ""));
      if (bySlugHit) {
        add(bySlugHit.area);
        continue;
      }
      unmapped.push(f);
      continue;
    }
    if (p.startsWith("apps/agentts/plugins/")) {
      add("core-plugin");
      continue;
    }
    if (p.startsWith("apps/agentts/bench/")) {
      add("suite");
      continue;
    }
    if (p.startsWith("packages/durablets/")) {
      add("suite");
      continue;
    }
    if (p.endsWith(".md") || p.startsWith("apps/agentts/workflows/") || p.startsWith("docs/")) {
      // Docs do not affect the tests.
      continue;
    }
    unmapped.push(f);
  }
  return { areas, unmapped, excluded };
}

function loadInventory(): { version: number; sections: Section[] } {
  const raw = fs.readFileSync(INVENTORY, "utf8");
  const inv = JSON.parse(raw) as { version: number; sections: Section[] };
  return inv;
}

function validateShape(inv: { version: number; sections: Section[] }): string[] {
  const problems: string[] = [];
  if (inv.version !== 1) problems.push(`version is ${inv.version}, expected 1`);
  if (!Array.isArray(inv.sections)) {
    problems.push("sections is not an array");
    return problems;
  }
  const seen = new Set<string>();
  const areaCounts = new Map<string, number>();
  let alwaysRunCount = 0;
  for (let i = 0; i < inv.sections.length; i++) {
    const s = inv.sections[i];
    if (typeof s.slug !== "string" || !s.slug) problems.push(`sections[${i}]: bad slug`);
    else if (seen.has(s.slug)) problems.push(`duplicate slug ${s.slug}`);
    else seen.add(s.slug);
    if (s.tier !== 1 && s.tier !== 2 && s.tier !== 3)
      problems.push(`${s.slug}: tier ${s.tier} is not 1, 2, or 3`);
    if (!(s.estSeconds === null || (typeof s.estSeconds === "number" && s.estSeconds >= 0)))
      problems.push(`${s.slug}: estSeconds ${s.estSeconds} is not null or a non-negative number`);
    if (typeof s.label !== "string" || !s.label)
      problems.push(`${s.slug}: label is empty`);
    if (typeof s.area !== "string" || !(s.area in AREAS))
      problems.push(`${s.slug}: area ${JSON.stringify(s.area)} is not a defined area`);
    else areaCounts.set(s.area, (areaCounts.get(s.area) ?? 0) + 1);
    if (typeof s.alwaysRun !== "boolean")
      problems.push(`${s.slug}: alwaysRun ${JSON.stringify(s.alwaysRun)} is not a boolean`);
    else if (s.alwaysRun) alwaysRunCount++;
    if (s.file !== undefined && typeof s.file !== "string")
      problems.push(`${s.slug}: file ${JSON.stringify(s.file)} is not a string`);
  }
  for (const area of Object.keys(AREAS)) {
    if ((areaCounts.get(area) ?? 0) === 0)
      problems.push(`area ${area} has no section`);
  }
  if (alwaysRunCount === 0) problems.push("no section is marked alwaysRun");
  return problems;
}

/** Extract `section <slug> <tier> "..."` call sites from run.sh.
 * Leading whitespace is allowed (the bench call sits in an if);
 * duplicate slugs (bench is defined twice) collapse to one entry. */
function sectionCalls(): Map<string, number> {
  const src = fs.readFileSync(RUNSH, "utf8");
  const calls = new Map<string, number>();
  const re = /^\s*section (\S+) (\d+) "/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const slug = m[1];
    const tier = Number(m[2]);
    if (calls.has(slug) && calls.get(slug) !== tier) {
      // A slug defined twice with different tiers is itself drift.
      calls.set(slug, -1);
    } else {
      calls.set(slug, tier);
    }
  }
  return calls;
}

function cmdList(tierArg: string | null): number {
  const inv = loadInventory();
  const tier = tierArg === null ? 3 : Number(tierArg);
  for (const s of inv.sections) {
    if (s.tier > tier) continue;
    const est = s.estSeconds === null ? "—" : String(s.estSeconds);
    console.log(
      `${s.slug.padEnd(14)} ${String(s.tier).padEnd(4)} ${est.padEnd(4)} ${s.label} ${s.area}`,
    );
  }
  return 0;
}

function cmdCheck(): number {
  const problems: string[] = [];
  let inv: { version: number; sections: Section[] };
  try {
    inv = loadInventory();
  } catch (e) {
    console.error(`inventory check FAILED: cannot read ${INVENTORY}: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  problems.push(...validateShape(inv));
  const calls = sectionCalls();
  const jsonSlugs = new Set(inv.sections.map((s) => s.slug));
  for (const s of inv.sections) {
    if (!calls.has(s.slug)) problems.push(`${s.slug}: in inventory, no section call in run.sh`);
    else if (calls.get(s.slug) === -1)
      problems.push(`${s.slug}: defined twice in run.sh with different tiers`);
    else if (calls.get(s.slug) !== s.tier)
      problems.push(`${s.slug}: tier ${s.tier} in inventory, tier ${calls.get(s.slug)} in run.sh`);
  }
  for (const slug of calls.keys()) {
    if (!jsonSlugs.has(slug)) problems.push(`${slug}: section call in run.sh, no inventory row`);
  }
  if (problems.length > 0) {
    for (const p of problems) console.error(`inventory check FAILED: ${p}`);
    return 1;
  }
  console.log(`inventory check passed: ${inv.sections.length} sections, run.sh agrees`);
  return 0;
}

/** The tier-1 sections for a set of areas: the always-run set plus
 * the tier-1 sections of the named areas, in inventory order,
 * deduped. `suite` selects the full tier-1. Excluded areas are
 * selected out and named loudly on stderr (their sections still run
 * in the full tier-1). */
function selectForAreas(inv: { sections: Section[] }, areas: string[]): Section[] {
  if (areas.includes("suite")) return inv.sections.filter((s) => s.tier === 1);
  const wanted = new Set(areas);
  const picked: Section[] = [];
  for (const s of inv.sections) {
    if (s.tier !== 1) continue;
    if (s.alwaysRun || wanted.has(s.area)) picked.push(s);
  }
  return picked;
}

function cmdSections(args: string[]): number {
  let tier = 3;
  let only: string[] | null = null;
  let areas: string[] | null = null;
  let changeFiles: string[] | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--tier" && i + 1 < args.length) tier = Number(args[++i]);
    else if (args[i].startsWith("--tier=")) tier = Number(args[i].slice("--tier=".length));
    else if (args[i] === "--only" && i + 1 < args.length)
      only = args[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (args[i].startsWith("--only="))
      only = args[i].slice("--only=".length).split(",").map((s) => s.trim()).filter(Boolean);
    else if (args[i] === "--areas" && i + 1 < args.length)
      areas = args[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (args[i].startsWith("--areas="))
      areas = args[i].slice("--areas=".length).split(",").map((s) => s.trim()).filter(Boolean);
    else if (args[i] === "--change-files" && i + 1 < args.length)
      changeFiles = args[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (args[i].startsWith("--change-files="))
      changeFiles = args[i].slice("--change-files=".length).split(",").map((s) => s.trim()).filter(Boolean);
    else {
      console.error(`unknown argument: ${args[i]}`);
      return 2;
    }
  }
  const inv = loadInventory();
  const bySlug = new Map(inv.sections.map((s) => [s.slug, s]));
  if (changeFiles !== null) {
    const { areas: fileAreas, unmapped, excluded } = areasForFiles(changeFiles, inv.sections);
    for (const f of unmapped)
      console.error(`note: ${f} maps to no area — contributes nothing to the selection`);
    for (const a of excluded)
      console.error(
        `note: area ${a} is excluded from change-selected runs — its sections run only in the full tier-1`,
      );
    if (fileAreas.length === 0 && excluded.length === 0)
      console.error(
        "note: no changed file maps to an area — running the always-run set only (the full tier-1 still runs when the runner or the engine changes)",
      );
    const picked = selectForAreas(inv, fileAreas);
    console.log(JSON.stringify(picked.map((s) => ({ slug: s.slug, label: s.label }))));
    return 0;
  }
  if (areas !== null) {
    const unknown = areas.filter((a) => !(a in AREAS));
    if (unknown.length > 0) {
      for (const a of unknown) console.error(`unknown area: ${a}`);
      return 1;
    }
    const excluded = areas.filter((a) => AREAS[a]?.excluded);
    for (const a of excluded)
      console.error(
        `note: area ${a} is excluded from change-selected runs — its sections run only in the full tier-1`,
      );
    const picked = selectForAreas(inv, areas.filter((a) => !AREAS[a]?.excluded));
    console.log(JSON.stringify(picked.map((s) => ({ slug: s.slug, label: s.label }))));
    return 0;
  }
  let picked: Section[];
  if (only !== null) {
    picked = [];
    for (const slug of only) {
      const s = bySlug.get(slug);
      if (!s) {
        console.error(`unknown section: ${slug}`);
        return 1;
      }
      picked.push(s);
    }
  } else {
    picked = inv.sections.filter((s) => s.tier <= tier);
  }
  console.log(JSON.stringify(picked.map((s) => ({ slug: s.slug, label: s.label }))));
  return 0;
}

/** `areas --change-files f,g`: the areas the changed files map to,
 * as JSON [{area, description}] (for the merge workflow's report).
 * Excluded areas are reported too (they are areas the change
 * touches, even though their sections are not selected). */
function cmdAreas(args: string[]): number {
  let changeFiles: string[] | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--change-files" && i + 1 < args.length)
      changeFiles = args[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (args[i].startsWith("--change-files="))
      changeFiles = args[i].slice("--change-files=".length).split(",").map((s) => s.trim()).filter(Boolean);
    else {
      console.error(`unknown argument: ${args[i]}`);
      return 2;
    }
  }
  if (changeFiles === null) {
    console.error("usage: bun scripts/suite-inventory.ts areas --change-files f,g");
    return 2;
  }
  const inv = loadInventory();
  const { areas, unmapped, excluded } = areasForFiles(changeFiles, inv.sections);
  for (const f of unmapped)
    console.error(`note: ${f} maps to no area — contributes nothing to the selection`);
  const all = [...areas];
  for (const a of excluded) if (!all.includes(a)) all.push(a);
  console.log(
    JSON.stringify(all.map((a) => ({ area: a, description: AREAS[a]?.description ?? "" }))),
  );
  return 0;
}

function main(): number {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "list") {
    let tier: string | null = null;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--tier" && i + 1 < rest.length) tier = rest[++i];
      else if (rest[i].startsWith("--tier=")) tier = rest[i].slice("--tier=".length);
      else {
        console.error(`unknown argument: ${rest[i]}`);
        return 2;
      }
    }
    return cmdList(tier);
  }
  if (cmd === "check") return cmdCheck();
  if (cmd === "sections") return cmdSections(rest);
  if (cmd === "areas") return cmdAreas(rest);
  console.error(
    "usage: bun scripts/suite-inventory.ts <list [--tier N] | check | sections --tier N [--only a,b] | sections --areas a,b | sections --change-files f,g | areas --change-files f,g>",
  );
  return 2;
}

process.exit(main());
