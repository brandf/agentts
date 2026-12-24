// dbscan trap test workflow (PM
// 2026-12-23t slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  dbscan,
  type DbscanResult,
  type DbscanSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DbscanInput { mode: string; label: string }
export interface DbscanOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DbscanResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:points=${r.points.join(";") || "-"}:clusterings=${r.clusterings.join(";") || "-"}`;
}

export default function run(
  input: DbscanInput,
): DbscanOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(dbscan({ name: "embeds", op: "add-point", id: "a", x: 0, y: 0 })));
    lines.push(describe(dbscan({ name: "embeds", op: "add-point", id: "b", x: 1, y: 0 })));
    lines.push(describe(dbscan({ name: "embeds", op: "add-point", id: "c", x: 0, y: 1 })));
    lines.push(describe(dbscan({ name: "embeds", op: "add-point", id: "d", x: 10, y: 10 })));
    lines.push(describe(dbscan({ name: "embeds", op: "add-point", id: "e", x: 11, y: 10 })));
    lines.push(describe(dbscan({ name: "embeds", op: "add-point", id: "f", x: 50, y: 50 })));
    lines.push(describe(dbscan({ name: "embeds", op: "cluster", eps: 1.5, minPts: 2 })));
    lines.push(describe(dbscan({ name: "embeds", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(dbscan({ name: "embeds", op: "add-point", id: "a", x: 0, y: 0 })));
    lines.push(describe(dbscan({ name: "embeds", op: "add-point", id: "b", x: 1, y: 0 })));
    lines.push(attempt("bad-op", () => dbscan({ name: "embeds", op: "peek" } as unknown as DbscanSpec)));
    lines.push(attempt("duplicate-point", () => dbscan({ name: "embeds", op: "add-point", id: "z", x: 0, y: 0 })));
    lines.push(attempt("duplicate-id", () => dbscan({ name: "embeds", op: "add-point", id: "a", x: 9, y: 9 })));
    lines.push(attempt("cluster-empty", () => dbscan({ name: "fresh", op: "cluster", eps: 1, minPts: 2 })));
    lines.push(attempt("bad-eps", () => dbscan({ name: "embeds", op: "cluster", eps: 0, minPts: 2 })));
    lines.push(attempt("bad-minpts", () => dbscan({ name: "embeds", op: "cluster", eps: 1, minPts: 0 })));
    lines.push(attempt("eps-on-add", () => dbscan({ name: "embeds", op: "add-point", id: "z", x: 2, y: 2, eps: 1 })));
    lines.push(attempt("secret-name", () => dbscan({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => dbscan({ name: "embeds", op: "status", password: "x" } as unknown as DbscanSpec)));
    lines.push(attempt("unknown-field", () => dbscan({ name: "embeds", op: "status", retries: 3 } as unknown as DbscanSpec)));
    lines.push(`clean ${describe(dbscan({ name: "embeds", op: "cluster", eps: 2, minPts: 2 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(dbscan({ name: "embeds", op: "add-point", id: "a", x: 0, y: 0 })));
    lines.push(attempt("direct-garbage", () =>
      trap<DbscanSpec, DbscanResult>("dbscan", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DbscanSpec, DbscanResult>("dbscan", { name: "embeds", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-x-garbage", () =>
      trap<DbscanSpec, DbscanResult>("dbscan", { name: "embeds", op: "add-point", id: "b", x: "east", y: 1 })));
    lines.push(`clean ${describe(dbscan({ name: "embeds", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(dbscan({ name: "embeds", op: "add-point", id: "a", x: 0, y: 0 })));
    lines.push(describe(dbscan({ name: "embeds", op: "add-point", id: "b", x: 1, y: 0 })));
    const g = gate({ question: "finish dbscan?" });
    const status = dbscan({ name: "embeds", op: "cluster", eps: 2, minPts: 2 });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
