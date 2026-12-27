// downloadability-ratio trap test workflow (sequence 2026-12-25br slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  downloadabilityRatio,
  type DownloadabilityRatioResult,
  type DownloadabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DownloadabilityRatioInput { mode: string; label: string }
export interface DownloadabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DownloadabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DownloadabilityRatioInput,
): DownloadabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(downloadabilityRatio({ name: "main", op: "configure", downloadabilityfigures: [920, 1000, 610] })));
    lines.push(describe(downloadabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(downloadabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(downloadabilityRatio({ name: "main", op: "configure", downloadabilityfigures: [920, 1000, 610] })));
    lines.push(attempt("bad-op", () => downloadabilityRatio({ name: "main", op: "peek" } as unknown as DownloadabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => downloadabilityRatio({ name: "main", op: "configure", downloadabilityfigures: [920, 1000, 610] })));
    lines.push(attempt("query-before-configure", () => downloadabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-downloadabilityfigures", () => downloadabilityRatio({ name: "other", op: "configure", downloadabilityfigures: [] } as unknown as DownloadabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => downloadabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DownloadabilityRatioSpec)));
    lines.push(attempt("downloadabilityfigures-on-query", () => downloadabilityRatio({ name: "main", op: "query", downloadabilityfigures: [920, 1000, 610], probe: 1 } as unknown as DownloadabilityRatioSpec)));
    lines.push(attempt("secret-name", () => downloadabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => downloadabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DownloadabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => downloadabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DownloadabilityRatioSpec)));
    lines.push(`clean ${describe(downloadabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(downloadabilityRatio({ name: "main", op: "configure", downloadabilityfigures: [920, 1000, 610] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DownloadabilityRatioSpec, DownloadabilityRatioResult>("downloadabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DownloadabilityRatioSpec, DownloadabilityRatioResult>("downloadabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-downloadabilityfigures", () =>
      trap<DownloadabilityRatioSpec, DownloadabilityRatioResult>("downloadabilityRatio", { name: "other", op: "configure", downloadabilityfigures: [] })));
    lines.push(`clean ${describe(downloadabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(downloadabilityRatio({ name: "main", op: "configure", downloadabilityfigures: [920, 1000, 610] })));
    const g = gate({ question: "finish downloadability-ratio?" });
    const status = downloadabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
