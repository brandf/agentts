/**
 * Workflow-from-chat (backlog slice 7, Dec 22, 2026): a structured
 * chat instruction compiles — deterministically, no LLM anywhere in
 * this path — to a durable AgentTS workflow source. The chat layer
 * (or a human) supplies the STRUCTURED instruction; this module is
 * the template/compiler that turns it into code:
 *
 *   { "title": "nightly check",
 *     "steps": [
 *       { "kind": "exec", "cmd": "echo", "args": ["hi"] },
 *       { "kind": "decide", "question": "ship it?",
 *         "options": ["ship", "hold"] },
 *       { "kind": "gate", "question": "proceed?",
 *         "options": ["yes", "no"] },
 *       { "kind": "sleep", "ms": 1000 } ] }
 *
 * Step kinds are the safe trap subset: exec (cmd + args array, never
 * a shell string), decide, gate (a named-signal checkpoint that
 * always holds), sleep. There is deliberately no "code" / "job"
 * step: a chat instruction can never smuggle arbitrary TypeScript
 * or an uncontracted job spec into the compiled workflow. Every
 * instruction string reaches the source through JSON.stringify, so
 * quotes, backticks, `${...}`, and comment terminators in a title
 * or question are data, never syntax (the hostile case).
 *
 * Content addressing: the workflow's identity is
 * sha256(canonical({compiler, instruction})) over the NORMALIZED
 * instruction (defaults filled, keys sorted), so the same
 * instruction always compiles to the same hash in any process, and
 * a changed step is a different workflow. Host.fromChat materializes
 * the source under <stateDir>/chat-workflows/<hash>.ts (+ manifest)
 * and submits it through the ordinary submit path (freeze +
 * first-run gate + extraction), so a chat-born run is an ordinary
 * durable run: it suspends, resumes cross-process, journals, forks,
 * and replays like any other.
 *
 * Gated first run: the gated variant opens with a named-signal gate
 * (`chat-approve`, options approve/reject) summarizing every step —
 * a signal gate always holds, on every adapter, `--gates auto`
 * included — so no step executes before a human approves the exact
 * compiled workflow. Approving records an approval for the hash
 * (Host.signalRun); later submissions of the same instruction
 * compile the approved variant (no opening gate). Rejecting fails
 * the run named with no step executed and records nothing, so the
 * next submission is gated again.
 */
import { createHash } from "node:crypto";

/** Bump when the template changes: the hash covers it, so a new
 * template is a new workflow identity (and a fresh first-run gate),
 * never a silent change to an approved workflow. */
export const CHAT_WORKFLOW_COMPILER = "chat-workflow-v1";

/** The named signal the gated first run suspends on. */
export const CHAT_APPROVE_SIGNAL = "chat-approve";

export type ChatStep =
  | { kind: "exec"; cmd: string; args: string[]; cwd?: string }
  | { kind: "decide"; question: string; options: string[] }
  | { kind: "gate"; question: string; options: string[] }
  | { kind: "sleep"; ms: number };

export interface ChatInstruction {
  title: string;
  steps: ChatStep[];
}

/** A refused chat instruction: named, nothing compiled or enqueued.
 * Host.fromChat rethrows these as HostRefusalError; the pure
 * compiler throws this so it stays host-free. */
export class ChatWorkflowRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChatWorkflowRefusal";
  }
}

function refuse(detail: string): never {
  throw new ChatWorkflowRefusal(`from-chat refused: ${detail} — nothing compiled, nothing enqueued`);
}

const MAX_TITLE = 200;
const MAX_STEPS = 50;
const MAX_OPTIONS = 16;
const MAX_ARGS = 64;
const MAX_STRING = 4096;
const MAX_SLEEP_MS = 7 * 24 * 60 * 60 * 1000;

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function exactKeys(obj: Record<string, unknown>, allowed: string[], what: string): void {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) {
      refuse(`${what} has unknown field ${JSON.stringify(k)} (allowed: ${allowed.join(", ")})`);
    }
  }
}

function cleanString(v: unknown, what: string, max = MAX_STRING): string {
  if (typeof v !== "string" || !v.trim()) {
    refuse(`${what} must be a non-empty string (got ${JSON.stringify(v) ?? String(v)})`);
  }
  const s = v as string;
  if (s.length > max) refuse(`${what} is ${s.length} chars (max ${max})`);
  if (s.includes("\0")) refuse(`${what} contains a NUL byte`);
  return s;
}

function options(v: unknown, what: string): string[] {
  if (!Array.isArray(v) || v.length < 2 || v.length > MAX_OPTIONS) {
    refuse(`${what} must be an array of 2..${MAX_OPTIONS} options`);
  }
  const out = (v as unknown[]).map((o, i) => cleanString(o, `${what}[${i}]`, 200));
  if (new Set(out).size !== out.length) refuse(`${what} has duplicate options ${JSON.stringify(out)}`);
  return out;
}

