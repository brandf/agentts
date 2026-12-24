// manacher-palindrome trap test workflow (PM
// 2026-12-23x slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  manacherPalindrome,
  type ManacherPalindromeResult,
  type ManacherPalindromeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ManacherPalindromeInput { mode: string; label: string }
export interface ManacherPalindromeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ManacherPalindromeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ManacherPalindromeInput,
): ManacherPalindromeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(manacherPalindrome({ name: "main", op: "configure", text: "babad" })));
    lines.push(describe(manacherPalindrome({ name: "main", op: "compute" })));
    lines.push(describe(manacherPalindrome({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(manacherPalindrome({ name: "main", op: "configure", text: "babad" })));
    lines.push(attempt("bad-op", () => manacherPalindrome({ name: "main", op: "peek" } as unknown as ManacherPalindromeSpec)));
    lines.push(attempt("reconfigure", () => manacherPalindrome({ name: "main", op: "configure", text: "aa" })));
    lines.push(attempt("compute-before-configure", () => manacherPalindrome({ name: "fresh", op: "compute" })));
    lines.push(attempt("empty-text", () => manacherPalindrome({ name: "other", op: "configure", text: "" })));
    lines.push(attempt("bad-text", () => manacherPalindrome({ name: "other", op: "configure", text: "a b!" })));
    lines.push(attempt("text-on-compute", () => manacherPalindrome({ name: "main", op: "compute", text: "aa" })));
    lines.push(attempt("secret-name", () => manacherPalindrome({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => manacherPalindrome({ name: "main", op: "status", password: "x" } as unknown as ManacherPalindromeSpec)));
    lines.push(attempt("unknown-field", () => manacherPalindrome({ name: "main", op: "status", retries: 3 } as unknown as ManacherPalindromeSpec)));

    lines.push(`clean ${describe(manacherPalindrome({ name: "main", op: "compute" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(manacherPalindrome({ name: "main", op: "configure", text: "babad" })));
    lines.push(attempt("direct-garbage", () =>
      trap<ManacherPalindromeSpec, ManacherPalindromeResult>("manacherPalindrome", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ManacherPalindromeSpec, ManacherPalindromeResult>("manacherPalindrome", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-empty-text", () =>
      trap<ManacherPalindromeSpec, ManacherPalindromeResult>("manacherPalindrome", { name: "other", op: "configure", text: "" })));
    lines.push(`clean ${describe(manacherPalindrome({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(manacherPalindrome({ name: "main", op: "configure", text: "babad" })));
    const g = gate({ question: "finish manacher-palindrome?" });
    const status = manacherPalindrome({ name: "main", op: "compute" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
