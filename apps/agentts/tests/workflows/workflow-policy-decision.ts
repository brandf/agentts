// policy-decision trap test workflow (PM
// 2026-12-23n slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  policyDecision,
  type PolicyDecisionResult,
  type PolicyDecisionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PolicyDecisionInput { mode: string; label: string }
export interface PolicyDecisionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PolicyDecisionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:obligations=${r.obligations.join("+") || "-"}`;
}

export default function run(
  input: PolicyDecisionInput,
): PolicyDecisionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(policyDecision({ name: "shared", op: "add", rule: "allow-read", effect: "allow", action: "read", attr: "role", value: "viewer", obligations: ["log"] })));
    lines.push(describe(policyDecision({ name: "shared", op: "add", rule: "deny-read-classified", effect: "deny", action: "read", attr: "classification", value: "classified", obligations: ["alert", "log"] })));
    lines.push(describe(policyDecision({ name: "shared", op: "add", rule: "allow-write", effect: "allow", action: "write", attr: "role", value: "editor" })));
    lines.push(describe(policyDecision({ name: "shared", op: "evaluate", action: "read", attrs: ["role=viewer"] })));
    lines.push(describe(policyDecision({ name: "shared", op: "evaluate", action: "read", attrs: ["role=viewer", "classification=classified"] })));
    lines.push(describe(policyDecision({ name: "shared", op: "evaluate", action: "write", attrs: ["role=viewer"] })));
    lines.push(describe(policyDecision({ name: "shared", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(policyDecision({ name: "shared", op: "add", rule: "allow-read", effect: "allow", action: "read", attr: "role", value: "viewer", obligations: ["log"] })));
    lines.push(attempt("bad-op", () => policyDecision({ name: "shared", op: "peek" } as unknown as PolicyDecisionSpec)));
    lines.push(attempt("bad-effect", () => policyDecision({ name: "shared", op: "add", rule: "r2", effect: "maybe", action: "read", attr: "role", value: "viewer" })));
    lines.push(attempt("duplicate-rule", () => policyDecision({ name: "shared", op: "add", rule: "allow-read", effect: "deny", action: "read", attr: "role", value: "viewer" })));
    lines.push(attempt("unknown-action", () => policyDecision({ name: "shared", op: "evaluate", action: "delete", attrs: ["role=viewer"] })));
    lines.push(attempt("unknown-attribute", () => policyDecision({ name: "shared", op: "evaluate", action: "read", attrs: ["region=eu"] })));
    lines.push(attempt("bad-attrs", () => policyDecision({ name: "shared", op: "evaluate", action: "read", attrs: ["role"] })));
    lines.push(attempt("attrs-on-add", () => policyDecision({ name: "shared", op: "add", rule: "r3", effect: "allow", action: "read", attr: "role", value: "viewer", attrs: ["role=viewer"] })));
    lines.push(attempt("secret-name", () => policyDecision({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => policyDecision({ name: "shared", op: "status", password: "x" } as unknown as PolicyDecisionSpec)));
    lines.push(attempt("unknown-field", () => policyDecision({ name: "shared", op: "status", retries: 3 } as unknown as PolicyDecisionSpec)));
    lines.push(`clean ${describe(policyDecision({ name: "shared", op: "evaluate", action: "read", attrs: ["role=viewer"] }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(policyDecision({ name: "shared", op: "add", rule: "allow-read", effect: "allow", action: "read", attr: "role", value: "viewer", obligations: ["log"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PolicyDecisionSpec, PolicyDecisionResult>("policyDecision", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PolicyDecisionSpec, PolicyDecisionResult>("policyDecision", { name: "shared", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-attrs-garbage", () =>
      trap<PolicyDecisionSpec, PolicyDecisionResult>("policyDecision", { name: "shared", op: "evaluate", action: "read", attrs: "role=viewer" })));
    lines.push(`clean ${describe(policyDecision({ name: "shared", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(policyDecision({ name: "shared", op: "add", rule: "allow-read", effect: "allow", action: "read", attr: "role", value: "viewer", obligations: ["log"] })));
    const g = gate({ question: "finish policy-decision?" });
    lines.push(describe(policyDecision({ name: "shared", op: "add", rule: "deny-read-classified", effect: "deny", action: "read", attr: "classification", value: "classified", obligations: ["alert", "log"] })));
    const status = policyDecision({ name: "shared", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
