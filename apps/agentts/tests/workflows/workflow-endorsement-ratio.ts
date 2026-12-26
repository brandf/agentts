// endorsement-ratio trap test workflow (sequence 2026-12-25au slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  endorsementRatio,
  type EndorsementRatioResult,
  type EndorsementRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EndorsementRatioInput { mode: string; label: string }
export interface EndorsementRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EndorsementRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: EndorsementRatioInput,
): EndorsementRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(endorsementRatio({ name: "main", op: "configure", endorsementfigures: [230, 1000, 170] })));
    lines.push(describe(endorsementRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(endorsementRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(endorsementRatio({ name: "main", op: "configure", endorsementfigures: [230, 1000, 170] })));
    lines.push(attempt("bad-op", () => endorsementRatio({ name: "main", op: "peek" } as unknown as EndorsementRatioSpec)));
    lines.push(attempt("reconfigure", () => endorsementRatio({ name: "main", op: "configure", endorsementfigures: [230, 1000, 170] })));
    lines.push(attempt("query-before-configure", () => endorsementRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-endorsementfigures", () => endorsementRatio({ name: "other", op: "configure", endorsementfigures: [] } as unknown as EndorsementRatioSpec)));
    lines.push(attempt("bad-probe", () => endorsementRatio({ name: "main", op: "query", probe: 0 } as unknown as EndorsementRatioSpec)));
    lines.push(attempt("endorsementfigures-on-query", () => endorsementRatio({ name: "main", op: "query", endorsementfigures: [230, 1000, 170], probe: 1 } as unknown as EndorsementRatioSpec)));
    lines.push(attempt("secret-name", () => endorsementRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => endorsementRatio({ name: "main", op: "status", password: "x" } as unknown as EndorsementRatioSpec)));
    lines.push(attempt("unknown-field", () => endorsementRatio({ name: "main", op: "status", retries: 3 } as unknown as EndorsementRatioSpec)));
    lines.push(`clean ${describe(endorsementRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(endorsementRatio({ name: "main", op: "configure", endorsementfigures: [230, 1000, 170] })));
    lines.push(attempt("direct-garbage", () =>
      trap<EndorsementRatioSpec, EndorsementRatioResult>("endorsementRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EndorsementRatioSpec, EndorsementRatioResult>("endorsementRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-endorsementfigures", () =>
      trap<EndorsementRatioSpec, EndorsementRatioResult>("endorsementRatio", { name: "other", op: "configure", endorsementfigures: [] })));
    lines.push(`clean ${describe(endorsementRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(endorsementRatio({ name: "main", op: "configure", endorsementfigures: [230, 1000, 170] })));
    const g = gate({ question: "finish endorsement-ratio?" });
    const status = endorsementRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
