#!/usr/bin/env bun
/**
 * M2 checker tests (Linear BRA-29).
 *
 * Units: schema-compatibility matrix, layering on synthetic files,
 * layering self-check over the host tree. Gate-level: the contract
 * fixtures (class / empty / nested-empty), the wiring fixtures
 * (mismatch through any / as-cast / JSON round-trip, plus a passing
 * flow), the layering fixture, and the real workflows (the daily
 * briefing, the JudgeFixLoop workflow, the typed-valid workflow —
 * the checker must pass them: no false positives on real code).
 * The core's tests/type-negatives/ fixtures are folded in: every
 * one must be refused by the full gate (tsc), and the checker
 * itself must not throw on any of them.
 *
 * Run outputs go to a scratch dir (argv: ROOT is the host tree
 * under test, passed by run.sh; defaults to the parent of this
 * file). Exit 0 on PASS, 1 on any mismatch.
 */
import * as ts from "typescript";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import * as crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  checkWorkflowFile,
  checkLayeringFiles,
  checkBunUsage,
  collectCheckerFiles,
  verifySchemaCompatibility,
  runChecker,
  checkerVersion,
  CheckerError,
} from "../src/checker";
import { GATE_COMPILER_OPTIONS, gateProgramRoots } from "../src/gate";
import { GateError } from "../src/gate";
import { ExtractionError } from "../src/extract";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(process.argv[2] ?? path.join(DIR, ".."));
const TESTS = path.join(ROOT, "tests", "workflows");
const WORKDIR = fs.mkdtempSync(path.join(os.tmpdir(), "checker-suite-"));
const CACHE = path.join(WORKDIR, "cache");
fs.mkdirSync(CACHE, { recursive: true });

const FAILURES: string[] = [];

