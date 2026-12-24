// Log-replication trap test workflow (PM
// 2026-12-23k slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  logReplication,
  type LogReplicationResult,
  type LogReplicationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LogReplicationInput { mode: string; label: string }
export interface LogReplicationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LogReplicationResult): string {
  const followers = Object.keys(r.followers).sort()
    .map((k) => `${k}=${r.followers[k]}`).join("+") || "-";
  return `${r.name}:${r.op}:${r.status}:entry=${r.entry ?? "-"}:follower=${r.follower ?? "-"}:index=${r.index ?? "-"}:entries=${r.entries}:commitIndex=${r.commitIndex}:followers=${followers}:lag=${r.lag}`;
}

export default function run(
  input: LogReplicationInput,
): LogReplicationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(logReplication({ name: "log", op: "append", entry: "alpha" })));
    lines.push(describe(logReplication({ name: "log", op: "append", entry: "beta" })));
    lines.push(describe(logReplication({ name: "log", op: "append", entry: "gamma" })));
    lines.push(describe(logReplication({ name: "log", op: "replicate", follower: "ada", index: 1 })));
    lines.push(describe(logReplication({ name: "log", op: "replicate", follower: "ada", index: 2 })));
    lines.push(describe(logReplication({ name: "log", op: "replicate", follower: "bob", index: 1 })));
    lines.push(describe(logReplication({ name: "log", op: "commit", index: 2 })));
    lines.push(describe(logReplication({ name: "log", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(logReplication({ name: "log", op: "append", entry: "alpha" })));
    lines.push(describe(logReplication({ name: "log", op: "append", entry: "beta" })));
    lines.push(attempt("bad-op", () => logReplication(
      { name: "log", op: "peek" } as unknown as LogReplicationSpec)));
    lines.push(attempt("gap", () => logReplication({ name: "log", op: "replicate", follower: "ada", index: 2 })));
    lines.push(attempt("beyond-log", () => logReplication({ name: "log", op: "replicate", follower: "bob", index: 3 })));
    lines.push(attempt("unreplicated-commit", () => logReplication({ name: "log", op: "commit", index: 1 })));
    lines.push(attempt("entry-on-status", () => logReplication({ name: "log", op: "status", entry: "alpha" })));
    lines.push(attempt("secret-name", () => logReplication({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => logReplication(
      { name: "log", op: "status", password: "x" } as unknown as LogReplicationSpec)));
    lines.push(attempt("unknown-field", () => logReplication(
      { name: "log", op: "status", retries: 3 } as unknown as LogReplicationSpec)));
    lines.push(`clean ${describe(logReplication({ name: "log", op: "replicate", follower: "ada", index: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(logReplication({ name: "log", op: "append", entry: "alpha" })));
    lines.push(attempt("direct-garbage", () =>
      trap<LogReplicationSpec, LogReplicationResult>("logReplication", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LogReplicationSpec, LogReplicationResult>("logReplication", { name: "log", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-index-garbage", () =>
      trap<LogReplicationSpec, LogReplicationResult>("logReplication", { name: "log", op: "replicate", follower: "ada", index: "one" })));
    lines.push(`clean ${describe(logReplication({ name: "log", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(logReplication({ name: "log", op: "append", entry: "alpha" })));
    const g = gate({ question: "finish log-replication?" });
    lines.push(describe(logReplication({ name: "log", op: "replicate", follower: "ada", index: 1 })));
    const status = logReplication({ name: "log", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
