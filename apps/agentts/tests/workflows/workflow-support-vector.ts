// support-vector trap test workflow (PM
// 2026-12-23v slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  supportVector,
  type SupportVectorResult,
  type SupportVectorSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SupportVectorInput { mode: string; label: string }
export interface SupportVectorOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SupportVectorResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:examples=${r.examples.join(";") || "-"}:models=${r.models.join(";") || "-"}`;
}

export default function run(
  input: SupportVectorInput,
): SupportVectorOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(supportVector({ name: "clf", op: "add-example", id: "p1", label: 1, x: 2, y: 0 })));
    lines.push(describe(supportVector({ name: "clf", op: "add-example", id: "p2", label: 1, x: 3, y: 1 })));
    lines.push(describe(supportVector({ name: "clf", op: "add-example", id: "n1", label: -1, x: -2, y: 0 })));
    lines.push(describe(supportVector({ name: "clf", op: "add-example", id: "n2", label: -1, x: -3, y: -1 })));
    lines.push(describe(supportVector({ name: "clf", op: "train", epochs: 10 })));
    lines.push(describe(supportVector({ name: "clf", op: "classify", x: 2, y: 0 })));
    lines.push(describe(supportVector({ name: "clf", op: "classify", x: -2, y: 0 })));
    lines.push(describe(supportVector({ name: "clf", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(supportVector({ name: "clf", op: "add-example", id: "p1", label: 1, x: 2, y: 0 })));
    lines.push(describe(supportVector({ name: "clf", op: "add-example", id: "n1", label: -1, x: -2, y: 0 })));
    lines.push(describe(supportVector({ name: "bad", op: "add-example", id: "p1", label: 1, x: 0, y: 0 })));
    lines.push(describe(supportVector({ name: "bad", op: "add-example", id: "n1", label: -1, x: 0, y: 0 })));
    lines.push(attempt("bad-op", () => supportVector({ name: "clf", op: "peek" } as unknown as SupportVectorSpec)));
    lines.push(attempt("duplicate-id", () => supportVector({ name: "clf", op: "add-example", id: "p1", label: 1, x: 9, y: 9 })));
    lines.push(attempt("classify-before-train", () => supportVector({ name: "clf", op: "classify", x: 2, y: 0 })));
    lines.push(attempt("non-separable", () => supportVector({ name: "bad", op: "train", epochs: 5 })));
    lines.push(attempt("bad-epochs", () => supportVector({ name: "clf", op: "train", epochs: 0 })));
    lines.push(attempt("epochs-on-classify", () => supportVector({ name: "clf", op: "classify", x: 2, y: 0, epochs: 3 })));
    lines.push(attempt("secret-name", () => supportVector({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => supportVector({ name: "clf", op: "status", password: "x" } as unknown as SupportVectorSpec)));
    lines.push(attempt("unknown-field", () => supportVector({ name: "clf", op: "status", retries: 3 } as unknown as SupportVectorSpec)));
    lines.push(`clean ${describe(supportVector({ name: "clf", op: "train", epochs: 10 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(supportVector({ name: "clf", op: "add-example", id: "p1", label: 1, x: 2, y: 0 })));
    lines.push(attempt("direct-garbage", () =>
      trap<SupportVectorSpec, SupportVectorResult>("supportVector", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SupportVectorSpec, SupportVectorResult>("supportVector", { name: "clf", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-epochs", () =>
      trap<SupportVectorSpec, SupportVectorResult>("supportVector", { name: "clf", op: "train", epochs: "many" })));
    lines.push(`clean ${describe(supportVector({ name: "clf", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(supportVector({ name: "clf", op: "add-example", id: "p1", label: 1, x: 2, y: 0 })));
    lines.push(describe(supportVector({ name: "clf", op: "add-example", id: "p2", label: 1, x: 3, y: 1 })));
    lines.push(describe(supportVector({ name: "clf", op: "add-example", id: "n1", label: -1, x: -2, y: 0 })));
    lines.push(describe(supportVector({ name: "clf", op: "add-example", id: "n2", label: -1, x: -3, y: -1 })));
    lines.push(describe(supportVector({ name: "clf", op: "train", epochs: 10 })));
    const g = gate({ question: "finish support-vector?" });
    const status = supportVector({ name: "clf", op: "classify", x: 2, y: 0 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
