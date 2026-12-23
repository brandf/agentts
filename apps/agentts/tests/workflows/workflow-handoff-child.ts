// Handoff receiving workflow (PM 2026-12-23b slice 2): entry
// input is the handoff packet; context.mode selects behavior.
import { exec, gate, type HandoffPacket } from "../../src/agentts";

export interface HandoffChildResult {
  greeting: string;
  agent: string;
  handoffId: string;
}

export default function run(packet: HandoffPacket): HandoffChildResult {
  const ctx = packet.context as { mode: string; counterFile: string; label: string };
  if (ctx.mode === "basic" || ctx.mode === "mock") {
    return {
      greeting: `hello ${ctx.label} from ${packet.agent ?? "anon"}`,
      agent: packet.agent ?? "anon",
      handoffId: packet.handoffId,
    };
  }
  if (ctx.mode === "gate" || ctx.mode === "kill") {
    exec({
      cmd: "sh",
      args: ["-c", 'printf "%s\\n" "$2" >> "$1"; printf done', "sh", ctx.counterFile, ctx.label],
    });
    if (ctx.mode === "gate") {
      const answer = gate({ question: "child proceed?", options: ["yes", "no"] });
      return { greeting: `gate:${answer.answer}:${ctx.label}`, agent: packet.agent ?? "anon", handoffId: packet.handoffId };
    }
    const slow = exec({ cmd: "sh", args: ["-c", "sleep 8; printf slow-done"] });
    return { greeting: `kill:${slow.stdout}:${ctx.label}`, agent: packet.agent ?? "anon", handoffId: packet.handoffId };
  }
  if (ctx.mode === "fail") {
    throw new Error(`child agent exploded for ${ctx.label}`);
  }
  throw new Error(`unknown child mode ${ctx.mode}`);
}
