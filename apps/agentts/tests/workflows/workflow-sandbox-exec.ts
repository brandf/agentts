// Sandbox exec test workflow (PM 2026-12-23b slice 7).
import { sandboxExec, type SandboxResult, type SandboxSpec } from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SandboxInput {
  mode: string;
  counterFile: string;
  label: string;
}
export interface SandboxOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    fn();
    return `${label} UNEXPECTED-OK`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

export default function run(input: SandboxInput): SandboxOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const r = sandboxExec({
      cmd: "sh",
      args: ["-c", 'printf "cwd=%s home=%s label=%s" "$PWD" "$HOME" "$LABEL"'],
      env: { LABEL: input.label },
    });
    lines.push(r.stdout);
    const nonzero = sandboxExec({ cmd: "sh", args: ["-c", "printf oops >&2; exit 3"] });
    return { value: `basic:exit${r.exitCode}:nonzero${nonzero.exitCode}:${nonzero.stderr}`, lines };
  }
  if (input.mode === "caps") {
    lines.push(attempt("wall-cap", () => sandboxExec({
      cmd: "sh", args: ["-c", "sleep 5"], caps: { wallMs: 300 } })));
    lines.push(attempt("output-cap", () => sandboxExec({
      cmd: "sh", args: ["-c", "head -c 100000 /dev/zero | tr '\\0' x"],
      caps: { maxOutputBytes: 4096 } })));
    lines.push(attempt("memory-cap", () => sandboxExec({
      cmd: "python3", args: ["-c", "x = bytearray(2 * 1024 * 1024 * 1024); print(len(x))"],
      caps: { maxMemoryMb: 1024, wallMs: 20000 } })));
    const r = sandboxExec({ cmd: "sh", args: ["-c", "printf alive"] });
    lines.push(`alive ${r.stdout} exit${r.exitCode}`);
    return { value: "caps-done", lines };
  }
  if (input.mode === "escape") {
    lines.push(attempt("cwd-dotdot", () => sandboxExec({
      cmd: "sh", args: ["-c", "pwd"], cwd: "../../etc" })));
    lines.push(attempt("cwd-absolute", () => sandboxExec({
      cmd: "sh", args: ["-c", "pwd"], cwd: "/etc" })));
    lines.push(attempt("cmd-relative", () => sandboxExec({ cmd: "./evil.sh" })));
    lines.push(attempt("cmd-outside", () => sandboxExec({ cmd: "/etc/passwd" })));
    lines.push(attempt("env-secret", () => sandboxExec({
      cmd: "sh", args: ["-c", "true"], env: { API_KEY: "v" } })));
    lines.push(attempt("bad-caps", () => sandboxExec({
      cmd: "sh", args: ["-c", "true"], caps: { wallMs: 0 } })));
    lines.push(attempt("direct-unknown-field", () =>
      trap<SandboxSpec, SandboxResult>("sandboxExec", {
        cmd: "sh", args: ["-c", "true"], privileged: true,
      })));
    const r = sandboxExec({ cmd: "sh", args: ["-c", "printf contained"] });
    lines.push(`clean ${r.stdout}`);
    return { value: "escape-done", lines };
  }
  if (input.mode === "kill") {
    const r = sandboxExec({
      cmd: "sh",
      args: ["-c", 'sleep 8; printf "x\\n" >> counter.txt; printf slow-done'],
      caps: { wallMs: 30000 },
    });
    const count = sandboxExec({ cmd: "sh", args: ["-c", "wc -l < counter.txt"] });
    return { value: `kill:${r.stdout}:count${count.stdout.trim()}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
