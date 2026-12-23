// Retry-policy trap test workflow (PM 2026-12-23d slice 7).
// Modes: basic/mock (flaky loop: fail, fail, succeed
// under declared backoff/jitter), exhausted (always fail,
// maxAttempts bound named), delay-budget (cumulative
// delay budget bound named), hostile (battery of refused
// specs caught by name around one clean policy),
// direct-hostile (direct trap() garbage caught), kill
// (first attempt fails, slow exec — SIGKILL cross-shift:
// sequence continues, attempts journaled once).
import {
  exec,
  retryPolicy,
  type RetryPolicyResult,
  type RetryPolicySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RetryInput {
  mode: string;
  label: string;
}
export interface RetryOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { reason?: string };
    return `${label} UNEXPECTED-OK ${JSON.stringify(r?.reason ?? r).slice(0, 80)}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

function describe(r: RetryPolicyResult): string {
  return `${r.name}:attempt${r.attempt}/${r.maxAttempts}:retry=${r.retry}` +
    `:delay=${r.delayMs}:left=${r.attemptsLeft}:exhausted=${r.exhausted}:${r.reason}`;
}

export default function run(input: RetryInput): RetryOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const policy = {
      name: "flaky", maxAttempts: 3, baseBackoffMs: 10, jitterMs: 5,
    };
    let result: RetryPolicyResult | null = null;
    for (let attemptNo = 1; attemptNo <= 3; attemptNo++) {
      const succeeded = attemptNo === 3;
      result = retryPolicy({
        ...policy, attempt: attemptNo,
        outcome: succeeded ? "succeeded" : "failed",
        ...(succeeded ? {} : { error: `boom-${attemptNo}` }),
      });
      lines.push(describe(result));
      if (!result.retry) break;
    }
    return { value: `${input.mode}:${result ? describe(result) : "none"}`, lines };
  }
  if (input.mode === "exhausted") {
    const policy = { name: "always-down", maxAttempts: 2, baseBackoffMs: 5 };
    const a = retryPolicy({ ...policy, attempt: 1, outcome: "failed", error: "down" });
    const b = retryPolicy({ ...policy, attempt: 2, outcome: "failed", error: "still down" });
    return { value: `exhausted:${describe(a)}|${describe(b)}`, lines };
  }
  if (input.mode === "delay-budget") {
    const policy = {
      name: "budgeted", maxAttempts: 5, baseBackoffMs: 100, maxTotalDelayMs: 150,
    };
    const a = retryPolicy({ ...policy, attempt: 1, outcome: "failed" });
    const b = retryPolicy({ ...policy, attempt: 2, outcome: "failed" });
    return { value: `delay-budget:${describe(a)}|${describe(b)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("bad-max-attempts", () =>
      retryPolicy({ name: "h1", attempt: 1, maxAttempts: 99, outcome: "failed" })));
    lines.push(attempt("attempt-beyond-max", () =>
      retryPolicy({ name: "h2", attempt: 3, maxAttempts: 2, outcome: "failed" })));
    lines.push(attempt("bad-outcome", () =>
      retryPolicy({
        name: "h3", attempt: 1, maxAttempts: 2, outcome: "meh",
      } as unknown as RetryPolicySpec)));
    lines.push(attempt("bad-backoff", () =>
      retryPolicy({ name: "h4", attempt: 1, maxAttempts: 2, baseBackoffMs: -5, outcome: "failed" })));
    lines.push(attempt("secret-name", () =>
      retryPolicy({ name: "apiKey", attempt: 1, maxAttempts: 2, outcome: "failed" })));
    lines.push(attempt("secret-field", () =>
      retryPolicy({
        name: "h5", attempt: 1, maxAttempts: 2, outcome: "failed", password: "y",
      } as unknown as RetryPolicySpec)));
    lines.push(attempt("unknown-field", () =>
      retryPolicy({
        name: "h6", attempt: 1, maxAttempts: 2, outcome: "failed", factor: 2,
      } as unknown as RetryPolicySpec)));
    const policy = { name: "hostile", maxAttempts: 3, baseBackoffMs: 5 };
    const a = retryPolicy({ ...policy, attempt: 1, outcome: "failed", error: "boom" });
    lines.push(attempt("policy-drift", () =>
      retryPolicy({ name: "hostile", attempt: 2, maxAttempts: 9, baseBackoffMs: 5, outcome: "failed" })));
    lines.push(attempt("attempt-skip", () =>
      retryPolicy({ ...policy, attempt: 3, outcome: "failed" })));
    const b = retryPolicy({ ...policy, attempt: 2, outcome: "succeeded" });
    lines.push(`clean ${describe(a)}|${describe(b)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-garbage", () =>
      trap<RetryPolicySpec, RetryPolicyResult>("retryPolicy", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RetryPolicySpec, RetryPolicyResult>("retryPolicy", {
        name: "d1", attempt: 1, maxAttempts: 2, outcome: "failed", apiToken: "y",
      })));
    lines.push(attempt("direct-beyond-max", () =>
      trap<RetryPolicySpec, RetryPolicyResult>("retryPolicy", {
        name: "d2", attempt: 5, maxAttempts: 2, outcome: "failed",
      })));
    const clean = retryPolicy({
      name: "direct", attempt: 1, maxAttempts: 2, outcome: "succeeded",
    });
    lines.push(`clean ${describe(clean)}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    const policy = { name: "kill", maxAttempts: 3, baseBackoffMs: 5 };
    const a = retryPolicy({ ...policy, attempt: 1, outcome: "failed", error: "boom" });
    lines.push(`first ${describe(a)}`);
    const slow = exec({ cmd: "sh", args: ["-c", "sleep 8; printf slow-done"] });
    const b = retryPolicy({ ...policy, attempt: 2, outcome: "succeeded" });
    return { value: `kill:${slow.stdout}:${describe(a)}|${describe(b)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
