// Token-bucket trap test workflow (PM
// 2026-12-23l slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  tokenBucket,
  type TokenBucketResult,
  type TokenBucketSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TokenBucketInput { mode: string; label: string }
export interface TokenBucketOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TokenBucketResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}`;
}

export default function run(
  input: TokenBucketInput,
): TokenBucketOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(tokenBucket({ name: "bucket", op: "open", capacity: 10, rate: 2 })));
    lines.push(describe(tokenBucket({ name: "bucket", op: "consume", tokens: 3 })));
    lines.push(describe(tokenBucket({ name: "bucket", op: "consume", tokens: 4, ticks: 2 })));
    lines.push(describe(tokenBucket({ name: "bucket", op: "status" })));
    lines.push(describe(tokenBucket({ name: "bucket", op: "consume", tokens: 6, ticks: 1 })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(tokenBucket({ name: "bucket", op: "open", capacity: 5, rate: 1 })));
    lines.push(attempt("bad-op", () => tokenBucket({ name: "bucket", op: "peek" } as unknown as TokenBucketSpec)));
    lines.push(attempt("over-consume", () => tokenBucket({ name: "bucket", op: "consume", tokens: 6 })));
    lines.push(attempt("reopen", () => tokenBucket({ name: "bucket", op: "open", capacity: 9, rate: 1 })));
    lines.push(attempt("tokens-zero", () => tokenBucket({ name: "bucket", op: "consume", tokens: 0 })));
    lines.push(attempt("tokens-on-open", () => tokenBucket({ name: "bucket", op: "open", capacity: 9, rate: 1, tokens: 1 })));
    lines.push(attempt("capacity-on-consume", () => tokenBucket({ name: "bucket", op: "consume", tokens: 1, capacity: 9 })));
    lines.push(attempt("secret-name", () => tokenBucket({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => tokenBucket({ name: "bucket", op: "status", password: "x" } as unknown as TokenBucketSpec)));
    lines.push(attempt("unknown-field", () => tokenBucket({ name: "bucket", op: "status", retries: 3 } as unknown as TokenBucketSpec)));
    lines.push(`clean ${describe(tokenBucket({ name: "bucket", op: "consume", tokens: 2, ticks: 3 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(tokenBucket({ name: "bucket", op: "open", capacity: 4, rate: 1 })));
    lines.push(attempt("direct-garbage", () =>
      trap<TokenBucketSpec, TokenBucketResult>("tokenBucket", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TokenBucketSpec, TokenBucketResult>("tokenBucket", { name: "bucket", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-tokens-garbage", () =>
      trap<TokenBucketSpec, TokenBucketResult>("tokenBucket", { name: "bucket", op: "consume", tokens: "many" })));
    lines.push(`clean ${describe(tokenBucket({ name: "bucket", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(tokenBucket({ name: "bucket", op: "open", capacity: 10, rate: 2 })));
    const g = gate({ question: "finish token-bucket?" });
    lines.push(describe(tokenBucket({ name: "bucket", op: "consume", tokens: 3, ticks: 1 })));
    const status = tokenBucket({ name: "bucket", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
