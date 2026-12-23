// Trace-span trap test workflow (PM 2026-12-23c slice 5).
// Modes: tree (parent/child/grandchild spans with attributes,
// ended inner-first), error (span ended status error with
// merged attributes), hostile (battery of refused specs
// caught by name, then one clean span), direct-hostile
// (direct trap() garbage caught), kill (parent+child spans
// open, then slow exec — SIGKILL cross-shift leg: spans end
// on the restarted drive, started events journaled once),
// mock (one span start/end).
import {
  exec,
  traceSpan,
  type TraceSpanResult,
  type TraceSpanSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TraceInput {
  mode: string;
  label: string;
}
export interface TraceOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { spanId?: string };
    return `${label} UNEXPECTED-OK ${JSON.stringify(r?.spanId ?? r).slice(0, 80)}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

export default function run(input: TraceInput): TraceOut {
  const lines: string[] = [];
  if (input.mode === "tree" || input.mode === "mock") {
    const root = traceSpan({
      op: "start", name: "agent-turn",
      attributes: { model: "test-model", turn: 1 },
    });
    const child = traceSpan({
      op: "start", name: "tool-call", parentSpanId: root.spanId,
      attributes: { tool: "search" },
    });
    const leaf = traceSpan({
      op: "start", name: "http-fetch", parentSpanId: child.spanId,
    });
    const leafEnd = traceSpan({ op: "end", spanId: leaf.spanId });
    const childEnd = traceSpan({
      op: "end", spanId: child.spanId, attributes: { results: 3 },
    });
    const rootEnd = traceSpan({ op: "end", spanId: root.spanId });
    return {
      value: `tree:root=${root.spanId}:depths=${root.depth},${child.depth},${leaf.depth}` +
        `:parents=${child.parentSpanId === root.spanId},${leaf.parentSpanId === child.spanId}` +
        `:status=${leafEnd.status},${childEnd.status},${rootEnd.status}` +
        `:childAttrs=${JSON.stringify(childEnd.attributes)}`,
      lines,
    };
  }
  if (input.mode === "error") {
    const s = traceSpan({
      op: "start", name: "risky-step", spanId: "risky-1",
      attributes: { attempt: 1 },
    });
    const e = traceSpan({
      op: "end", spanId: s.spanId, status: "error",
      attributes: { reason: "boom" },
    });
    return {
      value: `error:span=${e.spanId}:status=${e.status}:attrs=${JSON.stringify(e.attributes)}`,
      lines,
    };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("bad-op", () =>
      traceSpan({ op: "peek", name: "x" } as unknown as TraceSpanSpec)));
    lines.push(attempt("start-no-name", () =>
      traceSpan({ op: "start" })));
    lines.push(attempt("bad-name", () =>
      traceSpan({ op: "start", name: "has space" })));
    lines.push(attempt("secret-name", () =>
      traceSpan({ op: "start", name: "apiKey" })));
    lines.push(attempt("start-status", () =>
      traceSpan({ op: "start", name: "x", status: "ok" })));
    lines.push(attempt("unknown-parent", () =>
      traceSpan({ op: "start", name: "orphan", parentSpanId: "nope-1" })));
    lines.push(attempt("secret-attr", () =>
      traceSpan({
        op: "start", name: "x",
        attributes: { apiToken: "x" },
      } as unknown as TraceSpanSpec)));
    lines.push(attempt("nested-attr", () =>
      traceSpan({
        op: "start", name: "x",
        attributes: { nested: { a: 1 } },
      } as unknown as TraceSpanSpec)));
    lines.push(attempt("secret-field", () =>
      traceSpan({
        op: "start", name: "x", password: "x",
      } as unknown as TraceSpanSpec)));
    lines.push(attempt("unknown-field", () =>
      traceSpan({
        op: "start", name: "x", traceId: "abc",
      } as unknown as TraceSpanSpec)));
    const victim = traceSpan({ op: "start", name: "victim", spanId: "victim-1" });
    lines.push(attempt("duplicate-span", () =>
      traceSpan({ op: "start", name: "again", spanId: "victim-1" })));
    traceSpan({ op: "end", spanId: victim.spanId });
    lines.push(attempt("double-end", () =>
      traceSpan({ op: "end", spanId: "victim-1" })));
    lines.push(attempt("child-of-ended", () =>
      traceSpan({ op: "start", name: "late", parentSpanId: "victim-1" })));
    lines.push(attempt("end-unknown", () =>
      traceSpan({ op: "end", spanId: "ghost-1" })));
    lines.push(attempt("end-bad-status", () =>
      traceSpan({
        op: "end", spanId: "victim-1", status: "meh",
      } as unknown as TraceSpanSpec)));
    lines.push(attempt("end-with-name", () =>
      traceSpan({ op: "end", spanId: "victim-1", name: "x" })));
    const clean = traceSpan({ op: "start", name: "clean-span" });
    const cleanEnd = traceSpan({ op: "end", spanId: clean.spanId });
    lines.push(`clean span=${cleanEnd.name} status=${cleanEnd.status}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-garbage", () =>
      trap<TraceSpanSpec, TraceSpanResult>("traceSpan", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TraceSpanSpec, TraceSpanResult>("traceSpan", {
        op: "start", name: "x", password: "x",
      })));
    lines.push(attempt("direct-bad-op", () =>
      trap<TraceSpanSpec, TraceSpanResult>("traceSpan", { op: "peek" })));
    lines.push(attempt("direct-unknown-parent", () =>
      trap<TraceSpanSpec, TraceSpanResult>("traceSpan", {
        op: "start", name: "orphan", parentSpanId: "nope-1",
      })));
    const clean = traceSpan({ op: "start", name: "clean-span" });
    traceSpan({ op: "end", spanId: clean.spanId });
    lines.push("clean ok");
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    const root = traceSpan({ op: "start", name: "kill-root", spanId: "kill-root-1" });
    const child = traceSpan({
      op: "start", name: "kill-child", spanId: "kill-child-1",
      parentSpanId: root.spanId,
    });
    const slow = exec({
      cmd: "sh",
      args: ["-c", "sleep 8; printf slow-done"],
    });
    const childEnd = traceSpan({ op: "end", spanId: child.spanId });
    const rootEnd = traceSpan({ op: "end", spanId: root.spanId });
    return {
      value: `kill:${slow.stdout}:child=${childEnd.status}:root=${rootEnd.status}` +
        `:childDurationMs=${childEnd.durationMs}`,
      lines,
    };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
