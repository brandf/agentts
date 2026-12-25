// adjusted-mutual-information trap test workflow (PM 2026-12-25l slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  adjustedMutualInformation,
  type AdjustedMutualInformationResult,
  type AdjustedMutualInformationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AdjustedMutualInformationInput { mode: string; label: string }
export interface AdjustedMutualInformationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AdjustedMutualInformationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AdjustedMutualInformationInput,
): AdjustedMutualInformationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(adjustedMutualInformation({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 3] })));
    lines.push(describe(adjustedMutualInformation({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(adjustedMutualInformation({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(adjustedMutualInformation({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 3] })));
    lines.push(attempt("bad-op", () => adjustedMutualInformation({ name: "main", op: "peek" } as unknown as AdjustedMutualInformationSpec)));
    lines.push(attempt("reconfigure", () => adjustedMutualInformation({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 3] })));
    lines.push(attempt("query-before-configure", () => adjustedMutualInformation({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-firstlabels", () => adjustedMutualInformation({ name: "other", op: "configure", firstlabels: [1], secondlabels: [1, 1, 1, 2, 3, 3] } as unknown as AdjustedMutualInformationSpec)));
    lines.push(attempt("bad-secondlabels", () => adjustedMutualInformation({ name: "other", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1] } as unknown as AdjustedMutualInformationSpec)));
    lines.push(attempt("bad-probe", () => adjustedMutualInformation({ name: "main", op: "query", probe: 0 } as unknown as AdjustedMutualInformationSpec)));
    lines.push(attempt("firstlabels-on-query", () => adjustedMutualInformation({ name: "main", op: "query", firstlabels: [1, 1, 2, 2, 3, 3], probe: 1 } as unknown as AdjustedMutualInformationSpec)));
    lines.push(attempt("secret-name", () => adjustedMutualInformation({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => adjustedMutualInformation({ name: "main", op: "status", password: "x" } as unknown as AdjustedMutualInformationSpec)));
    lines.push(attempt("unknown-field", () => adjustedMutualInformation({ name: "main", op: "status", retries: 3 } as unknown as AdjustedMutualInformationSpec)));
    lines.push(`clean ${describe(adjustedMutualInformation({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(adjustedMutualInformation({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 3] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AdjustedMutualInformationSpec, AdjustedMutualInformationResult>("adjustedMutualInformation", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AdjustedMutualInformationSpec, AdjustedMutualInformationResult>("adjustedMutualInformation", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-secondlabels", () =>
      trap<AdjustedMutualInformationSpec, AdjustedMutualInformationResult>("adjustedMutualInformation", { name: "other", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1] })));
    lines.push(`clean ${describe(adjustedMutualInformation({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(adjustedMutualInformation({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 3] })));
    const g = gate({ question: "finish adjusted-mutual-information?" });
    const status = adjustedMutualInformation({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
