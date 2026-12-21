#!/usr/bin/env bun
/**
 * Batch pre-flight (BACKLOG heading: "Batch pre-flight: run sections
 * that read files modified by 2+ items against the merged tree before
 * the full tier-1").
 *
 * The pre-flight answers one question before a batch's full tier-1
 * drives: do the items in this batch interact through a shared file,
 * and does that interaction break a section that reads the file?
 * Defect 28 is the proof case: bra176 reads suite-inventory.json
 * (transitively, via a spawned `scripts/suite-inventory.ts check`),
 * and two items in the loops batch both modified suite-inventory.json
 * — a pre-flight on the merged tree would have run bra176 and failed
 * before the full tier-1 drove.
 *
 * Site: this standalone script, `apps/agentts/scripts/preflight.ts`.
 * It is not a merge.ts step (that would change the merge workflow's
 * own verification surface) and not a driver mode (there is no single
 * driver file; drivers are per-run). The script is bun, node_modules-
 * free, in the style of scripts/suite-inventory.ts.
 *
 * Subcommands:
 *   scan-reads [--tree <dir>] [--out <file>]
 *     Derive the section -> files-read map from the tree (the test
 *     files + the scripts they spawn, transitively) and write it as
 *     apps/agentts/section-reads.json (or --out). Deterministic:
 *     no timestamps in the file, so the preflight section can
 *     byte-compare a re-scan against the checked-in map.
 *   check [--tree <dir>]
 *     Verify the checked-in reads map against a fresh re-scan of
 *     the tree: every inventory section must have a reads entry in
 *     the map, and every section's reads must match the re-scan.
 *     Refuses (exit 1) naming the missing or stale sections, with
 *     the regeneration command. This is the check that fails at
 *     section-add time: run it after adding a section to
 *     suite-inventory.json (or let the merge driver / rebase run
 *     it) — a section added without regenerating the map fails
 *     here, naming the section. It is a standalone command, not
 *     a merge.ts step (see above), and nothing calls it
 *     automatically today: run it by hand after adding a section,
 *     or from the merge driver / rebase step. The merge-time
 *     backstop remains the preflight section's §A byte-match /
 *     coverage, which runs in tier-1 at merge time.
 *   overlap --batch <batch.json> [--tree <dir>] [--reads <map>] [--json]
 *     Print the overlap set for a batch: the files modified by 2+
 *     items, and the sections that read each (tier 1 and tier 2).
 *   run --batch <batch.json> [--tree <dir>] [--reads <map>]
 *       [--resume-dir <dir>]
 *     Run the tier-1 readers of the overlap set against the tree
 *     (run.sh --bash --only <slugs>, fail-fast) and print the
 *     verdict. Empty overlap set: prints
 *     "empty overlap set, 0 sections run, pass" and exits 0.
 *     On failure the verdict names the failing section, the overlap
 *     files it reads, and the overlapping items that modify them —
 *     the failure goes to those items' builders, not to Landing.
 *   diff --tree <dir> --live <dir> --batch <batch.json>
 *        [--driver-input <merge-input.json>]
 *     Drive-time tree-vs-live diff (the first extension): compare
 *     the whole tree against live with the record-copy-manifest
 *     exclusion set, excluding the batch's claimed files. Any other
 *     difference — a file live changed, added, or deleted after
 *     copy time — is drift: name the files and refuse (exit 1).
 *     With --driver-input, also compare the input's baseline
 *     {sections, ok} against the live per-section baseline record;
 *     a mismatch is the same staleness, refused the same way.
 *   check-additions --input <merge-input.json> --batch <batch.json>
 *     Drive-time expected-additions check (the second extension):
 *     for each expected-additions entry, parse the driver note
 *     ("<item>: <slug> <before> -> <after> (...)"), read the item's
 *     Quality-verified READY report (named as readyReport in the
 *     batch file) and require its (before -> after) pair for the
 *     slug to match the driver's. A report listed after the
 *     readyReport that states a different pair for the same slug
 *     is a conflict and refuses; reports listed before it are
 *     superseded by it (their differing counts are noted, not
 *     fatal — that is the fix round superseding the build round).
 *
 * Batch file shape (JSON):
 *   {
 *     "batch": "loops-batch",
 *     "tree": "/path/to/repo-copy",       // optional, --tree wins
 *     "liveRoot": "/path/to/live",        // optional, --live wins
 *     "items": [
 *       { "key": "defect-25",
 *         "files": ["apps/agentts/src/cli.ts", ...],   // repo-relative
 *         "reports": ["defect25-build-report.md", "defect25-fix-round-report.md"],
 *         "readyReport": "defect25-fix-round-report.md" }
 *     ]
 *   }
 * Per-item file lists come from each item's Quality-verified READY
 * build report — that report is the authority for what the item
 * changed (the merge input carries only the union, the land queue
 * carries no file lists, the rebase manifest carries hashes only).
 * Report paths are resolved relative to the batch file's directory.
 *
 * Exit codes: 0 pass / nothing to run; 1 refuse or a section failed.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";

// ---------------------------------------------------------------- paths

/** Repo root: the script lives at apps/agentts/scripts/preflight.ts. */
function defaultTree(): string {
  return path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..", "..");
}
function appsDir(tree: string): string {
  return path.join(tree, "apps", "agentts");
}
function normRel(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "");
}
/** Normalize a batch item key / driver-note label for comparison. */
function normKey(k: string): string {
  return k.toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------- args

function flag(args: string[], name: string): string | null {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
}
function has(args: string[], name: string): boolean {
  return args.includes(name);
}

// ---------------------------------------------------------------- inventory

interface InventorySection {
  slug: string;
  file?: string;
  tier: number;
  estSeconds?: number;
  label?: string;
  area?: string;
  alwaysRun?: boolean;
}
function loadInventory(tree: string): InventorySection[] {
  const inv = JSON.parse(fs.readFileSync(path.join(appsDir(tree), "suite-inventory.json"), "utf8"));
  return inv.sections as InventorySection[];
}

// ---------------------------------------------------------------- repo index

// Derived/junk names the scanner must never index. `.agentts-copy-manifest.json`
// is the copy manifest: it exists at a copy root but never in live, so
// indexing it makes a map generated in a copy differ from a re-scan in live
// (bra159's `unresolved` entry, batch-41 preflight §A). This is the same
// exclusion set the canonical record-copy-manifest.sh uses (it is the only
// copy-only file: a full-tree copy-vs-live diff shows nothing else).
// hashTree below special-cases the manifest at the root for the same reason.
const PRUNE = new Set(["node_modules", ".agentts-state", ".agentts-scratch", ".git", ".agentts-copy-manifest.json"]);
// Gitignored runtime/build dirs (see .gitignore; zero tracked files
// under any of them) must never be indexed either: they exist in a
// tree that has run the suite but not in a clean checkout, so
// indexing them makes the map depend on run history. Concretely,
// test-runs artifacts sharing a basename with a scratch path flip
// that path from `scratch` to `unresolved` (host's trap-types
// journal/blob and ref's core-only blob, both WORKDIR scratch) —
// a map generated in a dirty tree then fails the §A byte-match in
// a clean tree, and vice versa. Pruning by repo-relative path, not
// by name, so a tracked dir that happens to share the name
// elsewhere is still indexed.
const PRUNE_PATHS = new Set([
  "packages/durablets/test-runs",
  "packages/durablets/out",
  "packages/durablets/vendor",
]);
interface RepoIndex {
  files: Set<string>; // repo-relative posix paths
  byBasename: Map<string, string[]>;
}
function buildRepoIndex(tree: string): RepoIndex {
  const files = new Set<string>();
  const byBasename = new Map<string, string[]>();
  const walk = (dir: string, rel: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (PRUNE.has(e.name) || PRUNE_PATHS.has(r)) continue;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else if (e.isFile()) {
        files.add(r);
        const list = byBasename.get(e.name) ?? [];
        list.push(r);
        byBasename.set(e.name, list);
      }
    }
  };
  walk(tree, "");
  return { files, byBasename };
}

