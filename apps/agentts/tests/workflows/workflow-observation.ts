// Observation trap test workflow (PM 2026-12-23d slice 6).
// Modes: basic/mock (metric + event with attributes),
// hostile (battery of refused specs caught by name, then
// one clean observation), direct-hostile (direct trap()
// garbage caught), kill (metric + event, then slow exec —
// SIGKILL cross-shift: observations journaled once).
import {
  exec,
  observe,
  type ObserveResult,
  type ObserveSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ObservationInput {
  mode: string;
  label: string;
}
export interface ObservationOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { observationId?: string };
    return `${label} UNEXPECTED-OK ${JSON.stringify(r?.observationId ?? r).slice(0, 80)}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

function describe(r: ObserveResult): string {
  return r.kind === "metric"
    ? `metric:${r.name}=${r.value}${r.unit ?? ""}:attrs=${JSON.stringify(r.attributes)}`
    : `event:${r.name}:${r.message}:attrs=${JSON.stringify(r.attributes)}`;
}

export default function run(input: ObservationInput): ObservationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const m = observe({
      name: "latency.ms", kind: "metric", value: 42, unit: "ms",
      attributes: { route: "deploy", cached: true },
    });
    const e = observe({
      name: "deploy.done", kind: "event",
      message: `deploy finished for ${input.label}`,
      attributes: { region: "us-west" },
    });
    return { value: `${input.mode}:${describe(m)}|${describe(e)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("bad-kind", () =>
      observe({ name: "x", kind: "gauge", value: 1 } as unknown as ObserveSpec)));
    lines.push(attempt("metric-no-value", () =>
      observe({ name: "x", kind: "metric" })));
    lines.push(attempt("event-no-message", () =>
      observe({ name: "x", kind: "event" })));
    lines.push(attempt("bad-name", () =>
      observe({ name: "bad name!", kind: "metric", value: 1 })));
    lines.push(attempt("secret-name", () =>
      observe({ name: "apiKey", kind: "metric", value: 1 })));
    lines.push(attempt("secret-attribute", () =>
      observe({ name: "x", kind: "metric", value: 1, attributes: { apiToken: "y" } })));
    lines.push(attempt("nonscalar-attribute", () =>
      observe({
        name: "x", kind: "metric", value: 1,
        attributes: { nested: { a: 1 } },
      } as unknown as ObserveSpec)));
    lines.push(attempt("secret-field", () =>
      observe({ name: "x", kind: "metric", value: 1, password: "y" } as unknown as ObserveSpec)));
    lines.push(attempt("unknown-field", () =>
      observe({ name: "x", kind: "metric", value: 1, sampleRate: 0.5 } as unknown as ObserveSpec)));
    const clean = observe({ name: "clean.metric", kind: "metric", value: 7 });
    lines.push(`clean ${describe(clean)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-garbage", () =>
      trap<ObserveSpec, ObserveResult>("observe", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ObserveSpec, ObserveResult>("observe", {
        name: "x", kind: "metric", value: 1, apiToken: "y",
      })));
    lines.push(attempt("direct-bad-kind", () =>
      trap<ObserveSpec, ObserveResult>("observe", { name: "x", kind: "gauge", value: 1 })));
    const clean = observe({
      name: "direct.event", kind: "event", message: "direct clean event",
    });
    lines.push(`clean ${describe(clean)}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    const m = observe({ name: "kill.metric", kind: "metric", value: 99, unit: "count" });
    const e = observe({ name: "kill.event", kind: "event", message: "before the kill" });
    lines.push(`before-kill ${describe(m)}|${describe(e)}`);
    const slow = exec({ cmd: "sh", args: ["-c", "sleep 8; printf slow-done"] });
    return { value: `kill:${slow.stdout}:${describe(m)}|${describe(e)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
