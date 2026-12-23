// Assertion trap test workflow (PM 2026-12-23f
// slice 6). Modes: pass (true condition continues),
// park (false condition parks held; operator
// override resumes / fail settles AssertionFailure
// caught by name), hostile (non-boolean condition,
// oversized message/detail, secret, unknown-field
// refusals caught by name around a clean pass —
// no park), direct-hostile, mock (pass + park,
// override resumes), kill (pass, then false parks;
// driver SIGKILLed while parked, override queued
// while dead, restart resumes exactly once).
import {
  assertion,
  type AssertionResult,
  type AssertionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AssertionInput { mode: string; label: string }
export interface AssertionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AssertionResult): string {
  return `${r.name}:status=${r.status}:passed=${r.passed}` +
    `:condition=${r.condition}:overridden=${r.overridden}` +
    `:by=${r.by}:reason=${r.reason}:message=${r.message}`;
}

export default function run(input: AssertionInput): AssertionOut {
  const lines: string[] = [];
  if (input.mode === "pass" || input.mode === "mock-pass") {
    const r = assertion({
      name: "balance", condition: 2 + 2 === 4,
      message: "two plus two is four",
    });
    lines.push(describe(r));
    lines.push(describe(assertion({
      name: "nonempty", condition: true,
    })));
    return { value: `${input.mode}:${describe(r)}`, lines };
  }
  if (input.mode === "park" || input.mode === "mock" || input.mode === "kill") {
    lines.push(describe(assertion({
      name: "balance", condition: true, message: "books balance",
    })));
    try {
      const r = assertion({
        name: "quota", condition: false,
        message: "quota exceeded", detail: "used 11 of 10",
      });
      lines.push(describe(r));
      return { value: `${input.mode}:${describe(r)}`, lines };
    } catch (e) {
      const rec = e as { name?: string; message?: string };
      const line = `settled ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
      lines.push(line);
      return { value: `${input.mode}:${line}`, lines };
    }
  }
  if (input.mode === "hostile") {
    lines.push(describe(assertion({
      name: "balance", condition: true, message: "books balance",
    })));
    lines.push(attempt("non-boolean", () => assertion(
      { name: "x", condition: "yes" } as unknown as AssertionSpec)));
    lines.push(attempt("oversized-message", () => assertion(
      { name: "x", condition: true, message: "m".repeat(513) })));
    lines.push(attempt("oversized-detail", () => assertion(
      { name: "x", condition: true, detail: "d".repeat(1025) })));
    lines.push(attempt("secret-name", () => assertion(
      { name: "apiKey", condition: true })));
    lines.push(attempt("secret-field", () => assertion({
      name: "x", condition: true, password: "y",
    } as unknown as AssertionSpec)));
    lines.push(attempt("unknown-field", () => assertion({
      name: "x", condition: true, retries: 3,
    } as unknown as AssertionSpec)));
    const clean = assertion({
      name: "balance", condition: true, message: "still balanced",
    });
    lines.push(`clean ${describe(clean)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(assertion({
      name: "balance", condition: true, message: "books balance",
    })));
    lines.push(attempt("direct-garbage", () =>
      trap<AssertionSpec, AssertionResult>("assertion", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AssertionSpec, AssertionResult>("assertion", {
        name: "x", condition: true, apiToken: "y",
      })));
    lines.push(attempt("direct-non-boolean", () =>
      trap<AssertionSpec, AssertionResult>("assertion", {
        name: "x", condition: 1,
      })));
    const clean = assertion({
      name: "balance", condition: true, message: "still balanced",
    });
    lines.push(`clean ${describe(clean)}`);
    return { value: "direct-hostile-done", lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
