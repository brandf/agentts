// net-reproductive-rate trap test workflow (sequence 2026-12-25v slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  netReproductiveRate,
  type NetReproductiveRateResult,
  type NetReproductiveRateSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NetReproductiveRateInput { mode: string; label: string }
export interface NetReproductiveRateOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NetReproductiveRateResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NetReproductiveRateInput,
): NetReproductiveRateOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(netReproductiveRate({ name: "main", op: "configure", schedule: [1, 0, 0.8, 2, 0.5, 3, 0.2, 1] })));
    lines.push(describe(netReproductiveRate({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(netReproductiveRate({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(netReproductiveRate({ name: "main", op: "configure", schedule: [1, 0, 0.8, 2, 0.5, 3, 0.2, 1] })));
    lines.push(attempt("bad-op", () => netReproductiveRate({ name: "main", op: "peek" } as unknown as NetReproductiveRateSpec)));
    lines.push(attempt("reconfigure", () => netReproductiveRate({ name: "main", op: "configure", schedule: [1, 0, 0.8, 2, 0.5, 3, 0.2, 1] })));
    lines.push(attempt("query-before-configure", () => netReproductiveRate({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-schedule", () => netReproductiveRate({ name: "other", op: "configure", schedule: [] } as unknown as NetReproductiveRateSpec)));
    lines.push(attempt("bad-probe", () => netReproductiveRate({ name: "main", op: "query", probe: 0 } as unknown as NetReproductiveRateSpec)));
    lines.push(attempt("schedule-on-query", () => netReproductiveRate({ name: "main", op: "query", schedule: [1, 0, 0.8, 2, 0.5, 3, 0.2, 1], probe: 1 } as unknown as NetReproductiveRateSpec)));
    lines.push(attempt("secret-name", () => netReproductiveRate({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => netReproductiveRate({ name: "main", op: "status", password: "x" } as unknown as NetReproductiveRateSpec)));
    lines.push(attempt("unknown-field", () => netReproductiveRate({ name: "main", op: "status", retries: 3 } as unknown as NetReproductiveRateSpec)));
    lines.push(`clean ${describe(netReproductiveRate({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(netReproductiveRate({ name: "main", op: "configure", schedule: [1, 0, 0.8, 2, 0.5, 3, 0.2, 1] })));
    lines.push(attempt("direct-garbage", () =>
      trap<NetReproductiveRateSpec, NetReproductiveRateResult>("netReproductiveRate", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NetReproductiveRateSpec, NetReproductiveRateResult>("netReproductiveRate", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-schedule", () =>
      trap<NetReproductiveRateSpec, NetReproductiveRateResult>("netReproductiveRate", { name: "other", op: "configure", schedule: [] })));
    lines.push(`clean ${describe(netReproductiveRate({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(netReproductiveRate({ name: "main", op: "configure", schedule: [1, 0, 0.8, 2, 0.5, 3, 0.2, 1] })));
    const g = gate({ question: "finish net-reproductive-rate?" });
    const status = netReproductiveRate({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
