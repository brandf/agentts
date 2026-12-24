// edit-distance trap test workflow (PM
// 2026-12-23p slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  editDistance,
  type EditDistanceResult,
  type EditDistanceSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EditDistanceInput { mode: string; label: string }
export interface EditDistanceOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EditDistanceResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:terms=${r.terms.join(";") || "-"}:matches=${r.matches.join(";") || "-"}`;
}

export default function run(
  input: EditDistanceInput,
): EditDistanceOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(editDistance({ name: "vocab", op: "add-term", term: "deploy" })));
    lines.push(describe(editDistance({ name: "vocab", op: "add-term", term: "debug" })));
    lines.push(describe(editDistance({ name: "vocab", op: "add-term", term: "delete" })));
    lines.push(describe(editDistance({ name: "vocab", op: "add-term", term: "delay" })));
    lines.push(describe(editDistance({ name: "vocab", op: "nearest", query: "deplpy", limit: 3 })));
    lines.push(describe(editDistance({ name: "vocab", op: "status", term: "deploy" })));
    lines.push(describe(editDistance({ name: "vocab", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(editDistance({ name: "vocab", op: "add-term", term: "deploy" })));
    lines.push(attempt("bad-op", () => editDistance({ name: "vocab", op: "peek" } as unknown as EditDistanceSpec)));
    lines.push(attempt("duplicate-term", () => editDistance({ name: "vocab", op: "add-term", term: "deploy" })));
    lines.push(attempt("nearest-empty", () => editDistance({ name: "emptyvocab", op: "nearest", query: "deplpy" })));
    lines.push(attempt("unknown-term", () => editDistance({ name: "vocab", op: "status", term: "ghost" })));
    lines.push(attempt("limit-zero", () => editDistance({ name: "vocab", op: "nearest", query: "deploy", limit: 0 })));
    lines.push(attempt("term-on-nearest", () => editDistance({ name: "vocab", op: "nearest", query: "deploy", term: "deploy" })));
    lines.push(attempt("secret-name", () => editDistance({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => editDistance({ name: "vocab", op: "status", password: "x" } as unknown as EditDistanceSpec)));
    lines.push(attempt("unknown-field", () => editDistance({ name: "vocab", op: "status", retries: 3 } as unknown as EditDistanceSpec)));
    lines.push(`clean ${describe(editDistance({ name: "vocab", op: "nearest", query: "deplpy", limit: 2 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(editDistance({ name: "vocab", op: "add-term", term: "deploy" })));
    lines.push(attempt("direct-garbage", () =>
      trap<EditDistanceSpec, EditDistanceResult>("editDistance", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EditDistanceSpec, EditDistanceResult>("editDistance", { name: "vocab", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-term-garbage", () =>
      trap<EditDistanceSpec, EditDistanceResult>("editDistance", { name: "vocab", op: "add-term", term: 7 })));
    lines.push(`clean ${describe(editDistance({ name: "vocab", op: "status", term: "deploy" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(editDistance({ name: "vocab", op: "add-term", term: "deploy" })));
    const g = gate({ question: "finish edit-distance?" });
    lines.push(describe(editDistance({ name: "vocab", op: "add-term", term: "debug" })));
    const status = editDistance({ name: "vocab", op: "nearest", query: "debg", limit: 2 });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
