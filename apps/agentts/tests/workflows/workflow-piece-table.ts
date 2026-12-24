// piece-table trap test workflow (PM
// 2026-12-24f slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  pieceTable,
  type PieceTableResult,
  type PieceTableSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PieceTableInput { mode: string; label: string }
export interface PieceTableOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PieceTableResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PieceTableInput,
): PieceTableOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(pieceTable({ name: "main", op: "configure", original: "agentts", edits: ["insert:5:durable", "delete:0:1", "insert:12:end"] })));
    lines.push(describe(pieceTable({ name: "main", op: "query", start: 2, end: 9 })));
    lines.push(describe(pieceTable({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(pieceTable({ name: "main", op: "configure", original: "agentts", edits: ["insert:5:durable", "delete:0:1", "insert:12:end"] })));
    lines.push(attempt("bad-op", () => pieceTable({ name: "main", op: "peek" } as unknown as PieceTableSpec)));
    lines.push(attempt("reconfigure", () => pieceTable({ name: "main", op: "configure", original: "agentts", edits: ["insert:5:durable", "delete:0:1", "insert:12:end"] })));
    lines.push(attempt("query-before-configure", () => pieceTable({ name: "fresh", op: "query", start: 2, end: 9 })));
    lines.push(attempt("bad-original", () => pieceTable({ name: "other", op: "configure", original: "Agent!", edits: ["insert:0:x"] })));
    lines.push(attempt("bad-edits", () => pieceTable({ name: "other", op: "configure", original: "agentts", edits: ["insert:99:x"] })));
    lines.push(attempt("bad-range", () => pieceTable({ name: "main", op: "query", start: 9, end: 2 })));
    lines.push(attempt("original-on-query", () => pieceTable({ name: "main", op: "query", original: "agentts", start: 2, end: 9 })));
    lines.push(attempt("secret-name", () => pieceTable({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => pieceTable({ name: "main", op: "status", password: "x" } as unknown as PieceTableSpec)));
    lines.push(attempt("unknown-field", () => pieceTable({ name: "main", op: "status", retries: 3 } as unknown as PieceTableSpec)));
    lines.push(`clean ${describe(pieceTable({ name: "main", op: "query", start: 2, end: 9 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(pieceTable({ name: "main", op: "configure", original: "agentts", edits: ["insert:5:durable", "delete:0:1", "insert:12:end"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PieceTableSpec, PieceTableResult>("pieceTable", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PieceTableSpec, PieceTableResult>("pieceTable", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-edits", () =>
      trap<PieceTableSpec, PieceTableResult>("pieceTable", { name: "other", op: "configure", original: "agentts", edits: ["delete:0:99"] })));
    lines.push(`clean ${describe(pieceTable({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(pieceTable({ name: "main", op: "configure", original: "agentts", edits: ["insert:5:durable", "delete:0:1", "insert:12:end"] })));
    const g = gate({ question: "finish piece-table?" });
    const status = pieceTable({ name: "main", op: "query", start: 2, end: 9 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
