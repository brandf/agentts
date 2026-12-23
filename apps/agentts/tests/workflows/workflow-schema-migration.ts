// Schema-migration trap test workflow (PM
// 2026-12-23h slice 7). Modes: basic/mock (chain
// 1->3 rename/set/drop exact, status, migrate 3->4
// from current), hostile (bad op, backward, missing
// step, step gap, version gap, rename/drop missing
// key, secret name/state/field, unknown field,
// state on status refusals caught by name around a
// clean migration), direct-hostile, kill (migrate,
// park at a gate — driver SIGKILLed, gate answered
// while dead, restart replays exactly once, chain
// on).
import {
  gate,
  schemaMigration,
  type SchemaMigrationResult,
  type SchemaMigrationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SchemaMigrationInput { mode: string; label: string }
export interface SchemaMigrationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SchemaMigrationResult): string {
  return `${r.name}:${r.op}:${r.status}:${r.fromVersion}->${r.toVersion}` +
    `:current=${r.currentVersion}:state=${JSON.stringify(r.state)}` +
    `:steps=[${r.appliedSteps.join(",")}]`;
}

export default function run(
  input: SchemaMigrationInput,
): SchemaMigrationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const first = schemaMigration({
      name: "user", op: "migrate",
      state: { name: "ada", age: 36 },
      fromVersion: 1, toVersion: 3,
      steps: [
        { from: 1, to: 2, rename: { name: "fullName" } },
        { from: 2, to: 3, set: { active: true }, drop: ["age"] },
      ],
    });
    lines.push(describe(first));
    lines.push(describe(schemaMigration({ name: "user", op: "status" })));
    lines.push(describe(schemaMigration({
      name: "user", op: "migrate",
      state: first.state ?? {},
      fromVersion: 3, toVersion: 4,
      steps: [{ from: 3, to: 4, set: { tier: "pro" } }],
    })));
    return { value: `${input.mode}:${describe(first)}`, lines };
  }
  if (input.mode === "hostile") {
    const first = schemaMigration({
      name: "user", op: "migrate", state: { name: "ada" },
      fromVersion: 1, toVersion: 2,
      steps: [{ from: 1, to: 2, rename: { name: "fullName" } }],
    });
    lines.push(describe(first));
    lines.push(attempt("bad-op", () => schemaMigration(
      { name: "user", op: "peek" } as unknown as SchemaMigrationSpec)));
    lines.push(attempt("backward", () => schemaMigration({
      name: "user", op: "migrate", state: { fullName: "ada" },
      fromVersion: 2, toVersion: 1, steps: [],
    })));
    lines.push(attempt("missing-step", () => schemaMigration({
      name: "user", op: "migrate", state: { fullName: "ada" },
      fromVersion: 2, toVersion: 4,
      steps: [{ from: 2, to: 3, set: { active: true } }],
    })));
    lines.push(attempt("step-gap", () => schemaMigration({
      name: "user", op: "migrate", state: { fullName: "ada" },
      fromVersion: 2, toVersion: 4,
      steps: [
        { from: 3, to: 4, set: { active: true } },
        { from: 4, to: 5, set: { tier: "pro" } },
      ],
    })));
    lines.push(attempt("version-gap", () => schemaMigration({
      name: "user", op: "migrate", state: { fullName: "ada" },
      fromVersion: 5, toVersion: 6,
      steps: [{ from: 5, to: 6, set: { active: true } }],
    })));
    lines.push(attempt("rename-missing", () => schemaMigration({
      name: "user", op: "migrate", state: { fullName: "ada" },
      fromVersion: 2, toVersion: 3,
      steps: [{ from: 2, to: 3, rename: { nickname: "handle" } }],
    })));
    lines.push(attempt("drop-missing", () => schemaMigration({
      name: "user", op: "migrate", state: { fullName: "ada" },
      fromVersion: 2, toVersion: 3,
      steps: [{ from: 2, to: 3, drop: ["age"] }],
    })));
    lines.push(attempt("secret-in-state", () => schemaMigration({
      name: "user", op: "migrate",
      state: { fullName: "ada", apiToken: "y" },
      fromVersion: 2, toVersion: 3,
      steps: [{ from: 2, to: 3, set: { active: true } }],
    })));
    lines.push(attempt("secret-name", () => schemaMigration(
      { name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => schemaMigration(
      { name: "user", op: "status",
        password: "y" } as unknown as SchemaMigrationSpec)));
    lines.push(attempt("unknown-field", () => schemaMigration(
      { name: "user", op: "status",
        retries: 3 } as unknown as SchemaMigrationSpec)));
    lines.push(attempt("state-on-status", () => schemaMigration(
      { name: "user", op: "status", state: { fullName: "ada" } })));
    lines.push(`clean ${describe(schemaMigration({
      name: "user", op: "migrate", state: first.state ?? {},
      fromVersion: 2, toVersion: 3,
      steps: [{ from: 2, to: 3, set: { active: true } }],
    }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(schemaMigration({
      name: "user", op: "migrate", state: { name: "ada" },
      fromVersion: 1, toVersion: 2,
      steps: [{ from: 1, to: 2, rename: { name: "fullName" } }],
    })));
    lines.push(attempt("direct-garbage", () =>
      trap<SchemaMigrationSpec, SchemaMigrationResult>(
        "schemaMigration", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SchemaMigrationSpec, SchemaMigrationResult>("schemaMigration", {
        name: "user", op: "status", apiToken: "y",
      })));
    lines.push(attempt("direct-backward", () =>
      trap<SchemaMigrationSpec, SchemaMigrationResult>("schemaMigration", {
        name: "user", op: "migrate", state: { fullName: "ada" },
        fromVersion: 2, toVersion: 1, steps: [],
      })));
    lines.push(`clean ${describe(schemaMigration(
      { name: "user", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    const first = schemaMigration({
      name: "user", op: "migrate", state: { name: "ada" },
      fromVersion: 1, toVersion: 2,
      steps: [{ from: 1, to: 2, rename: { name: "fullName" } }],
    });
    lines.push(describe(first));
    const g = gate({ question: "finish schema-migration?" });
    lines.push(describe(schemaMigration({
      name: "user", op: "migrate", state: first.state ?? {},
      fromVersion: 2, toVersion: 3,
      steps: [{ from: 2, to: 3, set: { active: true } }],
    })));
    const status = schemaMigration({ name: "user", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