// Memory margin (BACKLOG 12523): this section builds many in-process
// TS programs; under drive load it was SIGKILLed twice (rotation 72,
// ok 34 then 37 of 62, zero FAIL) despite the section rc137 retry's
// 1GiB headroom floor. Gate the heavy legs on a named, higher floor.
//
// Closure74 (BACKLOG 12534): the single-stage wait expired and
// PROCEEDED below its 2GiB floor into known-insufficient memory —
// every expiry died (real1 at 1.21GB/0.76GB, wiring at 1.89GB/1.39GB;
// rc137 x3 exhausted, section unrecovered). The floor is simply never
// met under drive+fleet load, so expiry must escalate, never proceed:
// staged floors with named waits, a final floor that is never crossed
// (expiry there is a named FAIL, not a SIGKILL), a section-wide wait
// budget so the section stays bounded overall, and smaller legs
// (contracts/wiring/bun split, type-negatives one fixture per child,
// lean parent) so the lower stages are actually survivable. The
// stage reached is sticky across legs (the pressure regime is
// established once, not re-bought per leg); a SIGKILLed leg raises
// the requirement one stage for its retry.
const CHECKER_HEADROOM_STAGES: Array<{ floorKb: number; waitMs: number }> = [
  { floorKb: 2_097_152, waitMs: 600_000 }, // 2 GiB
  { floorKb: 1_572_864, waitMs: 900_000 }, // 1.5 GiB
  { floorKb: 1_048_576, waitMs: 1_800_000 }, // 1 GiB — final floor, never proceed below
];
const CHECKER_HEADROOM_TOTAL_MS = 3_600_000;
const CHECKER_HEADROOM_POLL_MS = 5_000;
// Heavy legs are pure/idempotent; a SIGKILLed child is retried in a
// fresh child. One retry was not enough (2026-12-16 re-proof: real1
// child SIGKILLed twice under concurrent load, 64 OK / 1 FAIL).
const CHECKER_LEG_MAX_ATTEMPTS = 3;
let headroomStage = 0;
let headroomWaitedMs = 0;
function memAvailableKb(): number {
  try {
    const m = fs.readFileSync("/proc/meminfo", "utf8").match(/^MemAvailable:\s+(\d+) kB/m);
    return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}
/** Wait until MemAvailable meets a staged floor (sustained over a
 * confirm re-read). Returns false — never proceeds — when the final
 * floor or the section wait budget expires below floor. */
function waitForHeadroom(
  leg: string,
  opts?: {
    stages?: Array<{ floorKb: number; waitMs: number }>;
    pollMs?: number;
    readAvail?: () => number;
  },
): boolean {
  const stages = opts?.stages ?? CHECKER_HEADROOM_STAGES;
  const pollMs = opts?.pollMs ?? CHECKER_HEADROOM_POLL_MS;
  const readAvail = opts?.readAvail ?? memAvailableKb;
  const real = opts === undefined;
  const callStart = Date.now();
  const finish = (result: boolean): boolean => {
    if (real) headroomWaitedMs += Date.now() - callStart;
    return result;
  };
  let stage = real ? headroomStage : 0;
  while (stage < stages.length) {
    const { floorKb, waitMs } = stages[stage];
    const stageStart = Date.now();
    for (;;) {
      const avail = readAvail();
      if (avail >= floorKb) {
        // Sustained, not a transient spike: confirm after a poll.
        Bun.sleepSync(Math.min(pollMs, 2_000));
        if (readAvail() >= floorKb) {
          if (real) headroomStage = stage;
          return finish(true);
        }
      }
      const waited = Date.now() - stageStart;
      const budgetLeft = real
        ? CHECKER_HEADROOM_TOTAL_MS - headroomWaitedMs - (Date.now() - callStart)
        : Number.MAX_SAFE_INTEGER;
      if (waited >= waitMs || budgetLeft <= 0) {
        const last = stage === stages.length - 1;
        console.log(
          `checker headroom: ${leg} stage ${stage + 1}/${stages.length} floor ${floorKb}kB wait bound ${waitMs}ms expired at ${avail}kB` +
            (budgetLeft <= 0 ? ` (section wait budget ${CHECKER_HEADROOM_TOTAL_MS}ms exhausted)` : "") +
            (last || budgetLeft <= 0
              ? " — final floor not met, not proceeding below floor"
              : ` — escalating to stage ${stage + 2} floor ${stages[stage + 1].floorKb}kB`),
        );
        if (last || budgetLeft <= 0) return finish(false);
        break;
      }
      Bun.sleepSync(pollMs);
    }
    stage++;
  }
  return finish(false);
}
function testMargin(): void {
  const first = CHECKER_HEADROOM_STAGES[0];
  check(
    Number.isFinite(first.floorKb) && first.floorKb >= 2_097_152 && first.waitMs >= 600_000 && CHECKER_LEG_MAX_ATTEMPTS >= 3,
    `MARGIN HOSTILE OK: named headroom floor ${first.floorKb}kB / wait ${first.waitMs}ms / attempts ${CHECKER_LEG_MAX_ATTEMPTS} finite and generous`,
  );
  const avail = memAvailableKb();
  check(
    avail > 0,
    `MARGIN CROSS-SHIFT OK: MemAvailable re-read from durable /proc state (${avail}kB)`,
  );
  // Hostile: below-floor expiry at every stage must refuse, never
  // proceed (the closure74 death shape, forced deterministically).
  const refused = waitForHeadroom("margin-hostile", {
    stages: [
      { floorKb: Number.MAX_SAFE_INTEGER, waitMs: 1 },
      { floorKb: Number.MAX_SAFE_INTEGER, waitMs: 1 },
    ],
    pollMs: 1,
    readAvail: () => 0,
  });
  check(
    refused === false,
    `MARGIN HEADROOM HOSTILE OK: staged expiry below floor refuses to proceed (no expiry-proceeds path)`,
  );
  // Cross-shift: shipped stages are finite, floors descend to a final
  // floor >= 1GiB, total wait bounded, and a met floor passes after
  // the hostile refusal.
  const final = CHECKER_HEADROOM_STAGES[CHECKER_HEADROOM_STAGES.length - 1];
  const met = waitForHeadroom("margin-cross-shift", {
    stages: [{ floorKb: 0, waitMs: 1 }],
    pollMs: 1,
    readAvail: () => 1,
  });
  check(
    met === true &&
      CHECKER_HEADROOM_STAGES.every((s) => Number.isFinite(s.floorKb) && Number.isFinite(s.waitMs)) &&
      final.floorKb >= 1_048_576 &&
      CHECKER_HEADROOM_TOTAL_MS >= 3_600_000,
    `MARGIN HEADROOM CROSS-SHIFT OK: ${CHECKER_HEADROOM_STAGES.length} stages to final floor ${final.floorKb}kB, section wait budget ${CHECKER_HEADROOM_TOTAL_MS}ms, met floor passes after hostile refusal`,
  );
}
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

/** Expect fn() to throw CheckerError with a diagnostic whose code
 * is one of the given rules; return the error for further asserts. */
function expectCheckerError(fn: () => unknown, rules: string[], label: string): CheckerError | null {
  let threw: any = null;
  try {
    fn();
  } catch (e) {
    threw = e;
  }
  if (!(threw instanceof CheckerError)) {
    fail(`${label}: expected CheckerError, got ${threw?.constructor?.name ?? "no throw"}${threw ? `: ${String(threw.message).slice(0, 200)}` : ""}`);
    return null;
  }
  const codes = threw.diagnostics.map((d) => d.code);
  check(
    codes.some((c) => rules.includes(c)),
    `${label}: diagnostic rule is one of ${rules.join("/")} (got ${codes.join(", ")})`,
  );
  check(
    threw.diagnostics.every((d) => typeof d.file === "string" && typeof d.line === "number" && typeof d.message === "string" && typeof d.fix === "string" && d.fix.length > 0),
    `${label}: every diagnostic is a structured record {file, line, column, code, message, fix}`,
  );
  return threw;
}

function expectPass(fn: () => unknown, label: string): void {
  try {
    fn();
    ok(`${label}: passed`);
  } catch (e) {
    fail(`${label}: expected a pass, got ${e instanceof Error ? e.constructor.name : typeof e}: ${String((e as Error)?.message ?? e).slice(0, 400)}`);
  }
}

// ------------------------------------------------------- schema compat
function testSchemaCompatibility(): void {
  console.log("\n=== schema compatibility matrix ===");
  const cases: Array<{ name: string; producer: any; consumer: any; mismatch: boolean }> = [
    {
      name: "identical object schemas",
      producer: { type: "object", properties: { score: { type: "number" }, label: { type: "string" } }, required: ["score", "label"] },
      consumer: { type: "object", properties: { score: { type: "number" }, label: { type: "string" } }, required: ["score", "label"] },
      mismatch: false,
    },
    {
      name: "producer supplies a superset of required props",
      producer: { type: "object", properties: { a: { type: "string" }, b: { type: "number" } }, required: ["a", "b"] },
      consumer: { type: "object", properties: { a: { type: "string" } }, required: ["a"] },
      mismatch: false,
    },
    {
      name: "missing required property",
      producer: { type: "object", properties: { score: { type: "number" }, label: { type: "string" } }, required: ["score", "label"] },
      consumer: { type: "object", properties: { score: { type: "number" }, label: { type: "string" }, notes: { type: "string" } }, required: ["score", "label", "notes"] },
      mismatch: true,
    },
    {
      name: "optional consumer prop missing on the producer is fine",
      producer: { type: "object", properties: { score: { type: "number" } }, required: ["score"] },
      consumer: { type: "object", properties: { score: { type: "number" }, notes: { type: "string" } }, required: ["score"] },
      mismatch: false,
    },
    {
      name: "primitive type mismatch",
      producer: { type: "string" },
      consumer: { type: "number" },
      mismatch: true,
    },
    {
      name: "integer producer satisfies number consumer",
      producer: { type: "integer" },
      consumer: { type: "number" },
      mismatch: false,
    },
    {
      name: "nested mismatch names the path",
      producer: { type: "object", properties: { meta: { type: "object", properties: { n: { type: "string" } }, required: ["n"] } }, required: ["meta"] },
      consumer: { type: "object", properties: { meta: { type: "object", properties: { n: { type: "number" } }, required: ["n"] } }, required: ["meta"] },
      mismatch: true,
    },
    {
      name: "array items mismatch",
      producer: { type: "array", items: { type: "string" } },
      consumer: { type: "array", items: { type: "number" } },
      mismatch: true,
    },
    {
      name: "unconstrained producer never fails",
      producer: {},
      consumer: { type: "object", properties: { a: { type: "string" } }, required: ["a"] },
      mismatch: false,
    },
    {
      name: "anyOf: some branch fits",
      producer: { type: "string" },
      consumer: { anyOf: [{ type: "number" }, { type: "string" }] },
      mismatch: false,
    },
    {
      name: "anyOf: no branch fits",
      producer: { type: "boolean" },
      consumer: { anyOf: [{ type: "number" }, { type: "string" }] },
      mismatch: true,
    },
    {
      name: "date-time string satisfies a string consumer (format is annotation-only)",
      producer: { type: "string", format: "date-time" },
      consumer: { type: "string" },
      mismatch: false,
    },
  ];
  for (const c of cases) {
    const hit = verifySchemaCompatibility(c.producer, c.consumer, "$");
    check(
      (hit !== null) === c.mismatch,
      `SCHEMA ${c.mismatch ? "MISMATCH" : "OK"}: ${c.name}${hit ? ` — ${hit}` : ""}`,
    );
    if (c.name === "nested mismatch names the path") {
      check(!!hit && hit.includes("$.meta.n"), `SCHEMA OK: nested mismatch names $.meta.n (got: ${hit})`);
    }
  }
}

// ------------------------------------------------------------- layering
function testLayering(): void {
  console.log("\n=== layering boundary ===");
  const dir = path.join(WORKDIR, "layering");
  fs.mkdirSync(dir, { recursive: true });
  const write = (name: string, src: string): string => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, src);
    return p;
  };
  // A host file importing the muse adapter: violation.
  const bad = write("bad-host.ts", `import { MuseAdapter } from "../plugins/muse/src/muse-adapter";\nvoid MuseAdapter;\n`);
  // A host file importing the muse plugin SEAM (not the class): still
  // a violation — the seam is layer 3 too.
  const badSeam = write("bad-host-seam.ts", `import { createAdapter } from "../plugins/muse/src/adapter";\nvoid createAdapter;\n`);
  // A workflow importing from plugins/: two violations (MUSE + PLUGIN).
  // It lives under a workflows/ dir so the workflow layering rule
  // applies to it, as it does to real workflow files.
  const wfDir = path.join(dir, "workflows");
  fs.mkdirSync(wfDir, { recursive: true });
  const badWf = path.join(wfDir, "bad-workflow.ts");
  fs.writeFileSync(badWf, `import { createAdapter } from "../../plugins/muse/src/adapter";\nvoid createAdapter;\n`);
  // A layer-3 file importing the muse adapter: allowed.
  const museDir = path.join(dir, "plugins", "muse", "src");
  fs.mkdirSync(museDir, { recursive: true });
  const layer3 = path.join(museDir, "adapter.ts");
  fs.writeFileSync(layer3, `import { MuseAdapter } from "./muse-adapter";\nvoid MuseAdapter;\n`);
  // A clean host file: no violation.
  const clean = write("clean.ts", `import { MockAdapter } from "../plugins/mock/src/mock-adapter";\nvoid MockAdapter;\n`);

  const found = checkLayeringFiles([bad, badSeam, badWf, layer3, clean]);
  const byFile = new Map<string, string[]>();
  for (const d of found) {
    const list = byFile.get(d.file) ?? [];
    list.push(d.code);
    byFile.set(d.file, list);
  }
  check((byFile.get(bad) ?? []).includes("M2-LAYER-MUSE"), `LAYER OK: host file importing muse-adapter flagged M2-LAYER-MUSE (got ${JSON.stringify(byFile.get(bad))})`);
  check((byFile.get(badSeam) ?? []).includes("M2-LAYER-MUSE"), `LAYER OK: host file importing the muse plugin seam flagged M2-LAYER-MUSE (got ${JSON.stringify(byFile.get(badSeam))})`);
  check(
    (byFile.get(badWf) ?? []).includes("M2-LAYER-MUSE") && (byFile.get(badWf) ?? []).includes("M2-LAYER-PLUGIN"),
    `LAYER OK: workflow importing plugins/muse flagged MUSE + PLUGIN (got ${JSON.stringify(byFile.get(badWf))})`,
  );
  check(!(byFile.get(layer3) ?? []).length, `LAYER OK: layer-3 file importing the muse adapter is allowed (got ${JSON.stringify(byFile.get(layer3))})`);
  check(!(byFile.get(clean) ?? []).length, `LAYER OK: clean host file passes`);

  // Self-check: the host tree itself must be clean. Workflows,
  // src, plugins — but not tests/ (test drivers import broadly).
  const treeFiles: string[] = [];
  const walk = (d: string): void => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === "node_modules") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && p.endsWith(".ts")) treeFiles.push(p);
    }
  };
  for (const sub of ["src", "plugins", "workflows"]) walk(path.join(ROOT, sub));
  const selfFound = checkLayeringFiles(treeFiles);
  check(
    selfFound.length === 0,
    `LAYER OK: self-check over ${treeFiles.length} file(s) in src/ + plugins/ + workflows/ is clean` +
      (selfFound.length ? ` — ${selfFound.map((d) => `${d.file}:${d.line} ${d.code}`).join("; ")}` : ""),
  );
}

