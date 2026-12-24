// capability-attenuation trap test workflow (PM
// 2026-12-23n slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  capabilityAttenuation,
  type CapabilityAttenuationResult,
  type CapabilityAttenuationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CapabilityAttenuationInput { mode: string; label: string }
export interface CapabilityAttenuationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CapabilityAttenuationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}`;
}

export default function run(
  input: CapabilityAttenuationInput,
): CapabilityAttenuationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(capabilityAttenuation({ name: "shared", op: "grant", cap: "root", rights: ["read", "write", "admin"], expiry: 100, depth: 3 })));
    lines.push(describe(capabilityAttenuation({ name: "shared", op: "attenuate", cap: "child", parent: "root", rights: ["read", "write"], expiry: 50, depth: 2 })));
    lines.push(describe(capabilityAttenuation({ name: "shared", op: "attenuate", cap: "leaf", parent: "child", rights: ["read"], expiry: 50, depth: 1 })));
    lines.push(describe(capabilityAttenuation({ name: "shared", op: "check", cap: "leaf", right: "read", now: 40 })));
    lines.push(describe(capabilityAttenuation({ name: "shared", op: "revoke", cap: "child" })));
    lines.push(describe(capabilityAttenuation({ name: "shared", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(capabilityAttenuation({ name: "shared", op: "grant", cap: "root", rights: ["read", "write"], expiry: 100, depth: 2 })));
    lines.push(attempt("bad-op", () => capabilityAttenuation({ name: "shared", op: "peek" } as unknown as CapabilityAttenuationSpec)));
    lines.push(attempt("widen-rights", () => capabilityAttenuation({ name: "shared", op: "attenuate", cap: "c1", parent: "root", rights: ["read", "admin"], expiry: 50, depth: 1 })));
    lines.push(attempt("widen-expiry", () => capabilityAttenuation({ name: "shared", op: "attenuate", cap: "c1", parent: "root", rights: ["read"], expiry: 200, depth: 1 })));
    lines.push(attempt("widen-depth", () => capabilityAttenuation({ name: "shared", op: "attenuate", cap: "c1", parent: "root", rights: ["read"], expiry: 50, depth: 2 })));
    lines.push(attempt("duplicate-grant", () => capabilityAttenuation({ name: "shared", op: "grant", cap: "root", rights: ["read"], expiry: 10, depth: 1 })));
    lines.push(attempt("unknown-parent", () => capabilityAttenuation({ name: "shared", op: "attenuate", cap: "c2", parent: "ghost", rights: ["read"], expiry: 50, depth: 1 })));
    lines.push(attempt("check-missing-right", () => capabilityAttenuation({ name: "shared", op: "check", cap: "root", right: "admin", now: 10 })));
    lines.push(attempt("check-expired", () => capabilityAttenuation({ name: "shared", op: "check", cap: "root", right: "read", now: 101 })));
    lines.push(attempt("revoke-unknown", () => capabilityAttenuation({ name: "shared", op: "revoke", cap: "ghost" })));
    lines.push(attempt("secret-name", () => capabilityAttenuation({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => capabilityAttenuation({ name: "shared", op: "status", password: "x" } as unknown as CapabilityAttenuationSpec)));
    lines.push(attempt("unknown-field", () => capabilityAttenuation({ name: "shared", op: "status", retries: 3 } as unknown as CapabilityAttenuationSpec)));
    lines.push(`clean ${describe(capabilityAttenuation({ name: "shared", op: "attenuate", cap: "child", parent: "root", rights: ["read"], expiry: 50, depth: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(capabilityAttenuation({ name: "shared", op: "grant", cap: "root", rights: ["read"], expiry: 10, depth: 1 })));
    lines.push(attempt("direct-garbage", () =>
      trap<CapabilityAttenuationSpec, CapabilityAttenuationResult>("capabilityAttenuation", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CapabilityAttenuationSpec, CapabilityAttenuationResult>("capabilityAttenuation", { name: "shared", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-rights-garbage", () =>
      trap<CapabilityAttenuationSpec, CapabilityAttenuationResult>("capabilityAttenuation", { name: "shared", op: "grant", cap: "c9", rights: "read", expiry: 10, depth: 1 })));
    lines.push(`clean ${describe(capabilityAttenuation({ name: "shared", op: "check", cap: "root", right: "read", now: 5 }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(capabilityAttenuation({ name: "shared", op: "grant", cap: "root", rights: ["read", "write"], expiry: 100, depth: 2 })));
    const g = gate({ question: "finish capability-attenuation?" });
    lines.push(describe(capabilityAttenuation({ name: "shared", op: "attenuate", cap: "child", parent: "root", rights: ["read"], expiry: 50, depth: 1 })));
    const status = capabilityAttenuation({ name: "shared", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
