// Feature-flag trap test workflow (PM 2026-12-23h
// slice 6). Modes: basic/mock (define/check at
// 100/0 percent, bucket stable across checks, exact
// at bucket boundary via edge/edge2, status),
// hostile (bad flag/op, define without percent,
// percent out of range, define drift, unknown flag,
// fields on wrong op, secret name/flag/subject/
// field, unknown field refusals caught by name
// around a clean check), direct-hostile, kill
// (define, park at a gate — driver SIGKILLed, gate
// answered while dead, restart replays exactly
// once, checks on).
import {
  featureFlag,
  gate,
  type FeatureFlagResult,
  type FeatureFlagSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FeatureFlagInput { mode: string; label: string }
export interface FeatureFlagOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FeatureFlagResult): string {
  return `${r.name}:${r.op}:${r.flag}:${r.subject}:${r.status}` +
    `:percent=${r.rolloutPercent}:bucket=${r.bucket}:enabled=${r.enabled}` +
    `:flags=[${r.flags.join(",")}]`;
}

export default function run(input: FeatureFlagInput): FeatureFlagOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(featureFlag(
      { name: "flags", op: "define", flag: "beta", rolloutPercent: 100 })));
    const beta = featureFlag(
      { name: "flags", op: "check", flag: "beta", subject: "alice" });
    lines.push(describe(beta));
    lines.push(describe(featureFlag(
      { name: "flags", op: "define", flag: "off", rolloutPercent: 0 })));
    lines.push(describe(featureFlag(
      { name: "flags", op: "check", flag: "off", subject: "alice" })));
    lines.push(describe(featureFlag(
      { name: "flags", op: "define", flag: "probe", rolloutPercent: 50 })));
    const probe1 = featureFlag(
      { name: "flags", op: "check", flag: "probe", subject: "alice" });
    const probe2 = featureFlag(
      { name: "flags", op: "check", flag: "probe", subject: "alice" });
    lines.push(describe(probe1));
    lines.push(`bucket-stable=${probe1.bucket === probe2.bucket &&
      probe1.enabled === probe2.enabled}`);
    const bucket = probe1.bucket ?? 0;
    lines.push(describe(featureFlag(
      { name: "flags", op: "define", flag: "edge",
        rolloutPercent: bucket })));
    lines.push(describe(featureFlag(
      { name: "flags", op: "check", flag: "edge", subject: "alice" })));
    lines.push(describe(featureFlag(
      { name: "flags", op: "define", flag: "edge2",
        rolloutPercent: bucket + 1 })));
    lines.push(describe(featureFlag(
      { name: "flags", op: "check", flag: "edge2", subject: "alice" })));
    lines.push(describe(featureFlag({ name: "flags", op: "status" })));
    return { value: `${input.mode}:${describe(beta)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(featureFlag(
      { name: "flags", op: "define", flag: "beta", rolloutPercent: 50 })));
    lines.push(attempt("bad-flag", () => featureFlag(
      { name: "flags", op: "define", flag: "../x", rolloutPercent: 50 })));
    lines.push(attempt("bad-op", () => featureFlag(
      { name: "flags", op: "peek" } as unknown as FeatureFlagSpec)));
    lines.push(attempt("define-no-percent", () => featureFlag(
      { name: "flags", op: "define", flag: "gamma" })));
    lines.push(attempt("percent-oversized", () => featureFlag(
      { name: "flags", op: "define", flag: "gamma", rolloutPercent: 101 })));
    lines.push(attempt("percent-negative", () => featureFlag(
      { name: "flags", op: "define", flag: "gamma", rolloutPercent: -1 })));
    lines.push(attempt("define-drift", () => featureFlag(
      { name: "flags", op: "define", flag: "beta", rolloutPercent: 60 })));
    lines.push(attempt("check-unknown", () => featureFlag(
      { name: "flags", op: "check", flag: "gamma", subject: "alice" })));
    lines.push(attempt("check-no-subject", () => featureFlag(
      { name: "flags", op: "check", flag: "beta" })));
    lines.push(attempt("subject-on-define", () => featureFlag(
      { name: "flags", op: "define", flag: "gamma",
        rolloutPercent: 10, subject: "alice" })));
    lines.push(attempt("percent-on-check", () => featureFlag(
      { name: "flags", op: "check", flag: "beta", subject: "alice",
        rolloutPercent: 50 })));
    lines.push(attempt("secret-flag", () => featureFlag(
      { name: "flags", op: "define", flag: "apiKey", rolloutPercent: 50 })));
    lines.push(attempt("secret-subject", () => featureFlag(
      { name: "flags", op: "check", flag: "beta", subject: "apiKey" })));
    lines.push(attempt("secret-name", () => featureFlag(
      { name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => featureFlag(
      { name: "flags", op: "status",
        password: "y" } as unknown as FeatureFlagSpec)));
    lines.push(attempt("unknown-field", () => featureFlag(
      { name: "flags", op: "status",
        retries: 3 } as unknown as FeatureFlagSpec)));
    lines.push(`clean ${describe(featureFlag(
      { name: "flags", op: "check", flag: "beta", subject: "alice" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(featureFlag(
      { name: "flags", op: "define", flag: "beta", rolloutPercent: 100 })));
    lines.push(attempt("direct-garbage", () =>
      trap<FeatureFlagSpec, FeatureFlagResult>("featureFlag", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FeatureFlagSpec, FeatureFlagResult>("featureFlag", {
        name: "flags", op: "status", apiToken: "y",
      })));
    lines.push(attempt("direct-check-unknown", () =>
      trap<FeatureFlagSpec, FeatureFlagResult>("featureFlag", {
        name: "flags", op: "check", flag: "gamma", subject: "alice",
      })));
    lines.push(`clean ${describe(featureFlag(
      { name: "flags", op: "check", flag: "beta", subject: "alice" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(featureFlag(
      { name: "flags", op: "define", flag: "beta", rolloutPercent: 100 })));
    const g = gate({ question: "finish feature-flag?" });
    lines.push(describe(featureFlag(
      { name: "flags", op: "check", flag: "beta", subject: "alice" })));
    lines.push(describe(featureFlag(
      { name: "flags", op: "define", flag: "off", rolloutPercent: 0 })));
    const off = featureFlag(
      { name: "flags", op: "check", flag: "off", subject: "alice" });
    lines.push(describe(off));
    return { value: `kill:${g.answer}:${describe(off)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