// -------------------------------------------------------------- contracts
function testContracts(): void {
  console.log("\n=== contract rules: class / empty ===");
  const errClass = expectCheckerError(
    () => checkWorkflowFile(path.join(TESTS, "workflow-checker-class.ts"), CACHE),
    ["M2-CLASS"],
    "CLASS",
  );
  if (errClass) {
    check(errClass.diagnostics[0].message.includes("class"), `CLASS OK: message names the class problem (got: ${errClass.diagnostics[0].message.slice(0, 160)})`);
    check(errClass.diagnostics[0].fix?.includes("interface") ?? false, `CLASS OK: fix hint says to use an interface`);
  }
  const errEmpty = expectCheckerError(
    () => checkWorkflowFile(path.join(TESTS, "workflow-checker-empty.ts"), CACHE),
    ["M2-EMPTY"],
    "EMPTY",
  );
  if (errEmpty) {
    check(errEmpty.diagnostics[0].message.includes("empty"), `EMPTY OK: message names the empty type`);
  }
  const errNested = expectCheckerError(
    () => checkWorkflowFile(path.join(TESTS, "workflow-checker-nested-empty.ts"), CACHE),
    ["M2-EMPTY"],
    "NESTED-EMPTY",
  );
  if (errNested) {
    check(
      errNested.diagnostics.some((d) => d.message.includes("$.meta")),
      `NESTED-EMPTY OK: the nested empty member is flagged at $.meta (got: ${errNested.diagnostics.map((d) => d.message.slice(0, 120)).join(" | ")})`,
    );
  }
}

