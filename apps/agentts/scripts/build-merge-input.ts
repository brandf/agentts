#!/usr/bin/env bun
/**
 * build-merge-input.ts — canonical merge-input builder (BACKLOG 10752).
 *
 * The defect-29 one-off build script's `--real` mode constructed a
 * fresh PENDING auth dict in memory, wrote it over the filled
 * auth.json, then failed on its own PENDING check — real mode could
 * never succeed, and it destroyed the authorization it needed. This
 * builder is the reusable replacement; per-merge values come from a
 * config file, never from a hardcoded claimed-file list edited per
 * prime.
 *
 * Usage:
 *   bun scripts/build-merge-input.ts --dryrun --config <config.json> --out-dir <dir>
 *   bun scripts/build-merge-input.ts --real   --config <config.json> --out-dir <dir>
 *
 * --dryrun writes the base input (with filingHeading) and a PENDING
 * auth.json (16 keys) into --out-dir. It REFUSES to overwrite a
 * filled auth.json: a non-PENDING authorizer on disk is Landing's
 * authorization and is never clobbered.
 *
 * --real reads the filled auth.json FROM DISK (never constructs or
 * rewrites it), fails loudly — writing nothing — when it is missing,
 * PENDING, malformed, or disagrees with the config (mergeId, runId,
 * filingHeading, copy/live roots, baseline, expected additions), and
 * assembles the final input: exactly 15 keys, no filingHeading, the
 * six-field authorization copied from the filled auth.json.
 *
 * Ambiguity is a loud failure, never a silent default: no mode, both
 * modes, an unknown flag, or a mode without --config/--out-dir all
 * exit 2 naming the problem. In particular a bare `--real` does NOT
 * fall back to dry-run behavior.
 *
 * Config shape:
 *   { runId, mergeId, copyRoot, liveRoot, workDir, resumeDir,
 *     carryForwardResume, claimedFiles, tier1ChangedFiles?,
 *     typecheck, runTier1, baseline: {label, ok, sections},
 *     expectedAdditions, expectedSectionAdditions, filingHeading,
 *     rotation, staleBaselineOptOutReason?, freezeStateDir?, mainBreakageIncidentId? }
 *   staleBaselineOptOutReason (slice 7): optional non-empty reason
 *   carried into the input when present (16th key); absent keeps
 *   the exact 15-key input. A present-but-empty/non-string value
 *   fails loudly — an opt-out without a reason is not an opt-out.
 *   freezeStateDir / mainBreakageIncidentId (Dec 22 slice 1):
 *   optional non-empty strings carried into the input when
 *   present (extra keys); blank/non-string fails loudly. A real
 *   submit should carry freezeStateDir so a frozen main refuses.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const AUTH_KEYS = [
  "advanceRotationAuthorization", "authorizedAt", "authorizer", "baseline",
  "channel", "copyRoot", "expectedAdditions", "expectedNewBaseline",
  "expectedSectionAdditions", "filingHeading", "liveRoot", "mergeId",
  "note", "runId", "taskId", "verificationSummary",
];
const INPUT_KEYS = [
  "authorization", "baseline", "carryForwardResume", "claimedFiles",
  "copyRoot", "dryRun", "expectedAdditions", "expectedSectionAdditions",
  "liveRoot", "mergeId", "resumeDir", "runTier1", "tier1ChangedFiles",
  "typecheck", "workDir",
];
const SIX_FIELDS = [
  "authorizedAt", "authorizer", "channel", "expectedNewBaseline",
  "note", "verificationSummary",
];

function fail(msg: string): never {
  console.error(`FAIL: ${msg}`);
  process.exit(2);
}

function usageFail(msg: string): never {
  console.error(`FAIL: ${msg}`);
  console.error("usage: bun scripts/build-merge-input.ts (--dryrun|--real) --config <config.json> --out-dir <dir>");
  process.exit(2);
}

function parseArgs(argv: string[]): { mode: string; configPath: string; outDir: string } {
  let mode = "";
  let configPath = "";
  let outDir = "";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dryrun" || a === "--real") {
      if (mode) usageFail(`both ${mode} and ${a} given — pick exactly one mode`);
      mode = a;
    } else if (a === "--config") {
      configPath = argv[++i] ?? usageFail("--config needs a path");
    } else if (a === "--out-dir") {
      outDir = argv[++i] ?? usageFail("--out-dir needs a path");
    } else {
      usageFail(`unknown argument: ${a}`);
    }
  }
  if (!mode) usageFail("no mode given — pass --dryrun or --real explicitly (no silent default)");
  if (!configPath) usageFail(`${mode} needs --config <config.json> (bare ${mode} never guesses a config)`);
  if (!outDir) usageFail(`${mode} needs --out-dir <dir>`);
  return { mode, configPath, outDir };
}

function readJson(path: string, what: string): any {
  if (!existsSync(path)) fail(`${what} not found: ${path}`);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    fail(`${what} is not valid JSON (${path}): ${e instanceof Error ? e.message : String(e)}`);
  }
}

function requireFields(obj: any, fields: string[], what: string): void {
  for (const f of fields) {
    if (!(f in obj)) fail(`${what} is missing required field: ${f}`);
  }
}

function writeJson(path: string, obj: any): void {
  writeFileSync(path, JSON.stringify(obj, null, 2) + "\n");
  console.log(`OK: ${path} (${Buffer.byteLength(JSON.stringify(obj, null, 2) + "\n")} bytes, ${Object.keys(obj).length} keys)`);
}

function main(): void {
  const { mode, configPath, outDir } = parseArgs(process.argv.slice(2));
  const cfg = readJson(configPath, "config");
  requireFields(cfg, [
    "runId", "mergeId", "copyRoot", "liveRoot", "workDir", "resumeDir",
    "carryForwardResume", "claimedFiles", "typecheck", "runTier1",
    "baseline", "expectedAdditions", "expectedSectionAdditions",
    "filingHeading", "rotation",
  ], "config");
  if (!Array.isArray(cfg.claimedFiles) || cfg.claimedFiles.length === 0) {
    fail("config claimedFiles must be a non-empty list (the claimed set is config data, never hardcoded)");
  }
  const tier1ChangedFiles = cfg.tier1ChangedFiles ?? cfg.claimedFiles;
  const staleBaselineOptOutReason = cfg.staleBaselineOptOutReason;
  if (staleBaselineOptOutReason !== undefined &&
      (typeof staleBaselineOptOutReason !== "string" || staleBaselineOptOutReason.trim() === "")) {
    fail("config staleBaselineOptOutReason must be a non-empty string when present (an opt-out without a reason is not an opt-out)");
  }
  const freezeStateDir = cfg.freezeStateDir;
  if (freezeStateDir !== undefined &&
      (typeof freezeStateDir !== "string" || freezeStateDir.trim() === "")) {
    fail("config freezeStateDir must be a non-empty string when present");
  }
  const mainBreakageIncidentId = cfg.mainBreakageIncidentId;
  if (mainBreakageIncidentId !== undefined &&
      (typeof mainBreakageIncidentId !== "string" || mainBreakageIncidentId.trim() === "")) {
    fail("config mainBreakageIncidentId must be a non-empty string when present");
  }
  const baselineStr = `${cfg.baseline.sections}/${cfg.baseline.ok}`;
  const authPath = join(outDir, "auth.json");

  if (mode === "--dryrun") {
    if (existsSync(authPath)) {
      const existing = readJson(authPath, "existing auth.json");
      if (existing.authorizer && existing.authorizer !== "PENDING") {
        fail(`refusing to overwrite filled auth.json at ${authPath} (authorizer is not PENDING) — dryrun never clobbers Landing's authorization`);
      }
    }
    mkdirSync(outDir, { recursive: true });
    const base = {
      mergeId: cfg.mergeId, copyRoot: cfg.copyRoot, liveRoot: cfg.liveRoot,
      workDir: cfg.workDir, resumeDir: cfg.resumeDir,
      carryForwardResume: cfg.carryForwardResume,
      claimedFiles: cfg.claimedFiles, typecheck: cfg.typecheck,
      runTier1: cfg.runTier1, dryRun: false, baseline: cfg.baseline,
      expectedAdditions: cfg.expectedAdditions,
      expectedSectionAdditions: cfg.expectedSectionAdditions,
      tier1ChangedFiles, filingHeading: cfg.filingHeading,
      ...(staleBaselineOptOutReason !== undefined ? { staleBaselineOptOutReason } : {}),
      ...(freezeStateDir !== undefined ? { freezeStateDir } : {}),
      ...(mainBreakageIncidentId !== undefined ? { mainBreakageIncidentId } : {}),
    };
    writeJson(join(outDir, `input-${cfg.runId}-base.json`), base);
    const auth: Record<string, any> = {
      mergeId: cfg.mergeId, runId: cfg.runId,
      authorizer: "PENDING", channel: "PENDING", authorizedAt: "PENDING",
      taskId: "PENDING", expectedNewBaseline: "PENDING",
      filingHeading: cfg.filingHeading, copyRoot: cfg.copyRoot,
      liveRoot: cfg.liveRoot, baseline: baselineStr,
      expectedAdditions: cfg.expectedAdditions,
      expectedSectionAdditions: cfg.expectedSectionAdditions,
      note: "PENDING", verificationSummary: "PENDING",
      advanceRotationAuthorization: { authorized: false, rotation: cfg.rotation, archiveOrder: cfg.mergeId },
    };
    writeJson(authPath, auth);
    console.log("OK (dryrun): base input + PENDING auth.json written; fill auth.json from Landing's authorization, then --real");
    return;
  }

  // --real: read the filled auth.json from disk; never write it.
  const auth = readJson(authPath, "filled auth.json");
  requireFields(auth, AUTH_KEYS, "auth.json");
  for (const f of ["authorizer", "channel", "authorizedAt", "taskId", "expectedNewBaseline"]) {
    if (!auth[f] || auth[f] === "PENDING") {
      fail(`auth.json field ${f} is PENDING — real mode needs Landing's filled authorization on disk; refusing to assemble, auth.json untouched`);
    }
  }
  const mismatches: string[] = [];
  if (auth.mergeId !== cfg.mergeId) mismatches.push(`mergeId auth=${auth.mergeId} config=${cfg.mergeId}`);
  if (auth.runId !== cfg.runId) mismatches.push(`runId auth=${auth.runId} config=${cfg.runId}`);
  if (auth.filingHeading !== cfg.filingHeading) mismatches.push(`filingHeading auth=${auth.filingHeading} config=${cfg.filingHeading}`);
  if (auth.copyRoot !== cfg.copyRoot) mismatches.push("copyRoot differs between auth.json and config");
  if (auth.liveRoot !== cfg.liveRoot) mismatches.push("liveRoot differs between auth.json and config");
  if (auth.baseline !== baselineStr) mismatches.push(`baseline auth=${auth.baseline} config=${baselineStr}`);
  if (JSON.stringify(auth.expectedAdditions) !== JSON.stringify(cfg.expectedAdditions)) {
    mismatches.push("expectedAdditions differ between auth.json and config");
  }
  if (JSON.stringify(auth.expectedSectionAdditions) !== JSON.stringify(cfg.expectedSectionAdditions)) {
    mismatches.push("expectedSectionAdditions differ between auth.json and config");
  }
  if (mismatches.length) {
    fail(`auth.json/config mismatch (claimed set or figures moved since authorization?): ${mismatches.join("; ")}`);
  }
  const authorization: Record<string, any> = {};
  for (const f of SIX_FIELDS) authorization[f] = auth[f];
  const final: Record<string, any> = {
    authorization, baseline: cfg.baseline,
    carryForwardResume: cfg.carryForwardResume,
    claimedFiles: cfg.claimedFiles, copyRoot: cfg.copyRoot,
    dryRun: false, expectedAdditions: cfg.expectedAdditions,
    expectedSectionAdditions: cfg.expectedSectionAdditions,
    liveRoot: cfg.liveRoot, mergeId: cfg.mergeId,
    resumeDir: cfg.resumeDir, runTier1: cfg.runTier1,
    tier1ChangedFiles, typecheck: cfg.typecheck, workDir: cfg.workDir,
    ...(staleBaselineOptOutReason !== undefined ? { staleBaselineOptOutReason } : {}),
      ...(freezeStateDir !== undefined ? { freezeStateDir } : {}),
      ...(mainBreakageIncidentId !== undefined ? { mainBreakageIncidentId } : {}),
  };
  const keys = Object.keys(final).sort();
  const expectedKeys = [...INPUT_KEYS,
    ...(staleBaselineOptOutReason !== undefined ? ["staleBaselineOptOutReason"] : []),
    ...(freezeStateDir !== undefined ? ["freezeStateDir"] : []),
    ...(mainBreakageIncidentId !== undefined ? ["mainBreakageIncidentId"] : [])];
  if (JSON.stringify(keys) !== JSON.stringify([...expectedKeys].sort())) {
    fail(`final input key set is wrong: ${keys.join(",")}`);
  }
  writeJson(join(outDir, `input-${cfg.runId}.json`), final);
  console.log("OK (real): final input assembled from filled auth.json on disk; auth.json untouched");
}

main();
