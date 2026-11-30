#!/usr/bin/env bun
/**
 * split-tier1-chunks — the phase-aware chunk split for run.sh's
 * workflow driver (two-phase tier-1).
 *
 * run.sh feeds the tier-1 section list (JSON [{slug, label}] on
 * stdin, inventory order) and this script orders it, splits it into
 * chunk files, and prints "<chunkCount> <sectionCount>
 * <phase1ChunkCount>".
 *
 * Ordering (D2/D3): when --phase1 is given (PHASE1 env, comma slugs),
 * the ordered list is [preflight (if in the set), the Phase 1 slugs
 * in inventory order, the remaining sections in inventory order].
 * Chunks NEVER straddle the phase boundary: a new chunk starts when
 * the phase changes or the chunk reaches CHUNK_SIZE sections. When
 * PHASE1 is empty, the list is used as given (inventory order) and
 * the whole run is Phase 1 (phase1ChunkCount == chunkCount).
 *
 * Validation (D4, the same fail-loud rule as the inventory check):
 * every PHASE1 slug must be a section in the list, and when the list
 * contains `preflight` it must be in PHASE1 (preflight is always
 * first in Phase 1). A violation prints the offending slug to stderr
 * and exits 1 — before any chunk is driven.
 *
 * Resume pin: the ordered Phase 1 list is written to
 * <WF_BASE>/phase1.json (atomic tmp+rename). A re-invocation against
 * the same resume dir whose Phase 1 list differs refuses loudly
 * ("refusing to resume ...") — the chunk files would otherwise be
 * rewritten under the old chunk reports and the resume would
 * misattribute sections. The merge workflow's fingerprint-refusal
 * retry catches the same prefix and falls back to a fresh dir, so
 * the refusal degrades to a fresh run, never a silent mis-resume.
 *
 * Env: WF_BASE (required), CHUNK_SIZE (default 32), PHASE1 (comma
 * slugs, default empty).
 */
import * as fs from "node:fs";
import * as path from "node:path";

const WF_BASE = process.env.WF_BASE ?? "";
const CHUNK_SIZE = Number(process.env.CHUNK_SIZE ?? "32");
const PHASE1_RAW = process.env.PHASE1 ?? "";

if (!WF_BASE) {
  console.error("split-tier1-chunks: WF_BASE is required");
  process.exit(1);
}
if (!Number.isInteger(CHUNK_SIZE) || CHUNK_SIZE < 1) {
  console.error(`split-tier1-chunks: CHUNK_SIZE must be a positive integer (got ${process.env.CHUNK_SIZE ?? ""})`);
  process.exit(1);
}

const raw = await new Response(Bun.stdin.stream()).text();
let sections: Array<{ slug: string; label: string }>;
try {
  sections = JSON.parse(raw) as Array<{ slug: string; label: string }>;
} catch {
  console.error("split-tier1-chunks: stdin is not a JSON section list");
  process.exit(1);
}
if (!Array.isArray(sections)) {
  console.error("split-tier1-chunks: stdin is not a JSON array");
  process.exit(1);
}

const phase1Slugs = PHASE1_RAW.split(",").map((s) => s.trim()).filter(Boolean);
// Dedupe the set (the computation script already dedupes; a duplicate
// here is a caller bug, and the set is what the ordering uses).
const phase1Set = new Set(phase1Slugs);
const inList = new Set(sections.map((s) => s.slug));

// D4 validation: every Phase 1 slug must be a section in the list.
for (const slug of phase1Set) {
  if (!inList.has(slug)) {
    console.error(`split-tier1-chunks: --phase1 slug ${slug} is not a tier-1 section — failing loudly on drift`);
    process.exit(1);
  }
}
// D3(d): preflight is always first in Phase 1.
if (phase1Set.size > 0 && inList.has("preflight") && !phase1Set.has("preflight")) {
  console.error("split-tier1-chunks: --phase1 must include preflight (it is always first in Phase 1)");
  process.exit(1);
}

// Order: [preflight (if in the set), Phase 1 in inventory order,
// Phase 2 in inventory order]. With no PHASE1 the list is used as
// given and the whole run is Phase 1.
let ordered: Array<{ slug: string; label: string }>;
let phase1Ordered: string[];
if (phase1Set.size === 0) {
  ordered = sections;
  phase1Ordered = sections.map((s) => s.slug);
} else {
  const p1: Array<{ slug: string; label: string }> = [];
  const p2: Array<{ slug: string; label: string }> = [];
  for (const s of sections) {
    if (phase1Set.has(s.slug)) p1.push(s);
    else p2.push(s);
  }
  // preflight first within Phase 1 (it is in p1 by the validation
  // above when it is in the list).
  p1.sort((a, b) => (a.slug === "preflight" ? -1 : b.slug === "preflight" ? 1 : 0));
  ordered = [...p1, ...p2];
  phase1Ordered = p1.map((s) => s.slug);
}

// Resume pin: refuse when an earlier invocation against this resume
// dir used a different Phase 1 list.
const pinPath = path.join(WF_BASE, "phase1.json");
const pinJson = JSON.stringify(phase1Ordered);
if (fs.existsSync(pinPath)) {
  let existing = "";
  try {
    existing = JSON.stringify(JSON.parse(fs.readFileSync(pinPath, "utf8")) as unknown);
  } catch {
    existing = "";
  }
  if (existing !== "" && existing !== pinJson) {
    console.error(
      `refusing to resume in ${WF_BASE}: Phase 1 list changed (${existing} -> ${pinJson}) — resuming would mix results from two phase sets; use a fresh resume dir`,
    );
    process.exit(1);
  }
}

fs.mkdirSync(WF_BASE, { recursive: true });
const tmpPin = pinPath + ".tmp." + process.pid;
fs.writeFileSync(tmpPin, pinJson + "\n");
fs.renameSync(tmpPin, pinPath);

const phase1Count = phase1Ordered.length;
let count = 0;
let chunk: Array<{ slug: string; label: string }> = [];
let chunkPhase = 1;
const flush = () => {
  if (chunk.length === 0) return;
  fs.writeFileSync(path.join(WF_BASE, `sections-${count}.json`), JSON.stringify(chunk));
  count++;
  chunk = [];
};
for (let i = 0; i < ordered.length; i++) {
  const phase = i < phase1Count ? 1 : 2;
  if (chunk.length > 0 && (chunk.length >= CHUNK_SIZE || phase !== chunkPhase)) flush();
  if (chunk.length === 0) chunkPhase = phase;
  chunk.push(ordered[i]);
}
flush();
const phase1Chunks = (() => {
  // Chunks never straddle: Phase 1 chunks are the leading chunks
  // whose sections are all within the first phase1Count positions.
  let n = 0;
  let seen = 0;
  for (let i = 0; i < count; i++) {
    const f = JSON.parse(fs.readFileSync(path.join(WF_BASE, `sections-${i}.json`), "utf8")) as Array<{ slug: string }>;
    if (seen + f.length <= phase1Count) {
      n++;
      seen += f.length;
    } else break;
  }
  return n;
})();
console.log(`${count} ${ordered.length} ${phase1Chunks}`);
