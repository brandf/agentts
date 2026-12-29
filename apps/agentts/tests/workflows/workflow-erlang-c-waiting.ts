// erlang-c-waiting trap test workflow (sequence 2026-12-28 slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  erlangCWaiting,
  type ErlangCWaitingResult,
  type ErlangCWaitingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ErlangCWaitingInput { mode: string; label: string }
export interface ErlangCWaitingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ErlangCWaitingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ErlangCWaitingInput,
): ErlangCWaitingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(erlangCWaiting({ name: "main", op: "configure", erlangcfigures: [5, 3, 2] })));
    lines.push(describe(erlangCWaiting({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(erlangCWaiting({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(erlangCWaiting({ name: "main", op: "configure", erlangcfigures: [5, 3, 2] })));
    lines.push(attempt("bad-op", () => erlangCWaiting({ name: "main", op: "peek" } as unknown as ErlangCWaitingSpec)));
    lines.push(attempt("reconfigure", () => erlangCWaiting({ name: "main", op: "configure", erlangcfigures: [5, 3, 2] })));
    lines.push(attempt("query-before-configure", () => erlangCWaiting({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-erlangcfigures", () => erlangCWaiting({ name: "other", op: "configure", erlangcfigures: [] } as unknown as ErlangCWaitingSpec)));
    lines.push(attempt("bad-probe", () => erlangCWaiting({ name: "main", op: "query", probe: 0 } as unknown as ErlangCWaitingSpec)));
    lines.push(attempt("erlangcfigures-on-query", () => erlangCWaiting({ name: "main", op: "query", erlangcfigures: [5, 3, 2], probe: 1 } as unknown as ErlangCWaitingSpec)));
    lines.push(attempt("secret-name", () => erlangCWaiting({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => erlangCWaiting({ name: "main", op: "status", password: "x" } as unknown as ErlangCWaitingSpec)));
    lines.push(attempt("unknown-field", () => erlangCWaiting({ name: "main", op: "status", retries: 3 } as unknown as ErlangCWaitingSpec)));
    lines.push(`clean ${describe(erlangCWaiting({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(erlangCWaiting({ name: "main", op: "configure", erlangcfigures: [5, 3, 2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ErlangCWaitingSpec, ErlangCWaitingResult>("erlangCWaiting", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ErlangCWaitingSpec, ErlangCWaitingResult>("erlangCWaiting", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-erlangcfigures", () =>
      trap<ErlangCWaitingSpec, ErlangCWaitingResult>("erlangCWaiting", { name: "other", op: "configure", erlangcfigures: [] })));
    lines.push(`clean ${describe(erlangCWaiting({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(erlangCWaiting({ name: "main", op: "configure", erlangcfigures: [5, 3, 2] })));
    const g = gate({ question: "finish erlang-c-waiting?" });
    const status = erlangCWaiting({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
