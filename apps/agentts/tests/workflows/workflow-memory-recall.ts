// Memory-recall trap test workflow (PM 2026-12-23d slice 2).
// Modes: remember (store two memories), recall (query with
// minScore), recall-all (query, all hits ranked), hostile
// (battery of refused specs caught by name, then one clean
// remember+recall), direct-hostile (direct trap() garbage
// caught), kill (remember + recall, then slow exec —
// SIGKILL cross-shift: same hits, memory stored once),
// mock (remember + recall in one run).
import {
  exec,
  memoryRecall,
  type MemoryRecallResult,
  type MemoryRecallSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MemoryInput {
  mode: string;
  label: string;
}
export interface MemoryOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { memoryId?: string };
    return `${label} UNEXPECTED-OK ${JSON.stringify(r?.memoryId ?? r).slice(0, 80)}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

function describe(r: MemoryRecallResult): string {
  return `hits=${(r.hits ?? []).map((h) => `${h.key ?? h.memoryId}@${h.score.toFixed(2)}:from=${h.runId}`).join(",")}`;
}

export default function run(input: MemoryInput): MemoryOut {
  const lines: string[] = [];
  if (input.mode === "remember") {
    const a = memoryRecall({
      op: "remember", key: "deploy-plan",
      text: "deploy rollback plan for the friday release", tags: ["ops"],
    });
    const b = memoryRecall({
      op: "remember", key: "lunch",
      text: "lunch menu for friday", tags: ["food"],
    });
    return { value: `remembered:${a.key},${b.key}`, lines };
  }
  if (input.mode === "recall") {
    const r = memoryRecall({ op: "recall", query: "deploy rollback plan", minScore: 0.5 });
    return {
      value: `recall:${describe(r)}:text=${r.hits?.[0]?.text ?? "none"}`,
      lines,
    };
  }
  if (input.mode === "recall-all") {
    const r = memoryRecall({ op: "recall", query: "friday deploy" });
    return { value: `recall-all:${describe(r)}`, lines };
  }
  if (input.mode === "mock") {
    memoryRecall({ op: "remember", key: "mock-mem", text: "mock memory about deploys" });
    const r = memoryRecall({ op: "recall", query: "mock deploys" });
    return { value: `mock:${describe(r)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("bad-op", () =>
      memoryRecall({ op: "forget" } as unknown as MemoryRecallSpec)));
    lines.push(attempt("empty-text", () =>
      memoryRecall({ op: "remember", text: "" })));
    lines.push(attempt("secret-key", () =>
      memoryRecall({ op: "remember", key: "apiKey", text: "x" })));
    lines.push(attempt("bad-tags", () =>
      memoryRecall({ op: "remember", text: "x", tags: ["bad tag!"] })));
    lines.push(attempt("remember-with-query", () =>
      memoryRecall({ op: "remember", text: "x", query: "y" })));
    lines.push(attempt("empty-query", () =>
      memoryRecall({ op: "recall", query: "" })));
    lines.push(attempt("bad-topk", () =>
      memoryRecall({ op: "recall", query: "x", topK: 99 })));
    lines.push(attempt("recall-with-text", () =>
      memoryRecall({ op: "recall", query: "x", text: "y" })));
    lines.push(attempt("secret-field", () =>
      memoryRecall({ op: "remember", text: "x", password: "y" } as unknown as MemoryRecallSpec)));
    lines.push(attempt("unknown-field", () =>
      memoryRecall({ op: "recall", query: "x", index: "main" } as unknown as MemoryRecallSpec)));
    memoryRecall({ op: "remember", key: "hostile-mem", text: "clean memory survives" });
    lines.push(attempt("duplicate-key", () =>
      memoryRecall({ op: "remember", key: "hostile-mem", text: "again" })));
    const r = memoryRecall({ op: "recall", query: "clean memory" });
    lines.push(`clean ${describe(r)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-garbage", () =>
      trap<MemoryRecallSpec, MemoryRecallResult>("memoryRecall", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MemoryRecallSpec, MemoryRecallResult>("memoryRecall", {
        op: "remember", text: "x", apiToken: "y",
      })));
    lines.push(attempt("direct-bad-op", () =>
      trap<MemoryRecallSpec, MemoryRecallResult>("memoryRecall", { op: "forget" })));
    const m = memoryRecall({ op: "remember", key: "direct-mem", text: "direct clean memory" });
    lines.push(`clean key=${m.key}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    memoryRecall({
      op: "remember", key: "kill-mem",
      text: "kill shift memory about rollback",
    });
    const r = memoryRecall({ op: "recall", query: "rollback memory" });
    lines.push(`before-kill ${describe(r)}`);
    const slow = exec({ cmd: "sh", args: ["-c", "sleep 8; printf slow-done"] });
    return { value: `kill:${slow.stdout}:${describe(r)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
