// Namespace-auth test workflow. Modes:
//  - "exec": append label to counter, return it.
//  - "env-probe": exec prints whether AGENTTS_NAMESPACE_TOKEN
//    is visible in the trap child env (presence only — the
//    value itself must never be printed or journaled).
//  - "slow": append label, sleep 3, return label — the
//    SIGKILL cross-shift leg.
//  - "mock-pure": no traps — mock adapter leg.
import { exec } from "../../src/agentts";

export interface NsAuthInput {
  mode: string;
  counterFile: string;
  label: string;
}

export interface NsAuthResult {
  value: string;
}

export default function run(input: NsAuthInput): NsAuthResult {
  if (input.mode === "exec") {
    const r = exec({
      cmd: "sh",
      args: ["-c", 'printf "%s\\n" "$2" >> "$1"; printf "%s" "$2"', "sh", input.counterFile, input.label],
    });
    return { value: r.stdout };
  }
  if (input.mode === "env-probe") {
    const r = exec({
      cmd: "sh",
      args: ["-c", 'if [ -n "$AGENTTS_NAMESPACE_TOKEN" ]; then printf present; else printf absent; fi'],
    });
    return { value: r.stdout };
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
    return { value: r.stdout };
  }
  if (input.mode === "mock-pure") {
    return { value: input.label };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
