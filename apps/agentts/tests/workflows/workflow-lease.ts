// Lease trap test workflow (PM 2026-12-23f slice 1).
// Modes: basic/mock (acquire/renew/status/release,
// re-acquire by another, short-ttl expiry then
// reclaim naming the previous holder), hostile
// (conflict, renew/release by non-holder, renew
// expired/free, bad holder/action/ttl, secret,
// unknown-field refusals caught by name around a
// clean release), direct-hostile, kill (acquire,
// park at a gate — driver SIGKILLed, gate answered
// while dead, restart replays acquire exactly once,
// renews, releases).
import {
  gate,
  lease,
  sleep,
  type LeaseResult,
  type LeaseSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LeaseInput { mode: string; label: string }
export interface LeaseOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LeaseResult): string {
  return `${r.name}:${r.action}:status=${r.status}:holder=${r.holder}` +
    `:ttl=${r.ttlMs}:prev=${r.previousHolder}:reclaimed=${r.reclaimedFrom}` +
    `:span=${r.expiresAtMs !== null && r.acquiredAtMs !== null
      ? r.expiresAtMs - r.acquiredAtMs : "null"}`;
}

export default function run(input: LeaseInput): LeaseOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(lease({
      name: "deploy", holder: "alice", action: "acquire", ttlMs: 60_000,
    })));
    lines.push(describe(lease({
      name: "deploy", holder: "alice", action: "renew", ttlMs: 120_000,
    })));
    lines.push(describe(lease({
      name: "deploy", holder: "bob", action: "status",
    })));
    lines.push(describe(lease({
      name: "deploy", holder: "alice", action: "release",
    })));
    lines.push(describe(lease({
      name: "deploy", holder: "bob", action: "acquire", ttlMs: 100,
    })));
    sleep({ ms: 250 });
    const reclaimed = lease({
      name: "deploy", holder: "carol", action: "acquire", ttlMs: 60_000,
    });
    lines.push(describe(reclaimed));
    return { value: `${input.mode}:${describe(reclaimed)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(lease({
      name: "deploy", holder: "alice", action: "acquire", ttlMs: 60_000,
    })));
    lines.push(attempt("conflict", () => lease(
      { name: "deploy", holder: "bob", action: "acquire" })));
    lines.push(attempt("reacquire-own", () => lease(
      { name: "deploy", holder: "alice", action: "acquire" })));
    lines.push(attempt("renew-nonholder", () => lease(
      { name: "deploy", holder: "bob", action: "renew" })));
    lines.push(attempt("release-nonholder", () => lease(
      { name: "deploy", holder: "bob", action: "release" })));
    lines.push(attempt("renew-free", () => lease(
      { name: "other", holder: "bob", action: "renew" })));
    lines.push(attempt("bad-holder", () => lease(
      { name: "deploy", holder: "../x", action: "status" })));
    lines.push(attempt("bad-action", () => lease(
      { name: "deploy", holder: "alice", action: "steal" } as unknown as LeaseSpec)));
    lines.push(attempt("ttl-small", () => lease(
      { name: "deploy", holder: "alice", action: "renew", ttlMs: 10 })));
    lines.push(attempt("ttl-on-release", () => lease(
      { name: "deploy", holder: "alice", action: "release", ttlMs: 1000 })));
    lines.push(attempt("secret-holder", () => lease(
      { name: "deploy", holder: "apiKey", action: "status" })));
    lines.push(attempt("secret-name", () => lease(
      { name: "apiKey", holder: "alice", action: "status" })));
    lines.push(attempt("secret-field", () => lease({
      name: "deploy", holder: "alice", action: "status", password: "y",
    } as unknown as LeaseSpec)));
    lines.push(attempt("unknown-field", () => lease({
      name: "deploy", holder: "alice", action: "status", retries: 3,
    } as unknown as LeaseSpec)));
    // Expired renew refuses; reclaim then works.
    lines.push(describe(lease({
      name: "short", holder: "alice", action: "acquire", ttlMs: 100,
    })));
    sleep({ ms: 250 });
    lines.push(attempt("renew-expired", () => lease(
      { name: "short", holder: "alice", action: "renew" })));
    const clean = lease({
      name: "deploy", holder: "alice", action: "release",
    });
    lines.push(`clean ${describe(clean)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(lease({
      name: "deploy", holder: "alice", action: "acquire", ttlMs: 60_000,
    })));
    lines.push(attempt("direct-garbage", () =>
      trap<LeaseSpec, LeaseResult>("lease", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LeaseSpec, LeaseResult>("lease", {
        name: "deploy", holder: "alice", action: "status", apiToken: "y",
      })));
    lines.push(attempt("direct-conflict", () =>
      trap<LeaseSpec, LeaseResult>("lease", {
        name: "deploy", holder: "bob", action: "acquire",
      })));
    const clean = lease({
      name: "deploy", holder: "alice", action: "release",
    });
    lines.push(`clean ${describe(clean)}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(lease({
      name: "deploy", holder: "alice", action: "acquire", ttlMs: 600_000,
    })));
    const g = gate({ question: "finish lease?" });
    lines.push(describe(lease({
      name: "deploy", holder: "alice", action: "renew", ttlMs: 600_000,
    })));
    const rel = lease({ name: "deploy", holder: "alice", action: "release" });
    lines.push(describe(rel));
    return { value: `kill:${g.answer}:${describe(rel)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
