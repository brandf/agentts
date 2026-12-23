// Version pinning test workflow (PM 2026-12-23b slice 4).
import { exec, gate, pinVersions, type PinResult, type PinSpec } from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PinInput {
  mode: string;
  counterFile: string;
  label: string;
}
export interface PinOut {
  value: string;
  lines: string[];
}

const PIN = {
  promptName: "triage-prompt",
  promptVersion: "1.2.0",
  modelName: "claude-sonnet",
  modelVersion: "4.5",
};

function attempt(label: string, fn: () => unknown): string {
  try {
    fn();
    return `${label} UNEXPECTED-OK`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

export default function run(input: PinInput): PinOut {
  const lines: string[] = [];
  if (input.mode === "pin" || input.mode === "mock") {
    const r = pinVersions(PIN);
    return { value: `pin:${r.pinned}:${r.promptName}@${r.promptVersion}+${r.modelName}@${r.modelVersion}:registry${r.registryChecked}`, lines };
  }
  if (input.mode === "gate-pin") {
    const first = pinVersions(PIN);
    gate({ question: "proceed?", options: ["yes"] });
    lines.push(attempt("resume-pin", () => pinVersions(PIN)));
    return { value: `gate-pin:first-registry${first.registryChecked}`, lines };
  }
  if (input.mode === "same-run-drift") {
    pinVersions(PIN);
    lines.push(attempt("drift", () => pinVersions({ ...PIN, modelVersion: "5.0" })));
    const again = pinVersions(PIN);
    lines.push(`repinned ${again.pinned} registry${again.registryChecked}`);
    return { value: "same-run-drift-done", lines };
  }
  if (input.mode === "kill") {
    const r = pinVersions(PIN);
    const slow = exec({ cmd: "sh", args: ["-c", 'sleep 8; printf "x\\n" >> "$1"; printf slow-done', "sh", input.counterFile] });
    const again = pinVersions(PIN);
    return { value: `kill:${r.pinned}:${again.pinned}:registry${again.registryChecked}:${slow.stdout}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("bad-version", () => pinVersions({ ...PIN, promptVersion: "v 1" })));
    lines.push(attempt("bad-hash", () => pinVersions({ ...PIN, promptHash: "xyz" })));
    lines.push(attempt("direct-unknown-field", () =>
      trap<PinSpec, PinResult>("pinVersions", { ...PIN, temperature: 0 })));
    const r = pinVersions(PIN);
    lines.push(`clean ${r.pinned} registry${r.registryChecked}`);
    return { value: "hostile-done", lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
