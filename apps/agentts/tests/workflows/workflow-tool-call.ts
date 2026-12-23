// Tool-call trap test workflow (PM 2026-12-23b slice 1).
// Modes: basic (one call), retry (flaky tool, maxAttempts 3),
// fail (always-failing tool caught), cache (cache:true call),
// hostile (battery of refused calls caught by name, then one
// clean call), direct-hostile (direct trap() garbage caught),
// kill (tool call, then slow exec — SIGKILL cross-shift leg:
// the journaled tool result must not re-run), mock (one call).
import { exec, toolCall, type ToolCallResult, type ToolCallSpec } from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ToolCallInput {
  mode: string;
  counterFile: string;
  label: string;
}
export interface ToolCallOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { name?: string };
    return `${label} UNEXPECTED-OK ${JSON.stringify(r)}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 160)}`;
  }
}

export default function run(input: ToolCallInput): ToolCallOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const r = toolCall({ tool: "echo-tool", input: { label: input.label, n: 21 } });
    const out = r.output as { label: string; doubled: number };
    return { value: `${r.tool}:${out.label}:${out.doubled}:attempts${r.attempts}:cache${r.cacheHit}`, lines };
  }
  if (input.mode === "retry") {
    const r = toolCall({
      tool: "flaky-tool",
      input: { counterFile: input.counterFile },
      retry: { maxAttempts: 3, backoffMs: 10 },
    });
    const out = r.output as { tries: number };
    return { value: `retry:tries${out.tries}:attempts${r.attempts}`, lines };
  }
  if (input.mode === "fail") {
    lines.push(attempt("fail", () =>
      toolCall({ tool: "fail-tool", input: {}, retry: { maxAttempts: 2 } })));
    return { value: "fail-caught", lines };
  }
  if (input.mode === "cache") {
    const r = toolCall({ tool: "count-tool", input: { counterFile: input.counterFile }, cache: true });
    const out = r.output as { count: number };
    return { value: `cache:count${out.count}:attempts${r.attempts}:hit${r.cacheHit}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("unknown-tool", () => toolCall({ tool: "nope-tool", input: {} })));
    lines.push(attempt("secret-key", () => toolCall({ tool: "echo-tool", input: { apiKey: "x" } })));
    lines.push(attempt("bad-retry", () =>
      toolCall({ tool: "echo-tool", input: {}, retry: { maxAttempts: 99 } })));
    lines.push(attempt("bad-timeout", () =>
      toolCall({ tool: "echo-tool", input: {}, timeoutMs: 0 })));
    const r = toolCall({ tool: "echo-tool", input: { label: "clean", n: 1 } });
    lines.push(`clean ${(r.output as { doubled: number }).doubled}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-unknown-field", () =>
      trap<ToolCallSpec, ToolCallResult>("toolCall", { tool: "echo-tool", input: {}, cmd: "rm -rf /" })));
    lines.push(attempt("direct-bad-tool", () => trap<ToolCallSpec, ToolCallResult>("toolCall", { tool: "../evil", input: {} })));
    lines.push(attempt("direct-secret", () =>
      trap<ToolCallSpec, ToolCallResult>("toolCall", { tool: "echo-tool", input: { nested: { password: "x" } } })));
    const r = toolCall({ tool: "echo-tool", input: { label: "clean", n: 2 } });
    lines.push(`clean ${(r.output as { doubled: number }).doubled}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    const r = toolCall({ tool: "count-tool", input: { counterFile: input.counterFile } });
    const out = r.output as { count: number };
    const slow = exec({
      cmd: "sh",
      args: ["-c", 'sleep 8; printf slow-done'],
    });
    return { value: `kill:count${out.count}:${slow.stdout}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
