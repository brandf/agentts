// agent-traps — host-owned agent trap types (PM sequence
// 2026-12-23b): tool-call, multi-agent handoff, eval harness,
// prompt/version pinning, structured-output validation,
// context compaction, agent sandbox exec. Each is a durable
// trap the HOST resolves (like saga/fanout/lifecycle): the
// adapter never sees it, so every adapter (mock included)
// behaves identically and the journal is the record. The
// author contracts live in agentts.ts; validation here is
// exact — a direct trap() call bypassing the wrapper gets
// the same named refusals, nothing runs/journals on a
// refusal. State lives under the state dir, namespace-scoped.
import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { HOLD, type TrapAnswer } from "./adapter";
import { atomicWriteFile } from "./corruption";
import { isSecretStateKey } from "./run-state";

/** What the host hands an agent-trap resolver. */
export interface AgentTrapHost {
  stateDir: string;
  namespace: string;
  journal(runId: string): any[];
  journalEvent(runId: string, event: any): void;
  takeGateAnswer(runId: string): { found: boolean; value?: unknown };
  /** Drive a child workflow (handoff): the host's run trap. */
  runChild(parentRunId: string, trapId: string, arg: any): TrapAnswer | typeof HOLD;
}

export const AGENT_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;
export const MAX_AGENT_TRAP_JSON_BYTES = 256 * 1024;

