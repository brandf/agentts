// File-watch trap test workflow (PM 2026-12-23e slice 5).
// Modes: basic/mock (baseline change, expected-hash
// match, appearance after background write), timeout
// (bound expires named, polls bounded — no busy-spin),
// hostile (battery of refused specs caught by name
// around a clean watch), direct-hostile (direct trap()
// garbage caught), kill (long watch started, driver
// SIGKILLed mid-wait — restart resumes the journaled
// deadline, change-while-dead seen, terminal once).
import {
  exec,
  fileWatch,
  type FileWatchResult,
  type FileWatchSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FileWatchInput {
  mode: string;
  label: string;
  path: string;
  path2: string;
  dirPath: string;
  secretPath: string;
  bigPath: string;
  beforeHash: string;
  afterHash: string;
}
export interface FileWatchOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { reason?: string };
    return `${label} UNEXPECTED-OK ${JSON.stringify(r?.reason ?? r).slice(0, 80)}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

function describe(r: FileWatchResult): string {
  return `${r.name}:${r.reason}:changed=${r.changed}` +
    `:timedOut=${r.timedOut}:exists=${r.exists}` +
    `:hash=${r.hash?.slice(0, 8) ?? null}` +
    `:prev=${r.previousHash?.slice(0, 8) ?? null}` +
    `:size=${r.size}:polls=${r.polls}:waited=${r.waitedMs}`;
}

export default function run(input: FileWatchInput): FileWatchOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    // File already differs from the baseline: change seen.
    const changed = fileWatch(
      { name: "edit", path: input.path, timeoutMs: 2000, pollMs: 50, baselineHash: input.beforeHash });
    lines.push(describe(changed));
    // Expected hash already present: hash-matched.
    const matched = fileWatch(
      { name: "exact", path: input.path, timeoutMs: 2000, pollMs: 50, expectedHash: input.afterHash });
    lines.push(describe(matched));
    // Appearance: neither hash — initial state captured
    // (missing), background writer creates it mid-wait.
    let appeared: FileWatchResult;
    if (input.mode === "mock") {
      // Mock exec is canned (never runs), so the mock leg
      // pre-creates the file and watches against a baseline.
      appeared = fileWatch(
        { name: "appear", path: input.path2, timeoutMs: 5000, pollMs: 50, baselineHash: input.beforeHash });
    } else {
      exec({ cmd: "sh", args: ["-c", `(sleep 0.3; printf appeared > '${input.path2}') >/dev/null 2>&1 </dev/null & printf armed`] });
      appeared = fileWatch(
        { name: "appear", path: input.path2, timeoutMs: 5000, pollMs: 50 });
    }
    lines.push(describe(appeared));
    return { value: `${input.mode}:${describe(changed)}|${describe(matched)}|${describe(appeared)}`, lines };
  }
  if (input.mode === "timeout") {
    // Baseline is the current hash and nothing changes:
    // the bound expires named, polls stay bounded.
    const r = fileWatch(
      { name: "still", path: input.path, timeoutMs: 400, pollMs: 100, baselineHash: input.afterHash });
    lines.push(describe(r));
    return { value: `timeout:${describe(r)}`, lines };
  }
  if (input.mode === "hostile") {
    const p = input.path;
    lines.push(attempt("timeout-neg", () => fileWatch(
      { name: "h1", path: p, timeoutMs: -1 })));
    lines.push(attempt("timeout-over", () => fileWatch(
      { name: "h2", path: p, timeoutMs: 60001 })));
    lines.push(attempt("timeout-fraction", () => fileWatch(
      { name: "h3", path: p, timeoutMs: 1.5 })));
    lines.push(attempt("poll-zero", () => fileWatch(
      { name: "h4", path: p, timeoutMs: 100, pollMs: 0 })));
    lines.push(attempt("poll-over", () => fileWatch(
      { name: "h5", path: p, timeoutMs: 100, pollMs: 5001 })));
    lines.push(attempt("hash-short", () => fileWatch(
      { name: "h6", path: p, timeoutMs: 100, expectedHash: "abc" })));
    lines.push(attempt("hash-upper", () => fileWatch(
      { name: "h7", path: p, timeoutMs: 100, expectedHash: input.afterHash.toUpperCase() })));
    lines.push(attempt("both-hashes", () => fileWatch(
      { name: "h8", path: p, timeoutMs: 100, expectedHash: input.afterHash, baselineHash: input.beforeHash })));
    lines.push(attempt("path-empty", () => fileWatch(
      { name: "h9", path: "", timeoutMs: 100 })));
    lines.push(attempt("path-oversized", () => fileWatch(
      { name: "h10", path: "x".repeat(1025), timeoutMs: 100 })));
    lines.push(attempt("path-directory", () => fileWatch(
      { name: "h11", path: input.dirPath, timeoutMs: 100 })));
    lines.push(attempt("path-oversized-file", () => fileWatch(
      { name: "h12", path: input.bigPath, timeoutMs: 100 })));
    lines.push(attempt("secret-name", () => fileWatch(
      { name: "apiKey", path: p, timeoutMs: 100 })));
    lines.push(attempt("secret-field", () => fileWatch({
      name: "h13", path: p, timeoutMs: 100, password: "y",
    } as unknown as FileWatchSpec)));
    lines.push(attempt("secret-path", () => fileWatch(
      { name: "h14", path: input.secretPath, timeoutMs: 100 })));
    lines.push(attempt("unknown-field", () => fileWatch({
      name: "h15", path: p, timeoutMs: 100, retries: 3,
    } as unknown as FileWatchSpec)));
    const clean = fileWatch(
      { name: "hostile", path: p, timeoutMs: 2000, pollMs: 50, expectedHash: input.afterHash });
    lines.push(`clean ${describe(clean)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-garbage", () =>
      trap<FileWatchSpec, FileWatchResult>("fileWatch", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FileWatchSpec, FileWatchResult>("fileWatch", {
        name: "d1", path: input.path, timeoutMs: 100, apiToken: "y",
      })));
    lines.push(attempt("direct-bad-timeout", () =>
      trap<FileWatchSpec, FileWatchResult>("fileWatch", {
        name: "d2", path: input.path, timeoutMs: 999999,
      })));
    const clean = fileWatch(
      { name: "direct", path: input.path, timeoutMs: 2000, expectedHash: input.afterHash });
    lines.push(`clean ${describe(clean)}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    // Long bound, baseline is current content: the driver
    // is SIGKILLed mid-wait, the file changes while it is
    // dead, restart resumes the journaled deadline.
    const r = fileWatch(
      { name: "kill", path: input.path, timeoutMs: 30000, pollMs: 100, baselineHash: input.beforeHash });
    lines.push(describe(r));
    return { value: `kill:${describe(r)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
