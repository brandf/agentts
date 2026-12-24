// extended-euclid trap test workflow (PM
// 2026-12-23z slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  extendedEuclid,
  type ExtendedEuclidResult,
  type ExtendedEuclidSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ExtendedEuclidInput { mode: string; label: string }
export interface ExtendedEuclidOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ExtendedEuclidResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ExtendedEuclidInput,
): ExtendedEuclidOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(extendedEuclid({ name: "main", op: "configure", a: 240, b: 46 })));
    lines.push(describe(extendedEuclid({ name: "main", op: "solve" })));
    lines.push(describe(extendedEuclid({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(extendedEuclid({ name: "main", op: "configure", a: 240, b: 46 })));
    lines.push(attempt("bad-op", () => extendedEuclid({ name: "main", op: "peek" } as unknown as ExtendedEuclidSpec)));
    lines.push(attempt("reconfigure", () => extendedEuclid({ name: "main", op: "configure", a: 1, b: 2 })));
    lines.push(attempt("solve-before-configure", () => extendedEuclid({ name: "fresh", op: "solve" })));
    lines.push(attempt("zero-input", () => extendedEuclid({ name: "other", op: "configure", a: 0, b: 5 })));
    lines.push(attempt("bad-input", () => extendedEuclid({ name: "other", op: "configure", a: -1, b: 5 })));
    lines.push(attempt("a-on-solve", () => extendedEuclid({ name: "main", op: "solve", a: 1 })));
    lines.push(attempt("secret-name", () => extendedEuclid({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => extendedEuclid({ name: "main", op: "status", password: "x" } as unknown as ExtendedEuclidSpec)));
    lines.push(attempt("unknown-field", () => extendedEuclid({ name: "main", op: "status", retries: 3 } as unknown as ExtendedEuclidSpec)));
    lines.push(`clean ${describe(extendedEuclid({ name: "main", op: "solve" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(extendedEuclid({ name: "main", op: "configure", a: 240, b: 46 })));
    lines.push(attempt("direct-garbage", () =>
      trap<ExtendedEuclidSpec, ExtendedEuclidResult>("extendedEuclid", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ExtendedEuclidSpec, ExtendedEuclidResult>("extendedEuclid", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-zero-input", () =>
      trap<ExtendedEuclidSpec, ExtendedEuclidResult>("extendedEuclid", { name: "other", op: "configure", a: 0, b: 5 })));
    lines.push(`clean ${describe(extendedEuclid({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(extendedEuclid({ name: "main", op: "configure", a: 240, b: 46 })));
    const g = gate({ question: "finish extended-euclid?" });
    const status = extendedEuclid({ name: "main", op: "solve" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
