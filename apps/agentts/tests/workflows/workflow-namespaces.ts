// Namespaces per-project isolation test workflow
// (backlog slice 20). Modes:
//  - "exec": append label to counter, return it.
//  - "gate": human gate, then exec label.
//  - "signal": named signal gate "approve", then exec.
//  - "artifact-put" / "artifact-get": typed Report by name.
//  - "env": exec naming environment "prod" + API_KEY
//    secret — presence/length only, never the value.
//  - "child": detached abandon child (own queued run).
//  - "can": exec gen-<n>, continueAsNew until n=1.
//  - "slow": append label, sleep 3, append done — the
//    SIGKILL cross-shift leg.
//  - "mock-pure": no traps — mock adapter leg.
declare function trap<I, O>(type: string, arg: unknown): O;
import {
  continueAsNew,
  exec,
  gate,
  getArtifact,
  putArtifact,
  run as runChild,
} from "../../src/agentts";
import type { ChildHandle } from "../../src/agentts";

export interface NsInput {
  mode: string;
  counterFile: string;
  label: string;
  n: number;
}

export interface Report {
  title: string;
  score: number;
}

export interface NsResult {
  value: string;
  errorName: string;
  errorMessage: string;
}

function append(counterFile: string, label: string): string {
  const r = exec({
    cmd: "sh",
    args: ["-c", 'printf "%s\\n" "$2" >> "$1"; printf "%s" "$2"', "sh", counterFile, label],
  });
  return r.stdout;
}

export default function run(input: NsInput): NsResult {
  const out: NsResult = { value: "", errorName: "", errorMessage: "" };
  try {
    if (input.mode === "exec") {
      out.value = append(input.counterFile, input.label);
      return out;
    }
    if (input.mode === "gate") {
      gate({ question: `proceed ${input.label}?`, options: ["yes", "no"] });
      out.value = append(input.counterFile, input.label);
      return out;
    }
    if (input.mode === "signal") {
      gate({ signal: "approve", question: `approve ${input.label}?`, options: ["yes", "no"] });
      out.value = append(input.counterFile, input.label);
      return out;
    }
    if (input.mode === "artifact-put") {
      const ref = putArtifact<Report>({
        name: "report",
        value: { title: input.label, score: input.n },
      });
      out.value = `${ref.name} v${ref.version}`;
      return out;
    }
    if (input.mode === "artifact-get") {
      const report = getArtifact<Report>({ name: "report" });
      out.value = `${report.title}:${report.score}`;
      return out;
    }
    if (input.mode === "env") {
      const r = exec({
        cmd: "sh",
        args: ["-c", 'printf "len-%s" "${#API_KEY}"'],
        environment: "prod",
        secrets: ["API_KEY"],
      });
      out.value = r.stdout;
      return out;
    }
    if (input.mode === "child") {
      const handle = runChild<NsInput, ChildHandle>({
        workflow: "./workflow-namespaces-child.ts",
        input,
        parentClosePolicy: "abandon",
      });
      out.value = `child:${handle.childRunId}:${handle.status}`;
      return out;
    }
    if (input.mode === "can") {
      append(input.counterFile, `gen-${input.n}`);
      if (input.n < 1) {
        const next = continueAsNew<NsInput>({
          input: { ...input, n: input.n + 1 },
        });
        out.value = `continued:${next.successorRunId}:${next.generation}`;
        return out;
      }
      out.value = `final-${input.n}`;
      return out;
    }
    if (input.mode === "slow") {
      const r = exec({
        cmd: "sh",
        args: [
          "-c",
          'printf "%s\\n" "$2" >> "$1"; sleep 3; printf "%s" "$2"',
          "sh",
          input.counterFile,
          input.label,
        ],
      });
      out.value = r.stdout;
      return out;
    }
    if (input.mode === "mock-pure") {
      out.value = input.label;
      return out;
    }
    throw new Error(`unknown mode ${input.mode}`);
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    out.errorName = rec.name ?? "Error";
    out.errorMessage = rec.message ?? String(e);
    return out;
  }
}
