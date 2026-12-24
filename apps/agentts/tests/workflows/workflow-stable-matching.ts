// stable-matching trap test workflow (PM
// 2026-12-23o slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  stableMatching,
  type StableMatchingResult,
  type StableMatchingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface StableMatchingInput { mode: string; label: string }
export interface StableMatchingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: StableMatchingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:pairs=${r.pairs.join(",") || "-"}:proposals=${r.proposals.join(";") || "-"}:rankings=${r.rankings.join(";") || "-"}`;
}

export default function run(
  input: StableMatchingInput,
): StableMatchingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(stableMatching({ name: "shared", op: "propose", agent: "ann", prefs: ["xray", "yankee", "zulu"] })));
    lines.push(describe(stableMatching({ name: "shared", op: "propose", agent: "bob", prefs: ["yankee", "xray", "zulu"] })));
    lines.push(describe(stableMatching({ name: "shared", op: "propose", agent: "cid", prefs: ["xray", "zulu", "yankee"] })));
    lines.push(describe(stableMatching({ name: "shared", op: "rank", receiver: "xray", prefs: ["bob", "ann", "cid"] })));
    lines.push(describe(stableMatching({ name: "shared", op: "rank", receiver: "yankee", prefs: ["ann", "bob", "cid"] })));
    lines.push(describe(stableMatching({ name: "shared", op: "rank", receiver: "zulu", prefs: ["cid", "ann", "bob"] })));
    lines.push(describe(stableMatching({ name: "shared", op: "match" })));
    lines.push(describe(stableMatching({ name: "shared", op: "status", agent: "cid" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(stableMatching({ name: "shared", op: "propose", agent: "ann", prefs: ["xray", "yankee"] })));
    lines.push(attempt("bad-op", () => stableMatching({ name: "shared", op: "peek" } as unknown as StableMatchingSpec)));
    lines.push(attempt("duplicate-agent", () => stableMatching({ name: "shared", op: "propose", agent: "ann", prefs: ["yankee", "xray"] })));
    lines.push(attempt("duplicate-prefs", () => stableMatching({ name: "shared", op: "propose", agent: "bob", prefs: ["xray", "xray"] })));
    lines.push(attempt("empty-prefs", () => stableMatching({ name: "shared", op: "propose", agent: "bob", prefs: [] })));
    lines.push(attempt("incomplete-match", () => stableMatching({ name: "shared", op: "match" })));
    lines.push(describe(stableMatching({ name: "shared", op: "rank", receiver: "xray", prefs: ["ann"] })));
    lines.push(attempt("duplicate-receiver", () => stableMatching({ name: "shared", op: "rank", receiver: "xray", prefs: ["ann"] })));
    lines.push(attempt("unknown-agent", () => stableMatching({ name: "shared", op: "status", agent: "ghost" })));
    lines.push(attempt("prefs-on-match", () => stableMatching({ name: "shared", op: "match", prefs: ["xray"] })));
    lines.push(attempt("secret-name", () => stableMatching({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => stableMatching({ name: "shared", op: "status", password: "x" } as unknown as StableMatchingSpec)));
    lines.push(attempt("unknown-field", () => stableMatching({ name: "shared", op: "status", retries: 3 } as unknown as StableMatchingSpec)));
    lines.push(`clean ${describe(stableMatching({ name: "shared", op: "propose", agent: "bob", prefs: ["yankee", "xray"] }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(stableMatching({ name: "shared", op: "propose", agent: "ann", prefs: ["xray"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<StableMatchingSpec, StableMatchingResult>("stableMatching", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<StableMatchingSpec, StableMatchingResult>("stableMatching", { name: "shared", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-prefs-garbage", () =>
      trap<StableMatchingSpec, StableMatchingResult>("stableMatching", { name: "shared", op: "propose", agent: "bob", prefs: "xray" })));
    lines.push(`clean ${describe(stableMatching({ name: "shared", op: "rank", receiver: "xray", prefs: ["ann"] }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(stableMatching({ name: "shared", op: "propose", agent: "ann", prefs: ["xray"] })));
    const g = gate({ question: "finish stable-matching?" });
    lines.push(describe(stableMatching({ name: "shared", op: "rank", receiver: "xray", prefs: ["ann"] })));
    const status = stableMatching({ name: "shared", op: "match" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
