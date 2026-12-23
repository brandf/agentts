// Trap timeouts child fixture: one stream exec that goes
// silent on attempt 1 (heartbeat park holds the parent) and
// ticks inside the bound on attempt 2 after inbox resume.
import { exec } from "../../src/agentts";

export interface TrapTimeoutChildInput {
  counterFile: string;
  label: string;
}
export interface TrapTimeoutChildResult {
  value: string;
}

const SCRIPT =
  'if grep -q "^child-attempt1$" "$1" 2>/dev/null; then ' +
  'printf "%s\\n" "child-attempt2" >> "$1"; ' +
  'for i in 1 2 3; do echo "tick $i"; sleep 0.15; done; ' +
  'printf "%s\\n" "child-done" >> "$1"; echo child-finished; ' +
  'else printf "%s\\n" "child-attempt1" >> "$1"; sleep 5; printf "%s\\n" "child-late" >> "$1"; echo late; fi';

export default function run(input: TrapTimeoutChildInput): TrapTimeoutChildResult {
  const r = exec({
    cmd: "sh",
    args: ["-c", SCRIPT, "sh", input.counterFile],
    stream: true,
    timeouts: { heartbeatMs: 900, startToCloseMs: 20000 },
  });
  return { value: r.stdout.trim().split("\n").pop() ?? "" };
}
