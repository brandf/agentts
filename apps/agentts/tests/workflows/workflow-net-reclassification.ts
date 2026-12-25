// net-reclassification trap test workflow (PM 2026-12-25i slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  netReclassification,
  type NetReclassificationResult,
  type NetReclassificationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NetReclassificationInput { mode: string; label: string }
export interface NetReclassificationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NetReclassificationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NetReclassificationInput,
): NetReclassificationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(netReclassification({ name: "main", op: "configure", eventsup: 30, eventsdown: 10, eventstotal: 100, noneventsup: 20, noneventsdown: 40, noneventstotal: 200 })));
    lines.push(describe(netReclassification({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(netReclassification({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(netReclassification({ name: "main", op: "configure", eventsup: 30, eventsdown: 10, eventstotal: 100, noneventsup: 20, noneventsdown: 40, noneventstotal: 200 })));
    lines.push(attempt("bad-op", () => netReclassification({ name: "main", op: "peek" } as unknown as NetReclassificationSpec)));
    lines.push(attempt("reconfigure", () => netReclassification({ name: "main", op: "configure", eventsup: 30, eventsdown: 10, eventstotal: 100, noneventsup: 20, noneventsdown: 40, noneventstotal: 200 })));
    lines.push(attempt("query-before-configure", () => netReclassification({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-eventsup", () => netReclassification({ name: "other", op: "configure", eventsup: -1, eventsdown: 10, eventstotal: 100, noneventsup: 20, noneventsdown: 40, noneventstotal: 200 } as unknown as NetReclassificationSpec)));
    lines.push(attempt("bad-eventsdown", () => netReclassification({ name: "other", op: "configure", eventsup: 30, eventsdown: -1, eventstotal: 100, noneventsup: 20, noneventsdown: 40, noneventstotal: 200 } as unknown as NetReclassificationSpec)));
    lines.push(attempt("bad-eventstotal", () => netReclassification({ name: "other", op: "configure", eventsup: 30, eventsdown: 10, eventstotal: 0, noneventsup: 20, noneventsdown: 40, noneventstotal: 200 } as unknown as NetReclassificationSpec)));
    lines.push(attempt("bad-noneventsup", () => netReclassification({ name: "other", op: "configure", eventsup: 30, eventsdown: 10, eventstotal: 100, noneventsup: -1, noneventsdown: 40, noneventstotal: 200 } as unknown as NetReclassificationSpec)));
    lines.push(attempt("bad-noneventsdown", () => netReclassification({ name: "other", op: "configure", eventsup: 30, eventsdown: 10, eventstotal: 100, noneventsup: 20, noneventsdown: -1, noneventstotal: 200 } as unknown as NetReclassificationSpec)));
    lines.push(attempt("bad-noneventstotal", () => netReclassification({ name: "other", op: "configure", eventsup: 30, eventsdown: 10, eventstotal: 100, noneventsup: 20, noneventsdown: 40, noneventstotal: 0 } as unknown as NetReclassificationSpec)));
    lines.push(attempt("bad-probe", () => netReclassification({ name: "main", op: "query", probe: 0 } as unknown as NetReclassificationSpec)));
    lines.push(attempt("eventsup-on-query", () => netReclassification({ name: "main", op: "query", eventsup: 30, probe: 1 } as unknown as NetReclassificationSpec)));
    lines.push(attempt("secret-name", () => netReclassification({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => netReclassification({ name: "main", op: "status", password: "x" } as unknown as NetReclassificationSpec)));
    lines.push(attempt("unknown-field", () => netReclassification({ name: "main", op: "status", retries: 3 } as unknown as NetReclassificationSpec)));
    lines.push(`clean ${describe(netReclassification({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(netReclassification({ name: "main", op: "configure", eventsup: 30, eventsdown: 10, eventstotal: 100, noneventsup: 20, noneventsdown: 40, noneventstotal: 200 })));
    lines.push(attempt("direct-garbage", () =>
      trap<NetReclassificationSpec, NetReclassificationResult>("netReclassification", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NetReclassificationSpec, NetReclassificationResult>("netReclassification", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-noneventstotal", () =>
      trap<NetReclassificationSpec, NetReclassificationResult>("netReclassification", { name: "other", op: "configure", eventsup: 30, eventsdown: 10, eventstotal: 100, noneventsup: 20, noneventsdown: 40, noneventstotal: 0 })));
    lines.push(`clean ${describe(netReclassification({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(netReclassification({ name: "main", op: "configure", eventsup: 30, eventsdown: 10, eventstotal: 100, noneventsup: 20, noneventsdown: 40, noneventstotal: 200 })));
    const g = gate({ question: "finish net-reclassification?" });
    const status = netReclassification({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