export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(v as Record<string, unknown>).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`)
    .join(",")}}`;
}
export function sha256Hex(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex");
}
/** First secret-named key path in a JSON value, or null. */
export function secretKeyPath(v: unknown, at = ""): string | null {
  if (v === null || typeof v !== "object") return null;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const hit = secretKeyPath(v[i], `${at}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (isSecretStateKey(k)) return at ? `${at}.${k}` : k;
    const hit = secretKeyPath(val, at ? `${at}.${k}` : k);
    if (hit) return hit;
  }
  return null;
}
export function unknownField(arg: any, allowed: string[]): string | null {
  for (const k of Object.keys(arg ?? {})) if (!allowed.includes(k)) return k;
  return null;
}
function sleepSync(ms: number): void {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// ------------------------------------------------------------- tool-call
// Operator-registered tools, per namespace:
// <stateDir>/tools/<namespace>.json {v:1, tools:{name:{cmd,args,createdAt}}}
export interface ToolRecord {
  name: string;
  cmd: string;
  args: string[];
  createdAt: string;
}
export class AgentTrapRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentTrapRefusal";
  }
}
function toolsPath(stateDir: string, namespace: string): string {
  return path.join(stateDir, "tools", `${namespace}.json`);
}
export function readTools(stateDir: string, namespace: string): Record<string, ToolRecord> {
  const p = toolsPath(stateDir, namespace);
  if (!fs.existsSync(p)) return {};
  let parsed: any;
  try {
    parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    throw new AgentTrapRefusal(
      `tool registry ${p} is corrupt (${e instanceof Error ? e.message : String(e)}) — refusing to operate until it is repaired by hand; nothing run`,
    );
  }
  if (!parsed || parsed.v !== 1 || typeof parsed.tools !== "object" || parsed.tools === null || Array.isArray(parsed.tools)) {
    throw new AgentTrapRefusal(
      `tool registry ${p} is malformed (expected {v:1, tools:{...}}) — refusing to operate until it is repaired by hand; nothing run`,
    );
  }
  const out: Record<string, ToolRecord> = {};
  for (const [name, rec] of Object.entries<any>(parsed.tools)) {
    if (!AGENT_NAME_RE.test(name) || !rec || typeof rec.cmd !== "string" || !rec.cmd ||
        !Array.isArray(rec.args) || rec.args.some((a: unknown) => typeof a !== "string")) {
      throw new AgentTrapRefusal(
        `tool registry ${p} is malformed (tool "${name}" is not {cmd, args[]}) — refusing to operate until it is repaired by hand; nothing run`,
      );
    }
    out[name] = { name, cmd: rec.cmd, args: rec.args, createdAt: typeof rec.createdAt === "string" ? rec.createdAt : "" };
  }
  return out;
}
function writeTools(stateDir: string, namespace: string, tools: Record<string, ToolRecord>): void {
  fs.mkdirSync(path.dirname(toolsPath(stateDir, namespace)), { recursive: true });
  atomicWriteFile(toolsPath(stateDir, namespace), JSON.stringify({ v: 1, tools }, null, 1) + "\n");
}
export function addTool(stateDir: string, namespace: string, name: string, cmd: string, args: string[]): ToolRecord {
  if (!AGENT_NAME_RE.test(name) || name.length > 64) {
    throw new AgentTrapRefusal(`tool refused: name ${JSON.stringify(name)} is invalid — a tool name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing written`);
  }
  if (!cmd || cmd.length > 512 || /[\u0000-\u001f\u007f]/.test(cmd)) {
    throw new AgentTrapRefusal(`tool refused: --cmd must be a non-empty command of at most 512 chars without control characters; nothing written`);
  }
  if (args.length > 64 || args.some((a) => a.length > 1024 || /[\u0000]/.test(a))) {
    throw new AgentTrapRefusal(`tool refused: at most 64 --arg values of at most 1024 chars each; nothing written`);
  }
  const tools = readTools(stateDir, namespace);
  if (tools[name]) {
    throw new AgentTrapRefusal(`tool refused: tool "${name}" already exists in namespace "${namespace}" — remove it first: agentts tool remove ${name}; nothing written`);
  }
  if (Object.keys(tools).length >= 256) {
    throw new AgentTrapRefusal(`tool refused: namespace "${namespace}" already holds 256 tools (the cap); nothing written`);
  }
  const rec: ToolRecord = { name, cmd, args, createdAt: new Date().toISOString() };
  tools[name] = rec;
  writeTools(stateDir, namespace, tools);
  return rec;
}
export function removeTool(stateDir: string, namespace: string, name: string): ToolRecord {
  const tools = readTools(stateDir, namespace);
  const rec = tools[name];
  if (!rec) {
    throw new AgentTrapRefusal(`tool refused: no tool ${JSON.stringify(name)} in namespace "${namespace}"; nothing written`);
  }
  delete tools[name];
  writeTools(stateDir, namespace, tools);
  return rec;
}

/** One toolCall trap (slice 1) — see agentts.ts toolCall(). */
export function resolveToolCallTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "ToolCallRefusal", message } });
  const bad = unknownField(arg, ["tool", "input", "retry", "cache", "timeoutMs"]);
  if (bad) return refuse(`toolCall trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are tool, input, retry, cache, timeoutMs; nothing run`);
  const tool = arg?.tool;
  if (typeof tool !== "string" || tool.length > 64 || !AGENT_NAME_RE.test(tool)) {
    return refuse(`toolCall trap ${trapId} for run ${runId} carries tool ${JSON.stringify(tool) ?? String(tool)} — a tool name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing run`);
  }
  const input = arg.input === undefined ? null : arg.input;
  const inputJson = canonicalJson(input);
  if (Buffer.byteLength(inputJson, "utf8") > MAX_AGENT_TRAP_JSON_BYTES) {
    return refuse(`toolCall "${tool}" trap ${trapId} input is ${Buffer.byteLength(inputJson, "utf8")} bytes — the cap is ${MAX_AGENT_TRAP_JSON_BYTES}; nothing run`);
  }
  const secret = secretKeyPath(input);
  if (secret) {
    return refuse(`toolCall "${tool}" trap ${trapId} input carries secret-named key "${secret}" — secrets never cross a tool-call trap (they would journal); nothing run`);
  }
  let maxAttempts = 1;
  let backoffMs = 0;
  if (arg.retry !== undefined) {
    const r = arg.retry;
    if (!r || typeof r !== "object" || Array.isArray(r) || unknownField(r, ["maxAttempts", "backoffMs"]) ||
        !Number.isInteger(r.maxAttempts) || r.maxAttempts < 1 || r.maxAttempts > 5 ||
        (r.backoffMs !== undefined && (!Number.isInteger(r.backoffMs) || r.backoffMs < 0 || r.backoffMs > 60_000))) {
      return refuse(`toolCall "${tool}" trap ${trapId} carries retry ${JSON.stringify(r)} — retry is {maxAttempts: integer 1-5, backoffMs?: integer 0-60000}; nothing run`);
    }
    maxAttempts = r.maxAttempts;
    backoffMs = r.backoffMs ?? 0;
  }
  if (arg.cache !== undefined && typeof arg.cache !== "boolean") {
    return refuse(`toolCall "${tool}" trap ${trapId} carries cache ${JSON.stringify(arg.cache)} — cache must be a boolean; nothing run`);
  }
  const timeoutMs = arg.timeoutMs === undefined ? 60_000 : arg.timeoutMs;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) {
    return refuse(`toolCall "${tool}" trap ${trapId} carries timeoutMs ${JSON.stringify(arg.timeoutMs)} — timeoutMs must be an integer in [1, 600000]; nothing run`);
  }
  let record: ToolRecord | undefined;
  try {
    record = readTools(host.stateDir, host.namespace)[tool];
  } catch (e) {
    return refuse(e instanceof Error ? e.message : String(e));
  }
  if (!record) {
    return refuse(`toolCall trap ${trapId} for run ${runId} names tool "${tool}", which is not registered in namespace "${host.namespace}" — register it first: agentts tool add ${tool} --cmd CMD; nothing run`);
  }
  const cacheKey = sha256Hex(canonicalJson({
    namespace: host.namespace, tool, cmd: record.cmd, args: record.args, input,
  }));
  const cachePath = path.join(host.stateDir, "tool-cache", host.namespace, `${cacheKey}.json`);
  if (arg.cache === true && fs.existsSync(cachePath)) {
    try {
      const hit = JSON.parse(fs.readFileSync(cachePath, "utf8"));
      if (hit && hit.tool === tool && "output" in hit) {
        host.journalEvent(runId, {
          event: "tool-call-done", runId, trapId, tool, attempts: 0, cacheHit: true, cacheKey,
        });
        return { value: { tool, output: hit.output, attempts: 0, cacheHit: true }, cacheHit: true, cacheKey };
      }
      throw new Error("malformed cache entry");
    } catch {
      host.journalEvent(runId, {
        event: "tool-call-cache-corrupt", runId, trapId, tool, cacheKey,
        detail: "cache entry unreadable/malformed — treated as a miss, tool runs",
      });
    }
  }
  let lastFailure = "";
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (attempt > 1 && backoffMs > 0) sleepSync(backoffMs);
    const started = Date.now();
    const r = spawnSync(record.cmd, record.args, {
      input: inputJson, encoding: "utf8", timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", AGENTTS_TOOL: tool, AGENTTS_NAMESPACE: host.namespace },
    });
    const wallMs = Date.now() - started;
    let output: unknown;
    let failure: string | null = null;
    if (r.error) {
      failure = (r.error as NodeJS.ErrnoException).code === "ETIMEDOUT"
        ? `timed out after ${timeoutMs}ms`
        : `spawn failed: ${r.error.message}`;
    } else if (r.status !== 0) {
      failure = `exit ${r.status}${r.signal ? ` signal ${r.signal}` : ""}${r.stderr ? `: ${String(r.stderr).slice(0, 300)}` : ""}`;
    } else {
      const stdout = String(r.stdout ?? "").trim();
      if (!stdout) output = null;
      else {
        try { output = JSON.parse(stdout); }
        catch { failure = `stdout is not JSON: ${stdout.slice(0, 200)}`; }
      }
    }
    host.journalEvent(runId, {
      event: "tool-call-attempt", runId, trapId, tool, attempt, maxAttempts, wallMs,
      ...(failure ? { failure } : { exitCode: 0 }),
    });
    if (failure === null) {
      if (arg.cache === true) {
        fs.mkdirSync(path.dirname(cachePath), { recursive: true });
        atomicWriteFile(cachePath, JSON.stringify({ tool, cacheKey, output, cachedAt: new Date().toISOString() }) + "\n");
      }
      host.journalEvent(runId, {
        event: "tool-call-done", runId, trapId, tool, attempts: attempt, cacheHit: false,
        ...(arg.cache === true ? { cacheKey } : {}),
      });
      return { value: { tool, output, attempts: attempt, cacheHit: false } };
    }
    lastFailure = failure;
  }
  host.journalEvent(runId, {
    event: "tool-call-failed", runId, trapId, tool, attempts: maxAttempts, failure: lastFailure,
  });
  return {
    throw: {
      name: "ToolCallFailed",
      message: `toolCall "${tool}" trap ${trapId} for run ${runId} failed after ${maxAttempts} attempt(s): ${lastFailure}`,
    },
  };
}

// --------------------------------------------------------------- handoff
/** One handoff trap (slice 2) — see agentts.ts handoff(). The
 * child drive is the host's run trap (same childRunId =
 * <trapId>/child, same gate-hold/namespace inheritance); this
 * layer validates the packet, journals begin/return/failed
 * exactly once per trap, and wraps the return channel. */
export function resolveHandoffTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer | typeof HOLD {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "HandoffRefusal", message } });
  const bad = unknownField(arg, ["to", "agent", "context", "returnChannel"]);
  if (bad) return refuse(`handoff trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are to, agent, context, returnChannel; nothing started`);
  const to = arg?.to;
  if (typeof to !== "string" || !to || to.length > 512) {
    return refuse(`handoff trap ${trapId} for run ${runId} carries to ${JSON.stringify(to) ?? String(to)} — to must be a child workflow path string (a literal at the call site); nothing started`);
  }
  if (arg.agent !== undefined && (typeof arg.agent !== "string" || arg.agent.length > 64 || !AGENT_NAME_RE.test(arg.agent))) {
    return refuse(`handoff trap ${trapId} carries agent ${JSON.stringify(arg.agent)} — an agent name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing started`);
  }
  if (arg.returnChannel !== undefined && arg.returnChannel !== "result") {
    return refuse(`handoff trap ${trapId} carries returnChannel ${JSON.stringify(arg.returnChannel)} — the only return channel is "result" (a detached handoff is run() with parentClosePolicy); nothing started`);
  }
  const context = arg.context;
  if (!context || typeof context !== "object" || Array.isArray(context)) {
    return refuse(`handoff trap ${trapId} carries context ${JSON.stringify(context) ?? String(context)} — context must be a JSON object packet; nothing started`);
  }
  const contextJson = canonicalJson(context);
  if (Buffer.byteLength(contextJson, "utf8") > MAX_AGENT_TRAP_JSON_BYTES) {
    return refuse(`handoff trap ${trapId} context is ${Buffer.byteLength(contextJson, "utf8")} bytes — the cap is ${MAX_AGENT_TRAP_JSON_BYTES}; nothing started`);
  }
  const secret = secretKeyPath(context);
  if (secret) {
    return refuse(`handoff trap ${trapId} context carries secret-named key "${secret}" — secrets never cross a handoff packet; nothing started`);
  }
  const contextHash = sha256Hex(contextJson);
  const childRunId = `${trapId}/child`;
  const journal = host.journal(runId);
  if (!journal.some((e) => e.event === "handoff-begin" && e.trapId === trapId)) {
    host.journalEvent(runId, {
      event: "handoff-begin", runId, trapId, to, childRunId, contextHash,
      ...(arg.agent ? { agent: arg.agent } : {}),
      returnChannel: "result",
    });
  }
  const packet = {
    handoffId: trapId, fromRunId: runId,
    ...(arg.agent ? { agent: arg.agent } : {}),
    context,
  };
  let answer: TrapAnswer | typeof HOLD;
  try {
    answer = host.runChild(runId, trapId, { workflow: to, input: packet });
  } catch (e) {
    // A missing child file / unfrozen parent surfaces from the
    // run trap as a plain Error; at the handoff call site it
    // is a catchable named refusal, nothing started.
    const message = e instanceof Error ? e.message : String(e);
    if (!host.journal(runId).some((ev) => ev.event === "handoff-failed" && ev.trapId === trapId)) {
      host.journalEvent(runId, { event: "handoff-failed", runId, trapId, to, childRunId, detail: message.slice(0, 500) });
    }
    return refuse(`handoff to ${JSON.stringify(to)} trap ${trapId} for run ${runId} could not start: ${message}`);
  }
  if (answer === HOLD) return HOLD;
  if ("throw" in answer) {
    const t = answer.throw as { name?: string; message?: string };
    if (!host.journal(runId).some((e) => e.event === "handoff-failed" && e.trapId === trapId)) {
      host.journalEvent(runId, {
        event: "handoff-failed", runId, trapId, to, childRunId,
        detail: String(t?.message ?? answer.throw).slice(0, 500),
      });
    }
    return {
      throw: {
        name: "HandoffFailed",
        message: `handoff to ${JSON.stringify(to)}${arg.agent ? ` (agent "${arg.agent}")` : ""} trap ${trapId} for run ${runId}: child ${childRunId} failed: ${String(t?.message ?? answer.throw)}`,
      },
    };
  }
  const result = answer.value;
  if (!host.journal(runId).some((e) => e.event === "handoff-return" && e.trapId === trapId)) {
    host.journalEvent(runId, {
      event: "handoff-return", runId, trapId, to, childRunId, contextHash,
      resultHash: sha256Hex(canonicalJson(result ?? null)),
      ...(arg.agent ? { agent: arg.agent } : {}),
    });
  }
  return {
    value: {
      to, childRunId, contextHash, result: result ?? null, returned: true,
      ...(arg.agent ? { agent: arg.agent } : {}),
    },
  };
}
