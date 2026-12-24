// shamir-secret-sharing trap test workflow (PM
// 2026-12-24a slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  shamirSecretSharing,
  type ShamirSecretSharingResult,
  type ShamirSecretSharingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ShamirSecretSharingInput { mode: string; label: string }
export interface ShamirSecretSharingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ShamirSecretSharingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ShamirSecretSharingInput,
): ShamirSecretSharingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(shamirSecretSharing({ name: "main", op: "configure", secret: 42, threshold: 3, count: 5, coefficients: [17, 29] })));
    lines.push(describe(shamirSecretSharing({ name: "main", op: "recover", shares: [2, 4, 5] })));
    lines.push(describe(shamirSecretSharing({ name: "main", op: "recover", shares: [1, 2, 3], values: [88, 192, 97] })));
    lines.push(describe(shamirSecretSharing({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(shamirSecretSharing({ name: "main", op: "configure", secret: 42, threshold: 3, count: 5, coefficients: [17, 29] })));
    lines.push(attempt("bad-op", () => shamirSecretSharing({ name: "main", op: "peek" } as unknown as ShamirSecretSharingSpec)));
    lines.push(attempt("reconfigure", () => shamirSecretSharing({ name: "main", op: "configure", secret: 1, threshold: 2, count: 3, coefficients: [5] })));
    lines.push(attempt("recover-before-configure", () => shamirSecretSharing({ name: "fresh", op: "recover", shares: [1, 2, 3] })));
    lines.push(attempt("below-threshold", () => shamirSecretSharing({ name: "main", op: "recover", shares: [1, 2] })));
    lines.push(attempt("duplicate-share", () => shamirSecretSharing({ name: "main", op: "recover", shares: [1, 1, 2] })));
    lines.push(attempt("tampered-share", () => shamirSecretSharing({ name: "main", op: "recover", shares: [1, 2, 3], values: [88, 192, 98] })));
    lines.push(attempt("unknown-share", () => shamirSecretSharing({ name: "main", op: "recover", shares: [1, 2, 9] })));
    lines.push(attempt("secret-on-recover", () => shamirSecretSharing({ name: "main", op: "recover", shares: [1, 2, 3], secret: 42 })));
    lines.push(attempt("secret-name", () => shamirSecretSharing({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => shamirSecretSharing({ name: "main", op: "status", password: "x" } as unknown as ShamirSecretSharingSpec)));
    lines.push(attempt("unknown-field", () => shamirSecretSharing({ name: "main", op: "status", retries: 3 } as unknown as ShamirSecretSharingSpec)));
    lines.push(`clean ${describe(shamirSecretSharing({ name: "main", op: "recover", shares: [2, 4, 5] }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(shamirSecretSharing({ name: "main", op: "configure", secret: 42, threshold: 3, count: 5, coefficients: [17, 29] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ShamirSecretSharingSpec, ShamirSecretSharingResult>("shamirSecretSharing", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ShamirSecretSharingSpec, ShamirSecretSharingResult>("shamirSecretSharing", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-below-threshold", () =>
      trap<ShamirSecretSharingSpec, ShamirSecretSharingResult>("shamirSecretSharing", { name: "main", op: "recover", shares: [1] })));
    lines.push(`clean ${describe(shamirSecretSharing({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(shamirSecretSharing({ name: "main", op: "configure", secret: 42, threshold: 3, count: 5, coefficients: [17, 29] })));
    const g = gate({ question: "finish shamir-secret-sharing?" });
    const status = shamirSecretSharing({ name: "main", op: "recover", shares: [2, 4, 5] });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
