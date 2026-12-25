// normalized-mutual-information trap test workflow (PM 2026-12-25j slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  normalizedMutualInformation,
  type NormalizedMutualInformationResult,
  type NormalizedMutualInformationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NormalizedMutualInformationInput { mode: string; label: string }
export interface NormalizedMutualInformationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NormalizedMutualInformationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NormalizedMutualInformationInput,
): NormalizedMutualInformationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(normalizedMutualInformation({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 2] })));
    lines.push(describe(normalizedMutualInformation({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(normalizedMutualInformation({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(normalizedMutualInformation({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 2] })));
    lines.push(attempt("bad-op", () => normalizedMutualInformation({ name: "main", op: "peek" } as unknown as NormalizedMutualInformationSpec)));
    lines.push(attempt("reconfigure", () => normalizedMutualInformation({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 2] })));
    lines.push(attempt("query-before-configure", () => normalizedMutualInformation({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-firstlabels", () => normalizedMutualInformation({ name: "other", op: "configure", firstlabels: [1], secondlabels: [1, 1, 1, 2, 3, 2] } as unknown as NormalizedMutualInformationSpec)));
    lines.push(attempt("bad-secondlabels", () => normalizedMutualInformation({ name: "other", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1] } as unknown as NormalizedMutualInformationSpec)));
    lines.push(attempt("bad-probe", () => normalizedMutualInformation({ name: "main", op: "query", probe: 0 } as unknown as NormalizedMutualInformationSpec)));
    lines.push(attempt("firstlabels-on-query", () => normalizedMutualInformation({ name: "main", op: "query", firstlabels: [1, 1, 2, 2, 3, 3], probe: 1 } as unknown as NormalizedMutualInformationSpec)));
    lines.push(attempt("secret-name", () => normalizedMutualInformation({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => normalizedMutualInformation({ name: "main", op: "status", password: "x" } as unknown as NormalizedMutualInformationSpec)));
    lines.push(attempt("unknown-field", () => normalizedMutualInformation({ name: "main", op: "status", retries: 3 } as unknown as NormalizedMutualInformationSpec)));
    lines.push(`clean ${describe(normalizedMutualInformation({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(normalizedMutualInformation({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<NormalizedMutualInformationSpec, NormalizedMutualInformationResult>("normalizedMutualInformation", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NormalizedMutualInformationSpec, NormalizedMutualInformationResult>("normalizedMutualInformation", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-secondlabels", () =>
      trap<NormalizedMutualInformationSpec, NormalizedMutualInformationResult>("normalizedMutualInformation", { name: "other", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1] })));
    lines.push(`clean ${describe(normalizedMutualInformation({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(normalizedMutualInformation({ name: "main", op: "configure", firstlabels: [1, 1, 2, 2, 3, 3], secondlabels: [1, 1, 1, 2, 3, 2] })));
    const g = gate({ question: "finish normalized-mutual-information?" });
    const status = normalizedMutualInformation({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