function step(raw: unknown, i: number): ChatStep {
  const what = `steps[${i}]`;
  if (!isRecord(raw)) refuse(`${what} must be an object {"kind": ...}`);
  switch (raw.kind) {
    case "exec": {
      exactKeys(raw, ["kind", "cmd", "args", "cwd"], what);
      const cmd = cleanString(raw.cmd, `${what}.cmd`, 512);
      // cmd is spawned directly (no shell): whitespace or control
      // chars mean the author wrote a shell line — refuse named
      // rather than guess at splitting it.
      if (/[\s\u0000-\u001f\u007f]/.test(cmd)) {
        refuse(`${what}.cmd ${JSON.stringify(cmd)} contains whitespace/control characters — exec is cmd + args array, never a shell string`);
      }
      let args: string[] = [];
      if (raw.args !== undefined) {
        if (!Array.isArray(raw.args) || raw.args.length > MAX_ARGS) {
          refuse(`${what}.args must be an array of at most ${MAX_ARGS} strings`);
        }
        args = (raw.args as unknown[]).map((a, j) => {
          if (typeof a !== "string" || a.length > MAX_STRING || a.includes("\0")) {
            refuse(`${what}.args[${j}] must be a string of at most ${MAX_STRING} chars with no NUL byte`);
          }
          return a as string;
        });
      }
      const cwd = raw.cwd === undefined ? undefined : cleanString(raw.cwd, `${what}.cwd`, 1024);
      return { kind: "exec", cmd, args, ...(cwd !== undefined ? { cwd } : {}) };
    }
    case "decide": {
      exactKeys(raw, ["kind", "question", "options"], what);
      return {
        kind: "decide",
        question: cleanString(raw.question, `${what}.question`),
        options: options(raw.options, `${what}.options`),
      };
    }
    case "gate": {
      exactKeys(raw, ["kind", "question", "options"], what);
      return {
        kind: "gate",
        question: cleanString(raw.question, `${what}.question`),
        options: raw.options === undefined ? ["approve", "reject"] : options(raw.options, `${what}.options`),
      };
    }
    case "sleep": {
      exactKeys(raw, ["kind", "ms"], what);
      if (typeof raw.ms !== "number" || !Number.isInteger(raw.ms) || raw.ms < 0 || raw.ms > MAX_SLEEP_MS) {
        refuse(`${what}.ms must be an integer 0..${MAX_SLEEP_MS} (got ${JSON.stringify(raw.ms)})`);
      }
      return { kind: "sleep", ms: raw.ms };
    }
    default:
      return refuse(
        `${what}.kind ${JSON.stringify(raw.kind)} is not a chat step kind (exec | decide | gate | sleep) — arbitrary code/job steps are never compiled from chat`,
      );
  }
}

/** Validate + normalize a structured chat instruction. Throws
 * ChatWorkflowRefusal named on any defect; the normalized form
 * (defaults filled) is what the content hash covers. */
export function validateChatInstruction(raw: unknown): ChatInstruction {
  if (!isRecord(raw)) {
    refuse(`instruction must be a JSON object {"title","steps"} (got ${JSON.stringify(raw) ?? String(raw)})`);
  }
  exactKeys(raw, ["title", "steps"], "instruction");
  const title = cleanString(raw.title, "title", MAX_TITLE).trim();
  if (!Array.isArray(raw.steps) || raw.steps.length < 1 || raw.steps.length > MAX_STEPS) {
    refuse(`steps must be an array of 1..${MAX_STEPS} steps`);
  }
  return { title, steps: (raw.steps as unknown[]).map((s, i) => step(s, i)) };
}

/** Canonical JSON: object keys sorted recursively, so key order in
 * the chat message never changes the workflow identity. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(v as Record<string, unknown>).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`)
    .join(",")}}`;
}

/** The content address of a normalized instruction. */
export function chatWorkflowHash(instruction: ChatInstruction): string {
  return createHash("sha256")
    .update(canonicalJson({ compiler: CHAT_WORKFLOW_COMPILER, instruction }))
    .digest("hex");
}

function describeStep(s: ChatStep): string {
  switch (s.kind) {
    case "exec":
      return `exec ${[s.cmd, ...s.args].join(" ")}${s.cwd ? ` (cwd ${s.cwd})` : ""}`;
    case "decide":
      return `decide ${JSON.stringify(s.question)} [${s.options.join("/")}]`;
    case "gate":
      return `gate ${JSON.stringify(s.question)} [${s.options.join("/")}]`;
    case "sleep":
      return `sleep ${s.ms}ms`;
  }
}

/** The approval question: the human approves the exact steps, named
 * in the gate itself (capped so a 50-step instruction stays a
 * readable checkpoint; the full source is the content-addressed
 * file the question names). */
