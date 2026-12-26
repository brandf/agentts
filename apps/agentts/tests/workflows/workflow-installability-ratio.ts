// installability-ratio trap test workflow (sequence 2026-12-25bb slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  installabilityRatio,
  type InstallabilityRatioResult,
  type InstallabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface InstallabilityRatioInput { mode: string; label: string }
export interface InstallabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: InstallabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: InstallabilityRatioInput,
): InstallabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(installabilityRatio({ name: "main", op: "configure", installabilityfigures: [890, 1000, 780] })));
    lines.push(describe(installabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(installabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(installabilityRatio({ name: "main", op: "configure", installabilityfigures: [890, 1000, 780] })));
    lines.push(attempt("bad-op", () => installabilityRatio({ name: "main", op: "peek" } as unknown as InstallabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => installabilityRatio({ name: "main", op: "configure", installabilityfigures: [890, 1000, 780] })));
    lines.push(attempt("query-before-configure", () => installabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-installabilityfigures", () => installabilityRatio({ name: "other", op: "configure", installabilityfigures: [] } as unknown as InstallabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => installabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as InstallabilityRatioSpec)));
    lines.push(attempt("installabilityfigures-on-query", () => installabilityRatio({ name: "main", op: "query", installabilityfigures: [890, 1000, 780], probe: 1 } as unknown as InstallabilityRatioSpec)));
    lines.push(attempt("secret-name", () => installabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => installabilityRatio({ name: "main", op: "status", password: "x" } as unknown as InstallabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => installabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as InstallabilityRatioSpec)));
    lines.push(`clean ${describe(installabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(installabilityRatio({ name: "main", op: "configure", installabilityfigures: [890, 1000, 780] })));
    lines.push(attempt("direct-garbage", () =>
      trap<InstallabilityRatioSpec, InstallabilityRatioResult>("installabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<InstallabilityRatioSpec, InstallabilityRatioResult>("installabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-installabilityfigures", () =>
      trap<InstallabilityRatioSpec, InstallabilityRatioResult>("installabilityRatio", { name: "other", op: "configure", installabilityfigures: [] })));
    lines.push(`clean ${describe(installabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(installabilityRatio({ name: "main", op: "configure", installabilityfigures: [890, 1000, 780] })));
    const g = gate({ question: "finish installability-ratio?" });
    const status = installabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