// ----------------------------------------------------------------- wiring
function testWiring(): void {
  console.log("\n=== wiring verification ===");
  expectPass(
    () => checkWorkflowFile(path.join(TESTS, "workflow-checker-wiring-pass.ts"), CACHE),
    "WIRING-PASS",
  );
  for (const [name, file] of [
    ["any", "workflow-checker-wiring-any.ts"],
    ["cast", "workflow-checker-wiring-cast.ts"],
    ["json", "workflow-checker-wiring-json.ts"],
  ] as const) {
    const err = expectCheckerError(
      () => checkWorkflowFile(path.join(TESTS, file), CACHE),
      ["M2-WIRING"],
      `WIRING-${name.toUpperCase()}`,
    );
    if (err) {
      const d = err.diagnostics.find((x) => x.code === "M2-WIRING")!;
      check(
        d.message.includes("job:score") && d.message.includes("job:fix"),
        `WIRING-${name.toUpperCase()} OK: diagnostic names producer job:score and consumer job:fix`,
      );
      check(
        d.message.includes("notes"),
        `WIRING-${name.toUpperCase()} OK: diagnostic names the missing required property 'notes'`,
      );
      check(
        !!d.related && d.related.site === "job:score",
        `WIRING-${name.toUpperCase()} OK: related site points at the producer (job:score)`,
      );
      if (name !== "any") {
        check(
          d.message.includes("TypeScript could not check it"),
          `WIRING-${name.toUpperCase()} OK: diagnostic says tsc could not see this flow`,
        );
      }
    }
  }
}

