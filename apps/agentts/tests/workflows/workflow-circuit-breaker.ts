// Circuit-breaker trap test workflow (PM 2026-12-23e slice 1).
// Modes: basic/mock (fail to threshold, open refusal named,
// cooldown sleep via exec, half-open probe success closes),
// probe-fail (probe failure re-opens, second probe closes),
// hostile (battery of refused specs caught by name around
// one clean breaker), direct-hostile (direct trap() garbage
// caught), kill (breaker opens, slow exec — SIGKILL
// cross-shift: open state exact, refused, probe closes).
import {
  circuitBreaker,
  exec,
  type CircuitBreakerResult,
  type CircuitBreakerSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CircuitInput {
  mode: string;
  label: string;
}
export interface CircuitOut {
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

function describe(r: CircuitBreakerResult): string {
  return `${r.key}:${r.state}:allowed=${r.allowed}:failures=${r.failures}` +
    `/${r.failureThreshold}:retryAfter=${r.retryAfterMs}:${r.reason}`;
}

export default function run(input: CircuitInput): CircuitOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const policy = { key: "api", failureThreshold: 2, cooldownMs: 300 };
    lines.push(describe(circuitBreaker({ ...policy, outcome: "check" })));
    lines.push(describe(circuitBreaker(
      { ...policy, outcome: "failed", error: "boom-1" })));
    // Success resets the consecutive count.
    lines.push(describe(circuitBreaker({ ...policy, outcome: "succeeded" })));
    lines.push(describe(circuitBreaker(
      { ...policy, outcome: "failed", error: "boom-2" })));
    const opened = circuitBreaker(
      { ...policy, outcome: "failed", error: "boom-3" });
    lines.push(describe(opened));
    lines.push(attempt("open-check", () =>
      circuitBreaker({ ...policy, outcome: "check" })));
    // A different key is independent while "api" is open.
    lines.push(describe(circuitBreaker(
      { key: "db", failureThreshold: 2, cooldownMs: 300, outcome: "check" })));
    exec({ cmd: "sh", args: ["-c", "sleep 0.5; printf cooled"] });
    const probe = circuitBreaker({ ...policy, outcome: "check" });
    lines.push(describe(probe));
    lines.push(attempt("second-check", () =>
      circuitBreaker({ ...policy, outcome: "check" })));
    const closed = circuitBreaker({ ...policy, outcome: "succeeded" });
    lines.push(describe(closed));
    return { value: `${input.mode}:${describe(closed)}`, lines };
  }
  if (input.mode === "probe-fail") {
    const policy = { key: "flaky", failureThreshold: 1, cooldownMs: 200 };
    lines.push(describe(circuitBreaker(
      { ...policy, outcome: "failed", error: "down" })));
    exec({ cmd: "sh", args: ["-c", "sleep 0.4; printf cooled"] });
    lines.push(describe(circuitBreaker({ ...policy, outcome: "check" })));
    const reopened = circuitBreaker(
      { ...policy, outcome: "failed", error: "still down" });
    lines.push(describe(reopened));
    lines.push(attempt("reopened-check", () =>
      circuitBreaker({ ...policy, outcome: "check" })));
    exec({ cmd: "sh", args: ["-c", "sleep 0.4; printf cooled"] });
    const closed = circuitBreaker({ ...policy, outcome: "succeeded" });
    lines.push(describe(closed));
    return { value: `probe-fail:${describe(closed)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("bad-threshold", () =>
      circuitBreaker({ key: "h1", failureThreshold: 0, cooldownMs: 10, outcome: "check" })));
    lines.push(attempt("bad-cooldown", () =>
      circuitBreaker({ key: "h2", failureThreshold: 2, cooldownMs: -5, outcome: "check" })));
    lines.push(attempt("bad-outcome", () =>
      circuitBreaker({
        key: "h3", failureThreshold: 2, cooldownMs: 10, outcome: "meh",
      } as unknown as CircuitBreakerSpec)));
    lines.push(attempt("error-mismatch", () =>
      circuitBreaker({
        key: "h4", failureThreshold: 2, cooldownMs: 10,
        outcome: "check", error: "nope",
      })));
    lines.push(attempt("secret-key", () =>
      circuitBreaker({ key: "apiKey", failureThreshold: 2, cooldownMs: 10, outcome: "check" })));
    lines.push(attempt("secret-field", () =>
      circuitBreaker({
        key: "h5", failureThreshold: 2, cooldownMs: 10, outcome: "check",
        password: "y",
      } as unknown as CircuitBreakerSpec)));
    lines.push(attempt("unknown-field", () =>
      circuitBreaker({
        key: "h6", failureThreshold: 2, cooldownMs: 10, outcome: "check",
        windowMs: 5,
      } as unknown as CircuitBreakerSpec)));
    const policy = { key: "hostile", failureThreshold: 2, cooldownMs: 10 };
    const a = circuitBreaker({ ...policy, outcome: "failed", error: "boom" });
    lines.push(attempt("policy-drift", () =>
      circuitBreaker({ key: "hostile", failureThreshold: 9, cooldownMs: 10, outcome: "check" })));
    const b = circuitBreaker({ ...policy, outcome: "succeeded" });
    lines.push(`clean ${describe(a)}|${describe(b)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-garbage", () =>
      trap<CircuitBreakerSpec, CircuitBreakerResult>("circuitBreaker", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CircuitBreakerSpec, CircuitBreakerResult>("circuitBreaker", {
        key: "d1", failureThreshold: 2, cooldownMs: 10, outcome: "check",
        apiToken: "y",
      })));
    lines.push(attempt("direct-bad-threshold", () =>
      trap<CircuitBreakerSpec, CircuitBreakerResult>("circuitBreaker", {
        key: "d2", failureThreshold: 999, cooldownMs: 10, outcome: "check",
      })));
    const clean = circuitBreaker(
      { key: "direct", failureThreshold: 2, cooldownMs: 10, outcome: "check" });
    lines.push(`clean ${describe(clean)}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    const policy = { key: "kill", failureThreshold: 1, cooldownMs: 2000 };
    const opened = circuitBreaker(
      { ...policy, outcome: "failed", error: "boom" });
    lines.push(`opened ${describe(opened)}`);
    lines.push(attempt("open-check", () =>
      circuitBreaker({ ...policy, outcome: "check" })));
    const slow = exec({ cmd: "sh", args: ["-c", "sleep 8; printf slow-done"] });
    // Cooldown (2000ms) long elapsed during the slow exec:
    // the first post-kill call half-opens and probes.
    const probe = circuitBreaker({ ...policy, outcome: "check" });
    const closed = circuitBreaker({ ...policy, outcome: "succeeded" });
    return {
      value: `kill:${slow.stdout}:${describe(opened)}|${describe(probe)}|${describe(closed)}`,
      lines,
    };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
