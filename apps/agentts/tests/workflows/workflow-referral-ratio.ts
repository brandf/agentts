// referral-ratio trap test workflow (sequence 2026-12-25ay slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  referralRatio,
  type ReferralRatioResult,
  type ReferralRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReferralRatioInput { mode: string; label: string }
export interface ReferralRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReferralRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReferralRatioInput,
): ReferralRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(referralRatio({ name: "main", op: "configure", referralfigures: [270, 1000, 190] })));
    lines.push(describe(referralRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(referralRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(referralRatio({ name: "main", op: "configure", referralfigures: [270, 1000, 190] })));
    lines.push(attempt("bad-op", () => referralRatio({ name: "main", op: "peek" } as unknown as ReferralRatioSpec)));
    lines.push(attempt("reconfigure", () => referralRatio({ name: "main", op: "configure", referralfigures: [270, 1000, 190] })));
    lines.push(attempt("query-before-configure", () => referralRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-referralfigures", () => referralRatio({ name: "other", op: "configure", referralfigures: [] } as unknown as ReferralRatioSpec)));
    lines.push(attempt("bad-probe", () => referralRatio({ name: "main", op: "query", probe: 0 } as unknown as ReferralRatioSpec)));
    lines.push(attempt("referralfigures-on-query", () => referralRatio({ name: "main", op: "query", referralfigures: [270, 1000, 190], probe: 1 } as unknown as ReferralRatioSpec)));
    lines.push(attempt("secret-name", () => referralRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => referralRatio({ name: "main", op: "status", password: "x" } as unknown as ReferralRatioSpec)));
    lines.push(attempt("unknown-field", () => referralRatio({ name: "main", op: "status", retries: 3 } as unknown as ReferralRatioSpec)));
    lines.push(`clean ${describe(referralRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(referralRatio({ name: "main", op: "configure", referralfigures: [270, 1000, 190] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReferralRatioSpec, ReferralRatioResult>("referralRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReferralRatioSpec, ReferralRatioResult>("referralRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-referralfigures", () =>
      trap<ReferralRatioSpec, ReferralRatioResult>("referralRatio", { name: "other", op: "configure", referralfigures: [] })));
    lines.push(`clean ${describe(referralRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(referralRatio({ name: "main", op: "configure", referralfigures: [270, 1000, 190] })));
    const g = gate({ question: "finish referral-ratio?" });
    const status = referralRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
