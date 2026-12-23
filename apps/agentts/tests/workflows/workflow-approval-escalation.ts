// Approval-escalation trap test workflow (PM 2026-12-23c
// slice 4). Modes: approve/reject/mock (long intervals, parks
// for inbox approve/reject), escalate (2s escalation interval
// — the test sleeps past it, queue-run wake sweep escalates
// alice -> bob), expire (900ms expiry, ApprovalExpired
// caught named), expire-reject (onExpire reject, late answer
// discarded), hostile (battery of refused specs caught by
// name), direct-hostile (direct trap() garbage caught),
// kill (approval, then slow exec — SIGKILL cross-shift leg:
// the journaled approval must not re-journal).
import {
  approvalEscalation,
  exec,
  type ApprovalEscalationResult,
  type ApprovalEscalationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ApprovalInput {
  mode: string;
  label: string;
}
export interface ApprovalOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { approved?: boolean };
    return `${label} UNEXPECTED-OK ${JSON.stringify(r?.approved ?? r).slice(0, 80)}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

function describe(r: ApprovalEscalationResult): string {
  return `approved=${r.approved}:approver=${r.approver}:level=${r.level}:escalations=${r.escalations}:expired=${r.expired}:rejected=${r.rejected}:chain=${r.chain.join(",")}`;
}

export default function run(input: ApprovalInput): ApprovalOut {
  const lines: string[] = [];
  if (input.mode === "approve" || input.mode === "reject" || input.mode === "mock") {
    const r = approvalEscalation({
      question: `Ship the thing (${input.label})?`,
      chain: ["alice", "bob"],
      escalateAfterMs: 60_000,
      expiresAfterMs: 120_000,
    });
    return { value: `${input.mode}:${describe(r)}`, lines };
  }
  if (input.mode === "escalate") {
    const r = approvalEscalation({
      question: "Escalate me?",
      chain: ["alice", "bob"],
      escalateAfterMs: 2_000,
      expiresAfterMs: 60_000,
    });
    return { value: `escalate:${describe(r)}`, lines };
  }
  if (input.mode === "expire") {
    lines.push(attempt("expire-throw", () =>
      approvalEscalation({
        question: "Expire me?",
        chain: ["alice", "bob"],
        escalateAfterMs: 400,
        expiresAfterMs: 900,
      })));
    return { value: "expire-done", lines };
  }
  if (input.mode === "expire-reject") {
    const r = approvalEscalation({
      question: "Expire as reject?",
      chain: ["alice", "bob"],
      escalateAfterMs: 300,
      expiresAfterMs: 800,
      onExpire: "reject",
    });
    return { value: `expire-reject:${describe(r)}`, lines };
  }
  if (input.mode === "hostile") {
    const base = {
      question: "Q?", chain: ["alice", "bob"],
      escalateAfterMs: 1_000, expiresAfterMs: 5_000,
    };
    lines.push(attempt("empty-chain", () =>
      approvalEscalation({ ...base, chain: [] })));
    lines.push(attempt("duplicate-approver", () =>
      approvalEscalation({ ...base, chain: ["alice", "alice"] })));
    lines.push(attempt("secret-approver", () =>
      approvalEscalation({ ...base, chain: ["apiKey"] })));
    lines.push(attempt("bad-approver", () =>
      approvalEscalation({ ...base, chain: ["has space"] })));
    lines.push(attempt("empty-question", () =>
      approvalEscalation({ ...base, question: "" })));
    lines.push(attempt("zero-escalate", () =>
      approvalEscalation({ ...base, escalateAfterMs: 0 })));
    lines.push(attempt("negative-expire", () =>
      approvalEscalation({ ...base, expiresAfterMs: -5 })));
    lines.push(attempt("expire-before-escalate", () =>
      approvalEscalation({ ...base, escalateAfterMs: 5_000, expiresAfterMs: 5_000 })));
    lines.push(attempt("bad-onexpire", () =>
      approvalEscalation({ ...base, onExpire: "ignore" } as unknown as ApprovalEscalationSpec)));
    lines.push(attempt("secret-field", () =>
      approvalEscalation({ ...base, apiKey: "x" } as unknown as ApprovalEscalationSpec)));
    lines.push(attempt("unknown-field", () =>
      approvalEscalation({ ...base, urgency: "high" } as unknown as ApprovalEscalationSpec)));
    lines.push(attempt("too-many-chain", () =>
      approvalEscalation({
        ...base,
        chain: Array.from({ length: 17 }, (_, i) => `approver${i}`),
      })));
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    const base = {
      question: "Q?", chain: ["alice"],
      escalateAfterMs: 1_000, expiresAfterMs: 5_000,
    };
    lines.push(attempt("direct-garbage", () =>
      trap<ApprovalEscalationSpec, ApprovalEscalationResult>("approvalEscalation", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ApprovalEscalationSpec, ApprovalEscalationResult>("approvalEscalation", {
        ...base, password: "x",
      })));
    lines.push(attempt("direct-empty-chain", () =>
      trap<ApprovalEscalationSpec, ApprovalEscalationResult>("approvalEscalation", {
        ...base, chain: [],
      })));
    lines.push(attempt("direct-bad-interval", () =>
      trap<ApprovalEscalationSpec, ApprovalEscalationResult>("approvalEscalation", {
        ...base, expiresAfterMs: "soon",
      })));
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    const r = approvalEscalation({
      question: "Approve before the kill?",
      chain: ["alice", "bob"],
      escalateAfterMs: 60_000,
      expiresAfterMs: 120_000,
    });
    const slow = exec({
      cmd: "sh",
      args: ["-c", "sleep 8; printf slow-done"],
    });
    return { value: `kill:${describe(r)}:${slow.stdout}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
