// hartley-entropy trap test workflow (PM 2026-12-25p slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hartleyEntropy,
  type HartleyEntropyResult,
  type HartleyEntropySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HartleyEntropyInput { mode: string; label: string }
export interface HartleyEntropyOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HartleyEntropyResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HartleyEntropyInput,
): HartleyEntropyOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hartleyEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2] })));
    lines.push(describe(hartleyEntropy({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(hartleyEntropy({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hartleyEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2] })));
    lines.push(attempt("bad-op", () => hartleyEntropy({ name: "main", op: "peek" } as unknown as HartleyEntropySpec)));
    lines.push(attempt("reconfigure", () => hartleyEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2] })));
    lines.push(attempt("query-before-configure", () => hartleyEntropy({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-distribution", () => hartleyEntropy({ name: "other", op: "configure", distribution: [1] } as unknown as HartleyEntropySpec)));
    lines.push(attempt("bad-probe", () => hartleyEntropy({ name: "main", op: "query", probe: 0 } as unknown as HartleyEntropySpec)));
    lines.push(attempt("distribution-on-query", () => hartleyEntropy({ name: "main", op: "query", distribution: [0.5, 0.3, 0.2], probe: 1 } as unknown as HartleyEntropySpec)));
    lines.push(attempt("secret-name", () => hartleyEntropy({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hartleyEntropy({ name: "main", op: "status", password: "x" } as unknown as HartleyEntropySpec)));
    lines.push(attempt("unknown-field", () => hartleyEntropy({ name: "main", op: "status", retries: 3 } as unknown as HartleyEntropySpec)));
    lines.push(`clean ${describe(hartleyEntropy({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hartleyEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<HartleyEntropySpec, HartleyEntropyResult>("hartleyEntropy", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HartleyEntropySpec, HartleyEntropyResult>("hartleyEntropy", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-distribution", () =>
      trap<HartleyEntropySpec, HartleyEntropyResult>("hartleyEntropy", { name: "other", op: "configure", distribution: [1] })));
    lines.push(`clean ${describe(hartleyEntropy({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hartleyEntropy({ name: "main", op: "configure", distribution: [0.5, 0.3, 0.2] })));
    const g = gate({ question: "finish hartley-entropy?" });
    const status = hartleyEntropy({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
