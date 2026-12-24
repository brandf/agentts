// HyperLogLog trap test workflow (PM
// 2026-12-23j slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hyperLogLog,
  type HyperLogLogResult,
  type HyperLogLogSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HyperLogLogInput { mode: string; label: string }
export interface HyperLogLogOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function fmt(v: number | null): string {
  return v === null ? "null" : v.toFixed(2);
}
function describe(r: HyperLogLogResult): string {
  return `${r.name}:${r.op}:${r.status}:item=${r.item}:items=${r.items}:estimate=${fmt(r.estimate)}:registersUsed=${r.registersUsed}`;
}

export default function run(
  input: HyperLogLogInput,
): HyperLogLogOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hyperLogLog({ name: "visitors", op: "add", item: "alpha" })));
    lines.push(describe(hyperLogLog({ name: "visitors", op: "add", item: "beta" })));
    lines.push(describe(hyperLogLog({ name: "visitors", op: "add", item: "gamma" })));
    lines.push(describe(hyperLogLog({ name: "visitors", op: "estimate" })));
    lines.push(describe(hyperLogLog({ name: "visitors", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hyperLogLog({ name: "visitors", op: "add", item: "alpha" })));
    lines.push(attempt("bad-op", () => hyperLogLog(
      { name: "visitors", op: "peek" } as unknown as HyperLogLogSpec)));
    lines.push(attempt("add-missing-item", () => hyperLogLog({ name: "visitors", op: "add" })));
    lines.push(attempt("item-on-estimate", () => hyperLogLog({ name: "visitors", op: "estimate", item: "alpha" })));
    lines.push(attempt("item-on-status", () => hyperLogLog({ name: "visitors", op: "status", item: "alpha" })));
    lines.push(attempt("secret-name", () => hyperLogLog({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hyperLogLog(
      { name: "visitors", op: "status", password: "x" } as unknown as HyperLogLogSpec)));
    lines.push(attempt("unknown-field", () => hyperLogLog(
      { name: "visitors", op: "status", retries: 3 } as unknown as HyperLogLogSpec)));
    lines.push(`clean ${describe(hyperLogLog({ name: "visitors", op: "estimate" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hyperLogLog({ name: "visitors", op: "add", item: "alpha" })));
    lines.push(attempt("direct-garbage", () =>
      trap<HyperLogLogSpec, HyperLogLogResult>("hyperLogLog", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HyperLogLogSpec, HyperLogLogResult>("hyperLogLog", { name: "visitors", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-missing-item", () =>
      trap<HyperLogLogSpec, HyperLogLogResult>("hyperLogLog", { name: "visitors", op: "add" })));
    lines.push(`clean ${describe(hyperLogLog({ name: "visitors", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hyperLogLog({ name: "visitors", op: "add", item: "alpha" })));
    const g = gate({ question: "finish hyperloglog?" });
    lines.push(describe(hyperLogLog({ name: "visitors", op: "add", item: "beta" })));
    const status = hyperLogLog({ name: "visitors", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
