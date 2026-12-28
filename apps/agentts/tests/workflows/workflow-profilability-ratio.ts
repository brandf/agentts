// profilability-ratio trap test workflow (sequence 2026-12-25cq slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  profilabilityRatio,
  type ProfilabilityRatioResult,
  type ProfilabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ProfilabilityRatioInput { mode: string; label: string }
export interface ProfilabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ProfilabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ProfilabilityRatioInput,
): ProfilabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(profilabilityRatio({ name: "main", op: "configure", profilabilityfigures: [760, 1000, 480] })));
    lines.push(describe(profilabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(profilabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(profilabilityRatio({ name: "main", op: "configure", profilabilityfigures: [760, 1000, 480] })));
    lines.push(attempt("bad-op", () => profilabilityRatio({ name: "main", op: "peek" } as unknown as ProfilabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => profilabilityRatio({ name: "main", op: "configure", profilabilityfigures: [760, 1000, 480] })));
    lines.push(attempt("query-before-configure", () => profilabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-profilabilityfigures", () => profilabilityRatio({ name: "other", op: "configure", profilabilityfigures: [] } as unknown as ProfilabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => profilabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ProfilabilityRatioSpec)));
    lines.push(attempt("profilabilityfigures-on-query", () => profilabilityRatio({ name: "main", op: "query", profilabilityfigures: [760, 1000, 480], probe: 1 } as unknown as ProfilabilityRatioSpec)));
    lines.push(attempt("secret-name", () => profilabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => profilabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ProfilabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => profilabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ProfilabilityRatioSpec)));
    lines.push(`clean ${describe(profilabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(profilabilityRatio({ name: "main", op: "configure", profilabilityfigures: [760, 1000, 480] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ProfilabilityRatioSpec, ProfilabilityRatioResult>("profilabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ProfilabilityRatioSpec, ProfilabilityRatioResult>("profilabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-profilabilityfigures", () =>
      trap<ProfilabilityRatioSpec, ProfilabilityRatioResult>("profilabilityRatio", { name: "other", op: "configure", profilabilityfigures: [] })));
    lines.push(`clean ${describe(profilabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(profilabilityRatio({ name: "main", op: "configure", profilabilityfigures: [760, 1000, 480] })));
    const g = gate({ question: "finish profilability-ratio?" });
    const status = profilabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
