// Lineage trap test workflow (PM 2026-12-23e slice
// 7). Modes: basic/mock (record raw->cleaned->
// features, [features,labels]->model, query model
// ancestors + raw descendants, idempotent
// re-record), hostile (build a chain, then cycle/
// self-loop/duplicate/oversized/bad-node/secret/
// unknown-field/unknown-query refusals caught by
// name around a clean record), direct-hostile
// (direct trap() garbage + cycle caught), kill
// (record a->b, b->c, park at a gate — driver
// SIGKILLed, gate answered while dead, restart
// replays recorded edges exactly once, records
// c->d, queries d).
import {
  gate,
  lineage,
  type LineageResult,
  type LineageSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LineageInput {
  mode: string;
  label: string;
}
export interface LineageOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { edgeCount?: number };
    return `${label} UNEXPECTED-OK edges=${r?.edgeCount}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

function describe(r: LineageResult): string {
  const rec = r.recorded.map((e) => `${e.from}->${e.to}`).join(",");
  return `${r.name}:out=${r.output}:recorded=[${rec}]` +
    `:edges=${r.edgeCount}:nodes=${r.nodeCount}` +
    `:query=${r.query}:anc=[${r.ancestors.join(",")}]` +
    `:desc=[${r.descendants.join(",")}]`;
}

export default function run(input: LineageInput): LineageOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(lineage({
      name: "prov", inputs: ["raw"], output: "cleaned",
    })));
    lines.push(describe(lineage({
      name: "prov", inputs: ["cleaned"], output: "features",
    })));
    const model = lineage({
      name: "prov", inputs: ["features", "labels"], output: "model",
    });
    lines.push(describe(model));
    // Query-only: no new edges, raw's descendants.
    lines.push(describe(lineage({
      name: "prov", inputs: [], output: "raw", query: "raw",
    })));
    // Idempotent re-record of an existing edge.
    lines.push(describe(lineage({
      name: "prov", inputs: ["features"], output: "model",
    })));
    return { value: `${input.mode}:${describe(model)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(lineage({
      name: "prov", inputs: ["raw"], output: "cleaned",
    })));
    lines.push(describe(lineage({
      name: "prov", inputs: ["cleaned"], output: "model",
    })));
    // Cycle: raw is already an ancestor of model.
    lines.push(attempt("cycle", () => lineage(
      { name: "prov", inputs: ["model"], output: "raw" })));
    // Cycle through a fresh node in the same call:
    // cleaned -> report is fine alone, but model ->
    // cleaned closes cleaned->model->cleaned; the
    // whole call refuses atomically.
    lines.push(attempt("cycle-atomic", () => lineage(
      { name: "prov", inputs: ["model", "fresh"], output: "cleaned" })));
    lines.push(attempt("self-loop", () => lineage(
      { name: "prov", inputs: ["model"], output: "model" })));
    lines.push(attempt("duplicate-input", () => lineage(
      { name: "prov", inputs: ["raw", "raw"], output: "other" })));
    lines.push(attempt("inputs-oversized", () => lineage(
      { name: "prov", output: "other",
        inputs: Array.from({ length: 33 }, (_, i) => `n${i}`) })));
    lines.push(attempt("inputs-nonarray", () => lineage(
      { name: "prov", inputs: "raw", output: "other" } as unknown as LineageSpec)));
    lines.push(attempt("bad-input-node", () => lineage(
      { name: "prov", inputs: ["../escape"], output: "other" })));
    lines.push(attempt("bad-output-node", () => lineage(
      { name: "prov", inputs: ["raw"], output: "../escape" })));
    lines.push(attempt("secret-node", () => lineage(
      { name: "prov", inputs: ["apiKey"], output: "other" })));
    lines.push(attempt("secret-name", () => lineage(
      { name: "apiKey", inputs: ["raw"], output: "other" })));
    lines.push(attempt("secret-field", () => lineage({
      name: "prov", inputs: ["raw"], output: "other", password: "y",
    } as unknown as LineageSpec)));
    lines.push(attempt("unknown-field", () => lineage({
      name: "prov", inputs: ["raw"], output: "other", retries: 3,
    } as unknown as LineageSpec)));
    lines.push(attempt("unknown-query", () => lineage(
      { name: "prov", inputs: [], output: "raw", query: "never-recorded" })));
    // Clean record still works; the refused atomic
    // call recorded neither model->cleaned nor
    // fresh->cleaned, so ancestors stay exact.
    const clean = lineage({
      name: "prov", inputs: ["model"], output: "report", query: "report",
    });
    lines.push(`clean ${describe(clean)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(lineage({
      name: "prov", inputs: ["raw"], output: "cleaned",
    })));
    lines.push(attempt("direct-garbage", () =>
      trap<LineageSpec, LineageResult>("lineage", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LineageSpec, LineageResult>("lineage", {
        name: "prov", inputs: ["raw"], output: "other", apiToken: "y",
      })));
    lines.push(attempt("direct-cycle", () =>
      trap<LineageSpec, LineageResult>("lineage", {
        name: "prov", inputs: ["cleaned"], output: "raw",
      })));
    lines.push(attempt("direct-self-loop", () =>
      trap<LineageSpec, LineageResult>("lineage", {
        name: "prov", inputs: ["raw"], output: "raw",
      })));
    const clean = lineage({
      name: "prov", inputs: ["cleaned"], output: "model",
    });
    lines.push(`clean ${describe(clean)}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(lineage({
      name: "prov", inputs: ["a"], output: "b",
    })));
    lines.push(describe(lineage({
      name: "prov", inputs: ["b"], output: "c",
    })));
    const g = gate({ question: "finish lineage?" });
    const d = lineage({
      name: "prov", inputs: ["c"], output: "d", query: "d",
    });
    lines.push(describe(d));
    return { value: `kill:${g.answer}:${describe(d)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
