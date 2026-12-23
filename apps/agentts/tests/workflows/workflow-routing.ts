// Routing trap test workflow (PM 2026-12-23f slice
// 7). Modes: basic/mock (first-match across equals/
// gte/contains/exists/notEquals, dotted field,
// default target, deterministic repeat), hostile
// (no-match, empty/oversized rules, bad target/
// field/op, secret key/name/field/target, unknown
// field refusals caught by name around a clean
// route), direct-hostile, kill (route, park at a
// gate — driver SIGKILLed, gate answered while
// dead, restart replays the decision exactly once,
// routes on).
import {
  gate,
  routing,
  type RoutingResult,
  type RoutingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RoutingInput { mode: string; label: string }
export interface RoutingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { target?: string };
    return `${label} UNEXPECTED-OK target=${r?.target}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RoutingResult): string {
  return `${r.name}:target=${r.target}:rule=${r.matchedRuleIndex}` +
    `:reason=${r.reason}:rules=${r.ruleCount}:hash=${r.inputHash.slice(0, 12)}`;
}
const RULES: RoutingSpec["rules"] = [
  { target: "vip-desk", field: "user.tier", op: "equals", value: "gold" },
  { target: "big-orders", field: "amount", op: "gte", value: 1000 },
  { target: "urgent", field: "tags", op: "contains", value: "urgent" },
  { target: "has-coupon", field: "coupon", op: "exists" },
  { target: "non-us", field: "country", op: "notEquals", value: "US" },
];

export default function run(input: RoutingInput): RoutingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const vip = routing({
      name: "triage",
      input: { user: { tier: "gold" }, amount: 5000 },
      rules: RULES, defaultTarget: "general",
    });
    lines.push(describe(vip));
    lines.push(describe(routing({
      name: "triage",
      input: { user: { tier: "silver" }, amount: 1500 },
      rules: RULES, defaultTarget: "general",
    })));
    lines.push(describe(routing({
      name: "triage",
      input: { amount: 10, tags: ["urgent", "x"] },
      rules: RULES, defaultTarget: "general",
    })));
    lines.push(describe(routing({
      name: "triage",
      input: { amount: 10, coupon: "SAVE10" },
      rules: RULES, defaultTarget: "general",
    })));
    lines.push(describe(routing({
      name: "triage",
      input: { amount: 10, country: "CA" },
      rules: RULES, defaultTarget: "general",
    })));
    lines.push(describe(routing({
      name: "triage",
      input: { amount: 10, country: "US" },
      rules: RULES, defaultTarget: "general",
    })));
    lines.push(describe(routing({
      name: "triage",
      input: { user: { tier: "gold" }, amount: 5000 },
      rules: RULES, defaultTarget: "general",
    })));
    return { value: `${input.mode}:${describe(vip)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(routing({
      name: "triage", input: { amount: 10 }, rules: RULES,
      defaultTarget: "general",
    })));
    lines.push(attempt("no-match", () => routing({
      name: "triage", input: { amount: 10, country: "US" }, rules: RULES,
    })));
    lines.push(attempt("empty-rules", () => routing(
      { name: "triage", input: {}, rules: [] })));
    lines.push(attempt("oversized-rules", () => routing({
      name: "triage", input: {},
      rules: Array.from({ length: 33 }, () => (
        { target: "x", field: "a", op: "exists" as const })),
    })));
    lines.push(attempt("bad-target", () => routing({
      name: "triage", input: {},
      rules: [{ target: "../x", field: "a", op: "exists" }],
    })));
    lines.push(attempt("bad-field", () => routing({
      name: "triage", input: {},
      rules: [{ target: "x", field: "../a", op: "exists" }],
    })));
    lines.push(attempt("bad-op", () => routing({
      name: "triage", input: {},
      rules: [{ target: "x", field: "a", op: "matches" }],
    } as unknown as RoutingSpec)));
    lines.push(attempt("secret-key", () => routing({
      name: "triage", input: { apiKey: "y" }, rules: RULES,
      defaultTarget: "general",
    })));
    lines.push(attempt("secret-target", () => routing({
      name: "triage", input: {},
      rules: [{ target: "apiKey", field: "a", op: "exists" }],
    })));
    lines.push(attempt("secret-name", () => routing({
      name: "apiKey", input: {}, rules: RULES, defaultTarget: "general",
    })));
    lines.push(attempt("secret-field", () => routing({
      name: "triage", input: {}, rules: RULES,
      defaultTarget: "general", password: "y",
    } as unknown as RoutingSpec)));
    lines.push(attempt("unknown-field", () => routing({
      name: "triage", input: {}, rules: RULES,
      defaultTarget: "general", retries: 3,
    } as unknown as RoutingSpec)));
    const clean = routing({
      name: "triage", input: { amount: 2000 }, rules: RULES,
      defaultTarget: "general",
    });
    lines.push(`clean ${describe(clean)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(routing({
      name: "triage", input: { amount: 10 }, rules: RULES,
      defaultTarget: "general",
    })));
    lines.push(attempt("direct-garbage", () =>
      trap<RoutingSpec, RoutingResult>("routing", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RoutingSpec, RoutingResult>("routing", {
        name: "triage", input: {}, rules: RULES,
        defaultTarget: "general", apiToken: "y",
      })));
    lines.push(attempt("direct-no-match", () =>
      trap<RoutingSpec, RoutingResult>("routing", {
        name: "triage", input: { amount: 1 }, rules: RULES,
      })));
    const clean = routing({
      name: "triage", input: { amount: 2000 }, rules: RULES,
      defaultTarget: "general",
    });
    lines.push(`clean ${describe(clean)}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(routing({
      name: "triage", input: { user: { tier: "gold" } }, rules: RULES,
      defaultTarget: "general",
    })));
    const g = gate({ question: "finish routing?" });
    const next = routing({
      name: "triage", input: { amount: 10 }, rules: RULES,
      defaultTarget: "general",
    });
    lines.push(describe(next));
    return { value: `kill:${g.answer}:${describe(next)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
