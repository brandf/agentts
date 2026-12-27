// uploadability-ratio trap test workflow (sequence 2026-12-25br slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  uploadabilityRatio,
  type UploadabilityRatioResult,
  type UploadabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface UploadabilityRatioInput { mode: string; label: string }
export interface UploadabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: UploadabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: UploadabilityRatioInput,
): UploadabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(uploadabilityRatio({ name: "main", op: "configure", uploadabilityfigures: [860, 1000, 530] })));
    lines.push(describe(uploadabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(uploadabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(uploadabilityRatio({ name: "main", op: "configure", uploadabilityfigures: [860, 1000, 530] })));
    lines.push(attempt("bad-op", () => uploadabilityRatio({ name: "main", op: "peek" } as unknown as UploadabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => uploadabilityRatio({ name: "main", op: "configure", uploadabilityfigures: [860, 1000, 530] })));
    lines.push(attempt("query-before-configure", () => uploadabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-uploadabilityfigures", () => uploadabilityRatio({ name: "other", op: "configure", uploadabilityfigures: [] } as unknown as UploadabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => uploadabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as UploadabilityRatioSpec)));
    lines.push(attempt("uploadabilityfigures-on-query", () => uploadabilityRatio({ name: "main", op: "query", uploadabilityfigures: [860, 1000, 530], probe: 1 } as unknown as UploadabilityRatioSpec)));
    lines.push(attempt("secret-name", () => uploadabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => uploadabilityRatio({ name: "main", op: "status", password: "x" } as unknown as UploadabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => uploadabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as UploadabilityRatioSpec)));
    lines.push(`clean ${describe(uploadabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(uploadabilityRatio({ name: "main", op: "configure", uploadabilityfigures: [860, 1000, 530] })));
    lines.push(attempt("direct-garbage", () =>
      trap<UploadabilityRatioSpec, UploadabilityRatioResult>("uploadabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<UploadabilityRatioSpec, UploadabilityRatioResult>("uploadabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-uploadabilityfigures", () =>
      trap<UploadabilityRatioSpec, UploadabilityRatioResult>("uploadabilityRatio", { name: "other", op: "configure", uploadabilityfigures: [] })));
    lines.push(`clean ${describe(uploadabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(uploadabilityRatio({ name: "main", op: "configure", uploadabilityfigures: [860, 1000, 530] })));
    const g = gate({ question: "finish uploadability-ratio?" });
    const status = uploadabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
