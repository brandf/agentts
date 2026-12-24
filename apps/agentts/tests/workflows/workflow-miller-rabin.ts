// miller-rabin trap test workflow (PM
// 2026-12-23z slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  millerRabin,
  type MillerRabinResult,
  type MillerRabinSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MillerRabinInput { mode: string; label: string }
export interface MillerRabinOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MillerRabinResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MillerRabinInput,
): MillerRabinOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(millerRabin({ name: "main", op: "configure", candidates: [561, 2047, 97, 7919] })));
    lines.push(describe(millerRabin({ name: "main", op: "compute" })));
    lines.push(describe(millerRabin({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(millerRabin({ name: "main", op: "configure", candidates: [561, 2047, 97, 7919] })));
    lines.push(attempt("bad-op", () => millerRabin({ name: "main", op: "peek" } as unknown as MillerRabinSpec)));
    lines.push(attempt("reconfigure", () => millerRabin({ name: "main", op: "configure", candidates: [2] })));
    lines.push(attempt("compute-before-configure", () => millerRabin({ name: "fresh", op: "compute" })));
    lines.push(attempt("bad-candidate", () => millerRabin({ name: "other", op: "configure", candidates: [-7] })));
    lines.push(attempt("empty-candidates", () => millerRabin({ name: "other", op: "configure", candidates: [] })));
    lines.push(attempt("candidates-on-compute", () => millerRabin({ name: "main", op: "compute", candidates: [2] })));
    lines.push(attempt("secret-name", () => millerRabin({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => millerRabin({ name: "main", op: "status", password: "x" } as unknown as MillerRabinSpec)));
    lines.push(attempt("unknown-field", () => millerRabin({ name: "main", op: "status", retries: 3 } as unknown as MillerRabinSpec)));
    lines.push(`clean ${describe(millerRabin({ name: "main", op: "compute" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(millerRabin({ name: "main", op: "configure", candidates: [561, 2047, 97, 7919] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MillerRabinSpec, MillerRabinResult>("millerRabin", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MillerRabinSpec, MillerRabinResult>("millerRabin", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-candidate", () =>
      trap<MillerRabinSpec, MillerRabinResult>("millerRabin", { name: "other", op: "configure", candidates: [-7] })));
    lines.push(`clean ${describe(millerRabin({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(millerRabin({ name: "main", op: "configure", candidates: [561, 2047, 97, 7919] })));
    const g = gate({ question: "finish miller-rabin?" });
    const status = millerRabin({ name: "main", op: "compute" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
