// Quota trap test workflow (PM
// 2026-12-23i slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  quota,
  type QuotaResult,
  type QuotaSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface QuotaInput { mode: string; label: string }
export interface QuotaOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: QuotaResult): string {
  return `${r.name}:${r.op}:${r.status}:limit=${r.limit}:used=${r.used}` +
    `:remaining=${r.remaining}:amount=${r.amount}`;
}

export default function run(
  input: QuotaInput,
): QuotaOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const first = quota({ name: "calls", op: "define", limit: 10 });
    lines.push(describe(first));
    lines.push(describe(quota({ name: "calls", op: "consume", amount: 4 })));
    lines.push(describe(quota({ name: "calls", op: "consume", amount: 6 })));
    lines.push(describe(quota({ name: "calls", op: "refund", amount: 3 })));
    lines.push(describe(quota({ name: "calls", op: "status" })));
    return { value: `${input.mode}:${describe(first)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(quota({ name: "calls", op: "define", limit: 10 })));
    lines.push(describe(quota({ name: "calls", op: "consume", amount: 4 })));
    lines.push(attempt("bad-op", () => quota(
      { name: "calls", op: "peek" } as unknown as QuotaSpec)));
    lines.push(attempt("over-quota", () => quota(
      { name: "calls", op: "consume", amount: 7 })));
    lines.push(attempt("over-refund", () => quota(
      { name: "calls", op: "refund", amount: 5 })));
    lines.push(attempt("define-drift", () => quota(
      { name: "calls", op: "define", limit: 20 })));
    lines.push(attempt("undefined-consume", () => quota(
      { name: "ghost", op: "consume", amount: 1 })));
    lines.push(attempt("bad-amount", () => quota(
      { name: "calls", op: "consume", amount: 0 })));
    lines.push(attempt("bad-limit", () => quota(
      { name: "other", op: "define", limit: -1 })));
    lines.push(attempt("secret-name", () => quota(
      { name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => quota(
      { name: "calls", op: "status",
        password: "x" } as unknown as QuotaSpec)));
    lines.push(attempt("unknown-field", () => quota(
      { name: "calls", op: "status",
        retries: 3 } as unknown as QuotaSpec)));
    lines.push(attempt("amount-on-status", () => quota(
      { name: "calls", op: "status", amount: 1 })));
    lines.push(`clean ${describe(quota(
      { name: "calls", op: "consume", amount: 6 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(quota({ name: "calls", op: "define", limit: 10 })));
    lines.push(describe(quota({ name: "calls", op: "consume", amount: 4 })));
    lines.push(attempt("direct-garbage", () =>
      trap<QuotaSpec, QuotaResult>("quota", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<QuotaSpec, QuotaResult>("quota", {
        name: "calls", op: "status", apiToken: "y",
      })));
    lines.push(attempt("direct-over", () =>
      trap<QuotaSpec, QuotaResult>("quota", {
        name: "calls", op: "consume", amount: 99,
      })));
    lines.push(`clean ${describe(quota(
      { name: "calls", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(quota({ name: "calls", op: "define", limit: 10 })));
    lines.push(describe(quota({ name: "calls", op: "consume", amount: 3 })));
    const g = gate({ question: "finish quota?" });
    lines.push(describe(quota({ name: "calls", op: "consume", amount: 2 })));
    const status = quota({ name: "calls", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
