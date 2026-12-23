// Model-call trap test workflow (PM 2026-12-23c slice 1).
// Modes: basic (one call, all params), nousage (provider
// reports no usage), retry (flaky provider, maxAttempts 3),
// fail (always-failing provider caught), garbage (provider
// stdout not {text, usage?} caught), cache (cache:true call),
// hostile (battery of refused calls caught by name, then one
// clean call), direct-hostile (direct trap() garbage caught),
// kill (model call, then slow exec — SIGKILL cross-shift leg:
// the journaled model result must not re-run), mock (one call).
import { exec, modelCall, type ModelCallResult, type ModelCallSpec } from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ModelCallInput {
  mode: string;
  counterFile: string;
  label: string;
}
export interface ModelCallOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { name?: string };
    return `${label} UNEXPECTED-OK ${JSON.stringify(r)}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 160)}`;
  }
}

export default function run(input: ModelCallInput): ModelCallOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const r = modelCall({
      provider: "echo-provider", model: "test-model-1",
      prompt: `hello-${input.label}`, system: "be brief",
      temperature: 0.5, maxTokens: 64,
    });
    return {
      value: `${r.provider}:${r.text}:usage${r.usage?.inputTokens}/${r.usage?.outputTokens}:attempts${r.attempts}:cache${r.cacheHit}`,
      lines,
    };
  }
  if (input.mode === "nousage") {
    const r = modelCall({ provider: "nousage-provider", model: "test-model-1", prompt: "hi" });
    return { value: `nousage:${r.text}:usage${r.usage}`, lines };
  }
  if (input.mode === "retry") {
    const r = modelCall({
      provider: "flaky-provider", model: "test-model-1",
      prompt: input.counterFile,
      retry: { maxAttempts: 3, backoffMs: 10 },
    });
    return { value: `retry:${r.text}:attempts${r.attempts}`, lines };
  }
  if (input.mode === "fail") {
    lines.push(attempt("fail", () =>
      modelCall({ provider: "fail-provider", model: "test-model-1", prompt: "hi", retry: { maxAttempts: 2 } })));
    return { value: "fail-caught", lines };
  }
  if (input.mode === "garbage") {
    lines.push(attempt("garbage", () =>
      modelCall({ provider: "garbage-provider", model: "test-model-1", prompt: "hi", retry: { maxAttempts: 2 } })));
    return { value: "garbage-caught", lines };
  }
  if (input.mode === "cache") {
    const r = modelCall({
      provider: "count-provider", model: "test-model-1",
      prompt: input.counterFile, cache: true,
    });
    return {
      value: `cache:${r.text}:usage${r.usage?.inputTokens}/${r.usage?.outputTokens}:attempts${r.attempts}:hit${r.cacheHit}`,
      lines,
    };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("unknown-provider", () =>
      modelCall({ provider: "nope-provider", model: "test-model-1", prompt: "hi" })));
    lines.push(attempt("secret-field", () =>
      modelCall({ provider: "echo-provider", model: "test-model-1", prompt: "hi", apiKey: "x" } as ModelCallSpec)));
    lines.push(attempt("bad-temperature", () =>
      modelCall({ provider: "echo-provider", model: "test-model-1", prompt: "hi", temperature: 99 })));
    lines.push(attempt("bad-max-tokens", () =>
      modelCall({ provider: "echo-provider", model: "test-model-1", prompt: "hi", maxTokens: 0 })));
    lines.push(attempt("empty-prompt", () =>
      modelCall({ provider: "echo-provider", model: "test-model-1", prompt: "" })));
    lines.push(attempt("bad-model", () =>
      modelCall({ provider: "echo-provider", model: "bad model!", prompt: "hi" })));
    lines.push(attempt("bad-retry", () =>
      modelCall({ provider: "echo-provider", model: "test-model-1", prompt: "hi", retry: { maxAttempts: 99 } })));
    const r = modelCall({ provider: "echo-provider", model: "test-model-1", prompt: "clean" });
    lines.push(`clean ${r.text}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-unknown-field", () =>
      trap<ModelCallSpec, ModelCallResult>("modelCall",
        { provider: "echo-provider", model: "test-model-1", prompt: "hi", cmd: "rm -rf /" })));
    lines.push(attempt("direct-secret", () =>
      trap<ModelCallSpec, ModelCallResult>("modelCall",
        { provider: "echo-provider", model: "test-model-1", prompt: "hi", apiKey: "x" })));
    lines.push(attempt("direct-bad-provider", () =>
      trap<ModelCallSpec, ModelCallResult>("modelCall",
        { provider: "../evil", model: "test-model-1", prompt: "hi" })));
    lines.push(attempt("direct-bad-temperature", () =>
      trap<ModelCallSpec, ModelCallResult>("modelCall",
        { provider: "echo-provider", model: "test-model-1", prompt: "hi", temperature: "hot" })));
    const r = modelCall({ provider: "echo-provider", model: "test-model-1", prompt: "clean" });
    lines.push(`clean ${r.text}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    const r = modelCall({
      provider: "count-provider", model: "test-model-1", prompt: input.counterFile,
    });
    const slow = exec({
      cmd: "sh",
      args: ["-c", "sleep 8; printf slow-done"],
    });
    return { value: `kill:${r.text}:${slow.stdout}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
