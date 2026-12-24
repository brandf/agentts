// rabin-karp trap test workflow (PM
// 2026-12-23r slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  rabinKarp,
  type RabinKarpResult,
  type RabinKarpSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RabinKarpInput { mode: string; label: string }
export interface RabinKarpOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RabinKarpResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:patterns=${r.patterns.join(";") || "-"}:scans=${r.scans.join(";") || "-"}`;
}

export default function run(
  input: RabinKarpInput,
): RabinKarpOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(rabinKarp({ name: "find", op: "configure", pattern: "ana" })));
    lines.push(describe(rabinKarp({ name: "find", op: "scan", text: "banana" })));
    lines.push(describe(rabinKarp({ name: "find", op: "scan", text: "adhana" })));
    lines.push(describe(rabinKarp({ name: "find", op: "scan", text: "xyz" })));
    lines.push(describe(rabinKarp({ name: "find", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(rabinKarp({ name: "find", op: "configure", pattern: "ana" })));
    lines.push(attempt("bad-op", () => rabinKarp({ name: "find", op: "peek" } as unknown as RabinKarpSpec)));
    lines.push(attempt("reconfigure", () => rabinKarp({ name: "find", op: "configure", pattern: "na" })));
    lines.push(attempt("scan-before-configure", () => rabinKarp({ name: "fresh", op: "scan", text: "banana" })));
    lines.push(attempt("empty-text", () => rabinKarp({ name: "find", op: "scan", text: "" })));
    lines.push(attempt("bad-charset-text", () => rabinKarp({ name: "find", op: "scan", text: "a b" })));
    lines.push(attempt("pattern-on-scan", () => rabinKarp({ name: "find", op: "scan", text: "banana", pattern: "ana" })));
    lines.push(attempt("secret-name", () => rabinKarp({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => rabinKarp({ name: "find", op: "status", password: "x" } as unknown as RabinKarpSpec)));
    lines.push(attempt("unknown-field", () => rabinKarp({ name: "find", op: "status", retries: 3 } as unknown as RabinKarpSpec)));
    lines.push(`clean ${describe(rabinKarp({ name: "find", op: "scan", text: "banana" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(rabinKarp({ name: "find", op: "configure", pattern: "ana" })));
    lines.push(attempt("direct-garbage", () =>
      trap<RabinKarpSpec, RabinKarpResult>("rabinKarp", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RabinKarpSpec, RabinKarpResult>("rabinKarp", { name: "find", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-text-garbage", () =>
      trap<RabinKarpSpec, RabinKarpResult>("rabinKarp", { name: "find", op: "scan", text: 42 })));
    lines.push(`clean ${describe(rabinKarp({ name: "find", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(rabinKarp({ name: "find", op: "configure", pattern: "ana" })));
    lines.push(describe(rabinKarp({ name: "find", op: "scan", text: "banana" })));
    const g = gate({ question: "finish rabin-karp?" });
    const status = rabinKarp({ name: "find", op: "scan", text: "adhana" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
