// CRDT-counter trap test workflow (PM
// 2026-12-23k slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  crdtCounter,
  type CrdtCounterResult,
  type CrdtCounterSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CrdtCounterInput { mode: string; label: string }
export interface CrdtCounterOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CrdtCounterResult): string {
  const counts = Object.keys(r.counts).sort()
    .map((k) => `${k}=${r.counts[k]}`).join("+") || "-";
  return `${r.name}:${r.op}:${r.status}:replica=${r.replica ?? "-"}:amount=${r.amount ?? "-"}:counts=${counts}:total=${r.total}:replicas=${r.replicas}:changed=${r.changed}`;
}

export default function run(
  input: CrdtCounterInput,
): CrdtCounterOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(crdtCounter({ name: "counter", op: "increment", replica: "ada", amount: 2 })));
    lines.push(describe(crdtCounter({ name: "counter", op: "increment", replica: "bob", amount: 3 })));
    lines.push(describe(crdtCounter({ name: "counter", op: "increment", replica: "ada" })));
    lines.push(describe(crdtCounter({ name: "counter", op: "merge", counts: { ada: 3, bob: 5, cy: 2 } })));
    lines.push(describe(crdtCounter({ name: "counter", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(crdtCounter({ name: "counter", op: "increment", replica: "ada", amount: 2 })));
    lines.push(attempt("bad-op", () => crdtCounter(
      { name: "counter", op: "peek" } as unknown as CrdtCounterSpec)));
    lines.push(attempt("amount-zero", () => crdtCounter({ name: "counter", op: "increment", replica: "bob", amount: 0 })));
    lines.push(attempt("regression", () => crdtCounter({ name: "counter", op: "merge", counts: { ada: 1 } })));
    lines.push(attempt("counts-on-increment", () => crdtCounter({ name: "counter", op: "increment", replica: "bob", counts: { bob: 1 } })));
    lines.push(attempt("replica-on-status", () => crdtCounter({ name: "counter", op: "status", replica: "ada" })));
    lines.push(attempt("secret-replica", () => crdtCounter({ name: "counter", op: "merge", counts: { apiKey: 1 } })));
    lines.push(attempt("secret-name", () => crdtCounter({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => crdtCounter(
      { name: "counter", op: "status", password: "x" } as unknown as CrdtCounterSpec)));
    lines.push(attempt("unknown-field", () => crdtCounter(
      { name: "counter", op: "status", retries: 3 } as unknown as CrdtCounterSpec)));
    lines.push(`clean ${describe(crdtCounter({ name: "counter", op: "merge", counts: { ada: 2, bob: 4 } }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(crdtCounter({ name: "counter", op: "increment", replica: "ada", amount: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<CrdtCounterSpec, CrdtCounterResult>("crdtCounter", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CrdtCounterSpec, CrdtCounterResult>("crdtCounter", { name: "counter", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-amount-garbage", () =>
      trap<CrdtCounterSpec, CrdtCounterResult>("crdtCounter", { name: "counter", op: "increment", replica: "bob", amount: "many" })));
    lines.push(`clean ${describe(crdtCounter({ name: "counter", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(crdtCounter({ name: "counter", op: "increment", replica: "ada", amount: 2 })));
    const g = gate({ question: "finish crdt-counter?" });
    lines.push(describe(crdtCounter({ name: "counter", op: "increment", replica: "bob", amount: 3 })));
    const status = crdtCounter({ name: "counter", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