export function chatApprovalQuestion(instruction: ChatInstruction, hash: string): string {
  const list = instruction.steps.map((s, i) => `${i + 1}. ${describeStep(s)}`).join("; ");
  const capped = list.length > 900 ? `${list.slice(0, 900)}…` : list;
  return (
    `Approve first run of chat-born workflow ${JSON.stringify(instruction.title)} ` +
    `(hash ${hash.slice(0, 12)}, source chat-workflows/${hash}.ts)? Steps: ${capped}`
  );
}

/**
 * Compile a normalized instruction to workflow source. Deterministic:
 * same instruction + importPath + gated flag => byte-identical
 * source. Steps are unrolled with literal trap specs (each trap
 * site distinct and auditable in the frozen copy); every
 * instruction string is emitted via JSON.stringify.
 */
export function compileChatWorkflow(
  instruction: ChatInstruction,
  opts: { importPath: string; gated: boolean },
): string {
  const hash = chatWorkflowHash(instruction);
  const used = new Set<string>(opts.gated ? ["gate"] : []);
  for (const s of instruction.steps) used.add(s.kind);
  const imports = ["decide", "exec", "gate", "sleep"].filter((n) => used.has(n)).join(", ");
  const lines: string[] = [
    `// Chat-born workflow (workflow-from-chat, ${CHAT_WORKFLOW_COMPILER}):`,
    `// compiled deterministically from a structured chat instruction —`,
    `// no LLM in the compile path. Content hash ${hash}.`,
    opts.gated
      ? `// GATED FIRST RUN: suspends at the ${CHAT_APPROVE_SIGNAL} signal gate`
      : `// APPROVED VARIANT: this hash's first run was approved, so the`,
    opts.gated
      ? `// before any step executes; approve/reject decides the run.`
      : `// opening ${CHAT_APPROVE_SIGNAL} gate is omitted.`,
    `import { ${imports} } from ${JSON.stringify(opts.importPath)};`,
    ``,
    `export interface ChatDecision {`,
    `  choice: string;`,
    `  confidence: number;`,
    `}`,
    ``,
    `export interface ChatStepResult {`,
    `  index: number;`,
    `  kind: string;`,
    `  stdout?: string;`,
    `  stderr?: string;`,
    `  exitCode?: number;`,
    `  choice?: string;`,
    `  confidence?: number;`,
    `  answer?: string;`,
    `  sleptMs?: number;`,
    `}`,
    ``,
    `export interface ChatWorkflowResult {`,
    `  title: string;`,
    `  hash: string;`,
    `  gatedFirstRun: boolean;`,
    `  steps: ChatStepResult[];`,
    `}`,
    ``,
    `export default function run(): ChatWorkflowResult {`,
    `  const steps: ChatStepResult[] = [];`,
  ];
  if (opts.gated) {
    lines.push(
      `  const approval = gate({`,
      `    signal: ${JSON.stringify(CHAT_APPROVE_SIGNAL)},`,
      `    question: ${JSON.stringify(chatApprovalQuestion(instruction, hash))},`,
      `    options: ["approve", "reject"],`,
      `  });`,
      `  if (approval.answer !== "approve") {`,
      `    throw new Error(${JSON.stringify(
        `chat-born workflow ${hash.slice(0, 12)} first run rejected at the ${CHAT_APPROVE_SIGNAL} gate — no step executed`,
      )});`,
      `  }`,
    );
  }
  instruction.steps.forEach((s, i) => {
    const v = `step${i}`;
    switch (s.kind) {
      case "exec": {
        const spec = { cmd: s.cmd, args: s.args, ...(s.cwd !== undefined ? { cwd: s.cwd } : {}) };
        lines.push(
          `  const ${v} = exec(${JSON.stringify(spec)});`,
          `  steps.push({ index: ${i}, kind: "exec", stdout: ${v}.stdout, stderr: ${v}.stderr ?? "", exitCode: ${v}.exitCode });`,
        );
        break;
      }
      case "decide":
        lines.push(
          `  const ${v} = decide<ChatDecision>(${JSON.stringify({ question: s.question, options: s.options })});`,
          `  steps.push({ index: ${i}, kind: "decide", choice: ${v}.choice, confidence: ${v}.confidence });`,
        );
        break;
      case "gate":
        // A chat checkpoint is a named-signal gate: it always holds
        // (no adapter auto-answers it), answered via signal/inbox.
        lines.push(
          `  const ${v} = gate(${JSON.stringify({
            signal: `chat-gate-${i}`,
            question: s.question,
            options: s.options,
          })});`,
          `  steps.push({ index: ${i}, kind: "gate", answer: ${v}.answer });`,
        );
        break;
      case "sleep":
        lines.push(
          `  const ${v} = sleep(${JSON.stringify({ ms: s.ms })});`,
          `  steps.push({ index: ${i}, kind: "sleep", sleptMs: ${v}.sleptMs });`,
        );
        break;
    }
  });
  lines.push(
    `  return { title: ${JSON.stringify(instruction.title)}, hash: ${JSON.stringify(hash)}, gatedFirstRun: ${opts.gated}, steps };`,
    `}`,
    ``,
  );
  return lines.join("\n");
}
