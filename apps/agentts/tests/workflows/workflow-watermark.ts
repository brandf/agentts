// Watermark trap test workflow (PM
// 2026-12-23m slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  watermark,
  type WatermarkResult,
  type WatermarkSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WatermarkInput { mode: string; label: string }
export interface WatermarkOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WatermarkResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}`;
}

export default function run(
  input: WatermarkInput,
): WatermarkOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(watermark({ name: "stream", op: "observe", eventTime: 100 })));
    lines.push(describe(watermark({ name: "stream", op: "observe", eventTime: 80 })));
    lines.push(describe(watermark({ name: "stream", op: "advance", lateness: 10 })));
    lines.push(describe(watermark({ name: "stream", op: "observe", eventTime: 95 })));
    lines.push(describe(watermark({ name: "stream", op: "advance", lateness: 0 })));
    lines.push(describe(watermark({ name: "stream", op: "observe", eventTime: 101 })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(watermark({ name: "stream", op: "observe", eventTime: 100 })));
    lines.push(describe(watermark({ name: "stream", op: "advance", lateness: 10 })));
    lines.push(attempt("bad-op", () => watermark({ name: "stream", op: "peek" } as unknown as WatermarkSpec)));
    lines.push(attempt("bad-event-time", () => watermark({ name: "stream", op: "observe", eventTime: -1 })));
    lines.push(attempt("bad-lateness", () => watermark({ name: "stream", op: "advance", lateness: -1 })));
    lines.push(attempt("event-time-on-advance", () => watermark({ name: "stream", op: "advance", lateness: 1, eventTime: 1 })));
    lines.push(attempt("lateness-on-observe", () => watermark({ name: "stream", op: "observe", eventTime: 101, lateness: 1 })));
    lines.push(attempt("late-event", () => watermark({ name: "stream", op: "observe", eventTime: 90 })));
    lines.push(attempt("advance-empty", () => watermark({ name: "empty", op: "advance", lateness: 0 })));
    lines.push(attempt("secret-name", () => watermark({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => watermark({ name: "stream", op: "status", password: "x" } as unknown as WatermarkSpec)));
    lines.push(attempt("unknown-field", () => watermark({ name: "stream", op: "status", retries: 3 } as unknown as WatermarkSpec)));
    lines.push(`clean ${describe(watermark({ name: "stream", op: "observe", eventTime: 95 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(watermark({ name: "stream", op: "observe", eventTime: 100 })));
    lines.push(attempt("direct-garbage", () =>
      trap<WatermarkSpec, WatermarkResult>("watermark", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WatermarkSpec, WatermarkResult>("watermark", { name: "stream", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-event-time-garbage", () =>
      trap<WatermarkSpec, WatermarkResult>("watermark", { name: "stream", op: "observe", eventTime: "soon" })));
    lines.push(`clean ${describe(watermark({ name: "stream", op: "advance", lateness: 10 }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(watermark({ name: "stream", op: "observe", eventTime: 100 })));
    const g = gate({ question: "finish watermark?" });
    lines.push(describe(watermark({ name: "stream", op: "advance", lateness: 10 })));
    const status = watermark({ name: "stream", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
