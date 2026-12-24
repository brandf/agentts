// crc32 trap test workflow (PM
// 2026-12-24a slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  crc32,
  type Crc32Result,
  type Crc32Spec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface Crc32Input { mode: string; label: string }
export interface Crc32Out { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: Crc32Result): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: Crc32Input,
): Crc32Out {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(crc32({ name: "main", op: "configure", payload: "123456789" })));
    lines.push(describe(crc32({ name: "main", op: "verify", payload: "123456789" })));
    lines.push(describe(crc32({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(crc32({ name: "main", op: "configure", payload: "123456789" })));
    lines.push(attempt("bad-op", () => crc32({ name: "main", op: "peek" } as unknown as Crc32Spec)));
    lines.push(attempt("reconfigure", () => crc32({ name: "main", op: "configure", payload: "hello" })));
    lines.push(attempt("verify-before-configure", () => crc32({ name: "fresh", op: "verify", payload: "123456789" })));
    lines.push(attempt("checksum-mismatch", () => crc32({ name: "main", op: "verify", payload: "hello" })));
    lines.push(attempt("empty-payload", () => crc32({ name: "other", op: "configure", payload: "" })));
    lines.push(attempt("payload-on-status", () => crc32({ name: "main", op: "status", payload: "123456789" })));
    lines.push(attempt("secret-name", () => crc32({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => crc32({ name: "main", op: "status", password: "x" } as unknown as Crc32Spec)));
    lines.push(attempt("unknown-field", () => crc32({ name: "main", op: "status", retries: 3 } as unknown as Crc32Spec)));
    lines.push(`clean ${describe(crc32({ name: "main", op: "verify", payload: "123456789" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(crc32({ name: "main", op: "configure", payload: "123456789" })));
    lines.push(attempt("direct-garbage", () =>
      trap<Crc32Spec, Crc32Result>("crc32", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<Crc32Spec, Crc32Result>("crc32", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-mismatch", () =>
      trap<Crc32Spec, Crc32Result>("crc32", { name: "main", op: "verify", payload: "hello" })));
    lines.push(`clean ${describe(crc32({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(crc32({ name: "main", op: "configure", payload: "123456789" })));
    const g = gate({ question: "finish crc32?" });
    const status = crc32({ name: "main", op: "verify", payload: "123456789" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
