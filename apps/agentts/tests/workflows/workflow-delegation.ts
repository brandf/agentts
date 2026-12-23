// Delegation trap test workflow (PM 2026-12-23d slice 5).
// Modes: basic/mock (delegate with context, result
// round-trip), timeout (slow role, short timeoutMs),
// fail/garbage (bad role caught), hostile (battery of
// refused specs caught by name, then one clean
// delegation), direct-hostile (direct trap() garbage
// caught), kill (delegate, then slow exec — SIGKILL
// cross-shift: same result, role ran once).
import {
  delegate,
  exec,
  type DelegateResult,
  type DelegateSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DelegationInput {
  mode: string;
  label: string;
}
export interface DelegationOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { result?: unknown };
    return `${label} UNEXPECTED-OK ${JSON.stringify(r?.result ?? r).slice(0, 80)}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

function describe(r: DelegateResult): string {
  return `role=${r.role}:result=${JSON.stringify(r.result)}`;
}

export default function run(input: DelegationInput): DelegationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const r = delegate({
      role: "researcher",
      task: `summarize-${input.label}`,
      context: { topic: "deploys", depth: 2 },
    });
    return { value: `${input.mode}:${describe(r)}`, lines };
  }
  if (input.mode === "timeout") {
    lines.push(attempt("timeout", () =>
      delegate({ role: "slow", task: "think hard", timeoutMs: 300 })));
    return { value: "timeout-caught", lines };
  }
  if (input.mode === "fail" || input.mode === "garbage") {
    lines.push(attempt(input.mode, () =>
      delegate({ role: input.mode, task: "anything" })));
    return { value: `${input.mode}-caught`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("unknown-role", () =>
      delegate({ role: "ghost", task: "q" })));
    lines.push(attempt("empty-task", () =>
      delegate({ role: "researcher", task: "" })));
    lines.push(attempt("secret-role", () =>
      delegate({ role: "apiKey", task: "q" })));
    lines.push(attempt("secret-context", () =>
      delegate({ role: "researcher", task: "q", context: { apiToken: "x" } })));
    lines.push(attempt("bad-timeout", () =>
      delegate({ role: "researcher", task: "q", timeoutMs: 0 })));
    lines.push(attempt("secret-field", () =>
      delegate({ role: "researcher", task: "q", password: "x" } as unknown as DelegateSpec)));
    lines.push(attempt("unknown-field", () =>
      delegate({ role: "researcher", task: "q", priority: 1 } as unknown as DelegateSpec)));
    const r = delegate({ role: "researcher", task: "clean-task" });
    lines.push(`clean ${describe(r)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-garbage", () =>
      trap<DelegateSpec, DelegateResult>("delegate", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DelegateSpec, DelegateResult>("delegate", {
        role: "researcher", task: "q", apiToken: "x",
      })));
    lines.push(attempt("direct-unknown-role", () =>
      trap<DelegateSpec, DelegateResult>("delegate", { role: "ghost", task: "q" })));
    const r = delegate({ role: "researcher", task: "direct-clean" });
    lines.push(`clean ${describe(r)}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    const r = delegate({ role: "counting", task: "kill-task" });
    lines.push(`before-kill ${describe(r)}`);
    const slow = exec({ cmd: "sh", args: ["-c", "sleep 8; printf slow-done"] });
    return { value: `kill:${slow.stdout}:${describe(r)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
