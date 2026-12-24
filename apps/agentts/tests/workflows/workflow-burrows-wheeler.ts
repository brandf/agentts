// burrows-wheeler trap test workflow (PM
// 2026-12-24a slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  burrowsWheeler,
  type BurrowsWheelerResult,
  type BurrowsWheelerSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BurrowsWheelerInput { mode: string; label: string }
export interface BurrowsWheelerOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BurrowsWheelerResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BurrowsWheelerInput,
): BurrowsWheelerOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(burrowsWheeler({ name: "main", op: "configure", text: "banana" })));
    lines.push(describe(burrowsWheeler({ name: "main", op: "invert" })));
    lines.push(describe(burrowsWheeler({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(burrowsWheeler({ name: "main", op: "configure", text: "banana" })));
    lines.push(attempt("bad-op", () => burrowsWheeler({ name: "main", op: "peek" } as unknown as BurrowsWheelerSpec)));
    lines.push(attempt("reconfigure", () => burrowsWheeler({ name: "main", op: "configure", text: "mississippi" })));
    lines.push(attempt("invert-before-configure", () => burrowsWheeler({ name: "fresh", op: "invert" })));
    lines.push(attempt("empty-text", () => burrowsWheeler({ name: "other", op: "configure", text: "" })));
    lines.push(attempt("oversize-text", () => burrowsWheeler({ name: "other", op: "configure", text: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" })));
    lines.push(attempt("text-on-invert", () => burrowsWheeler({ name: "main", op: "invert", text: "banana" })));
    lines.push(attempt("secret-name", () => burrowsWheeler({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => burrowsWheeler({ name: "main", op: "status", password: "x" } as unknown as BurrowsWheelerSpec)));
    lines.push(attempt("unknown-field", () => burrowsWheeler({ name: "main", op: "status", retries: 3 } as unknown as BurrowsWheelerSpec)));
    lines.push(`clean ${describe(burrowsWheeler({ name: "main", op: "invert" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(burrowsWheeler({ name: "main", op: "configure", text: "banana" })));
    lines.push(attempt("direct-garbage", () =>
      trap<BurrowsWheelerSpec, BurrowsWheelerResult>("burrowsWheeler", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BurrowsWheelerSpec, BurrowsWheelerResult>("burrowsWheeler", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-oversize", () =>
      trap<BurrowsWheelerSpec, BurrowsWheelerResult>("burrowsWheeler", { name: "other", op: "configure", text: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" })));
    lines.push(`clean ${describe(burrowsWheeler({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(burrowsWheeler({ name: "main", op: "configure", text: "banana" })));
    const g = gate({ question: "finish burrows-wheeler?" });
    const status = burrowsWheeler({ name: "main", op: "invert" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
