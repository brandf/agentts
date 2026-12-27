// addressability-ratio trap test workflow (sequence 2026-12-25bv slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  addressabilityRatio,
  type AddressabilityRatioResult,
  type AddressabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AddressabilityRatioInput { mode: string; label: string }
export interface AddressabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AddressabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AddressabilityRatioInput,
): AddressabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(addressabilityRatio({ name: "main", op: "configure", addressabilityfigures: [840, 1000, 510] })));
    lines.push(describe(addressabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(addressabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(addressabilityRatio({ name: "main", op: "configure", addressabilityfigures: [840, 1000, 510] })));
    lines.push(attempt("bad-op", () => addressabilityRatio({ name: "main", op: "peek" } as unknown as AddressabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => addressabilityRatio({ name: "main", op: "configure", addressabilityfigures: [840, 1000, 510] })));
    lines.push(attempt("query-before-configure", () => addressabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-addressabilityfigures", () => addressabilityRatio({ name: "other", op: "configure", addressabilityfigures: [] } as unknown as AddressabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => addressabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as AddressabilityRatioSpec)));
    lines.push(attempt("addressabilityfigures-on-query", () => addressabilityRatio({ name: "main", op: "query", addressabilityfigures: [840, 1000, 510], probe: 1 } as unknown as AddressabilityRatioSpec)));
    lines.push(attempt("secret-name", () => addressabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => addressabilityRatio({ name: "main", op: "status", password: "x" } as unknown as AddressabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => addressabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as AddressabilityRatioSpec)));
    lines.push(`clean ${describe(addressabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(addressabilityRatio({ name: "main", op: "configure", addressabilityfigures: [840, 1000, 510] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AddressabilityRatioSpec, AddressabilityRatioResult>("addressabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AddressabilityRatioSpec, AddressabilityRatioResult>("addressabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-addressabilityfigures", () =>
      trap<AddressabilityRatioSpec, AddressabilityRatioResult>("addressabilityRatio", { name: "other", op: "configure", addressabilityfigures: [] })));
    lines.push(`clean ${describe(addressabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(addressabilityRatio({ name: "main", op: "configure", addressabilityfigures: [840, 1000, 510] })));
    const g = gate({ question: "finish addressability-ratio?" });
    const status = addressabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
