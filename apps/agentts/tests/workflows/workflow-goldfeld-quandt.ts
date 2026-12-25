// goldfeld-quandt trap test workflow (PM 2026-12-25c slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  goldfeldQuandt,
  type GoldfeldQuandtResult,
  type GoldfeldQuandtSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GoldfeldQuandtInput { mode: string; label: string }
export interface GoldfeldQuandtOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GoldfeldQuandtResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GoldfeldQuandtInput,
): GoldfeldQuandtOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(goldfeldQuandt({ name: "main", op: "configure", rsslow: 20, dflow: 10, rsshigh: 60, dfhigh: 10 })));
    lines.push(describe(goldfeldQuandt({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(goldfeldQuandt({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(goldfeldQuandt({ name: "main", op: "configure", rsslow: 20, dflow: 10, rsshigh: 60, dfhigh: 10 })));
    lines.push(attempt("bad-op", () => goldfeldQuandt({ name: "main", op: "peek" } as unknown as GoldfeldQuandtSpec)));
    lines.push(attempt("reconfigure", () => goldfeldQuandt({ name: "main", op: "configure", rsslow: 20, dflow: 10, rsshigh: 60, dfhigh: 10 })));
    lines.push(attempt("query-before-configure", () => goldfeldQuandt({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-rsslow", () => goldfeldQuandt({ name: "other", op: "configure", rsslow: 0, dflow: 10, rsshigh: 60, dfhigh: 10 } as unknown as GoldfeldQuandtSpec)));
    lines.push(attempt("bad-dflow", () => goldfeldQuandt({ name: "other", op: "configure", rsslow: 20, dflow: 0, rsshigh: 60, dfhigh: 10 } as unknown as GoldfeldQuandtSpec)));
    lines.push(attempt("bad-rsshigh", () => goldfeldQuandt({ name: "other", op: "configure", rsslow: 20, dflow: 10, rsshigh: 0, dfhigh: 10 } as unknown as GoldfeldQuandtSpec)));
    lines.push(attempt("bad-dfhigh", () => goldfeldQuandt({ name: "other", op: "configure", rsslow: 20, dflow: 10, rsshigh: 60, dfhigh: 0 } as unknown as GoldfeldQuandtSpec)));
    lines.push(attempt("bad-probe", () => goldfeldQuandt({ name: "main", op: "query", probe: 0 } as unknown as GoldfeldQuandtSpec)));
    lines.push(attempt("rsslow-on-query", () => goldfeldQuandt({ name: "main", op: "query", rsslow: 20, probe: 1 } as unknown as GoldfeldQuandtSpec)));
    lines.push(attempt("secret-name", () => goldfeldQuandt({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => goldfeldQuandt({ name: "main", op: "status", password: "x" } as unknown as GoldfeldQuandtSpec)));
    lines.push(attempt("unknown-field", () => goldfeldQuandt({ name: "main", op: "status", retries: 3 } as unknown as GoldfeldQuandtSpec)));
    lines.push(`clean ${describe(goldfeldQuandt({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(goldfeldQuandt({ name: "main", op: "configure", rsslow: 20, dflow: 10, rsshigh: 60, dfhigh: 10 })));
    lines.push(attempt("direct-garbage", () =>
      trap<GoldfeldQuandtSpec, GoldfeldQuandtResult>("goldfeldQuandt", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GoldfeldQuandtSpec, GoldfeldQuandtResult>("goldfeldQuandt", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-dfhigh", () =>
      trap<GoldfeldQuandtSpec, GoldfeldQuandtResult>("goldfeldQuandt", { name: "other", op: "configure", rsslow: 20, dflow: 10, rsshigh: 60, dfhigh: 0 })));
    lines.push(`clean ${describe(goldfeldQuandt({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(goldfeldQuandt({ name: "main", op: "configure", rsslow: 20, dflow: 10, rsshigh: 60, dfhigh: 10 })));
    const g = gate({ question: "finish goldfeld-quandt?" });
    const status = goldfeldQuandt({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
