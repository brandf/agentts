// Context compaction test workflow (PM 2026-12-23b slice 6).
import {
  compactContext, exec, retrieveContext,
  type CompactResult, type CompactSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ContextInput {
  mode: string;
  counterFile: string;
  label: string;
}
export interface ContextOut {
  value: string;
  lines: string[];
}

const MESSAGES = [
  { role: "system", content: "You are a careful planner. Always check constraints first." },
  { role: "user", content: "Plan the migration. The database is Postgres 15 with 40 tables." },
  { role: "assistant", content: "First I will snapshot the schema. Then I will draft the cutover." },
  { role: "user", content: "Remember the freeze window is Sunday 02:00 UTC." },
  { role: "assistant", content: "Noted, freeze Sunday 02:00 UTC. Next step is the rehearsal." },
];

function attempt(label: string, fn: () => unknown): string {
  try {
    fn();
    return `${label} UNEXPECTED-OK`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

export default function run(input: ContextInput): ContextOut {
  const lines: string[] = [];
  if (input.mode === "compact" || input.mode === "mock") {
    const r = compactContext({ name: "migration-chat", messages: MESSAGES, keepLast: 2 });
    lines.push(`summary:${r.summary.replace(/\n/g, " | ")}`);
    lines.push(`kept:${r.kept.map((m) => m.role).join(",")}`);
    const back = retrieveContext({ originalHash: r.originalHash });
    const exact = JSON.stringify(back.messages) === JSON.stringify(MESSAGES);
    return {
      value: `compact:hash${r.originalHash.length}:msgs${r.messageCount}:orig${r.originalChars}:summary${r.summaryChars}:exact${exact}`,
      lines,
    };
  }
  if (input.mode === "kill") {
    const r = compactContext({ name: "migration-chat", messages: MESSAGES, keepLast: 1 });
    const slow = exec({ cmd: "sh", args: ["-c", 'sleep 8; printf "x\\n" >> "$1"; printf slow-done', "sh", input.counterFile] });
    const back = retrieveContext({ originalHash: r.originalHash });
    return { value: `kill:msgs${back.messages.length}:${slow.stdout}:hash${r.originalHash.slice(0, 8)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("bad-role", () => compactContext({
      name: "x", messages: [{ role: "root", content: "hi" }] })));
    lines.push(attempt("empty", () => compactContext({ name: "x", messages: [] })));
    lines.push(attempt("bad-maxchars", () => compactContext({
      name: "x", messages: MESSAGES, maxChars: 5 })));
    lines.push(attempt("traversal-hash", () =>
      retrieveContext({ originalHash: "../../etc/passwd" })));
    lines.push(attempt("unknown-hash", () =>
      retrieveContext({ originalHash: "0".repeat(64) })));
    lines.push(attempt("direct-unknown-field", () =>
      trap<CompactSpec, CompactResult>("compactContext", {
        name: "x", messages: MESSAGES, summarizeWith: "model",
      })));
    const r = compactContext({ name: "clean", messages: MESSAGES, keepLast: 0 });
    lines.push(`clean msgs${r.messageCount} kept${r.kept.length}`);
    return { value: "hostile-done", lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
