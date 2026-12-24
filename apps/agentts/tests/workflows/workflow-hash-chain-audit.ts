// hash-chain-audit trap test workflow (PM
// 2026-12-23n slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hashChainAudit,
  type HashChainAuditResult,
  type HashChainAuditSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HashChainAuditInput { mode: string; label: string }
export interface HashChainAuditOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HashChainAuditResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}`;
}

export default function run(
  input: HashChainAuditInput,
): HashChainAuditOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hashChainAudit({ name: "shared", op: "append", payload: "alpha" })));
    lines.push(describe(hashChainAudit({ name: "shared", op: "append", payload: "beta" })));
    lines.push(describe(hashChainAudit({ name: "shared", op: "append", payload: "gamma" })));
    lines.push(describe(hashChainAudit({ name: "shared", op: "verify", entries: ["1:cd693f792096667e:alpha", "2:ae848de946544b16:beta", "3:7d2db391461cb7e6:gamma"] })));
    lines.push(describe(hashChainAudit({ name: "shared", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hashChainAudit({ name: "shared", op: "append", payload: "alpha" })));
    lines.push(attempt("bad-op", () => hashChainAudit({ name: "shared", op: "peek" } as unknown as HashChainAuditSpec)));
    lines.push(attempt("bad-payload", () => hashChainAudit({ name: "shared", op: "append", payload: "apiKey" })));
    lines.push(attempt("tamper", () => hashChainAudit({ name: "shared", op: "verify", entries: ["1:0000000000000000:alpha"] })));
    lines.push(attempt("gap", () => hashChainAudit({ name: "shared", op: "verify", entries: ["2:ae848de946544b16:beta"] })));
    lines.push(attempt("fork-duplicate", () => hashChainAudit({ name: "shared", op: "verify", entries: ["1:cd693f792096667e:alpha", "1:cd693f792096667e:alpha"] })));
    lines.push(attempt("fork-foreign", () => hashChainAudit({ name: "shared", op: "verify", entries: ["1:8f0125627e1d70ff:omega"] })));
    lines.push(attempt("payload-on-verify", () => hashChainAudit({ name: "shared", op: "verify", payload: "alpha" })));
    lines.push(attempt("entries-on-append", () => hashChainAudit({ name: "shared", op: "append", payload: "beta", entries: ["1:cd693f792096667e:alpha"] })));
    lines.push(attempt("secret-name", () => hashChainAudit({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hashChainAudit({ name: "shared", op: "status", password: "x" } as unknown as HashChainAuditSpec)));
    lines.push(attempt("unknown-field", () => hashChainAudit({ name: "shared", op: "status", retries: 3 } as unknown as HashChainAuditSpec)));
    lines.push(`clean ${describe(hashChainAudit({ name: "shared", op: "append", payload: "beta" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hashChainAudit({ name: "shared", op: "append", payload: "alpha" })));
    lines.push(attempt("direct-garbage", () =>
      trap<HashChainAuditSpec, HashChainAuditResult>("hashChainAudit", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HashChainAuditSpec, HashChainAuditResult>("hashChainAudit", { name: "shared", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-entries-garbage", () =>
      trap<HashChainAuditSpec, HashChainAuditResult>("hashChainAudit", { name: "shared", op: "verify", entries: "alpha" })));
    lines.push(`clean ${describe(hashChainAudit({ name: "shared", op: "verify" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hashChainAudit({ name: "shared", op: "append", payload: "alpha" })));
    const g = gate({ question: "finish hash-chain-audit?" });
    lines.push(describe(hashChainAudit({ name: "shared", op: "append", payload: "beta" })));
    const status = hashChainAudit({ name: "shared", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