// ------------------------------------------------------- real workflows
function testRealWorkflows(only?: number): void {
  console.log("\n=== real workflows must pass (no false positives) ===");
  const legs: Array<() => void> = [
    () => expectPass(() => checkWorkflowFile(path.join(ROOT, "workflows", "dogfood", "daily-ai-briefing.ts"), CACHE), "BRIEFING"),
    () => expectPass(() => checkWorkflowFile(path.join(TESTS, "workflow-judge-fix-loop.ts"), CACHE), "JFL-WORKFLOW"),
    () => expectPass(() => checkWorkflowFile(path.join(TESTS, "workflow-typed-valid.ts"), CACHE), "TYPED-VALID"),
    () => expectPass(() => checkWorkflowFile(path.join(TESTS, "workflow-clock.ts"), CACHE), "EMPTY-INPUT-OK"),
    () => {
      const err = expectCheckerError(
        () => checkWorkflowFile(path.join(TESTS, "workflow-checker-layering.ts"), CACHE),
        ["M2-LAYER-MUSE", "M2-LAYER-PLUGIN"],
        "LAYERING-WORKFLOW",
      );
      if (err) {
        check(
          err.diagnostics.some((d) => d.code === "M2-LAYER-MUSE") && err.diagnostics.some((d) => d.code === "M2-LAYER-PLUGIN"),
          `LAYERING-WORKFLOW OK: both layering rules fired`,
        );
      }
    },
  ];
  legs.forEach((fn, i) => { if (only === undefined || only === i) fn(); });
}

