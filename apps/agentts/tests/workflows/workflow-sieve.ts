// sieve trap test workflow (PM
// 2026-12-23z slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  sieve,
  type SieveResult,
  type SieveSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SieveInput { mode: string; label: string }
export interface SieveOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SieveResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SieveInput,
): SieveOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(sieve({ name: "main", op: "configure", limit: 50 })));
    lines.push(describe(sieve({ name: "main", op: "compute" })));
    lines.push(describe(sieve({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(sieve({ name: "main", op: "configure", limit: 50 })));
    lines.push(attempt("bad-op", () => sieve({ name: "main", op: "peek" } as unknown as SieveSpec)));
    lines.push(attempt("reconfigure", () => sieve({ name: "main", op: "configure", limit: 10 })));
    lines.push(attempt("compute-before-configure", () => sieve({ name: "fresh", op: "compute" })));
    lines.push(attempt("bad-limit", () => sieve({ name: "other", op: "configure", limit: 1 })));
    lines.push(attempt("huge-limit", () => sieve({ name: "other", op: "configure", limit: 100001 })));
    lines.push(attempt("limit-on-compute", () => sieve({ name: "main", op: "compute", limit: 10 })));
    lines.push(attempt("secret-name", () => sieve({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => sieve({ name: "main", op: "status", password: "x" } as unknown as SieveSpec)));
    lines.push(attempt("unknown-field", () => sieve({ name: "main", op: "status", retries: 3 } as unknown as SieveSpec)));
    lines.push(`clean ${describe(sieve({ name: "main", op: "compute" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(sieve({ name: "main", op: "configure", limit: 50 })));
    lines.push(attempt("direct-garbage", () =>
      trap<SieveSpec, SieveResult>("sieve", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SieveSpec, SieveResult>("sieve", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-limit", () =>
      trap<SieveSpec, SieveResult>("sieve", { name: "other", op: "configure", limit: 1 })));
    lines.push(`clean ${describe(sieve({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(sieve({ name: "main", op: "configure", limit: 50 })));
    const g = gate({ question: "finish sieve?" });
    const status = sieve({ name: "main", op: "compute" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