// ---------------------------------------------------------------- run.sh calls

interface RunShCall {
  slug: string;
  tier: number;
  command: string;
}
/** Parse run.sh's `section <slug> <tier> "<label>" \` calls and the
 * command lines that follow them (shell continuations). */
function parseRunShCalls(tree: string): Map<string, RunShCall> {
  const lines = fs.readFileSync(path.join(appsDir(tree), "run.sh"), "utf8").split("\n");
  const calls = new Map<string, RunShCall>();
  for (let i = 0; i < lines.length; i++) {
    const m = /^section\s+(\S+)\s+(\d+)\s+"/.exec(lines[i]);
    if (!m) continue;
    const slug = m[1];
    const tier = Number(m[2]);
    const cmdLines: string[] = [];
    let j = i;
    // The section line ends with `\`; the command follows until a
    // line that does not end with `\`.
    while (j < lines.length && lines[j].trimEnd().endsWith("\\")) {
      j++;
      if (j < lines.length) cmdLines.push(lines[j].replace(/\\$/, ""));
    }
    calls.set(slug, { slug, tier, command: cmdLines.join(" ") });
    i = j;
  }
  return calls;
}

const CALL_PREFIX: Record<string, string> = {
  "$HOSTSRC": "apps/agentts",
  "$MOCKSRC": "apps/agentts/plugins/mock",
  "$CORE": "packages/durablets",
  "$SCRIPT_DIR": "apps/agentts",
};
/** Resolve a `$PREFIX/path` token from a run.sh call to a repo-relative
 * path, or null when the token is not a repo path. */
function resolveCallToken(tok: string): string | null {
  for (const [prefix, base] of Object.entries(CALL_PREFIX)) {
    if (tok === prefix) return base;
    if (tok.startsWith(prefix + "/")) return normRel(base + tok.slice(prefix.length));
  }
  if (tok.startsWith("/")) return null;
  return null;
}
/** The first .ts file named in a run.sh section command (the test
 * file, or the program the section runs). A directory argument is
 * expanded to the files under it ONLY when it follows a
 * `--layering` flag: the layering lint genuinely reads every .ts
 * file under its directories. Any other directory token — a
 * positional root argument (`"$HOSTSRC"` for the checker) or an
 * env assignment (`AGENTTS_CORE_DIR="$CORE"` for bra88) — is NOT a
 * wholesale read: the section reads specific files under it, and
 * those are caught by scanning the test file itself. Expanding
 * those would make the checker "read" all 494 .ts files under
 * apps/agentts and bra88 all 88 under packages/durablets. */
function callSiteFiles(call: RunShCall, index: RepoIndex): { testFile: string | null; dirReads: string[] } {
  // The command's tokens, quote-aware: unquoted words (check,
  // --layering) are tokens too, so a directory arg can be tested
  // against the flag that precedes it.
  const tokens: string[] = [];
  for (const m of call.command.matchAll(/"([^"]*)"|(\S+)/g)) tokens.push(m[1] ?? m[2]);
  let testFile: string | null = null;
  const dirReads: string[] = [];
  // Once --layering appears, every following directory token is a
  // directory the lint reads; the flag clears at the first token
  // that is not a --layering directory (the list is contiguous).
  let inLayering = false;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === "--layering") { inLayering = true; continue; }
    const rel = resolveCallToken(tok);
    if (!rel) { inLayering = false; continue; }
    if (testFile === null && rel.endsWith(".ts") && index.files.has(rel)) {
      testFile = rel;
      continue;
    }
    if (index.files.has(rel)) { inLayering = false; continue; } // a file arg, not the program
    // A directory arg after --layering: the lint reads every .ts
    // file under it.
    if (!inLayering) continue;
    const prefix = rel + "/";
    for (const f of index.files) {
      if (f.startsWith(prefix) && f.endsWith(".ts")) dirReads.push(f);
    }
  }
  return { testFile, dirReads };
}

/** Find the balanced-paren argument text of a call starting at `at`. */
function callArgs(src: string, at: number): string | null {
  const open = src.indexOf("(", at);
  if (open < 0) return null;
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (quote) { if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'" || ch === "`") { quote = ch; continue; }
    if (ch === "(") depth++;
    if (ch === ")") {
      depth--;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  return null;
}
function splitTopLevel(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  let quote: string | null = null;
  for (const ch of s) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") { quote = ch; cur += ch; continue; }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    if (ch === ")" || ch === "]" || ch === "}") depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

// The scanner is a faithful port of the v2 prototype's rules:
// a "read" is a read-call argument (readFileSync/readFile/Bun.file/
// existsSync/statSync) that resolves to a repo file, or a path in a
// spawn argv that resolves to a repo script (the spawned script is
// executed => read). String literals in a const table are NOT reads.
// Transitive closure follows spawned scripts' read calls only
// (depth <= 4). Imports are code dependencies, covered by the area
// mechanism, and are excluded. A path that resolves to a directory
// is NOT expanded here — a read call on a directory is a
// stat/existence check, not a content read of every file under it.
// (Directory expansion applies only to the run.sh call-site
// directory args, e.g. the layering lint's --layering dirs, in
// callSiteFiles above.)

