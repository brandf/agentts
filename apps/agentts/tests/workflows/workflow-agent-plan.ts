// Agent-plan trap test workflow (PM 2026-12-23c slice 7).
// Modes: basic/mock (create 3 steps, update through done,
// get), states (blocked -> in_progress -> done, skipped,
// complete), hostile (battery of refused specs caught by
// name, then one clean plan), direct-hostile (direct trap()
// garbage caught), kill (create + update, then slow exec —
// SIGKILL cross-shift leg: get after restart shows the same
// states, plan completes, events journaled once).
import {
  agentPlan,
  exec,
  type AgentPlanResult,
  type AgentPlanSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PlanInput {
  mode: string;
  label: string;
}
export interface PlanOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { planId?: string };
    return `${label} UNEXPECTED-OK ${JSON.stringify(r?.planId ?? r).slice(0, 80)}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

function describe(r: AgentPlanResult): string {
  return `plan=${r.planId}:steps=${r.steps.map((s) => `${s.id}=${s.status}`).join(",")}` +
    `:counts=${JSON.stringify(r.counts)}:complete=${r.complete}`;
}

export default function run(input: PlanInput): PlanOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const created = agentPlan({
      op: "create", name: "ship-it", planId: "plan-basic",
      steps: [
        { id: "research", title: "Research options" },
        { id: "build", title: "Build it", status: "in_progress" },
        { id: "verify", title: "Verify it" },
      ],
    });
    lines.push(`created ${describe(created)}`);
    agentPlan({ op: "update", stepId: "research", status: "done", note: "found it" });
    agentPlan({ op: "update", stepId: "build", status: "done" });
    const got = agentPlan({ op: "get" });
    return { value: `${input.mode}:${describe(got)}:note=${got.steps[0].note}`, lines };
  }
  if (input.mode === "states") {
    agentPlan({
      op: "create", planId: "plan-states",
      steps: [
        { id: "a", title: "Step A" },
        { id: "b", title: "Step B" },
        { id: "c", title: "Step C" },
      ],
    });
    agentPlan({ op: "update", planId: "plan-states", stepId: "a", status: "blocked", note: "waiting" });
    agentPlan({ op: "update", planId: "plan-states", stepId: "a", status: "in_progress" });
    agentPlan({ op: "update", planId: "plan-states", stepId: "a", status: "done" });
    agentPlan({ op: "update", planId: "plan-states", stepId: "b", status: "skipped" });
    const r = agentPlan({ op: "update", planId: "plan-states", stepId: "c", status: "done" });
    return { value: `states:${describe(r)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("get-no-plan", () =>
      agentPlan({ op: "get" })));
    lines.push(attempt("bad-op", () =>
      agentPlan({ op: "delete" } as unknown as AgentPlanSpec)));
    lines.push(attempt("empty-steps", () =>
      agentPlan({ op: "create", steps: [] })));
    lines.push(attempt("duplicate-step", () =>
      agentPlan({
        op: "create",
        steps: [{ id: "a", title: "A" }, { id: "a", title: "A2" }],
      })));
    lines.push(attempt("secret-step-id", () =>
      agentPlan({ op: "create", steps: [{ id: "apiKey", title: "A" }] })));
    lines.push(attempt("bad-initial-status", () =>
      agentPlan({
        op: "create",
        steps: [{ id: "a", title: "A", status: "done" }],
      })));
    lines.push(attempt("secret-step-field", () =>
      agentPlan({
        op: "create",
        steps: [{ id: "a", title: "A", apiToken: "x" }],
      } as unknown as AgentPlanSpec)));
    lines.push(attempt("secret-field", () =>
      agentPlan({
        op: "create", steps: [{ id: "a", title: "A" }], password: "x",
      } as unknown as AgentPlanSpec)));
    lines.push(attempt("unknown-field", () =>
      agentPlan({
        op: "create", steps: [{ id: "a", title: "A" }], priority: 1,
      } as unknown as AgentPlanSpec)));
    const plan = agentPlan({
      op: "create", planId: "plan-hostile",
      steps: [{ id: "a", title: "A" }, { id: "b", title: "B" }],
    });
    lines.push(attempt("duplicate-plan", () =>
      agentPlan({
        op: "create", planId: "plan-hostile",
        steps: [{ id: "x", title: "X" }],
      })));
    lines.push(attempt("unknown-plan", () =>
      agentPlan({ op: "get", planId: "plan-ghost" })));
    lines.push(attempt("unknown-step", () =>
      agentPlan({ op: "update", stepId: "ghost", status: "done" })));
    lines.push(attempt("same-status", () =>
      agentPlan({ op: "update", stepId: "a", status: "pending" })));
    lines.push(attempt("bad-status", () =>
      agentPlan({
        op: "update", stepId: "a", status: "meh",
      } as unknown as AgentPlanSpec)));
    agentPlan({ op: "update", stepId: "a", status: "done" });
    lines.push(attempt("terminal-update", () =>
      agentPlan({ op: "update", stepId: "a", status: "in_progress" })));
    lines.push(attempt("update-with-steps", () =>
      agentPlan({
        op: "update", stepId: "b", status: "done",
        steps: [{ id: "b", title: "B" }],
      })));
    const got = agentPlan({ op: "get", planId: plan.planId });
    lines.push(`clean ${describe(got)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-garbage", () =>
      trap<AgentPlanSpec, AgentPlanResult>("agentPlan", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AgentPlanSpec, AgentPlanResult>("agentPlan", {
        op: "create", steps: [{ id: "a", title: "A" }], password: "x",
      })));
    lines.push(attempt("direct-bad-op", () =>
      trap<AgentPlanSpec, AgentPlanResult>("agentPlan", { op: "delete" })));
    lines.push(attempt("direct-unknown-step", () =>
      trap<AgentPlanSpec, AgentPlanResult>("agentPlan", {
        op: "update", stepId: "ghost", status: "done",
      })));
    const plan = agentPlan({
      op: "create", steps: [{ id: "only", title: "Only step" }],
    });
    lines.push(`clean plan=${plan.planId} steps=${plan.steps.length}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    agentPlan({
      op: "create", name: "kill-plan", planId: "plan-kill",
      steps: [
        { id: "first", title: "First step" },
        { id: "second", title: "Second step" },
      ],
    });
    agentPlan({ op: "update", stepId: "first", status: "in_progress", note: "started" });
    const slow = exec({
      cmd: "sh",
      args: ["-c", "sleep 8; printf slow-done"],
    });
    const got = agentPlan({ op: "get" });
    lines.push(`after-kill ${describe(got)}`);
    agentPlan({ op: "update", stepId: "first", status: "done" });
    const done = agentPlan({ op: "update", stepId: "second", status: "done" });
    return { value: `kill:${slow.stdout}:${describe(done)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
