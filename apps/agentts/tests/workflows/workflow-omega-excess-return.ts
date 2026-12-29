// omega-excess-return trap test workflow (sequence 2026-12-29d slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  omegaExcessReturn,
  type OmegaExcessReturnResult,
  type OmegaExcessReturnSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface OmegaExcessReturnInput { mode: string; label: string }
export interface OmegaExcessReturnOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: OmegaExcessReturnResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: OmegaExcessReturnInput,
): OmegaExcessReturnOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(omegaExcessReturn({ name: "main", op: "configure", omegaexcessfigures: [0.14, 0.06] })));
    lines.push(describe(omegaExcessReturn({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(omegaExcessReturn({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(omegaExcessReturn({ name: "main", op: "configure", omegaexcessfigures: [0.14, 0.06] })));
    lines.push(attempt("bad-op", () => omegaExcessReturn({ name: "main", op: "peek" } as unknown as OmegaExcessReturnSpec)));
    lines.push(attempt("reconfigure", () => omegaExcessReturn({ name: "main", op: "configure", omegaexcessfigures: [0.14, 0.06] })));
    lines.push(attempt("query-before-configure", () => omegaExcessReturn({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-omegaexcessfigures", () => omegaExcessReturn({ name: "other", op: "configure", omegaexcessfigures: [] } as unknown as OmegaExcessReturnSpec)));
    lines.push(attempt("bad-probe", () => omegaExcessReturn({ name: "main", op: "query", probe: 0 } as unknown as OmegaExcessReturnSpec)));
    lines.push(attempt("omegaexcessfigures-on-query", () => omegaExcessReturn({ name: "main", op: "query", omegaexcessfigures: [0.14, 0.06], probe: 1 } as unknown as OmegaExcessReturnSpec)));
    lines.push(attempt("secret-name", () => omegaExcessReturn({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => omegaExcessReturn({ name: "main", op: "status", password: "x" } as unknown as OmegaExcessReturnSpec)));
    lines.push(attempt("unknown-field", () => omegaExcessReturn({ name: "main", op: "status", retries: 3 } as unknown as OmegaExcessReturnSpec)));
    lines.push(`clean ${describe(omegaExcessReturn({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(omegaExcessReturn({ name: "main", op: "configure", omegaexcessfigures: [0.14, 0.06] })));
    lines.push(attempt("direct-garbage", () =>
      trap<OmegaExcessReturnSpec, OmegaExcessReturnResult>("omegaExcessReturn", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<OmegaExcessReturnSpec, OmegaExcessReturnResult>("omegaExcessReturn", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-omegaexcessfigures", () =>
      trap<OmegaExcessReturnSpec, OmegaExcessReturnResult>("omegaExcessReturn", { name: "other", op: "configure", omegaexcessfigures: [] })));
    lines.push(`clean ${describe(omegaExcessReturn({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(omegaExcessReturn({ name: "main", op: "configure", omegaexcessfigures: [0.14, 0.06] })));
    const g = gate({ question: "finish omega-excess-return?" });
    const status = omegaExcessReturn({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
