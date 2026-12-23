// Structured output trap test workflow (PM 2026-12-23b slice 5).
import { exec, structuredOutput, type StructuredResult, type StructuredSpec } from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface StructuredInput {
  mode: string;
  counterFile: string;
  label: string;
}
export interface StructuredOut {
  value: string;
  lines: string[];
}

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["label", "count", "ok"],
  properties: {
    label: { type: "string" },
    count: { type: "integer" },
    ok: { type: "boolean", default: true },
  },
};

function attempt(label: string, fn: () => unknown): string {
  try {
    fn();
    return `${label} UNEXPECTED-OK`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

export default function run(input: StructuredInput): StructuredOut {
  const lines: string[] = [];
  if (input.mode === "valid" || input.mode === "mock") {
    const r = structuredOutput({
      name: "answer", schema: SCHEMA,
      output: { label: input.label, count: 3, ok: true },
    });
    const out = r.output as { label: string; count: number };
    return { value: `valid:${out.label}:${out.count}:attempts${r.attempts}:repaired${r.repaired}`, lines };
  }
  if (input.mode === "repair") {
    // Fenced JSON string, numeric-string count, missing ok
    // (default), unknown extra property: all repairable.
    const r = structuredOutput({
      name: "answer", schema: SCHEMA, repair: { maxAttempts: 3 },
      output: "```json\n{\"label\":\"fixed\",\"count\":\"7\",\"extra\":1}\n```",
    });
    const out = r.output as { label: string; count: number; ok: boolean };
    return { value: `repair:${out.label}:${out.count}:${out.ok}:attempts${r.attempts}:repaired${r.repaired}`, lines };
  }
  if (input.mode === "park") {
    const r = structuredOutput({
      name: "answer", schema: SCHEMA, repair: { maxAttempts: 2 },
      output: { label: 42, count: "not-a-number" },
    });
    return { value: `park:attempts${r.attempts}:acceptedInvalid${r.acceptedInvalid}:issues${r.issues.length}`, lines };
  }
  if (input.mode === "throw") {
    lines.push(attempt("throw", () => structuredOutput({
      name: "answer", schema: SCHEMA, onExhausted: "throw",
      output: { count: 1 },
    })));
    return { value: "throw-caught", lines };
  }
  if (input.mode === "kill") {
    const r = structuredOutput({
      name: "answer", schema: SCHEMA,
      output: { label: "x", count: "nope" },
    });
    const slow = exec({ cmd: "sh", args: ["-c", 'sleep 8; printf "x\\n" >> "$1"; printf slow-done', "sh", input.counterFile] });
    return { value: `kill:acceptedInvalid${r.acceptedInvalid}:${slow.stdout}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("ref-schema", () => structuredOutput({
      name: "x", output: {}, schema: { $ref: "https://evil.example/schema.json" } })));
    lines.push(attempt("invalid-schema", () => structuredOutput({
      name: "x", output: {}, schema: { type: "nonsense-type" } })));
    lines.push(attempt("secret-output", () => structuredOutput({
      name: "x", output: { password: "v" }, schema: SCHEMA })));
    lines.push(attempt("bad-repair", () => structuredOutput({
      name: "x", output: {}, schema: SCHEMA, repair: { maxAttempts: 99 } })));
    lines.push(attempt("direct-unknown-field", () =>
      trap<StructuredSpec, StructuredResult>("structuredOutput", {
        name: "x", output: {}, schema: SCHEMA, fetch: true,
      })));
    const r = structuredOutput({
      name: "clean", schema: SCHEMA,
      output: { label: "clean", count: 1, ok: false },
    });
    lines.push(`clean attempts${r.attempts} repaired${r.repaired}`);
    return { value: "hostile-done", lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
