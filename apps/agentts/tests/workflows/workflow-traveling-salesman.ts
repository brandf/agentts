// traveling-salesman trap test workflow (PM
// 2026-12-23t slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  travelingSalesman,
  type TravelingSalesmanResult,
  type TravelingSalesmanSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TravelingSalesmanInput { mode: string; label: string }
export interface TravelingSalesmanOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TravelingSalesmanResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:cities=${r.cities.join(";") || "-"}:tours=${r.tours.join(";") || "-"}`;
}

export default function run(
  input: TravelingSalesmanInput,
): TravelingSalesmanOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(travelingSalesman({ name: "route", op: "configure", cities: ["a", "b", "c", "d"], distances: [0, 10, 15, 20, 10, 0, 35, 25, 15, 35, 0, 30, 20, 25, 30, 0] })));
    lines.push(describe(travelingSalesman({ name: "route", op: "tour" })));
    lines.push(describe(travelingSalesman({ name: "route", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(travelingSalesman({ name: "route", op: "configure", cities: ["a", "b"], distances: [0, 7, 7, 0] })));
    lines.push(attempt("bad-op", () => travelingSalesman({ name: "route", op: "peek" } as unknown as TravelingSalesmanSpec)));
    lines.push(attempt("reconfigure", () => travelingSalesman({ name: "route", op: "configure", cities: ["a", "b"], distances: [0, 1, 1, 0] })));
    lines.push(attempt("asymmetric", () => travelingSalesman({ name: "fresh", op: "configure", cities: ["a", "b"], distances: [0, 1, 2, 0] })));
    lines.push(attempt("duplicate-city", () => travelingSalesman({ name: "fresh", op: "configure", cities: ["a", "a"], distances: [0, 1, 1, 0] })));
    lines.push(attempt("tour-before-configure", () => travelingSalesman({ name: "fresh", op: "tour" })));
    lines.push(attempt("cities-on-tour", () => travelingSalesman({ name: "route", op: "tour", cities: ["a", "b"] })));
    lines.push(attempt("bad-distances", () => travelingSalesman({ name: "fresh", op: "configure", cities: ["a", "b"], distances: "far" } as unknown as TravelingSalesmanSpec)));
    lines.push(attempt("secret-name", () => travelingSalesman({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => travelingSalesman({ name: "route", op: "status", password: "x" } as unknown as TravelingSalesmanSpec)));
    lines.push(attempt("unknown-field", () => travelingSalesman({ name: "route", op: "status", retries: 3 } as unknown as TravelingSalesmanSpec)));
    lines.push(`clean ${describe(travelingSalesman({ name: "route", op: "tour" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(travelingSalesman({ name: "route", op: "configure", cities: ["a", "b"], distances: [0, 7, 7, 0] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TravelingSalesmanSpec, TravelingSalesmanResult>("travelingSalesman", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TravelingSalesmanSpec, TravelingSalesmanResult>("travelingSalesman", { name: "route", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-distances-garbage", () =>
      trap<TravelingSalesmanSpec, TravelingSalesmanResult>("travelingSalesman", { name: "fresh", op: "configure", cities: ["a", "b"], distances: "far" })));
    lines.push(`clean ${describe(travelingSalesman({ name: "route", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(travelingSalesman({ name: "route", op: "configure", cities: ["a", "b", "c"], distances: [0, 3, 4, 3, 0, 5, 4, 5, 0] })));
    const g = gate({ question: "finish traveling-salesman?" });
    const status = travelingSalesman({ name: "route", op: "tour" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