// ------------------------------------------------------------ Bun (BRA-58)
function testBun(): void {
  console.log("\n=== Bun global: type uses pass, value uses refused (M2-BUN) ===");
  // The value fixture: tsc passes (the gate program includes
  // bun-types), so the refusal MUST be the checker's M2-BUN — not a
  // GateError. That is the whole point: the gate knows Bun types,
  // the checker knows the engine has no Bun global.
  const err = expectCheckerError(
    () => checkWorkflowFile(path.join(TESTS, "workflow-bun-value.ts"), CACHE),
    ["M2-BUN"],
    "BUN-VALUE",
  );
  if (err) {
    const d = err.diagnostics.find((x) => x.code === "M2-BUN")!;
    check(d.message.includes("Bun global"), `BUN-VALUE OK: diagnostic names the Bun global`);
    check(d.fix?.includes("adapter") ?? false, `BUN-VALUE OK: fix hint points at the adapter`);
    check(
      err.diagnostics.every((x) => x.code === "M2-BUN"),
      `BUN-VALUE OK: the only refusal is M2-BUN (got ${err.diagnostics.map((x) => x.code).join(",")})`,
    );
  }
  // The type-only fixture passes the whole gate (tsc + extract +
  // checker) — a Bun type that erases at runtime is legal.
  expectPass(
    () => checkWorkflowFile(path.join(TESTS, "workflow-bun-type.ts"), CACHE),
    "BUN-TYPE",
  );
  // Direct unit: the edge cases on one synthetic file — a value call,
  // a type use, a property named Bun, a local binding named Bun,
  // globalThis.Bun, typeof Bun as a value. Exactly three flags, at
  // the value-use lines (5, 10, 11).
  const dir = path.join(WORKDIR, "bun");
  fs.mkdirSync(dir, { recursive: true });
  const edge = path.join(dir, "edge.ts");
  fs.writeFileSync(
    edge,
    [
      `declare function trap<Input, Output>(type: string, arg: unknown): unknown;`,
      `declare function print(...args: unknown[]): void;`,
      `interface ScoreInput { value: number; }`,
      `interface ScoreResult { score: number; label: string; }`,
      `Bun.sleepSync(1);`,
      `function label(f: Bun.BunFile): string { return f.name ?? ""; }`,
      `const local = { Bun: 1 };`,
      `print(local.Bun);`,
      `function useLocal(Bun: { sleepSync(ms: number): void }): void { Bun.sleepSync(1); }`,
      `globalThis.Bun.sleepSync(1);`,
      `const t = typeof Bun;`,
      `print(t);`,
      `const j = trap<ScoreInput, ScoreResult>("job", { spec: "score", input: { value: 7 } }) as ScoreResult;`,
      `print("job:", JSON.stringify(j));`,
      `print("done");`,
      ``,
    ].join("\n"),
  );
  const program = ts.createProgram(gateProgramRoots(edge), GATE_COMPILER_OPTIONS);
  program.getSemanticDiagnostics();
  const found = checkBunUsage(program, collectCheckerFiles(edge));
  const lines = found.map((d) => d.line);
  check(
    JSON.stringify(lines) === JSON.stringify([5, 10, 11]),
    `BUN-EDGE OK: exactly the value uses flagged, at lines 5/10/11 (got ${JSON.stringify(lines)})`,
  );
  check(
    found.every((d) => d.code === "M2-BUN"),
    `BUN-EDGE OK: every diagnostic is M2-BUN`,
  );
}

