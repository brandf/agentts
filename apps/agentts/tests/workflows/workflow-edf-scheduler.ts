// edf-scheduler trap test workflow (PM
// 2026-12-23n slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  edfScheduler,
  type EdfSchedulerResult,
  type EdfSchedulerSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EdfSchedulerInput { mode: string; label: string }
export interface EdfSchedulerOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EdfSchedulerResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}`;
}

export default function run(
  input: EdfSchedulerInput,
): EdfSchedulerOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(edfScheduler({ name: "shared", op: "submit", job: "alpha", deadline: 10, duration: 4, now: 0 })));
    lines.push(describe(edfScheduler({ name: "shared", op: "submit", job: "beta", deadline: 6, duration: 3, now: 0 })));
    lines.push(describe(edfScheduler({ name: "shared", op: "submit", job: "gamma", deadline: 12, duration: 5, now: 0 })));
    lines.push(describe(edfScheduler({ name: "shared", op: "next", now: 0 })));
    lines.push(describe(edfScheduler({ name: "shared", op: "complete", job: "beta" })));
    lines.push(describe(edfScheduler({ name: "shared", op: "next", now: 3 })));
    lines.push(describe(edfScheduler({ name: "shared", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(edfScheduler({ name: "shared", op: "submit", job: "alpha", deadline: 8, duration: 4, now: 0 })));
    lines.push(attempt("bad-op", () => edfScheduler({ name: "shared", op: "peek" } as unknown as EdfSchedulerSpec)));
    lines.push(attempt("infeasible-direct", () => edfScheduler({ name: "shared", op: "submit", job: "gamma", deadline: 3, duration: 4, now: 0 })));
    lines.push(attempt("infeasible-cumulative", () => edfScheduler({ name: "shared", op: "submit", job: "beta", deadline: 9, duration: 6, now: 0 })));
    lines.push(attempt("duplicate", () => edfScheduler({ name: "shared", op: "submit", job: "alpha", deadline: 20, duration: 1, now: 0 })));
    lines.push(attempt("complete-unknown", () => edfScheduler({ name: "shared", op: "complete", job: "ghost" })));
    lines.push(attempt("bad-duration", () => edfScheduler({ name: "shared", op: "submit", job: "beta", deadline: 20, duration: 0, now: 0 })));
    lines.push(attempt("deadline-on-complete", () => edfScheduler({ name: "shared", op: "complete", job: "alpha", deadline: 5 })));
    lines.push(attempt("secret-name", () => edfScheduler({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => edfScheduler({ name: "shared", op: "status", password: "x" } as unknown as EdfSchedulerSpec)));
    lines.push(attempt("unknown-field", () => edfScheduler({ name: "shared", op: "status", retries: 3 } as unknown as EdfSchedulerSpec)));
    lines.push(`clean ${describe(edfScheduler({ name: "shared", op: "submit", job: "beta", deadline: 12, duration: 4, now: 0 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(edfScheduler({ name: "shared", op: "submit", job: "alpha", deadline: 10, duration: 4, now: 0 })));
    lines.push(attempt("direct-garbage", () =>
      trap<EdfSchedulerSpec, EdfSchedulerResult>("edfScheduler", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EdfSchedulerSpec, EdfSchedulerResult>("edfScheduler", { name: "shared", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-duration-garbage", () =>
      trap<EdfSchedulerSpec, EdfSchedulerResult>("edfScheduler", { name: "shared", op: "submit", job: "beta", deadline: 10, duration: "4", now: 0 })));
    lines.push(`clean ${describe(edfScheduler({ name: "shared", op: "next", now: 0 }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(edfScheduler({ name: "shared", op: "submit", job: "alpha", deadline: 10, duration: 4, now: 0 })));
    const g = gate({ question: "finish edf-scheduler?" });
    lines.push(describe(edfScheduler({ name: "shared", op: "submit", job: "beta", deadline: 6, duration: 3, now: 0 })));
    const status = edfScheduler({ name: "shared", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
