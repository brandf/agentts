// certifiability-ratio trap test workflow (sequence 2026-12-25cb slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  certifiabilityRatio,
  type CertifiabilityRatioResult,
  type CertifiabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CertifiabilityRatioInput { mode: string; label: string }
export interface CertifiabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CertifiabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CertifiabilityRatioInput,
): CertifiabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(certifiabilityRatio({ name: "main", op: "configure", certifiabilityfigures: [880, 1000, 640] })));
    lines.push(describe(certifiabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(certifiabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(certifiabilityRatio({ name: "main", op: "configure", certifiabilityfigures: [880, 1000, 640] })));
    lines.push(attempt("bad-op", () => certifiabilityRatio({ name: "main", op: "peek" } as unknown as CertifiabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => certifiabilityRatio({ name: "main", op: "configure", certifiabilityfigures: [880, 1000, 640] })));
    lines.push(attempt("query-before-configure", () => certifiabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-certifiabilityfigures", () => certifiabilityRatio({ name: "other", op: "configure", certifiabilityfigures: [] } as unknown as CertifiabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => certifiabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CertifiabilityRatioSpec)));
    lines.push(attempt("certifiabilityfigures-on-query", () => certifiabilityRatio({ name: "main", op: "query", certifiabilityfigures: [880, 1000, 640], probe: 1 } as unknown as CertifiabilityRatioSpec)));
    lines.push(attempt("secret-name", () => certifiabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => certifiabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CertifiabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => certifiabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CertifiabilityRatioSpec)));
    lines.push(`clean ${describe(certifiabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(certifiabilityRatio({ name: "main", op: "configure", certifiabilityfigures: [880, 1000, 640] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CertifiabilityRatioSpec, CertifiabilityRatioResult>("certifiabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CertifiabilityRatioSpec, CertifiabilityRatioResult>("certifiabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-certifiabilityfigures", () =>
      trap<CertifiabilityRatioSpec, CertifiabilityRatioResult>("certifiabilityRatio", { name: "other", op: "configure", certifiabilityfigures: [] })));
    lines.push(`clean ${describe(certifiabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(certifiabilityRatio({ name: "main", op: "configure", certifiabilityfigures: [880, 1000, 640] })));
    const g = gate({ question: "finish certifiability-ratio?" });
    const status = certifiabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