// --------------------------------------------------------- type negatives
function resolveTypeNegativesDir(): string | null {
  const candidates = [
    process.env.AGENTTS_CORE_DIR ? path.join(process.env.AGENTTS_CORE_DIR, "tests", "type-negatives") : "",
    path.join(ROOT, "..", "agentts-repo", "packages", "durablets", "tests", "type-negatives"),
    path.join(ROOT, "..", "..", "packages", "durablets", "tests", "type-negatives"),
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return null;
}

function testTypeNegatives(only?: number): void {
  console.log("\n=== core type-negatives fixtures (M2 territory, folded in) ===");
  const dir = resolveTypeNegativesDir();
  if (!dir) {
    fail("TYPE-NEGATIVES: could not locate packages/durablets/tests/type-negatives (tried working-dir, staged, $AGENTTS_CORE_DIR)");
    return;
  }
  const fixtures = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith("neg-") && f.endsWith(".ts"))
    .sort();
  // One fixture per child (closure74 shrink): the count check rides
  // the first leg so the section total is unchanged.
  if (only === undefined || only === 0) {
    check(fixtures.length === 11, `TYPE-NEGATIVES OK: found ${fixtures.length} fixtures (expected 11)`);
  }
  for (const [i, f] of fixtures.entries()) {
    if (only !== undefined && only !== i) continue;
    const p = path.join(dir, f);
    // The full gate refuses each one (tsc): the checker test proves
    // the gate-as-a-whole catches the class.
    let threw: any = null;
    try {
      checkWorkflowFile(p, CACHE);
    } catch (e) {
      threw = e;
    }
    check(
      threw instanceof GateError && Array.isArray(threw.diagnostics) && threw.diagnostics.length >= 1,
      `TYPE-NEGATIVES OK: ${f} refused at the gate (${threw?.constructor?.name ?? "no throw"}${threw instanceof GateError ? `, ${threw.diagnostics.length} diagnostic(s), first TS${threw.diagnostics[0]?.code}` : ""})`,
    );
    // And the checker itself must not throw on a type-erroring
    // program (it runs after tsc in the real gate, but it must be
    // robust to error types — no crash, no false CheckerError).
    try {
      const program = ts.createProgram([p], GATE_COMPILER_OPTIONS);
      program.getSemanticDiagnostics();
      runChecker(program, p, { sites: {} });
      ok(`TYPE-NEGATIVES OK: checker does not throw on ${f}`);
    } catch (e) {
      fail(`TYPE-NEGATIVES: checker threw on ${f}: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
    }
  }
}

// ------------------------------------------------------------ cache record
function testCacheRecord(): void {
  console.log("\n=== cache entry records the checker ===");
  const wf = path.join(TESTS, "workflow-checker-wiring-pass.ts");
  const source = fs.readFileSync(wf, "utf8");
  const hash = crypto.createHash("sha256").update(source).digest("hex");
  checkWorkflowFile(wf, CACHE);
  const entryPath = path.join(CACHE, `${hash}.json`);
  if (!fs.existsSync(entryPath)) {
    fail(`CACHE OK: no cache entry written for the passing workflow (expected ${entryPath})`);
    return;
  }
  const entry = JSON.parse(fs.readFileSync(entryPath, "utf8"));
  check(entry.gate?.passed === true, `CACHE OK: entry records gate.passed`);
  check(
    entry.gate?.checkerVersion === checkerVersion(),
    `CACHE OK: entry records checkerVersion ${checkerVersion()} (got ${entry.gate?.checkerVersion})`,
  );
  check(
    entry.gate?.compilerVersion === ts.version,
    `CACHE OK: entry records compilerVersion ${ts.version}`,
  );
  // A checker-failing workflow must NOT leave a gated cache entry.
  const badWf = path.join(TESTS, "workflow-checker-class.ts");
  const badHash = crypto.createHash("sha256").update(fs.readFileSync(badWf, "utf8")).digest("hex");
  try {
    checkWorkflowFile(badWf, CACHE);
  } catch {
    /* expected */
  }
  const badEntry = path.join(CACHE, `${badHash}.json`);
  check(
    !fs.existsSync(badEntry),
    `CACHE OK: checker-failing workflow left no cache entry (a throw aborts before the write)`,
  );
}

// Smaller legs (closure74 shrink): contracts out of the parent (lean
// parent is a smaller OOM target), wiring/bun split, type-negatives
// one fixture per child. Check counts unchanged.
const HEAVY_LEGS: Record<string, () => void> = {
  contracts: () => testContracts(),
  wiring: () => testWiring(),
  bun: () => testBun(),
  real0: () => testRealWorkflows(0),
  real1: () => testRealWorkflows(1),
  real2: () => testRealWorkflows(2),
  real3: () => testRealWorkflows(3),
  real4: () => testRealWorkflows(4),
  neg0: () => testTypeNegatives(0),
  neg1: () => testTypeNegatives(1),
  neg2: () => testTypeNegatives(2),
  neg3: () => testTypeNegatives(3),
  neg4: () => testTypeNegatives(4),
  neg5: () => testTypeNegatives(5),
  neg6: () => testTypeNegatives(6),
  neg7: () => testTypeNegatives(7),
  neg8: () => testTypeNegatives(8),
  neg9: () => testTypeNegatives(9),
  neg10: () => testTypeNegatives(10),
  cache: () => testCacheRecord(),
};
function runHeavyLeg(leg: string): void {
  for (let attempt = 1; attempt <= CHECKER_LEG_MAX_ATTEMPTS; attempt++) {
    if (!waitForHeadroom(leg)) {
      fail(
        `checker leg ${leg} headroom final floor ${CHECKER_HEADROOM_STAGES[CHECKER_HEADROOM_STAGES.length - 1].floorKb}kB not met within staged bounds / section wait budget ${CHECKER_HEADROOM_TOTAL_MS}ms (MemAvailable ${memAvailableKb()}kB) — leg not run below floor`,
      );
      return;
    }
    // Lean parent before spawning the heavy child.
    try { Bun.gc(true); } catch { /* gc hint only */ }
    const r = spawnSync(process.execPath, [new URL(import.meta.url).pathname, ROOT], {
      env: { ...process.env, CHECKER_LEG: leg },
      stdio: "inherit",
      timeout: 2_700_000,
    });
    if (r.status === 0) return;
    if ((r.signal === "SIGKILL" || r.signal === "SIGTERM") && attempt < CHECKER_LEG_MAX_ATTEMPTS) {
      // A kill at the accepted stage proves that floor insufficient
      // right now: raise the requirement one stage for the retry.
      headroomStage = Math.max(0, headroomStage - 1);
      console.log(`checker leg ${leg} child ${r.signal}ed (attempt ${attempt}/${CHECKER_LEG_MAX_ATTEMPTS}) — retrying in a fresh child after headroom wait at stage ${headroomStage + 1}`);
      continue;
    }
    fail(`checker leg ${leg} child exited status=${r.status} signal=${r.signal ?? "none"} error=${r.error?.message ?? "none"}`);
    return;
  }
}
function main(): number {
  const leg = process.env.CHECKER_LEG;
  if (leg && HEAVY_LEGS[leg]) {
    HEAVY_LEGS[leg]();
    return FAILURES.length ? 1 : 0;
  }
  testMargin();
  testSchemaCompatibility();
  testLayering();
  for (const l of Object.keys(HEAVY_LEGS)) runHeavyLeg(l);
  console.log();
  if (FAILURES.length) {
    console.log(`FAIL (${FAILURES.length} check(s)):`);
    for (const f of FAILURES) console.log(`  - ${f}`);
    return 1;
  }
  console.log(
    "PASS checker (BRA-29: schema compatibility + layering + class/empty contracts + wiring + real workflows + type-negatives + cache record)",
  );
  return 0;
}

process.exit(main());
