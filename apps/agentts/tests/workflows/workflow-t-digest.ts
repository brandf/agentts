// T-digest trap test workflow (PM
// 2026-12-23l slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  tDigest,
  type TDigestResult,
  type TDigestSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TDigestInput { mode: string; label: string }
export interface TDigestOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TDigestResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}`;
}

export default function run(
  input: TDigestInput,
): TDigestOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(tDigest({ name: "digest", op: "add", sample: 10 })));
    lines.push(describe(tDigest({ name: "digest", op: "add", sample: 20 })));
    lines.push(describe(tDigest({ name: "digest", op: "add", sample: 30 })));
    lines.push(describe(tDigest({ name: "digest", op: "add", sample: 40 })));
    lines.push(describe(tDigest({ name: "digest", op: "add", sample: 100 })));
    lines.push(describe(tDigest({ name: "digest", op: "quantile", permille: 500 })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(tDigest({ name: "digest", op: "add", sample: 10 })));
    lines.push(attempt("bad-op", () => tDigest({ name: "digest", op: "peek" } as unknown as TDigestSpec)));
    lines.push(attempt("bad-sample", () => tDigest({ name: "digest", op: "add", sample: -5 })));
    lines.push(attempt("bad-permille", () => tDigest({ name: "digest", op: "quantile", permille: 1001 })));
    lines.push(attempt("bad-centroids", () => tDigest({ name: "digest", op: "merge", centroids: ["x"] })));
    lines.push(attempt("sample-on-quantile", () => tDigest({ name: "digest", op: "quantile", permille: 500, sample: 1 })));
    lines.push(attempt("permille-on-add", () => tDigest({ name: "digest", op: "add", sample: 1, permille: 500 })));
    lines.push(attempt("secret-name", () => tDigest({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => tDigest({ name: "digest", op: "status", password: "x" } as unknown as TDigestSpec)));
    lines.push(attempt("unknown-field", () => tDigest({ name: "digest", op: "status", retries: 3 } as unknown as TDigestSpec)));
    lines.push(`clean ${describe(tDigest({ name: "digest", op: "merge", centroids: ["50:2"] }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(tDigest({ name: "digest", op: "add", sample: 10 })));
    lines.push(attempt("direct-garbage", () =>
      trap<TDigestSpec, TDigestResult>("tDigest", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TDigestSpec, TDigestResult>("tDigest", { name: "digest", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-sample-garbage", () =>
      trap<TDigestSpec, TDigestResult>("tDigest", { name: "digest", op: "add", sample: "many" })));
    lines.push(`clean ${describe(tDigest({ name: "digest", op: "quantile", permille: 1000 }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(tDigest({ name: "digest", op: "add", sample: 10 })));
    const g = gate({ question: "finish t-digest?" });
    lines.push(describe(tDigest({ name: "digest", op: "add", sample: 20 })));
    const status = tDigest({ name: "digest", op: "quantile", permille: 500 });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
