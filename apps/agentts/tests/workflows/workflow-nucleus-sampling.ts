// nucleus-sampling trap test workflow (PM
// 2026-12-24h slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  nucleusSampling,
  type NucleusSamplingResult,
  type NucleusSamplingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NucleusSamplingInput { mode: string; label: string }
export interface NucleusSamplingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NucleusSamplingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NucleusSamplingInput,
): NucleusSamplingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(nucleusSampling({ name: "main", op: "configure", tokens: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"], logits: [3, 2, 1, 0, -1, 0.5], topP: 0.9 })));
    lines.push(describe(nucleusSampling({ name: "main", op: "query", probe: "gamma" })));
    lines.push(describe(nucleusSampling({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(nucleusSampling({ name: "main", op: "configure", tokens: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"], logits: [3, 2, 1, 0, -1, 0.5], topP: 0.9 })));
    lines.push(attempt("bad-op", () => nucleusSampling({ name: "main", op: "peek" } as unknown as NucleusSamplingSpec)));
    lines.push(attempt("reconfigure", () => nucleusSampling({ name: "main", op: "configure", tokens: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"], logits: [3, 2, 1, 0, -1, 0.5], topP: 0.9 })));
    lines.push(attempt("query-before-configure", () => nucleusSampling({ name: "fresh", op: "query", probe: "gamma" })));
    lines.push(attempt("bad-tokens", () => nucleusSampling({ name: "other", op: "configure", tokens: ["alpha", "alpha"], logits: [1, 2], topP: 0.9 })));
    lines.push(attempt("bad-logits", () => nucleusSampling({ name: "other", op: "configure", tokens: ["alpha", "beta"], logits: [1], topP: 0.9 })));
    lines.push(attempt("bad-top-p", () => nucleusSampling({ name: "other", op: "configure", tokens: ["alpha", "beta"], logits: [1, 2], topP: 1.5 })));
    lines.push(attempt("bad-probe", () => nucleusSampling({ name: "main", op: "query", probe: "omega" })));
    lines.push(attempt("tokens-on-query", () => nucleusSampling({ name: "main", op: "query", tokens: ["alpha", "beta"], probe: "gamma" })));
    lines.push(attempt("secret-name", () => nucleusSampling({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => nucleusSampling({ name: "main", op: "status", password: "x" } as unknown as NucleusSamplingSpec)));
    lines.push(attempt("unknown-field", () => nucleusSampling({ name: "main", op: "status", retries: 3 } as unknown as NucleusSamplingSpec)));
    lines.push(`clean ${describe(nucleusSampling({ name: "main", op: "query", probe: "gamma" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(nucleusSampling({ name: "main", op: "configure", tokens: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"], logits: [3, 2, 1, 0, -1, 0.5], topP: 0.9 })));
    lines.push(attempt("direct-garbage", () =>
      trap<NucleusSamplingSpec, NucleusSamplingResult>("nucleusSampling", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NucleusSamplingSpec, NucleusSamplingResult>("nucleusSampling", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-top-p", () =>
      trap<NucleusSamplingSpec, NucleusSamplingResult>("nucleusSampling", { name: "other", op: "configure", tokens: ["alpha", "beta"], logits: [1, 2], topP: 1.5 })));
    lines.push(`clean ${describe(nucleusSampling({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(nucleusSampling({ name: "main", op: "configure", tokens: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"], logits: [3, 2, 1, 0, -1, 0.5], topP: 0.9 })));
    const g = gate({ question: "finish nucleus-sampling?" });
    const status = nucleusSampling({ name: "main", op: "query", probe: "gamma" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
