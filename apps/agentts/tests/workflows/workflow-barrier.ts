// Barrier trap test workflow (PM 2026-12-23f slice
// 2). Modes: basic/mock (quorum-2-of-3 release,
// duplicate idempotent, late party passes; second
// barrier all-parties release; third barrier
// timeout named), hostile (undeclared party,
// duplicate/oversized parties, bad quorum/timeout,
// parties/quorum drift, secret, unknown-field
// refusals caught by name around a clean release),
// direct-hostile, kill (two arrivals, park at a
// gate — driver SIGKILLed, gate answered while
// dead, restart replays arrivals exactly once,
// third arrival releases).
import {
  barrier,
  gate,
  sleep,
  type BarrierResult,
  type BarrierSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BarrierInput { mode: string; label: string }
export interface BarrierOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BarrierResult): string {
  return `${r.name}:party=${r.party}:status=${r.status}` +
    `:arrived=[${r.arrived.join(",")}]:missing=[${r.missing.join(",")}]` +
    `:dup=${r.duplicate}:released=${r.released}:timedOut=${r.timedOut}` +
    `:quorum=${r.quorum}`;
}
const PARTIES = ["alice", "bob", "carol"];

export default function run(input: BarrierInput): BarrierOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(barrier({
      name: "sync", parties: PARTIES, party: "alice", quorum: 2,
    })));
    lines.push(describe(barrier({
      name: "sync", parties: PARTIES, party: "alice", quorum: 2,
    })));
    const rel = barrier({
      name: "sync", parties: PARTIES, party: "bob", quorum: 2,
    });
    lines.push(describe(rel));
    lines.push(describe(barrier({
      name: "sync", parties: PARTIES, party: "carol", quorum: 2,
    })));
    lines.push(describe(barrier({
      name: "all", parties: ["alice", "bob"], party: "alice",
    })));
    lines.push(describe(barrier({
      name: "all", parties: ["alice", "bob"], party: "bob",
    })));
    lines.push(describe(barrier({
      name: "slow", parties: PARTIES, party: "alice", timeoutMs: 100,
    })));
    sleep({ ms: 250 });
    const to = barrier({
      name: "slow", parties: PARTIES, party: "bob", timeoutMs: 100,
    });
    lines.push(describe(to));
    return { value: `${input.mode}:${describe(rel)}:${describe(to)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(barrier({
      name: "sync", parties: PARTIES, party: "alice", quorum: 2,
    })));
    lines.push(attempt("undeclared-party", () => barrier(
      { name: "sync", parties: PARTIES, party: "dave", quorum: 2 })));
    lines.push(attempt("duplicate-parties", () => barrier(
      { name: "x", parties: ["alice", "alice"], party: "alice" })));
    lines.push(attempt("oversized-parties", () => barrier({
      name: "x", party: "p0",
      parties: Array.from({ length: 33 }, (_, i) => `p${i}`),
    })));
    lines.push(attempt("bad-quorum", () => barrier(
      { name: "sync", parties: PARTIES, party: "bob", quorum: 4 })));
    lines.push(attempt("bad-timeout", () => barrier(
      { name: "sync", parties: PARTIES, party: "bob", quorum: 2, timeoutMs: 10 })));
    lines.push(attempt("parties-drift", () => barrier(
      { name: "sync", parties: ["alice", "bob"], party: "bob", quorum: 2 })));
    lines.push(attempt("quorum-drift", () => barrier(
      { name: "sync", parties: PARTIES, party: "bob", quorum: 3 })));
    lines.push(attempt("secret-party", () => barrier(
      { name: "x", parties: ["apiKey"], party: "apiKey" })));
    lines.push(attempt("secret-name", () => barrier(
      { name: "apiKey", parties: PARTIES, party: "alice" })));
    lines.push(attempt("secret-field", () => barrier({
      name: "sync", parties: PARTIES, party: "bob", quorum: 2, password: "y",
    } as unknown as BarrierSpec)));
    lines.push(attempt("unknown-field", () => barrier({
      name: "sync", parties: PARTIES, party: "bob", quorum: 2, retries: 3,
    } as unknown as BarrierSpec)));
    const clean = barrier({
      name: "sync", parties: PARTIES, party: "bob", quorum: 2,
    });
    lines.push(`clean ${describe(clean)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(barrier({
      name: "sync", parties: PARTIES, party: "alice", quorum: 2,
    })));
    lines.push(attempt("direct-garbage", () =>
      trap<BarrierSpec, BarrierResult>("barrier", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BarrierSpec, BarrierResult>("barrier", {
        name: "sync", parties: PARTIES, party: "bob", quorum: 2, apiToken: "y",
      })));
    lines.push(attempt("direct-undeclared", () =>
      trap<BarrierSpec, BarrierResult>("barrier", {
        name: "sync", parties: PARTIES, party: "dave", quorum: 2,
      })));
    const clean = barrier({
      name: "sync", parties: PARTIES, party: "bob", quorum: 2,
    });
    lines.push(`clean ${describe(clean)}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(barrier({
      name: "sync", parties: PARTIES, party: "alice",
    })));
    lines.push(describe(barrier({
      name: "sync", parties: PARTIES, party: "bob",
    })));
    const g = gate({ question: "finish barrier?" });
    const rel = barrier({ name: "sync", parties: PARTIES, party: "carol" });
    lines.push(describe(rel));
    return { value: `kill:${g.answer}:${describe(rel)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
