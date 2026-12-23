// Secrets + environments test workflow (backlog slice 18).
// Modes:
//  - "inject": unprotected staging secret injected env-only;
//    presence/length proven, printed value must come back
//    masked; a plain exec afterwards sees neither the host
//    var nor the injected name (stripped).
//  - "protected": two prod secret execs — first holds at the
//    host gate, approval covers the run (second no re-gate).
//  - "hostile": unknown env, undeclared secret, cache/stream
//    combos, missing host var, direct-trap garbage (secrets
//    without env, duplicates, bad names, job trap carrying
//    secrets) — all refused named, nothing dispatched.
//  - "kill": protected secret exec (counter append), then a
//    slow exec — driver SIGKILLed mid-slow cross-shift;
//    restart must not re-gate or re-run the secret exec.
declare function trap<I, O>(type: string, arg: unknown): O;
import { exec } from "../../src/agentts";
import type { ExecResult, ExecSpec } from "../../src/agentts";

export interface EnvInput {
  mode: string;
  counterFile: string;
}

export interface HostileJobSpec {
  spec: string;
  input: EnvInput;
  environment: string;
  secrets: string[];
}

export interface EnvResult {
  value: string;
  notes: string[];
}

function note(notes: string[], name: string, fn: () => unknown): void {
  try {
    const r = fn();
    notes.push(`${name}: NO-THROW ${JSON.stringify(r).slice(0, 120)}`);
  } catch (e: any) {
    notes.push(`${name}: ${e?.name ?? "Error"}: ${e?.message ?? String(e)}`);
  }
}

export default function run(input: EnvInput): EnvResult {
  const notes: string[] = [];
  if (input.mode === "inject") {
    const present = exec({
      cmd: "sh",
      args: ["-c", 'echo "present-${#API_KEY}"'],
      environment: "staging",
      secrets: ["API_KEY"],
    });
    const printed = exec({
      cmd: "sh",
      args: ["-c", 'echo "leak=$API_KEY"'],
      environment: "staging",
      secrets: ["API_KEY"],
    });
    const plain = exec({
      cmd: "sh",
      args: ["-c", 'echo "host=[$STAGING_API_KEY] injected=[$API_KEY]"'],
    });
    return {
      value: [present.stdout.trim(), printed.stdout.trim(), plain.stdout.trim()].join(" | "),
      notes,
    };
  }
  if (input.mode === "protected") {
    const first = exec({
      cmd: "sh",
      args: ["-c", 'echo "prod-${#API_KEY}"'],
      environment: "prod",
      secrets: ["API_KEY"],
    });
    const second = exec({
      cmd: "sh",
      args: ["-c", 'echo "again-${#API_KEY}"'],
      environment: "prod",
      secrets: ["API_KEY"],
    });
    return { value: `${first.stdout.trim()} ${second.stdout.trim()}`, notes };
  }
  if (input.mode === "hostile") {
    note(notes, "unknown-env", () =>
      exec({ cmd: "sh", args: ["-c", "echo hi"], environment: "nope", secrets: ["API_KEY"] }),
    );
    note(notes, "undeclared-secret", () =>
      exec({ cmd: "sh", args: ["-c", "echo hi"], environment: "staging", secrets: ["OTHER"] }),
    );
    note(notes, "cache-combo", () =>
      exec({ cmd: "sh", args: ["-c", "echo hi"], environment: "staging", secrets: ["API_KEY"], cache: true }),
    );
    note(notes, "stream-combo", () =>
      exec({ cmd: "sh", args: ["-c", "echo hi"], environment: "staging", secrets: ["API_KEY"], stream: true }),
    );
    note(notes, "missing-host-var", () =>
      exec({ cmd: "sh", args: ["-c", "echo hi"], environment: "broken", secrets: ["API_KEY"] }),
    );
    note(notes, "secrets-no-env", () =>
      trap<ExecSpec, ExecResult>("exec", { cmd: "sh", args: ["-c", "echo hi"], secrets: ["API_KEY"] }),
    );
    note(notes, "duplicate-secret", () =>
      trap<ExecSpec, ExecResult>("exec", {
        cmd: "sh", args: ["-c", "echo hi"], environment: "staging", secrets: ["API_KEY", "API_KEY"],
      }),
    );
    note(notes, "garbage-secret-name", () =>
      trap<ExecSpec, ExecResult>("exec", {
        cmd: "sh", args: ["-c", "echo hi"], environment: "staging", secrets: ["api-key"],
      }),
    );
    note(notes, "garbage-environment", () =>
      trap<ExecSpec, ExecResult>("exec", {
        cmd: "sh", args: ["-c", "echo hi"], environment: "../prod", secrets: ["API_KEY"],
      }),
    );
    note(notes, "job-secret", () =>
      trap<HostileJobSpec, EnvResult>("job", {
        spec: "decide", input: { mode: "hostile", counterFile: input.counterFile }, environment: "staging", secrets: ["API_KEY"],
      }),
    );
    return { value: "hostile-done", notes };
  }
  if (input.mode === "kill") {
    const first = exec({
      cmd: "sh",
      args: ["-c", `echo secret-use >> ${input.counterFile}; echo "prod-\${#API_KEY}"`],
      environment: "prod",
      secrets: ["API_KEY"],
    });
    const slow = exec({ cmd: "sh", args: ["-c", "sleep 3; echo slow-done"] });
    return { value: `${first.stdout.trim()} ${slow.stdout.trim()}`, notes };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
