// UCB-bandit trap test workflow (PM
// 2026-12-23m slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  ucbBandit,
  type UcbBanditResult,
  type UcbBanditSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface UcbBanditInput { mode: string; label: string }
export interface UcbBanditOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: UcbBanditResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}`;
}

export default function run(
  input: UcbBanditInput,
): UcbBanditOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(ucbBandit({ name: "bandit", op: "add", arm: "alpha" })));
    lines.push(describe(ucbBandit({ name: "bandit", op: "add", arm: "beta" })));
    lines.push(describe(ucbBandit({ name: "bandit", op: "pull", arm: "alpha", rewardMilli: 800 })));
    lines.push(describe(ucbBandit({ name: "bandit", op: "pull", arm: "beta", rewardMilli: 500 })));
    lines.push(describe(ucbBandit({ name: "bandit", op: "choose" })));
    lines.push(describe(ucbBandit({ name: "bandit", op: "pull", arm: "alpha", rewardMilli: 0 })));
    lines.push(describe(ucbBandit({ name: "bandit", op: "choose" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(ucbBandit({ name: "bandit", op: "add", arm: "alpha" })));
    lines.push(attempt("bad-op", () => ucbBandit({ name: "bandit", op: "peek" } as unknown as UcbBanditSpec)));
    lines.push(attempt("bad-arm", () => ucbBandit({ name: "bandit", op: "add", arm: "apiKey" })));
    lines.push(attempt("bad-reward", () => ucbBandit({ name: "bandit", op: "pull", arm: "alpha", rewardMilli: -1 })));
    lines.push(attempt("reward-on-add", () => ucbBandit({ name: "bandit", op: "add", arm: "beta", rewardMilli: 1 })));
    lines.push(attempt("arm-on-choose", () => ucbBandit({ name: "bandit", op: "choose", arm: "alpha" })));
    lines.push(attempt("unknown-arm", () => ucbBandit({ name: "bandit", op: "pull", arm: "gamma", rewardMilli: 100 })));
    lines.push(attempt("secret-name", () => ucbBandit({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => ucbBandit({ name: "bandit", op: "status", password: "x" } as unknown as UcbBanditSpec)));
    lines.push(attempt("unknown-field", () => ucbBandit({ name: "bandit", op: "status", retries: 3 } as unknown as UcbBanditSpec)));
    lines.push(`clean ${describe(ucbBandit({ name: "bandit", op: "choose" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(ucbBandit({ name: "bandit", op: "add", arm: "alpha" })));
    lines.push(attempt("direct-garbage", () =>
      trap<UcbBanditSpec, UcbBanditResult>("ucbBandit", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<UcbBanditSpec, UcbBanditResult>("ucbBandit", { name: "bandit", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-reward-garbage", () =>
      trap<UcbBanditSpec, UcbBanditResult>("ucbBandit", { name: "bandit", op: "pull", arm: "alpha", rewardMilli: "many" })));
    lines.push(`clean ${describe(ucbBandit({ name: "bandit", op: "pull", arm: "alpha", rewardMilli: 700 }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(ucbBandit({ name: "bandit", op: "add", arm: "alpha" })));
    lines.push(describe(ucbBandit({ name: "bandit", op: "add", arm: "beta" })));
    const g = gate({ question: "finish ucb-bandit?" });
    lines.push(describe(ucbBandit({ name: "bandit", op: "pull", arm: "alpha", rewardMilli: 800 })));
    const status = ucbBandit({ name: "bandit", op: "choose" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
