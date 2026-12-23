// Guardrail trap test workflow (PM 2026-12-23c slice 2).
// Modes: pass (clean text, checked names), redact (two
// redact rules, custom + default replacement, counts),
// block (block rule caught named, direction named, blocked
// text absent from the error), order (rules apply in order
// to the evolving text: redact-then-block-on-marker blocks,
// redact-then-block-on-original passes), hostile (battery
// of refused specs caught by name, then one clean call),
// direct-hostile (direct trap() garbage caught), kill
// (guardrail, then slow exec — SIGKILL cross-shift leg: the
// journaled guardrail result must not re-journal), mock
// (one redact call).
import {
  exec,
  guardrail,
  type GuardrailResult,
  type GuardrailSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GuardrailInput {
  mode: string;
  label: string;
}
export interface GuardrailOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { text?: string };
    return `${label} UNEXPECTED-OK ${JSON.stringify(r?.text ?? r).slice(0, 80)}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 220)}`;
  }
}

const EMAIL_RULE = {
  name: "no-email",
  pattern: "[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+",
  action: "redact" as const,
};

export default function run(input: GuardrailInput): GuardrailOut {
  const lines: string[] = [];
  if (input.mode === "pass") {
    const r = guardrail({
      text: `hello ${input.label}, all clean`,
      direction: "output",
      rules: [
        EMAIL_RULE,
        { name: "no-blocked-word", pattern: "forbidden", action: "block" },
      ],
    });
    return {
      value: `pass:${r.text}:checked=${r.checked.join(",")}:redactions=${r.redactions.length}`,
      lines,
    };
  }
  if (input.mode === "redact" || input.mode === "mock") {
    const r = guardrail({
      text: "mail bob@example.com or ann@test.org, card 1234-5678 end",
      rules: [
        { ...EMAIL_RULE, replacement: "[EMAIL]" },
        { name: "no-card", pattern: "\\d{4}-\\d{4}", action: "redact" },
        { name: "no-blocked-word", pattern: "forbidden", action: "block" },
      ],
    });
    return {
      value: `redact:${r.text}:counts=${r.redactions.map((x) => `${x.rule}=${x.count}`).join(",")}:checked=${r.checked.join(",")}`,
      lines,
    };
  }
  if (input.mode === "block") {
    lines.push(attempt("block-input", () =>
      guardrail({
        text: "the launch code is BLOCKED-SECRET-XYZ today",
        rules: [{ name: "no-launch-code", pattern: "BLOCKED-SECRET-[A-Z]+", action: "block" }],
      })));
    lines.push(attempt("block-output", () =>
      guardrail({
        text: "answer mentions BLOCKED-SECRET-XYZ twice BLOCKED-SECRET-ABC",
        direction: "output",
        rules: [
          { name: "no-email", pattern: "@", action: "redact" },
          { name: "no-launch-code", pattern: "BLOCKED-SECRET-[A-Z]+", action: "block" },
        ],
      })));
    const r = guardrail({
      text: "clean after block",
      rules: [{ name: "no-launch-code", pattern: "BLOCKED-SECRET", action: "block" }],
    });
    lines.push(`clean ${r.text}`);
    return { value: "block-done", lines };
  }
  if (input.mode === "order") {
    // Redact first, then block on the marker the redaction
    // produced: sequential rules see the evolving text.
    lines.push(attempt("redact-then-block-marker", () =>
      guardrail({
        text: "say the word please",
        rules: [
          { name: "mask-word", pattern: "word", action: "redact", replacement: "MARKER" },
          { name: "no-marker", pattern: "MARKER", action: "block" },
        ],
      })));
    // Redact first, then block on the original: the original
    // is gone, so the block rule passes.
    const r = guardrail({
      text: "say the word please",
      rules: [
        { name: "mask-word", pattern: "word", action: "redact", replacement: "****" },
        { name: "no-word", pattern: "word", action: "block" },
      ],
    });
    lines.push(`redacted-passes ${r.text}`);
    return { value: "order-done", lines };
  }
  if (input.mode === "hostile") {
    const ok = [{ name: "ok-rule", pattern: "zzz", action: "block" as const }];
    lines.push(attempt("invalid-regex", () =>
      guardrail({ text: "hi", rules: [{ name: "bad", pattern: "([", action: "block" }] })));
    lines.push(attempt("empty-rules", () =>
      guardrail({ text: "hi", rules: [] })));
    lines.push(attempt("duplicate-rule", () =>
      guardrail({ text: "hi", rules: [...ok, ...ok] })));
    lines.push(attempt("bad-action", () =>
      guardrail({ text: "hi", rules: [{ name: "r", pattern: "x", action: "warn" }] } as unknown as GuardrailSpec)));
    lines.push(attempt("secret-field", () =>
      guardrail({ text: "hi", rules: ok, apiKey: "x" } as unknown as GuardrailSpec)));
    lines.push(attempt("secret-rule-field", () =>
      guardrail({ text: "hi", rules: [{ name: "r", pattern: "x", action: "block", apiToken: "x" }] } as unknown as GuardrailSpec)));
    lines.push(attempt("bad-direction", () =>
      guardrail({ text: "hi", rules: ok, direction: "sideways" } as unknown as GuardrailSpec)));
    lines.push(attempt("pattern-too-long", () =>
      guardrail({ text: "hi", rules: [{ name: "r", pattern: "a".repeat(513), action: "block" }] })));
    lines.push(attempt("text-too-long", () =>
      guardrail({ text: "x".repeat(32_769), rules: ok })));
    lines.push(attempt("block-replacement", () =>
      guardrail({ text: "hi", rules: [{ name: "r", pattern: "x", action: "block", replacement: "y" }] })));
    lines.push(attempt("replacement-too-long", () =>
      guardrail({ text: "hi", rules: [{ name: "r", pattern: "x", action: "redact", replacement: "y".repeat(65) }] })));
    lines.push(attempt("unknown-field", () =>
      guardrail({ text: "hi", rules: ok, strict: true } as unknown as GuardrailSpec)));
    lines.push(attempt("non-string-text", () =>
      guardrail({ text: 42, rules: ok } as unknown as GuardrailSpec)));
    lines.push(attempt("too-many-rules", () =>
      guardrail({
        text: "hi",
        rules: Array.from({ length: 33 }, (_, i) => ({
          name: `rule-${i}`, pattern: "zzz", action: "block" as const,
        })),
      })));
    lines.push(attempt("secret-rule-name", () =>
      guardrail({ text: "hi", rules: [{ name: "apiKey", pattern: "x", action: "block" }] })));
    lines.push(attempt("empty-pattern", () =>
      guardrail({ text: "hi", rules: [{ name: "r", pattern: "", action: "block" }] })));
    const r = guardrail({ text: "clean hi", rules: ok });
    lines.push(`clean ${r.text} checked=${r.checked.join(",")}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-garbage", () =>
      trap<GuardrailSpec, GuardrailResult>("guardrail", "just-a-string")));
    lines.push(attempt("direct-unknown-field", () =>
      trap<GuardrailSpec, GuardrailResult>("guardrail",
        { text: "hi", rules: [{ name: "r", pattern: "x", action: "block" }], cmd: "rm -rf /" })));
    lines.push(attempt("direct-secret", () =>
      trap<GuardrailSpec, GuardrailResult>("guardrail",
        { text: "hi", rules: [{ name: "r", pattern: "x", action: "block" }], password: "x" })));
    lines.push(attempt("direct-empty-rules", () =>
      trap<GuardrailSpec, GuardrailResult>("guardrail", { text: "hi", rules: [] })));
    lines.push(attempt("direct-invalid-regex", () =>
      trap<GuardrailSpec, GuardrailResult>("guardrail",
        { text: "hi", rules: [{ name: "r", pattern: "([", action: "redact" }] })));
    lines.push(attempt("direct-bad-action", () =>
      trap<GuardrailSpec, GuardrailResult>("guardrail",
        { text: "hi", rules: [{ name: "r", pattern: "x", action: "delete" }] })));
    const r = guardrail({
      text: "clean hi",
      rules: [{ name: "r", pattern: "zzz", action: "block" }],
    });
    lines.push(`clean ${r.text}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    const r = guardrail({
      text: "mail bob@example.com before the kill",
      direction: "output",
      rules: [{ ...EMAIL_RULE, replacement: "[EMAIL]" }],
    });
    const slow = exec({
      cmd: "sh",
      args: ["-c", "sleep 8; printf slow-done"],
    });
    return { value: `kill:${r.text}:${slow.stdout}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
