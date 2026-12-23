// Pagination trap test workflow (PM 2026-12-23h
// slice 2). Modes: basic/mock (open, pages exactly
// once to exhausted, exhausted-next refusal,
// status), hostile (bad op, open without items, bad
// pageSize, re-open, next before open, missing/
// tampered/gap cursor, cursor on open, secret
// name/field, unknown field refusals caught by name
// around a clean page), direct-hostile, kill (open,
// park at a gate — driver SIGKILLed, gate answered
// while dead, restart replays exactly once, pages
// on).
import {
  gate,
  paginate,
  type PaginateResult,
  type PaginateSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PaginationInput { mode: string; label: string }
export interface PaginationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PaginateResult): string {
  return `${r.name}:${r.op}:${r.status}:page=[${r.page.join(",")}]` +
    `:offset=${r.offset}->${r.nextOffset}/${r.total}:done=${r.done}`;
}
const ITEMS = ["a", "b", "c", "d", "e"];

export default function run(input: PaginationInput): PaginationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const first = paginate(
      { name: "rows", op: "open", items: ITEMS, pageSize: 2 });
    lines.push(describe(first));
    const second = paginate(
      { name: "rows", op: "next", cursor: first.cursor ?? "" });
    lines.push(describe(second));
    const third = paginate(
      { name: "rows", op: "next", cursor: second.cursor ?? "" });
    lines.push(describe(third));
    lines.push(attempt("exhausted-next", () => paginate(
      { name: "rows", op: "next", cursor: third.cursor ?? "" })));
    lines.push(describe(paginate({ name: "rows", op: "status" })));
    return { value: `${input.mode}:${describe(second)}`, lines };
  }
  if (input.mode === "hostile") {
    const first = paginate(
      { name: "rows", op: "open", items: ITEMS, pageSize: 2 });
    lines.push(describe(first));
    const cursor = first.cursor ?? "";
    const [off, sum] = cursor.split(".");
    lines.push(attempt("bad-op", () => paginate(
      { name: "rows", op: "peek" } as unknown as PaginateSpec)));
    lines.push(attempt("open-no-items", () => paginate(
      { name: "other", op: "open", pageSize: 2 })));
    lines.push(attempt("page-size-zero", () => paginate(
      { name: "other", op: "open", items: ITEMS, pageSize: 0 })));
    lines.push(attempt("page-size-oversized", () => paginate(
      { name: "other", op: "open", items: ITEMS, pageSize: 101 })));
    lines.push(attempt("re-open", () => paginate(
      { name: "rows", op: "open", items: ITEMS, pageSize: 2 })));
    lines.push(attempt("next-before-open", () => paginate(
      { name: "other", op: "next", cursor })));
    lines.push(attempt("next-no-cursor", () => paginate(
      { name: "rows", op: "next" })));
    lines.push(attempt("tampered-cursor", () => paginate(
      { name: "rows", op: "next",
        cursor: `${off}.${sum === "000000000000" ? "111111111111" : "000000000000"}` })));
    lines.push(attempt("gap-cursor", () => paginate(
      { name: "rows", op: "next", cursor: `${Number(off) + 2}.${sum}` })));
    lines.push(attempt("cursor-on-open", () => paginate(
      { name: "other", op: "open", items: ITEMS, pageSize: 2, cursor })));
    lines.push(attempt("secret-name", () => paginate(
      { name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => paginate(
      { name: "rows", op: "status",
        password: "y" } as unknown as PaginateSpec)));
    lines.push(attempt("unknown-field", () => paginate(
      { name: "rows", op: "status",
        retries: 3 } as unknown as PaginateSpec)));
    lines.push(`clean ${describe(paginate(
      { name: "rows", op: "next", cursor }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    const first = paginate(
      { name: "rows", op: "open", items: ["a", "b", "c"], pageSize: 2 });
    lines.push(describe(first));
    lines.push(attempt("direct-garbage", () =>
      trap<PaginateSpec, PaginateResult>("paginate", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PaginateSpec, PaginateResult>("paginate", {
        name: "rows", op: "status", apiToken: "y",
      })));
    lines.push(attempt("direct-bad-item", () =>
      trap<PaginateSpec, PaginateResult>("paginate", {
        name: "other", op: "open", items: ["a", 7], pageSize: 2,
      })));
    lines.push(`clean ${describe(paginate(
      { name: "rows", op: "next", cursor: first.cursor ?? "" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    const first = paginate(
      { name: "rows", op: "open", items: ITEMS, pageSize: 2 });
    lines.push(describe(first));
    const g = gate({ question: "finish pagination?" });
    const second = paginate(
      { name: "rows", op: "next", cursor: first.cursor ?? "" });
    lines.push(describe(second));
    const third = paginate(
      { name: "rows", op: "next", cursor: second.cursor ?? "" });
    lines.push(describe(third));
    return { value: `kill:${g.answer}:${describe(third)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
