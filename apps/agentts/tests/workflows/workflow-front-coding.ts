// front-coding trap test workflow (PM
// 2026-12-24f slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  frontCoding,
  type FrontCodingResult,
  type FrontCodingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FrontCodingInput { mode: string; label: string }
export interface FrontCodingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FrontCodingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FrontCodingInput,
): FrontCodingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(frontCoding({ name: "main", op: "configure", words: ["agent", "agentic", "agents", "broker", "brokers", "durable", "durably", "journal", "journaled"], blockSize: 3 })));
    lines.push(describe(frontCoding({ name: "main", op: "query", index: 8 })));
    lines.push(describe(frontCoding({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(frontCoding({ name: "main", op: "configure", words: ["agent", "agentic", "agents", "broker", "brokers", "durable", "durably", "journal", "journaled"], blockSize: 3 })));
    lines.push(attempt("bad-op", () => frontCoding({ name: "main", op: "peek" } as unknown as FrontCodingSpec)));
    lines.push(attempt("reconfigure", () => frontCoding({ name: "main", op: "configure", words: ["agent", "agentic", "agents", "broker", "brokers", "durable", "durably", "journal", "journaled"], blockSize: 3 })));
    lines.push(attempt("query-before-configure", () => frontCoding({ name: "fresh", op: "query", index: 8 })));
    lines.push(attempt("bad-words", () => frontCoding({ name: "other", op: "configure", words: ["broker", "agent"], blockSize: 3 })));
    lines.push(attempt("bad-block-size", () => frontCoding({ name: "other", op: "configure", words: ["agent", "agents"], blockSize: 0 })));
    lines.push(attempt("bad-index", () => frontCoding({ name: "main", op: "query", index: 99 })));
    lines.push(attempt("words-on-query", () => frontCoding({ name: "main", op: "query", words: ["agent"], index: 8 })));
    lines.push(attempt("secret-name", () => frontCoding({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => frontCoding({ name: "main", op: "status", password: "x" } as unknown as FrontCodingSpec)));
    lines.push(attempt("unknown-field", () => frontCoding({ name: "main", op: "status", retries: 3 } as unknown as FrontCodingSpec)));
    lines.push(`clean ${describe(frontCoding({ name: "main", op: "query", index: 8 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(frontCoding({ name: "main", op: "configure", words: ["agent", "agentic", "agents", "broker", "brokers", "durable", "durably", "journal", "journaled"], blockSize: 3 })));
    lines.push(attempt("direct-garbage", () =>
      trap<FrontCodingSpec, FrontCodingResult>("frontCoding", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FrontCodingSpec, FrontCodingResult>("frontCoding", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-block-size", () =>
      trap<FrontCodingSpec, FrontCodingResult>("frontCoding", { name: "other", op: "configure", words: ["agent", "agents"], blockSize: 0 })));
    lines.push(`clean ${describe(frontCoding({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(frontCoding({ name: "main", op: "configure", words: ["agent", "agentic", "agents", "broker", "brokers", "durable", "durably", "journal", "journaled"], blockSize: 3 })));
    const g = gate({ question: "finish front-coding?" });
    const status = frontCoding({ name: "main", op: "query", index: 8 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
