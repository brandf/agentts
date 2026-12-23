// Budget-alert trap test workflow (PM 2026-12-23d slice 3).
// Modes: basic (ok -> warn both thresholds -> warn again,
// alerts once), park (hard cap parks held; operator raise
// resumes raised; next check under raised cap), hostile
// (battery of refused specs caught by name around one
// clean budget), direct-hostile (direct trap() garbage
// caught), kill (warn alert, slow exec — SIGKILL
// cross-shift: restart reaches the cap and parks, alerts
// journaled once), mock (hard cap parks identically).
import {
  budgetAlert,
  exec,
  type BudgetAlertResult,
  type BudgetAlertSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BudgetInput {
  mode: string;
  label: string;
}
export interface BudgetOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK ${JSON.stringify(r?.status ?? r).slice(0, 80)}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

function describe(r: BudgetAlertResult): string {
  return `${r.name}:${r.status}:$${r.costUsd}/${r.tokens}tok:cap$${r.capUsd}/${r.capTokens}tok:alerts=${r.alerts.join("+") || "none"}`;
}

const THRESHOLDS = { warnUsd: 8, capUsd: 10, warnTokens: 800, capTokens: 1000 };

export default function run(input: BudgetInput): BudgetOut {
  const lines: string[] = [];
  if (input.mode === "basic") {
    const a = budgetAlert({ name: "basic", costUsd: 2, tokens: 100, ...THRESHOLDS });
    const b = budgetAlert({ name: "basic", costUsd: 9, tokens: 900, ...THRESHOLDS });
    const c = budgetAlert({ name: "basic", costUsd: 9.5, tokens: 950, ...THRESHOLDS });
    return { value: `basic:${describe(a)}|${describe(b)}|${describe(c)}`, lines };
  }
  if (input.mode === "park" || input.mode === "mock") {
    const raised = budgetAlert({ name: "park", costUsd: 12, tokens: 100, ...THRESHOLDS });
    lines.push(`raised ${describe(raised)}`);
    const after = budgetAlert({ name: "park", costUsd: 13, tokens: 200, ...THRESHOLDS });
    return { value: `${input.mode}:${describe(raised)}|${describe(after)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("no-cap", () =>
      budgetAlert({ name: "x1", costUsd: 1 })));
    lines.push(attempt("warn-inverted", () =>
      budgetAlert({ name: "x2", costUsd: 1, warnUsd: 10, capUsd: 10 })));
    lines.push(attempt("negative-spend", () =>
      budgetAlert({ name: "x3", costUsd: -1, capUsd: 10 })));
    lines.push(attempt("bad-tokens", () =>
      budgetAlert({ name: "x4", tokens: 1.5, capTokens: 100 })));
    lines.push(attempt("secret-name", () =>
      budgetAlert({ name: "apiKey", costUsd: 1, capUsd: 10 })));
    lines.push(attempt("secret-field", () =>
      budgetAlert({ name: "x5", costUsd: 1, capUsd: 10, password: "y" } as unknown as BudgetAlertSpec)));
    lines.push(attempt("unknown-field", () =>
      budgetAlert({ name: "x6", costUsd: 1, capUsd: 10, currency: "USD" } as unknown as BudgetAlertSpec)));
    const clean = budgetAlert({ name: "hostile", costUsd: 5, tokens: 100, ...THRESHOLDS });
    lines.push(attempt("threshold-drift", () =>
      budgetAlert({ name: "hostile", costUsd: 6, tokens: 100, warnUsd: 8, capUsd: 99, warnTokens: 800, capTokens: 1000 })));
    lines.push(attempt("decreasing-spend", () =>
      budgetAlert({ name: "hostile", costUsd: 4, tokens: 100, ...THRESHOLDS })));
    const after = budgetAlert({ name: "hostile", costUsd: 6, tokens: 100, ...THRESHOLDS });
    lines.push(`clean ${describe(clean)}|${describe(after)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-garbage", () =>
      trap<BudgetAlertSpec, BudgetAlertResult>("budgetAlert", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BudgetAlertSpec, BudgetAlertResult>("budgetAlert", {
        name: "d1", costUsd: 1, capUsd: 10, apiToken: "y",
      })));
    lines.push(attempt("direct-no-cap", () =>
      trap<BudgetAlertSpec, BudgetAlertResult>("budgetAlert", { name: "d2", costUsd: 1 })));
    const clean = budgetAlert({ name: "direct", costUsd: 1, capUsd: 10 });
    lines.push(`clean ${describe(clean)}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    const warn = budgetAlert({ name: "kill", costUsd: 9, tokens: 100, ...THRESHOLDS });
    lines.push(`warn ${describe(warn)}`);
    const slow = exec({ cmd: "sh", args: ["-c", "sleep 8; printf slow-done"] });
    const raised = budgetAlert({ name: "kill", costUsd: 12, tokens: 200, ...THRESHOLDS });
    return { value: `kill:${slow.stdout}:${describe(warn)}|${describe(raised)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
