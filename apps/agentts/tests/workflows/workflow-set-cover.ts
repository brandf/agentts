// set-cover trap test workflow (PM
// 2026-12-23w slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  setCover,
  type SetCoverResult,
  type SetCoverSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SetCoverInput { mode: string; label: string }
export interface SetCoverOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SetCoverResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:sets=${r.sets.join(";") || "-"}:covers=${r.covers.join(";") || "-"}`;
}

export default function run(
  input: SetCoverInput,
): SetCoverOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(setCover({ name: "main", op: "add-set", id: "s1", elements: ["a", "b"] })));
    lines.push(describe(setCover({ name: "main", op: "add-set", id: "s2", elements: ["b", "c"] })));
    lines.push(describe(setCover({ name: "main", op: "add-set", id: "s3", elements: ["c", "d"] })));
    lines.push(describe(setCover({ name: "main", op: "add-set", id: "s4", elements: ["a", "d"] })));
    lines.push(describe(setCover({ name: "main", op: "cover", universe: ["a", "b", "c", "d"] })));
    lines.push(describe(setCover({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(setCover({ name: "main", op: "add-set", id: "s1", elements: ["a", "b"] })));
    lines.push(describe(setCover({ name: "main", op: "add-set", id: "s2", elements: ["b", "c"] })));
    lines.push(describe(setCover({ name: "main", op: "add-set", id: "s3", elements: ["c", "d"] })));
    lines.push(describe(setCover({ name: "main", op: "add-set", id: "s4", elements: ["a", "d"] })));
    lines.push(attempt("bad-op", () => setCover({ name: "main", op: "peek" } as unknown as SetCoverSpec)));
    lines.push(attempt("duplicate-set", () => setCover({ name: "main", op: "add-set", id: "s1", elements: ["a"] })));
    lines.push(attempt("cover-over-empty", () => setCover({ name: "fresh", op: "cover", universe: ["a"] })));
    lines.push(attempt("uncoverable", () => setCover({ name: "main", op: "cover", universe: ["a", "b", "c", "d", "e"] })));
    lines.push(attempt("empty-universe", () => setCover({ name: "main", op: "cover", universe: [] })));
    lines.push(attempt("elements-on-cover", () => setCover({ name: "main", op: "cover", universe: ["a"], elements: ["a"] })));
    lines.push(attempt("secret-name", () => setCover({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => setCover({ name: "main", op: "status", password: "x" } as unknown as SetCoverSpec)));
    lines.push(attempt("unknown-field", () => setCover({ name: "main", op: "status", retries: 3 } as unknown as SetCoverSpec)));

    lines.push(`clean ${describe(setCover({ name: "main", op: "cover", universe: ["a", "b", "c", "d"] }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(setCover({ name: "main", op: "add-set", id: "s1", elements: ["a", "b"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SetCoverSpec, SetCoverResult>("setCover", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SetCoverSpec, SetCoverResult>("setCover", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-elements", () =>
      trap<SetCoverSpec, SetCoverResult>("setCover", { name: "other", op: "add-set", id: "s9", elements: "ab" })));
    lines.push(`clean ${describe(setCover({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(setCover({ name: "main", op: "add-set", id: "s1", elements: ["a", "b"] })));
    lines.push(describe(setCover({ name: "main", op: "add-set", id: "s2", elements: ["b", "c"] })));
    lines.push(describe(setCover({ name: "main", op: "add-set", id: "s3", elements: ["c", "d"] })));
    lines.push(describe(setCover({ name: "main", op: "add-set", id: "s4", elements: ["a", "d"] })));
    const g = gate({ question: "finish set-cover?" });
    const status = setCover({ name: "main", op: "cover", universe: ["a", "b", "c", "d"] });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