const READ_RE = /(?:fs\.|[^.\w]|^)(readFileSync|readFile|existsSync|statSync)\s*\(/g;
const BUN_FILE_RE = /Bun\.file\s*\(/g;
const SPAWN_RE = /(spawnSync|spawn|execFileSync|execSync)\s*\(/g;
const CONST_RE = /const\s+([A-Za-z_$][\w$]*)\s*=\s*(path\.join\([^;]*?\)|["'][^"']*["']|`[^`$]*`)\s*;/g;

/** Resolve a path string to a repo file, or null. The candidate
 * order is the prototype's: a repo-relative path as-is; a path
 * under tests|scripts|src|workflows|bench|plugins as
 * apps/agentts/<path>; a bare well-known name (suite-inventory.json,
 * package.json, bun.lock, tsconfig.json, run.sh) as
 * apps/agentts/<name>; otherwise relative to the scanned file's
 * directory. Only existing FILES resolve — never directories. */
function resolveCandidate(s: string, fromDirRepoRel: string, index: RepoIndex): string | null {
  const cands: string[] = [];
  if (s.startsWith("apps/agentts/") || s.startsWith("packages/")) cands.push(s);
  if (/^(tests|scripts|src|workflows|bench|plugins)\//.test(s)) cands.push("apps/agentts/" + s);
  // A src/tests/test-runs/plugin path that does not exist under
  // apps/agentts may be a core-dir path: the C host and the
  // durablets tests live under packages/durablets/ (bra103/bra132/
  // bra134/bra214/ref read "src/durablets.c" from the core dir —
  // the prototype left those unresolved; the apps candidate above
  // still wins first when both exist).
  if (/^(src|tests|test-runs|plugin)\//.test(s)) cands.push("packages/durablets/" + s);
  if (["suite-inventory.json", "package.json", "bun.lock", "tsconfig.json", "run.sh", "section-reads.json"].includes(s))
    cands.push("apps/agentts/" + s);
  // Bare names that live at the repo root, not under apps/agentts.
  if (["CHANGELOG.md", ".agentts-copy-manifest.json"].includes(s)) cands.push(s);
  cands.push(path.posix.normalize(path.posix.join(fromDirRepoRel, s)));
  for (const c of cands) {
    const norm = c.replace(/^\.\//, "");
    if (index.files.has(norm)) return norm;
  }
  return null;
}

/** Resolve an expression fragment to path segments:
 * - "literal" -> [literal]
 * - `literal` template without ${} -> [literal]
 * - path.join(<root ident>, "a", "b") -> ["a", "b"] when the root
 *   ident is unknown (it names the tree root or a scratch dir, and
 *   the literal segments are what the candidate rules resolve) —
 *   but when the root ident IS a const already collected (e.g.
 *   TESTS = path.join(ROOT, "tests", "workflows")), its segments
 *   are prepended, so path.join(TESTS, "workflow-clock.ts")
 *   resolves to tests/workflows/workflow-clock.ts. Without that,
 *   the checker's wf/badWf and the host/mock workflow-clock reads
 *   stay unresolved even though they are direct repo reads. */
function exprSegments(expr: string, consts?: Map<string, string[]>): string[] | null {
  const t = expr.trim();
  const lit = t.match(/^["']([^"']*)["']$/);
  if (lit) return [lit[1]];
  const tmpl = t.match(/^`([^`$]*)`$/);
  if (tmpl) return [tmpl[1]];
  const join = t.match(/^path\.join\(\s*([^,]+?)\s*((?:,\s*["'][^"']*["']\s*)+)\)$/);
  if (join) {
    const segs = [...join[2].matchAll(/["']([^"']*)["']/g)].map((x) => x[1]);
    const first = join[1].trim();
    // A literal first segment stays; a bare identifier that names
    // a collected const prepends that const's segments; any other
    // first argument (a call, an unknown identifier) is dropped —
    // it names the tree root or a scratch dir.
    const firstLit = first.match(/^["']([^"']*)["']$/);
    if (firstLit) return [firstLit[1], ...segs];
    const root = /^[A-Za-z_$][\w$]*$/.test(first) ? consts?.get(first) : undefined;
    return root ? [...root, ...segs] : segs;
  }
  return null;
}

/** Classify an arg that resolved to no repo file: a repo file the
 * scanner could not resolve (its basename exists in the repo) goes
 * to `unresolved` — a coverage gap a human should confirm; a
 * state/scratch path (no such basename) goes to `scratch`. */
function classifyUnresolved(desc: string, index: RepoIndex, acc: ScanAccum): void {
  // A path through node_modules names installed deps (linked or
  // installed into a scratch copy), never a repo file: PRUNE keeps
  // node_modules out of the index, but its basename (package.json)
  // exists in the repo, so without this guard bra143's linked-deps
  // probe flips to `unresolved` and the map depends on whether the
  // generating tree had run bra143's link step.
  if (/(^|[\s/="'])node_modules\//.test(desc)) { acc.scratch.push(desc); return; }
  // The basename candidate is the last filename-like token in the
  // description; if it names a file that exists in the repo, the
  // scanner could not prove the read hits it — a coverage gap.
  const tokens = desc.match(/[\w.-]+\.[A-Za-z0-9]+/g) ?? [];
  const base = tokens.length ? tokens[tokens.length - 1] : "";
  if (base && index.byBasename.has(base)) acc.unresolved.push(desc);
  else acc.scratch.push(desc);
}

function scanOneFile(
  rel: string,
  tree: string,
  index: RepoIndex,
  acc: ScanAccum,
  queue: string[],
  visited: Set<string>,
): void {
  const abs = path.join(tree, rel);
  let src: string;
  try {
    src = fs.readFileSync(abs, "utf8");
  } catch {
    return;
  }
  const fromDir = path.posix.dirname(rel);
  // One-hop consts: name -> path segments. Collected in file
  // order, so a const built on an earlier const (wf on TESTS)
  // resolves with the earlier const's segments.
  const consts = new Map<string, string[]>();
  for (const m of src.matchAll(CONST_RE)) {
    const segs = exprSegments(m[2], consts);
    if (segs) consts.set(m[1], segs);
  }
  const resolveArg = (arg: string): string | null => {
    const a = arg.trim();
    const segs = exprSegments(a, consts);
    if (segs) {
      const joined = segs.join("/");
      const r = resolveCandidate(joined, fromDir, index);
      if (r) return r;
      classifyUnresolved(`unresolved path segments: ${joined}`, index, acc);
      return null;
    }
    const ident = a.match(/^([A-Za-z_$][\w$]*)$/);
    if (ident && consts.has(ident[1])) {
      const joined = consts.get(ident[1])!.join("/");
      const r = resolveCandidate(joined, fromDir, index);
      if (r) return r;
      classifyUnresolved(`unresolved const path: ${ident[1]} = ${joined}`, index, acc);
      return null;
    }
    if (ident) { classifyUnresolved(`dynamic read arg: ${a}`, index, acc); return null; }
    classifyUnresolved(`unresolved read arg: ${a.slice(0, 80)}`, index, acc);
    return null;
  };
  // Content reads: readFileSync/readFile/existsSync/statSync (+ Bun.file).
  // Read and spawn calls can span lines, so the first argument is
  // extracted by balanced-paren counting from the call's `(`.
  const scanReadCalls = (re: RegExp): void => {
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) {
      const args = callArgs(src, m.index + m[0].length - 1);
      if (args === null) continue;
      const first = splitTopLevel(args)[0];
      if (first === undefined) continue;
      const r = resolveArg(first);
      if (r) acc.reads.add(r);
    }
  };
  scanReadCalls(READ_RE);
  scanReadCalls(BUN_FILE_RE);
  // Spawned scripts: every path-like arg of a spawn call that
  // resolves to a repo script is an executed script — its reads
  // are this section's reads (the transitive case: bra176 spawns
  // scripts/suite-inventory.ts check, which reads the inventory).
  // The spawned script itself is a read (executed => read).
  let sm: RegExpExecArray | null;
  while ((sm = SPAWN_RE.exec(src)) !== null) {
    const chunk = callArgs(src, sm.index + sm[0].length - 1);
    if (chunk === null) continue;
    const addSpawn = (r: string): void => {
      acc.reads.add(r);
      if (!visited.has(r)) { visited.add(r); queue.push(r); }
    };
    for (const q of chunk.matchAll(/"([^"'\n]{1,200})"|'([^"'\n]{1,200})'/g)) {
      const s = q[1] ?? q[2];
      if (/^(https?:|mailto:)/.test(s) || s.includes("*") || s.includes("$") || s.includes(" ")) continue;
      const r = resolveCandidate(s, fromDir, index);
      if (r && (r.endsWith(".ts") || r.endsWith(".sh") || r.endsWith(".js"))) addSpawn(r);
    }
    for (const j of chunk.matchAll(/path\.join\(\s*([^,]+?)\s*((?:,\s*["'][^"']*["']\s*)+)\)/g)) {
      const parts = [...j[2].matchAll(/["']([^"']*)["']/g)].map((x) => x[1]);
      const first = j[1].trim();
      const firstLit = first.match(/^["']([^"']*)["']$/);
      const root = !firstLit && /^[A-Za-z_$][\w$]*$/.test(first) ? consts.get(first) : undefined;
      const joined = firstLit ? [firstLit[1], ...parts].join("/") : root ? [...root, ...parts].join("/") : parts.join("/");
      const r = resolveCandidate(joined, fromDir, index);
      if (r && (r.endsWith(".ts") || r.endsWith(".sh"))) addSpawn(r);
    }
    // A bare identifier in the spawn args that names a collected
    // const (e.g. SCRIPT = path.join(ROOT, "scripts",
    // "preflight.ts")) resolves through that const's segments.
    for (const id of chunk.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) {
      const segs = consts.get(id[1]);
      if (!segs) continue;
      const r = resolveCandidate(segs.join("/"), fromDir, index);
      if (r && (r.endsWith(".ts") || r.endsWith(".sh"))) addSpawn(r);
    }
  }
}

export interface ReadsMap {
  version: 1;
  generatedBy: string;
  sections: Record<string, string[]>;
  unresolved: Record<string, string[]>;
  scratch: Record<string, string[]>;
}
function scanReads(tree: string): ReadsMap {
  const index = buildRepoIndex(tree);
  const inventory = loadInventory(tree);
  const calls = parseRunShCalls(tree);
  const sections: Record<string, string[]> = {};
  const unresolved: Record<string, string[]> = {};
  const scratch: Record<string, string[]> = {};
  for (const sec of [...inventory].sort((a, b) => a.slug.localeCompare(b.slug))) {
    const acc: ScanAccum = { reads: new Set(), unresolved: [], scratch: [] };
    let entry: string | null = null;
    if (sec.file) {
      const cand = normRel(path.posix.join("apps/agentts", sec.file));
      entry = index.files.has(cand) ? cand : null;
    }
    let dirReads: string[] = [];
    if (!entry) {
      const call = calls.get(sec.slug);
      if (call) {
        const cs = callSiteFiles(call, index);
        entry = cs.testFile;
        dirReads = cs.dirReads;
      }
    }
    if (!entry) {
      acc.unresolved.push("no test file: the inventory has no file field and the run.sh call names no .ts file");
      sections[sec.slug] = [];
      unresolved[sec.slug] = [...new Set(acc.unresolved)].sort();
      if (acc.scratch.length) scratch[sec.slug] = [...new Set(acc.scratch)].sort();
      continue;
    }
    for (const d of dirReads) acc.reads.add(d);
    const queue = [entry];
    const visited = new Set<string>([entry]);
    let depth = 0;
    while (queue.length && depth <= 4) {
      const batch = queue.splice(0, queue.length);
      for (const f of batch) scanOneFile(f, tree, index, acc, queue, visited);
      depth++;
    }
    // The section's own test file is itself read (it is the section).
    acc.reads.add(entry);
    sections[sec.slug] = [...acc.reads].sort();
    if (acc.unresolved.length) unresolved[sec.slug] = [...new Set(acc.unresolved)].sort();
    if (acc.scratch.length) scratch[sec.slug] = [...new Set(acc.scratch)].sort();
  }
  return {
    version: 1,
    generatedBy: "bun scripts/preflight.ts scan-reads",
    sections,
    unresolved,
    scratch,
  };
}
function loadReadsMap(tree: string, override?: string | null): ReadsMap {
  const p = override ?? path.join(appsDir(tree), "section-reads.json");
  return JSON.parse(fs.readFileSync(p, "utf8")) as ReadsMap;
}

// ---------------------------------------------------------------- batch

interface BatchItem {
  key: string;
  files: string[];
  reports?: string[];
  readyReport?: string;
}
interface Batch {
  batch: string;
  tree?: string;
  liveRoot?: string;
  items: BatchItem[];
}
function loadBatch(batchPath: string): { batch: Batch; dir: string } {
  const abs = path.resolve(batchPath);
  const batch = JSON.parse(fs.readFileSync(abs, "utf8")) as Batch;
  return { batch, dir: path.dirname(abs) };
}

interface Overlap {
  sharedFiles: string[];
  readersByFile: Record<string, string[]>;
  tier1Readers: string[];
  tier2Readers: string[];
}
function computeOverlap(batch: Batch, map: ReadsMap, inventory: InventorySection[]): Overlap {
  const tierOf = new Map(inventory.map((s) => [s.slug, s.tier]));
  const count = new Map<string, number>();
  const byFile = new Map<string, Set<string>>();
  for (const item of batch.items) {
    for (const f of new Set(item.files.map(normRel))) {
      count.set(f, (count.get(f) ?? 0) + 1);
      if (!byFile.has(f)) byFile.set(f, new Set());
      byFile.get(f)!.add(item.key);
    }
  }
  const sharedFiles = [...count.entries()].filter(([, n]) => n >= 2).map(([f]) => f).sort();
  const readersByFile: Record<string, string[]> = {};
  const t1 = new Set<string>();
  const t2 = new Set<string>();
  for (const f of sharedFiles) {
    const readers: string[] = [];
    for (const [slug, reads] of Object.entries(map.sections)) {
      if (reads.includes(f)) readers.push(slug);
    }
    readers.sort();
    readersByFile[f] = readers;
    for (const r of readers) {
      if (tierOf.get(r) === 1) t1.add(r);
      else if (tierOf.get(r) === 2) t2.add(r);
    }
  }
  return {
    sharedFiles,
    readersByFile,
    tier1Readers: [...t1].sort(),
    tier2Readers: [...t2].sort(),
  };
}

// ---------------------------------------------------------------- sha256

function sha256File(p: string): string {
  return createHash("sha256").update(fs.readFileSync(p)).digest("hex");
}
function hashTree(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string, rel: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (PRUNE.has(e.name)) continue;
      if (rel === "" && e.name === ".agentts-copy-manifest.json") continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else if (e.isFile()) out.set(r, sha256File(path.join(dir, e.name)));
    }
  };
  walk(root, "");
  return out;
}

// ---------------------------------------------------------------- commands

function cmdScanReads(args: string[]): number {
  const tree = flag(args, "--tree") ?? defaultTree();
  const map = scanReads(tree);
  const out = flag(args, "--out") ?? path.join(appsDir(tree), "section-reads.json");
  fs.writeFileSync(out, JSON.stringify(map, null, 2) + "\n");
  const per = Object.values(map.sections).map((r) => r.length).sort((a, b) => a - b);
  const mapped = Object.values(map.sections).filter((r) => r.length > 0).length;
  console.log(`scan-reads: ${Object.keys(map.sections).length} sections, ${mapped} with reads; reads per section min ${per[0] ?? 0}, median ${per[Math.floor(per.length / 2)] ?? 0}, max ${per[per.length - 1] ?? 0}`);
  console.log(`unresolved (possible repo-file misses): ${Object.values(map.unresolved).flat().length} across ${Object.keys(map.unresolved).length} sections`);
  console.log(`scratch/state paths (not repo files): ${Object.values(map.scratch).flat().length} across ${Object.keys(map.scratch).length} sections`);
  console.log(`wrote ${out}`);
  return 0;
}

/** The reads-map check (BACKLOG heading: "section-reads.json is
 * not regenerated when a section is added, and no check fails when
 * an inventory section has no reads entry"): verify the checked-in
 * map against a fresh re-scan of the tree. Every inventory section
 * must have a reads entry in the map, and every section's reads
 * must match the re-scan. Refuses (exit 1) naming the missing or
 * stale sections, with the regeneration command — so a section
 * added without regenerating the map fails this check instead of
 * failing the preflight section at merge time. The unresolved /
 * scratch buckets are not compared here: they are scanner
 * diagnostics, and the preflight section's §A byte-match is the
 * strict check that catches any map staleness (a check that passes
 * here and fails byte-match is a scanner-rule change, not a stale
 * map). A missing or unparsable checked-in map is a clean refusal,
 * not a crash. */
function cmdCheck(args: string[]): number {
  const tree = flag(args, "--tree") ?? defaultTree();
  const inventory = loadInventory(tree);
  let map: ReadsMap;
  try {
    map = loadReadsMap(tree);
  } catch {
    console.log("READS-MAP CHECK FAILED:");
    console.log("  - the checked-in section-reads.json is missing or does not parse");
    console.log("regenerate the map with: bun scripts/preflight.ts scan-reads");
    return 1;
  }
  const fresh = scanReads(tree);
  const failures: string[] = [];
  if (map.version !== 1) {
    failures.push(`checked-in map version is ${map.version}, expected 1`);
  }
  const invSlugs = inventory.map((s) => s.slug).sort();
  const mapSlugs = Object.keys(map.sections).sort();
  const missing = invSlugs.filter((s) => !mapSlugs.includes(s));
  const extra = mapSlugs.filter((s) => !invSlugs.includes(s));
  if (missing.length) {
    failures.push(`inventory sections with no reads entry in the checked-in map: ${missing.join(", ")}`);
  }
  if (extra.length) {
    failures.push(`map sections not in the inventory: ${extra.join(", ")}`);
  }
  const stale: string[] = [];
  for (const slug of invSlugs) {
    if (!mapSlugs.includes(slug)) continue;
    if (JSON.stringify(map.sections[slug]) !== JSON.stringify(fresh.sections[slug])) stale.push(slug);
  }
  if (stale.length) {
    failures.push(`sections whose reads differ from a fresh re-scan (the map is stale): ${stale.join(", ")}`);
  }
  if (failures.length) {
    console.log("READS-MAP CHECK FAILED:");
    for (const f of failures) console.log(`  - ${f}`);
    console.log("regenerate the map with: bun scripts/preflight.ts scan-reads");
    return 1;
  }
  console.log(`reads-map check passed — ${invSlugs.length} inventory sections, all with reads entries; the checked-in map matches a fresh re-scan`);
  return 0;
}

function cmdOverlap(args: string[]): number {
  const batchPath = flag(args, "--batch");
  if (!batchPath) { console.error("overlap: --batch <batch.json> is required"); return 1; }
  const { batch } = loadBatch(batchPath);
  const tree = flag(args, "--tree") ?? batch.tree ?? defaultTree();
  const map = loadReadsMap(tree, flag(args, "--reads"));
  const inventory = loadInventory(tree);
  const ov = computeOverlap(batch, map, inventory);
  if (has(args, "--json")) {
    console.log(JSON.stringify({ batch: batch.batch, ...ov }, null, 2));
    return 0;
  }
  console.log(`pre-flight overlap for batch ${batch.batch}:`);
  console.log(`  shared files (${ov.sharedFiles.length}):`);
  for (const f of ov.sharedFiles) {
    console.log(`    ${f} — read by: ${ov.readersByFile[f].join(", ") || "(no section reads it)"}`);
  }
  console.log(`  tier-1 reader sections (${ov.tier1Readers.length}): ${ov.tier1Readers.join(", ") || "(none)"}`);
  console.log(`  tier-2 reader sections (${ov.tier2Readers.length}, informational — not run by the pre-flight): ${ov.tier2Readers.join(", ") || "(none)"}`);
  return 0;
}

function cmdRun(args: string[]): number {
  const batchPath = flag(args, "--batch");
  if (!batchPath) { console.error("run: --batch <batch.json> is required"); return 1; }
  const { batch } = loadBatch(batchPath);
  const tree = flag(args, "--tree") ?? batch.tree ?? defaultTree();
  const map = loadReadsMap(tree, flag(args, "--reads"));
  const inventory = loadInventory(tree);
  const ov = computeOverlap(batch, map, inventory);
  if (ov.tier1Readers.length === 0) {
    console.log("empty overlap set, 0 sections run, pass");
    return 0;
  }
  console.log(`pre-flight for batch ${batch.batch}:`);
  console.log(`  shared files (${ov.sharedFiles.length}): ${ov.sharedFiles.join(", ")}`);
  console.log(`  running ${ov.tier1Readers.length} tier-1 sections: ${ov.tier1Readers.join(", ")}`);
  if (ov.tier2Readers.length) {
    console.log(`  (tier-2 readers, not run: ${ov.tier2Readers.join(", ")})`);
  }
  const home = process.env.HOME ?? "/tmp";
  const resumeDir = flag(args, "--resume-dir") ?? fs.mkdtempSync(path.join(home, "tmp", "preflight-run-"));
  const runSh = path.join(appsDir(tree), "run.sh");
  const env = {
    ...process.env,
    TMPDIR: process.env.TMPDIR ?? path.join(home, "tmp"),
    AGENTTS_WORKER_SERVER: "http://127.0.0.1:9",
    DQUICKTS: process.env.DQUICKTS ?? path.join(home, "workspace", "dquickts-build-minimal"),
  };
  console.log(`  resume dir: ${resumeDir}`);
  const r = spawnSync("bash", [runSh, "--bash", "--only", ov.tier1Readers.join(","), "--resume-dir", resumeDir], {
    cwd: appsDir(tree),
    env,
    stdio: "inherit",
  });
  const rc = r.status ?? 1;
  const v = computeVerdict(resumeDir, ov, map, batch, rc);
  if (v.pass) {
    console.log(`PRE-FLIGHT PASS — ${v.ranCount} sections, ${v.okTotal} OK`);
    return 0;
  }
  console.log(`PRE-FLIGHT FAIL — section ${v.failing} failed (run.sh rc ${rc})`);
  console.log(`  failing section reads these overlap files: ${v.failingOverlap.join(", ") || "(none of the overlap files — the failure is not an interaction failure)"}`);
  console.log(`  overlapping items that modify them: ${[...v.owners].join(", ") || "(none)"} — the failure goes to those items' builders, not to Landing`);
  console.log(`  section log: ${v.logPath}`);
  console.log(`  resume dir: ${resumeDir}`);
  return 1;
}

/** Verdict for a pre-flight run, read from the resume dir's journal + logs.
 *  A section that CRASHES with an uncaught exception (bra176's `throw` in the
 *  pre-fix drill) leaves a log but NO journal row and NO .done marker — the
 *  journal-only rule would name no section at all. So a failed run with no
 *  failed journal row is attributed to the run section whose log exists but
 *  whose journal row and marker are both absent (the one the fail-fast loop
 *  was on when it stopped; if several, the latest-written log). Exported so
 *  the tier-1 section can unit-test it on a synthetic resume dir. */
export function computeVerdict(resumeDir: string, ov: Overlap, map: ReadsMap, batch: Batch, rc: number): {
  pass: boolean; failing: string; failingOverlap: string[]; owners: Set<string>;
  okTotal: number; ranCount: number; logPath: string;
} {
  type Row = { event?: string; section?: string; ok?: number; rc?: number };
  let rows: Row[] = [];
  try {
    rows = fs.readFileSync(path.join(resumeDir, "progress.jsonl"), "utf8")
      .split("\n").filter(Boolean).map((l) => JSON.parse(l) as Row);
  } catch { /* no journal — the run never started */ }
  const sectionRows = rows.filter((x) => x.event === "section");
  const failed = sectionRows.filter((x) => x.rc !== 0);
  const okTotal = sectionRows.reduce((n, x) => n + (x.ok ?? 0), 0);
  const pass = rc === 0 && failed.length === 0;
  let failing = "";
  if (failed.length > 0) {
    failing = failed[0]?.section ?? "";
  } else if (!pass) {
    // No failed journal row: find the section whose log exists but whose
    // journal row and .done marker are both absent — the crashed section.
    const done = new Set<string>();
    try { for (const f of fs.readdirSync(path.join(resumeDir, ".done"))) done.add(f); } catch { /* no markers yet */ }
    const haveRow = new Set(sectionRows.map((x) => x.section));
    const crashed: { slug: string; mtime: number }[] = [];
    for (const slug of ov.tier1Readers) {
      if (haveRow.has(slug) || done.has(slug)) continue;
      const logPath = path.join(resumeDir, "logs", slug + ".log");
      try {
        const st = fs.statSync(logPath);
        crashed.push({ slug, mtime: st.mtimeMs });
      } catch { /* no log — the section never started */ }
    }
    if (crashed.length > 0) {
      crashed.sort((a, b) => b.mtime - a.mtime);
      failing = crashed[0]!.slug;
    }
  }
  if (pass) {
    return { pass: true, failing: "", failingOverlap: [], owners: new Set(), okTotal, ranCount: sectionRows.length, logPath: "" };
  }
  if (!failing) failing = "(no section row — run.sh failed before the first section)";
  const failingReads = map.sections[failing] ?? [];
  const failingOverlap = ov.sharedFiles.filter((f) => failingReads.includes(f));
  const owners = new Set<string>();
  for (const f of failingOverlap) {
    for (const item of batch.items) {
      if (item.files.map(normRel).includes(f)) owners.add(item.key);
    }
  }
  return { pass: false, failing, failingOverlap, owners, okTotal, ranCount: sectionRows.length, logPath: path.join(resumeDir, "logs", failing + ".log") };
}

function cmdDiff(args: string[]): number {
  const tree = flag(args, "--tree");
  const live = flag(args, "--live");
  const batchPath = flag(args, "--batch");
  if (!tree || !live) { console.error("diff: --tree <copy> --live <live> are required"); return 1; }
  let claimed = new Set<string>();
  if (batchPath) {
    const { batch } = loadBatch(batchPath);
    claimed = new Set(batch.items.flatMap((i) => i.files.map(normRel)));
  }
  const treeHashes = hashTree(tree);
  const liveHashes = hashTree(live);
  const drift: string[] = [];
  const all = new Set([...treeHashes.keys(), ...liveHashes.keys()]);
  for (const f of [...all].sort()) {
    if (claimed.has(f)) continue;
    const t = treeHashes.get(f);
    const l = liveHashes.get(f);
    if (t !== undefined && l === undefined) drift.push(`${f} — in the tree, not in live (an unclaimed new file, or a file live deleted after copy time)`);
    else if (t === undefined && l !== undefined) drift.push(`${f} — in live, not in the tree (live added it after copy time, or the copy deleted it unclaimed)`);
    else if (t !== l) drift.push(`${f} — content differs (live moved under the copy)`);
  }
  // A claimed file byte-identical tree vs live is a warning, not
  // drift: the merge workflow's classification is authoritative.
  for (const f of [...claimed].sort()) {
    if (treeHashes.has(f) && liveHashes.has(f) && treeHashes.get(f) === liveHashes.get(f)) {
      console.log(`  note: claimed file ${f} is byte-identical tree vs live (the merge classifies it)`);
    }
  }
  let baselineBad = false;
  const driverInput = flag(args, "--driver-input");
  if (driverInput) {
    const input = JSON.parse(fs.readFileSync(driverInput, "utf8"));
    const rec = JSON.parse(fs.readFileSync(path.join(live, "apps", "agentts", "bench", "tier1-section-baselines.json"), "utf8"));
    const liveSections = Object.keys(rec.sections).length;
    const liveOk = Object.values(rec.sections as Record<string, { ok: number }>).reduce((n, s) => n + s.ok, 0);
    const d = input.baseline as { sections: number; ok: number } | undefined;
    if (!d) {
      console.log("  baseline check FAILED — the driver input carries no baseline");
      baselineBad = true;
    } else if (d.sections !== liveSections || d.ok !== liveOk) {
      console.log(`  baseline check FAILED — driver input baseline ${d.sections} sections / ${d.ok} OK, live record ${liveSections} sections / ${liveOk} OK (a landing moved live since the input was built)`);
      baselineBad = true;
    } else {
      console.log(`  baseline check passed — driver input baseline matches the live record (${liveSections} sections / ${liveOk} OK)`);
    }
  }
  if (drift.length || baselineBad) {
    if (drift.length) {
      console.log(`DRIFT DETECTED — ${drift.length} file(s) differ between the tree and live outside the batch's claimed files:`);
      for (const d of drift) console.log(`  ${d}`);
    }
    if (baselineBad) console.log("DRIFT DETECTED — the driver input's baseline no longer matches the live record (see above).");
    console.log("refusing: re-copy the tree (or re-base the batch) before the pre-flight drives");
    return 1;
  }
  console.log(`tree matches live except the batch's ${claimed.size} claimed files — no drift`);
  return 0;
}

/** Extract what a report states for a slug's count, in the forms
 * real READY reports use:
 * - an arrow pair `N -> N` / `N → N` on a line naming the slug
 *   (the defect-25 form: "passes green at base + 8 (71 → 79)");
 * - a table row `| slug | **base** | ... | **fixed** | ...` (the
 *   parallelize-quality form: the first two bold numbers are the
 *   base and the fixed counts);
 * - "ok count unchanged" with an `N OK` on a slug line (the
 *   defect-26 form: "PASS at 147 OK, ok count unchanged" states
 *   the pair (147, 147));
 * - an after-only statement ("passes green at N OK", "PASS at
 *   N OK") on a slug line — the report states the fixed count but
 *   never the base (the parallelize-implementation form: "passes
 *   green at 112 OK" with no 108 anywhere in the report). An
 *   after-only statement verifies the driver's after; the before
 *   is then unverified, not contradicted — the merge's own total
 *   check (baseline + deltas vs the tier-1 result) is what catches
 *   a wrong delta, and refusing on a missing before would block
 *   every batch whose reports state only the after.
 * Returns the distinct full pairs and the distinct after-only
 * values. */
interface SlugCounts { pairs: Array<[number, number]>; afters: number[]; }
function countsForSlug(reportText: string, slug: string): SlugCounts {
  const pairSet = new Set<string>();
  const afterSet = new Set<number>();
  for (const line of reportText.split("\n")) {
    if (!line.includes(slug)) continue;
    for (const m of line.matchAll(/(\d+)\s*(?:→|->)\s*(\d+)/g)) {
      pairSet.add(`${m[1]}->${m[2]}`);
    }
    if (/^\s*\|/.test(line)) {
      const bolds = [...line.matchAll(/\*\*(\d+)\*\*/g)].map((x) => Number(x[1]));
      if (bolds.length >= 2) pairSet.add(`${bolds[0]}->${bolds[1]}`);
    }
    if (/count unchanged/i.test(line)) {
      const n = line.match(/(\d+)\s*OK/)?.[1] ?? line.match(/unchanged at (\d+)/)?.[1];
      if (n) pairSet.add(`${n}->${n}`);
    }
    const at = line.match(/(?:passes green at|PASS at|passes|green at)\s+(\d+)\s*OK/);
    if (at) afterSet.add(Number(at[1]));
  }
  return {
    pairs: [...pairSet].map((s) => {
      const [a, b] = s.split("->").map(Number);
      return [a, b] as [number, number];
    }),
    afters: [...afterSet],
  };
}
/** The (before, after) a report claims for a slug, or null when it
 * states no full pair: an after-only report returns its after with
 * before null. A report stating two different full pairs, or two
 * different afters, is ambiguous (null + the reason). */
function claimForSlug(c: SlugCounts): { before: number | null; after: number } | { ambiguous: string } | null {
  if (c.pairs.length > 1) return { ambiguous: `states more than one count (${c.pairs.map(([a, b]) => `${a} -> ${b}`).join(", ")})` };
  if (c.afters.length > 1) return { ambiguous: `states more than one fixed count (${c.afters.join(", ")})` };
  if (c.pairs.length === 1) {
    const [b, a] = c.pairs[0];
    if (c.afters.length === 1 && c.afters[0] !== a) return { ambiguous: `states the pair ${b} -> ${a} and the fixed count ${c.afters[0]}` };
    return { before: b, after: a };
  }
  if (c.afters.length === 1) return { before: null, after: c.afters[0] };
  return null;
}
function cmdCheckAdditions(args: string[]): number {
  const inputPath = flag(args, "--input");
  const batchPath = flag(args, "--batch");
  if (!inputPath || !batchPath) { console.error("check-additions: --input <merge-input.json> --batch <batch.json> are required"); return 1; }
  const input = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  const { batch, dir: batchDir } = loadBatch(batchPath);
  const entries: Array<{ sections: number; ok: number; note: string }> = [
    ...(input.expectedAdditions ?? []),
    ...(input.expectedSectionAdditions ?? []),
  ];
  const failures: string[] = [];
  const verified: string[] = [];
  for (const entry of entries) {
    const m = /^(.+?):\s*(\S+)\s+(\d+)\s*(?:→|->)\s*(\d+)(.*)$/.exec(entry.note ?? "");
    if (!m) {
      failures.push(`cannot parse expected-additions entry: ${JSON.stringify(entry.note)}`);
      continue;
    }
    const [, label, slug, beforeS, afterS] = m;
    const before = Number(beforeS);
    const after = Number(afterS);
    if (entry.ok !== after - before) {
      failures.push(`driver arithmetic wrong for ${label} ${slug}: note says ${before} -> ${after} (delta ${after - before}) but the entry's ok is ${entry.ok}`);
      continue;
    }
    const item = batch.items.find((i) => normKey(i.key) === normKey(label));
    if (!item) {
      failures.push(`no batch item matches the expected-additions label "${label}" (slug ${slug} ${before} -> ${after})`);
      continue;
    }
    const reports = item.reports ?? [];
    const readyIdx = item.readyReport ? reports.indexOf(item.readyReport) : -1;
    if (readyIdx < 0) {
      failures.push(`item ${item.key}: the batch names no readyReport among its reports — cannot verify ${slug} ${before} -> ${after}`);
      continue;
    }
    const readReport = (p: string): string => {
      const abs = path.isAbsolute(p) ? p : path.join(batchDir, p);
      return fs.readFileSync(abs, "utf8");
    };
    let readyText: string;
    try {
      readyText = readReport(item.readyReport!);
    } catch {
      failures.push(`item ${item.key}: cannot read the ready report ${item.readyReport}`);
      continue;
    }
    const readyClaim = claimForSlug(countsForSlug(readyText, slug));
    if (readyClaim === null) {
      failures.push(`item ${item.key}, section ${slug}: the ready report ${item.readyReport} states no count for ${slug} — cannot verify the driver's ${before} -> ${after}`);
      continue;
    }
    if ("ambiguous" in readyClaim) {
      failures.push(`item ${item.key}, section ${slug}: the ready report ${item.readyReport} ${readyClaim.ambiguous} — ambiguous`);
      continue;
    }
    const rBefore = readyClaim.before;
    const rAfter = readyClaim.after;
    if (rBefore !== null && (rBefore !== before || rAfter !== after)) {
      failures.push(`item ${item.key}, section ${slug}: driver says ${before} -> ${after}, ready report ${item.readyReport} says ${rBefore} -> ${rAfter}`);
      continue;
    }
    if (rBefore === null) {
      if (rAfter !== after) {
        failures.push(`item ${item.key}, section ${slug}: driver says ${before} -> ${after}, ready report ${item.readyReport} states only the fixed count ${rAfter}`);
        continue;
      }
      console.log(`  note: item ${item.key}, section ${slug}: the ready report states only the fixed count ${rAfter} (the before ${before} is unverified — the merge's total check catches a wrong delta)`);
    }
    // Other reports: earlier ones are superseded (noted, not
    // fatal); later ones that state a different count conflict.
    for (let i = 0; i < reports.length; i++) {
      if (i === readyIdx) continue;
      let text: string;
      try { text = readReport(reports[i]); } catch { continue; }
      const claim = claimForSlug(countsForSlug(text, slug));
      if (claim === null) continue;
      if ("ambiguous" in claim) {
        failures.push(`item ${item.key}, section ${slug}: report ${reports[i]} ${claim.ambiguous} — ambiguous`);
        continue;
      }
      const cBefore = claim.before;
      const cAfter = claim.after;
      const differs =
        (rBefore !== null && cBefore !== null && (cBefore !== rBefore || cAfter !== rAfter)) ||
        (rBefore !== null && cBefore === null && cAfter !== rAfter) ||
        (rBefore === null && cBefore !== null && (cBefore !== before || cAfter !== after)) ||
        (rBefore === null && cBefore === null && cAfter !== rAfter);
      if (!differs) continue;
      const said = cBefore !== null ? `${cBefore} -> ${cAfter}` : `fixed ${cAfter}`;
      const readySaid = rBefore !== null ? `${rBefore} -> ${rAfter}` : `fixed ${rAfter}`;
      if (i < readyIdx) {
        console.log(`  note: item ${item.key}, section ${slug}: superseded report ${reports[i]} says ${said} (the ready report ${item.readyReport} governs)`);
      } else {
        failures.push(`item ${item.key}, section ${slug}: report ${reports[i]} (listed after the ready report) says ${said}, the ready report says ${readySaid} — conflicting counts`);
      }
    }
    verified.push(`item ${item.key}, section ${slug}: ${before} -> ${after} (ok +${entry.ok}), ready report ${item.readyReport}`);
  }
  for (const v of verified) console.log(`  verified: ${v}`);
  if (failures.length) {
    console.log("EXPECTED-ADDITIONS CHECK FAILED:");
    for (const f of failures) console.log(`  - ${f}`);
    return 1;
  }
  console.log(`expected-additions check passed — ${verified.length} entr${verified.length === 1 ? "y" : "ies"} verified against the ready reports`);
  return 0;
}

// ---------------------------------------------------------------- main

function usage(): void {
  console.log([
    "usage: bun scripts/preflight.ts <command> [options]",
    "  scan-reads [--tree <dir>] [--out <file>]",
    "  check [--tree <dir>]",
    "  overlap --batch <batch.json> [--tree <dir>] [--reads <map>] [--json]",
    "  run --batch <batch.json> [--tree <dir>] [--reads <map>] [--resume-dir <dir>]",
    "  diff --tree <dir> --live <dir> [--batch <batch.json>] [--driver-input <merge-input.json>]",
    "  check-additions --input <merge-input.json> --batch <batch.json>",
  ].join("\n"));
}

function main(): number {
  const [cmd, ...args] = process.argv.slice(2);
  switch (cmd) {
    case "scan-reads": return cmdScanReads(args);
    case "check": return cmdCheck(args);
    case "overlap": return cmdOverlap(args);
    case "run": return cmdRun(args);
    case "diff": return cmdDiff(args);
    case "check-additions": return cmdCheckAdditions(args);
    default: usage(); return 1;
  }
}
if (import.meta.main) process.exit(main());
