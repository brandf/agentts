// Handoff trap test workflow (PM 2026-12-23b slice 2).
import { handoff, type HandoffResult, type HandoffSpec } from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HandoffInput {
  mode: string;
  counterFile: string;
  label: string;
}
export interface HandoffOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    fn();
    return `${label} UNEXPECTED-OK`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 400)}`;
  }
}

export default function run(input: HandoffInput): HandoffOut {
  const lines: string[] = [];
  const ctx = (mode: string) => ({ mode, counterFile: input.counterFile, label: input.label });
  if (["basic", "mock", "gate", "kill"].includes(input.mode)) {
    const r = handoff({
      to: "./workflow-handoff-child.ts",
      agent: "researcher",
      context: ctx(input.mode),
    });
    const result = r.result as { greeting: string };
    return {
      value: `${result.greeting}|returned:${r.returned}|agent:${r.agent}|child:${r.childRunId}|hash:${r.contextHash.length}`,
      lines,
    };
  }
  if (input.mode === "fail") {
    lines.push(attempt("fail", () =>
      handoff({ to: "./workflow-handoff-child.ts", agent: "researcher", context: ctx("fail") })));
    return { value: "fail-caught", lines };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("secret-context", () =>
      handoff({ to: "./workflow-handoff-child.ts", context: { apiToken: "x" } })));
    lines.push(attempt("bad-agent", () =>
      handoff({ to: "./workflow-handoff-child.ts", agent: "../evil", context: ctx("basic") })));
    lines.push(attempt("bad-channel", () =>
      handoff({ to: "./workflow-handoff-child.ts", context: ctx("basic"), returnChannel: "detach" })));
    lines.push(attempt("direct-unknown-field", () =>
      trap<HandoffSpec, HandoffResult>("handoff", {
        to: "./workflow-handoff-child.ts", context: ctx("basic"), spawn: true,
      })));
    lines.push(attempt("direct-missing-child", () =>
      trap<HandoffSpec, HandoffResult>("handoff", {
        to: "./workflow-handoff-missing.ts", context: ctx("basic"),
      })));
    const r = handoff({ to: "./workflow-handoff-child.ts", agent: "researcher", context: ctx("basic") });
    lines.push(`clean ${(r.result as { greeting: string }).greeting}`);
    return { value: "hostile-done", lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
