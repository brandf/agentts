// xor-filter trap test workflow (PM
// 2026-12-24h slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  xorFilter,
  type XorFilterResult,
  type XorFilterSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface XorFilterInput { mode: string; label: string }
export interface XorFilterOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: XorFilterResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: XorFilterInput,
): XorFilterOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(xorFilter({ name: "main", op: "configure", keys: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"] })));
    lines.push(describe(xorFilter({ name: "main", op: "query", probe: "alpha" })));
    lines.push(describe(xorFilter({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(xorFilter({ name: "main", op: "configure", keys: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"] })));
    lines.push(attempt("bad-op", () => xorFilter({ name: "main", op: "peek" } as unknown as XorFilterSpec)));
    lines.push(attempt("reconfigure", () => xorFilter({ name: "main", op: "configure", keys: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"] })));
    lines.push(attempt("query-before-configure", () => xorFilter({ name: "fresh", op: "query", probe: "alpha" })));
    lines.push(attempt("bad-keys", () => xorFilter({ name: "other", op: "configure", keys: ["alpha", "alpha"] })));
    lines.push(attempt("bad-probe", () => xorFilter({ name: "main", op: "query", probe: "Bad Key!" })));
    lines.push(attempt("keys-on-query", () => xorFilter({ name: "main", op: "query", keys: ["alpha", "beta"], probe: "alpha" })));
    lines.push(attempt("secret-name", () => xorFilter({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => xorFilter({ name: "main", op: "status", password: "x" } as unknown as XorFilterSpec)));
    lines.push(attempt("unknown-field", () => xorFilter({ name: "main", op: "status", retries: 3 } as unknown as XorFilterSpec)));
    lines.push(`clean ${describe(xorFilter({ name: "main", op: "query", probe: "alpha" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(xorFilter({ name: "main", op: "configure", keys: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<XorFilterSpec, XorFilterResult>("xorFilter", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<XorFilterSpec, XorFilterResult>("xorFilter", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-keys", () =>
      trap<XorFilterSpec, XorFilterResult>("xorFilter", { name: "other", op: "configure", keys: ["alpha", "alpha"] })));
    lines.push(`clean ${describe(xorFilter({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(xorFilter({ name: "main", op: "configure", keys: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"] })));
    const g = gate({ question: "finish xor-filter?" });
    const status = xorFilter({ name: "main", op: "query", probe: "alpha" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
