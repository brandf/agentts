// agent-traps — host-owned agent trap types (PM sequence
// 2026-12-23b): tool-call, multi-agent handoff, eval harness,
// prompt/version pinning, structured-output validation,
// context compaction, agent sandbox exec, model-call,
// guardrail, grounded-answer, approval-escalation,
// trace-span, feedback, agent-plan, retrieval, memory-recall,
// budget-alert, checkpoint, delegation, observation,
// retry-policy, circuit-breaker, fallback-chain,
// consensus-vote, reflection, file-watch, dependency-wait,
// lineage,
// lease,
// barrier,
// priority-queue,
// sampling,
// diff,
// assertion,
// routing,
// deduplication,
// batching,
// aggregation,
// ranking,
// join,
// window-counter,
// semaphore,
// cache,
// pagination. Each is a durable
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
import {
  ARTIFACT_NAME_RE,
  MAX_ARTIFACT_NAME_CHARS,
  readArtifact,
} from "./artifacts";
import { atomicWriteFile } from "./corruption";
import { isSecretStateKey } from "./run-state";
import { SchemaValidator } from "./validate";

/** What the host hands an agent-trap resolver. */
export interface AgentTrapHost {
  stateDir: string;
  namespace: string;
  journal(runId: string): any[];
  journalEvent(runId: string, event: any): void;
  takeGateAnswer(runId: string): { found: boolean; value?: unknown };
  /** Drive a child workflow (handoff): the host's run trap. */
  runChild(parentRunId: string, trapId: string, arg: any): TrapAnswer | typeof HOLD;
  /** Current state of another run in this namespace
   * (dependency-wait): queued/running/held/done/failed/
   * cancelled, or null when no such run is visible here
   * (unknown and another namespace's run alike). */
  dependencyRunState(runId: string): string | null;
  /** The run's host clock (window-counter): virtual
   * mode jumps on sleep/cron, real mode starts at
   * wall time and sleep actually waits. */
  nowMs(runId: string): number;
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

// ------------------------------------------------------------ eval harness
const EVAL_CHECK_KINDS = ["contains", "notContains", "regex", "equals", "minLength", "jsonField"];
/** One evalHarness trap (slice 3) — see agentts.ts. Below
 * threshold parks (HOLD) with eval-parked journaled; the
 * operator answer arrives over the gate channel
 * (override/fail), validated in Host.deliverGate. */
export function resolveEvalTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer | typeof HOLD {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "EvalRefusal", message } });
  const bad = unknownField(arg, ["name", "output", "rubric", "threshold", "onFail"]);
  if (bad) return refuse(`evalHarness trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are name, output, rubric, threshold, onFail; nothing scored`);
  const name = arg?.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`evalHarness trap ${trapId} carries name ${JSON.stringify(name) ?? String(name)} — an eval name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing scored`);
  }
  if (typeof arg.threshold !== "number" || !Number.isFinite(arg.threshold) || arg.threshold < 0 || arg.threshold > 1) {
    return refuse(`eval "${name}" trap ${trapId} carries threshold ${JSON.stringify(arg.threshold)} — threshold must be a number in [0, 1]; nothing scored`);
  }
  if (arg.onFail !== undefined && arg.onFail !== "park" && arg.onFail !== "throw") {
    return refuse(`eval "${name}" trap ${trapId} carries onFail ${JSON.stringify(arg.onFail)} — onFail must be "park" or "throw"; nothing scored`);
  }
  if (!Array.isArray(arg.rubric) || arg.rubric.length === 0 || arg.rubric.length > 32) {
    return refuse(`eval "${name}" trap ${trapId} rubric must be an array of 1-32 criteria; nothing scored`);
  }
  const output = arg.output === undefined ? null : arg.output;
  const outputJson = canonicalJson(output);
  if (Buffer.byteLength(outputJson, "utf8") > MAX_AGENT_TRAP_JSON_BYTES) {
    return refuse(`eval "${name}" trap ${trapId} output is ${Buffer.byteLength(outputJson, "utf8")} bytes — the cap is ${MAX_AGENT_TRAP_JSON_BYTES}; nothing scored`);
  }
  const secret = secretKeyPath(output);
  if (secret) {
    return refuse(`eval "${name}" trap ${trapId} output carries secret-named key "${secret}" — secrets never cross an eval trap; nothing scored`);
  }
  const text = typeof output === "string" ? output : outputJson;
  const seen = new Set<string>();
  const scores: { criterion: string; score: number; weight: number; detail: string }[] = [];
  for (const entry of arg.rubric) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
        unknownField(entry, ["criterion", "weight", "check"]) ||
        typeof entry.criterion !== "string" || !entry.criterion || entry.criterion.length > 128) {
      return refuse(`eval "${name}" trap ${trapId} rubric entry ${JSON.stringify(entry)} is malformed — each entry is {criterion: string, weight?, check}; nothing scored`);
    }
    if (seen.has(entry.criterion)) {
      return refuse(`eval "${name}" trap ${trapId} repeats criterion "${entry.criterion}" — criteria are unique; nothing scored`);
    }
    seen.add(entry.criterion);
    const weight = entry.weight === undefined ? 1 : entry.weight;
    if (typeof weight !== "number" || !Number.isFinite(weight) || weight <= 0 || weight > 1000) {
      return refuse(`eval "${name}" criterion "${entry.criterion}" carries weight ${JSON.stringify(entry.weight)} — weight must be a number in (0, 1000]; nothing scored`);
    }
    const check = entry.check;
    if (!check || typeof check !== "object" || Array.isArray(check) ||
        unknownField(check, ["kind", "value", "pattern", "field", "min"]) ||
        !EVAL_CHECK_KINDS.includes(check.kind)) {
      return refuse(`eval "${name}" criterion "${entry.criterion}" carries check ${JSON.stringify(check)} — kind must be one of ${EVAL_CHECK_KINDS.join("|")}; nothing scored`);
    }
    let score = 0;
    let detail = "";
    if (check.kind === "contains" || check.kind === "notContains" || check.kind === "equals") {
      if (typeof check.value !== "string") {
        return refuse(`eval "${name}" criterion "${entry.criterion}" ${check.kind} check needs a string value; nothing scored`);
      }
      const hit = check.kind === "contains" ? text.includes(check.value)
        : check.kind === "notContains" ? !text.includes(check.value)
        : text === check.value;
      score = hit ? 1 : 0;
      detail = hit ? `${check.kind} satisfied` : `${check.kind} ${JSON.stringify(check.value.slice(0, 80))} not satisfied`;
    } else if (check.kind === "regex") {
      if (typeof check.pattern !== "string" || check.pattern.length > 512) {
        return refuse(`eval "${name}" criterion "${entry.criterion}" regex check needs a pattern string of at most 512 chars; nothing scored`);
      }
      let re: RegExp;
      try { re = new RegExp(check.pattern); }
      catch (e) {
        return refuse(`eval "${name}" criterion "${entry.criterion}" regex ${JSON.stringify(check.pattern)} is invalid (${e instanceof Error ? e.message : String(e)}); nothing scored`);
      }
      score = re.test(text) ? 1 : 0;
      detail = score ? "regex matched" : `regex ${JSON.stringify(check.pattern.slice(0, 80))} did not match`;
    } else if (check.kind === "minLength") {
      if (!Number.isInteger(check.min) || check.min < 0 || check.min > 1_000_000) {
        return refuse(`eval "${name}" criterion "${entry.criterion}" minLength check needs integer min in [0, 1000000]; nothing scored`);
      }
      score = text.length >= check.min ? 1 : 0;
      detail = `length ${text.length} ${score ? ">=" : "<"} ${check.min}`;
    } else {
      // jsonField
      if (typeof check.field !== "string" || !/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/.test(check.field)) {
        return refuse(`eval "${name}" criterion "${entry.criterion}" jsonField check needs a dot-path field; nothing scored`);
      }
      let cur: any = output;
      for (const part of check.field.split(".")) {
        cur = cur !== null && typeof cur === "object" ? cur[part] : undefined;
      }
      const present = cur !== undefined;
      const hit = check.value === undefined ? present : present && canonicalJson(cur) === canonicalJson(check.value);
      score = hit ? 1 : 0;
      detail = hit ? `field ${check.field} satisfied` : `field ${check.field} ${present ? "mismatched" : "missing"}`;
    }
    scores.push({ criterion: entry.criterion, score, weight, detail });
  }
  const totalWeight = scores.reduce((a, s) => a + s.weight, 0);
  const score = Math.round((scores.reduce((a, s) => a + s.score * s.weight, 0) / totalWeight) * 1e6) / 1e6;
  const threshold = arg.threshold;
  const passed = score >= threshold;
  const outputHash = sha256Hex(outputJson);
  const result = (overridden: boolean) => ({
    value: { name, score, threshold, passed, overridden, scores },
  });
  if (passed) {
    if (!host.journal(runId).some((e) => e.event === "eval-scored" && e.trapId === trapId)) {
      host.journalEvent(runId, { event: "eval-scored", runId, trapId, name, score, threshold, passed: true, scores, outputHash });
    }
    return result(false);
  }
  // Below threshold: an operator answer may already be queued
  // (park -> deliver -> re-dispatch), or journaled settled.
  const journal = host.journal(runId);
  if (journal.some((e) => e.event === "eval-overridden" && e.trapId === trapId)) {
    return result(true);
  }
  const delivered = host.takeGateAnswer(runId);
  const answer = delivered.found
    ? (typeof delivered.value === "string" ? delivered.value
      : (delivered.value as any)?.answer)
    : undefined;
  if (answer === "override") {
    host.journalEvent(runId, { event: "eval-overridden", runId, trapId, name, score, threshold, scores, outputHash });
    return result(true);
  }
  if (answer === "fail" || arg.onFail === "throw") {
    if (!host.journal(runId).some((e) => e.event === "eval-failed" && e.trapId === trapId)) {
      host.journalEvent(runId, { event: "eval-failed", runId, trapId, name, score, threshold, scores, outputHash });
    }
    return {
      throw: {
        name: "EvalBelowThreshold",
        message: `eval "${name}" trap ${trapId} for run ${runId} scored ${score} below threshold ${threshold} — ${scores.map((s) => `${s.criterion}=${s.score}`).join(", ")}`,
      },
    };
  }
  if (delivered.found) {
    // An answer that is neither override nor fail: deliverGate
    // validates options, so this is a direct queue write —
    // refuse named rather than guess (answer consumed).
    return refuse(`eval "${name}" trap ${trapId} parked answer ${JSON.stringify(delivered.value)} is neither "override" nor "fail" — answer with: agentts inbox resume ${runId} '{"answer":"override"}'`);
  }
  if (!journal.some((e) => e.event === "eval-parked" && e.trapId === trapId)) {
    host.journalEvent(runId, {
      event: "eval-parked", runId, trapId, name, score, threshold, scores, outputHash,
      question: `Eval "${name}" scored ${score} below threshold ${threshold} (${scores.map((s) => `${s.criterion}=${s.score}`).join(", ")}) — override or fail?`,
      options: ["override", "fail"],
    });
  }
  return HOLD;
}

// -------------------------------------------------------- version pinning
export interface PinRegistry {
  prompt: { name: string; version: string; hash?: string };
  model: { name: string; version: string };
  updatedAt: string;
}
const PIN_NAME_RE = /^[A-Za-z][A-Za-z0-9._/-]*$/;
const PIN_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
function pinsPath(stateDir: string, namespace: string): string {
  return path.join(stateDir, "pins", `${namespace}.json`);
}
export function readPinRegistry(stateDir: string, namespace: string): PinRegistry | null {
  const p = pinsPath(stateDir, namespace);
  if (!fs.existsSync(p)) return null;
  let parsed: any;
  try {
    parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    throw new AgentTrapRefusal(
      `pin registry ${p} is corrupt (${e instanceof Error ? e.message : String(e)}) — refusing to operate until it is repaired by hand; nothing pinned`,
    );
  }
  const okSide = (x: any) => x && typeof x.name === "string" && typeof x.version === "string";
  if (!parsed || parsed.v !== 1 || !okSide(parsed.prompt) || !okSide(parsed.model) ||
      (parsed.prompt.hash !== undefined && typeof parsed.prompt.hash !== "string")) {
    throw new AgentTrapRefusal(
      `pin registry ${p} is malformed (expected {v:1, prompt:{name,version}, model:{name,version}}) — refusing to operate until it is repaired by hand; nothing pinned`,
    );
  }
  return {
    prompt: { name: parsed.prompt.name, version: parsed.prompt.version,
      ...(parsed.prompt.hash ? { hash: parsed.prompt.hash } : {}) },
    model: { name: parsed.model.name, version: parsed.model.version },
    updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
  };
}
export function setPinRegistry(
  stateDir: string, namespace: string,
  prompt: { name: string; version: string; hash?: string },
  model: { name: string; version: string },
): PinRegistry {
  for (const [what, side] of [["prompt", prompt], ["model", model]] as const) {
    if (!PIN_NAME_RE.test(side.name) || side.name.length > 128 ||
        !PIN_VERSION_RE.test(side.version) || side.version.length > 64) {
      throw new AgentTrapRefusal(
        `pin refused: ${what} ${JSON.stringify(`${side.name}@${side.version}`)} is invalid — name must match ${PIN_NAME_RE}, version ${PIN_VERSION_RE}; nothing written`);
    }
  }
  if (prompt.hash !== undefined && !/^[0-9a-f]{64}$/.test(prompt.hash)) {
    throw new AgentTrapRefusal(`pin refused: --prompt-hash must be a sha256 hex digest (64 chars); nothing written`);
  }
  const reg: PinRegistry = { prompt, model, updatedAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(pinsPath(stateDir, namespace)), { recursive: true });
  atomicWriteFile(pinsPath(stateDir, namespace), JSON.stringify({ v: 1, ...reg }, null, 1) + "\n");
  return reg;
}
export function clearPinRegistry(stateDir: string, namespace: string): boolean {
  const p = pinsPath(stateDir, namespace);
  if (!fs.existsSync(p)) return false;
  fs.unlinkSync(p);
  return true;
}
/** One pinVersions trap (slice 4) — see agentts.ts. */
export function resolvePinTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "PinRefusal", message } });
  const bad = unknownField(arg, ["promptName", "promptVersion", "promptHash", "modelName", "modelVersion"]);
  if (bad) return refuse(`pinVersions trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are promptName, promptVersion, promptHash, modelName, modelVersion; nothing pinned`);
  for (const [field, re, max] of [
    ["promptName", PIN_NAME_RE, 128], ["modelName", PIN_NAME_RE, 128],
    ["promptVersion", PIN_VERSION_RE, 64], ["modelVersion", PIN_VERSION_RE, 64],
  ] as const) {
    const v = arg?.[field];
    if (typeof v !== "string" || v.length > max || !re.test(v)) {
      return refuse(`pinVersions trap ${trapId} carries ${field} ${JSON.stringify(v) ?? String(v)} — it must match ${re} and be at most ${max} chars; nothing pinned`);
    }
  }
  if (arg.promptHash !== undefined && (typeof arg.promptHash !== "string" || !/^[0-9a-f]{64}$/.test(arg.promptHash))) {
    return refuse(`pinVersions trap ${trapId} carries promptHash ${JSON.stringify(arg.promptHash)} — a prompt hash is a sha256 hex digest (64 chars); nothing pinned`);
  }
  const presented = {
    promptName: arg.promptName, promptVersion: arg.promptVersion,
    ...(arg.promptHash ? { promptHash: arg.promptHash } : {}),
    modelName: arg.modelName, modelVersion: arg.modelVersion,
  };
  const drift = (source: string, expected: string): TrapAnswer => {
    host.journalEvent(runId, {
      event: "version-drift", runId, trapId, source, expected,
      presented: `${presented.promptName}@${presented.promptVersion} + ${presented.modelName}@${presented.modelVersion}`,
    });
    return {
      throw: {
        name: "VersionDriftRefusal",
        message: `version drift at pinVersions trap ${trapId} for run ${runId}: ${source} pins ${expected}, workflow presented ${presented.promptName}@${presented.promptVersion} + ${presented.modelName}@${presented.modelVersion} — refusing to resume against drifted prompt/model versions`,
      },
    };
  };
  // (1) same-run drift: an earlier pin in this run.
  for (const e of host.journal(runId)) {
    if (e.event !== "version-pinned") continue;
    if (e.promptName !== presented.promptName || e.promptVersion !== presented.promptVersion ||
        e.modelName !== presented.modelName || e.modelVersion !== presented.modelVersion ||
        (e.promptHash ?? undefined) !== (presented.promptHash ?? undefined)) {
      return drift("this run", `${e.promptName}@${e.promptVersion} + ${e.modelName}@${e.modelVersion}`);
    }
    break;
  }
  // (2) operator registry drift.
  let registry: PinRegistry | null;
  try {
    registry = readPinRegistry(host.stateDir, host.namespace);
  } catch (e) {
    return refuse(e instanceof Error ? e.message : String(e));
  }
  if (registry) {
    if (registry.prompt.name !== presented.promptName ||
        registry.prompt.version !== presented.promptVersion ||
        registry.model.name !== presented.modelName ||
        registry.model.version !== presented.modelVersion ||
        (registry.prompt.hash ?? undefined) !== (presented.promptHash ?? undefined)) {
      return drift(`the pin registry for namespace "${host.namespace}"`,
        `${registry.prompt.name}@${registry.prompt.version} + ${registry.model.name}@${registry.model.version}`);
    }
  }
  if (!host.journal(runId).some((e) => e.event === "version-pinned" && e.trapId === trapId)) {
    host.journalEvent(runId, {
      event: "version-pinned", runId, trapId, ...presented,
      registryChecked: registry !== null,
    });
  }
  return {
    value: {
      pinned: true,
      promptName: presented.promptName, promptVersion: presented.promptVersion,
      modelName: presented.modelName, modelVersion: presented.modelVersion,
      registryChecked: registry !== null,
    },
  };
}

// ----------------------------------------------------- structured output
const structuredValidator = new SchemaValidator();
function hasRef(v: unknown): boolean {
  if (v === null || typeof v !== "object") return false;
  if (Array.isArray(v)) return v.some(hasRef);
  return Object.entries(v as Record<string, unknown>)
    .some(([k, val]) => k === "$ref" || hasRef(val));
}
/** Deterministic repairs against the schema shape. Returns
 * the repaired value + names of repairs that changed it. */
function repairValue(value: unknown, schema: any, applied: Set<string>): unknown {
  let v = value;
  if (typeof v === "string") {
    let text = v.trim();
    const fence = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/.exec(text);
    if (fence) { text = fence[1].trim(); applied.add("strip-code-fence"); }
    if (schema?.type === "object" || schema?.type === "array" || fence) {
      try { v = JSON.parse(text); applied.add("parse-json-string"); } catch { /* stays string */ }
    }
  }
  if (v !== null && typeof v === "object" && !Array.isArray(v) &&
      schema && typeof schema === "object") {
    const out: Record<string, unknown> = { ...(v as Record<string, unknown>) };
    const props = (schema.properties ?? {}) as Record<string, any>;
    for (const [key, propSchema] of Object.entries(props)) {
      if (!(key in out) && propSchema && "default" in propSchema) {
        out[key] = propSchema.default;
        applied.add("fill-default");
      }
      if (key in out && typeof out[key] === "string" && propSchema) {
        if ((propSchema.type === "number" || propSchema.type === "integer") &&
            /^-?\d+(\.\d+)?$/.test(out[key] as string)) {
          out[key] = Number(out[key]);
          applied.add("coerce-number-string");
        } else if (propSchema.type === "boolean" &&
            (out[key] === "true" || out[key] === "false")) {
          out[key] = out[key] === "true";
          applied.add("coerce-boolean-string");
        }
      }
      if (key in out && propSchema?.type === "object") {
        out[key] = repairValue(out[key], propSchema, applied);
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(out)) {
        if (!(key in props)) { delete out[key]; applied.add("drop-unknown-property"); }
      }
    }
    return out;
  }
  return v;
}
/** One structuredOutput trap (slice 5) — see agentts.ts. */
export function resolveStructuredTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer | typeof HOLD {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "StructuredRefusal", message } });
  const bad = unknownField(arg, ["name", "output", "schema", "repair", "onExhausted"]);
  if (bad) return refuse(`structuredOutput trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are name, output, schema, repair, onExhausted; nothing validated`);
  const name = arg?.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`structuredOutput trap ${trapId} carries name ${JSON.stringify(name) ?? String(name)} — a name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing validated`);
  }
  if (arg.onExhausted !== undefined && arg.onExhausted !== "park" && arg.onExhausted !== "throw") {
    return refuse(`structured "${name}" trap ${trapId} carries onExhausted ${JSON.stringify(arg.onExhausted)} — onExhausted must be "park" or "throw"; nothing validated`);
  }
  let maxAttempts = 3;
  if (arg.repair !== undefined) {
    const r = arg.repair;
    if (!r || typeof r !== "object" || Array.isArray(r) || unknownField(r, ["maxAttempts"]) ||
        !Number.isInteger(r.maxAttempts) || r.maxAttempts < 1 || r.maxAttempts > 5) {
      return refuse(`structured "${name}" trap ${trapId} carries repair ${JSON.stringify(r)} — repair is {maxAttempts: integer 1-5}; nothing validated`);
    }
    maxAttempts = r.maxAttempts;
  }
  const schema = arg.schema;
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return refuse(`structured "${name}" trap ${trapId} schema must be a JSON Schema object; nothing validated`);
  }
  if (Buffer.byteLength(canonicalJson(schema), "utf8") > MAX_AGENT_TRAP_JSON_BYTES) {
    return refuse(`structured "${name}" trap ${trapId} schema exceeds ${MAX_AGENT_TRAP_JSON_BYTES} bytes; nothing validated`);
  }
  if (hasRef(schema)) {
    return refuse(`structured "${name}" trap ${trapId} schema carries a $ref — external/internal refs are refused (no fetching, self-contained schemas only); nothing validated`);
  }
  const output = arg.output === undefined ? null : arg.output;
  if (Buffer.byteLength(canonicalJson(output), "utf8") > MAX_AGENT_TRAP_JSON_BYTES) {
    return refuse(`structured "${name}" trap ${trapId} output exceeds ${MAX_AGENT_TRAP_JSON_BYTES} bytes; nothing validated`);
  }
  const secret = secretKeyPath(output);
  if (secret) {
    return refuse(`structured "${name}" trap ${trapId} output carries secret-named key "${secret}"; nothing validated`);
  }
  // Compile-check the schema once: an invalid schema is a
  // named refusal, not a validation failure of the output.
  try {
    structuredValidator.validate(null, schema);
  } catch (e) {
    return refuse(`structured "${name}" trap ${trapId} schema is invalid (${e instanceof Error ? e.message : String(e)}); nothing validated`);
  }
  let current: unknown = output;
  let issues: string[] = [];
  let repaired = false;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const found = structuredValidator.validate(current, schema);
    if (!found.length) {
      if (!host.journal(runId).some((e) => e.event === "structured-validated" && e.trapId === trapId)) {
        host.journalEvent(runId, {
          event: "structured-validated", runId, trapId, name,
          attempts: attempt, repaired,
        });
      }
      return { value: { name, output: current, attempts: attempt, repaired, acceptedInvalid: false, issues: [] } };
    }
    issues = found.map((i) => `${i.path}: ${i.message}`);
    if (attempt === maxAttempts) break;
    const applied = new Set<string>();
    const next = repairValue(current, schema, applied);
    host.journalEvent(runId, {
      event: "structured-repair", runId, trapId, name, attempt,
      issues, repairsApplied: [...applied],
    });
    if (canonicalJson(next) === canonicalJson(current)) {
      // No repair changed anything: further attempts would
      // repeat identically — exhaust now, named in journal.
      host.journalEvent(runId, {
        event: "structured-repair", runId, trapId, name, attempt: attempt + 1,
        issues, repairsApplied: [], detail: "no repair applied — repair loop exhausted early",
      });
      break;
    }
    repaired = true;
    current = next;
  }
  // Exhausted: operator answer may be queued/journaled.
  const journal = host.journal(runId);
  if (journal.some((e) => e.event === "structured-accepted" && e.trapId === trapId)) {
    return { value: { name, output: current, attempts: maxAttempts, repaired, acceptedInvalid: true, issues } };
  }
  const delivered = host.takeGateAnswer(runId);
  const answer = delivered.found
    ? (typeof delivered.value === "string" ? delivered.value : (delivered.value as any)?.answer)
    : undefined;
  if (answer === "accept") {
    host.journalEvent(runId, { event: "structured-accepted", runId, trapId, name, issues });
    return { value: { name, output: current, attempts: maxAttempts, repaired, acceptedInvalid: true, issues } };
  }
  if (answer === "fail" || arg.onExhausted === "throw") {
    if (!host.journal(runId).some((e) => e.event === "structured-failed" && e.trapId === trapId)) {
      host.journalEvent(runId, { event: "structured-failed", runId, trapId, name, issues });
    }
    return {
      throw: {
        name: "StructuredOutputInvalid",
        message: `structured "${name}" trap ${trapId} for run ${runId} output invalid after ${maxAttempts} attempt(s): ${issues.join("; ")}`,
      },
    };
  }
  if (delivered.found) {
    return refuse(`structured "${name}" trap ${trapId} parked answer ${JSON.stringify(delivered.value)} is neither "accept" nor "fail" — answer with: agentts inbox resume ${runId} '{"answer":"accept"}'`);
  }
  if (!journal.some((e) => e.event === "structured-parked" && e.trapId === trapId)) {
    host.journalEvent(runId, {
      event: "structured-parked", runId, trapId, name, issues,
      question: `Structured output "${name}" invalid after ${maxAttempts} attempt(s): ${issues.join("; ")} — accept or fail?`,
      options: ["accept", "fail"],
    });
  }
  return HOLD;
}

// ----------------------------------------------------- context compaction
const CONTEXT_ROLES = ["system", "user", "assistant", "tool"];
function contextDir(stateDir: string, namespace: string): string {
  return path.join(stateDir, "context", namespace);
}
export interface StoredContext {
  originalHash: string;
  name: string;
  messages: { role: string; content: string }[];
  storedAt: string;
  runId: string;
}
export function readStoredContext(
  stateDir: string, namespace: string, originalHash: string,
): StoredContext | null {
  const p = path.join(contextDir(stateDir, namespace), `${originalHash}.json`);
  if (!fs.existsSync(p)) return null;
  let parsed: any;
  try {
    parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    throw new AgentTrapRefusal(
      `context store ${p} is corrupt (${e instanceof Error ? e.message : String(e)}) — refusing until repaired by hand`);
  }
  if (!parsed || !Array.isArray(parsed.messages) ||
      parsed.messages.some((m: any) => !m || typeof m.role !== "string" || typeof m.content !== "string")) {
    throw new AgentTrapRefusal(`context store ${p} is malformed — refusing until repaired by hand`);
  }
  return {
    originalHash, name: typeof parsed.name === "string" ? parsed.name : "",
    messages: parsed.messages,
    storedAt: typeof parsed.storedAt === "string" ? parsed.storedAt : "",
    runId: typeof parsed.runId === "string" ? parsed.runId : "",
  };
}
export function listStoredContexts(stateDir: string, namespace: string): StoredContext[] {
  const dir = contextDir(stateDir, namespace);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => /^[0-9a-f]{64}\.json$/.test(f))
    .map((f) => readStoredContext(stateDir, namespace, f.slice(0, 64))!)
    .filter(Boolean)
    .sort((a, b) => a.originalHash.localeCompare(b.originalHash));
}
/** One compactContext trap (slice 6) — see agentts.ts. */
export function resolveCompactTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "ContextRefusal", message } });
  const bad = unknownField(arg, ["name", "messages", "maxChars", "keepLast"]);
  if (bad) return refuse(`compactContext trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are name, messages, maxChars, keepLast; nothing stored`);
  const name = arg?.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`compactContext trap ${trapId} carries name ${JSON.stringify(name) ?? String(name)} — a name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing stored`);
  }
  const maxChars = arg.maxChars === undefined ? 2000 : arg.maxChars;
  if (!Number.isInteger(maxChars) || maxChars < 100 || maxChars > 20_000) {
    return refuse(`compact "${name}" trap ${trapId} carries maxChars ${JSON.stringify(arg.maxChars)} — maxChars must be an integer in [100, 20000]; nothing stored`);
  }
  const keepLast = arg.keepLast === undefined ? 2 : arg.keepLast;
  if (!Number.isInteger(keepLast) || keepLast < 0 || keepLast > 20) {
    return refuse(`compact "${name}" trap ${trapId} carries keepLast ${JSON.stringify(arg.keepLast)} — keepLast must be an integer in [0, 20]; nothing stored`);
  }
  const messages = arg.messages;
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 512) {
    return refuse(`compact "${name}" trap ${trapId} messages must be an array of 1-512 messages; nothing stored`);
  }
  for (const [i, m] of messages.entries()) {
    if (!m || typeof m !== "object" || Array.isArray(m) || unknownField(m, ["role", "content"]) ||
        !CONTEXT_ROLES.includes(m.role) || typeof m.content !== "string" || m.content.length > 65_536) {
      return refuse(`compact "${name}" trap ${trapId} message ${i} is malformed — each message is {role: ${CONTEXT_ROLES.join("|")}, content: string <= 65536 chars}; nothing stored`);
    }
  }
  const originalJson = canonicalJson(messages);
  if (Buffer.byteLength(originalJson, "utf8") > 512 * 1024) {
    return refuse(`compact "${name}" trap ${trapId} messages total ${Buffer.byteLength(originalJson, "utf8")} bytes — the cap is ${512 * 1024}; nothing stored`);
  }
  const originalHash = sha256Hex(originalJson);
  const originalChars = messages.reduce((a: number, m: any) => a + m.content.length, 0);
  // Store the original content-addressed, once.
  const dir = contextDir(host.stateDir, host.namespace);
  const storePath = path.join(dir, `${originalHash}.json`);
  try {
    if (!fs.existsSync(storePath)) {
      fs.mkdirSync(dir, { recursive: true });
      atomicWriteFile(storePath, JSON.stringify({
        name, messages, storedAt: new Date().toISOString(), runId,
      }) + "\n");
    } else {
      readStoredContext(host.stateDir, host.namespace, originalHash);
    }
  } catch (e) {
    return refuse(e instanceof Error ? e.message : String(e));
  }
  const kept = keepLast === 0 ? [] : messages.slice(-keepLast);
  const digested = messages.slice(0, messages.length - kept.length);
  const lines = digested.map((m: any) => {
    const first = m.content.split(/(?<=[.!?])\s+/)[0].trim().slice(0, 160);
    return `${m.role}: ${first}`;
  });
  let summary = lines.join("\n");
  if (summary.length > maxChars) {
    summary = summary.slice(0, maxChars - 20) + "\n[summary truncated]";
  }
  if (!host.journal(runId).some((e) => e.event === "context-compacted" && e.trapId === trapId)) {
    host.journalEvent(runId, {
      event: "context-compacted", runId, trapId, name, originalHash,
      originalChars, summaryChars: summary.length,
      messageCount: messages.length, keptCount: kept.length,
    });
  }
  return {
    value: {
      name, summary, originalHash, originalChars,
      summaryChars: summary.length, messageCount: messages.length, kept,
    },
  };
}
/** One retrieveContext trap (slice 6). */
export function resolveRetrieveContextTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "ContextRefusal", message } });
  const bad = unknownField(arg, ["originalHash"]);
  if (bad) return refuse(`retrieveContext trap ${trapId} carries unknown field "${bad}" — allowed fields are originalHash; nothing retrieved`);
  const hash = arg?.originalHash;
  if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) {
    return refuse(`retrieveContext trap ${trapId} carries originalHash ${JSON.stringify(hash) ?? String(hash)} — an original hash is a sha256 hex digest (64 chars, no paths); nothing retrieved`);
  }
  let stored: StoredContext | null;
  try {
    stored = readStoredContext(host.stateDir, host.namespace, hash);
  } catch (e) {
    return refuse(e instanceof Error ? e.message : String(e));
  }
  if (!stored) {
    return refuse(`retrieveContext trap ${trapId} hash ${hash} has no stored original in namespace "${host.namespace}" — compact it first with compactContext(); nothing retrieved`);
  }
  host.journalEvent(runId, {
    event: "context-retrieved", runId, trapId, originalHash: hash,
    messageCount: stored.messages.length,
  });
  return { value: { originalHash: hash, messages: stored.messages } };
}

// ---------------------------------------------------------- sandbox exec
const SANDBOX_CMD_DIRS = ["/usr/bin", "/bin", "/usr/local/bin"];
function realpathOr(p: string): string {
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
}
function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}
/** One sandboxExec trap (slice 7) — see agentts.ts. */
export function resolveSandboxTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "SandboxRefusal", message } });
  const bad = unknownField(arg, ["cmd", "args", "cwd", "caps", "env", "allowPaths"]);
  if (bad) return refuse(`sandboxExec trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are cmd, args, cwd, caps, env, allowPaths; nothing run`);
  const cmd = arg?.cmd;
  if (typeof cmd !== "string" || !cmd || cmd.length > 512 || /[\u0000-\u001f\u007f]/.test(cmd)) {
    return refuse(`sandboxExec trap ${trapId} carries cmd ${JSON.stringify(cmd) ?? String(cmd)} — cmd must be a non-empty string; nothing run`);
  }
  if (cmd.includes("/")) {
    const dir = path.dirname(cmd);
    if (!path.isAbsolute(cmd) || !SANDBOX_CMD_DIRS.includes(dir)) {
      return refuse(`sandboxExec trap ${trapId} cmd ${JSON.stringify(cmd)} escapes the sandbox command policy — a command is a bare PATH name or absolute under ${SANDBOX_CMD_DIRS.join(", ")}; nothing run`);
    }
  }
  const args = arg.args === undefined ? [] : arg.args;
  if (!Array.isArray(args) || args.length > 64 ||
      args.some((a: unknown) => typeof a !== "string" || a.length > 4096)) {
    return refuse(`sandboxExec trap ${trapId} args must be an array of at most 64 strings of at most 4096 chars; nothing run`);
  }
  const caps = arg.caps === undefined ? {} : arg.caps;
  if (!caps || typeof caps !== "object" || Array.isArray(caps) ||
      unknownField(caps, ["wallMs", "maxOutputBytes", "maxMemoryMb"])) {
    return refuse(`sandboxExec trap ${trapId} caps must be {wallMs?, maxOutputBytes?, maxMemoryMb?}; nothing run`);
  }
  const wallMs = caps.wallMs === undefined ? 30_000 : caps.wallMs;
  const maxOutputBytes = caps.maxOutputBytes === undefined ? 65_536 : caps.maxOutputBytes;
  const maxMemoryMb = caps.maxMemoryMb === undefined ? 512 : caps.maxMemoryMb;
  if (!Number.isInteger(wallMs) || wallMs < 1 || wallMs > 600_000 ||
      !Number.isInteger(maxOutputBytes) || maxOutputBytes < 1024 || maxOutputBytes > 4 * 1024 * 1024 ||
      !Number.isInteger(maxMemoryMb) || maxMemoryMb < 64 || maxMemoryMb > 8192) {
    return refuse(`sandboxExec trap ${trapId} caps ${JSON.stringify(caps)} out of bounds — wallMs [1,600000], maxOutputBytes [1024,4194304], maxMemoryMb [64,8192]; nothing run`);
  }
  const envArg = arg.env === undefined ? {} : arg.env;
  if (!envArg || typeof envArg !== "object" || Array.isArray(envArg) ||
      Object.entries(envArg).some(([k, v]) => !/^[A-Z_][A-Z0-9_]*$/.test(k) || typeof v !== "string" || v.length > 4096)) {
    return refuse(`sandboxExec trap ${trapId} env must be an object of UPPER_SNAKE names to string values; nothing run`);
  }
  const secretEnv = Object.keys(envArg).find((k) => isSecretStateKey(k));
  if (secretEnv) {
    return refuse(`sandboxExec trap ${trapId} env carries secret-named key "${secretEnv}" — secrets inject only via exec environments, never a sandbox env; nothing run`);
  }
  const allowPaths = arg.allowPaths === undefined ? [] : arg.allowPaths;
  if (!Array.isArray(allowPaths) || allowPaths.length > 16 ||
      allowPaths.some((p: unknown) => typeof p !== "string" || !path.isAbsolute(p as string))) {
    return refuse(`sandboxExec trap ${trapId} allowPaths must be an array of at most 16 absolute directory paths; nothing run`);
  }
  const root = path.join(host.stateDir, "sandbox", host.namespace);
  fs.mkdirSync(root, { recursive: true });
  const rootReal = realpathOr(root);
  const allowedRoots = [rootReal, ...allowPaths.map((p: string) => realpathOr(p))];
  let cwd = rootReal;
  if (arg.cwd !== undefined) {
    if (typeof arg.cwd !== "string" || !arg.cwd || arg.cwd.length > 1024) {
      return refuse(`sandboxExec trap ${trapId} cwd must be a non-empty string; nothing run`);
    }
    const resolved = path.isAbsolute(arg.cwd)
      ? realpathOr(arg.cwd)
      : realpathOr(path.join(rootReal, arg.cwd));
    if (!allowedRoots.some((r) => isInside(resolved, r))) {
      return refuse(`sandboxExec trap ${trapId} cwd ${JSON.stringify(arg.cwd)} escapes the sandbox (root ${rootReal}${allowPaths.length ? `, allowPaths ${allowPaths.join(", ")}` : ""}) — escape refused, nothing run`);
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      return refuse(`sandboxExec trap ${trapId} cwd ${JSON.stringify(arg.cwd)} is not an existing directory inside the sandbox; nothing run`);
    }
    cwd = resolved;
  }
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: rootReal, TMPDIR: rootReal,
    AGENTTS_SANDBOX: host.namespace,
    ...envArg,
  };
  const started = Date.now();
  const r = spawnSync(
    "sh",
    ["-c", 'ulimit -v "$1" 2>/dev/null; shift; exec "$@"', "sh",
     String(maxMemoryMb * 1024), cmd, ...args],
    { cwd, env, encoding: "utf8", timeout: wallMs, maxBuffer: maxOutputBytes },
  );
  const wall = Date.now() - started;
  const stdout = String(r.stdout ?? "");
  const stderr = String(r.stderr ?? "");
  const capTrip = (cap: string, detail: string): TrapAnswer => {
    host.journalEvent(runId, {
      event: "sandbox-cap", runId, trapId, cmd, cap, detail,
      caps: { wallMs, maxOutputBytes, maxMemoryMb },
    });
    return {
      throw: {
        name: "SandboxCapExceeded",
        message: `sandboxExec "${cmd}" trap ${trapId} for run ${runId} exceeded cap ${cap}: ${detail}`,
      },
    };
  };
  if (r.error) {
    const code = (r.error as NodeJS.ErrnoException).code;
    if (code === "ETIMEDOUT") return capTrip("wallMs", `ran over ${wallMs}ms and was killed`);
    if (code === "ENOBUFS") return capTrip("maxOutputBytes", `output over ${maxOutputBytes} bytes`);
    return refuse(`sandboxExec "${cmd}" trap ${trapId} spawn failed: ${r.error.message}; nothing run`);
  }
  if (r.status !== 0 && /Cannot allocate memory|MemoryError|OutOfMemory|allocation failed/i.test(stderr)) {
    return capTrip("maxMemoryMb", `allocation failed under ${maxMemoryMb}MB virtual-memory cap`);
  }
  host.journalEvent(runId, {
    event: "sandbox-exec", runId, trapId, cmd, argCount: args.length,
    exitCode: r.status ?? -1, wallMs: wall,
    outputBytes: Buffer.byteLength(stdout) + Buffer.byteLength(stderr),
    caps: { wallMs, maxOutputBytes, maxMemoryMb },
  });
  return {
    value: {
      stdout, stderr, exitCode: r.status ?? -1, wallMs: wall, truncated: false,
    },
  };
}

// ------------------------------------------------------------ model-call
// Operator-registered model providers, per namespace:
// <stateDir>/providers/<namespace>.json
// {v:1, providers:{name:{cmd,args,createdAt}}}
export interface ProviderRecord {
  name: string;
  cmd: string;
  args: string[];
  createdAt: string;
}
function providersPath(stateDir: string, namespace: string): string {
  return path.join(stateDir, "providers", `${namespace}.json`);
}
export function readProviders(stateDir: string, namespace: string): Record<string, ProviderRecord> {
  const p = providersPath(stateDir, namespace);
  if (!fs.existsSync(p)) return {};
  let parsed: any;
  try {
    parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    throw new AgentTrapRefusal(
      `provider registry ${p} is corrupt (${e instanceof Error ? e.message : String(e)}) — refusing to operate until it is repaired by hand; nothing run`,
    );
  }
  if (!parsed || parsed.v !== 1 || typeof parsed.providers !== "object" || parsed.providers === null || Array.isArray(parsed.providers)) {
    throw new AgentTrapRefusal(
      `provider registry ${p} is malformed (expected {v:1, providers:{...}}) — refusing to operate until it is repaired by hand; nothing run`,
    );
  }
  const out: Record<string, ProviderRecord> = {};
  for (const [name, rec] of Object.entries<any>(parsed.providers)) {
    if (!AGENT_NAME_RE.test(name) || !rec || typeof rec.cmd !== "string" || !rec.cmd ||
        !Array.isArray(rec.args) || rec.args.some((a: unknown) => typeof a !== "string")) {
      throw new AgentTrapRefusal(
        `provider registry ${p} is malformed (provider "${name}" is not {cmd, args[]}) — refusing to operate until it is repaired by hand; nothing run`,
      );
    }
    out[name] = { name, cmd: rec.cmd, args: rec.args, createdAt: typeof rec.createdAt === "string" ? rec.createdAt : "" };
  }
  return out;
}
function writeProviders(stateDir: string, namespace: string, providers: Record<string, ProviderRecord>): void {
  fs.mkdirSync(path.dirname(providersPath(stateDir, namespace)), { recursive: true });
  atomicWriteFile(providersPath(stateDir, namespace), JSON.stringify({ v: 1, providers }, null, 1) + "\n");
}
export function addProvider(stateDir: string, namespace: string, name: string, cmd: string, args: string[]): ProviderRecord {
  if (!AGENT_NAME_RE.test(name) || name.length > 64) {
    throw new AgentTrapRefusal(`provider refused: name ${JSON.stringify(name)} is invalid — a provider name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing written`);
  }
  if (!cmd || cmd.length > 512 || /[\u0000-\u001f\u007f]/.test(cmd)) {
    throw new AgentTrapRefusal(`provider refused: --cmd must be a non-empty command of at most 512 chars without control characters; nothing written`);
  }
  if (args.length > 64 || args.some((a) => a.length > 1024 || /[\u0000]/.test(a))) {
    throw new AgentTrapRefusal(`provider refused: at most 64 --arg values of at most 1024 chars each; nothing written`);
  }
  const providers = readProviders(stateDir, namespace);
  if (providers[name]) {
    throw new AgentTrapRefusal(`provider refused: provider "${name}" already exists in namespace "${namespace}" — remove it first: agentts provider remove ${name}; nothing written`);
  }
  if (Object.keys(providers).length >= 256) {
    throw new AgentTrapRefusal(`provider refused: namespace "${namespace}" already holds 256 providers (the cap); nothing written`);
  }
  const rec: ProviderRecord = { name, cmd, args, createdAt: new Date().toISOString() };
  providers[name] = rec;
  writeProviders(stateDir, namespace, providers);
  return rec;
}
export function removeProvider(stateDir: string, namespace: string, name: string): ProviderRecord {
  const providers = readProviders(stateDir, namespace);
  const rec = providers[name];
  if (!rec) {
    throw new AgentTrapRefusal(`provider refused: no provider ${JSON.stringify(name)} in namespace "${namespace}"; nothing written`);
  }
  delete providers[name];
  writeProviders(stateDir, namespace, providers);
  return rec;
}

const MODEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._\/:+-]*$/;
/** One modelCall trap (2026-12-23c slice 1) — see agentts.ts modelCall(). */
export function resolveModelCallTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "ModelCallRefusal", message } });
  const allowed = ["provider", "model", "prompt", "system", "temperature", "maxTokens", "retry", "cache", "timeoutMs"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `modelCall trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a model-call trap (they would journal; the registered provider command owns its credentials); nothing run`
      : `modelCall trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing run`);
  }
  const provider = arg?.provider;
  if (typeof provider !== "string" || provider.length > 64 || !AGENT_NAME_RE.test(provider)) {
    return refuse(`modelCall trap ${trapId} for run ${runId} carries provider ${JSON.stringify(provider) ?? String(provider)} — a provider name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing run`);
  }
  if (isSecretStateKey(provider)) {
    return refuse(`modelCall trap ${trapId} provider "${provider}" is secret-named — name the provider, never a credential; nothing run`);
  }
  const model = arg.model;
  if (typeof model !== "string" || !model || model.length > 128 || !MODEL_NAME_RE.test(model)) {
    return refuse(`modelCall "${provider}" trap ${trapId} carries model ${JSON.stringify(model) ?? String(model)} — a model name must match ${MODEL_NAME_RE} and be at most 128 chars; nothing run`);
  }
  if (isSecretStateKey(model)) {
    return refuse(`modelCall "${provider}" trap ${trapId} model "${model}" is secret-named — name the model, never a credential; nothing run`);
  }
  const prompt = arg.prompt;
  if (typeof prompt !== "string" || !prompt) {
    return refuse(`modelCall "${provider}" trap ${trapId} carries prompt ${JSON.stringify(prompt) ?? String(prompt)} — prompt must be a non-empty string; nothing run`);
  }
  if (arg.system !== undefined && (typeof arg.system !== "string" || !arg.system)) {
    return refuse(`modelCall "${provider}" trap ${trapId} carries system ${JSON.stringify(arg.system)} — system must be a non-empty string when given; nothing run`);
  }
  if (arg.temperature !== undefined &&
      (typeof arg.temperature !== "number" || !Number.isFinite(arg.temperature) || arg.temperature < 0 || arg.temperature > 2)) {
    return refuse(`modelCall "${provider}" trap ${trapId} carries temperature ${JSON.stringify(arg.temperature)} — temperature must be a number in [0, 2]; nothing run`);
  }
  if (arg.maxTokens !== undefined &&
      (!Number.isInteger(arg.maxTokens) || arg.maxTokens < 1 || arg.maxTokens > 1_000_000)) {
    return refuse(`modelCall "${provider}" trap ${trapId} carries maxTokens ${JSON.stringify(arg.maxTokens)} — maxTokens must be an integer in [1, 1000000]; nothing run`);
  }
  const request: Record<string, unknown> = { model, prompt };
  if (arg.system !== undefined) request.system = arg.system;
  if (arg.temperature !== undefined) request.temperature = arg.temperature;
  if (arg.maxTokens !== undefined) request.maxTokens = arg.maxTokens;
  const requestJson = canonicalJson(request);
  if (Buffer.byteLength(requestJson, "utf8") > MAX_AGENT_TRAP_JSON_BYTES) {
    return refuse(`modelCall "${provider}" trap ${trapId} request is ${Buffer.byteLength(requestJson, "utf8")} bytes — the cap is ${MAX_AGENT_TRAP_JSON_BYTES}; nothing run`);
  }
  let maxAttempts = 1;
  let backoffMs = 0;
  if (arg.retry !== undefined) {
    const r = arg.retry;
    if (!r || typeof r !== "object" || Array.isArray(r) || unknownField(r, ["maxAttempts", "backoffMs"]) ||
        !Number.isInteger(r.maxAttempts) || r.maxAttempts < 1 || r.maxAttempts > 5 ||
        (r.backoffMs !== undefined && (!Number.isInteger(r.backoffMs) || r.backoffMs < 0 || r.backoffMs > 60_000))) {
      return refuse(`modelCall "${provider}" trap ${trapId} carries retry ${JSON.stringify(r)} — retry is {maxAttempts: integer 1-5, backoffMs?: integer 0-60000}; nothing run`);
    }
    maxAttempts = r.maxAttempts;
    backoffMs = r.backoffMs ?? 0;
  }
  if (arg.cache !== undefined && typeof arg.cache !== "boolean") {
    return refuse(`modelCall "${provider}" trap ${trapId} carries cache ${JSON.stringify(arg.cache)} — cache must be a boolean; nothing run`);
  }
  const timeoutMs = arg.timeoutMs === undefined ? 120_000 : arg.timeoutMs;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) {
    return refuse(`modelCall "${provider}" trap ${trapId} carries timeoutMs ${JSON.stringify(arg.timeoutMs)} — timeoutMs must be an integer in [1, 600000]; nothing run`);
  }
  let record: ProviderRecord | undefined;
  try {
    record = readProviders(host.stateDir, host.namespace)[provider];
  } catch (e) {
    return refuse(e instanceof Error ? e.message : String(e));
  }
  if (!record) {
    return refuse(`modelCall trap ${trapId} for run ${runId} names provider "${provider}", which is not registered in namespace "${host.namespace}" — register it first: agentts provider add ${provider} --cmd CMD; nothing run`);
  }
  const requestHash = sha256Hex(requestJson);
  const cacheKey = sha256Hex(canonicalJson({
    namespace: host.namespace, provider, cmd: record.cmd, args: record.args, request,
  }));
  const cachePath = path.join(host.stateDir, "model-cache", host.namespace, `${cacheKey}.json`);
  if (arg.cache === true && fs.existsSync(cachePath)) {
    try {
      const hit = JSON.parse(fs.readFileSync(cachePath, "utf8"));
      if (hit && hit.provider === provider && hit.model === model && typeof hit.text === "string" &&
          (hit.usage === null || (hit.usage && Number.isInteger(hit.usage.inputTokens) &&
            Number.isInteger(hit.usage.outputTokens)))) {
        host.journalEvent(runId, {
          event: "model-call-done", runId, trapId, provider, model, attempts: 0,
          cacheHit: true, cacheKey, requestHash, usage: hit.usage ?? null,
        });
        return {
          value: { provider, model, text: hit.text, usage: hit.usage ?? null, attempts: 0, cacheHit: true },
          cacheHit: true, cacheKey,
        };
      }
      throw new Error("malformed cache entry");
    } catch {
      host.journalEvent(runId, {
        event: "model-call-cache-corrupt", runId, trapId, provider, model, cacheKey,
        detail: "cache entry unreadable/malformed — treated as a miss, provider runs",
      });
    }
  }
  let lastFailure = "";
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (attempt > 1 && backoffMs > 0) sleepSync(backoffMs);
    const started = Date.now();
    const r = spawnSync(record.cmd, record.args, {
      input: requestJson, encoding: "utf8", timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        AGENTTS_PROVIDER: provider, AGENTTS_MODEL: model,
        AGENTTS_NAMESPACE: host.namespace,
      },
    });
    const wallMs = Date.now() - started;
    let text: string | undefined;
    let usage: { inputTokens: number; outputTokens: number } | null = null;
    let failure: string | null = null;
    if (r.error) {
      failure = (r.error as NodeJS.ErrnoException).code === "ETIMEDOUT"
        ? `timed out after ${timeoutMs}ms`
        : `spawn failed: ${r.error.message}`;
    } else if (r.status !== 0) {
      failure = `exit ${r.status}${r.signal ? ` signal ${r.signal}` : ""}${r.stderr ? `: ${String(r.stderr).slice(0, 300)}` : ""}`;
    } else {
      const stdout = String(r.stdout ?? "").trim();
      let parsed: any;
      try { parsed = JSON.parse(stdout); }
      catch { failure = `stdout is not JSON: ${stdout.slice(0, 200)}`; }
      if (failure === null) {
        const extra = parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? unknownField(parsed, ["text", "usage"]) : null;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
            typeof parsed.text !== "string" || extra) {
          failure = `stdout JSON is not {text, usage?}${extra ? ` (unknown field "${extra}")` : ""}: ${stdout.slice(0, 200)}`;
        } else if (Buffer.byteLength(parsed.text, "utf8") > MAX_AGENT_TRAP_JSON_BYTES) {
          failure = `text is ${Buffer.byteLength(parsed.text, "utf8")} bytes — the cap is ${MAX_AGENT_TRAP_JSON_BYTES}`;
        } else if (parsed.usage !== undefined) {
          const u = parsed.usage;
          if (!u || typeof u !== "object" || Array.isArray(u) ||
              unknownField(u, ["inputTokens", "outputTokens"]) ||
              !Number.isInteger(u.inputTokens) || u.inputTokens < 0 ||
              !Number.isInteger(u.outputTokens) || u.outputTokens < 0) {
            failure = `usage is not {inputTokens, outputTokens} non-negative integers: ${JSON.stringify(u).slice(0, 200)}`;
          } else {
            usage = { inputTokens: u.inputTokens, outputTokens: u.outputTokens };
            text = parsed.text;
          }
        } else {
          text = parsed.text;
        }
      }
    }
    host.journalEvent(runId, {
      event: "model-call-attempt", runId, trapId, provider, model, attempt, maxAttempts, wallMs,
      requestHash,
      ...(failure ? { failure } : { exitCode: 0, usage }),
    });
    if (failure === null) {
      if (arg.cache === true) {
        fs.mkdirSync(path.dirname(cachePath), { recursive: true });
        atomicWriteFile(cachePath, JSON.stringify({
          provider, model, cacheKey, text, usage, cachedAt: new Date().toISOString(),
        }) + "\n");
      }
      host.journalEvent(runId, {
        event: "model-call-done", runId, trapId, provider, model, attempts: attempt,
        cacheHit: false, requestHash, usage,
        ...(arg.cache === true ? { cacheKey } : {}),
      });
      return { value: { provider, model, text, usage, attempts: attempt, cacheHit: false } };
    }
    lastFailure = failure;
  }
  host.journalEvent(runId, {
    event: "model-call-failed", runId, trapId, provider, model,
    attempts: maxAttempts, requestHash, failure: lastFailure,
  });
  return {
    throw: {
      name: "ModelCallFailed",
      message: `modelCall "${provider}" model "${model}" trap ${trapId} for run ${runId} failed after ${maxAttempts} attempt(s): ${lastFailure}`,
    },
  };
}

// ------------------------------------------------------------- guardrail
export const MAX_GUARDRAIL_TEXT_CHARS = 32_768;
export const MAX_GUARDRAIL_PATTERN_CHARS = 512;
export const MAX_GUARDRAIL_RULES = 32;
export const MAX_GUARDRAIL_REPLACEMENT_CHARS = 64;
export const MAX_GUARDRAIL_RESULT_CHARS = 131_072;
/** One guardrail trap (2026-12-23c slice 2) — see agentts.ts
 * guardrail(). Rules validate whole before any applies, then
 * apply in order to the evolving text. Guardrail journal
 * events carry rule + direction + counts + the original text
 * hash only — never the text or matched content. */
export function resolveGuardrailTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "GuardrailRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`guardrail trap ${trapId} for run ${runId} carries a non-object spec — guardrail is {text, rules, direction?}; nothing passes`);
  }
  const allowed = ["text", "rules", "direction"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `guardrail trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a guardrail trap (they would journal); nothing passes`
      : `guardrail trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing passes`);
  }
  const direction = arg.direction === undefined ? "input" : arg.direction;
  if (direction !== "input" && direction !== "output") {
    return refuse(`guardrail trap ${trapId} carries direction ${JSON.stringify(direction)?.slice(0, 40)} — direction must be "input" or "output"; nothing passes`);
  }
  const text = arg.text;
  if (typeof text !== "string") {
    return refuse(`guardrail trap ${trapId} carries a non-string text — text must be a string; nothing passes`);
  }
  if (text.length > MAX_GUARDRAIL_TEXT_CHARS) {
    return refuse(`guardrail trap ${trapId} text is ${text.length} chars — the regex-safety cap is ${MAX_GUARDRAIL_TEXT_CHARS} chars; nothing passes`);
  }
  if (!Array.isArray(arg.rules) || arg.rules.length === 0 || arg.rules.length > MAX_GUARDRAIL_RULES) {
    return refuse(`guardrail trap ${trapId} rules must be an array of 1-${MAX_GUARDRAIL_RULES} rules; nothing passes`);
  }
  interface CompiledRule {
    name: string;
    re: RegExp;
    action: "block" | "redact";
    replacement: string;
  }
  const compiled: CompiledRule[] = [];
  const seen = new Set<string>();
  for (const entry of arg.rules) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return refuse(`guardrail trap ${trapId} carries a non-object rule — each rule is {name, pattern, action, replacement?}; nothing passes`);
    }
    const badRuleField = unknownField(entry, ["name", "pattern", "action", "replacement"]);
    if (badRuleField) {
      return refuse(isSecretStateKey(badRuleField)
        ? `guardrail trap ${trapId} rule carries secret-named field "${badRuleField}" — secrets never cross a guardrail trap; nothing passes`
        : `guardrail trap ${trapId} rule carries unknown field "${badRuleField}" — allowed rule fields are name, pattern, action, replacement; nothing passes`);
    }
    const name = entry.name;
    if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
      return refuse(`guardrail trap ${trapId} carries a rule with an invalid name — a rule name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing passes`);
    }
    if (isSecretStateKey(name)) {
      return refuse(`guardrail trap ${trapId} rule name "${name}" is secret-named — name the policy, never a credential; nothing passes`);
    }
    if (seen.has(name)) {
      return refuse(`guardrail trap ${trapId} repeats rule "${name}" — rule names are unique; nothing passes`);
    }
    seen.add(name);
    if (entry.action !== "block" && entry.action !== "redact") {
      return refuse(`guardrail rule "${name}" trap ${trapId} carries action ${JSON.stringify(entry.action)?.slice(0, 40)} — action must be "block" or "redact"; nothing passes`);
    }
    if (typeof entry.pattern !== "string" || entry.pattern.length === 0 ||
        entry.pattern.length > MAX_GUARDRAIL_PATTERN_CHARS) {
      return refuse(`guardrail rule "${name}" trap ${trapId} pattern must be a regex string of 1-${MAX_GUARDRAIL_PATTERN_CHARS} chars (regex-safety cap); nothing passes`);
    }
    let re: RegExp;
    try {
      re = new RegExp(entry.pattern, "g");
    } catch {
      // The engine error echoes the pattern; the refusal
      // names the rule only, never the pattern text.
      return refuse(`guardrail rule "${name}" trap ${trapId} pattern is an invalid regex; nothing passes`);
    }
    if (entry.action === "block" && entry.replacement !== undefined) {
      return refuse(`guardrail rule "${name}" trap ${trapId} is a block rule carrying a replacement — replacement belongs to redact rules only; nothing passes`);
    }
    const replacement = entry.replacement === undefined ? "[REDACTED]" : entry.replacement;
    if (typeof replacement !== "string" || replacement.length > MAX_GUARDRAIL_REPLACEMENT_CHARS) {
      return refuse(`guardrail rule "${name}" trap ${trapId} replacement must be a string of at most ${MAX_GUARDRAIL_REPLACEMENT_CHARS} chars; nothing passes`);
    }
    compiled.push({ name, re, action: entry.action, replacement });
  }
  const textHash = sha256Hex(text);
  const journalOnce = (event: any): void => {
    const dupe = host.journal(runId).some((e) =>
      e.event === event.event && e.trapId === trapId &&
      (event.rule === undefined || e.rule === event.rule));
    if (!dupe) host.journalEvent(runId, event);
  };
  let current = text;
  const redactions: { rule: string; count: number }[] = [];
  for (const rule of compiled) {
    if (rule.action === "block") {
      const matches = [...current.matchAll(rule.re)].length;
      if (matches > 0) {
        journalOnce({
          event: "guardrail-blocked", runId, trapId,
          rule: rule.name, direction, matches, textHash,
        });
        return {
          throw: {
            name: "GuardrailBlocked",
            message: `guardrail rule "${rule.name}" blocked ${direction} text at trap ${trapId} for run ${runId} (${matches} match(es), sha256 ${textHash}) — blocked content does not pass`,
          },
        };
      }
      continue;
    }
    let count = 0;
    const next = current.replace(rule.re, () => {
      count++;
      return rule.replacement;
    });
    if (next.length > MAX_GUARDRAIL_RESULT_CHARS) {
      return refuse(`guardrail rule "${rule.name}" trap ${trapId} redaction would grow the text to ${next.length} chars — the cap is ${MAX_GUARDRAIL_RESULT_CHARS} chars; nothing passes`);
    }
    current = next;
    if (count > 0) redactions.push({ rule: rule.name, count });
  }
  for (const r of redactions) {
    journalOnce({
      event: "guardrail-redacted", runId, trapId,
      rule: r.rule, count: r.count, direction, textHash,
    });
  }
  const checked = compiled.map((r) => r.name);
  journalOnce({
    event: "guardrail-checked", runId, trapId,
    direction, checked, textHash,
    redactionCount: redactions.reduce((a, r) => a + r.count, 0),
  });
  return { value: { text: current, redactions, checked } };
}

// -------------------------------------------------------- grounded-answer
export const MAX_GROUNDED_ANSWER_CHARS = 32_768;
export const MAX_GROUNDED_SOURCES = 64;
export const MAX_GROUNDED_SOURCE_ID_CHARS = 128;
export const MAX_GROUNDED_SOURCE_TITLE_CHARS = 512;
export const MAX_GROUNDED_SOURCE_TEXT_CHARS = 8_192;
export const MAX_GROUNDED_CLAIMS = 128;
export const MAX_GROUNDED_CLAIM_CHARS = 4_096;
export const MAX_GROUNDED_CLAIM_SOURCE_IDS = 64;
export const GROUNDED_SOURCE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:\/-]*$/;
/** One groundedAnswer trap (2026-12-23c slice 3) — see
 * agentts.ts groundedAnswer(). A claim is cited when it
 * names at least one known source id; pass needs cited
 * ratio >= minCitedRatio (default 1) and no unknown source
 * ids. Fail parks held (grounded-answer-parked, override/
 * fail via inbox) or throws GroundedAnswerParked when
 * onFail is "throw" / the parked answer is "fail". Events
 * carry counts + ratio + hashes + source ids + uncited
 * claim indexes only — never raw claim/source text. */
export function resolveGroundedAnswerTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer | typeof HOLD {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "GroundedAnswerRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`groundedAnswer trap ${trapId} for run ${runId} carries a non-object spec — groundedAnswer is {answer, sources, claims, minCitedRatio?, onFail?}; nothing passes`);
  }
  const allowed = ["answer", "sources", "claims", "minCitedRatio", "onFail"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `groundedAnswer trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a groundedAnswer trap (they would journal); nothing passes`
      : `groundedAnswer trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing passes`);
  }
  if (arg.onFail !== undefined && arg.onFail !== "park" && arg.onFail !== "throw") {
    return refuse(`groundedAnswer trap ${trapId} carries onFail ${JSON.stringify(arg.onFail)?.slice(0, 40)} — onFail must be "park" or "throw"; nothing passes`);
  }
  const minCitedRatio = arg.minCitedRatio === undefined ? 1 : arg.minCitedRatio;
  if (typeof minCitedRatio !== "number" || !Number.isFinite(minCitedRatio) ||
      minCitedRatio < 0 || minCitedRatio > 1) {
    return refuse(`groundedAnswer trap ${trapId} carries minCitedRatio ${JSON.stringify(arg.minCitedRatio)?.slice(0, 40)} — minCitedRatio must be a number in [0, 1]; nothing passes`);
  }
  const answer = arg.answer;
  if (typeof answer !== "string" || answer.length === 0 ||
      answer.length > MAX_GROUNDED_ANSWER_CHARS) {
    return refuse(`groundedAnswer trap ${trapId} answer must be a non-empty string of at most ${MAX_GROUNDED_ANSWER_CHARS} chars; nothing passes`);
  }
  if (!Array.isArray(arg.sources) || arg.sources.length === 0 ||
      arg.sources.length > MAX_GROUNDED_SOURCES) {
    return refuse(`groundedAnswer trap ${trapId} sources must be an array of 1-${MAX_GROUNDED_SOURCES} sources; nothing passes`);
  }
  const sourceIds: string[] = [];
  const known = new Set<string>();
  for (const entry of arg.sources) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return refuse(`groundedAnswer trap ${trapId} carries a non-object source — each source is {id, text?, title?}; nothing passes`);
    }
    const badSourceField = unknownField(entry, ["id", "text", "title"]);
    if (badSourceField) {
      return refuse(isSecretStateKey(badSourceField)
        ? `groundedAnswer trap ${trapId} source carries secret-named field "${badSourceField}" — secrets never cross a groundedAnswer trap; nothing passes`
        : `groundedAnswer trap ${trapId} source carries unknown field "${badSourceField}" — allowed source fields are id, text, title; nothing passes`);
    }
    const id = entry.id;
    if (typeof id !== "string" || id.length > MAX_GROUNDED_SOURCE_ID_CHARS ||
        !GROUNDED_SOURCE_ID_RE.test(id)) {
      return refuse(`groundedAnswer trap ${trapId} carries a source with an invalid id — a source id must match ${GROUNDED_SOURCE_ID_RE} and be at most ${MAX_GROUNDED_SOURCE_ID_CHARS} chars; nothing passes`);
    }
    if (isSecretStateKey(id)) {
      return refuse(`groundedAnswer trap ${trapId} source id "${id}" is secret-named — name the source, never a credential; nothing passes`);
    }
    if (known.has(id)) {
      return refuse(`groundedAnswer trap ${trapId} repeats source id "${id}" — source ids are unique; nothing passes`);
    }
    known.add(id);
    sourceIds.push(id);
    if (entry.title !== undefined &&
        (typeof entry.title !== "string" || entry.title.length > MAX_GROUNDED_SOURCE_TITLE_CHARS)) {
      return refuse(`groundedAnswer source "${id}" trap ${trapId} title must be a string of at most ${MAX_GROUNDED_SOURCE_TITLE_CHARS} chars; nothing passes`);
    }
    if (entry.text !== undefined &&
        (typeof entry.text !== "string" || entry.text.length > MAX_GROUNDED_SOURCE_TEXT_CHARS)) {
      return refuse(`groundedAnswer source "${id}" trap ${trapId} text must be a string of at most ${MAX_GROUNDED_SOURCE_TEXT_CHARS} chars; nothing passes`);
    }
  }
  if (!Array.isArray(arg.claims) || arg.claims.length === 0 ||
      arg.claims.length > MAX_GROUNDED_CLAIMS) {
    return refuse(`groundedAnswer trap ${trapId} claims must be an array of 1-${MAX_GROUNDED_CLAIMS} claims; nothing passes`);
  }
  const claims: { text: string; sourceIds: string[] }[] = [];
  for (let i = 0; i < arg.claims.length; i++) {
    const entry = arg.claims[i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return refuse(`groundedAnswer trap ${trapId} claim ${i} is a non-object — each claim is {text, sourceIds}; nothing passes`);
    }
    const badClaimField = unknownField(entry, ["text", "sourceIds"]);
    if (badClaimField) {
      return refuse(isSecretStateKey(badClaimField)
        ? `groundedAnswer trap ${trapId} claim ${i} carries secret-named field "${badClaimField}" — secrets never cross a groundedAnswer trap; nothing passes`
        : `groundedAnswer trap ${trapId} claim ${i} carries unknown field "${badClaimField}" — allowed claim fields are text, sourceIds; nothing passes`);
    }
    if (typeof entry.text !== "string" || entry.text.length === 0 ||
        entry.text.length > MAX_GROUNDED_CLAIM_CHARS) {
      return refuse(`groundedAnswer trap ${trapId} claim ${i} text must be a non-empty string of at most ${MAX_GROUNDED_CLAIM_CHARS} chars; nothing passes`);
    }
    if (!Array.isArray(entry.sourceIds) ||
        entry.sourceIds.length > MAX_GROUNDED_CLAIM_SOURCE_IDS ||
        entry.sourceIds.some((s: unknown) => typeof s !== "string" ||
          (s as string).length > MAX_GROUNDED_SOURCE_ID_CHARS ||
          !GROUNDED_SOURCE_ID_RE.test(s as string))) {
      return refuse(`groundedAnswer trap ${trapId} claim ${i} sourceIds must be an array of at most ${MAX_GROUNDED_CLAIM_SOURCE_IDS} source id strings; nothing passes`);
    }
    claims.push({ text: entry.text, sourceIds: [...new Set<string>(entry.sourceIds)] });
  }
  const uncitedClaimIndexes: number[] = [];
  const unknownSourceIds: string[] = [];
  let citedCount = 0;
  claims.forEach((claim, i) => {
    let cited = false;
    for (const id of claim.sourceIds) {
      if (known.has(id)) cited = true;
      else if (!unknownSourceIds.includes(id)) unknownSourceIds.push(id);
    }
    if (cited) citedCount++;
    else uncitedClaimIndexes.push(i);
  });
  const citedRatio = citedCount / claims.length;
  const answerHash = sha256Hex(answer);
  const claimsHash = sha256Hex(canonicalJson(claims));
  const record = {
    claimCount: claims.length, citedCount, citedRatio, minCitedRatio,
    sourceCount: sourceIds.length, sources: sourceIds,
    uncitedClaimIndexes, unknownSourceIds, answerHash, claimsHash,
  };
  const journalOnce = (event: any): void => {
    if (!host.journal(runId).some((e) => e.event === event.event && e.trapId === trapId)) {
      host.journalEvent(runId, event);
    }
  };
  const value = (overridden: boolean) => ({
    answer, claims, citedRatio, sources: sourceIds,
    overridden, uncitedClaimIndexes, unknownSourceIds,
  });
  if (unknownSourceIds.length === 0 && citedRatio >= minCitedRatio) {
    journalOnce({ event: "grounded-answer-checked", runId, trapId, ...record });
    return { value: value(false) };
  }
  const detail = `uncited claim indexes [${uncitedClaimIndexes.join(", ")}], ` +
    `unknown source ids [${unknownSourceIds.join(", ")}], ` +
    `cited ratio ${citedRatio} (minCitedRatio ${minCitedRatio}) ` +
    `(${citedCount}/${claims.length} claims cited)`;
  const journal = host.journal(runId);
  if (journal.some((e) => e.event === "grounded-answer-overridden" && e.trapId === trapId)) {
    return { value: value(true) };
  }
  const delivered = host.takeGateAnswer(runId);
  const parkedAnswer = delivered.found
    ? (typeof delivered.value === "string" ? delivered.value : (delivered.value as any)?.answer)
    : undefined;
  if (parkedAnswer === "override") {
    journalOnce({ event: "grounded-answer-overridden", runId, trapId, ...record });
    return { value: value(true) };
  }
  if (parkedAnswer === "fail" || arg.onFail === "throw") {
    journalOnce({ event: "grounded-answer-failed", runId, trapId, ...record });
    return {
      throw: {
        name: "GroundedAnswerParked",
        message: `groundedAnswer trap ${trapId} for run ${runId} is not grounded: ${detail} — the answer does not pass uncited`,
      },
    };
  }
  if (delivered.found) {
    return refuse(`groundedAnswer trap ${trapId} parked answer ${JSON.stringify(delivered.value)} is neither "override" nor "fail" — answer with: agentts inbox resume ${runId} '{"answer":"override"}'`);
  }
  journalOnce({
    event: "grounded-answer-parked", runId, trapId, ...record,
    question: `Grounded answer not grounded: ${detail} — override or fail?`,
    options: ["override", "fail"],
  });
  return HOLD;
}

// -------------------------------------------------- approval-escalation
export const MAX_APPROVAL_QUESTION_CHARS = 4_096;
export const MAX_APPROVAL_CHAIN = 16;
export const MAX_APPROVAL_NAME_CHARS = 64;
export const MAX_APPROVAL_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000;
/** One approvalEscalation trap (2026-12-23c slice 4) — see
 * agentts.ts approvalEscalation(). Parks held; the current
 * approver is chain[min(last, floor(elapsed/escalateAfterMs))]
 * derived from the journaled approval-parked requestedAtMs,
 * so escalation survives process exits and a queue-run sweep
 * (host.ts) re-drives held approvals past their wakeAtMs.
 * Expiry wins over a late queued answer (discarded, named).
 * Events carry chain + approver + level + question hash +
 * instants — the question text lives only in the inbox
 * question field of parked/escalated events. */
export function resolveApprovalEscalationTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer | typeof HOLD {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "ApprovalRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`approvalEscalation trap ${trapId} for run ${runId} carries a non-object spec — approvalEscalation is {question, chain, escalateAfterMs, expiresAfterMs, onExpire?}; nothing asked`);
  }
  const allowed = ["question", "chain", "escalateAfterMs", "expiresAfterMs", "onExpire"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `approvalEscalation trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross an approvalEscalation trap (they would journal); nothing asked`
      : `approvalEscalation trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing asked`);
  }
  if (arg.onExpire !== undefined && arg.onExpire !== "throw" && arg.onExpire !== "reject") {
    return refuse(`approvalEscalation trap ${trapId} carries onExpire ${JSON.stringify(arg.onExpire)?.slice(0, 40)} — onExpire must be "throw" or "reject"; nothing asked`);
  }
  const question = arg.question;
  if (typeof question !== "string" || question.length === 0 ||
      question.length > MAX_APPROVAL_QUESTION_CHARS) {
    return refuse(`approvalEscalation trap ${trapId} question must be a non-empty string of at most ${MAX_APPROVAL_QUESTION_CHARS} chars; nothing asked`);
  }
  if (!Array.isArray(arg.chain) || arg.chain.length === 0 ||
      arg.chain.length > MAX_APPROVAL_CHAIN) {
    return refuse(`approvalEscalation trap ${trapId} chain must be an array of 1-${MAX_APPROVAL_CHAIN} approver names; nothing asked`);
  }
  const chain: string[] = [];
  for (const name of arg.chain) {
    if (typeof name !== "string" || name.length > MAX_APPROVAL_NAME_CHARS ||
        !AGENT_NAME_RE.test(name)) {
      return refuse(`approvalEscalation trap ${trapId} carries an invalid approver name — a name must match ${AGENT_NAME_RE} and be at most ${MAX_APPROVAL_NAME_CHARS} chars; nothing asked`);
    }
    if (isSecretStateKey(name)) {
      return refuse(`approvalEscalation trap ${trapId} approver "${name}" is secret-named — name the approver, never a credential; nothing asked`);
    }
    if (chain.includes(name)) {
      return refuse(`approvalEscalation trap ${trapId} repeats approver "${name}" — chain names are unique; nothing asked`);
    }
    chain.push(name);
  }
  for (const field of ["escalateAfterMs", "expiresAfterMs"] as const) {
    const v = arg[field];
    if (!Number.isInteger(v) || v < 1 || v > MAX_APPROVAL_INTERVAL_MS) {
      return refuse(`approvalEscalation trap ${trapId} carries ${field} ${JSON.stringify(v)?.slice(0, 40)} — ${field} must be an integer in [1, ${MAX_APPROVAL_INTERVAL_MS}] ms; nothing asked`);
    }
  }
  if (chain.length > 1 && arg.expiresAfterMs <= arg.escalateAfterMs) {
    return refuse(`approvalEscalation trap ${trapId} expiresAfterMs ${arg.expiresAfterMs} does not outlive escalateAfterMs ${arg.expiresAfterMs} — with a chain of ${chain.length} the approval would expire before it could escalate; nothing asked`);
  }
  const journal = host.journal(runId);
  const settled = journal.find((e) =>
    (e.event === "approval-approved" || e.event === "approval-rejected" ||
     e.event === "approval-expired") && e.trapId === trapId);
  const parked = journal.find((e) => e.event === "approval-parked" && e.trapId === trapId);
  const now = Date.now();
  const requestedAtMs = parked && Number.isFinite(parked.requestedAtMs)
    ? parked.requestedAtMs : now;
  const expiresAtMs = requestedAtMs + arg.expiresAfterMs;
  const elapsedMs = Math.max(0, now - requestedAtMs);
  const level = Math.min(chain.length - 1, Math.floor(elapsedMs / arg.escalateAfterMs));
  const approver = chain[level];
  const questionHash = sha256Hex(question);
  const record = {
    chain, level, approver, escalations: level, questionHash,
    requestedAtMs, expiresAtMs,
    escalateAfterMs: arg.escalateAfterMs, expiresAfterMs: arg.expiresAfterMs,
  };
  const result = (approved: boolean, expired: boolean, rejected: boolean) => ({
    approved, approver, level, escalations: level, expired, rejected,
    chain, questionHash,
    requestedAt: new Date(requestedAtMs).toISOString(),
    decidedAt: new Date(now).toISOString(),
  });
  if (settled) {
    if (settled.event === "approval-approved") return { value: result(true, false, false) };
    if (settled.event === "approval-rejected") return { value: result(false, false, true) };
    if (arg.onExpire === "reject") return { value: result(false, true, false) };
    return { throw: { name: "ApprovalExpired", message: settled.message } };
  }
  const journalOnce = (event: any): void => {
    if (!host.journal(runId).some((e) =>
      e.event === event.event && e.trapId === trapId &&
      (event.event !== "approval-escalated" || e.level === event.level))) {
      host.journalEvent(runId, event);
    }
  };
  const ask = (lvl: number) =>
    `Approval needed from ${chain[lvl]} (level ${lvl} of ${chain.length - 1}, chain ${chain.join(" -> ")}): ${question} — approve or reject? (expires ${new Date(expiresAtMs).toISOString()})`;
  if (!parked) {
    journalOnce({
      event: "approval-parked", runId, trapId, ...record, level: 0,
      approver: chain[0], escalations: 0,
      wakeAtMs: Math.min(expiresAtMs,
        chain.length > 1 ? requestedAtMs + arg.escalateAfterMs : expiresAtMs),
      question: ask(0), options: ["approve", "reject"],
    });
    return HOLD;
  }
  for (let lvl = 1; lvl <= level; lvl++) {
    journalOnce({
      event: "approval-escalated", runId, trapId, ...record,
      level: lvl, approver: chain[lvl], escalations: lvl,
      fromApprover: chain[lvl - 1], toApprover: chain[lvl],
      wakeAtMs: Math.min(expiresAtMs,
        lvl < chain.length - 1 ? requestedAtMs + (lvl + 1) * arg.escalateAfterMs : expiresAtMs),
      question: ask(lvl), options: ["approve", "reject"],
    });
  }
  const delivered = host.takeGateAnswer(runId);
  const answer = delivered.found
    ? (typeof delivered.value === "string" ? delivered.value : (delivered.value as any)?.answer)
    : undefined;
  if (now >= expiresAtMs) {
    const message = `approvalEscalation trap ${trapId} for run ${runId} EXPIRED after ${arg.expiresAfterMs}ms with no decision (chain ${chain.join(" -> ")}, last approver ${approver} at level ${level}, expiresAt ${new Date(expiresAtMs).toISOString()}) — the approval did not pass`;
    journalOnce({
      event: "approval-expired", runId, trapId, ...record,
      elapsedMs, message,
      ...(delivered.found ? { lateAnswerDiscarded: String(answer ?? "unparseable") } : {}),
    });
    if (arg.onExpire === "reject") return { value: result(false, true, false) };
    return { throw: { name: "ApprovalExpired", message } };
  }
  if (answer === "approve" || answer === "reject") {
    journalOnce({
      event: answer === "approve" ? "approval-approved" : "approval-rejected",
      runId, trapId, ...record, elapsedMs,
    });
    return { value: result(answer === "approve", false, answer === "reject") };
  }
  if (delivered.found) {
    return refuse(`approvalEscalation trap ${trapId} parked answer ${JSON.stringify(delivered.value)} is neither "approve" nor "reject" — answer with: agentts inbox resume ${runId} '{"answer":"approve"}'`);
  }
  return HOLD;
}

// ----------------------------------------------------------- trace-span
export const MAX_TRACE_SPAN_NAME_CHARS = 128;
export const MAX_TRACE_SPAN_DEPTH = 32;
export const MAX_TRACE_SPAN_ATTRIBUTES = 32;
export const MAX_TRACE_SPAN_ATTR_KEY_CHARS = 64;
export const MAX_TRACE_SPAN_ATTR_VALUE_CHARS = 512;
export const TRACE_SPAN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:\/-]*$/;
export const TRACE_SPAN_ATTR_KEY_RE = /^[A-Za-z][A-Za-z0-9._-]*$/;
/** One traceSpan trap (2026-12-23c slice 5) — see agentts.ts
 * traceSpan(). Span state is derived from the run journal
 * (trace-span-started/-ended), so open spans survive kills
 * and depth/parent checks are exact. A start/end replayed
 * for the same trapId returns the journaled outcome and
 * journals nothing twice. */
export function resolveTraceSpanTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "TraceSpanRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`traceSpan trap ${trapId} for run ${runId} carries a non-object spec — traceSpan is {op: "start"|"end", name?, spanId?, parentSpanId?, status?, attributes?}; nothing recorded`);
  }
  const allowed = ["op", "name", "spanId", "parentSpanId", "status", "attributes"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `traceSpan trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a traceSpan trap (they would journal); nothing recorded`
      : `traceSpan trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing recorded`);
  }
  if (arg.op !== "start" && arg.op !== "end") {
    return refuse(`traceSpan trap ${trapId} carries op ${JSON.stringify(arg.op)?.slice(0, 40)} — op must be "start" or "end"; nothing recorded`);
  }
  const attributes: Record<string, string | number | boolean> = {};
  if (arg.attributes !== undefined) {
    if (!arg.attributes || typeof arg.attributes !== "object" || Array.isArray(arg.attributes) ||
        Object.keys(arg.attributes).length > MAX_TRACE_SPAN_ATTRIBUTES) {
      return refuse(`traceSpan trap ${trapId} attributes must be a flat object of at most ${MAX_TRACE_SPAN_ATTRIBUTES} entries; nothing recorded`);
    }
    for (const [k, v] of Object.entries(arg.attributes)) {
      if (isSecretStateKey(k)) {
        return refuse(`traceSpan trap ${trapId} attribute "${k}" is secret-named — secrets never cross a traceSpan trap (they would journal); nothing recorded`);
      }
      if (k.length > MAX_TRACE_SPAN_ATTR_KEY_CHARS || !TRACE_SPAN_ATTR_KEY_RE.test(k)) {
        return refuse(`traceSpan trap ${trapId} attribute key "${k.slice(0, 40)}" is invalid — a key must match ${TRACE_SPAN_ATTR_KEY_RE} and be at most ${MAX_TRACE_SPAN_ATTR_KEY_CHARS} chars; nothing recorded`);
      }
      if (typeof v === "string") {
        if (v.length > MAX_TRACE_SPAN_ATTR_VALUE_CHARS) {
          return refuse(`traceSpan trap ${trapId} attribute "${k}" string value exceeds ${MAX_TRACE_SPAN_ATTR_VALUE_CHARS} chars; nothing recorded`);
        }
      } else if (typeof v === "number") {
        if (!Number.isFinite(v)) {
          return refuse(`traceSpan trap ${trapId} attribute "${k}" number value must be finite; nothing recorded`);
        }
      } else if (typeof v !== "boolean") {
        return refuse(`traceSpan trap ${trapId} attribute "${k}" value must be a string, number, or boolean; nothing recorded`);
      }
      attributes[k] = v as string | number | boolean;
    }
  }
  const validId = (v: unknown): v is string =>
    typeof v === "string" && v.length <= MAX_TRACE_SPAN_NAME_CHARS && TRACE_SPAN_ID_RE.test(v);
  const journal = host.journal(runId);
  const started = new Map<string, any>();
  const ended = new Map<string, any>();
  for (const e of journal) {
    if (e.event === "trace-span-started") started.set(e.spanId, e);
    else if (e.event === "trace-span-ended") ended.set(e.spanId, e);
  }
  const now = Date.now();
  if (arg.op === "start") {
    if (arg.status !== undefined) {
      return refuse(`traceSpan trap ${trapId} start carries status — status belongs to op "end"; nothing recorded`);
    }
    const name = arg.name;
    if (!validId(name)) {
      return refuse(`traceSpan trap ${trapId} start name must match ${TRACE_SPAN_ID_RE} and be at most ${MAX_TRACE_SPAN_NAME_CHARS} chars; nothing recorded`);
    }
    if (isSecretStateKey(name)) {
      return refuse(`traceSpan trap ${trapId} span name "${name}" is secret-named — name the span, never a credential; nothing recorded`);
    }
    if (arg.spanId !== undefined && !validId(arg.spanId)) {
      return refuse(`traceSpan trap ${trapId} spanId must match ${TRACE_SPAN_ID_RE} and be at most ${MAX_TRACE_SPAN_NAME_CHARS} chars; nothing recorded`);
    }
    if (arg.spanId !== undefined && isSecretStateKey(arg.spanId)) {
      return refuse(`traceSpan trap ${trapId} spanId "${arg.spanId}" is secret-named — name the span, never a credential; nothing recorded`);
    }
    if (arg.parentSpanId !== undefined && !validId(arg.parentSpanId)) {
      return refuse(`traceSpan trap ${trapId} parentSpanId must match ${TRACE_SPAN_ID_RE} and be at most ${MAX_TRACE_SPAN_NAME_CHARS} chars; nothing recorded`);
    }
    const spanId = arg.spanId ?? `span-${sha256Hex(trapId).slice(0, 16)}`;
    const replay = journal.find((e) => e.event === "trace-span-started" && e.trapId === trapId);
    if (replay) {
      return { value: {
        spanId: replay.spanId, name: replay.name,
        parentSpanId: replay.parentSpanId ?? null, depth: replay.depth,
        status: "open", startedAt: new Date(replay.startedAtMs).toISOString(),
        endedAt: null, durationMs: null, attributes: replay.attributes ?? {},
      } };
    }
    if (started.has(spanId)) {
      return refuse(`traceSpan trap ${trapId} spanId "${spanId}" already started in run ${runId} — span ids are unique per run; nothing recorded`);
    }
    let depth = 0;
    const parentSpanId = arg.parentSpanId ?? null;
    if (parentSpanId !== null) {
      const parent = started.get(parentSpanId);
      if (!parent) {
        return refuse(`traceSpan trap ${trapId} parentSpanId "${parentSpanId}" names no started span in run ${runId} — start the parent first; nothing recorded`);
      }
      if (ended.has(parentSpanId)) {
        return refuse(`traceSpan trap ${trapId} parent span "${parentSpanId}" already ended — a child starts inside its parent, not after it; nothing recorded`);
      }
      depth = (parent.depth ?? 0) + 1;
      if (depth > MAX_TRACE_SPAN_DEPTH) {
        return refuse(`traceSpan trap ${trapId} depth ${depth} exceeds the cap ${MAX_TRACE_SPAN_DEPTH}; nothing recorded`);
      }
    }
    host.journalEvent(runId, {
      event: "trace-span-started", runId, trapId, spanId, name,
      parentSpanId, depth, attributes, startedAtMs: now,
    });
    return { value: {
      spanId, name, parentSpanId, depth, status: "open",
      startedAt: new Date(now).toISOString(), endedAt: null,
      durationMs: null, attributes,
    } };
  }
  // op === "end"
  if (arg.name !== undefined || arg.parentSpanId !== undefined) {
    return refuse(`traceSpan trap ${trapId} end carries name/parentSpanId — end is {op: "end", spanId, status?, attributes?}; nothing recorded`);
  }
  if (arg.status !== undefined && arg.status !== "ok" && arg.status !== "error") {
    return refuse(`traceSpan trap ${trapId} carries status ${JSON.stringify(arg.status)?.slice(0, 40)} — status must be "ok" or "error"; nothing recorded`);
  }
  if (!validId(arg.spanId)) {
    return refuse(`traceSpan trap ${trapId} end spanId must match ${TRACE_SPAN_ID_RE} and be at most ${MAX_TRACE_SPAN_NAME_CHARS} chars; nothing recorded`);
  }
  const spanId = arg.spanId;
  const replay = journal.find((e) => e.event === "trace-span-ended" && e.trapId === trapId);
  if (replay) {
    return { value: {
      spanId: replay.spanId, name: replay.name,
      parentSpanId: replay.parentSpanId ?? null, depth: replay.depth,
      status: replay.status, startedAt: new Date(replay.startedAtMs).toISOString(),
      endedAt: new Date(replay.endedAtMs).toISOString(),
      durationMs: replay.durationMs, attributes: replay.attributes ?? {},
    } };
  }
  const start = started.get(spanId);
  if (!start) {
    return refuse(`traceSpan trap ${trapId} end spanId "${spanId}" names no started span in run ${runId}; nothing recorded`);
  }
  if (ended.has(spanId)) {
    return refuse(`traceSpan trap ${trapId} span "${spanId}" already ended — a span ends exactly once; nothing recorded`);
  }
  const status = arg.status ?? "ok";
  const merged = { ...(start.attributes ?? {}), ...attributes };
  const durationMs = Math.max(0, now - start.startedAtMs);
  host.journalEvent(runId, {
    event: "trace-span-ended", runId, trapId, spanId, name: start.name,
    parentSpanId: start.parentSpanId ?? null, depth: start.depth ?? 0,
    status, attributes: merged, startedAtMs: start.startedAtMs,
    endedAtMs: now, durationMs,
  });
  return { value: {
    spanId, name: start.name, parentSpanId: start.parentSpanId ?? null,
    depth: start.depth ?? 0, status,
    startedAt: new Date(start.startedAtMs).toISOString(),
    endedAt: new Date(now).toISOString(), durationMs, attributes: merged,
  } };
}

// ------------------------------------------------------------- feedback
export const MAX_FEEDBACK_OUTPUT_CHARS = 32_768;
export const MAX_FEEDBACK_PROMPT_CHARS = 1_024;
export const MAX_FEEDBACK_COMMENT_CHARS = 4_096;
export const MAX_FEEDBACK_BY_CHARS = 64;
/** Validate a human feedback answer against the declared
 * scale — shared by the resolver (queued answers) and
 * Host.deliverFeedback (the `feedback give` verb, validated
 * before anything queues). Throws AgentTrapRefusal named. */
export function validateFeedbackAnswer(
  input: any, minRating: number, maxRating: number,
): { rating: number; comment: string; by: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new AgentTrapRefusal(
      `feedback answer must be {rating, comment?, by?} — give it with: agentts feedback give <runId> --rating N`,
    );
  }
  const bad = unknownField(input, ["answer", "rating", "comment", "by"]);
  if (bad) {
    throw new AgentTrapRefusal(isSecretStateKey(bad)
      ? `feedback answer carries secret-named field "${bad}" — secrets never cross a feedback trap (they would journal)`
      : `feedback answer carries unknown field "${bad}" — allowed fields are rating, comment, by`);
  }
  const rating = input.rating;
  if (!Number.isInteger(rating) || rating < minRating || rating > maxRating) {
    throw new AgentTrapRefusal(
      `feedback rating ${JSON.stringify(rating)?.slice(0, 40)} is outside the declared scale [${minRating}, ${maxRating}] (integer) — nothing recorded`,
    );
  }
  const comment = input.comment === undefined ? "" : input.comment;
  if (typeof comment !== "string" || comment.length > MAX_FEEDBACK_COMMENT_CHARS) {
    throw new AgentTrapRefusal(
      `feedback comment must be a string of at most ${MAX_FEEDBACK_COMMENT_CHARS} chars — nothing recorded`,
    );
  }
  const by = input.by === undefined ? "operator" : input.by;
  if (typeof by !== "string" || by.length > MAX_FEEDBACK_BY_CHARS || !AGENT_NAME_RE.test(by)) {
    throw new AgentTrapRefusal(
      `feedback by-name must match ${AGENT_NAME_RE} and be at most ${MAX_FEEDBACK_BY_CHARS} chars — nothing recorded`,
    );
  }
  if (isSecretStateKey(by)) {
    throw new AgentTrapRefusal(
      `feedback by-name "${by}" is secret-named — name the human, never a credential; nothing recorded`,
    );
  }
  return { rating, comment, by };
}
/** One feedback trap (2026-12-23c slice 6) — see agentts.ts
 * feedback(). Parks held (feedback-parked, output hash
 * only); a validated human answer journals
 * feedback-recorded against that hash and resumes. A
 * recorded event replayed after a kill returns the same
 * result and journals nothing twice. */
export function resolveFeedbackTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer | typeof HOLD {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "FeedbackRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`feedback trap ${trapId} for run ${runId} carries a non-object spec — feedback is {output, prompt?, minRating?, maxRating?}; nothing recorded`);
  }
  const allowed = ["output", "prompt", "minRating", "maxRating"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `feedback trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a feedback trap (they would journal); nothing recorded`
      : `feedback trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing recorded`);
  }
  const output = arg.output;
  if (typeof output !== "string" || output.length === 0 ||
      output.length > MAX_FEEDBACK_OUTPUT_CHARS) {
    return refuse(`feedback trap ${trapId} output must be a non-empty string of at most ${MAX_FEEDBACK_OUTPUT_CHARS} chars; nothing recorded`);
  }
  if (arg.prompt !== undefined &&
      (typeof arg.prompt !== "string" || arg.prompt.length > MAX_FEEDBACK_PROMPT_CHARS)) {
    return refuse(`feedback trap ${trapId} prompt must be a string of at most ${MAX_FEEDBACK_PROMPT_CHARS} chars; nothing recorded`);
  }
  const minRating = arg.minRating === undefined ? 1 : arg.minRating;
  const maxRating = arg.maxRating === undefined ? 5 : arg.maxRating;
  if (!Number.isInteger(minRating) || !Number.isInteger(maxRating) ||
      minRating < 0 || maxRating > 100 || minRating >= maxRating) {
    return refuse(`feedback trap ${trapId} scale [${JSON.stringify(arg.minRating)?.slice(0, 20)}, ${JSON.stringify(arg.maxRating)?.slice(0, 20)}] is invalid — minRating/maxRating are integers with 0 <= min < max <= 100; nothing recorded`);
  }
  const outputHash = sha256Hex(output);
  const feedbackId = `feedback-${sha256Hex(trapId).slice(0, 16)}`;
  const journal = host.journal(runId);
  const recorded = journal.find((e) => e.event === "feedback-recorded" && e.trapId === trapId);
  if (recorded) {
    return { value: {
      feedbackId, rating: recorded.rating, comment: recorded.comment ?? "",
      by: recorded.by ?? "operator", outputHash, minRating, maxRating,
    } };
  }
  const parked = journal.find((e) => e.event === "feedback-parked" && e.trapId === trapId);
  if (!parked) {
    host.journalEvent(runId, {
      event: "feedback-parked", runId, trapId, feedbackId,
      outputHash, outputChars: output.length, minRating, maxRating,
      question: `${arg.prompt ?? "Rate this output"} (rating ${minRating}-${maxRating}, output sha256 ${outputHash.slice(0, 12)}…) — answer with: agentts feedback give ${runId} --rating N [--comment C] [--by NAME]`,
      options: ["feedback"],
    });
    return HOLD;
  }
  const delivered = host.takeGateAnswer(runId);
  if (!delivered.found) return HOLD;
  let answer: { rating: number; comment: string; by: string };
  try {
    answer = validateFeedbackAnswer(delivered.value, minRating, maxRating);
  } catch (e) {
    return refuse(`feedback trap ${trapId} for run ${runId}: ${e instanceof Error ? e.message : String(e)}`);
  }
  host.journalEvent(runId, {
    event: "feedback-recorded", runId, trapId, feedbackId,
    outputHash, outputChars: output.length, minRating, maxRating, ...answer,
  });
  return { value: { feedbackId, ...answer, outputHash, minRating, maxRating } };
}

// ----------------------------------------------------------- agent-plan
export const MAX_PLAN_STEPS = 128;
export const MAX_PLAN_STEP_ID_CHARS = 64;
export const MAX_PLAN_STEP_TITLE_CHARS = 512;
export const MAX_PLAN_NAME_CHARS = 128;
export const MAX_PLAN_NOTE_CHARS = 1_024;
export const PLAN_STEP_STATUSES = ["pending", "in_progress", "done", "blocked", "skipped"] as const;
const PLAN_TRANSITIONS: Record<string, string[]> = {
  pending: ["in_progress", "done", "blocked", "skipped"],
  in_progress: ["done", "blocked", "pending", "skipped"],
  blocked: ["in_progress", "pending", "skipped"],
  done: [],
  skipped: [],
};
interface PlanState {
  planId: string;
  name: string | null;
  steps: { id: string; title: string; status: string; note?: string }[];
}
function planResult(plan: PlanState): any {
  const counts: Record<string, number> = {
    pending: 0, in_progress: 0, done: 0, blocked: 0, skipped: 0,
    total: plan.steps.length,
  };
  for (const s of plan.steps) counts[s.status] = (counts[s.status] ?? 0) + 1;
  return {
    planId: plan.planId, name: plan.name,
    steps: plan.steps.map((s) => ({ ...s })),
    counts,
    complete: plan.steps.every((s) => s.status === "done" || s.status === "skipped"),
  };
}
/** One agentPlan trap (2026-12-23c slice 7) — see agentts.ts
 * agentPlan(). Plan state is derived from the run journal
 * (plan-created/-updated), so it survives SIGKILL exactly
 * and a replayed create/update journals nothing twice. */
export function resolveAgentPlanTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "PlanRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`agentPlan trap ${trapId} for run ${runId} carries a non-object spec — agentPlan is {op: "create"|"update"|"get", name?, planId?, steps?, stepId?, status?, note?}; nothing changed`);
  }
  const allowed = ["op", "name", "planId", "steps", "stepId", "status", "note"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `agentPlan trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross an agentPlan trap (they would journal); nothing changed`
      : `agentPlan trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing changed`);
  }
  if (arg.op !== "create" && arg.op !== "update" && arg.op !== "get") {
    return refuse(`agentPlan trap ${trapId} carries op ${JSON.stringify(arg.op)?.slice(0, 40)} — op must be "create", "update", or "get"; nothing changed`);
  }
  if (arg.planId !== undefined &&
      (typeof arg.planId !== "string" || arg.planId.length > MAX_PLAN_NAME_CHARS ||
       !TRACE_SPAN_ID_RE.test(arg.planId))) {
    return refuse(`agentPlan trap ${trapId} planId must match ${TRACE_SPAN_ID_RE} and be at most ${MAX_PLAN_NAME_CHARS} chars; nothing changed`);
  }
  if (arg.planId !== undefined && isSecretStateKey(arg.planId)) {
    return refuse(`agentPlan trap ${trapId} planId "${arg.planId}" is secret-named — name the plan, never a credential; nothing changed`);
  }
  // Derive plan state from the journal.
  const journal = host.journal(runId);
  const plans = new Map<string, PlanState>();
  let latestPlanId: string | null = null;
  for (const e of journal) {
    if (e.event === "plan-created") {
      plans.set(e.planId, {
        planId: e.planId, name: e.name ?? null,
        steps: (e.steps ?? []).map((s: any) => ({ ...s })),
      });
      latestPlanId = e.planId;
    } else if (e.event === "plan-updated") {
      const plan = plans.get(e.planId);
      const step = plan?.steps.find((s) => s.id === e.stepId);
      if (plan && step) {
        step.status = e.to;
        if (e.note !== undefined) step.note = e.note;
      }
    }
  }
  const replayed = journal.find((e) =>
    (e.event === "plan-created" || e.event === "plan-updated") && e.trapId === trapId);
  if (replayed && arg.op !== "get") {
    const plan = plans.get(replayed.planId);
    if (plan) return { value: planResult(plan) };
  }
  if (arg.op === "create") {
    if (arg.stepId !== undefined || arg.status !== undefined || arg.note !== undefined) {
      return refuse(`agentPlan trap ${trapId} create carries stepId/status/note — create is {op: "create", name?, planId?, steps}; nothing changed`);
    }
    if (arg.name !== undefined &&
        (typeof arg.name !== "string" || arg.name.length === 0 ||
         arg.name.length > MAX_PLAN_NAME_CHARS)) {
      return refuse(`agentPlan trap ${trapId} name must be a non-empty string of at most ${MAX_PLAN_NAME_CHARS} chars; nothing changed`);
    }
    if (!Array.isArray(arg.steps) || arg.steps.length === 0 ||
        arg.steps.length > MAX_PLAN_STEPS) {
      return refuse(`agentPlan trap ${trapId} steps must be an array of 1-${MAX_PLAN_STEPS} steps; nothing changed`);
    }
    const steps: PlanState["steps"] = [];
    const seen = new Set<string>();
    for (const entry of arg.steps) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return refuse(`agentPlan trap ${trapId} carries a non-object step — each step is {id, title, status?}; nothing changed`);
      }
      const badStep = unknownField(entry, ["id", "title", "status"]);
      if (badStep) {
        return refuse(isSecretStateKey(badStep)
          ? `agentPlan trap ${trapId} step carries secret-named field "${badStep}" — secrets never cross an agentPlan trap; nothing changed`
          : `agentPlan trap ${trapId} step carries unknown field "${badStep}" — allowed step fields are id, title, status; nothing changed`);
      }
      if (typeof entry.id !== "string" || entry.id.length > MAX_PLAN_STEP_ID_CHARS ||
          !TRACE_SPAN_ID_RE.test(entry.id)) {
        return refuse(`agentPlan trap ${trapId} carries a step with an invalid id — a step id must match ${TRACE_SPAN_ID_RE} and be at most ${MAX_PLAN_STEP_ID_CHARS} chars; nothing changed`);
      }
      if (isSecretStateKey(entry.id)) {
        return refuse(`agentPlan trap ${trapId} step id "${entry.id}" is secret-named — name the step, never a credential; nothing changed`);
      }
      if (seen.has(entry.id)) {
        return refuse(`agentPlan trap ${trapId} repeats step id "${entry.id}" — step ids are unique; nothing changed`);
      }
      seen.add(entry.id);
      if (typeof entry.title !== "string" || entry.title.length === 0 ||
          entry.title.length > MAX_PLAN_STEP_TITLE_CHARS) {
        return refuse(`agentPlan trap ${trapId} step "${entry.id}" title must be a non-empty string of at most ${MAX_PLAN_STEP_TITLE_CHARS} chars; nothing changed`);
      }
      const status = entry.status === undefined ? "pending" : entry.status;
      if (status !== "pending" && status !== "in_progress") {
        return refuse(`agentPlan trap ${trapId} step "${entry.id}" initial status ${JSON.stringify(entry.status)?.slice(0, 40)} — a step starts "pending" or "in_progress"; nothing changed`);
      }
      steps.push({ id: entry.id, title: entry.title, status });
    }
    const planId = arg.planId ?? `plan-${sha256Hex(trapId).slice(0, 16)}`;
    if (plans.has(planId)) {
      return refuse(`agentPlan trap ${trapId} planId "${planId}" already exists in run ${runId} — plan ids are unique per run; nothing changed`);
    }
    const plan: PlanState = { planId, name: arg.name ?? null, steps };
    host.journalEvent(runId, {
      event: "plan-created", runId, trapId, planId,
      name: plan.name, steps: steps.map((s) => ({ ...s })),
    });
    return { value: planResult(plan) };
  }
  // update / get
  if (arg.steps !== undefined || arg.name !== undefined) {
    return refuse(`agentPlan trap ${trapId} ${arg.op} carries steps/name — ${arg.op} is {op: "${arg.op}", planId?${arg.op === "update" ? ", stepId, status, note?" : ""}}; nothing changed`);
  }
  const planId = arg.planId ?? latestPlanId;
  if (planId === null || !plans.has(planId)) {
    return refuse(arg.planId !== undefined
      ? `agentPlan trap ${trapId} planId "${arg.planId}" names no plan in run ${runId} — create it first; nothing changed`
      : `agentPlan trap ${trapId} for run ${runId} has no plan yet — create one first; nothing changed`);
  }
  const plan = plans.get(planId)!;
  if (arg.op === "get") {
    if (arg.stepId !== undefined || arg.status !== undefined || arg.note !== undefined) {
      return refuse(`agentPlan trap ${trapId} get carries stepId/status/note — get is {op: "get", planId?}; nothing changed`);
    }
    return { value: planResult(plan) };
  }
  if (typeof arg.stepId !== "string" || arg.stepId.length > MAX_PLAN_STEP_ID_CHARS ||
      !TRACE_SPAN_ID_RE.test(arg.stepId)) {
    return refuse(`agentPlan trap ${trapId} update stepId must match ${TRACE_SPAN_ID_RE} and be at most ${MAX_PLAN_STEP_ID_CHARS} chars; nothing changed`);
  }
  if (!(PLAN_STEP_STATUSES as readonly string[]).includes(arg.status)) {
    return refuse(`agentPlan trap ${trapId} carries status ${JSON.stringify(arg.status)?.slice(0, 40)} — status must be one of ${PLAN_STEP_STATUSES.join(", ")}; nothing changed`);
  }
  if (arg.note !== undefined &&
      (typeof arg.note !== "string" || arg.note.length > MAX_PLAN_NOTE_CHARS)) {
    return refuse(`agentPlan trap ${trapId} note must be a string of at most ${MAX_PLAN_NOTE_CHARS} chars; nothing changed`);
  }
  const step = plan.steps.find((s) => s.id === arg.stepId);
  if (!step) {
    return refuse(`agentPlan trap ${trapId} stepId "${arg.stepId}" names no step in plan "${planId}" (steps: ${plan.steps.map((s) => s.id).join(", ")}); nothing changed`);
  }
  if (step.status === arg.status) {
    return refuse(`agentPlan trap ${trapId} step "${arg.stepId}" is already "${arg.status}" — an update moves a step; nothing changed`);
  }
  if (!PLAN_TRANSITIONS[step.status]?.includes(arg.status)) {
    return refuse(`agentPlan trap ${trapId} step "${arg.stepId}" is "${step.status}" (terminal) — it cannot move to "${arg.status}"; nothing changed`);
  }
  const from = step.status;
  step.status = arg.status;
  if (arg.note !== undefined) step.note = arg.note;
  host.journalEvent(runId, {
    event: "plan-updated", runId, trapId, planId, stepId: arg.stepId,
    from, to: arg.status,
    ...(arg.note !== undefined ? { note: arg.note } : {}),
    counts: planResult(plan).counts,
  });
  return { value: planResult(plan) };
}


// --------------------------------------------------------------- retrieval
export interface RetrieverRecord {
  name: string;
  cmd: string;
  args: string[];
  createdAt: string;
}
function retrieversPath(stateDir: string, namespace: string): string {
  return path.join(stateDir, "retrievers", `${namespace}.json`);
}
export function readRetrievers(stateDir: string, namespace: string): Record<string, RetrieverRecord> {
  const p = retrieversPath(stateDir, namespace);
  if (!fs.existsSync(p)) return {};
  let parsed: any;
  try {
    parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    throw new AgentTrapRefusal(
      `retriever registry ${p} is corrupt (${e instanceof Error ? e.message : String(e)}) — refusing to operate until it is repaired by hand; nothing run`,
    );
  }
  if (!parsed || parsed.v !== 1 || typeof parsed.retrievers !== "object" || parsed.retrievers === null || Array.isArray(parsed.retrievers)) {
    throw new AgentTrapRefusal(
      `retriever registry ${p} is malformed (expected {v:1, retrievers:{...}}) — refusing to operate until it is repaired by hand; nothing run`,
    );
  }
  const out: Record<string, RetrieverRecord> = {};
  for (const [name, rec] of Object.entries<any>(parsed.retrievers)) {
    if (!AGENT_NAME_RE.test(name) || !rec || typeof rec.cmd !== "string" || !rec.cmd ||
        !Array.isArray(rec.args) || rec.args.some((a: unknown) => typeof a !== "string")) {
      throw new AgentTrapRefusal(
        `retriever registry ${p} is malformed (retriever "${name}" is not {cmd, args[]}) — refusing to operate until it is repaired by hand; nothing run`,
      );
    }
    out[name] = { name, cmd: rec.cmd, args: rec.args, createdAt: typeof rec.createdAt === "string" ? rec.createdAt : "" };
  }
  return out;
}
function writeRetrievers(stateDir: string, namespace: string, retrievers: Record<string, RetrieverRecord>): void {
  fs.mkdirSync(path.dirname(retrieversPath(stateDir, namespace)), { recursive: true });
  atomicWriteFile(retrieversPath(stateDir, namespace), JSON.stringify({ v: 1, retrievers }, null, 1) + "\n");
}
export function addRetriever(stateDir: string, namespace: string, name: string, cmd: string, args: string[]): RetrieverRecord {
  if (!AGENT_NAME_RE.test(name) || name.length > 64) {
    throw new AgentTrapRefusal(`retriever refused: name ${JSON.stringify(name)} is invalid — a retriever name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing written`);
  }
  if (!cmd || cmd.length > 512 || /[\u0000-\u001f\u007f]/.test(cmd)) {
    throw new AgentTrapRefusal(`retriever refused: --cmd must be a non-empty command of at most 512 chars without control characters; nothing written`);
  }
  if (args.length > 64 || args.some((a) => a.length > 1024 || /[\u0000]/.test(a))) {
    throw new AgentTrapRefusal(`retriever refused: at most 64 --arg values of at most 1024 chars each; nothing written`);
  }
  const retrievers = readRetrievers(stateDir, namespace);
  if (retrievers[name]) {
    throw new AgentTrapRefusal(`retriever refused: retriever "${name}" already exists in namespace "${namespace}" — remove it first: agentts retriever remove ${name}; nothing written`);
  }
  if (Object.keys(retrievers).length >= 256) {
    throw new AgentTrapRefusal(`retriever refused: namespace "${namespace}" already holds 256 retrievers (the cap); nothing written`);
  }
  const rec: RetrieverRecord = { name, cmd, args, createdAt: new Date().toISOString() };
  retrievers[name] = rec;
  writeRetrievers(stateDir, namespace, retrievers);
  return rec;
}
export function removeRetriever(stateDir: string, namespace: string, name: string): RetrieverRecord {
  const retrievers = readRetrievers(stateDir, namespace);
  const rec = retrievers[name];
  if (!rec) {
    throw new AgentTrapRefusal(`retriever refused: no retriever ${JSON.stringify(name)} in namespace "${namespace}"; nothing written`);
  }
  delete retrievers[name];
  writeRetrievers(stateDir, namespace, retrievers);
  return rec;
}

/** Per-trap result store: a host trap whose result carries
 * payload the journal deliberately omits (hit text, a
 * delegated result) stores it here before journaling done,
 * so a SIGKILLed drive replays the exact result and the
 * work runs exactly once. Namespace-scoped, keyed by
 * sha256(runId + trapId); corrupt fails closed named. */
function trapResultPath(host: AgentTrapHost, kind: string, runId: string, trapId: string): string {
  return path.join(host.stateDir, "trap-results", kind, host.namespace,
    `${sha256Hex(`${runId}\n${trapId}`)}.json`);
}
export function readTrapResult(host: AgentTrapHost, kind: string, runId: string, trapId: string): any | null {
  const p = trapResultPath(host, kind, runId, trapId);
  if (!fs.existsSync(p)) return null;
  let parsed: any;
  try {
    parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    throw new AgentTrapRefusal(
      `${kind} result store ${p} is corrupt (${e instanceof Error ? e.message : String(e)}) — refusing until repaired by hand; nothing run`);
  }
  if (!parsed || parsed.v !== 1 || parsed.runId !== runId || parsed.trapId !== trapId || !("value" in parsed)) {
    throw new AgentTrapRefusal(
      `${kind} result store ${p} is malformed — refusing until repaired by hand; nothing run`);
  }
  return parsed.value;
}
export function writeTrapResult(host: AgentTrapHost, kind: string, runId: string, trapId: string, value: unknown): void {
  const p = trapResultPath(host, kind, runId, trapId);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  atomicWriteFile(p, JSON.stringify({ v: 1, runId, trapId, value }) + "\n");
}

export const MAX_RETRIEVAL_QUERY_CHARS = 4_096;
export const MAX_RETRIEVAL_HIT_TEXT_CHARS = 8_192;
function validRetrievalHits(hits: unknown, topK: number): string | null {
  if (!Array.isArray(hits)) return "hits is not an array";
  if (hits.length > topK) return `hits has ${hits.length} entries, more than topK ${topK}`;
  const seen = new Set<string>();
  for (const h of hits) {
    if (!h || typeof h !== "object" || Array.isArray(h)) return "a hit is not an object";
    const extra = unknownField(h, ["id", "score", "text", "title", "source"]);
    if (extra) return `a hit carries unknown field "${extra}"`;
    if (typeof h.id !== "string" || h.id.length > 128 || !TRACE_SPAN_ID_RE.test(h.id)) {
      return `a hit id ${JSON.stringify(h.id)?.slice(0, 40)} is invalid`;
    }
    if (seen.has(h.id)) return `hit id "${h.id}" repeats`;
    seen.add(h.id);
    if (typeof h.score !== "number" || !Number.isFinite(h.score)) {
      return `hit "${h.id}" score is not a finite number`;
    }
    if (typeof h.text !== "string" || h.text.length > MAX_RETRIEVAL_HIT_TEXT_CHARS) {
      return `hit "${h.id}" text must be a string of at most ${MAX_RETRIEVAL_HIT_TEXT_CHARS} chars`;
    }
    for (const k of ["title", "source"] as const) {
      if (h[k] !== undefined && (typeof h[k] !== "string" || h[k].length > 512)) {
        return `hit "${h.id}" ${k} must be a string of at most 512 chars`;
      }
    }
  }
  return null;
}
/** One retrieve trap (2026-12-23d slice 1) — see agentts.ts
 * retrieve(). Hits journal with source ids + scores only;
 * hit text lives in the per-trap result store so replay
 * after SIGKILL returns the exact hits, command run once. */
export function resolveRetrieveTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "RetrievalRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`retrieve trap ${trapId} for run ${runId} carries a non-object spec — retrieve is {retriever, query, topK?, minScore?, cache?, timeoutMs?}; nothing run`);
  }
  const allowed = ["retriever", "query", "topK", "minScore", "cache", "timeoutMs"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `retrieve trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a retrieval trap (they would journal; the registered retriever command owns its credentials); nothing run`
      : `retrieve trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing run`);
  }
  const retriever = arg.retriever;
  if (typeof retriever !== "string" || retriever.length > 64 || !AGENT_NAME_RE.test(retriever)) {
    return refuse(`retrieve trap ${trapId} for run ${runId} carries retriever ${JSON.stringify(retriever) ?? String(retriever)} — a retriever name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing run`);
  }
  if (isSecretStateKey(retriever)) {
    return refuse(`retrieve trap ${trapId} retriever "${retriever}" is secret-named — name the retriever, never a credential; nothing run`);
  }
  const query = arg.query;
  if (typeof query !== "string" || !query || query.length > MAX_RETRIEVAL_QUERY_CHARS) {
    return refuse(`retrieve "${retriever}" trap ${trapId} query must be a non-empty string of at most ${MAX_RETRIEVAL_QUERY_CHARS} chars; nothing run`);
  }
  const topK = arg.topK === undefined ? 5 : arg.topK;
  if (!Number.isInteger(topK) || topK < 1 || topK > 20) {
    return refuse(`retrieve "${retriever}" trap ${trapId} carries topK ${JSON.stringify(arg.topK)} — topK must be an integer in [1, 20]; nothing run`);
  }
  if (arg.minScore !== undefined &&
      (typeof arg.minScore !== "number" || !Number.isFinite(arg.minScore))) {
    return refuse(`retrieve "${retriever}" trap ${trapId} carries minScore ${JSON.stringify(arg.minScore)} — minScore must be a finite number; nothing run`);
  }
  if (arg.cache !== undefined && typeof arg.cache !== "boolean") {
    return refuse(`retrieve "${retriever}" trap ${trapId} carries cache ${JSON.stringify(arg.cache)} — cache must be a boolean; nothing run`);
  }
  const timeoutMs = arg.timeoutMs === undefined ? 60_000 : arg.timeoutMs;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) {
    return refuse(`retrieve "${retriever}" trap ${trapId} carries timeoutMs ${JSON.stringify(arg.timeoutMs)} — timeoutMs must be an integer in [1, 600000]; nothing run`);
  }
  const journal = host.journal(runId);
  if (journal.some((e) => e.event === "retrieval-done" && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "retrieval", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`retrieve "${retriever}" trap ${trapId} for run ${runId} journaled retrieval-done but its result store entry is missing — refusing to re-run the retriever; nothing run`);
  }
  let record: RetrieverRecord | undefined;
  try {
    record = readRetrievers(host.stateDir, host.namespace)[retriever];
  } catch (e) {
    return refuse(e instanceof Error ? e.message : String(e));
  }
  if (!record) {
    return refuse(`retrieve trap ${trapId} for run ${runId} names retriever "${retriever}", which is not registered in namespace "${host.namespace}" — register it first: agentts retriever add ${retriever} --cmd CMD; nothing run`);
  }
  const queryHash = sha256Hex(query);
  const request: Record<string, unknown> = { query, topK };
  if (arg.minScore !== undefined) request.minScore = arg.minScore;
  const cacheKey = sha256Hex(canonicalJson({
    namespace: host.namespace, retriever, cmd: record.cmd, args: record.args, request,
  }));
  const cachePath = path.join(host.stateDir, "retrieval-cache", host.namespace, `${cacheKey}.json`);
  const finish = (hits: any[], cacheHit: boolean, attempts: number, wallMs?: number): TrapAnswer => {
    const value = { retriever, query, hits, cacheHit, attempts };
    writeTrapResult(host, "retrieval", runId, trapId, value);
    host.journalEvent(runId, {
      event: "retrieval-done", runId, trapId, retriever, queryHash,
      queryChars: query.length, topK,
      ...(arg.minScore !== undefined ? { minScore: arg.minScore } : {}),
      cacheHit, attempts, ...(wallMs !== undefined ? { wallMs } : {}),
      hitCount: hits.length,
      hits: hits.map((h) => ({ id: h.id, score: h.score })),
    });
    return { value, ...(cacheHit ? { cacheHit: true, cacheKey } : {}) };
  };
  if (arg.cache === true && fs.existsSync(cachePath)) {
    try {
      const hit = JSON.parse(fs.readFileSync(cachePath, "utf8"));
      if (hit && hit.retriever === retriever && validRetrievalHits(hit.hits, topK) === null) {
        return finish(hit.hits, true, 0);
      }
      throw new Error("malformed cache entry");
    } catch {
      host.journalEvent(runId, {
        event: "retrieval-cache-corrupt", runId, trapId, retriever, cacheKey,
        detail: "cache entry unreadable/malformed — treated as a miss, retriever runs",
      });
    }
  }
  const started = Date.now();
  const r = spawnSync(record.cmd, record.args, {
    input: canonicalJson(request), encoding: "utf8", timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      AGENTTS_RETRIEVER: retriever, AGENTTS_NAMESPACE: host.namespace,
    },
  });
  const wallMs = Date.now() - started;
  let hits: any[] | undefined;
  let failure: string | null = null;
  if (r.error) {
    failure = (r.error as NodeJS.ErrnoException).code === "ETIMEDOUT"
      ? `timed out after ${timeoutMs}ms`
      : `spawn failed: ${r.error.message}`;
  } else if (r.status !== 0) {
    failure = `exit ${r.status}${r.signal ? ` signal ${r.signal}` : ""}${r.stderr ? `: ${String(r.stderr).slice(0, 300)}` : ""}`;
  } else {
    const stdout = String(r.stdout ?? "").trim();
    let parsed: any;
    try { parsed = JSON.parse(stdout); }
    catch { failure = `stdout is not JSON: ${stdout.slice(0, 200)}`; }
    if (failure === null) {
      const extra = parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? unknownField(parsed, ["hits"]) : null;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || extra) {
        failure = `stdout JSON is not {hits}${extra ? ` (unknown field "${extra}")` : ""}: ${stdout.slice(0, 200)}`;
      } else {
        const invalid = validRetrievalHits(parsed.hits, topK);
        if (invalid) failure = `stdout hits invalid: ${invalid}`;
        else hits = parsed.hits;
      }
    }
  }
  if (failure !== null || !hits) {
    host.journalEvent(runId, {
      event: "retrieval-failed", runId, trapId, retriever, queryHash, topK,
      wallMs, failure: failure ?? "no hits",
    });
    return {
      throw: {
        name: "RetrievalFailed",
        message: `retrieve "${retriever}" trap ${trapId} for run ${runId} failed: ${failure}`,
      },
    };
  }
  const kept = arg.minScore === undefined
    ? hits : hits.filter((h) => h.score >= arg.minScore);
  if (arg.cache === true) {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    atomicWriteFile(cachePath, JSON.stringify({
      retriever, cacheKey, hits: kept, cachedAt: new Date().toISOString(),
    }) + "\n");
  }
  return finish(kept, false, 1, wallMs);
}


// ------------------------------------------------------------ memory-recall
export interface MemoryRecord {
  memoryId: string;
  key: string | null;
  text: string;
  tags: string[];
  runId: string;
  trapId: string;
  createdAt: string;
}
function memoriesPath(stateDir: string, namespace: string): string {
  return path.join(stateDir, "memories", `${namespace}.json`);
}
export function readMemories(stateDir: string, namespace: string): MemoryRecord[] {
  const p = memoriesPath(stateDir, namespace);
  if (!fs.existsSync(p)) return [];
  let parsed: any;
  try {
    parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    throw new AgentTrapRefusal(
      `memory store ${p} is corrupt (${e instanceof Error ? e.message : String(e)}) — refusing to operate until it is repaired by hand; nothing stored`);
  }
  if (!parsed || parsed.v !== 1 || !Array.isArray(parsed.memories) ||
      parsed.memories.some((m: any) => !m || typeof m.memoryId !== "string" ||
        typeof m.text !== "string" || !Array.isArray(m.tags) ||
        typeof m.runId !== "string" || typeof m.trapId !== "string")) {
    throw new AgentTrapRefusal(
      `memory store ${p} is malformed (expected {v:1, memories:[...]}) — refusing to operate until it is repaired by hand; nothing stored`);
  }
  return parsed.memories.map((m: any) => ({
    memoryId: m.memoryId, key: typeof m.key === "string" ? m.key : null,
    text: m.text, tags: m.tags.filter((t: unknown) => typeof t === "string"),
    runId: m.runId, trapId: m.trapId,
    createdAt: typeof m.createdAt === "string" ? m.createdAt : "",
  }));
}
function writeMemories(stateDir: string, namespace: string, memories: MemoryRecord[]): void {
  fs.mkdirSync(path.dirname(memoriesPath(stateDir, namespace)), { recursive: true });
  atomicWriteFile(memoriesPath(stateDir, namespace),
    JSON.stringify({ v: 1, memories }, null, 1) + "\n");
}
export const MAX_MEMORY_TEXT_CHARS = 8_192;
export const MAX_MEMORIES_PER_NAMESPACE = 4_096;
function memoryTokens(s: string): Set<string> {
  return new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
}
/** One memoryRecall trap (2026-12-23d slice 2) — see
 * agentts.ts memoryRecall(). Namespace-scoped store;
 * recall ranks by token overlap, provenance journaled;
 * replayed remember/recall journal/store nothing twice. */
export function resolveMemoryRecallTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "MemoryRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`memoryRecall trap ${trapId} for run ${runId} carries a non-object spec — memoryRecall is {op: "remember", key?, text, tags?} or {op: "recall", query, topK?, minScore?}; nothing stored`);
  }
  const allowed = ["op", "key", "text", "tags", "query", "topK", "minScore"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `memoryRecall trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a memory trap (they would persist); nothing stored`
      : `memoryRecall trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing stored`);
  }
  if (arg.op !== "remember" && arg.op !== "recall") {
    return refuse(`memoryRecall trap ${trapId} carries op ${JSON.stringify(arg.op)?.slice(0, 40)} — op must be "remember" or "recall"; nothing stored`);
  }
  const journal = host.journal(runId);
  if (arg.op === "remember") {
    if (arg.query !== undefined || arg.topK !== undefined || arg.minScore !== undefined) {
      return refuse(`memoryRecall trap ${trapId} remember carries query/topK/minScore — remember is {op: "remember", key?, text, tags?}; nothing stored`);
    }
    if (arg.key !== undefined &&
        (typeof arg.key !== "string" || arg.key.length > 128 || !TRACE_SPAN_ID_RE.test(arg.key))) {
      return refuse(`memoryRecall trap ${trapId} key must match ${TRACE_SPAN_ID_RE} and be at most 128 chars; nothing stored`);
    }
    if (arg.key !== undefined && isSecretStateKey(arg.key)) {
      return refuse(`memoryRecall trap ${trapId} key "${arg.key}" is secret-named — name the memory, never a credential; nothing stored`);
    }
    if (typeof arg.text !== "string" || !arg.text || arg.text.length > MAX_MEMORY_TEXT_CHARS) {
      return refuse(`memoryRecall trap ${trapId} text must be a non-empty string of at most ${MAX_MEMORY_TEXT_CHARS} chars; nothing stored`);
    }
    const tags: string[] = arg.tags === undefined ? [] : arg.tags;
    if (!Array.isArray(tags) || tags.length > 16 ||
        tags.some((t) => typeof t !== "string" || t.length > 64 || !TRACE_SPAN_ID_RE.test(t))) {
      return refuse(`memoryRecall trap ${trapId} tags must be an array of at most 16 tags matching ${TRACE_SPAN_ID_RE}, each at most 64 chars; nothing stored`);
    }
    const secretTag = tags.find((t) => isSecretStateKey(t));
    if (secretTag) {
      return refuse(`memoryRecall trap ${trapId} tag "${secretTag}" is secret-named — tag the memory, never a credential; nothing stored`);
    }
    let memories: MemoryRecord[];
    try {
      memories = readMemories(host.stateDir, host.namespace);
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    const replay = memories.find((m) => m.runId === runId && m.trapId === trapId);
    if (replay) {
      return { value: { op: "remember", memoryId: replay.memoryId, key: replay.key, tags: replay.tags } };
    }
    if (arg.key !== undefined && memories.some((m) => m.key === arg.key)) {
      return refuse(`memoryRecall trap ${trapId} key "${arg.key}" already names a memory in namespace "${host.namespace}" — memory keys are unique per namespace; nothing stored`);
    }
    if (memories.length >= MAX_MEMORIES_PER_NAMESPACE) {
      return refuse(`memoryRecall trap ${trapId} namespace "${host.namespace}" already holds ${MAX_MEMORIES_PER_NAMESPACE} memories (the cap); nothing stored`);
    }
    const record: MemoryRecord = {
      memoryId: `mem-${sha256Hex(`${runId}\n${trapId}`).slice(0, 16)}`,
      key: arg.key ?? null, text: arg.text, tags,
      runId, trapId, createdAt: new Date().toISOString(),
    };
    memories.push(record);
    writeMemories(host.stateDir, host.namespace, memories);
    if (!journal.some((e) => e.event === "memory-remembered" && e.trapId === trapId)) {
      host.journalEvent(runId, {
        event: "memory-remembered", runId, trapId, memoryId: record.memoryId,
        key: record.key, textHash: sha256Hex(arg.text), textChars: arg.text.length, tags,
      });
    }
    return { value: { op: "remember", memoryId: record.memoryId, key: record.key, tags } };
  }
  // recall
  if (arg.key !== undefined || arg.text !== undefined || arg.tags !== undefined) {
    return refuse(`memoryRecall trap ${trapId} recall carries key/text/tags — recall is {op: "recall", query, topK?, minScore?}; nothing recalled`);
  }
  if (typeof arg.query !== "string" || !arg.query || arg.query.length > MAX_RETRIEVAL_QUERY_CHARS) {
    return refuse(`memoryRecall trap ${trapId} query must be a non-empty string of at most ${MAX_RETRIEVAL_QUERY_CHARS} chars; nothing recalled`);
  }
  const topK = arg.topK === undefined ? 5 : arg.topK;
  if (!Number.isInteger(topK) || topK < 1 || topK > 20) {
    return refuse(`memoryRecall trap ${trapId} carries topK ${JSON.stringify(arg.topK)} — topK must be an integer in [1, 20]; nothing recalled`);
  }
  if (arg.minScore !== undefined &&
      (typeof arg.minScore !== "number" || !Number.isFinite(arg.minScore) ||
       arg.minScore < 0 || arg.minScore > 1)) {
    return refuse(`memoryRecall trap ${trapId} carries minScore ${JSON.stringify(arg.minScore)} — minScore must be a number in [0, 1]; nothing recalled`);
  }
  if (journal.some((e) => e.event === "memory-recalled" && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "memory-recall", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`memoryRecall trap ${trapId} for run ${runId} journaled memory-recalled but its result store entry is missing — refusing to re-recall; nothing recalled`);
  }
  let memories: MemoryRecord[];
  try {
    memories = readMemories(host.stateDir, host.namespace);
  } catch (e) {
    return refuse(e instanceof Error ? e.message : String(e));
  }
  const queryTokens = memoryTokens(arg.query);
  if (queryTokens.size === 0) {
    return refuse(`memoryRecall trap ${trapId} query ${JSON.stringify(arg.query.slice(0, 40))} carries no searchable tokens; nothing recalled`);
  }
  const minScore = arg.minScore ?? 0;
  const hits = memories
    .map((m) => {
      const tokens = memoryTokens(`${m.key ?? ""} ${m.text} ${m.tags.join(" ")}`);
      let matched = 0;
      for (const t of queryTokens) if (tokens.has(t)) matched++;
      return { m, score: matched / queryTokens.size };
    })
    .filter((h) => h.score > 0 && h.score >= minScore)
    .sort((a, b) => b.score - a.score ||
      a.m.createdAt.localeCompare(b.m.createdAt) ||
      a.m.memoryId.localeCompare(b.m.memoryId))
    .slice(0, topK)
    .map((h) => ({
      memoryId: h.m.memoryId, key: h.m.key, text: h.m.text, tags: h.m.tags,
      score: h.score, runId: h.m.runId, createdAt: h.m.createdAt,
    }));
  const value = { op: "recall", query: arg.query, hits };
  writeTrapResult(host, "memory-recall", runId, trapId, value);
  host.journalEvent(runId, {
    event: "memory-recalled", runId, trapId,
    queryHash: sha256Hex(arg.query), queryChars: arg.query.length, topK,
    ...(arg.minScore !== undefined ? { minScore: arg.minScore } : {}),
    hitCount: hits.length,
    hits: hits.map((h) => ({ memoryId: h.memoryId, runId: h.runId, score: h.score })),
  });
  return { value };
}


// ------------------------------------------------------------ budget-alert
/** Validate an operator budget raise against the parked
 * spend/caps; shared by the resolver (queued answer) and
 * Host.deliverBudgetRaise (the `budget-alert give` verb,
 * validated before anything queues). Throws
 * AgentTrapRefusal named. */
export function validateBudgetRaiseAnswer(
  input: any, parked: any,
): { raiseUsd: number | null; raiseTokens: number | null; by: string } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new AgentTrapRefusal(
      `budget raise answer must be {raiseUsd?, raiseTokens?, by?} — give it with: agentts budget-alert give <runId> --raise-usd N`,
    );
  }
  const bad = unknownField(input, ["answer", "raiseUsd", "raiseTokens", "by"]);
  if (bad) {
    throw new AgentTrapRefusal(isSecretStateKey(bad)
      ? `budget raise answer carries secret-named field "${bad}" — secrets never cross a budget trap (they would journal)`
      : `budget raise answer carries unknown field "${bad}" — allowed fields are raiseUsd, raiseTokens, by`);
  }
  const raiseUsd = input.raiseUsd === undefined || input.raiseUsd === null ? null : input.raiseUsd;
  const raiseTokens = input.raiseTokens === undefined || input.raiseTokens === null ? null : input.raiseTokens;
  if (raiseUsd === null && raiseTokens === null) {
    throw new AgentTrapRefusal(
      `budget raise needs --raise-usd N and/or --raise-tokens N — nothing queued`);
  }
  if (raiseUsd !== null &&
      (typeof raiseUsd !== "number" || !Number.isFinite(raiseUsd) || raiseUsd <= 0)) {
    throw new AgentTrapRefusal(
      `budget raise --raise-usd ${JSON.stringify(raiseUsd)?.slice(0, 40)} must be a positive number — nothing queued`);
  }
  if (raiseTokens !== null &&
      (!Number.isInteger(raiseTokens) || raiseTokens <= 0)) {
    throw new AgentTrapRefusal(
      `budget raise --raise-tokens ${JSON.stringify(raiseTokens)?.slice(0, 40)} must be a positive integer — nothing queued`);
  }
  const capUsd = typeof parked?.capUsd === "number" ? parked.capUsd : null;
  const capTokens = typeof parked?.capTokens === "number" ? parked.capTokens : null;
  const costUsd = typeof parked?.costUsd === "number" ? parked.costUsd : 0;
  const tokens = typeof parked?.tokens === "number" ? parked.tokens : 0;
  if (capUsd !== null && costUsd >= capUsd &&
      (raiseUsd === null || raiseUsd <= costUsd)) {
    throw new AgentTrapRefusal(
      `budget raise does not clear the park: spent $${costUsd} at cap $${capUsd} — --raise-usd must exceed $${costUsd} — nothing queued`);
  }
  if (capTokens !== null && tokens >= capTokens &&
      (raiseTokens === null || raiseTokens <= tokens)) {
    throw new AgentTrapRefusal(
      `budget raise does not clear the park: spent ${tokens} tokens at cap ${capTokens} — --raise-tokens must exceed ${tokens} — nothing queued`);
  }
  if (raiseUsd !== null && capUsd !== null && raiseUsd <= capUsd) {
    throw new AgentTrapRefusal(
      `budget raise --raise-usd ${raiseUsd} does not exceed the current cap $${capUsd} — nothing queued`);
  }
  if (raiseTokens !== null && capTokens !== null && raiseTokens <= capTokens) {
    throw new AgentTrapRefusal(
      `budget raise --raise-tokens ${raiseTokens} does not exceed the current cap ${capTokens} — nothing queued`);
  }
  const by = input.by === undefined ? "operator" : input.by;
  if (typeof by !== "string" || by.length > 64 || !AGENT_NAME_RE.test(by)) {
    throw new AgentTrapRefusal(
      `budget raise by-name must match ${AGENT_NAME_RE} and be at most 64 chars — nothing queued`);
  }
  if (isSecretStateKey(by)) {
    throw new AgentTrapRefusal(
      `budget raise by-name "${by}" is secret-named — name the human, never a credential; nothing queued`);
  }
  return { raiseUsd, raiseTokens, by };
}
/** One budgetAlert trap (2026-12-23d slice 3) — see
 * agentts.ts budgetAlert(). Warn crossings journal
 * budget-alert once per threshold; a hard cap parks held
 * (budget-parked) until a validated operator raise
 * journals budget-raised and resumes. State is derived
 * from the run journal, so SIGKILL cross-shift replays
 * exactly: a checked/raised trap returns its stored
 * result, a parked trap stays parked, nothing twice. */
export function resolveBudgetAlertTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer | typeof HOLD {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "BudgetRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`budgetAlert trap ${trapId} for run ${runId} carries a non-object spec — budgetAlert is {name?, costUsd?, tokens?, warnUsd?, capUsd?, warnTokens?, capTokens?}; nothing journaled`);
  }
  const allowed = ["name", "costUsd", "tokens", "warnUsd", "capUsd", "warnTokens", "capTokens"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `budgetAlert trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a budget trap (they would journal); nothing journaled`
      : `budgetAlert trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`budgetAlert trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`budgetAlert trap ${trapId} name "${name}" is secret-named — name the budget, never a credential; nothing journaled`);
  }
  const costUsd = arg.costUsd === undefined ? 0 : arg.costUsd;
  const tokens = arg.tokens === undefined ? 0 : arg.tokens;
  if (typeof costUsd !== "number" || !Number.isFinite(costUsd) || costUsd < 0) {
    return refuse(`budgetAlert "${name}" trap ${trapId} carries costUsd ${JSON.stringify(arg.costUsd)?.slice(0, 40)} — costUsd must be a non-negative number; nothing journaled`);
  }
  if (!Number.isInteger(tokens) || tokens < 0) {
    return refuse(`budgetAlert "${name}" trap ${trapId} carries tokens ${JSON.stringify(arg.tokens)?.slice(0, 40)} — tokens must be a non-negative integer; nothing journaled`);
  }
  const capUsd = arg.capUsd === undefined ? null : arg.capUsd;
  const capTokens = arg.capTokens === undefined ? null : arg.capTokens;
  const warnUsd = arg.warnUsd === undefined ? null : arg.warnUsd;
  const warnTokens = arg.warnTokens === undefined ? null : arg.warnTokens;
  if (capUsd === null && capTokens === null) {
    return refuse(`budgetAlert "${name}" trap ${trapId} declares no hard cap — give capUsd and/or capTokens; nothing journaled`);
  }
  if (capUsd !== null && (typeof capUsd !== "number" || !Number.isFinite(capUsd) || capUsd <= 0)) {
    return refuse(`budgetAlert "${name}" trap ${trapId} carries capUsd ${JSON.stringify(arg.capUsd)?.slice(0, 40)} — capUsd must be a positive number; nothing journaled`);
  }
  if (capTokens !== null && (!Number.isInteger(capTokens) || capTokens <= 0)) {
    return refuse(`budgetAlert "${name}" trap ${trapId} carries capTokens ${JSON.stringify(arg.capTokens)?.slice(0, 40)} — capTokens must be a positive integer; nothing journaled`);
  }
  if (warnUsd !== null && (capUsd === null || typeof warnUsd !== "number" ||
      !Number.isFinite(warnUsd) || warnUsd <= 0 || warnUsd >= capUsd)) {
    return refuse(`budgetAlert "${name}" trap ${trapId} warnUsd ${JSON.stringify(arg.warnUsd)?.slice(0, 40)} must be positive and below capUsd ${JSON.stringify(arg.capUsd)?.slice(0, 40)}; nothing journaled`);
  }
  if (warnTokens !== null && (capTokens === null || !Number.isInteger(warnTokens) ||
      warnTokens <= 0 || warnTokens >= capTokens)) {
    return refuse(`budgetAlert "${name}" trap ${trapId} warnTokens ${JSON.stringify(arg.warnTokens)?.slice(0, 40)} must be a positive integer below capTokens ${JSON.stringify(arg.capTokens)?.slice(0, 40)}; nothing journaled`);
  }
  const journal = host.journal(runId);
  // Replay: a settled check/raise returns its stored result.
  if (journal.some((e) =>
      (e.event === "budget-checked" || e.event === "budget-raised") && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "budget-alert", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`budgetAlert "${name}" trap ${trapId} for run ${runId} journaled a settled check but its result store entry is missing — refusing to re-check; nothing journaled`);
  }
  // Derive prior state for this budget name from the journal.
  let declared: any = null;
  let raisedCapUsd: number | null = null;
  let raisedCapTokens: number | null = null;
  let maxCostUsd = 0;
  let maxTokens = 0;
  const alerted = new Set<string>();
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "budget-checked" || e.event === "budget-parked" || e.event === "budget-raised") {
      if (!declared && e.declared) declared = e.declared;
      if (typeof e.costUsd === "number") maxCostUsd = Math.max(maxCostUsd, e.costUsd);
      if (typeof e.tokens === "number") maxTokens = Math.max(maxTokens, e.tokens);
    }
    if (e.event === "budget-raised") {
      if (typeof e.capUsd === "number") raisedCapUsd = e.capUsd;
      if (typeof e.capTokens === "number") raisedCapTokens = e.capTokens;
    }
    if (e.event === "budget-alert") alerted.add(e.kind);
  }
  const declaredNow = { warnUsd, capUsd, warnTokens, capTokens };
  if (declared && canonicalJson(declared) !== canonicalJson(declaredNow)) {
    return refuse(`budgetAlert "${name}" trap ${trapId} thresholds drift from the declared budget ${canonicalJson(declared)} — thresholds are fixed per run; only an operator raise (agentts budget-alert give) moves a cap; nothing journaled`);
  }
  const parked = journal.find((e) => e.event === "budget-parked" && e.trapId === trapId);
  if (!parked) {
    if (costUsd < maxCostUsd || tokens < maxTokens) {
      return refuse(`budgetAlert "${name}" trap ${trapId} spend decreases ($${costUsd}/${tokens} tokens after $${maxCostUsd}/${maxTokens}) — spend is cumulative and monotonic; nothing journaled`);
    }
  }
  const effCapUsd = raisedCapUsd ?? capUsd;
  const effCapTokens = raisedCapTokens ?? capTokens;
  const overUsd = effCapUsd !== null && costUsd >= effCapUsd;
  const overTokens = effCapTokens !== null && tokens >= effCapTokens;
  if (overUsd || overTokens) {
    if (!parked) {
      host.journalEvent(runId, {
        event: "budget-parked", runId, trapId, name, costUsd, tokens,
        capUsd: effCapUsd, capTokens: effCapTokens, declared: declaredNow,
        question: `budget "${name}" hard cap reached (spent $${costUsd} / ${tokens} tokens, cap $${effCapUsd ?? "—"} / ${effCapTokens ?? "—"} tokens) — raise it with: agentts budget-alert give ${runId} --raise-usd N --raise-tokens N`,
        options: ["budget-raise"],
      });
      return HOLD;
    }
    const delivered = host.takeGateAnswer(runId);
    if (!delivered.found) return HOLD;
    let answer: { raiseUsd: number | null; raiseTokens: number | null; by: string };
    try {
      answer = validateBudgetRaiseAnswer(delivered.value, parked);
    } catch (e) {
      return refuse(`budgetAlert "${name}" trap ${trapId} for run ${runId}: ${e instanceof Error ? e.message : String(e)}`);
    }
    const newCapUsd = answer.raiseUsd ?? effCapUsd;
    const newCapTokens = answer.raiseTokens ?? effCapTokens;
    const value = {
      name, status: "raised", costUsd, tokens,
      capUsd: newCapUsd, capTokens: newCapTokens, alerts: [] as string[],
    };
    writeTrapResult(host, "budget-alert", runId, trapId, value);
    host.journalEvent(runId, {
      event: "budget-raised", runId, trapId, name, costUsd, tokens,
      capUsd: newCapUsd, capTokens: newCapTokens, by: answer.by,
      declared: declaredNow,
    });
    return { value };
  }
  const alerts: string[] = [];
  if (warnUsd !== null && costUsd >= warnUsd && !alerted.has("warn-usd")) alerts.push("warn-usd");
  if (warnTokens !== null && tokens >= warnTokens && !alerted.has("warn-tokens")) alerts.push("warn-tokens");
  const status = (warnUsd !== null && costUsd >= warnUsd) ||
      (warnTokens !== null && tokens >= warnTokens) ? "warn" : "ok";
  const value = {
    name, status, costUsd, tokens,
    capUsd: effCapUsd, capTokens: effCapTokens, alerts,
  };
  writeTrapResult(host, "budget-alert", runId, trapId, value);
  for (const kind of alerts) {
    host.journalEvent(runId, {
      event: "budget-alert", runId, trapId, name, kind, costUsd, tokens,
      capUsd: effCapUsd, capTokens: effCapTokens,
      warnUsd, warnTokens,
    });
  }
  host.journalEvent(runId, {
    event: "budget-checked", runId, trapId, name, costUsd, tokens,
    capUsd: effCapUsd, capTokens: effCapTokens, status, alerts,
    declared: declaredNow,
  });
  return { value };
}


// --------------------------------------------------------------- checkpoint
export interface CheckpointRecord {
  name: string;
  state: unknown;
  stateHash: string;
  runId: string;
  trapId: string;
  createdAt: string;
  forkedFrom: string | null;
}
function checkpointDir(stateDir: string, namespace: string): string {
  return path.join(stateDir, "checkpoints", namespace);
}
function checkpointPath(stateDir: string, namespace: string, name: string): string {
  return path.join(checkpointDir(stateDir, namespace), `${name}.json`);
}
export function readCheckpoint(
  stateDir: string, namespace: string, name: string,
): CheckpointRecord | null {
  const p = checkpointPath(stateDir, namespace, name);
  if (!fs.existsSync(p)) return null;
  let parsed: any;
  try {
    parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    throw new AgentTrapRefusal(
      `checkpoint store ${p} is corrupt (${e instanceof Error ? e.message : String(e)}) — refusing until repaired by hand; nothing stored`);
  }
  if (!parsed || parsed.v !== 1 || parsed.name !== name || !("state" in parsed) ||
      typeof parsed.stateHash !== "string" || typeof parsed.runId !== "string" ||
      typeof parsed.trapId !== "string") {
    throw new AgentTrapRefusal(
      `checkpoint store ${p} is malformed — refusing until repaired by hand; nothing stored`);
  }
  return {
    name, state: parsed.state, stateHash: parsed.stateHash,
    runId: parsed.runId, trapId: parsed.trapId,
    createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : "",
    forkedFrom: typeof parsed.forkedFrom === "string" ? parsed.forkedFrom : null,
  };
}
export function listCheckpoints(stateDir: string, namespace: string): CheckpointRecord[] {
  const dir = checkpointDir(stateDir, namespace);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readCheckpoint(stateDir, namespace, f.slice(0, -5))!)
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name));
}
function writeCheckpoint(stateDir: string, namespace: string, rec: CheckpointRecord): void {
  fs.mkdirSync(checkpointDir(stateDir, namespace), { recursive: true });
  atomicWriteFile(checkpointPath(stateDir, namespace, rec.name),
    JSON.stringify({ v: 1, ...rec }, null, 1) + "\n");
}
function checkpointResult(op: string, rec: CheckpointRecord): any {
  return {
    op, name: rec.name, state: rec.state, stateHash: rec.stateHash,
    savedByRunId: rec.runId, createdAt: rec.createdAt, forkedFrom: rec.forkedFrom,
  };
}
/** One checkpoint trap (2026-12-23d slice 4) — see
 * agentts.ts checkpoint(). Namespace-scoped named state;
 * save/restore/fork journal hash + provenance only, the
 * state itself lives in the checkpoint store and restores
 * exact after SIGKILL; replays store/journal nothing twice. */
export function resolveCheckpointTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "CheckpointRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`checkpoint trap ${trapId} for run ${runId} carries a non-object spec — checkpoint is {op: "save", name, state} | {op: "restore", name} | {op: "fork", name, as}; nothing stored`);
  }
  const allowed = ["op", "name", "state", "as"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `checkpoint trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a checkpoint trap (they would persist); nothing stored`
      : `checkpoint trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing stored`);
  }
  if (arg.op !== "save" && arg.op !== "restore" && arg.op !== "fork") {
    return refuse(`checkpoint trap ${trapId} carries op ${JSON.stringify(arg.op)?.slice(0, 40)} — op must be "save", "restore", or "fork"; nothing stored`);
  }
  const validName = (v: unknown): v is string =>
    typeof v === "string" && v.length <= 64 && AGENT_NAME_RE.test(v);
  if (!validName(arg.name)) {
    return refuse(`checkpoint trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing stored`);
  }
  if (isSecretStateKey(arg.name)) {
    return refuse(`checkpoint trap ${trapId} name "${arg.name}" is secret-named — name the checkpoint, never a credential; nothing stored`);
  }
  const journal = host.journal(runId);
  const read = (name: string): any => {
    try {
      return readCheckpoint(host.stateDir, host.namespace, name);
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
  };
  if (arg.op === "save") {
    if (arg.as !== undefined) {
      return refuse(`checkpoint trap ${trapId} save carries as — save is {op: "save", name, state}; nothing stored`);
    }
    if (!("state" in arg) || arg.state === undefined) {
      return refuse(`checkpoint "${arg.name}" trap ${trapId} save carries no state — save is {op: "save", name, state}; nothing stored`);
    }
    const secret = secretKeyPath(arg.state);
    if (secret) {
      return refuse(`checkpoint "${arg.name}" trap ${trapId} state carries secret-named key "${secret}" — secrets never enter a checkpoint (they would persist); nothing stored`);
    }
    const stateJson = canonicalJson(arg.state);
    const stateBytes = Buffer.byteLength(stateJson, "utf8");
    if (stateBytes > MAX_AGENT_TRAP_JSON_BYTES) {
      return refuse(`checkpoint "${arg.name}" trap ${trapId} state is ${stateBytes} bytes — the cap is ${MAX_AGENT_TRAP_JSON_BYTES}; nothing stored`);
    }
    const existing = read(arg.name);
    if (existing && "throw" in existing) return existing;
    if (existing) {
      if (existing.runId === runId && existing.trapId === trapId) {
        return { value: checkpointResult("save", existing) };
      }
      return refuse(`checkpoint trap ${trapId} name "${arg.name}" already exists in namespace "${host.namespace}" (saved by run ${existing.runId}) — checkpoint names are unique per namespace; fork it or pick a new name; nothing stored`);
    }
    const rec: CheckpointRecord = {
      name: arg.name, state: arg.state, stateHash: sha256Hex(stateJson),
      runId, trapId, createdAt: new Date().toISOString(), forkedFrom: null,
    };
    writeCheckpoint(host.stateDir, host.namespace, rec);
    if (!journal.some((e) => e.event === "checkpoint-saved" && e.trapId === trapId)) {
      host.journalEvent(runId, {
        event: "checkpoint-saved", runId, trapId, name: rec.name,
        stateHash: rec.stateHash, stateBytes,
      });
    }
    return { value: checkpointResult("save", rec) };
  }
  if (arg.state !== undefined) {
    return refuse(`checkpoint trap ${trapId} ${arg.op} carries state — ${arg.op} is {op: "${arg.op}", name${arg.op === "fork" ? ", as" : ""}}; nothing stored`);
  }
  const source = read(arg.name);
  if (source && "throw" in source) return source;
  if (!source) {
    return refuse(`checkpoint trap ${trapId} name "${arg.name}" names no checkpoint in namespace "${host.namespace}" — save it first; nothing ${arg.op === "fork" ? "forked" : "restored"}`);
  }
  if (arg.op === "restore") {
    if (arg.as !== undefined) {
      return refuse(`checkpoint trap ${trapId} restore carries as — restore is {op: "restore", name}; nothing restored`);
    }
    if (!journal.some((e) => e.event === "checkpoint-restored" && e.trapId === trapId)) {
      host.journalEvent(runId, {
        event: "checkpoint-restored", runId, trapId, name: source.name,
        stateHash: source.stateHash, savedByRunId: source.runId,
      });
    }
    return { value: checkpointResult("restore", source) };
  }
  // fork
  if (!validName(arg.as)) {
    return refuse(`checkpoint "${arg.name}" trap ${trapId} fork as must match ${AGENT_NAME_RE} and be at most 64 chars; nothing forked`);
  }
  if (isSecretStateKey(arg.as)) {
    return refuse(`checkpoint trap ${trapId} fork as "${arg.as}" is secret-named — name the checkpoint, never a credential; nothing forked`);
  }
  const existing = read(arg.as);
  if (existing && "throw" in existing) return existing;
  if (existing) {
    if (existing.runId === runId && existing.trapId === trapId) {
      return { value: checkpointResult("fork", existing) };
    }
    return refuse(`checkpoint trap ${trapId} fork as "${arg.as}" already exists in namespace "${host.namespace}" — checkpoint names are unique per namespace; nothing forked`);
  }
  const rec: CheckpointRecord = {
    name: arg.as, state: source.state, stateHash: source.stateHash,
    runId, trapId, createdAt: new Date().toISOString(), forkedFrom: source.name,
  };
  writeCheckpoint(host.stateDir, host.namespace, rec);
  if (!journal.some((e) => e.event === "checkpoint-forked" && e.trapId === trapId)) {
    host.journalEvent(runId, {
      event: "checkpoint-forked", runId, trapId, name: rec.name,
      from: source.name, stateHash: rec.stateHash,
    });
  }
  return { value: checkpointResult("fork", rec) };
}


// --------------------------------------------------------------- delegation
export interface RoleRecord {
  name: string;
  cmd: string;
  args: string[];
  createdAt: string;
}
function rolesPath(stateDir: string, namespace: string): string {
  return path.join(stateDir, "roles", `${namespace}.json`);
}
export function readRoles(stateDir: string, namespace: string): Record<string, RoleRecord> {
  const p = rolesPath(stateDir, namespace);
  if (!fs.existsSync(p)) return {};
  let parsed: any;
  try {
    parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    throw new AgentTrapRefusal(
      `role registry ${p} is corrupt (${e instanceof Error ? e.message : String(e)}) — refusing to operate until it is repaired by hand; nothing run`,
    );
  }
  if (!parsed || parsed.v !== 1 || typeof parsed.roles !== "object" || parsed.roles === null || Array.isArray(parsed.roles)) {
    throw new AgentTrapRefusal(
      `role registry ${p} is malformed (expected {v:1, roles:{...}}) — refusing to operate until it is repaired by hand; nothing run`,
    );
  }
  const out: Record<string, RoleRecord> = {};
  for (const [name, rec] of Object.entries<any>(parsed.roles)) {
    if (!AGENT_NAME_RE.test(name) || !rec || typeof rec.cmd !== "string" || !rec.cmd ||
        !Array.isArray(rec.args) || rec.args.some((a: unknown) => typeof a !== "string")) {
      throw new AgentTrapRefusal(
        `role registry ${p} is malformed (role "${name}" is not {cmd, args[]}) — refusing to operate until it is repaired by hand; nothing run`,
      );
    }
    out[name] = { name, cmd: rec.cmd, args: rec.args, createdAt: typeof rec.createdAt === "string" ? rec.createdAt : "" };
  }
  return out;
}
function writeRoles(stateDir: string, namespace: string, roles: Record<string, RoleRecord>): void {
  fs.mkdirSync(path.dirname(rolesPath(stateDir, namespace)), { recursive: true });
  atomicWriteFile(rolesPath(stateDir, namespace), JSON.stringify({ v: 1, roles }, null, 1) + "\n");
}
export function addRole(stateDir: string, namespace: string, name: string, cmd: string, args: string[]): RoleRecord {
  if (!AGENT_NAME_RE.test(name) || name.length > 64) {
    throw new AgentTrapRefusal(`role refused: name ${JSON.stringify(name)} is invalid — a role name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing written`);
  }
  if (!cmd || cmd.length > 512 || /[\u0000-\u001f\u007f]/.test(cmd)) {
    throw new AgentTrapRefusal(`role refused: --cmd must be a non-empty command of at most 512 chars without control characters; nothing written`);
  }
  if (args.length > 64 || args.some((a) => a.length > 1024 || /[\u0000]/.test(a))) {
    throw new AgentTrapRefusal(`role refused: at most 64 --arg values of at most 1024 chars each; nothing written`);
  }
  const roles = readRoles(stateDir, namespace);
  if (roles[name]) {
    throw new AgentTrapRefusal(`role refused: role "${name}" already exists in namespace "${namespace}" — remove it first: agentts role remove ${name}; nothing written`);
  }
  if (Object.keys(roles).length >= 256) {
    throw new AgentTrapRefusal(`role refused: namespace "${namespace}" already holds 256 roles (the cap); nothing written`);
  }
  const rec: RoleRecord = { name, cmd, args, createdAt: new Date().toISOString() };
  roles[name] = rec;
  writeRoles(stateDir, namespace, roles);
  return rec;
}
export function removeRole(stateDir: string, namespace: string, name: string): RoleRecord {
  const roles = readRoles(stateDir, namespace);
  const rec = roles[name];
  if (!rec) {
    throw new AgentTrapRefusal(`role refused: no role ${JSON.stringify(name)} in namespace "${namespace}"; nothing written`);
  }
  delete roles[name];
  writeRoles(stateDir, namespace, roles);
  return rec;
}


export const MAX_DELEGATION_TASK_CHARS = 4_096;
/** One delegate trap (2026-12-23d slice 5) — see
 * agentts.ts delegate(). Begin/return journal hashes
 * only; the result lives in the per-trap result store so
 * replay after SIGKILL returns it exact, role run once.
 * Timeout is enforced on the role process and named
 * DelegationTimeout, distinct from DelegationFailed. */
export function resolveDelegateTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "DelegationRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`delegate trap ${trapId} for run ${runId} carries a non-object spec — delegate is {role, task, context?, timeoutMs?}; nothing run`);
  }
  const allowed = ["role", "task", "context", "timeoutMs"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `delegate trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a delegation trap (they would journal; the registered role command owns its credentials); nothing run`
      : `delegate trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing run`);
  }
  const role = arg.role;
  if (typeof role !== "string" || role.length > 64 || !AGENT_NAME_RE.test(role)) {
    return refuse(`delegate trap ${trapId} for run ${runId} carries role ${JSON.stringify(role) ?? String(role)} — a role name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing run`);
  }
  if (isSecretStateKey(role)) {
    return refuse(`delegate trap ${trapId} role "${role}" is secret-named — name the role, never a credential; nothing run`);
  }
  const task = arg.task;
  if (typeof task !== "string" || !task || task.length > MAX_DELEGATION_TASK_CHARS) {
    return refuse(`delegate "${role}" trap ${trapId} task must be a non-empty string of at most ${MAX_DELEGATION_TASK_CHARS} chars; nothing run`);
  }
  if (arg.context !== undefined &&
      (!arg.context || typeof arg.context !== "object" || Array.isArray(arg.context))) {
    return refuse(`delegate "${role}" trap ${trapId} context must be a JSON object when given; nothing run`);
  }
  if (arg.context !== undefined) {
    const secret = secretKeyPath(arg.context);
    if (secret) {
      return refuse(`delegate "${role}" trap ${trapId} context carries secret-named key "${secret}" — secrets never cross a delegation packet; nothing run`);
    }
    if (Buffer.byteLength(canonicalJson(arg.context), "utf8") > MAX_AGENT_TRAP_JSON_BYTES) {
      return refuse(`delegate "${role}" trap ${trapId} context exceeds ${MAX_AGENT_TRAP_JSON_BYTES} bytes; nothing run`);
    }
  }
  const timeoutMs = arg.timeoutMs === undefined ? 60_000 : arg.timeoutMs;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) {
    return refuse(`delegate "${role}" trap ${trapId} carries timeoutMs ${JSON.stringify(arg.timeoutMs)} — timeoutMs must be an integer in [1, 600000]; nothing run`);
  }
  const journal = host.journal(runId);
  if (journal.some((e) => e.event === "delegation-return" && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "delegation", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`delegate "${role}" trap ${trapId} for run ${runId} journaled delegation-return but its result store entry is missing — refusing to re-run the role; nothing run`);
  }
  let record: RoleRecord | undefined;
  try {
    record = readRoles(host.stateDir, host.namespace)[role];
  } catch (e) {
    return refuse(e instanceof Error ? e.message : String(e));
  }
  if (!record) {
    return refuse(`delegate trap ${trapId} for run ${runId} names role "${role}", which is not registered in namespace "${host.namespace}" — register it first: agentts role add ${role} --cmd CMD; nothing run`);
  }
  if (!journal.some((e) => e.event === "delegation-begin" && e.trapId === trapId)) {
    host.journalEvent(runId, {
      event: "delegation-begin", runId, trapId, role,
      taskHash: sha256Hex(task), taskChars: task.length,
      ...(arg.context !== undefined
        ? { contextHash: sha256Hex(canonicalJson(arg.context)) } : {}),
      timeoutMs,
    });
  }
  const request: Record<string, unknown> = { task };
  if (arg.context !== undefined) request.context = arg.context;
  const started = Date.now();
  const r = spawnSync(record.cmd, record.args, {
    input: canonicalJson(request), encoding: "utf8", timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      AGENTTS_ROLE: role, AGENTTS_NAMESPACE: host.namespace,
    },
  });
  const wallMs = Date.now() - started;
  let result: unknown;
  let failure: string | null = null;
  let kind = "exit";
  if (r.error) {
    if ((r.error as NodeJS.ErrnoException).code === "ETIMEDOUT") {
      kind = "timeout";
      failure = `timed out after ${timeoutMs}ms`;
    } else {
      failure = `spawn failed: ${r.error.message}`;
    }
  } else if (r.status !== 0) {
    failure = `exit ${r.status}${r.signal ? ` signal ${r.signal}` : ""}${r.stderr ? `: ${String(r.stderr).slice(0, 300)}` : ""}`;
  } else {
    const stdout = String(r.stdout ?? "").trim();
    let parsed: any;
    try { parsed = JSON.parse(stdout); }
    catch { kind = "garbage"; failure = `stdout is not JSON: ${stdout.slice(0, 200)}`; }
    if (failure === null) {
      const extra = parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? unknownField(parsed, ["result"]) : null;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
          !("result" in parsed) || extra) {
        kind = "garbage";
        failure = `stdout JSON is not {result}${extra ? ` (unknown field "${extra}")` : ""}: ${stdout.slice(0, 200)}`;
      } else if (Buffer.byteLength(canonicalJson(parsed.result), "utf8") > MAX_AGENT_TRAP_JSON_BYTES) {
        kind = "garbage";
        failure = `result exceeds ${MAX_AGENT_TRAP_JSON_BYTES} bytes`;
      } else if (secretKeyPath(parsed.result)) {
        kind = "garbage";
        failure = `result carries secret-named key "${secretKeyPath(parsed.result)}"`;
      } else {
        result = parsed.result;
      }
    }
  }
  if (failure !== null) {
    host.journalEvent(runId, {
      event: "delegation-failed", runId, trapId, role, kind, wallMs, failure,
    });
    return {
      throw: {
        name: kind === "timeout" ? "DelegationTimeout" : "DelegationFailed",
        message: kind === "timeout"
          ? `delegate "${role}" trap ${trapId} for run ${runId} timed out after ${timeoutMs}ms — the role was killed, no result journaled`
          : `delegate "${role}" trap ${trapId} for run ${runId} failed: ${failure}`,
      },
    };
  }
  const value = { role, task, result, wallMs };
  writeTrapResult(host, "delegation", runId, trapId, value);
  host.journalEvent(runId, {
    event: "delegation-return", runId, trapId, role, wallMs,
    resultHash: sha256Hex(canonicalJson(result ?? null)),
  });
  return { value };
}


// -------------------------------------------------------------- observation
export const MAX_OBSERVATION_NAME_CHARS = 128;
export const MAX_OBSERVATION_MESSAGE_CHARS = 1_024;
export const MAX_OBSERVATION_ATTRIBUTES = 32;
/** One observe trap (2026-12-23d slice 6) — see agentts.ts
 * observe(). The journal is the record: observation-
 * recorded carries every field, the timeline renders it,
 * `agentts observe list` queries it, and a replayed trap
 * returns the journaled observation, nothing twice. */
export function resolveObserveTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "ObservationRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`observe trap ${trapId} for run ${runId} carries a non-object spec — observe is {name, kind: "metric"|"event", value?, unit?, message?, attributes?}; nothing recorded`);
  }
  const allowed = ["name", "kind", "value", "unit", "message", "attributes"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `observe trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross an observation trap (they would journal); nothing recorded`
      : `observe trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing recorded`);
  }
  const name = arg.name;
  if (typeof name !== "string" || name.length > MAX_OBSERVATION_NAME_CHARS ||
      !TRACE_SPAN_ID_RE.test(name)) {
    return refuse(`observe trap ${trapId} name must match ${TRACE_SPAN_ID_RE} and be at most ${MAX_OBSERVATION_NAME_CHARS} chars; nothing recorded`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`observe trap ${trapId} name "${name}" is secret-named — name the observation, never a credential; nothing recorded`);
  }
  if (arg.kind !== "metric" && arg.kind !== "event") {
    return refuse(`observe "${name}" trap ${trapId} carries kind ${JSON.stringify(arg.kind)?.slice(0, 40)} — kind must be "metric" or "event"; nothing recorded`);
  }
  if (arg.kind === "metric" &&
      (typeof arg.value !== "number" || !Number.isFinite(arg.value))) {
    return refuse(`observe "${name}" trap ${trapId} metric value must be a finite number; nothing recorded`);
  }
  if (arg.value !== undefined &&
      (typeof arg.value !== "number" || !Number.isFinite(arg.value))) {
    return refuse(`observe "${name}" trap ${trapId} value must be a finite number when given; nothing recorded`);
  }
  if (arg.kind === "event" &&
      (typeof arg.message !== "string" || !arg.message ||
       arg.message.length > MAX_OBSERVATION_MESSAGE_CHARS)) {
    return refuse(`observe "${name}" trap ${trapId} event message must be a non-empty string of at most ${MAX_OBSERVATION_MESSAGE_CHARS} chars; nothing recorded`);
  }
  if (arg.message !== undefined &&
      (typeof arg.message !== "string" || arg.message.length > MAX_OBSERVATION_MESSAGE_CHARS)) {
    return refuse(`observe "${name}" trap ${trapId} message must be a string of at most ${MAX_OBSERVATION_MESSAGE_CHARS} chars; nothing recorded`);
  }
  if (arg.unit !== undefined &&
      (typeof arg.unit !== "string" || arg.unit.length > 32 || !TRACE_SPAN_ID_RE.test(arg.unit))) {
    return refuse(`observe "${name}" trap ${trapId} unit must match ${TRACE_SPAN_ID_RE} and be at most 32 chars; nothing recorded`);
  }
  const attributes: Record<string, string | number | boolean> = {};
  if (arg.attributes !== undefined) {
    if (!arg.attributes || typeof arg.attributes !== "object" || Array.isArray(arg.attributes) ||
        Object.keys(arg.attributes).length > MAX_OBSERVATION_ATTRIBUTES) {
      return refuse(`observe "${name}" trap ${trapId} attributes must be a flat object of at most ${MAX_OBSERVATION_ATTRIBUTES} entries; nothing recorded`);
    }
    for (const [k, v] of Object.entries(arg.attributes)) {
      if (isSecretStateKey(k)) {
        return refuse(`observe "${name}" trap ${trapId} attribute "${k}" is secret-named — secrets never cross an observation trap (they would journal); nothing recorded`);
      }
      if (k.length > 64 || !TRACE_SPAN_ATTR_KEY_RE.test(k)) {
        return refuse(`observe "${name}" trap ${trapId} attribute key "${k.slice(0, 40)}" is invalid — a key must match ${TRACE_SPAN_ATTR_KEY_RE} and be at most 64 chars; nothing recorded`);
      }
      if (typeof v === "string") {
        if (v.length > 256) {
          return refuse(`observe "${name}" trap ${trapId} attribute "${k}" string value exceeds 256 chars; nothing recorded`);
        }
      } else if (typeof v === "number") {
        if (!Number.isFinite(v)) {
          return refuse(`observe "${name}" trap ${trapId} attribute "${k}" number value must be finite; nothing recorded`);
        }
      } else if (typeof v !== "boolean") {
        return refuse(`observe "${name}" trap ${trapId} attribute "${k}" value must be a string, number, or boolean; nothing recorded`);
      }
      attributes[k] = v as string | number | boolean;
    }
  }
  const journal = host.journal(runId);
  const replay = journal.find((e) => e.event === "observation-recorded" && e.trapId === trapId);
  if (replay) {
    return { value: {
      observationId: replay.observationId, name: replay.name, kind: replay.kind,
      value: replay.value ?? null, unit: replay.unit ?? null,
      message: replay.message ?? null, attributes: replay.attributes ?? {},
    } };
  }
  const observation = {
    observationId: `obs-${sha256Hex(trapId).slice(0, 16)}`,
    name, kind: arg.kind,
    value: arg.value === undefined ? null : arg.value,
    unit: arg.unit === undefined ? null : arg.unit,
    message: arg.message === undefined ? null : arg.message,
    attributes,
  };
  host.journalEvent(runId, {
    event: "observation-recorded", runId, trapId, ...observation,
  });
  return { value: observation };
}


// ------------------------------------------------------------- retry-policy
export const MAX_RETRY_ATTEMPTS = 10;
export const MAX_RETRY_DELAY_MS = 60_000;
/** One retryPolicy trap (2026-12-23d slice 7) — see
 * agentts.ts retryPolicy(). Journal-derived policy +
 * attempt sequence; deterministic jitter from the trap
 * id; the host sleeps the declared delay before
 * returning retry:true; replay returns the journaled
 * decision without re-sleeping. */
export function resolveRetryPolicyTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "RetryRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`retryPolicy trap ${trapId} for run ${runId} carries a non-object spec — retryPolicy is {name?, attempt, maxAttempts, baseBackoffMs?, jitterMs?, maxTotalDelayMs?, outcome, error?}; nothing journaled`);
  }
  const allowed = ["name", "attempt", "maxAttempts", "baseBackoffMs", "jitterMs", "maxTotalDelayMs", "outcome", "error"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `retryPolicy trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a retry trap (they would journal); nothing journaled`
      : `retryPolicy trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`retryPolicy trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`retryPolicy trap ${trapId} name "${name}" is secret-named — name the policy, never a credential; nothing journaled`);
  }
  const maxAttempts = arg.maxAttempts;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > MAX_RETRY_ATTEMPTS) {
    return refuse(`retryPolicy "${name}" trap ${trapId} carries maxAttempts ${JSON.stringify(arg.maxAttempts)?.slice(0, 40)} — maxAttempts must be an integer in [1, ${MAX_RETRY_ATTEMPTS}]; nothing journaled`);
  }
  const attempt = arg.attempt;
  if (!Number.isInteger(attempt) || attempt < 1) {
    return refuse(`retryPolicy "${name}" trap ${trapId} carries attempt ${JSON.stringify(arg.attempt)?.slice(0, 40)} — attempt must be a positive integer; nothing journaled`);
  }
  if (attempt > maxAttempts) {
    return refuse(`retryPolicy "${name}" trap ${trapId} attempt ${attempt} exceeds maxAttempts ${maxAttempts} — attempts are bounded by the declared policy; nothing journaled`);
  }
  const baseBackoffMs = arg.baseBackoffMs === undefined ? 0 : arg.baseBackoffMs;
  const jitterMs = arg.jitterMs === undefined ? 0 : arg.jitterMs;
  const maxTotalDelayMs = arg.maxTotalDelayMs === undefined ? null : arg.maxTotalDelayMs;
  for (const [field, v] of [["baseBackoffMs", baseBackoffMs], ["jitterMs", jitterMs]] as const) {
    if (!Number.isInteger(v) || v < 0 || v > MAX_RETRY_DELAY_MS) {
      return refuse(`retryPolicy "${name}" trap ${trapId} carries ${field} ${JSON.stringify(arg[field])?.slice(0, 40)} — ${field} must be an integer in [0, ${MAX_RETRY_DELAY_MS}]; nothing journaled`);
    }
  }
  if (maxTotalDelayMs !== null &&
      (!Number.isInteger(maxTotalDelayMs) || maxTotalDelayMs < 0)) {
    return refuse(`retryPolicy "${name}" trap ${trapId} carries maxTotalDelayMs ${JSON.stringify(arg.maxTotalDelayMs)?.slice(0, 40)} — maxTotalDelayMs must be a non-negative integer; nothing journaled`);
  }
  if (arg.outcome !== "failed" && arg.outcome !== "succeeded") {
    return refuse(`retryPolicy "${name}" trap ${trapId} carries outcome ${JSON.stringify(arg.outcome)?.slice(0, 40)} — outcome must be "failed" or "succeeded"; nothing journaled`);
  }
  if (arg.error !== undefined &&
      (typeof arg.error !== "string" || arg.error.length > 512)) {
    return refuse(`retryPolicy "${name}" trap ${trapId} error must be a string of at most 512 chars; nothing journaled`);
  }
  const journal = host.journal(runId);
  if (journal.some((e) => e.event === "retry-attempt" && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "retry-policy", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`retryPolicy "${name}" trap ${trapId} for run ${runId} journaled retry-attempt but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const declaredNow = { maxAttempts, baseBackoffMs, jitterMs, maxTotalDelayMs };
  let declared: any = null;
  let lastAttempt = 0;
  let totalDelayMs = 0;
  for (const e of journal) {
    if (e.event !== "retry-attempt" || e.name !== name) continue;
    if (!declared && e.declared) declared = e.declared;
    lastAttempt = Math.max(lastAttempt, e.attempt ?? 0);
    totalDelayMs += typeof e.delayMs === "number" ? e.delayMs : 0;
  }
  if (declared && canonicalJson(declared) !== canonicalJson(declaredNow)) {
    return refuse(`retryPolicy "${name}" trap ${trapId} policy drifts from the declared policy ${canonicalJson(declared)} — the policy is fixed per name per run; nothing journaled`);
  }
  if (attempt !== lastAttempt + 1) {
    return refuse(`retryPolicy "${name}" trap ${trapId} attempt ${attempt} is out of sequence — the last journaled attempt is ${lastAttempt}, so the next attempt is ${lastAttempt + 1}; nothing journaled`);
  }
  let retry = false;
  let delayMs = 0;
  let exhausted = false;
  let reason: string;
  if (arg.outcome === "succeeded") {
    reason = "succeeded";
  } else if (attempt >= maxAttempts) {
    exhausted = true;
    reason = "max-attempts";
  } else {
    const backoff = Math.min(
      MAX_RETRY_DELAY_MS, baseBackoffMs * 2 ** (attempt - 1));
    const jitter = jitterMs === 0 ? 0
      : parseInt(sha256Hex(`${name}\n${trapId}\n${attempt}`).slice(0, 8), 16) % (jitterMs + 1);
    delayMs = backoff + jitter;
    if (maxTotalDelayMs !== null && totalDelayMs + delayMs > maxTotalDelayMs) {
      exhausted = true;
      reason = "delay-budget";
      delayMs = 0;
    } else {
      retry = true;
      reason = "retry";
    }
  }
  const value = {
    name, attempt, maxAttempts, retry, delayMs,
    attemptsLeft: maxAttempts - attempt, exhausted, reason,
  };
  writeTrapResult(host, "retry-policy", runId, trapId, value);
  host.journalEvent(runId, {
    event: "retry-attempt", runId, trapId, name, attempt, maxAttempts,
    outcome: arg.outcome, retry, delayMs, exhausted, reason,
    ...(arg.error !== undefined ? { error: arg.error } : {}),
    declared: declaredNow,
  });
  if (exhausted) {
    host.journalEvent(runId, {
      event: "retry-exhausted", runId, trapId, name, attempt, maxAttempts, reason,
    });
  }
  if (retry && delayMs > 0) sleepSync(delayMs);
  return { value };
}


// ---------------------------------------------------------- circuit-breaker
export const MAX_CIRCUIT_FAILURE_THRESHOLD = 100;
export const MAX_CIRCUIT_COOLDOWN_MS = 3_600_000;
/** One circuitBreaker trap (2026-12-23e slice 1) — see
 * agentts.ts circuitBreaker(). State is journal-derived
 * per key per run (circuit-call carries stateAfter /
 * failures / openedAtMs / probeInFlight); transitions
 * journal circuit-opened/-half-open/-closed, open calls
 * journal circuit-refused and throw CircuitOpen; replay
 * returns or re-throws the stored decision exactly once. */
export function resolveCircuitBreakerTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "CircuitRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`circuitBreaker trap ${trapId} for run ${runId} carries a non-object spec — circuitBreaker is {key?, failureThreshold, cooldownMs, outcome, error?}; nothing journaled`);
  }
  const allowed = ["key", "failureThreshold", "cooldownMs", "outcome", "error"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `circuitBreaker trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a circuit-breaker trap (they would journal); nothing journaled`
      : `circuitBreaker trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const key = arg.key === undefined ? "default" : arg.key;
  if (typeof key !== "string" || key.length > 64 || !AGENT_NAME_RE.test(key)) {
    return refuse(`circuitBreaker trap ${trapId} key must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(key)) {
    return refuse(`circuitBreaker trap ${trapId} key "${key}" is secret-named — name the breaker key, never a credential; nothing journaled`);
  }
  const failureThreshold = arg.failureThreshold;
  if (!Number.isInteger(failureThreshold) || failureThreshold < 1 ||
      failureThreshold > MAX_CIRCUIT_FAILURE_THRESHOLD) {
    return refuse(`circuitBreaker "${key}" trap ${trapId} carries failureThreshold ${JSON.stringify(arg.failureThreshold)?.slice(0, 40)} — failureThreshold must be an integer in [1, ${MAX_CIRCUIT_FAILURE_THRESHOLD}]; nothing journaled`);
  }
  const cooldownMs = arg.cooldownMs;
  if (!Number.isInteger(cooldownMs) || cooldownMs < 0 ||
      cooldownMs > MAX_CIRCUIT_COOLDOWN_MS) {
    return refuse(`circuitBreaker "${key}" trap ${trapId} carries cooldownMs ${JSON.stringify(arg.cooldownMs)?.slice(0, 40)} — cooldownMs must be an integer in [0, ${MAX_CIRCUIT_COOLDOWN_MS}]; nothing journaled`);
  }
  if (arg.outcome !== "check" && arg.outcome !== "failed" && arg.outcome !== "succeeded") {
    return refuse(`circuitBreaker "${key}" trap ${trapId} carries outcome ${JSON.stringify(arg.outcome)?.slice(0, 40)} — outcome must be "check", "failed", or "succeeded"; nothing journaled`);
  }
  if (arg.error !== undefined &&
      (typeof arg.error !== "string" || arg.error.length > 512)) {
    return refuse(`circuitBreaker "${key}" trap ${trapId} error must be a string of at most 512 chars; nothing journaled`);
  }
  if (arg.error !== undefined && arg.outcome !== "failed") {
    return refuse(`circuitBreaker "${key}" trap ${trapId} carries error with outcome "${arg.outcome}" — error belongs to a failed outcome only; nothing journaled`);
  }
  const journal = host.journal(runId);
  if (journal.some((e) => (e.event === "circuit-call" || e.event === "circuit-refused") &&
      e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "circuit-breaker", runId, trapId);
      if (stored) {
        return stored.refused
          ? { throw: { name: "CircuitOpen", message: stored.message } }
          : { value: stored.value };
      }
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`circuitBreaker "${key}" trap ${trapId} for run ${runId} journaled a circuit decision but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const declaredNow = { failureThreshold, cooldownMs };
  let declared: any = null;
  let state = "closed";
  let failures = 0;
  let openedAtMs: number | null = null;
  let probeInFlight = false;
  for (const e of journal) {
    if (e.event !== "circuit-call" || e.key !== key) continue;
    if (!declared && e.declared) declared = e.declared;
    state = e.stateAfter ?? state;
    failures = typeof e.failures === "number" ? e.failures : failures;
    openedAtMs = typeof e.openedAtMs === "number" ? e.openedAtMs : null;
    probeInFlight = e.probeInFlight === true;
  }
  if (declared && canonicalJson(declared) !== canonicalJson(declaredNow)) {
    return refuse(`circuitBreaker "${key}" trap ${trapId} policy drifts from the declared policy ${canonicalJson(declared)} — threshold/cooldown are fixed per key per run; nothing journaled`);
  }
  const now = Date.now();
  const stateBefore = state;
  const transitions: any[] = [];
  // Open + cooldown elapsed -> half-open for this call.
  if (state === "open" && openedAtMs !== null && now >= openedAtMs + cooldownMs) {
    state = "half-open";
    probeInFlight = false;
    transitions.push({ event: "circuit-half-open", runId, trapId, key, cooldownMs });
  }
  if (state === "open" || (state === "half-open" && probeInFlight && arg.outcome === "check")) {
    const retryAfterMs = state === "open" && openedAtMs !== null
      ? Math.max(0, openedAtMs + cooldownMs - now) : 0;
    const reason = state === "open" ? "open" : "probe-in-flight";
    const message = state === "open"
      ? `circuitBreaker "${key}" is open — ${failures} consecutive failure(s) reached threshold ${failureThreshold}; refusing "${arg.outcome}" for ${retryAfterMs}ms more (cooldown ${cooldownMs}ms), then one half-open probe is admitted`
      : `circuitBreaker "${key}" is half-open with a probe already in flight — refusing a second "check" until the probe reports succeeded/failed`;
    writeTrapResult(host, "circuit-breaker", runId, trapId, { refused: true, message });
    host.journalEvent(runId, {
      event: "circuit-refused", runId, trapId, key, outcome: arg.outcome,
      state, failures, failureThreshold, cooldownMs, retryAfterMs, reason,
      declared: declaredNow,
    });
    return { throw: { name: "CircuitOpen", message } };
  }
  let reason: string;
  let allowedCall = true;
  if (state === "half-open") {
    if (arg.outcome === "check") {
      probeInFlight = true;
      reason = "half-open-probe";
    } else if (arg.outcome === "succeeded") {
      state = "closed"; failures = 0; openedAtMs = null; probeInFlight = false;
      reason = "probe-succeeded";
      transitions.push({ event: "circuit-closed", runId, trapId, key, reason });
    } else {
      state = "open"; failures += 1; openedAtMs = now; probeInFlight = false;
      allowedCall = false;
      reason = "probe-failed";
      transitions.push({ event: "circuit-opened", runId, trapId, key,
        failures, failureThreshold, cooldownMs, openedAtMs, reason });
    }
  } else if (arg.outcome === "check") {
    reason = "closed";
  } else if (arg.outcome === "succeeded") {
    failures = 0;
    reason = "success-recorded";
  } else {
    failures += 1;
    if (failures >= failureThreshold) {
      state = "open"; openedAtMs = now; allowedCall = false;
      reason = "opened";
      transitions.push({ event: "circuit-opened", runId, trapId, key,
        failures, failureThreshold, cooldownMs, openedAtMs, reason });
    } else {
      reason = "failure-recorded";
    }
  }
  const value = {
    key, state, allowed: allowedCall, failures, failureThreshold,
    cooldownMs, retryAfterMs: state === "open" ? cooldownMs : 0, reason,
  };
  writeTrapResult(host, "circuit-breaker", runId, trapId, { refused: false, value });
  host.journalEvent(runId, {
    event: "circuit-call", runId, trapId, key, outcome: arg.outcome,
    stateBefore, stateAfter: state, allowed: allowedCall, failures,
    failureThreshold, cooldownMs, openedAtMs, probeInFlight, reason,
    ...(arg.error !== undefined ? { error: arg.error } : {}),
    declared: declaredNow,
  });
  for (const t of transitions) host.journalEvent(runId, t);
  return { value };
}

// ----------------------------------------------------------- fallback-chain
export const MAX_FALLBACK_CHAIN = 16;
/** One fallbackChain trap (2026-12-23e slice 2) — see
 * agentts.ts fallbackChain(). Journal-derived per name
 * per run: fallback-attempt carries the declared chain,
 * candidate, index, outcome, won/exhausted/next; the
 * first success journals fallback-won, the last failure
 * fallback-exhausted; replay returns the stored decision
 * exactly once per attempt. */
export function resolveFallbackChainTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "FallbackRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`fallbackChain trap ${trapId} for run ${runId} carries a non-object spec — fallbackChain is {name?, chain, candidate, outcome, error?}; nothing journaled`);
  }
  const allowed = ["name", "chain", "candidate", "outcome", "error"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `fallbackChain trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a fallback-chain trap (they would journal); nothing journaled`
      : `fallbackChain trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`fallbackChain trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`fallbackChain trap ${trapId} name "${name}" is secret-named — name the chain, never a credential; nothing journaled`);
  }
  const chain = arg.chain;
  if (!Array.isArray(chain) || chain.length < 1 || chain.length > MAX_FALLBACK_CHAIN) {
    return refuse(`fallbackChain "${name}" trap ${trapId} carries chain ${JSON.stringify(arg.chain)?.slice(0, 60)} — chain must be an array of 1 to ${MAX_FALLBACK_CHAIN} candidate names; nothing journaled`);
  }
  for (const c of chain) {
    if (typeof c !== "string" || c.length > 64 || !AGENT_NAME_RE.test(c)) {
      return refuse(`fallbackChain "${name}" trap ${trapId} candidate ${JSON.stringify(c)?.slice(0, 40)} is invalid — a candidate must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
    }
    if (isSecretStateKey(c)) {
      return refuse(`fallbackChain "${name}" trap ${trapId} candidate "${c}" is secret-named — name the fallback, never a credential; nothing journaled`);
    }
  }
  if (new Set(chain).size !== chain.length) {
    return refuse(`fallbackChain "${name}" trap ${trapId} chain ${JSON.stringify(chain)} repeats a candidate — fallbacks are distinct, each attempted at most once; nothing journaled`);
  }
  const candidate = arg.candidate;
  if (typeof candidate !== "string" || !chain.includes(candidate)) {
    return refuse(`fallbackChain "${name}" trap ${trapId} candidate ${JSON.stringify(arg.candidate)?.slice(0, 40)} is not in the declared chain ${JSON.stringify(chain)}; nothing journaled`);
  }
  if (arg.outcome !== "failed" && arg.outcome !== "succeeded") {
    return refuse(`fallbackChain "${name}" trap ${trapId} carries outcome ${JSON.stringify(arg.outcome)?.slice(0, 40)} — outcome must be "failed" or "succeeded"; nothing journaled`);
  }
  if (arg.error !== undefined &&
      (typeof arg.error !== "string" || arg.error.length > 512)) {
    return refuse(`fallbackChain "${name}" trap ${trapId} error must be a string of at most 512 chars; nothing journaled`);
  }
  if (arg.error !== undefined && arg.outcome !== "failed") {
    return refuse(`fallbackChain "${name}" trap ${trapId} carries error with outcome "${arg.outcome}" — error belongs to a failed outcome only; nothing journaled`);
  }
  const journal = host.journal(runId);
  if (journal.some((e) => e.event === "fallback-attempt" && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "fallback-chain", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`fallbackChain "${name}" trap ${trapId} for run ${runId} journaled fallback-attempt but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  let declared: string[] | null = null;
  let attempts = 0;
  let settled: string | null = null;
  for (const e of journal) {
    if (e.event !== "fallback-attempt" || e.name !== name) continue;
    if (!declared && Array.isArray(e.chain)) declared = e.chain;
    attempts += 1;
    if (e.won) settled = `won by "${e.candidate}"`;
    else if (e.exhausted) settled = "exhausted";
  }
  if (declared && canonicalJson(declared) !== canonicalJson(chain)) {
    return refuse(`fallbackChain "${name}" trap ${trapId} chain drifts from the declared chain ${JSON.stringify(declared)} — the chain is fixed per name per run; nothing journaled`);
  }
  if (settled) {
    return refuse(`fallbackChain "${name}" trap ${trapId} chain is already settled (${settled}) — the first success wins and exhaustion is final, no further candidate is attempted; nothing journaled`);
  }
  const index = attempts;
  const expected = chain[index];
  if (candidate !== expected) {
    return refuse(`fallbackChain "${name}" trap ${trapId} candidate "${candidate}" is out of order — the next fallback is "${expected}" (position ${index + 1} of ${chain.length}); fallbacks are attempted in declared order, no skip or repeat; nothing journaled`);
  }
  const won = arg.outcome === "succeeded";
  const exhausted = !won && index === chain.length - 1;
  const next = !won && !exhausted ? chain[index + 1] : null;
  const reason = won ? "succeeded" : exhausted ? "exhausted" : "fallback";
  const value = {
    name, chain, candidate, index, attempts: index + 1,
    won, exhausted, next, reason,
  };
  writeTrapResult(host, "fallback-chain", runId, trapId, value);
  host.journalEvent(runId, {
    event: "fallback-attempt", runId, trapId, name, chain, candidate,
    index, total: chain.length, attempts: index + 1, outcome: arg.outcome,
    won, exhausted, next, reason,
    ...(arg.error !== undefined ? { error: arg.error } : {}),
  });
  if (won) {
    host.journalEvent(runId, {
      event: "fallback-won", runId, trapId, name, candidate,
      index, attempts: index + 1,
    });
  }
  if (exhausted) {
    host.journalEvent(runId, {
      event: "fallback-exhausted", runId, trapId, name, candidate,
      attempts: index + 1, total: chain.length,
    });
  }
  return { value };
}

// ----------------------------------------------------------- consensus-vote
export const MAX_CONSENSUS_VOTERS = 16;
/** One consensusVote trap (2026-12-23e slice 3) — see
 * agentts.ts consensusVote(). Journal-derived per name
 * per run: consensus-vote carries the declared voters,
 * quorum, voter, vote, and running tally; approvals
 * reaching quorum journal consensus-decided, quorum
 * unreachable journals consensus-parked (tie/no-quorum);
 * replay returns the stored decision exactly once per
 * vote. */
export function resolveConsensusVoteTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "ConsensusRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`consensusVote trap ${trapId} for run ${runId} carries a non-object spec — consensusVote is {name?, voters, quorum, voter, vote, reason?}; nothing journaled`);
  }
  const allowed = ["name", "voters", "quorum", "voter", "vote", "reason"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `consensusVote trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a consensus-vote trap (they would journal); nothing journaled`
      : `consensusVote trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`consensusVote trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`consensusVote trap ${trapId} name "${name}" is secret-named — name the vote, never a credential; nothing journaled`);
  }
  const voters = arg.voters;
  if (!Array.isArray(voters) || voters.length < 1 || voters.length > MAX_CONSENSUS_VOTERS) {
    return refuse(`consensusVote "${name}" trap ${trapId} carries voters ${JSON.stringify(arg.voters)?.slice(0, 60)} — voters must be an array of 1 to ${MAX_CONSENSUS_VOTERS} voter names; nothing journaled`);
  }
  for (const v of voters) {
    if (typeof v !== "string" || v.length > 64 || !AGENT_NAME_RE.test(v)) {
      return refuse(`consensusVote "${name}" trap ${trapId} voter ${JSON.stringify(v)?.slice(0, 40)} is invalid — a voter must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
    }
    if (isSecretStateKey(v)) {
      return refuse(`consensusVote "${name}" trap ${trapId} voter "${v}" is secret-named — name the voter, never a credential; nothing journaled`);
    }
  }
  if (new Set(voters).size !== voters.length) {
    return refuse(`consensusVote "${name}" trap ${trapId} voters ${JSON.stringify(voters)} repeats a voter — voters are distinct, each voting at most once; nothing journaled`);
  }
  const quorum = arg.quorum;
  if (!Number.isInteger(quorum) || quorum < 1 || quorum > voters.length) {
    return refuse(`consensusVote "${name}" trap ${trapId} carries quorum ${JSON.stringify(arg.quorum)?.slice(0, 40)} — quorum must be an integer from 1 to ${voters.length} (the voter count); nothing journaled`);
  }
  const voter = arg.voter;
  if (typeof voter !== "string" || !voters.includes(voter)) {
    return refuse(`consensusVote "${name}" trap ${trapId} voter ${JSON.stringify(arg.voter)?.slice(0, 40)} is not in the declared voters ${JSON.stringify(voters)}; nothing journaled`);
  }
  if (arg.vote !== "approve" && arg.vote !== "reject") {
    return refuse(`consensusVote "${name}" trap ${trapId} carries vote ${JSON.stringify(arg.vote)?.slice(0, 40)} — vote must be "approve" or "reject"; nothing journaled`);
  }
  if (arg.reason !== undefined &&
      (typeof arg.reason !== "string" || arg.reason.length > 512)) {
    return refuse(`consensusVote "${name}" trap ${trapId} reason must be a string of at most 512 chars; nothing journaled`);
  }
  const journal = host.journal(runId);
  if (journal.some((e) => e.event === "consensus-vote" && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "consensus-vote", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`consensusVote "${name}" trap ${trapId} for run ${runId} journaled consensus-vote but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  let declared: string[] | null = null;
  let declaredQuorum: number | null = null;
  let approvals = 0;
  let rejections = 0;
  const voted = new Set<string>();
  let settled: string | null = null;
  for (const e of journal) {
    if (e.event !== "consensus-vote" || e.name !== name) continue;
    if (!declared && Array.isArray(e.voters)) declared = e.voters;
    if (declaredQuorum === null && Number.isInteger(e.quorum)) declaredQuorum = e.quorum;
    voted.add(e.voter);
    if (e.vote === "approve") approvals += 1; else rejections += 1;
    if (e.passed) settled = `passed at quorum ${e.quorum}`;
    else if (e.parked) settled = `parked (${e.reason})`;
  }
  if (declared && canonicalJson(declared) !== canonicalJson(voters)) {
    return refuse(`consensusVote "${name}" trap ${trapId} voters drift from the declared voters ${JSON.stringify(declared)} — the voter list is fixed per name per run; nothing journaled`);
  }
  if (declaredQuorum !== null && declaredQuorum !== quorum) {
    return refuse(`consensusVote "${name}" trap ${trapId} quorum ${quorum} drifts from the declared quorum ${declaredQuorum} — the quorum is fixed per name per run; nothing journaled`);
  }
  if (settled) {
    return refuse(`consensusVote "${name}" trap ${trapId} vote is already settled (${settled}) — quorum reached or parked is final, no further voter votes; nothing journaled`);
  }
  if (voted.has(voter)) {
    return refuse(`consensusVote "${name}" trap ${trapId} voter "${voter}" has already voted — each named voter votes at most once; nothing journaled`);
  }
  if (arg.vote === "approve") approvals += 1; else rejections += 1;
  const cast = approvals + rejections;
  const remaining = voters.length - cast;
  const passed = approvals >= quorum;
  const parked = !passed && approvals + remaining < quorum;
  const reason = passed ? "quorum"
    : parked ? (approvals === rejections ? "tie" : "no-quorum")
    : "voting";
  const value = {
    name, voters, quorum, voter, vote: arg.vote, cast,
    approvals, rejections, remaining,
    decided: passed, passed, parked, reason,
  };
  writeTrapResult(host, "consensus-vote", runId, trapId, value);
  host.journalEvent(runId, {
    event: "consensus-vote", runId, trapId, name, voters, quorum,
    voter, vote: arg.vote, cast, approvals, rejections, remaining,
    decided: passed, passed, parked, reason,
    ...(arg.reason !== undefined ? { voteReason: arg.reason } : {}),
  });
  if (passed) {
    host.journalEvent(runId, {
      event: "consensus-decided", runId, trapId, name, quorum,
      approvals, rejections, cast,
    });
  }
  if (parked) {
    host.journalEvent(runId, {
      event: "consensus-parked", runId, trapId, name, quorum,
      approvals, rejections, cast, reason,
    });
  }
  return { value };
}

// -------------------------------------------------------------- reflection
export const MAX_REFLECTION_ROUNDS = 16;
/** One reflection trap (2026-12-23e slice 4) — see
 * agentts.ts reflection(). Journal-derived per name
 * per run: reflection-round carries the declared
 * maxRounds, round, verdict, critique, and score;
 * accept journals reflection-accepted, a revise on the
 * last round journals reflection-exhausted
 * (max-rounds); replay returns the stored result
 * exactly once per round, so the bound is exact
 * across SIGKILL. */
export function resolveReflectionTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "ReflectionRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`reflection trap ${trapId} for run ${runId} carries a non-object spec — reflection is {name?, maxRounds, round, verdict, critique?, score?}; nothing journaled`);
  }
  const allowed = ["name", "maxRounds", "round", "verdict", "critique", "score"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `reflection trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a reflection trap (they would journal); nothing journaled`
      : `reflection trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`reflection trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`reflection trap ${trapId} name "${name}" is secret-named — name the reflection loop, never a credential; nothing journaled`);
  }
  const maxRounds = arg.maxRounds;
  if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > MAX_REFLECTION_ROUNDS) {
    return refuse(`reflection "${name}" trap ${trapId} carries maxRounds ${JSON.stringify(arg.maxRounds)?.slice(0, 40)} — maxRounds must be an integer from 1 to ${MAX_REFLECTION_ROUNDS}; nothing journaled`);
  }
  const round = arg.round;
  if (!Number.isInteger(round) || round < 1) {
    return refuse(`reflection "${name}" trap ${trapId} carries round ${JSON.stringify(arg.round)?.slice(0, 40)} — round must be a positive integer in exact sequence; nothing journaled`);
  }
  if (arg.verdict !== "accept" && arg.verdict !== "revise") {
    return refuse(`reflection "${name}" trap ${trapId} carries verdict ${JSON.stringify(arg.verdict)?.slice(0, 40)} — verdict must be "accept" or "revise"; nothing journaled`);
  }
  if (arg.critique !== undefined &&
      (typeof arg.critique !== "string" || arg.critique.length > 1024)) {
    return refuse(`reflection "${name}" trap ${trapId} critique must be a string of at most 1024 chars; nothing journaled`);
  }
  if (arg.verdict === "revise" &&
      (typeof arg.critique !== "string" || arg.critique.trim().length === 0)) {
    return refuse(`reflection "${name}" trap ${trapId} verdict "revise" carries no critique — a revise round must journal what to fix; nothing journaled`);
  }
  if (arg.score !== undefined &&
      (!Number.isInteger(arg.score) || arg.score < 0 || arg.score > 100)) {
    return refuse(`reflection "${name}" trap ${trapId} carries score ${JSON.stringify(arg.score)?.slice(0, 40)} — score must be an integer from 0 to 100; nothing journaled`);
  }
  const journal = host.journal(runId);
  if (journal.some((e) => e.event === "reflection-round" && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "reflection", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`reflection "${name}" trap ${trapId} for run ${runId} journaled reflection-round but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  let declaredMax: number | null = null;
  let roundsUsed = 0;
  let settled: string | null = null;
  for (const e of journal) {
    if (e.event !== "reflection-round" || e.name !== name) continue;
    if (declaredMax === null && Number.isInteger(e.maxRounds)) declaredMax = e.maxRounds;
    roundsUsed += 1;
    if (e.accepted) settled = `accepted on round ${e.round}`;
    else if (e.exhausted) settled = `stopped at max rounds (${e.round} of ${e.maxRounds})`;
  }
  if (declaredMax !== null && declaredMax !== maxRounds) {
    return refuse(`reflection "${name}" trap ${trapId} maxRounds ${maxRounds} drifts from the declared maxRounds ${declaredMax} — the round bound is fixed per name per run; nothing journaled`);
  }
  if (settled) {
    return refuse(`reflection "${name}" trap ${trapId} loop is already stopped (${settled}) — accept/max-rounds is final, no further round runs; nothing journaled`);
  }
  if (round > maxRounds) {
    return refuse(`reflection "${name}" trap ${trapId} round ${round} exceeds the bound maxRounds ${maxRounds} — the loop is bounded exact; nothing journaled`);
  }
  const expected = roundsUsed + 1;
  if (round !== expected) {
    return refuse(`reflection "${name}" trap ${trapId} round ${round} is out of sequence — the next round is ${expected} of ${maxRounds} (rounds are exact sequence, never repeat/skip); nothing journaled`);
  }
  roundsUsed = round;
  const remaining = maxRounds - round;
  const accepted = arg.verdict === "accept";
  const exhausted = !accepted && round === maxRounds;
  const stopped = accepted || exhausted;
  const reason = accepted ? "accepted" : exhausted ? "max-rounds" : "continue";
  const value = {
    name, maxRounds, round, verdict: arg.verdict,
    critique: arg.critique ?? null, score: arg.score ?? null,
    roundsUsed, remaining, stopped, accepted, exhausted,
    reason, nextRound: stopped ? null : round + 1,
  };
  writeTrapResult(host, "reflection", runId, trapId, value);
  host.journalEvent(runId, {
    event: "reflection-round", runId, trapId, name, maxRounds,
    round, verdict: arg.verdict,
    critique: arg.critique ?? null, score: arg.score ?? null,
    roundsUsed, remaining, stopped, accepted, exhausted, reason,
    nextRound: value.nextRound,
  });
  if (accepted) {
    host.journalEvent(runId, {
      event: "reflection-accepted", runId, trapId, name,
      maxRounds, round, roundsUsed, reason,
    });
  }
  if (exhausted) {
    host.journalEvent(runId, {
      event: "reflection-exhausted", runId, trapId, name,
      maxRounds, round, roundsUsed, reason,
    });
  }
  return { value };
}

// -------------------------------------------------------------- file-watch
export const MAX_FILE_WATCH_TIMEOUT_MS = 60_000;
export const MAX_FILE_WATCH_BYTES = 16 * 1024 * 1024;
const SHA256_RE = /^[0-9a-f]{64}$/;
/** One file-watch trap (2026-12-23e slice 5) — see
 * agentts.ts fileWatch(). file-watch-started journals
 * the spec, initial hash/exists, and deadline before
 * waiting; polling sleeps pollMs (Atomics.wait, no
 * busy-spin) until the hash condition holds or the
 * deadline passes. Terminal file-watch-changed /
 * file-watch-timeout journals exactly once; replay
 * after SIGKILL resumes the journaled deadline and
 * initial state, a replayed terminal returns the
 * stored result. */
export function resolveFileWatchTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "FileWatchRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`file-watch trap ${trapId} for run ${runId} carries a non-object spec — fileWatch is {name?, path, timeoutMs, pollMs?, expectedHash?, baselineHash?}; nothing journaled`);
  }
  const allowed = ["name", "path", "timeoutMs", "pollMs", "expectedHash", "baselineHash"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `file-watch trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a file-watch trap (they would journal); nothing journaled`
      : `file-watch trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`file-watch trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`file-watch trap ${trapId} name "${name}" is secret-named — name the watch, never a credential; nothing journaled`);
  }
  const filePath = arg.path;
  if (typeof filePath !== "string" || filePath.length === 0 || filePath.length > 1024 ||
      /[\u0000-\u001f\u007f]/.test(filePath)) {
    return refuse(`file-watch "${name}" trap ${trapId} path must be a string of 1 to 1024 chars without control characters; nothing journaled`);
  }
  const base = path.basename(filePath);
  if (base === ".env" || base.startsWith(".env.") || isSecretStateKey(base.replace(/\.[^.]*$/, ""))) {
    return refuse(`file-watch "${name}" trap ${trapId} path "${filePath}" is secret-named — its hash would journal; nothing journaled`);
  }
  const timeoutMs = arg.timeoutMs;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > MAX_FILE_WATCH_TIMEOUT_MS) {
    return refuse(`file-watch "${name}" trap ${trapId} carries timeoutMs ${JSON.stringify(arg.timeoutMs)?.slice(0, 40)} — timeoutMs must be an integer from 0 to ${MAX_FILE_WATCH_TIMEOUT_MS}; nothing journaled`);
  }
  const pollMs = arg.pollMs === undefined ? 100 : arg.pollMs;
  if (!Number.isInteger(pollMs) || pollMs < 10 || pollMs > 5000) {
    return refuse(`file-watch "${name}" trap ${trapId} carries pollMs ${JSON.stringify(arg.pollMs)?.slice(0, 40)} — pollMs must be an integer from 10 to 5000 (polling sleeps, never busy-spins); nothing journaled`);
  }
  for (const k of ["expectedHash", "baselineHash"] as const) {
    if (arg[k] !== undefined && (typeof arg[k] !== "string" || !SHA256_RE.test(arg[k]))) {
      return refuse(`file-watch "${name}" trap ${trapId} carries ${k} ${JSON.stringify(arg[k])?.slice(0, 40)} — ${k} must be a lowercase sha256 hex digest (64 chars); nothing journaled`);
    }
  }
  if (arg.expectedHash !== undefined && arg.baselineHash !== undefined) {
    return refuse(`file-watch "${name}" trap ${trapId} carries both expectedHash and baselineHash — declare one wait condition; nothing journaled`);
  }
  const expectedHash: string | null = arg.expectedHash ?? null;
  const baselineHash: string | null = arg.baselineHash ?? null;
  const journal = host.journal(runId);
  const terminal = journal.find((e) =>
    (e.event === "file-watch-changed" || e.event === "file-watch-timeout") && e.trapId === trapId);
  if (terminal) {
    try {
      const stored = readTrapResult(host, "file-watch", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`file-watch "${name}" trap ${trapId} for run ${runId} journaled ${terminal.event} but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const snap = (): { exists: boolean; hash: string | null; size: number | null } | { error: string } => {
    let st: fs.Stats;
    try { st = fs.statSync(filePath); } catch (e: any) {
      if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return { exists: false, hash: null, size: null };
      return { error: `file-watch "${name}" trap ${trapId} cannot stat "${filePath}" (${e?.code ?? e}) — nothing journaled` };
    }
    if (!st.isFile()) {
      return { error: `file-watch "${name}" trap ${trapId} path "${filePath}" is not a regular file — fileWatch waits on a named file; nothing journaled` };
    }
    if (st.size > MAX_FILE_WATCH_BYTES) {
      return { error: `file-watch "${name}" trap ${trapId} file "${filePath}" is ${st.size} bytes — the cap is ${MAX_FILE_WATCH_BYTES}; nothing journaled` };
    }
    let bytes: Buffer;
    try { bytes = fs.readFileSync(filePath); } catch (e: any) {
      if (e?.code === "ENOENT") return { exists: false, hash: null, size: null };
      return { error: `file-watch "${name}" trap ${trapId} cannot read "${filePath}" (${e?.code ?? e}) — nothing journaled` };
    }
    if (bytes.length > MAX_FILE_WATCH_BYTES) {
      return { error: `file-watch "${name}" trap ${trapId} file "${filePath}" grew past the ${MAX_FILE_WATCH_BYTES}-byte cap while reading; nothing journaled` };
    }
    return { exists: true, hash: crypto.createHash("sha256").update(bytes).digest("hex"), size: bytes.length };
  };
  const started = journal.find((e) => e.event === "file-watch-started" && e.trapId === trapId);
  let initialHash: string | null;
  let initialExists: boolean;
  let deadlineMs: number;
  const startMs = Date.now();
  if (started) {
    if (started.name !== name || started.path !== filePath ||
        started.timeoutMs !== timeoutMs || started.pollMs !== pollMs ||
        (started.expectedHash ?? null) !== expectedHash ||
        (started.baselineHash ?? null) !== baselineHash) {
      return refuse(`file-watch "${name}" trap ${trapId} spec drifts from the journaled file-watch-started spec — the wait condition and bound are fixed once started; nothing journaled`);
    }
    initialHash = started.initialHash ?? null;
    initialExists = started.initialExists === true;
    deadlineMs = Number.isFinite(started.deadlineMs) ? started.deadlineMs : startMs;
  } else {
    const first = snap();
    if ("error" in first) return refuse(first.error);
    initialHash = first.hash;
    initialExists = first.exists;
    deadlineMs = startMs + timeoutMs;
    host.journalEvent(runId, {
      event: "file-watch-started", runId, trapId, name, path: filePath,
      timeoutMs, pollMs, expectedHash, baselineHash,
      initialHash, initialExists, deadlineMs,
    });
  }
  const previousHash = baselineHash ?? initialHash;
  let polls = 0;
  for (;;) {
    const cur = snap();
    if ("error" in cur) return refuse(cur.error);
    polls++;
    const matched = expectedHash !== null
      ? cur.exists && cur.hash === expectedHash
      : baselineHash !== null
        ? cur.hash !== baselineHash
        : cur.exists !== initialExists || cur.hash !== initialHash;
    const now = Date.now();
    if (matched || now >= deadlineMs) {
      const reason = matched ? (expectedHash !== null ? "hash-matched" : "changed") : "timeout";
      const value = {
        name, path: filePath, changed: matched, timedOut: !matched, reason,
        exists: cur.exists, hash: cur.hash, previousHash, size: cur.size,
        timeoutMs, pollMs, polls, waitedMs: Math.max(0, now - (deadlineMs - timeoutMs)),
      };
      writeTrapResult(host, "file-watch", runId, trapId, value);
      host.journalEvent(runId, {
        event: matched ? "file-watch-changed" : "file-watch-timeout",
        runId, trapId, ...value,
      });
      return { value };
    }
    sleepSync(Math.min(pollMs, deadlineMs - now));
  }
}

// ---------------------------------------------------------- dependency-wait
export const MAX_DEPENDENCY_WAIT_TIMEOUT_MS = 60_000;
export const MAX_DEPENDENCIES = 32;
const RUN_STATES = ["queued", "running", "held", "done", "failed", "cancelled"];
const TERMINAL_RUN_STATES = new Set(["done", "failed", "cancelled"]);
const DEP_RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.\/-]*$/;
interface NormalizedDependency {
  kind: "run" | "artifact";
  id: string;
  desired: string;
  state: string | null;
  version: number | null;
}
/** One dependency-wait trap (2026-12-23e slice 6) — see
 * agentts.ts dependencyWait(). dependency-wait-started
 * journals the normalized dependencies and deadline
 * before waiting; polling sleeps pollMs (Atomics.wait,
 * no busy-spin) until every dependency is satisfied, a
 * run dependency reaches a terminal state other than
 * the named one (failed, named at once), or the
 * deadline passes (timeout, named). Terminal
 * dependency-wait-satisfied / -failed / -timeout
 * journals exactly once; replay after SIGKILL resumes
 * the journaled deadline, dependencies satisfied while
 * dead are seen, a replayed terminal returns the
 * stored result. Run state comes from the host
 * (namespace-scoped: another namespace's run reads as
 * missing); artifact state from the namespace's
 * artifact store (latest version + hash). */
export function resolveDependencyWaitTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "DependencyWaitRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`dependency-wait trap ${trapId} for run ${runId} carries a non-object spec — dependencyWait is {name?, dependencies, timeoutMs, pollMs?}; nothing journaled`);
  }
  const allowed = ["name", "dependencies", "timeoutMs", "pollMs"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `dependency-wait trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a dependency-wait trap (they would journal); nothing journaled`
      : `dependency-wait trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`dependency-wait trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`dependency-wait trap ${trapId} name "${name}" is secret-named — name the wait, never a credential; nothing journaled`);
  }
  const timeoutMs = arg.timeoutMs;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > MAX_DEPENDENCY_WAIT_TIMEOUT_MS) {
    return refuse(`dependency-wait "${name}" trap ${trapId} carries timeoutMs ${JSON.stringify(arg.timeoutMs)?.slice(0, 40)} — timeoutMs must be an integer from 0 to ${MAX_DEPENDENCY_WAIT_TIMEOUT_MS}; nothing journaled`);
  }
  const pollMs = arg.pollMs === undefined ? 100 : arg.pollMs;
  if (!Number.isInteger(pollMs) || pollMs < 10 || pollMs > 5000) {
    return refuse(`dependency-wait "${name}" trap ${trapId} carries pollMs ${JSON.stringify(arg.pollMs)?.slice(0, 40)} — pollMs must be an integer from 10 to 5000 (polling sleeps, never busy-spins); nothing journaled`);
  }
  if (!Array.isArray(arg.dependencies) || arg.dependencies.length === 0 ||
      arg.dependencies.length > MAX_DEPENDENCIES) {
    return refuse(`dependency-wait "${name}" trap ${trapId} dependencies must be an array of 1 to ${MAX_DEPENDENCIES} named run/artifact dependencies; nothing journaled`);
  }
  const deps: NormalizedDependency[] = [];
  const seen = new Set<string>();
  for (const d of arg.dependencies) {
    if (!d || typeof d !== "object" || Array.isArray(d)) {
      return refuse(`dependency-wait "${name}" trap ${trapId} carries a non-object dependency — each dependency is {kind:"run", runId, state?} or {kind:"artifact", artifact, version?}; nothing journaled`);
    }
    if (d.kind === "run") {
      const extra = unknownField(d, ["kind", "runId", "state"]);
      if (extra) {
        return refuse(isSecretStateKey(extra)
          ? `dependency-wait "${name}" trap ${trapId} run dependency carries secret-named field "${extra}" — secrets never cross a dependency-wait trap (they would journal); nothing journaled`
          : `dependency-wait "${name}" trap ${trapId} run dependency carries unknown field "${extra}" — allowed fields are kind, runId, state; nothing journaled`);
      }
      const depRunId = d.runId;
      if (typeof depRunId !== "string" || depRunId.length > 128 ||
          !DEP_RUN_ID_RE.test(depRunId) || depRunId.includes("..") ||
          depRunId.endsWith("/") || depRunId.includes("//")) {
        return refuse(`dependency-wait "${name}" trap ${trapId} run dependency runId ${JSON.stringify(depRunId)?.slice(0, 40)} is invalid — a runId must match ${DEP_RUN_ID_RE}, be at most 128 chars, and carry no dot-segments; nothing journaled`);
      }
      if (isSecretStateKey(depRunId)) {
        return refuse(`dependency-wait "${name}" trap ${trapId} run dependency "${depRunId}" is secret-named — name a run, never a credential; nothing journaled`);
      }
      if (depRunId === runId) {
        return refuse(`dependency-wait "${name}" trap ${trapId} depends on its own run "${runId}" — a run cannot wait on itself (it would never reach the named state while waiting); nothing journaled`);
      }
      const state = d.state === undefined ? "done" : d.state;
      if (!RUN_STATES.includes(state)) {
        return refuse(`dependency-wait "${name}" trap ${trapId} run dependency "${depRunId}" carries state ${JSON.stringify(d.state)?.slice(0, 40)} — state must be one of ${RUN_STATES.join(", ")}; nothing journaled`);
      }
      const key = `run:${depRunId}`;
      if (seen.has(key)) {
        return refuse(`dependency-wait "${name}" trap ${trapId} names run dependency "${depRunId}" twice — name each dependency once; nothing journaled`);
      }
      seen.add(key);
      deps.push({ kind: "run", id: depRunId, desired: state, state, version: null });
    } else if (d.kind === "artifact") {
      const extra = unknownField(d, ["kind", "artifact", "version"]);
      if (extra) {
        return refuse(isSecretStateKey(extra)
          ? `dependency-wait "${name}" trap ${trapId} artifact dependency carries secret-named field "${extra}" — secrets never cross a dependency-wait trap (they would journal); nothing journaled`
          : `dependency-wait "${name}" trap ${trapId} artifact dependency carries unknown field "${extra}" — allowed fields are kind, artifact, version; nothing journaled`);
      }
      const artifact = d.artifact;
      if (typeof artifact !== "string" || artifact.length > MAX_ARTIFACT_NAME_CHARS ||
          !ARTIFACT_NAME_RE.test(artifact)) {
        return refuse(`dependency-wait "${name}" trap ${trapId} artifact dependency ${JSON.stringify(artifact)?.slice(0, 40)} is invalid — an artifact name must match ${ARTIFACT_NAME_RE} and be at most ${MAX_ARTIFACT_NAME_CHARS} chars; nothing journaled`);
      }
      if (artifact.split(/[./]/).some((seg: string) => isSecretStateKey(seg))) {
        return refuse(`dependency-wait "${name}" trap ${trapId} artifact dependency "${artifact}" is secret-named — name an artifact, never a credential; nothing journaled`);
      }
      const version = d.version === undefined ? 1 : d.version;
      if (!Number.isInteger(version) || version < 1 || version > 1_000_000) {
        return refuse(`dependency-wait "${name}" trap ${trapId} artifact dependency "${artifact}" carries version ${JSON.stringify(d.version)?.slice(0, 40)} — version must be an integer from 1 to 1000000 (the minimum satisfying version); nothing journaled`);
      }
      const key = `artifact:${artifact}`;
      if (seen.has(key)) {
        return refuse(`dependency-wait "${name}" trap ${trapId} names artifact dependency "${artifact}" twice — name each dependency once; nothing journaled`);
      }
      seen.add(key);
      deps.push({ kind: "artifact", id: artifact, desired: `version>=${version}`, state: null, version });
    } else {
      return refuse(`dependency-wait "${name}" trap ${trapId} carries dependency kind ${JSON.stringify(d.kind)?.slice(0, 40)} — kind must be "run" or "artifact"; nothing journaled`);
    }
  }
  const journal = host.journal(runId);
  const terminal = journal.find((e) =>
    (e.event === "dependency-wait-satisfied" || e.event === "dependency-wait-failed" ||
     e.event === "dependency-wait-timeout") && e.trapId === trapId);
  if (terminal) {
    try {
      const stored = readTrapResult(host, "dependency-wait", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`dependency-wait "${name}" trap ${trapId} for run ${runId} journaled ${terminal.event} but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const snapshot = (): { states: any[] } | { error: string } => {
    const states: any[] = [];
    for (const dep of deps) {
      if (dep.kind === "run") {
        let state: string | null;
        try {
          state = host.dependencyRunState(dep.id);
        } catch (e) {
          return { error: `dependency-wait "${name}" trap ${trapId} cannot read run "${dep.id}" state (${e instanceof Error ? e.message : String(e)}) — nothing journaled` };
        }
        const cur = state ?? "missing";
        states.push({
          kind: dep.kind, id: dep.id, desired: dep.desired, state: cur,
          satisfied: cur === dep.state,
          failed: TERMINAL_RUN_STATES.has(cur) && cur !== dep.state,
          version: null, hash: null,
        });
      } else {
        let rec;
        try {
          rec = readArtifact(host.stateDir, dep.id, host.namespace);
        } catch (e) {
          return { error: `dependency-wait "${name}" trap ${trapId} artifact "${dep.id}" is unreadable (${e instanceof Error ? e.message : String(e)}) — refusing to guess its state; nothing journaled` };
        }
        const latest = rec ? rec.versions[rec.versions.length - 1] : null;
        states.push({
          kind: dep.kind, id: dep.id, desired: dep.desired,
          state: latest ? "present" : "missing",
          satisfied: latest !== null && latest.version >= (dep.version ?? 1),
          failed: false,
          version: latest ? latest.version : null,
          hash: latest ? latest.hash : null,
        });
      }
    }
    return { states };
  };
  const started = journal.find((e) => e.event === "dependency-wait-started" && e.trapId === trapId);
  let deadlineMs: number;
  const startMs = Date.now();
  if (started) {
    if (started.name !== name || started.timeoutMs !== timeoutMs ||
        started.pollMs !== pollMs ||
        canonicalJson(started.dependencies ?? null) !== canonicalJson(deps)) {
      return refuse(`dependency-wait "${name}" trap ${trapId} spec drifts from the journaled dependency-wait-started spec — the dependencies and bound are fixed once started; nothing journaled`);
    }
    deadlineMs = Number.isFinite(started.deadlineMs) ? started.deadlineMs : startMs;
  } else {
    const first = snapshot();
    if ("error" in first) return refuse(first.error);
    deadlineMs = startMs + timeoutMs;
    host.journalEvent(runId, {
      event: "dependency-wait-started", runId, trapId, name,
      dependencies: deps, timeoutMs, pollMs, deadlineMs,
    });
  }
  let polls = 0;
  for (;;) {
    const cur = snapshot();
    if ("error" in cur) return refuse(cur.error);
    polls++;
    const satisfied = cur.states.every((s) => s.satisfied);
    const failed = cur.states.some((s) => s.failed);
    const now = Date.now();
    if (satisfied || failed || now >= deadlineMs) {
      const reason = satisfied ? "satisfied" : failed ? "failed" : "timeout";
      const value = {
        name, satisfied, failed: !satisfied && failed,
        timedOut: !satisfied && !failed, reason,
        dependencies: cur.states, timeoutMs, pollMs, polls,
        waitedMs: Math.max(0, now - (deadlineMs - timeoutMs)),
      };
      writeTrapResult(host, "dependency-wait", runId, trapId, value);
      host.journalEvent(runId, {
        event: `dependency-wait-${reason}`,
        runId, trapId, ...value,
      });
      return { value };
    }
    sleepSync(Math.min(pollMs, deadlineMs - now));
  }
}

// --------------------------------------------------------------- lineage
export const MAX_LINEAGE_INPUTS = 32;
export const MAX_LINEAGE_EDGES = 512;
export const MAX_LINEAGE_NODES = 512;
export interface LineageEdgeRecord { from: string; to: string }
/** Transitive ancestors of `node` (everything it
 * derives from), sorted. Cycle-safe visited walk. */
export function lineageAncestors(edges: LineageEdgeRecord[], node: string): string[] {
  const seen = new Set<string>();
  const stack = edges.filter((e) => e.to === node).map((e) => e.from);
  while (stack.length) {
    const cur = stack.pop()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const e of edges) if (e.to === cur && !seen.has(e.from)) stack.push(e.from);
  }
  return [...seen].sort();
}
/** Transitive descendants of `node` (everything
 * derived from it), sorted. Cycle-safe visited walk. */
export function lineageDescendants(edges: LineageEdgeRecord[], node: string): string[] {
  const seen = new Set<string>();
  const stack = edges.filter((e) => e.from === node).map((e) => e.to);
  while (stack.length) {
    const cur = stack.pop()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const e of edges) if (e.from === cur && !seen.has(e.to)) stack.push(e.to);
  }
  return [...seen].sort();
}
/** One lineage trap (2026-12-23e slice 7) — see
 * agentts.ts lineage(). Journal-derived per name per
 * run: lineage-recorded carries the inputs, output,
 * newly recorded edges, and the whole graph snapshot
 * (edges/nodes) plus the query answer (ancestors/
 * descendants of the query node). A cycle — self-loop
 * or an edge closing a loop (output already an
 * ancestor of an input) — refuses the whole call
 * atomically, nothing journaled. Re-recording an
 * existing edge is idempotent; replay returns the
 * stored result exactly once per call. */
export function resolveLineageTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "LineageRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`lineage trap ${trapId} for run ${runId} carries a non-object spec — lineage is {name?, inputs, output, query?}; nothing journaled`);
  }
  const allowed = ["name", "inputs", "output", "query"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `lineage trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a lineage trap (they would journal); nothing journaled`
      : `lineage trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`lineage trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`lineage trap ${trapId} name "${name}" is secret-named — name the graph, never a credential; nothing journaled`);
  }
  const nodeCheck = (node: unknown, what: string): string | null => {
    if (typeof node !== "string" || node.length > MAX_ARTIFACT_NAME_CHARS ||
        !ARTIFACT_NAME_RE.test(node)) {
      return `lineage "${name}" trap ${trapId} ${what} ${JSON.stringify(node)?.slice(0, 40)} is invalid — a node name must match ${ARTIFACT_NAME_RE} and be at most ${MAX_ARTIFACT_NAME_CHARS} chars; nothing journaled`;
    }
    if (node.split(/[./]/).some((seg: string) => isSecretStateKey(seg))) {
      return `lineage "${name}" trap ${trapId} ${what} "${node}" is secret-named — name a provenance node, never a credential; nothing journaled`;
    }
    return null;
  };
  if (!Array.isArray(arg.inputs) || arg.inputs.length > MAX_LINEAGE_INPUTS) {
    return refuse(`lineage "${name}" trap ${trapId} inputs must be an array of 0 to ${MAX_LINEAGE_INPUTS} input node names (0 registers/queries the output); nothing journaled`);
  }
  const inputs: string[] = arg.inputs;
  for (const input of inputs) {
    const err = nodeCheck(input, "input");
    if (err) return refuse(err);
  }
  if (new Set(inputs).size !== inputs.length) {
    return refuse(`lineage "${name}" trap ${trapId} inputs ${JSON.stringify(inputs)} repeats an input — name each input once; nothing journaled`);
  }
  const outputErr = nodeCheck(arg.output, "output");
  if (outputErr) return refuse(outputErr);
  const output: string = arg.output;
  const query: string = arg.query === undefined ? output : arg.query;
  const queryErr = nodeCheck(query, "query");
  if (queryErr) return refuse(queryErr);
  const journal = host.journal(runId);
  if (journal.some((e) => e.event === "lineage-recorded" && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "lineage", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`lineage "${name}" trap ${trapId} for run ${runId} journaled lineage-recorded but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const edges: LineageEdgeRecord[] = [];
  const nodes = new Set<string>();
  for (const e of journal) {
    if (e.event !== "lineage-recorded" || e.name !== name) continue;
    if (Array.isArray(e.nodes)) for (const n of e.nodes) if (typeof n === "string") nodes.add(n);
    if (Array.isArray(e.recorded)) {
      for (const edge of e.recorded) {
        if (edge && typeof edge.from === "string" && typeof edge.to === "string" &&
            !edges.some((x) => x.from === edge.from && x.to === edge.to)) {
          edges.push({ from: edge.from, to: edge.to });
          nodes.add(edge.from); nodes.add(edge.to);
        }
      }
    }
  }
  // Cycle check against the recorded graph, before
  // anything journals: self-loop, or output already
  // an ancestor of an input (the new edge input ->
  // output would close output -> ... -> input ->
  // output).
  for (const input of inputs) {
    if (input === output) {
      return refuse(`lineage "${name}" trap ${trapId} input "${input}" is its own output — a self-loop is a cycle, provenance is acyclic; nothing journaled`);
    }
    if (lineageAncestors(edges, input).includes(output)) {
      return refuse(`lineage "${name}" trap ${trapId} edge "${input}" -> "${output}" would close a cycle — "${output}" is already an ancestor of "${input}" (${lineageAncestors(edges, input).join(", ")}), provenance is acyclic; nothing journaled`);
    }
  }
  const recorded: LineageEdgeRecord[] = [];
  for (const input of inputs) {
    if (!edges.some((x) => x.from === input && x.to === output)) {
      recorded.push({ from: input, to: output });
    }
  }
  const allEdges = [...edges, ...recorded];
  const allNodes = new Set(nodes);
  allNodes.add(output);
  for (const input of inputs) allNodes.add(input);
  if (allEdges.length > MAX_LINEAGE_EDGES || allNodes.size > MAX_LINEAGE_NODES) {
    return refuse(`lineage "${name}" trap ${trapId} would grow the graph to ${allEdges.length} edges / ${allNodes.size} nodes — caps are ${MAX_LINEAGE_EDGES} edges and ${MAX_LINEAGE_NODES} nodes per named graph; nothing journaled`);
  }
  if (!allNodes.has(query)) {
    return refuse(`lineage "${name}" trap ${trapId} query node "${query}" is not in the recorded graph (nodes: ${[...allNodes].sort().join(", ") || "none"}) — query a recorded node; nothing journaled`);
  }
  const value = {
    name, inputs, output, recorded,
    edges: allEdges, nodes: [...allNodes].sort(), query,
    ancestors: lineageAncestors(allEdges, query),
    descendants: lineageDescendants(allEdges, query),
    edgeCount: allEdges.length, nodeCount: allNodes.size,
  };
  writeTrapResult(host, "lineage", runId, trapId, value);
  host.journalEvent(runId, {
    event: "lineage-recorded", runId, trapId, ...value,
  });
  return { value };
}

// ----------------------------------------------------------------- lease
export const MAX_LEASE_TTL_MS = 3_600_000;
export const MIN_LEASE_TTL_MS = 50;
/** One lease trap (2026-12-23f slice 1) — see
 * agentts.ts lease(). Journal-derived per name per
 * run: lease-acquired/-renewed/-released carry
 * holder + acquiredAtMs/expiresAtMs, so the current
 * holder and expiry are exact across SIGKILL; an
 * expired lease is reclaimable, a live conflict and
 * renew/release by a non-holder refuse named;
 * replay returns the stored result exactly once. */
export function resolveLeaseTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "LeaseRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`lease trap ${trapId} for run ${runId} carries a non-object spec — lease is {name?, holder, action, ttlMs?}; nothing journaled`);
  }
  const allowed = ["name", "holder", "action", "ttlMs"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `lease trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a lease trap (they would journal); nothing journaled`
      : `lease trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`lease trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`lease trap ${trapId} name "${name}" is secret-named — name the lease, never a credential; nothing journaled`);
  }
  const holder = arg.holder;
  if (typeof holder !== "string" || holder.length > 64 || !AGENT_NAME_RE.test(holder)) {
    return refuse(`lease "${name}" trap ${trapId} holder ${JSON.stringify(holder)?.slice(0, 40)} is invalid — a holder must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(holder)) {
    return refuse(`lease "${name}" trap ${trapId} holder "${holder}" is secret-named — name the holder, never a credential; nothing journaled`);
  }
  const action = arg.action;
  if (action !== "acquire" && action !== "renew" && action !== "release" && action !== "status") {
    return refuse(`lease "${name}" trap ${trapId} carries action ${JSON.stringify(action)?.slice(0, 40)} — action must be "acquire", "renew", "release", or "status"; nothing journaled`);
  }
  const ttlMs = arg.ttlMs === undefined ? 60_000 : arg.ttlMs;
  if (!Number.isInteger(ttlMs) || ttlMs < MIN_LEASE_TTL_MS || ttlMs > MAX_LEASE_TTL_MS) {
    return refuse(`lease "${name}" trap ${trapId} carries ttlMs ${JSON.stringify(arg.ttlMs)?.slice(0, 40)} — ttlMs must be an integer from ${MIN_LEASE_TTL_MS} to ${MAX_LEASE_TTL_MS}; nothing journaled`);
  }
  if ((action === "release" || action === "status") && arg.ttlMs !== undefined) {
    return refuse(`lease "${name}" trap ${trapId} action "${action}" carries ttlMs — ttlMs belongs to acquire/renew only; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["lease-acquired", "lease-renewed", "lease-released", "lease-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "lease", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`lease "${name}" trap ${trapId} for run ${runId} journaled a lease transition but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  let cur: { holder: string; acquiredAtMs: number; expiresAtMs: number; ttlMs: number } | null = null;
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "lease-acquired" || e.event === "lease-renewed") {
      cur = { holder: e.holder, acquiredAtMs: e.acquiredAtMs, expiresAtMs: e.expiresAtMs, ttlMs: e.ttlMs };
    } else if (e.event === "lease-released") {
      cur = null;
    }
  }
  const now = Date.now();
  const live = cur !== null && cur.expiresAtMs > now;
  const expired = cur !== null && !live;
  let value: any;
  let event: string;
  if (action === "status") {
    value = {
      name, holder: cur?.holder ?? null, action,
      status: cur === null ? "free" : live ? "held" : "expired",
      ttlMs: cur?.ttlMs ?? null,
      acquiredAtMs: cur?.acquiredAtMs ?? null,
      expiresAtMs: cur?.expiresAtMs ?? null,
      previousHolder: null, reclaimedFrom: null,
    };
    event = "lease-status";
  } else if (action === "acquire") {
    if (live && cur!.holder !== holder) {
      return refuse(`lease "${name}" trap ${trapId} is held by "${cur!.holder}" until ${new Date(cur!.expiresAtMs).toISOString()} — holder conflict, "${holder}" cannot acquire a live lease; nothing journaled`);
    }
    if (live && cur!.holder === holder) {
      return refuse(`lease "${name}" trap ${trapId} is already held by "${holder}" until ${new Date(cur!.expiresAtMs).toISOString()} — renew it instead of re-acquiring; nothing journaled`);
    }
    value = {
      name, holder, action, status: "held", ttlMs,
      acquiredAtMs: now, expiresAtMs: now + ttlMs,
      previousHolder: cur?.holder ?? null,
      reclaimedFrom: expired ? cur!.holder : null,
    };
    event = "lease-acquired";
  } else if (action === "renew") {
    if (cur === null) {
      return refuse(`lease "${name}" trap ${trapId} renew by "${holder}" but the lease is free — acquire it first; nothing journaled`);
    }
    if (expired) {
      return refuse(`lease "${name}" trap ${trapId} renew by "${holder}" but the lease held by "${cur.holder}" expired at ${new Date(cur.expiresAtMs).toISOString()} — an expired lease must be re-acquired, not renewed; nothing journaled`);
    }
    if (cur.holder !== holder) {
      return refuse(`lease "${name}" trap ${trapId} renew by "${holder}" but the lease is held by "${cur.holder}" — only the holder renews; nothing journaled`);
    }
    value = {
      name, holder, action, status: "held", ttlMs,
      acquiredAtMs: cur.acquiredAtMs, expiresAtMs: now + ttlMs,
      previousHolder: holder, reclaimedFrom: null,
    };
    event = "lease-renewed";
  } else {
    if (cur === null) {
      return refuse(`lease "${name}" trap ${trapId} release by "${holder}" but the lease is free — nothing to release; nothing journaled`);
    }
    if (expired) {
      return refuse(`lease "${name}" trap ${trapId} release by "${holder}" but the lease held by "${cur.holder}" expired at ${new Date(cur.expiresAtMs).toISOString()} — an expired lease is already reclaimable; nothing journaled`);
    }
    if (cur.holder !== holder) {
      return refuse(`lease "${name}" trap ${trapId} release by "${holder}" but the lease is held by "${cur.holder}" — only the holder releases; nothing journaled`);
    }
    value = {
      name, holder: null, action, status: "released", ttlMs: null,
      acquiredAtMs: cur.acquiredAtMs, expiresAtMs: cur.expiresAtMs,
      previousHolder: holder, reclaimedFrom: null,
    };
    event = "lease-released";
  }
  writeTrapResult(host, "lease", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value, requestedBy: holder });
  return { value };
}

// --------------------------------------------------------------- barrier
export const MAX_BARRIER_PARTIES = 32;
/** One barrier trap (2026-12-23f slice 2) — see
 * agentts.ts barrier(). Journal-derived per name per
 * run: barrier-arrived carries the declared parties,
 * quorum, party, duplicate flag, and deadline;
 * barrier-released journals when distinct arrivals
 * reach quorum, barrier-timeout when an arrival lands
 * after the deadline unreleased. Duplicate arrivals
 * are idempotent; replay returns the stored result
 * exactly once per call. */
export function resolveBarrierTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "BarrierRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`barrier trap ${trapId} for run ${runId} carries a non-object spec — barrier is {name?, parties, party, quorum?, timeoutMs?}; nothing journaled`);
  }
  const allowed = ["name", "parties", "party", "quorum", "timeoutMs"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `barrier trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a barrier trap (they would journal); nothing journaled`
      : `barrier trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`barrier trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`barrier trap ${trapId} name "${name}" is secret-named — name the barrier, never a credential; nothing journaled`);
  }
  const parties = arg.parties;
  if (!Array.isArray(parties) || parties.length < 1 || parties.length > MAX_BARRIER_PARTIES) {
    return refuse(`barrier "${name}" trap ${trapId} parties must be an array of 1 to ${MAX_BARRIER_PARTIES} party names; nothing journaled`);
  }
  for (const p of parties) {
    if (typeof p !== "string" || p.length > 64 || !AGENT_NAME_RE.test(p)) {
      return refuse(`barrier "${name}" trap ${trapId} party ${JSON.stringify(p)?.slice(0, 40)} is invalid — a party must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
    }
    if (isSecretStateKey(p)) {
      return refuse(`barrier "${name}" trap ${trapId} party "${p}" is secret-named — name the party, never a credential; nothing journaled`);
    }
  }
  if (new Set(parties).size !== parties.length) {
    return refuse(`barrier "${name}" trap ${trapId} parties ${JSON.stringify(parties)} repeats a party — parties are distinct; nothing journaled`);
  }
  const party = arg.party;
  if (typeof party !== "string" || !parties.includes(party)) {
    return refuse(`barrier "${name}" trap ${trapId} party ${JSON.stringify(party)?.slice(0, 40)} is not in the declared parties ${JSON.stringify(parties)}; nothing journaled`);
  }
  const quorum = arg.quorum === undefined ? parties.length : arg.quorum;
  if (!Number.isInteger(quorum) || quorum < 1 || quorum > parties.length) {
    return refuse(`barrier "${name}" trap ${trapId} carries quorum ${JSON.stringify(arg.quorum)?.slice(0, 40)} — quorum must be an integer from 1 to ${parties.length} (the party count); nothing journaled`);
  }
  if (arg.timeoutMs !== undefined &&
      (!Number.isInteger(arg.timeoutMs) || arg.timeoutMs < 50 || arg.timeoutMs > 3_600_000)) {
    return refuse(`barrier "${name}" trap ${trapId} carries timeoutMs ${JSON.stringify(arg.timeoutMs)?.slice(0, 40)} — timeoutMs must be an integer from 50 to 3600000; nothing journaled`);
  }
  const journal = host.journal(runId);
  if (journal.some((e) => e.event === "barrier-arrived" && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "barrier", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`barrier "${name}" trap ${trapId} for run ${runId} journaled barrier-arrived but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  let declared: string[] | null = null;
  let declaredQuorum: number | null = null;
  let declaredTimeout: number | null | undefined = undefined;
  let deadlineMs: number | null = null;
  const arrivedSet = new Set<string>();
  let released = false;
  let timedOut = false;
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "barrier-arrived") {
      if (!declared && Array.isArray(e.parties)) declared = e.parties;
      if (declaredQuorum === null && Number.isInteger(e.quorum)) declaredQuorum = e.quorum;
      if (declaredTimeout === undefined) declaredTimeout = e.timeoutMs ?? null;
      if (deadlineMs === null && typeof e.deadlineMs === "number") deadlineMs = e.deadlineMs;
      if (typeof e.party === "string" && !e.timedOut) arrivedSet.add(e.party);
    } else if (e.event === "barrier-released") released = true;
    else if (e.event === "barrier-timeout") timedOut = true;
  }
  if (declared && canonicalJson(declared) !== canonicalJson(parties)) {
    return refuse(`barrier "${name}" trap ${trapId} parties drift from the declared parties ${JSON.stringify(declared)} — the party list is fixed per name per run; nothing journaled`);
  }
  if (declaredQuorum !== null && declaredQuorum !== quorum) {
    return refuse(`barrier "${name}" trap ${trapId} quorum ${quorum} drifts from the declared quorum ${declaredQuorum} — the quorum is fixed per name per run; nothing journaled`);
  }
  const timeoutMs: number | null = arg.timeoutMs === undefined
    ? (declaredTimeout ?? null) : arg.timeoutMs;
  if (declaredTimeout !== undefined && declaredTimeout !== null &&
      arg.timeoutMs !== undefined && arg.timeoutMs !== declaredTimeout) {
    return refuse(`barrier "${name}" trap ${trapId} timeoutMs ${arg.timeoutMs} drifts from the declared timeoutMs ${declaredTimeout} — the timeout is fixed per name per run; nothing journaled`);
  }
  const now = Date.now();
  if (deadlineMs === null && timeoutMs !== null) deadlineMs = now + timeoutMs;
  const duplicate = arrivedSet.has(party);
  const pastDeadline = deadlineMs !== null && now > deadlineMs;
  let status: string;
  if (released) {
    arrivedSet.add(party);
    status = "released";
  } else if (timedOut || pastDeadline) {
    timedOut = true;
    status = "timeout";
  } else {
    arrivedSet.add(party);
    released = arrivedSet.size >= quorum;
    status = released ? "released" : "waiting";
  }
  const arrived = parties.filter((p: string) => arrivedSet.has(p));
  const missing = parties.filter((p: string) => !arrivedSet.has(p));
  const value = {
    name, parties, party, quorum, arrived, missing, duplicate,
    released, timedOut, status, deadlineMs,
  };
  writeTrapResult(host, "barrier", runId, trapId, value);
  host.journalEvent(runId, {
    event: "barrier-arrived", runId, trapId, ...value,
    timeoutMs,
  });
  if (status === "released" && arrived.length >= quorum &&
      !journal.some((e) => e.event === "barrier-released" && e.name === name)) {
    host.journalEvent(runId, {
      event: "barrier-released", runId, trapId, name, parties, quorum,
      arrived, party,
    });
  }
  if (status === "timeout" &&
      !journal.some((e) => e.event === "barrier-timeout" && e.name === name)) {
    host.journalEvent(runId, {
      event: "barrier-timeout", runId, trapId, name, parties, quorum,
      arrived, missing, party, deadlineMs,
    });
  }
  return { value };
}

// -------------------------------------------------------- priority-queue
export const MAX_PRIORITY_QUEUE_ITEMS = 256;
export const MAX_PRIORITY_QUEUE_PAYLOAD_BYTES = 16 * 1024;
interface PriorityQueueItem {
  item: string; priority: number; payload: unknown;
  maxDeliveries: number; seq: number; attempts: number;
  state: "pending" | "inflight" | "dead"; deliveryId: string | null;
}
/** One priorityQueue trap (2026-12-23f slice 3) —
 * see agentts.ts priorityQueue(). Journal-derived
 * per name per run: priority-queue-enqueued carries
 * item/priority/payload/maxDeliveries/seq,
 * -dequeued the deliveryId + attempt, -acked/-nacked
 * settle or redeliver (nack at maxDeliveries
 * dead-letters). Dequeue is highest priority first,
 * FIFO (lowest seq) within a priority; replay
 * returns the stored result exactly once per op. */
export function resolvePriorityQueueTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "PriorityQueueRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`priorityQueue trap ${trapId} for run ${runId} carries a non-object spec — priorityQueue is {name?, op, item?, priority?, payload?, deliveryId?, maxDeliveries?}; nothing journaled`);
  }
  const allowed = ["name", "op", "item", "priority", "payload", "deliveryId", "maxDeliveries"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `priorityQueue trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a priority-queue trap (they would journal); nothing journaled`
      : `priorityQueue trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`priorityQueue trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`priorityQueue trap ${trapId} name "${name}" is secret-named — name the queue, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (op !== "enqueue" && op !== "dequeue" && op !== "ack" && op !== "nack" && op !== "status") {
    return refuse(`priorityQueue "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be "enqueue", "dequeue", "ack", "nack", or "status"; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["priority-queue-enqueued", "priority-queue-dequeued",
    "priority-queue-acked", "priority-queue-nacked", "priority-queue-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "priority-queue", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`priorityQueue "${name}" trap ${trapId} for run ${runId} journaled a queue op but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const items = new Map<string, PriorityQueueItem>();
  let nextSeq = 1;
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "priority-queue-enqueued") {
      items.set(e.item, {
        item: e.item, priority: e.priority, payload: e.payload ?? null,
        maxDeliveries: e.maxDeliveries, seq: e.seq, attempts: 0,
        state: "pending", deliveryId: null,
      });
      nextSeq = Math.max(nextSeq, e.seq + 1);
    } else if (e.event === "priority-queue-dequeued" && e.item) {
      const it = items.get(e.item);
      if (it) { it.state = "inflight"; it.attempts = e.attempts; it.deliveryId = e.deliveryId; }
    } else if (e.event === "priority-queue-acked") {
      items.delete(e.item);
    } else if (e.event === "priority-queue-nacked") {
      const it = items.get(e.item);
      if (it) {
        it.state = e.status === "dead" ? "dead" : "pending";
        it.deliveryId = null;
      }
    }
  }
  const pendingOrder = (): PriorityQueueItem[] =>
    [...items.values()].filter((i) => i.state === "pending")
      .sort((a, b) => b.priority - a.priority || a.seq - b.seq);
  const snapshot = (status: string, focus: PriorityQueueItem | null,
    deliveryId: string | null = focus?.deliveryId ?? null) => ({
    name, op, status,
    item: focus?.item ?? null,
    priority: focus?.priority ?? null,
    payload: focus ? focus.payload : null,
    deliveryId,
    attempts: focus?.attempts ?? 0,
    pending: pendingOrder().map((i) => i.item),
    inflight: [...items.values()].filter((i) => i.state === "inflight")
      .sort((a, b) => b.priority - a.priority || a.seq - b.seq).map((i) => i.item),
    dead: [...items.values()].filter((i) => i.state === "dead")
      .sort((a, b) => b.priority - a.priority || a.seq - b.seq).map((i) => i.item),
  });
  let value: any;
  let event: string;
  let extra: any = {};
  if (op === "enqueue") {
    if (arg.deliveryId !== undefined) {
      return refuse(`priorityQueue "${name}" trap ${trapId} enqueue carries deliveryId — deliveryId belongs to ack/nack; nothing journaled`);
    }
    const item = arg.item;
    if (typeof item !== "string" || item.length > MAX_ARTIFACT_NAME_CHARS ||
        !ARTIFACT_NAME_RE.test(item)) {
      return refuse(`priorityQueue "${name}" trap ${trapId} item ${JSON.stringify(item)?.slice(0, 40)} is invalid — an item must match ${ARTIFACT_NAME_RE} and be at most ${MAX_ARTIFACT_NAME_CHARS} chars; nothing journaled`);
    }
    if (item.split(/[./]/).some((seg: string) => isSecretStateKey(seg))) {
      return refuse(`priorityQueue "${name}" trap ${trapId} item "${item}" is secret-named — name the item, never a credential; nothing journaled`);
    }
    const priority = arg.priority === undefined ? 0 : arg.priority;
    if (!Number.isInteger(priority) || priority < -1000 || priority > 1000) {
      return refuse(`priorityQueue "${name}" trap ${trapId} carries priority ${JSON.stringify(arg.priority)?.slice(0, 40)} — priority must be an integer from -1000 to 1000; nothing journaled`);
    }
    const maxDeliveries = arg.maxDeliveries === undefined ? 3 : arg.maxDeliveries;
    if (!Number.isInteger(maxDeliveries) || maxDeliveries < 1 || maxDeliveries > 10) {
      return refuse(`priorityQueue "${name}" trap ${trapId} carries maxDeliveries ${JSON.stringify(arg.maxDeliveries)?.slice(0, 40)} — maxDeliveries must be an integer from 1 to 10; nothing journaled`);
    }
    const payload = arg.payload === undefined ? null : arg.payload;
    const payloadJson = canonicalJson(payload);
    if (Buffer.byteLength(payloadJson, "utf8") > MAX_PRIORITY_QUEUE_PAYLOAD_BYTES) {
      return refuse(`priorityQueue "${name}" trap ${trapId} payload is ${Buffer.byteLength(payloadJson, "utf8")} bytes — the cap is ${MAX_PRIORITY_QUEUE_PAYLOAD_BYTES}; nothing journaled`);
    }
    const secret = secretKeyPath(payload);
    if (secret) {
      return refuse(`priorityQueue "${name}" trap ${trapId} payload carries secret-named key "${secret}" — secrets never cross a priority-queue trap (they would journal); nothing journaled`);
    }
    const existing = items.get(item);
    if (existing && existing.state !== "dead") {
      return refuse(`priorityQueue "${name}" trap ${trapId} item "${item}" is already ${existing.state} — item ids are unique while live; ack or dead-letter it first; nothing journaled`);
    }
    if (items.size >= MAX_PRIORITY_QUEUE_ITEMS) {
      return refuse(`priorityQueue "${name}" trap ${trapId} queue already holds ${items.size} items — the cap is ${MAX_PRIORITY_QUEUE_ITEMS}; nothing journaled`);
    }
    const rec: PriorityQueueItem = {
      item, priority, payload, maxDeliveries, seq: nextSeq,
      attempts: 0, state: "pending", deliveryId: null,
    };
    items.set(item, rec);
    value = snapshot("enqueued", rec, null);
    event = "priority-queue-enqueued";
    extra = { seq: rec.seq, maxDeliveries };
  } else if (op === "dequeue" || op === "status") {
    if (arg.item !== undefined || arg.priority !== undefined ||
        arg.payload !== undefined || arg.deliveryId !== undefined ||
        arg.maxDeliveries !== undefined) {
      return refuse(`priorityQueue "${name}" trap ${trapId} ${op} carries item/priority/payload/deliveryId/maxDeliveries — ${op} is {name?, op: "${op}"}; nothing journaled`);
    }
    if (op === "status") {
      value = snapshot("status", null, null);
      event = "priority-queue-status";
    } else {
      const next = pendingOrder()[0] ?? null;
      if (!next) {
        value = snapshot("empty", null, null);
      } else {
        next.state = "inflight";
        next.attempts += 1;
        next.deliveryId = `${next.item}#${next.attempts}`;
        value = snapshot("dequeued", next);
      }
      event = "priority-queue-dequeued";
    }
  } else {
    if (arg.item !== undefined || arg.priority !== undefined ||
        arg.payload !== undefined || arg.maxDeliveries !== undefined) {
      return refuse(`priorityQueue "${name}" trap ${trapId} ${op} carries item/priority/payload/maxDeliveries — ${op} is {name?, op: "${op}", deliveryId}; nothing journaled`);
    }
    const deliveryId = arg.deliveryId;
    const focus = typeof deliveryId === "string"
      ? [...items.values()].find((i) => i.state === "inflight" && i.deliveryId === deliveryId)
      : undefined;
    if (!focus) {
      return refuse(`priorityQueue "${name}" trap ${trapId} ${op} deliveryId ${JSON.stringify(deliveryId)?.slice(0, 60)} names no inflight delivery — dequeue first and ${op} the exact deliveryId; nothing journaled`);
    }
    if (op === "ack") {
      items.delete(focus.item);
      value = snapshot("acked", focus, deliveryId);
      event = "priority-queue-acked";
    } else {
      const dead = focus.attempts >= focus.maxDeliveries;
      focus.state = dead ? "dead" : "pending";
      focus.deliveryId = null;
      value = snapshot(dead ? "dead" : "nacked", focus, deliveryId);
      event = "priority-queue-nacked";
      extra = { maxDeliveries: focus.maxDeliveries };
    }
  }
  writeTrapResult(host, "priority-queue", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value, ...extra });
  return { value };
}

// -------------------------------------------------------------- sampling
export const MAX_SAMPLING_ITEMS = 256;
export const SAMPLING_ALGORITHM = "sha256-mulberry32-fisher-yates-v1";
/** Deterministic sample: mulberry32 seeded from the
 * first 4 bytes of sha256(seed + canonical items),
 * Fisher-Yates shuffle of a copy, first `count`. */
export function deterministicSample(seed: string, items: string[], count: number): string[] {
  const digest = crypto.createHash("sha256")
    .update(`${seed}\n${canonicalJson(items)}`).digest();
  let state = digest.readUInt32LE(0);
  const rand = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pool = [...items];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}
/** One sampling trap (2026-12-23f slice 4) — see
 * agentts.ts sampling(). Journal-derived per name
 * per run: sampling-sampled carries seed/items/
 * count/sample/algorithm/sampleHash; the algorithm
 * is a pure function of seed+items+count, so the
 * same inputs sample identically across replay and
 * the stored result returns exactly once per call. */
export function resolveSamplingTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "SamplingRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`sampling trap ${trapId} for run ${runId} carries a non-object spec — sampling is {name?, seed, items, count}; nothing journaled`);
  }
  const allowed = ["name", "seed", "items", "count"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `sampling trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a sampling trap (they would journal); nothing journaled`
      : `sampling trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`sampling trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`sampling trap ${trapId} name "${name}" is secret-named — name the sample, never a credential; nothing journaled`);
  }
  const seed = arg.seed;
  if (typeof seed !== "string" || seed.length < 1 || seed.length > 128 ||
      /[\u0000-\u001f\u007f]/.test(seed)) {
    return refuse(`sampling "${name}" trap ${trapId} seed must be a string of 1 to 128 chars without control characters; nothing journaled`);
  }
  const items = arg.items;
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_SAMPLING_ITEMS) {
    return refuse(`sampling "${name}" trap ${trapId} items must be an array of 1 to ${MAX_SAMPLING_ITEMS} item names; nothing journaled`);
  }
  for (const item of items) {
    if (typeof item !== "string" || item.length > MAX_ARTIFACT_NAME_CHARS ||
        !ARTIFACT_NAME_RE.test(item)) {
      return refuse(`sampling "${name}" trap ${trapId} item ${JSON.stringify(item)?.slice(0, 40)} is invalid — an item must match ${ARTIFACT_NAME_RE} and be at most ${MAX_ARTIFACT_NAME_CHARS} chars; nothing journaled`);
    }
    if (item.split(/[./]/).some((seg: string) => isSecretStateKey(seg))) {
      return refuse(`sampling "${name}" trap ${trapId} item "${item}" is secret-named — name the item, never a credential; nothing journaled`);
    }
  }
  if (new Set(items).size !== items.length) {
    return refuse(`sampling "${name}" trap ${trapId} items ${JSON.stringify(items).slice(0, 120)} repeats an item — items are distinct, sampling is without replacement; nothing journaled`);
  }
  const count = arg.count;
  if (!Number.isInteger(count) || count < 0 || count > items.length) {
    return refuse(`sampling "${name}" trap ${trapId} carries count ${JSON.stringify(arg.count)?.slice(0, 40)} — count must be an integer from 0 to ${items.length} (the item count); nothing journaled`);
  }
  const journal = host.journal(runId);
  if (journal.some((e) => e.event === "sampling-sampled" && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "sampling", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`sampling "${name}" trap ${trapId} for run ${runId} journaled sampling-sampled but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const sample = deterministicSample(seed, items, count);
  const value = {
    name, seed, items, count, sample,
    algorithm: SAMPLING_ALGORITHM,
    sampleHash: sha256Hex(canonicalJson(sample)),
  };
  writeTrapResult(host, "sampling", runId, trapId, value);
  host.journalEvent(runId, { event: "sampling-sampled", runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------------------ diff
export const MAX_DIFF_INPUT_BYTES = 64 * 1024;
export const MAX_DIFF_CHANGES = 256;
export interface DiffChangeRecord {
  path: string; kind: string; before: unknown; after: unknown;
}
/** Structured JSON diff: objects recurse sorted
 * keys, arrays index-wise, type/scalar change is
 * one changed entry, one-sided key/index is
 * added/removed with the whole subtree. */
export function structuredDiff(before: unknown, after: unknown,
  at = "$", out: DiffChangeRecord[] = []): DiffChangeRecord[] {
  const bObj = before !== null && typeof before === "object" && !Array.isArray(before);
  const aObj = after !== null && typeof after === "object" && !Array.isArray(after);
  const bArr = Array.isArray(before);
  const aArr = Array.isArray(after);
  if (bObj && aObj) {
    const keys = [...new Set([
      ...Object.keys(before as object), ...Object.keys(after as object),
    ])].sort();
    for (const k of keys) {
      const inB = k in (before as object);
      const inA = k in (after as object);
      const p = `${at}.${k}`;
      if (inB && !inA) {
        out.push({ path: p, kind: "removed",
          before: (before as any)[k], after: null });
      } else if (!inB && inA) {
        out.push({ path: p, kind: "added",
          before: null, after: (after as any)[k] });
      } else {
        structuredDiff((before as any)[k], (after as any)[k], p, out);
      }
    }
    return out;
  }
  if (bArr && aArr) {
    const n = Math.max((before as unknown[]).length, (after as unknown[]).length);
    for (let i = 0; i < n; i++) {
      const p = `${at}[${i}]`;
      if (i >= (after as unknown[]).length) {
        out.push({ path: p, kind: "removed",
          before: (before as unknown[])[i], after: null });
      } else if (i >= (before as unknown[]).length) {
        out.push({ path: p, kind: "added",
          before: null, after: (after as unknown[])[i] });
      } else {
        structuredDiff((before as unknown[])[i], (after as unknown[])[i], p, out);
      }
    }
    return out;
  }
  if (canonicalJson(before) !== canonicalJson(after)) {
    out.push({ path: at, kind: "changed", before, after });
  }
  return out;
}
/** One diff trap (2026-12-23f slice 5) — see
 * agentts.ts diff(). Journal-derived per name per
 * run: diff-computed carries the change list and
 * counts; oversized input or a change list over
 * maxChanges refuses named, nothing journaled;
 * replay returns the stored result exactly once. */
export function resolveDiffTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "DiffRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`diff trap ${trapId} for run ${runId} carries a non-object spec — diff is {name?, before, after, maxChanges?}; nothing journaled`);
  }
  const allowed = ["name", "before", "after", "maxChanges"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `diff trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a diff trap (they would journal); nothing journaled`
      : `diff trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`diff trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`diff trap ${trapId} name "${name}" is secret-named — name the diff, never a credential; nothing journaled`);
  }
  if (!("before" in arg) || !("after" in arg)) {
    return refuse(`diff "${name}" trap ${trapId} must carry both before and after — diff is {name?, before, after, maxChanges?}; nothing journaled`);
  }
  const maxChanges = arg.maxChanges === undefined ? MAX_DIFF_CHANGES : arg.maxChanges;
  if (!Number.isInteger(maxChanges) || maxChanges < 1 || maxChanges > MAX_DIFF_CHANGES) {
    return refuse(`diff "${name}" trap ${trapId} carries maxChanges ${JSON.stringify(arg.maxChanges)?.slice(0, 40)} — maxChanges must be an integer from 1 to ${MAX_DIFF_CHANGES}; nothing journaled`);
  }
  for (const side of ["before", "after"] as const) {
    const bytes = Buffer.byteLength(canonicalJson(arg[side]), "utf8");
    if (bytes > MAX_DIFF_INPUT_BYTES) {
      return refuse(`diff "${name}" trap ${trapId} ${side} is ${bytes} bytes — oversized, the cap is ${MAX_DIFF_INPUT_BYTES} bytes per side; nothing journaled`);
    }
    const secret = secretKeyPath(arg[side]);
    if (secret) {
      return refuse(`diff "${name}" trap ${trapId} ${side} carries secret-named key "${secret}" — secrets never cross a diff trap (they would journal); nothing journaled`);
    }
  }
  const journal = host.journal(runId);
  if (journal.some((e) => e.event === "diff-computed" && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "diff", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`diff "${name}" trap ${trapId} for run ${runId} journaled diff-computed but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const changes = structuredDiff(arg.before, arg.after);
  if (changes.length > maxChanges) {
    return refuse(`diff "${name}" trap ${trapId} computed ${changes.length} changes — oversized, over maxChanges ${maxChanges}; narrow the values or raise maxChanges (cap ${MAX_DIFF_CHANGES}); nothing journaled`);
  }
  const value = {
    name, changes,
    added: changes.filter((c) => c.kind === "added").length,
    removed: changes.filter((c) => c.kind === "removed").length,
    changed: changes.filter((c) => c.kind === "changed").length,
    total: changes.length,
    identical: changes.length === 0,
  };
  writeTrapResult(host, "diff", runId, trapId, value);
  host.journalEvent(runId, { event: "diff-computed", runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------------- assertion
export function validateAssertionAnswer(value: unknown):
  { decision: "override" | "fail"; by: string; reason: string } {
  const v: any = value && typeof value === "object" ? value : {};
  const decision = v.decision ?? v.answer;
  if (decision !== "override" && decision !== "fail") {
    throw new AgentTrapRefusal(
      `assertion answer decision ${JSON.stringify(decision)?.slice(0, 40)} is invalid — decision must be "override" or "fail" (agentts assertion override|fail <runId>)`);
  }
  const by = v.by === undefined ? "operator" : v.by;
  if (typeof by !== "string" || by.length > 64 || !AGENT_NAME_RE.test(by)) {
    throw new AgentTrapRefusal(
      `assertion answer by ${JSON.stringify(by)?.slice(0, 40)} is invalid — by must match ${AGENT_NAME_RE} and be at most 64 chars`);
  }
  const reason = v.reason === undefined ? "" : v.reason;
  if (typeof reason !== "string" || reason.length > 512) {
    throw new AgentTrapRefusal(
      `assertion answer reason must be a string of at most 512 chars`);
  }
  return { decision, by, reason };
}
/** One assertion trap (2026-12-23f slice 6) — see
 * agentts.ts assertion(). Pass journals
 * assertion-passed and continues; failure journals
 * assertion-parked and parks held like feedback; an
 * operator override journals assertion-overridden
 * and resumes, fail journals assertion-failed and
 * throws AssertionFailure (replay throws the same,
 * never re-parks). Stored results replay exactly
 * once across SIGKILL. */
export function resolveAssertionTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer | typeof HOLD {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "AssertionRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`assertion trap ${trapId} for run ${runId} carries a non-object spec — assertion is {name?, condition, message?, detail?}; nothing journaled`);
  }
  const allowed = ["name", "condition", "message", "detail"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `assertion trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross an assertion trap (they would journal); nothing journaled`
      : `assertion trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`assertion trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`assertion trap ${trapId} name "${name}" is secret-named — name the invariant, never a credential; nothing journaled`);
  }
  if (typeof arg.condition !== "boolean") {
    return refuse(`assertion "${name}" trap ${trapId} carries condition ${JSON.stringify(arg.condition)?.slice(0, 40)} — condition must be a boolean; nothing journaled`);
  }
  const message = arg.message === undefined
    ? `assertion "${name}" failed` : arg.message;
  if (typeof message !== "string" || message.length > 512) {
    return refuse(`assertion "${name}" trap ${trapId} message must be a string of at most 512 chars; nothing journaled`);
  }
  if (arg.detail !== undefined &&
      (typeof arg.detail !== "string" || arg.detail.length > 1024)) {
    return refuse(`assertion "${name}" trap ${trapId} detail must be a string of at most 1024 chars; nothing journaled`);
  }
  const journal = host.journal(runId);
  const settled = journal.find((e) =>
    (e.event === "assertion-passed" || e.event === "assertion-overridden" ||
     e.event === "assertion-failed") && e.trapId === trapId);
  if (settled?.event === "assertion-failed") {
    return { throw: {
      name: "AssertionFailure",
      message: `assertion "${name}" failed and was settled fail by ${settled.by ?? "operator"}${settled.reason ? `: ${settled.reason}` : ""} — ${message}`,
    } };
  }
  if (settled) {
    try {
      const stored = readTrapResult(host, "assertion", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`assertion "${name}" trap ${trapId} for run ${runId} journaled ${settled.event} but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  if (arg.condition) {
    const value = {
      name, condition: true, passed: true, status: "passed",
      message, overridden: false, by: null, reason: null,
    };
    writeTrapResult(host, "assertion", runId, trapId, value);
    host.journalEvent(runId, {
      event: "assertion-passed", runId, trapId, ...value,
      ...(arg.detail !== undefined ? { detail: arg.detail } : {}),
    });
    return { value };
  }
  const parked = journal.find((e) =>
    e.event === "assertion-parked" && e.trapId === trapId);
  if (!parked) {
    host.journalEvent(runId, {
      event: "assertion-parked", runId, trapId, name,
      condition: false, message,
      ...(arg.detail !== undefined ? { detail: arg.detail } : {}),
      question: `Assertion "${name}" failed: ${message} — override to resume or fail to settle: agentts assertion override ${runId} [--by NAME] [--reason TEXT] | agentts assertion fail ${runId} [--by NAME] [--reason TEXT]`,
      options: ["override", "fail"],
    });
    return HOLD;
  }
  const delivered = host.takeGateAnswer(runId);
  if (!delivered.found) return HOLD;
  let answer: { decision: "override" | "fail"; by: string; reason: string };
  try {
    answer = validateAssertionAnswer(delivered.value);
  } catch (e) {
    return refuse(`assertion "${name}" trap ${trapId} for run ${runId}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (answer.decision === "fail") {
    host.journalEvent(runId, {
      event: "assertion-failed", runId, trapId, name,
      condition: false, message, by: answer.by, reason: answer.reason,
    });
    return { throw: {
      name: "AssertionFailure",
      message: `assertion "${name}" failed and was settled fail by ${answer.by}${answer.reason ? `: ${answer.reason}` : ""} — ${message}`,
    } };
  }
  const value = {
    name, condition: false, passed: false, status: "overridden",
    message, overridden: true, by: answer.by, reason: answer.reason,
  };
  writeTrapResult(host, "assertion", runId, trapId, value);
  host.journalEvent(runId, {
    event: "assertion-overridden", runId, trapId, ...value,
    ...(arg.detail !== undefined ? { detail: arg.detail } : {}),
  });
  return { value };
}

// --------------------------------------------------------------- routing
export const MAX_ROUTING_RULES = 32;
export const MAX_ROUTING_INPUT_BYTES = 16 * 1024;
const ROUTING_OPS = ["equals", "notEquals", "contains",
  "gt", "gte", "lt", "lte", "exists"];
const ROUTING_FIELD_RE = /^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z][A-Za-z0-9_-]*)*$/;
function routingFieldValue(input: any, field: string):
  { present: boolean; value: unknown } {
  let cur: any = input;
  for (const seg of field.split(".")) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur) || !(seg in cur)) {
      return { present: false, value: null };
    }
    cur = cur[seg];
  }
  return { present: true, value: cur };
}
function routingRuleMatches(input: any, rule: any): boolean {
  const { present, value } = routingFieldValue(input, rule.field);
  switch (rule.op) {
    case "exists": return present;
    case "equals":
      return present && canonicalJson(value) === canonicalJson(rule.value ?? null);
    case "notEquals":
      return present && canonicalJson(value) !== canonicalJson(rule.value ?? null);
    case "contains":
      if (!present) return false;
      if (typeof value === "string" && typeof rule.value === "string") {
        return value.includes(rule.value);
      }
      if (Array.isArray(value)) {
        return value.some((v) => canonicalJson(v) === canonicalJson(rule.value ?? null));
      }
      return false;
    case "gt": return present && typeof value === "number" &&
      typeof rule.value === "number" && value > rule.value;
    case "gte": return present && typeof value === "number" &&
      typeof rule.value === "number" && value >= rule.value;
    case "lt": return present && typeof value === "number" &&
      typeof rule.value === "number" && value < rule.value;
    case "lte": return present && typeof value === "number" &&
      typeof rule.value === "number" && value <= rule.value;
    default: return false;
  }
}
/** One routing trap (2026-12-23f slice 7) — see
 * agentts.ts routing(). First matching rule wins,
 * deterministically; routing-routed journals the
 * target, matched rule index, reason, and input
 * hash (never the input) per name per run.
 * No-match without a defaultTarget refuses named,
 * nothing journaled; replay returns the stored
 * decision exactly once. */
export function resolveRoutingTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "RoutingRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`routing trap ${trapId} for run ${runId} carries a non-object spec — routing is {name?, input, rules, defaultTarget?}; nothing journaled`);
  }
  const allowed = ["name", "input", "rules", "defaultTarget"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `routing trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a routing trap (they would journal); nothing journaled`
      : `routing trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`routing trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`routing trap ${trapId} name "${name}" is secret-named — name the router, never a credential; nothing journaled`);
  }
  const targetCheck = (target: unknown, what: string): string | null => {
    if (typeof target !== "string" || target.length > 64 ||
        !AGENT_NAME_RE.test(target)) {
      return `routing "${name}" trap ${trapId} ${what} ${JSON.stringify(target)?.slice(0, 40)} is invalid — a target must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`;
    }
    if (isSecretStateKey(target)) {
      return `routing "${name}" trap ${trapId} ${what} "${target}" is secret-named — name the target, never a credential; nothing journaled`;
    }
    return null;
  };
  const input = arg.input;
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return refuse(`routing "${name}" trap ${trapId} input must be a JSON object of named fields; nothing journaled`);
  }
  const inputBytes = Buffer.byteLength(canonicalJson(input), "utf8");
  if (inputBytes > MAX_ROUTING_INPUT_BYTES) {
    return refuse(`routing "${name}" trap ${trapId} input is ${inputBytes} bytes — oversized, the cap is ${MAX_ROUTING_INPUT_BYTES}; nothing journaled`);
  }
  const secret = secretKeyPath(input);
  if (secret) {
    return refuse(`routing "${name}" trap ${trapId} input carries secret-named key "${secret}" — secrets never cross a routing trap (they would journal); nothing journaled`);
  }
  const rules = arg.rules;
  if (!Array.isArray(rules) || rules.length < 1 || rules.length > MAX_ROUTING_RULES) {
    return refuse(`routing "${name}" trap ${trapId} rules must be an array of 1 to ${MAX_ROUTING_RULES} rules; nothing journaled`);
  }
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
      return refuse(`routing "${name}" trap ${trapId} rule ${i} is not an object — a rule is {target, field, op, value?}; nothing journaled`);
    }
    const badRule = unknownField(rule, ["target", "field", "op", "value"]);
    if (badRule) {
      return refuse(isSecretStateKey(badRule)
        ? `routing "${name}" trap ${trapId} rule ${i} carries secret-named field "${badRule}" — secrets never cross a routing trap; nothing journaled`
        : `routing "${name}" trap ${trapId} rule ${i} carries unknown field "${badRule}" — allowed rule fields are target, field, op, value; nothing journaled`);
    }
    const tErr = targetCheck(rule.target, `rule ${i} target`);
    if (tErr) return refuse(tErr);
    if (typeof rule.field !== "string" || rule.field.length > 128 ||
        !ROUTING_FIELD_RE.test(rule.field)) {
      return refuse(`routing "${name}" trap ${trapId} rule ${i} field ${JSON.stringify(rule.field)?.slice(0, 40)} is invalid — a field is a dotted path matching ${ROUTING_FIELD_RE}; nothing journaled`);
    }
    if (rule.field.split(".").some((seg: string) => isSecretStateKey(seg))) {
      return refuse(`routing "${name}" trap ${trapId} rule ${i} field "${rule.field}" is secret-named — route on a named field, never a credential; nothing journaled`);
    }
    if (!ROUTING_OPS.includes(rule.op)) {
      return refuse(`routing "${name}" trap ${trapId} rule ${i} carries op ${JSON.stringify(rule.op)?.slice(0, 40)} — op must be one of ${ROUTING_OPS.join(", ")}; nothing journaled`);
    }
    if (rule.op === "exists" && rule.value !== undefined) {
      return refuse(`routing "${name}" trap ${trapId} rule ${i} op "exists" carries a value — exists tests presence only; nothing journaled`);
    }
    if (["gt", "gte", "lt", "lte"].includes(rule.op) &&
        typeof rule.value !== "number") {
      return refuse(`routing "${name}" trap ${trapId} rule ${i} op "${rule.op}" value must be a number; nothing journaled`);
    }
    if (rule.value !== undefined) {
      const vSecret = secretKeyPath(rule.value);
      if (vSecret) {
        return refuse(`routing "${name}" trap ${trapId} rule ${i} value carries secret-named key "${vSecret}" — secrets never cross a routing trap; nothing journaled`);
      }
    }
  }
  if (arg.defaultTarget !== undefined) {
    const dErr = targetCheck(arg.defaultTarget, "defaultTarget");
    if (dErr) return refuse(dErr);
  }
  const journal = host.journal(runId);
  if (journal.some((e) => e.event === "routing-routed" && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "routing", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`routing "${name}" trap ${trapId} for run ${runId} journaled routing-routed but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  let matchedRuleIndex = -1;
  for (let i = 0; i < rules.length; i++) {
    if (routingRuleMatches(input, rules[i])) { matchedRuleIndex = i; break; }
  }
  let target: string;
  let reason: string;
  if (matchedRuleIndex >= 0) {
    target = rules[matchedRuleIndex].target;
    reason = "rule";
  } else if (arg.defaultTarget !== undefined) {
    target = arg.defaultTarget;
    reason = "default";
  } else {
    return refuse(`routing "${name}" trap ${trapId} no-match: none of the ${rules.length} rules matched input fields [${Object.keys(input).sort().join(", ")}] and no defaultTarget was given — add a rule or a defaultTarget; nothing journaled`);
  }
  const value = {
    name, target, matchedRuleIndex, reason,
    ruleCount: rules.length,
    inputHash: sha256Hex(canonicalJson(input)),
  };
  writeTrapResult(host, "routing", runId, trapId, value);
  host.journalEvent(runId, {
    event: "routing-routed", runId, trapId, ...value,
    ...(matchedRuleIndex >= 0
      ? { matchedField: rules[matchedRuleIndex].field,
          matchedOp: rules[matchedRuleIndex].op }
      : {}),
  });
  return { value };
}

// ---------------------------------------------------------- deduplication
export const MAX_DEDUPLICATION_WINDOW = 1024;
export const DEFAULT_DEDUPLICATION_WINDOW = 256;
/** One deduplication trap (2026-12-23g slice 1) — see
 * agentts.ts deduplication(). Journal-derived per
 * name per run: deduplication-seen/-duplicate carry
 * item + window + counts, so the bounded seen-set
 * (the last `window` distinct items, oldest evicted)
 * is exact across SIGKILL; the first occurrence
 * passes, a repeat inside the window is suppressed
 * named duplicate, an item evicted from the window
 * passes again as new. Replay returns the stored
 * result exactly once per call. */
export function resolveDeduplicationTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "DeduplicationRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`deduplication trap ${trapId} for run ${runId} carries a non-object spec — deduplication is {name?, item, window?}; nothing journaled`);
  }
  const allowed = ["name", "item", "window"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `deduplication trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a deduplication trap (they would journal); nothing journaled`
      : `deduplication trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`deduplication trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`deduplication trap ${trapId} name "${name}" is secret-named — name the deduplicator, never a credential; nothing journaled`);
  }
  const item = arg.item;
  if (typeof item !== "string" || item.length > 128 || !AGENT_NAME_RE.test(item)) {
    return refuse(`deduplication "${name}" trap ${trapId} item ${JSON.stringify(item)?.slice(0, 40)} is invalid — an item must match ${AGENT_NAME_RE} and be at most 128 chars; nothing journaled`);
  }
  if (isSecretStateKey(item)) {
    return refuse(`deduplication "${name}" trap ${trapId} item "${item}" is secret-named — name the item, never a credential; nothing journaled`);
  }
  if (arg.window !== undefined &&
      (!Number.isInteger(arg.window) || arg.window < 1 ||
       arg.window > MAX_DEDUPLICATION_WINDOW)) {
    return refuse(`deduplication "${name}" trap ${trapId} carries window ${JSON.stringify(arg.window)?.slice(0, 40)} — window must be an integer from 1 to ${MAX_DEDUPLICATION_WINDOW}; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["deduplication-seen", "deduplication-duplicate"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "deduplication", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`deduplication "${name}" trap ${trapId} for run ${runId} journaled a deduplication decision but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  let declaredWindow: number | null = null;
  const seenOrder: string[] = [];
  let duplicateCount = 0;
  let totalCount = 0;
  for (const e of journal) {
    if (e.name !== name || !events.includes(e.event)) continue;
    if (declaredWindow === null && Number.isInteger(e.window)) declaredWindow = e.window;
    totalCount++;
    if (e.event === "deduplication-duplicate") duplicateCount++;
    else if (typeof e.item === "string") {
      const at = seenOrder.indexOf(e.item);
      if (at >= 0) seenOrder.splice(at, 1);
      seenOrder.push(e.item);
      const w = Number.isInteger(e.window) ? e.window : seenOrder.length;
      while (seenOrder.length > w) seenOrder.shift();
    }
  }
  const window: number = arg.window === undefined
    ? (declaredWindow ?? DEFAULT_DEDUPLICATION_WINDOW) : arg.window;
  if (declaredWindow !== null && arg.window !== undefined &&
      arg.window !== declaredWindow) {
    return refuse(`deduplication "${name}" trap ${trapId} window ${arg.window} drifts from the declared window ${declaredWindow} — the window is fixed per name per run; nothing journaled`);
  }
  const live = seenOrder.slice(-window);
  const duplicate = live.includes(item);
  let seenCount = live.length;
  let evicted: string | null = null;
  if (!duplicate) {
    seenCount = Math.min(live.length + 1, window);
    if (live.length >= window) evicted = live[0];
  }
  const value = {
    name, item, duplicate, window, seenCount,
    duplicateCount: duplicateCount + (duplicate ? 1 : 0),
    totalCount: totalCount + 1, evicted,
    firstSeenIndex: duplicate ? live.indexOf(item) : seenCount - 1,
  };
  writeTrapResult(host, "deduplication", runId, trapId, value);
  host.journalEvent(runId, {
    event: duplicate ? "deduplication-duplicate" : "deduplication-seen",
    runId, trapId, ...value,
  });
  return { value };
}

// --------------------------------------------------------------- batching
export const MAX_BATCHING_SIZE = 256;
export const MIN_BATCHING_AGE_MS = 50;
export const MAX_BATCHING_AGE_MS = 3_600_000;
/** One batching trap (2026-12-23g slice 2) — see
 * agentts.ts batching(). Journal-derived per name
 * per run: batching-added carries item/size/
 * maxAgeMs/addedAtMs, batching-flushed carries the
 * batch, batchIndex, flushReason (size/age/manual)
 * and partial flag, so pending items and flush
 * history are exact across SIGKILL and a flush
 * journals exactly once. Reaching `size` flushes;
 * an add landing after the oldest pending item
 * aged past maxAgeMs flushes the pending batch
 * first (reason age, partial named) then adds;
 * flush op flushes pending partial named, empty
 * flush refuses named. Replay returns the stored
 * result exactly once per call. */
export function resolveBatchingTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "BatchingRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`batching trap ${trapId} for run ${runId} carries a non-object spec — batching is {name?, op, item?, size?, maxAgeMs?}; nothing journaled`);
  }
  const allowed = ["name", "op", "item", "size", "maxAgeMs"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `batching trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a batching trap (they would journal); nothing journaled`
      : `batching trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`batching trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`batching trap ${trapId} name "${name}" is secret-named — name the batch, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (op !== "add" && op !== "flush" && op !== "status") {
    return refuse(`batching "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be "add", "flush", or "status"; nothing journaled`);
  }
  if (op === "add") {
    if (typeof arg.item !== "string" || arg.item.length > 128 ||
        !AGENT_NAME_RE.test(arg.item)) {
      return refuse(`batching "${name}" trap ${trapId} item ${JSON.stringify(arg.item)?.slice(0, 40)} is invalid — an item must match ${AGENT_NAME_RE} and be at most 128 chars; nothing journaled`);
    }
    if (isSecretStateKey(arg.item)) {
      return refuse(`batching "${name}" trap ${trapId} item "${arg.item}" is secret-named — name the item, never a credential; nothing journaled`);
    }
  } else if (arg.item !== undefined) {
    return refuse(`batching "${name}" trap ${trapId} op "${op}" carries item — item belongs to add only; nothing journaled`);
  }
  if (arg.size !== undefined &&
      (!Number.isInteger(arg.size) || arg.size < 1 ||
       arg.size > MAX_BATCHING_SIZE)) {
    return refuse(`batching "${name}" trap ${trapId} carries size ${JSON.stringify(arg.size)?.slice(0, 40)} — size must be an integer from 1 to ${MAX_BATCHING_SIZE}; nothing journaled`);
  }
  if (arg.maxAgeMs !== undefined &&
      (!Number.isInteger(arg.maxAgeMs) || arg.maxAgeMs < MIN_BATCHING_AGE_MS ||
       arg.maxAgeMs > MAX_BATCHING_AGE_MS)) {
    return refuse(`batching "${name}" trap ${trapId} carries maxAgeMs ${JSON.stringify(arg.maxAgeMs)?.slice(0, 40)} — maxAgeMs must be an integer from ${MIN_BATCHING_AGE_MS} to ${MAX_BATCHING_AGE_MS}; nothing journaled`);
  }
  if (op !== "add" && (arg.size !== undefined || arg.maxAgeMs !== undefined)) {
    return refuse(`batching "${name}" trap ${trapId} op "${op}" carries size/maxAgeMs — thresholds belong to add only; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["batching-added", "batching-flushed", "batching-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "batching", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`batching "${name}" trap ${trapId} for run ${runId} journaled a batching transition but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  let declaredSize: number | null = null;
  let declaredAge: number | null | undefined = undefined;
  let pending: string[] = [];
  let pendingSinceMs: number | null = null;
  let flushCount = 0;
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "batching-added") {
      if (declaredSize === null && Number.isInteger(e.size)) declaredSize = e.size;
      if (declaredAge === undefined) declaredAge = e.maxAgeMs ?? null;
      if (typeof e.item === "string") {
        if (!pending.length && typeof e.addedAtMs === "number") {
          pendingSinceMs = e.addedAtMs;
        }
        pending.push(e.item);
      }
    } else if (e.event === "batching-flushed") {
      flushCount++;
      const batch: string[] = Array.isArray(e.batch) ? e.batch : [];
      pending = pending.slice(batch.length);
      if (!pending.length) pendingSinceMs = null;
    }
  }
  const size: number | null = arg.size === undefined ? declaredSize : arg.size;
  if (declaredSize !== null && arg.size !== undefined && arg.size !== declaredSize) {
    return refuse(`batching "${name}" trap ${trapId} size ${arg.size} drifts from the declared size ${declaredSize} — the size threshold is fixed per name per run; nothing journaled`);
  }
  const maxAgeMs: number | null = arg.maxAgeMs === undefined
    ? (declaredAge ?? null) : arg.maxAgeMs;
  if (declaredAge !== undefined && declaredAge !== null &&
      arg.maxAgeMs !== undefined && arg.maxAgeMs !== declaredAge) {
    return refuse(`batching "${name}" trap ${trapId} maxAgeMs ${arg.maxAgeMs} drifts from the declared maxAgeMs ${declaredAge} — the age threshold is fixed per name per run; nothing journaled`);
  }
  const now = Date.now();
  const flushedBatches: { batch: string[]; batchIndex: number;
    flushReason: string; partial: boolean }[] = [];
  let value: any;
  if (op === "status") {
    value = {
      name, op, item: null, size, maxAgeMs,
      pending: [...pending], pendingCount: pending.length,
      flushed: false, batch: null, batchIndex: null,
      flushReason: null, partial: false, flushCount,
    };
    writeTrapResult(host, "batching", runId, trapId, value);
    host.journalEvent(runId, { event: "batching-status", runId, trapId, ...value });
    return { value };
  }
  if (op === "flush") {
    if (!pending.length) {
      return refuse(`batching "${name}" trap ${trapId} flush but the batch is empty — nothing pending to flush; nothing journaled`);
    }
    const batch = [...pending];
    const partial = size !== null && batch.length < size;
    value = {
      name, op, item: null, size, maxAgeMs,
      pending: [], pendingCount: 0,
      flushed: true, batch, batchIndex: flushCount,
      flushReason: "manual", partial, flushCount: flushCount + 1,
    };
    writeTrapResult(host, "batching", runId, trapId, value);
    host.journalEvent(runId, {
      event: "batching-flushed", runId, trapId, name, op,
      batch, batchIndex: flushCount, flushReason: "manual",
      partial, size, maxAgeMs, flushedAtMs: now,
    });
    return { value };
  }
  if (size === null) {
    return refuse(`batching "${name}" trap ${trapId} add without size — the first add declares the size threshold (1 to ${MAX_BATCHING_SIZE}); nothing journaled`);
  }
  if (pending.length && maxAgeMs !== null && pendingSinceMs !== null &&
      now - pendingSinceMs >= maxAgeMs) {
    flushedBatches.push({
      batch: [...pending], batchIndex: flushCount,
      flushReason: "age", partial: pending.length < size,
    });
    pending = [];
    pendingSinceMs = null;
    flushCount++;
  }
  pending.push(arg.item);
  if (pending.length >= size) {
    flushedBatches.push({
      batch: [...pending], batchIndex: flushCount,
      flushReason: "size", partial: false,
    });
    pending = [];
    pendingSinceMs = null;
    flushCount++;
  }
  const last = flushedBatches[flushedBatches.length - 1] ?? null;
  value = {
    name, op, item: arg.item, size, maxAgeMs,
    pending: [...pending], pendingCount: pending.length,
    flushed: last !== null, batch: last?.batch ?? null,
    batchIndex: last?.batchIndex ?? null,
    flushReason: last?.flushReason ?? null,
    partial: last?.partial ?? false, flushCount,
  };
  writeTrapResult(host, "batching", runId, trapId, value);
  for (const f of flushedBatches) {
    if (f.flushReason === "age") {
      host.journalEvent(runId, {
        event: "batching-flushed", runId, trapId, name, op,
        batch: f.batch, batchIndex: f.batchIndex,
        flushReason: f.flushReason, partial: f.partial,
        size, maxAgeMs, flushedAtMs: now,
      });
    }
  }
  host.journalEvent(runId, {
    event: "batching-added", runId, trapId, name, op,
    item: arg.item, size, maxAgeMs, addedAtMs: now,
    pendingCount: value.pendingCount,
  });
  for (const f of flushedBatches) {
    if (f.flushReason === "size") {
      host.journalEvent(runId, {
        event: "batching-flushed", runId, trapId, name, op,
        batch: f.batch, batchIndex: f.batchIndex,
        flushReason: f.flushReason, partial: f.partial,
        size, maxAgeMs, flushedAtMs: now,
      });
    }
  }
  return { value };
}

// ------------------------------------------------------------ aggregation
export const MAX_AGGREGATION_ITEMS = 256;
export const MAX_AGGREGATION_VALUE = 1e15;
/** One aggregation trap (2026-12-23g slice 3) — see
 * agentts.ts aggregation(). Deterministic
 * sum/count/min/max/avg over named numeric items;
 * aggregation-computed journals the aggregates,
 * item names, min/max items, and the items hash
 * (never the raw item list) per name per run.
 * Ties for min/max keep the first item. Empty,
 * duplicate, oversized, or non-numeric items refuse
 * named, nothing journaled; replay returns the
 * stored result exactly once per call. */
export function resolveAggregationTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "AggregationRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`aggregation trap ${trapId} for run ${runId} carries a non-object spec — aggregation is {name?, items}; nothing journaled`);
  }
  const allowed = ["name", "items"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `aggregation trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross an aggregation trap (they would journal); nothing journaled`
      : `aggregation trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`aggregation trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`aggregation trap ${trapId} name "${name}" is secret-named — name the aggregation, never a credential; nothing journaled`);
  }
  const items = arg.items;
  if (!Array.isArray(items) || items.length < 1 ||
      items.length > MAX_AGGREGATION_ITEMS) {
    return refuse(`aggregation "${name}" trap ${trapId} items must be an array of 1 to ${MAX_AGGREGATION_ITEMS} named numeric items — empty aggregation refused; nothing journaled`);
  }
  const seenNames = new Set<string>();
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it || typeof it !== "object" || Array.isArray(it)) {
      return refuse(`aggregation "${name}" trap ${trapId} item ${i} is not an object — an item is {name, value}; nothing journaled`);
    }
    const badItem = unknownField(it, ["name", "value"]);
    if (badItem) {
      return refuse(isSecretStateKey(badItem)
        ? `aggregation "${name}" trap ${trapId} item ${i} carries secret-named field "${badItem}" — secrets never cross an aggregation trap; nothing journaled`
        : `aggregation "${name}" trap ${trapId} item ${i} carries unknown field "${badItem}" — allowed item fields are name, value; nothing journaled`);
    }
    if (typeof it.name !== "string" || it.name.length > 64 ||
        !AGENT_NAME_RE.test(it.name)) {
      return refuse(`aggregation "${name}" trap ${trapId} item ${i} name ${JSON.stringify(it.name)?.slice(0, 40)} is invalid — an item name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
    }
    if (isSecretStateKey(it.name)) {
      return refuse(`aggregation "${name}" trap ${trapId} item "${it.name}" is secret-named — name the item, never a credential; nothing journaled`);
    }
    if (seenNames.has(it.name)) {
      return refuse(`aggregation "${name}" trap ${trapId} item "${it.name}" repeats — item names are distinct; nothing journaled`);
    }
    seenNames.add(it.name);
    if (typeof it.value !== "number" || !Number.isFinite(it.value) ||
        Math.abs(it.value) > MAX_AGGREGATION_VALUE) {
      return refuse(`aggregation "${name}" trap ${trapId} item "${it.name}" value ${JSON.stringify(it.value)?.slice(0, 40)} is non-numeric or oversized — a value must be a finite number with absolute value at most ${MAX_AGGREGATION_VALUE}; nothing journaled`);
    }
  }
  const journal = host.journal(runId);
  if (journal.some((e) => e.event === "aggregation-computed" && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "aggregation", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`aggregation "${name}" trap ${trapId} for run ${runId} journaled aggregation-computed but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  let sum = 0;
  let minItem = items[0];
  let maxItem = items[0];
  for (const it of items) {
    sum += it.value;
    if (it.value < minItem.value) minItem = it;
    if (it.value > maxItem.value) maxItem = it;
  }
  const value = {
    name, count: items.length, sum,
    min: minItem.value, max: maxItem.value,
    avg: sum / items.length,
    minItem: minItem.name, maxItem: maxItem.name,
    itemsHash: sha256Hex(canonicalJson(items)),
  };
  writeTrapResult(host, "aggregation", runId, trapId, value);
  host.journalEvent(runId, {
    event: "aggregation-computed", runId, trapId, ...value,
    itemNames: items.map((it: any) => it.name),
  });
  return { value };
}

// ---------------------------------------------------------------- ranking
export const MAX_RANKING_ITEMS = 256;
export const MAX_RANKING_SCORE = 1e15;
/** One ranking trap (2026-12-23g slice 4) — see
 * agentts.ts ranking(). Deterministic score ranking
 * with a stable tie-break (equal scores keep input
 * order, named tieBreak "input-order"); tied items
 * share a competition rank (1, 2, 2, 4).
 * ranking-ranked journals the ranked list, order,
 * limit, and ranking hash per name per run.
 * Oversized/bad scores, duplicate items, and bad
 * limit/order refuse named, nothing journaled;
 * replay returns the stored result exactly once. */
export function resolveRankingTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "RankingRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`ranking trap ${trapId} for run ${runId} carries a non-object spec — ranking is {name?, items, limit?, order?}; nothing journaled`);
  }
  const allowed = ["name", "items", "limit", "order"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `ranking trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a ranking trap (they would journal); nothing journaled`
      : `ranking trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`ranking trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`ranking trap ${trapId} name "${name}" is secret-named — name the ranking, never a credential; nothing journaled`);
  }
  const order = arg.order === undefined ? "desc" : arg.order;
  if (order !== "desc" && order !== "asc") {
    return refuse(`ranking "${name}" trap ${trapId} carries order ${JSON.stringify(arg.order)?.slice(0, 40)} — order must be "desc" or "asc"; nothing journaled`);
  }
  const items = arg.items;
  if (!Array.isArray(items) || items.length < 1 ||
      items.length > MAX_RANKING_ITEMS) {
    return refuse(`ranking "${name}" trap ${trapId} items must be an array of 1 to ${MAX_RANKING_ITEMS} scored items — empty ranking refused; nothing journaled`);
  }
  const seenNames = new Set<string>();
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it || typeof it !== "object" || Array.isArray(it)) {
      return refuse(`ranking "${name}" trap ${trapId} item ${i} is not an object — an item is {name, score}; nothing journaled`);
    }
    const badItem = unknownField(it, ["name", "score"]);
    if (badItem) {
      return refuse(isSecretStateKey(badItem)
        ? `ranking "${name}" trap ${trapId} item ${i} carries secret-named field "${badItem}" — secrets never cross a ranking trap; nothing journaled`
        : `ranking "${name}" trap ${trapId} item ${i} carries unknown field "${badItem}" — allowed item fields are name, score; nothing journaled`);
    }
    if (typeof it.name !== "string" || it.name.length > 64 ||
        !AGENT_NAME_RE.test(it.name)) {
      return refuse(`ranking "${name}" trap ${trapId} item ${i} name ${JSON.stringify(it.name)?.slice(0, 40)} is invalid — an item name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
    }
    if (isSecretStateKey(it.name)) {
      return refuse(`ranking "${name}" trap ${trapId} item "${it.name}" is secret-named — name the item, never a credential; nothing journaled`);
    }
    if (seenNames.has(it.name)) {
      return refuse(`ranking "${name}" trap ${trapId} item "${it.name}" repeats — item names are distinct; nothing journaled`);
    }
    seenNames.add(it.name);
    if (typeof it.score !== "number" || !Number.isFinite(it.score) ||
        Math.abs(it.score) > MAX_RANKING_SCORE) {
      return refuse(`ranking "${name}" trap ${trapId} item "${it.name}" score ${JSON.stringify(it.score)?.slice(0, 40)} is bad or oversized — a score must be a finite number with absolute value at most ${MAX_RANKING_SCORE}; nothing journaled`);
    }
  }
  const limit = arg.limit === undefined ? items.length : arg.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > items.length) {
    return refuse(`ranking "${name}" trap ${trapId} carries limit ${JSON.stringify(arg.limit)?.slice(0, 40)} — limit must be an integer from 1 to ${items.length} (the item count); nothing journaled`);
  }
  const journal = host.journal(runId);
  if (journal.some((e) => e.event === "ranking-ranked" && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "ranking", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`ranking "${name}" trap ${trapId} for run ${runId} journaled ranking-ranked but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const sorted = items
    .map((it: any, index: number) => ({ name: it.name, score: it.score, index }))
    .sort((a: any, b: any) =>
      (order === "desc" ? b.score - a.score : a.score - b.score) ||
      a.index - b.index);
  const rankedAll = sorted.map((it: any, pos: number) => ({
    name: it.name, score: it.score,
    rank: pos > 0 && sorted[pos - 1].score === it.score
      ? null : pos + 1,
  }));
  for (let i = 1; i < rankedAll.length; i++) {
    if (rankedAll[i].rank === null) rankedAll[i].rank = rankedAll[i - 1].rank;
  }
  const ranked = rankedAll.slice(0, limit);
  const value = {
    name, ranked, count: items.length, limit, order,
    tieBreak: "input-order",
    rankingHash: sha256Hex(canonicalJson(ranked)),
  };
  writeTrapResult(host, "ranking", runId, trapId, value);
  host.journalEvent(runId, {
    event: "ranking-ranked", runId, trapId, ...value,
  });
  return { value };
}

// ------------------------------------------------------------------- join
export const MAX_JOIN_KEYS = 256;
/** One join trap (2026-12-23g slice 5) — see
 * agentts.ts joinPairs(). Journal-derived per name per
 * run: join-arrived carries side/key/item,
 * join-joined carries the matched pair exactly
 * once when both sides have arrived on a key,
 * join-closed names the unmatched left/right keys
 * at close, join-status reports pending. Duplicate
 * arrival on a side+key, arrival on an
 * already-joined key, arrival after close, and a
 * second close refuse named; replay returns the
 * stored result exactly once per call, so a pair
 * never joins twice across SIGKILL. */
export function resolveJoinTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "JoinRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`join trap ${trapId} for run ${runId} carries a non-object spec — join is {name?, side, key?, item?}; nothing journaled`);
  }
  const allowed = ["name", "side", "key", "item"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `join trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a join trap (they would journal); nothing journaled`
      : `join trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`join trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`join trap ${trapId} name "${name}" is secret-named — name the join, never a credential; nothing journaled`);
  }
  const side = arg.side;
  if (side !== "left" && side !== "right" && side !== "close" &&
      side !== "status") {
    return refuse(`join "${name}" trap ${trapId} carries side ${JSON.stringify(side)?.slice(0, 40)} — side must be "left", "right", "close", or "status"; nothing journaled`);
  }
  if (side === "left" || side === "right") {
    for (const [what, v] of [["key", arg.key], ["item", arg.item]] as const) {
      if (typeof v !== "string" || v.length > 128 || !AGENT_NAME_RE.test(v)) {
        return refuse(`join "${name}" trap ${trapId} ${what} ${JSON.stringify(v)?.slice(0, 40)} is invalid — a ${what} must match ${AGENT_NAME_RE} and be at most 128 chars; nothing journaled`);
      }
      if (isSecretStateKey(v)) {
        return refuse(`join "${name}" trap ${trapId} ${what} "${v}" is secret-named — name the ${what}, never a credential; nothing journaled`);
      }
    }
  } else if (arg.key !== undefined || arg.item !== undefined) {
    return refuse(`join "${name}" trap ${trapId} side "${side}" carries key/item — key/item belong to left/right arrivals only; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["join-arrived", "join-joined", "join-closed", "join-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "join", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`join "${name}" trap ${trapId} for run ${runId} journaled a join transition but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const left = new Map<string, string>();
  const right = new Map<string, string>();
  const joinedKeys = new Set<string>();
  let closed = false;
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "join-arrived" && typeof e.key === "string") {
      if (e.side === "left") left.set(e.key, e.item);
      else if (e.side === "right") right.set(e.key, e.item);
    } else if (e.event === "join-joined" && typeof e.key === "string") {
      joinedKeys.add(e.key);
    } else if (e.event === "join-closed") closed = true;
  }
  const pendingLeft = [...left.keys()].filter((k) => !joinedKeys.has(k));
  const pendingRight = [...right.keys()].filter((k) => !joinedKeys.has(k));
  if (side === "status") {
    const value = {
      name, side, key: null, item: null, matched: false,
      partnerItem: null, leftItem: null, rightItem: null,
      pendingLeft, pendingRight,
      unmatchedLeft: closed ? pendingLeft : [],
      unmatchedRight: closed ? pendingRight : [],
      closed, matchedCount: joinedKeys.size,
    };
    writeTrapResult(host, "join", runId, trapId, value);
    host.journalEvent(runId, { event: "join-status", runId, trapId, ...value });
    return { value };
  }
  if (side === "close") {
    if (closed) {
      return refuse(`join "${name}" trap ${trapId} close but the join is already closed — unmatched were named at the first close; nothing journaled`);
    }
    const value = {
      name, side, key: null, item: null, matched: false,
      partnerItem: null, leftItem: null, rightItem: null,
      pendingLeft, pendingRight,
      unmatchedLeft: pendingLeft, unmatchedRight: pendingRight,
      closed: true, matchedCount: joinedKeys.size,
    };
    writeTrapResult(host, "join", runId, trapId, value);
    host.journalEvent(runId, { event: "join-closed", runId, trapId, ...value });
    return { value };
  }
  if (closed) {
    return refuse(`join "${name}" trap ${trapId} ${side} arrival on key "${arg.key}" but the join is closed — arrivals after close refuse; nothing journaled`);
  }
  if (joinedKeys.has(arg.key)) {
    return refuse(`join "${name}" trap ${trapId} ${side} arrival on key "${arg.key}" but that key already joined — a pair joins exactly once; nothing journaled`);
  }
  const mine = side === "left" ? left : right;
  const theirs = side === "left" ? right : left;
  if (mine.has(arg.key)) {
    return refuse(`join "${name}" trap ${trapId} duplicate ${side} arrival on key "${arg.key}" (already arrived as "${mine.get(arg.key)}") — one arrival per side per key; nothing journaled`);
  }
  if (left.size + right.size >= MAX_JOIN_KEYS * 2) {
    return refuse(`join "${name}" trap ${trapId} arrival on key "${arg.key}" exceeds the cap of ${MAX_JOIN_KEYS} keys per side; nothing journaled`);
  }
  mine.set(arg.key, arg.item);
  const matched = theirs.has(arg.key);
  const partnerItem = matched ? theirs.get(arg.key)! : null;
  if (matched) joinedKeys.add(arg.key);
  const nextPendingLeft = [...left.keys()].filter((k) => !joinedKeys.has(k));
  const nextPendingRight = [...right.keys()].filter((k) => !joinedKeys.has(k));
  const value = {
    name, side, key: arg.key, item: arg.item, matched, partnerItem,
    leftItem: matched ? left.get(arg.key)! : null,
    rightItem: matched ? right.get(arg.key)! : null,
    pendingLeft: nextPendingLeft, pendingRight: nextPendingRight,
    unmatchedLeft: [], unmatchedRight: [],
    closed: false, matchedCount: joinedKeys.size,
  };
  writeTrapResult(host, "join", runId, trapId, value);
  host.journalEvent(runId, {
    event: "join-arrived", runId, trapId, name, side,
    key: arg.key, item: arg.item, matched, partnerItem,
    pendingLeft: nextPendingLeft, pendingRight: nextPendingRight,
    matchedCount: joinedKeys.size,
  });
  if (matched) {
    host.journalEvent(runId, {
      event: "join-joined", runId, trapId, name, side, key: arg.key,
      leftItem: value.leftItem, rightItem: value.rightItem,
      matchedCount: joinedKeys.size,
    });
  }
  return { value };
}

// --------------------------------------------------------- window-counter
export const MAX_WINDOW_COUNTER_LIMIT = 10_000;
export const MIN_WINDOW_COUNTER_MS = 50;
export const MAX_WINDOW_COUNTER_MS = 3_600_000;
/** One window-counter trap (2026-12-23g slice 6) —
 * see agentts.ts windowCounter(). Journal-derived
 * per name per run: window-counter-hit/-refused/
 * -status carry mode/limit/windowMs/amount/count/
 * atMs/windowStartMs/resetsAtMs, so counts and
 * expiry are exact across SIGKILL. Fixed mode
 * anchors the window at the first hit after
 * expiry (a hit at or after resetsAtMs opens a
 * new window); sliding mode counts hits with
 * atMs > now - windowMs (a hit exactly at the
 * boundary is expired). Over-limit hits return
 * allowed:false named over-limit, journaled
 * window-counter-refused, count unchanged. Config
 * is fixed per name (drift refuses); replay
 * returns the stored result exactly once. */
export function resolveWindowCounterTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "WindowCounterRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`window-counter trap ${trapId} for run ${runId} carries a non-object spec — windowCounter is {name?, op?, limit, windowMs, mode?, amount?}; nothing journaled`);
  }
  const allowed = ["name", "op", "limit", "windowMs", "mode", "amount"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `window-counter trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a window-counter trap (they would journal); nothing journaled`
      : `window-counter trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`window-counter trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`window-counter trap ${trapId} name "${name}" is secret-named — name the counter, never a credential; nothing journaled`);
  }
  const op = arg.op === undefined ? "hit" : arg.op;
  if (op !== "hit" && op !== "status") {
    return refuse(`window-counter "${name}" trap ${trapId} carries op ${JSON.stringify(arg.op)?.slice(0, 40)} — op must be "hit" or "status"; nothing journaled`);
  }
  const mode = arg.mode === undefined ? "fixed" : arg.mode;
  if (mode !== "fixed" && mode !== "sliding") {
    return refuse(`window-counter "${name}" trap ${trapId} carries mode ${JSON.stringify(arg.mode)?.slice(0, 40)} — mode must be "fixed" or "sliding"; nothing journaled`);
  }
  if (!Number.isInteger(arg.limit) || arg.limit < 1 ||
      arg.limit > MAX_WINDOW_COUNTER_LIMIT) {
    return refuse(`window-counter "${name}" trap ${trapId} carries limit ${JSON.stringify(arg.limit)?.slice(0, 40)} — limit must be an integer from 1 to ${MAX_WINDOW_COUNTER_LIMIT}; nothing journaled`);
  }
  if (!Number.isInteger(arg.windowMs) ||
      arg.windowMs < MIN_WINDOW_COUNTER_MS ||
      arg.windowMs > MAX_WINDOW_COUNTER_MS) {
    return refuse(`window-counter "${name}" trap ${trapId} carries windowMs ${JSON.stringify(arg.windowMs)?.slice(0, 40)} — windowMs must be an integer from ${MIN_WINDOW_COUNTER_MS} to ${MAX_WINDOW_COUNTER_MS}; nothing journaled`);
  }
  const amount = arg.amount === undefined ? 1 : arg.amount;
  if (!Number.isInteger(amount) || amount < 1 || amount > arg.limit) {
    return refuse(`window-counter "${name}" trap ${trapId} carries amount ${JSON.stringify(arg.amount)?.slice(0, 40)} — amount must be an integer from 1 to ${arg.limit} (the limit); nothing journaled`);
  }
  if (op === "status" && arg.amount !== undefined) {
    return refuse(`window-counter "${name}" trap ${trapId} op "status" carries amount — amount belongs to hit only; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["window-counter-hit", "window-counter-refused",
    "window-counter-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "window-counter", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`window-counter "${name}" trap ${trapId} for run ${runId} journaled a window-counter transition but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  let declared: { limit: number; windowMs: number; mode: string } | null = null;
  const hits: { atMs: number; amount: number }[] = [];
  let fixedStartMs: number | null = null;
  let fixedCount = 0;
  for (const e of journal) {
    if (e.name !== name || !events.includes(e.event)) continue;
    if (!declared) {
      declared = { limit: e.limit, windowMs: e.windowMs, mode: e.mode };
    }
    if (e.event === "window-counter-hit" && typeof e.atMs === "number") {
      hits.push({ atMs: e.atMs, amount: e.amount ?? 1 });
      if (typeof e.windowStartMs === "number" &&
          e.windowStartMs !== fixedStartMs) {
        fixedStartMs = e.windowStartMs;
        fixedCount = 0;
      }
      fixedCount += e.amount ?? 1;
    }
  }
  if (declared && (declared.limit !== arg.limit ||
      declared.windowMs !== arg.windowMs || declared.mode !== mode)) {
    return refuse(`window-counter "${name}" trap ${trapId} config limit=${arg.limit}/windowMs=${arg.windowMs}/mode=${mode} drifts from the declared limit=${declared.limit}/windowMs=${declared.windowMs}/mode=${declared.mode} — the config is fixed per name per run; nothing journaled`);
  }
  const now = host.nowMs(runId);
  let count: number;
  let windowStartMs: number | null;
  let resetsAtMs: number | null;
  if (mode === "fixed") {
    if (fixedStartMs === null || now >= fixedStartMs + arg.windowMs) {
      windowStartMs = op === "hit" ? now : fixedStartMs;
      count = 0;
    } else {
      windowStartMs = fixedStartMs;
      count = fixedCount;
    }
    resetsAtMs = windowStartMs === null ? null : windowStartMs + arg.windowMs;
  } else {
    const live = hits.filter((h) => h.atMs > now - arg.windowMs);
    count = live.reduce((a, h) => a + h.amount, 0);
    windowStartMs = live.length ? live[0].atMs : (op === "hit" ? now : null);
    resetsAtMs = live.length ? live[0].atMs + arg.windowMs : null;
  }
  if (op === "status") {
    const value = {
      name, op, mode, limit: arg.limit, windowMs: arg.windowMs,
      amount: 0, count, remaining: arg.limit - count,
      allowed: count < arg.limit, reason: "status",
      windowStartMs, resetsAtMs,
    };
    writeTrapResult(host, "window-counter", runId, trapId, value);
    host.journalEvent(runId, {
      event: "window-counter-status", runId, trapId, ...value, atMs: now,
    });
    return { value };
  }
  const allowedHit = count + amount <= arg.limit;
  const nextCount = allowedHit ? count + amount : count;
  if (mode === "sliding" && allowedHit && resetsAtMs === null) {
    resetsAtMs = now + arg.windowMs;
  }
  const value = {
    name, op, mode, limit: arg.limit, windowMs: arg.windowMs,
    amount, count: nextCount, remaining: arg.limit - nextCount,
    allowed: allowedHit, reason: allowedHit ? "hit" : "over-limit",
    windowStartMs, resetsAtMs,
  };
  writeTrapResult(host, "window-counter", runId, trapId, value);
  host.journalEvent(runId, {
    event: allowedHit ? "window-counter-hit" : "window-counter-refused",
    runId, trapId, ...value, atMs: now,
  });
  return { value };
}

// -------------------------------------------------------------- semaphore
export const MAX_SEMAPHORE_PERMITS = 64;
/** One semaphore trap (2026-12-23g slice 7) — see
 * agentts.ts semaphore(). Journal-derived per name
 * per run: semaphore-acquired/-released/-status
 * carry holder/permits/holders/available, so the
 * permit count is exact across SIGKILL. The first
 * acquire declares `permits` (fixed per name,
 * drift refuses); over-acquire with no permits
 * available refuses named, duplicate acquire by a
 * holder refuses named, release by a non-holder
 * refuses named; replay returns the stored result
 * exactly once per call. */
export function resolveSemaphoreTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "SemaphoreRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`semaphore trap ${trapId} for run ${runId} carries a non-object spec — semaphore is {name?, holder, action, permits?}; nothing journaled`);
  }
  const allowed = ["name", "holder", "action", "permits"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `semaphore trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a semaphore trap (they would journal); nothing journaled`
      : `semaphore trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`semaphore trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`semaphore trap ${trapId} name "${name}" is secret-named — name the semaphore, never a credential; nothing journaled`);
  }
  const holder = arg.holder;
  if (typeof holder !== "string" || holder.length > 64 ||
      !AGENT_NAME_RE.test(holder)) {
    return refuse(`semaphore "${name}" trap ${trapId} holder ${JSON.stringify(holder)?.slice(0, 40)} is invalid — a holder must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(holder)) {
    return refuse(`semaphore "${name}" trap ${trapId} holder "${holder}" is secret-named — name the holder, never a credential; nothing journaled`);
  }
  const action = arg.action;
  if (action !== "acquire" && action !== "release" && action !== "status") {
    return refuse(`semaphore "${name}" trap ${trapId} carries action ${JSON.stringify(action)?.slice(0, 40)} — action must be "acquire", "release", or "status"; nothing journaled`);
  }
  if (arg.permits !== undefined &&
      (!Number.isInteger(arg.permits) || arg.permits < 1 ||
       arg.permits > MAX_SEMAPHORE_PERMITS)) {
    return refuse(`semaphore "${name}" trap ${trapId} carries permits ${JSON.stringify(arg.permits)?.slice(0, 40)} — permits must be an integer from 1 to ${MAX_SEMAPHORE_PERMITS}; nothing journaled`);
  }
  if (action !== "acquire" && arg.permits !== undefined) {
    return refuse(`semaphore "${name}" trap ${trapId} action "${action}" carries permits — permits belongs to acquire only; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["semaphore-acquired", "semaphore-released",
    "semaphore-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "semaphore", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`semaphore "${name}" trap ${trapId} for run ${runId} journaled a semaphore transition but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  let declaredPermits: number | null = null;
  const holders: string[] = [];
  for (const e of journal) {
    if (e.name !== name || !events.includes(e.event)) continue;
    if (declaredPermits === null && Number.isInteger(e.permits)) {
      declaredPermits = e.permits;
    }
    if (e.event === "semaphore-acquired" && typeof e.holder === "string" &&
        !holders.includes(e.holder)) {
      holders.push(e.holder);
    } else if (e.event === "semaphore-released" &&
        typeof e.holder === "string") {
      const at = holders.indexOf(e.holder);
      if (at >= 0) holders.splice(at, 1);
    }
  }
  const permits: number | null = arg.permits === undefined
    ? declaredPermits : arg.permits;
  if (declaredPermits !== null && arg.permits !== undefined &&
      arg.permits !== declaredPermits) {
    return refuse(`semaphore "${name}" trap ${trapId} permits ${arg.permits} drifts from the declared permits ${declaredPermits} — the permit count is fixed per name per run; nothing journaled`);
  }
  let value: any;
  let event: string;
  if (action === "status") {
    value = {
      name, holder, action, permits, holders: [...holders],
      available: permits === null ? null : permits - holders.length,
      status: permits === null ? "undeclared"
        : holders.length >= permits ? "full" : "available",
    };
    event = "semaphore-status";
  } else if (action === "acquire") {
    if (permits === null) {
      return refuse(`semaphore "${name}" trap ${trapId} acquire by "${holder}" without permits — the first acquire declares the permit count (1 to ${MAX_SEMAPHORE_PERMITS}); nothing journaled`);
    }
    if (holders.includes(holder)) {
      return refuse(`semaphore "${name}" trap ${trapId} acquire by "${holder}" but "${holder}" already holds a permit — release it before re-acquiring; nothing journaled`);
    }
    if (holders.length >= permits) {
      return refuse(`semaphore "${name}" trap ${trapId} over-acquire by "${holder}": all ${permits} permits are held by [${holders.join(", ")}] — no permit available; nothing journaled`);
    }
    holders.push(holder);
    value = {
      name, holder, action, permits, holders: [...holders],
      available: permits - holders.length,
      status: holders.length >= permits ? "full" : "available",
    };
    event = "semaphore-acquired";
  } else {
    if (!holders.includes(holder)) {
      return refuse(`semaphore "${name}" trap ${trapId} release by non-holder "${holder}" — holders are [${holders.join(", ")}], only a holder releases; nothing journaled`);
    }
    holders.splice(holders.indexOf(holder), 1);
    value = {
      name, holder, action, permits, holders: [...holders],
      available: permits === null ? null : permits - holders.length,
      status: "released",
    };
    event = "semaphore-released";
  }
  writeTrapResult(host, "semaphore", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}


// ------------------------------------------------------------------ cache
export const MAX_CACHE_TTL_MS = 86_400_000;
export const MAX_CACHE_VALUE_BYTES = 65_536;
/** One cache trap (2026-12-23h slice 1) — see
 * agentts.ts cache(). Journal-derived per name+key
 * per run: cache-set/-hit/-miss/-expired/
 * -invalidated/-status carry value/version/
 * expiresAt, so entries are exact across SIGKILL.
 * Set with a version at or below the stored one
 * refuses named stale; get at or past expiresAt is
 * expired with the value withheld; invalidate of
 * an absent key refuses named; replay returns the
 * stored result exactly once per call. */
export function resolveCacheTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "CacheRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`cache trap ${trapId} for run ${runId} carries a non-object spec — cache is {name?, key, op, value?, ttlMs?, version?}; nothing journaled`);
  }
  const allowed = ["name", "key", "op", "value", "ttlMs", "version"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `cache trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a cache trap (they would journal); nothing journaled`
      : `cache trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`cache trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`cache trap ${trapId} name "${name}" is secret-named — name the cache, never a credential; nothing journaled`);
  }
  const key = arg.key;
  if (typeof key !== "string" || key.length > 64 || !AGENT_NAME_RE.test(key)) {
    return refuse(`cache "${name}" trap ${trapId} key ${JSON.stringify(key)?.slice(0, 40)} is invalid — a key must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(key)) {
    return refuse(`cache "${name}" trap ${trapId} key "${key}" is secret-named — name the entry, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (op !== "set" && op !== "get" && op !== "invalidate" && op !== "status") {
    return refuse(`cache "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be "set", "get", "invalidate", or "status"; nothing journaled`);
  }
  if (arg.ttlMs !== undefined &&
      (!Number.isInteger(arg.ttlMs) || arg.ttlMs < 1 ||
       arg.ttlMs > MAX_CACHE_TTL_MS)) {
    return refuse(`cache "${name}" trap ${trapId} carries ttlMs ${JSON.stringify(arg.ttlMs)?.slice(0, 40)} — ttlMs must be an integer from 1 to ${MAX_CACHE_TTL_MS}; nothing journaled`);
  }
  if (arg.version !== undefined &&
      (!Number.isInteger(arg.version) || arg.version < 1)) {
    return refuse(`cache "${name}" trap ${trapId} carries version ${JSON.stringify(arg.version)?.slice(0, 40)} — version must be a positive integer; nothing journaled`);
  }
  if (op === "set" && !Object.prototype.hasOwnProperty.call(arg, "value")) {
    return refuse(`cache "${name}" trap ${trapId} set key "${key}" without a value — set carries value; nothing journaled`);
  }
  if (op !== "set" && (arg.value !== undefined || arg.ttlMs !== undefined ||
      arg.version !== undefined)) {
    return refuse(`cache "${name}" trap ${trapId} op "${op}" carries value/ttlMs/version — those belong to set only; nothing journaled`);
  }
  if (op === "set") {
    const secret = secretKeyPath(arg.value);
    if (secret) {
      return refuse(`cache "${name}" trap ${trapId} set key "${key}" value carries secret-named key "${secret}" — secrets never journal; nothing journaled`);
    }
    if (canonicalJson(arg.value).length > MAX_CACHE_VALUE_BYTES) {
      return refuse(`cache "${name}" trap ${trapId} set key "${key}" value exceeds ${MAX_CACHE_VALUE_BYTES} bytes canonical JSON; nothing journaled`);
    }
  }
  const journal = host.journal(runId);
  const events = ["cache-set", "cache-hit", "cache-miss", "cache-expired",
    "cache-invalidated", "cache-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "cache", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`cache "${name}" trap ${trapId} for run ${runId} journaled a cache transition but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  let entry: { value: unknown; version: number; expiresAt: number | null;
    ttlMs: number | null } | null = null;
  for (const e of journal) {
    if (e.name !== name || e.key !== key || !events.includes(e.event)) continue;
    if (e.event === "cache-set") {
      entry = { value: e.value ?? null, version: e.version,
        expiresAt: e.expiresAt ?? null, ttlMs: e.ttlMs ?? null };
    } else if (e.event === "cache-invalidated") {
      entry = null;
    }
  }
  const now = host.nowMs(runId);
  const expired = entry !== null && entry.expiresAt !== null &&
    now >= entry.expiresAt;
  let value: any;
  let event: string;
  if (op === "set") {
    if (entry && arg.version !== undefined && arg.version <= entry.version) {
      return refuse(`cache "${name}" trap ${trapId} set key "${key}" version ${arg.version} is stale — stored version is ${entry.version}, a set must carry a higher version; nothing journaled`);
    }
    const version = arg.version ?? ((entry?.version ?? 0) + 1);
    const ttlMs = arg.ttlMs ?? null;
    value = { name, key, op, status: "stored", value: arg.value, version,
      expiresAt: ttlMs === null ? null : now + ttlMs, ttlMs };
    event = "cache-set";
  } else if (op === "get") {
    if (!entry) {
      value = { name, key, op, status: "miss", value: null, version: null,
        expiresAt: null, ttlMs: null };
      event = "cache-miss";
    } else if (expired) {
      value = { name, key, op, status: "expired", value: null,
        version: entry.version, expiresAt: entry.expiresAt,
        ttlMs: entry.ttlMs };
      event = "cache-expired";
    } else {
      value = { name, key, op, status: "hit", value: entry.value,
        version: entry.version, expiresAt: entry.expiresAt,
        ttlMs: entry.ttlMs };
      event = "cache-hit";
    }
  } else if (op === "invalidate") {
    if (!entry) {
      return refuse(`cache "${name}" trap ${trapId} invalidate key "${key}" but no entry exists — invalidate is exact, nothing to invalidate; nothing journaled`);
    }
    value = { name, key, op, status: "invalidated", value: null,
      version: entry.version, expiresAt: entry.expiresAt, ttlMs: entry.ttlMs };
    event = "cache-invalidated";
  } else {
    value = { name, key, op,
      status: !entry ? "missing" : expired ? "expired" : "fresh",
      value: null, version: entry?.version ?? null,
      expiresAt: entry?.expiresAt ?? null, ttlMs: entry?.ttlMs ?? null };
    event = "cache-status";
  }
  writeTrapResult(host, "cache", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}


// ------------------------------------------------------------- pagination
export const MAX_PAGINATION_ITEMS = 1000;
export const MAX_PAGINATION_PAGE_SIZE = 100;
/** One pagination trap (2026-12-23h slice 2) — see
 * agentts.ts paginate(). Journal-derived per name
 * per run: pagination-opened carries the ordered
 * items + pageSize, pagination-page/-status carry
 * offset/nextOffset/total/cursor, so the cursor is
 * exact across SIGKILL. The cursor is
 * "<offset>.<checksum>" over name+items; a checksum
 * mismatch refuses named tampered, an offset that
 * is not the journaled offset refuses named gap;
 * replay returns the stored result exactly once
 * per call. */
export function resolvePaginationTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "PaginationRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`pagination trap ${trapId} for run ${runId} carries a non-object spec — paginate is {name?, op, items?, pageSize?, cursor?}; nothing journaled`);
  }
  const allowed = ["name", "op", "items", "pageSize", "cursor"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `pagination trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a pagination trap (they would journal); nothing journaled`
      : `pagination trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`pagination trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`pagination trap ${trapId} name "${name}" is secret-named — name the pagination, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (op !== "open" && op !== "next" && op !== "status") {
    return refuse(`pagination "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be "open", "next", or "status"; nothing journaled`);
  }
  if (arg.pageSize !== undefined &&
      (!Number.isInteger(arg.pageSize) || arg.pageSize < 1 ||
       arg.pageSize > MAX_PAGINATION_PAGE_SIZE)) {
    return refuse(`pagination "${name}" trap ${trapId} carries pageSize ${JSON.stringify(arg.pageSize)?.slice(0, 40)} — pageSize must be an integer from 1 to ${MAX_PAGINATION_PAGE_SIZE}; nothing journaled`);
  }
  if (arg.items !== undefined &&
      (!Array.isArray(arg.items) || arg.items.length > MAX_PAGINATION_ITEMS ||
       arg.items.some((i: any) => typeof i !== "string" || i.length > 256))) {
    return refuse(`pagination "${name}" trap ${trapId} items must be an array of at most ${MAX_PAGINATION_ITEMS} strings of at most 256 chars; nothing journaled`);
  }
  if (arg.cursor !== undefined && typeof arg.cursor !== "string") {
    return refuse(`pagination "${name}" trap ${trapId} cursor must be the opaque string a previous page returned; nothing journaled`);
  }
  if (op === "open" && (arg.items === undefined || arg.pageSize === undefined)) {
    return refuse(`pagination "${name}" trap ${trapId} open without items/pageSize — open declares both; nothing journaled`);
  }
  if (op === "open" && arg.cursor !== undefined) {
    return refuse(`pagination "${name}" trap ${trapId} open carries a cursor — cursor belongs to next only; nothing journaled`);
  }
  if (op === "next" && arg.cursor === undefined) {
    return refuse(`pagination "${name}" trap ${trapId} next without a cursor — next carries the cursor the previous page returned; nothing journaled`);
  }
  if (op !== "open" && (arg.items !== undefined || arg.pageSize !== undefined)) {
    return refuse(`pagination "${name}" trap ${trapId} op "${op}" carries items/pageSize — those belong to open only; nothing journaled`);
  }
  if (op === "status" && arg.cursor !== undefined) {
    return refuse(`pagination "${name}" trap ${trapId} status carries a cursor — cursor belongs to next only; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["pagination-opened", "pagination-page", "pagination-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "pagination", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`pagination "${name}" trap ${trapId} for run ${runId} journaled a pagination transition but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  let items: string[] | null = null;
  let pageSize: number | null = null;
  let offset = 0;
  for (const e of journal) {
    if (e.name !== name || !events.includes(e.event)) continue;
    if (e.event === "pagination-opened") {
      items = e.items; pageSize = e.pageSize;
    }
    if ((e.event === "pagination-opened" || e.event === "pagination-page") &&
        Number.isInteger(e.nextOffset)) {
      offset = e.nextOffset;
    }
  }
  const checksum = (list: string[]): string =>
    sha256Hex(`${name}\n${canonicalJson(list)}`).slice(0, 12);
  let value: any;
  let event: string;
  if (op === "open") {
    if (items !== null) {
      return refuse(`pagination "${name}" trap ${trapId} open but "${name}" is already open (${items.length} items, pageSize ${pageSize}, offset ${offset}) — items/pageSize are fixed per name per run; nothing journaled`);
    }
    const list: string[] = arg.items;
    const size: number = arg.pageSize;
    const nextOffset = Math.min(size, list.length);
    value = { name, op, status: nextOffset >= list.length ? "exhausted" : "paging",
      page: list.slice(0, nextOffset), offset: 0, nextOffset,
      total: list.length, pageSize: size,
      cursor: `${nextOffset}.${checksum(list)}`,
      done: nextOffset >= list.length, items: list };
    event = "pagination-opened";
  } else if (op === "next") {
    if (items === null || pageSize === null) {
      return refuse(`pagination "${name}" trap ${trapId} next before open — open declares the items first; nothing journaled`);
    }
    const m = /^(\d+)\.([0-9a-f]{12})$/.exec(arg.cursor);
    if (!m || m[2] !== checksum(items)) {
      return refuse(`pagination "${name}" trap ${trapId} cursor ${JSON.stringify(arg.cursor)?.slice(0, 40)} is tampered — its checksum does not match the opened items; nothing journaled`);
    }
    const cursorOffset = Number(m[1]);
    if (cursorOffset !== offset) {
      return refuse(`pagination "${name}" trap ${trapId} cursor offset ${cursorOffset} leaves a gap — the journaled offset is ${offset}, pages are exactly once in order; nothing journaled`);
    }
    if (offset >= items.length) {
      return refuse(`pagination "${name}" trap ${trapId} next but pagination is exhausted (${items.length} of ${items.length} paged) — no page remains; nothing journaled`);
    }
    const nextOffset = Math.min(offset + pageSize, items.length);
    value = { name, op, status: nextOffset >= items.length ? "exhausted" : "paging",
      page: items.slice(offset, nextOffset), offset, nextOffset,
      total: items.length, pageSize,
      cursor: `${nextOffset}.${checksum(items)}`,
      done: nextOffset >= items.length };
    event = "pagination-page";
  } else {
    value = items === null
      ? { name, op, status: "unopened", page: [], offset: 0, nextOffset: 0,
          total: null, pageSize: null, cursor: null, done: false }
      : { name, op, status: offset >= items.length ? "exhausted" : "paging",
          page: [], offset, nextOffset: offset, total: items.length,
          pageSize, cursor: `${offset}.${checksum(items)}`,
          done: offset >= items.length };
    event = "pagination-status";
  }
  const { items: _items, ...result } = value;
  writeTrapResult(host, "pagination", runId, trapId, result);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value: result };
}


// --------------------------------------------------------------- debounce
export const MAX_DEBOUNCE_QUIET_MS = 3_600_000;
export const MAX_DEBOUNCE_MAX_WAIT_MS = 86_400_000;
/** One debounce trap (2026-12-23h slice 3) — see
 * agentts.ts debounce(). Journal-derived per name
 * per run: debounce-pushed carries value/burst/atMs
 * + the declared quietMs/maxWaitMs,
 * debounce-flushed carries burst/values/reason,
 * debounce-status the pending shape, so bursts are
 * exact across SIGKILL. Due is the earlier of
 * last-push+quietMs and first-push+maxWaitMs; flush
 * before due refuses named unless forced, a push at
 * or past due auto-flushes the prior burst in the
 * same call; replay returns the stored result
 * exactly once per call. */
export function resolveDebounceTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "DebounceRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`debounce trap ${trapId} for run ${runId} carries a non-object spec — debounce is {name?, op, value?, quietMs?, maxWaitMs?, force?}; nothing journaled`);
  }
  const allowed = ["name", "op", "value", "quietMs", "maxWaitMs", "force"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `debounce trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a debounce trap (they would journal); nothing journaled`
      : `debounce trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`debounce trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`debounce trap ${trapId} name "${name}" is secret-named — name the debounce, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (op !== "push" && op !== "flush" && op !== "status") {
    return refuse(`debounce "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be "push", "flush", or "status"; nothing journaled`);
  }
  if (arg.value !== undefined &&
      (typeof arg.value !== "string" || arg.value.length > 256)) {
    return refuse(`debounce "${name}" trap ${trapId} value must be a string of at most 256 chars; nothing journaled`);
  }
  if (arg.quietMs !== undefined &&
      (!Number.isInteger(arg.quietMs) || arg.quietMs < 1 ||
       arg.quietMs > MAX_DEBOUNCE_QUIET_MS)) {
    return refuse(`debounce "${name}" trap ${trapId} carries quietMs ${JSON.stringify(arg.quietMs)?.slice(0, 40)} — quietMs must be an integer from 1 to ${MAX_DEBOUNCE_QUIET_MS}; nothing journaled`);
  }
  if (arg.maxWaitMs !== undefined &&
      (!Number.isInteger(arg.maxWaitMs) || arg.maxWaitMs < 1 ||
       arg.maxWaitMs > MAX_DEBOUNCE_MAX_WAIT_MS)) {
    return refuse(`debounce "${name}" trap ${trapId} carries maxWaitMs ${JSON.stringify(arg.maxWaitMs)?.slice(0, 40)} — maxWaitMs must be an integer from 1 to ${MAX_DEBOUNCE_MAX_WAIT_MS}; nothing journaled`);
  }
  if (arg.force !== undefined && typeof arg.force !== "boolean") {
    return refuse(`debounce "${name}" trap ${trapId} force must be a boolean; nothing journaled`);
  }
  if (op === "push" && arg.value === undefined) {
    return refuse(`debounce "${name}" trap ${trapId} push without a value — push carries value; nothing journaled`);
  }
  if (op !== "push" && arg.value !== undefined) {
    return refuse(`debounce "${name}" trap ${trapId} op "${op}" carries a value — value belongs to push only; nothing journaled`);
  }
  if (op !== "flush" && arg.force !== undefined) {
    return refuse(`debounce "${name}" trap ${trapId} op "${op}" carries force — force belongs to flush only; nothing journaled`);
  }
  if (op !== "push" && (arg.quietMs !== undefined || arg.maxWaitMs !== undefined)) {
    return refuse(`debounce "${name}" trap ${trapId} op "${op}" carries quietMs/maxWaitMs — bounds belong to push only; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["debounce-pushed", "debounce-flushed", "debounce-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "debounce", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`debounce "${name}" trap ${trapId} for run ${runId} journaled a debounce transition but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  let quietMs: number | null = null;
  let maxWaitMs: number | null = null;
  let burst = 0;
  let pending: { value: string; atMs: number }[] = [];
  for (const e of journal) {
    if (e.name !== name || !events.includes(e.event)) continue;
    if (e.event === "debounce-pushed") {
      if (quietMs === null) { quietMs = e.quietMs; maxWaitMs = e.maxWaitMs; }
      burst = Math.max(burst, e.burst);
      pending.push({ value: e.value, atMs: e.atMs });
    } else if (e.event === "debounce-flushed") {
      burst = Math.max(burst, e.burst);
      pending = [];
    }
  }
  if (op === "push") {
    if (quietMs === null) {
      if (arg.quietMs === undefined || arg.maxWaitMs === undefined) {
        return refuse(`debounce "${name}" trap ${trapId} first push without quietMs/maxWaitMs — the first push declares both bounds; nothing journaled`);
      }
      if (arg.maxWaitMs < arg.quietMs) {
        return refuse(`debounce "${name}" trap ${trapId} maxWaitMs ${arg.maxWaitMs} is under quietMs ${arg.quietMs} — maxWaitMs must be at least quietMs; nothing journaled`);
      }
      quietMs = arg.quietMs; maxWaitMs = arg.maxWaitMs;
    } else if ((arg.quietMs !== undefined && arg.quietMs !== quietMs) ||
        (arg.maxWaitMs !== undefined && arg.maxWaitMs !== maxWaitMs)) {
      return refuse(`debounce "${name}" trap ${trapId} bounds quietMs=${arg.quietMs} maxWaitMs=${arg.maxWaitMs} drifts from the declared quietMs=${quietMs} maxWaitMs=${maxWaitMs} — bounds are fixed per name per run; nothing journaled`);
    }
  }
  const now = host.nowMs(runId);
  const dueAt = (): number | null => pending.length && quietMs !== null &&
    maxWaitMs !== null
    ? Math.min(pending[0].atMs + maxWaitMs,
        pending[pending.length - 1].atMs + quietMs)
    : null;
  const reasonFor = (): "quiet" | "max-wait" | "forced" =>
    maxWaitMs !== null && pending.length &&
      now >= pending[0].atMs + maxWaitMs ? "max-wait"
    : quietMs !== null && pending.length &&
      now >= pending[pending.length - 1].atMs + quietMs ? "quiet"
    : "forced";
  let value: any;
  if (op === "push") {
    const flushedValues: string[] = [];
    const due = dueAt();
    if (pending.length && due !== null && now >= due) {
      const auto = { name, op: "flush", status: "flushed", burst,
        pending: 0, values: pending.map((p) => p.value), flushedValues: [],
        flushDueAt: due, quietMs, maxWaitMs, reason: reasonFor() };
      host.journalEvent(runId,
        { event: "debounce-flushed", runId, trapId, ...auto });
      flushedValues.push(...auto.values);
      pending = [];
    }
    if (!pending.length) burst += 1;
    pending.push({ value: arg.value, atMs: now });
    value = { name, op, status: "pending", burst, pending: pending.length,
      values: [], flushedValues, flushDueAt: dueAt(), quietMs, maxWaitMs,
      reason: null, value: arg.value, atMs: now };
    const { value: _v, atMs: _a, ...result } = value;
    writeTrapResult(host, "debounce", runId, trapId, result);
    host.journalEvent(runId, { event: "debounce-pushed", runId, trapId, ...value });
    return { value: result };
  }
  if (op === "flush") {
    if (!pending.length) {
      return refuse(`debounce "${name}" trap ${trapId} flush but nothing is pending — no burst to flush; nothing journaled`);
    }
    const due = dueAt();
    if (due !== null && now < due && arg.force !== true) {
      return refuse(`debounce "${name}" trap ${trapId} flush before the quiet period elapsed — burst ${burst} is due at ${due} (now ${now}), wait or force; nothing journaled`);
    }
    value = { name, op, status: "flushed", burst, pending: 0,
      values: pending.map((p) => p.value), flushedValues: [],
      flushDueAt: due, quietMs, maxWaitMs, reason: reasonFor() };
    writeTrapResult(host, "debounce", runId, trapId, value);
    host.journalEvent(runId, { event: "debounce-flushed", runId, trapId, ...value });
    return { value };
  }
  value = { name, op, status: pending.length ? "pending" : "idle", burst,
    pending: pending.length, values: [], flushedValues: [],
    flushDueAt: dueAt(), quietMs, maxWaitMs, reason: null };
  writeTrapResult(host, "debounce", runId, trapId, value);
  host.journalEvent(runId, { event: "debounce-status", runId, trapId, ...value });
  return { value };
}


// ---------------------------------------------------------------- fencing
/** One fencing trap (2026-12-23h slice 4) — see
 * agentts.ts fencing(). Journal-derived per name
 * per run: fencing-acquired/-written/-released/
 * -status carry holder/token/currentHolder, so the
 * monotonic token is exact across SIGKILL. Acquire
 * always issues counter+1 and supersedes; write/
 * release with a lower token refuse named stale
 * (current token+holder named), a higher token
 * refuses named future, the current token from a
 * non-holder refuses named; replay returns the
 * stored result exactly once per call. */
export function resolveFencingTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "FencingRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`fencing trap ${trapId} for run ${runId} carries a non-object spec — fencing is {name?, holder, op, token?, value?}; nothing journaled`);
  }
  const allowed = ["name", "holder", "op", "token", "value"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `fencing trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a fencing trap (they would journal); nothing journaled`
      : `fencing trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`fencing trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`fencing trap ${trapId} name "${name}" is secret-named — name the resource, never a credential; nothing journaled`);
  }
  const holder = arg.holder;
  if (typeof holder !== "string" || holder.length > 64 ||
      !AGENT_NAME_RE.test(holder)) {
    return refuse(`fencing "${name}" trap ${trapId} holder ${JSON.stringify(holder)?.slice(0, 40)} is invalid — a holder must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(holder)) {
    return refuse(`fencing "${name}" trap ${trapId} holder "${holder}" is secret-named — name the holder, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (op !== "acquire" && op !== "write" && op !== "release" && op !== "status") {
    return refuse(`fencing "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be "acquire", "write", "release", or "status"; nothing journaled`);
  }
  if (arg.token !== undefined &&
      (!Number.isInteger(arg.token) || arg.token < 1)) {
    return refuse(`fencing "${name}" trap ${trapId} carries token ${JSON.stringify(arg.token)?.slice(0, 40)} — token must be a positive integer; nothing journaled`);
  }
  if (arg.value !== undefined &&
      (typeof arg.value !== "string" || arg.value.length > 256)) {
    return refuse(`fencing "${name}" trap ${trapId} value must be a string of at most 256 chars; nothing journaled`);
  }
  if ((op === "write" || op === "release") && arg.token === undefined) {
    return refuse(`fencing "${name}" trap ${trapId} ${op} by "${holder}" without a token — ${op} carries the token acquire issued; nothing journaled`);
  }
  if (op === "write" && arg.value === undefined) {
    return refuse(`fencing "${name}" trap ${trapId} write by "${holder}" without a value — write carries value; nothing journaled`);
  }
  if (op !== "write" && arg.value !== undefined) {
    return refuse(`fencing "${name}" trap ${trapId} op "${op}" carries a value — value belongs to write only; nothing journaled`);
  }
  if ((op === "acquire" || op === "status") && arg.token !== undefined) {
    return refuse(`fencing "${name}" trap ${trapId} op "${op}" carries a token — token belongs to write/release only; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["fencing-acquired", "fencing-written", "fencing-released",
    "fencing-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "fencing", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`fencing "${name}" trap ${trapId} for run ${runId} journaled a fencing transition but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  let counter = 0;
  let currentHolder: string | null = null;
  for (const e of journal) {
    if (e.name !== name || !events.includes(e.event)) continue;
    if (e.event === "fencing-acquired") {
      counter = Math.max(counter, e.token);
      currentHolder = e.holder;
    } else if (e.event === "fencing-released") {
      currentHolder = null;
    }
  }
  let value: any;
  let event: string;
  if (op === "acquire") {
    const token = counter + 1;
    value = { name, holder, op, status: "acquired", token,
      currentHolder: holder, value: null };
    event = "fencing-acquired";
  } else if (op === "status") {
    value = { name, holder, op,
      status: currentHolder === null ? "free" : "held",
      token: counter === 0 ? null : counter, currentHolder, value: null };
    event = "fencing-status";
  } else {
    if (arg.token < counter || (arg.token === counter &&
        currentHolder === null)) {
      return refuse(`fencing "${name}" trap ${trapId} ${op} by "${holder}" carries stale fencing token ${arg.token} — current token is ${counter} held by ${currentHolder === null ? "nobody (released)" : `"${currentHolder}"`}, stale holders never ${op}; nothing journaled`);
    }
    if (arg.token > counter) {
      return refuse(`fencing "${name}" trap ${trapId} ${op} by "${holder}" carries future fencing token ${arg.token} — current token is ${counter}, that token was never issued; nothing journaled`);
    }
    if (holder !== currentHolder) {
      return refuse(`fencing "${name}" trap ${trapId} ${op} by non-holder "${holder}" with token ${arg.token} — current holder is "${currentHolder}"; nothing journaled`);
    }
    if (op === "write") {
      value = { name, holder, op, status: "written", token: arg.token,
        currentHolder, value: arg.value };
      event = "fencing-written";
    } else {
      value = { name, holder, op, status: "released", token: arg.token,
        currentHolder: null, value: null };
      event = "fencing-released";
    }
  }
  writeTrapResult(host, "fencing", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}


// ----------------------------------------------------------------- outbox
/** One outbox trap (2026-12-23h slice 5) — see
 * agentts.ts outbox(). Journal-derived per name per
 * run: outbox-published carries id/payload,
 * outbox-acked the id, outbox-pending/-duplicate/
 * -status the pending shape, so publish/ack state
 * is exact across SIGKILL. Unacked messages are
 * redelivered by pending in publish order; an acked
 * id refuses named on republish; replay returns the
 * stored result exactly once per call. */
export function resolveOutboxTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "OutboxRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`outbox trap ${trapId} for run ${runId} carries a non-object spec — outbox is {name?, op, id?, payload?}; nothing journaled`);
  }
  const allowed = ["name", "op", "id", "payload"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `outbox trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross an outbox trap (they would journal); nothing journaled`
      : `outbox trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`outbox trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`outbox trap ${trapId} name "${name}" is secret-named — name the outbox, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (op !== "publish" && op !== "ack" && op !== "pending" && op !== "status") {
    return refuse(`outbox "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be "publish", "ack", "pending", or "status"; nothing journaled`);
  }
  if (arg.id !== undefined &&
      (typeof arg.id !== "string" || arg.id.length > 64 ||
       !AGENT_NAME_RE.test(arg.id))) {
    return refuse(`outbox "${name}" trap ${trapId} id ${JSON.stringify(arg.id)?.slice(0, 40)} is invalid — an id must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (typeof arg.id === "string" && isSecretStateKey(arg.id)) {
    return refuse(`outbox "${name}" trap ${trapId} id "${arg.id}" is secret-named — name the message, never a credential; nothing journaled`);
  }
  if (arg.payload !== undefined &&
      (typeof arg.payload !== "string" || arg.payload.length > 1024)) {
    return refuse(`outbox "${name}" trap ${trapId} payload must be a string of at most 1024 chars; nothing journaled`);
  }
  if ((op === "publish" || op === "ack") && arg.id === undefined) {
    return refuse(`outbox "${name}" trap ${trapId} ${op} without an id — ${op} carries id; nothing journaled`);
  }
  if (op === "publish" && arg.payload === undefined) {
    return refuse(`outbox "${name}" trap ${trapId} publish id "${arg.id}" without a payload — publish carries payload; nothing journaled`);
  }
  if (op !== "publish" && arg.payload !== undefined) {
    return refuse(`outbox "${name}" trap ${trapId} op "${op}" carries a payload — payload belongs to publish only; nothing journaled`);
  }
  if ((op === "pending" || op === "status") && arg.id !== undefined) {
    return refuse(`outbox "${name}" trap ${trapId} op "${op}" carries an id — id belongs to publish/ack only; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["outbox-published", "outbox-acked", "outbox-pending",
    "outbox-duplicate", "outbox-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "outbox", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`outbox "${name}" trap ${trapId} for run ${runId} journaled an outbox transition but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const messages = new Map<string, { payload: string; acked: boolean }>();
  const order: string[] = [];
  for (const e of journal) {
    if (e.name !== name || !events.includes(e.event)) continue;
    if (e.event === "outbox-published" && !messages.has(e.id)) {
      messages.set(e.id, { payload: e.payload, acked: false });
      order.push(e.id);
    } else if (e.event === "outbox-acked" && messages.has(e.id)) {
      messages.get(e.id)!.acked = true;
    }
  }
  const shape = () => {
    const pendingIds = order.filter((id) => !messages.get(id)!.acked);
    return {
      pendingIds,
      pendingPayloads: pendingIds.map((id) => messages.get(id)!.payload),
      published: order.length,
      acked: order.filter((id) => messages.get(id)!.acked).length,
      pending: pendingIds.length,
    };
  };
  let value: any;
  let event: string;
  if (op === "publish") {
    const existing = messages.get(arg.id);
    if (existing?.acked) {
      return refuse(`outbox "${name}" trap ${trapId} publish id "${arg.id}" but it was already acked — acked messages are never republished; nothing journaled`);
    }
    if (existing && existing.payload !== arg.payload) {
      return refuse(`outbox "${name}" trap ${trapId} publish id "${arg.id}" payload conflict — the published payload differs, an id names one message; nothing journaled`);
    }
    if (existing) {
      value = { name, op, id: arg.id, status: "already-published",
        payload: arg.payload, ...shape() };
      event = "outbox-duplicate";
    } else {
      messages.set(arg.id, { payload: arg.payload, acked: false });
      order.push(arg.id);
      value = { name, op, id: arg.id, status: "published",
        payload: arg.payload, ...shape() };
      event = "outbox-published";
    }
  } else if (op === "ack") {
    const existing = messages.get(arg.id);
    if (!existing) {
      return refuse(`outbox "${name}" trap ${trapId} ack unknown id "${arg.id}" — nothing published under that id; nothing journaled`);
    }
    if (existing.acked) {
      return refuse(`outbox "${name}" trap ${trapId} ack id "${arg.id}" but it is already acked — ack is exactly once; nothing journaled`);
    }
    existing.acked = true;
    value = { name, op, id: arg.id, status: "acked",
      payload: existing.payload, ...shape() };
    event = "outbox-acked";
  } else if (op === "pending") {
    value = { name, op, id: null, status: "pending", payload: null, ...shape() };
    event = "outbox-pending";
  } else {
    value = { name, op, id: null, status: "status", payload: null, ...shape() };
    event = "outbox-status";
  }
  writeTrapResult(host, "outbox", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}


// ----------------------------------------------------------- feature-flag
/** One feature-flag trap (2026-12-23h slice 6) —
 * see agentts.ts featureFlag(). Journal-derived per
 * scope (name) per run: feature-flag-defined
 * carries flag/rolloutPercent, feature-flag-checked
 * flag/subject/bucket/enabled, feature-flag-status
 * the flag list, so definitions are exact across
 * SIGKILL. Bucket is sha256(scope:subject) mod 100
 * — deterministic, identical across flags for one
 * subject; enabled iff bucket < rolloutPercent;
 * replay returns the stored result exactly once per
 * call. */
export function resolveFeatureFlagTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "FeatureFlagRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`feature-flag trap ${trapId} for run ${runId} carries a non-object spec — featureFlag is {name?, op, flag?, rolloutPercent?, subject?}; nothing journaled`);
  }
  const allowed = ["name", "op", "flag", "rolloutPercent", "subject"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `feature-flag trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a feature-flag trap (they would journal); nothing journaled`
      : `feature-flag trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`feature-flag trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`feature-flag trap ${trapId} name "${name}" is secret-named — name the scope, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (op !== "define" && op !== "check" && op !== "status") {
    return refuse(`feature-flag "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be "define", "check", or "status"; nothing journaled`);
  }
  for (const field of ["flag", "subject"] as const) {
    const v = arg[field];
    if (v !== undefined &&
        (typeof v !== "string" || v.length > 64 || !AGENT_NAME_RE.test(v))) {
      return refuse(`feature-flag "${name}" trap ${trapId} ${field} ${JSON.stringify(v)?.slice(0, 40)} is invalid — a ${field} must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
    }
    if (typeof v === "string" && isSecretStateKey(v)) {
      return refuse(`feature-flag "${name}" trap ${trapId} ${field} "${v}" is secret-named — name the ${field}, never a credential; nothing journaled`);
    }
  }
  if (arg.rolloutPercent !== undefined &&
      (!Number.isInteger(arg.rolloutPercent) || arg.rolloutPercent < 0 ||
       arg.rolloutPercent > 100)) {
    return refuse(`feature-flag "${name}" trap ${trapId} carries rolloutPercent ${JSON.stringify(arg.rolloutPercent)?.slice(0, 40)} — rolloutPercent must be an integer from 0 to 100; nothing journaled`);
  }
  if (op === "define" && (arg.flag === undefined ||
      arg.rolloutPercent === undefined)) {
    return refuse(`feature-flag "${name}" trap ${trapId} define without flag/rolloutPercent — define declares both; nothing journaled`);
  }
  if (op === "define" && arg.subject !== undefined) {
    return refuse(`feature-flag "${name}" trap ${trapId} define carries a subject — subject belongs to check only; nothing journaled`);
  }
  if (op === "check" && (arg.flag === undefined || arg.subject === undefined)) {
    return refuse(`feature-flag "${name}" trap ${trapId} check without flag/subject — check carries both; nothing journaled`);
  }
  if (op === "check" && arg.rolloutPercent !== undefined) {
    return refuse(`feature-flag "${name}" trap ${trapId} check carries rolloutPercent — rolloutPercent belongs to define only; nothing journaled`);
  }
  if (op === "status" && (arg.flag !== undefined ||
      arg.rolloutPercent !== undefined || arg.subject !== undefined)) {
    return refuse(`feature-flag "${name}" trap ${trapId} status carries flag/rolloutPercent/subject — status takes none; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["feature-flag-defined", "feature-flag-checked",
    "feature-flag-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "feature-flag", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`feature-flag "${name}" trap ${trapId} for run ${runId} journaled a feature-flag transition but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const defined = new Map<string, number>();
  for (const e of journal) {
    if (e.name !== name || e.event !== "feature-flag-defined") continue;
    if (!defined.has(e.flag)) defined.set(e.flag, e.rolloutPercent);
  }
  const flagList = (): string[] =>
    [...defined.entries()].map(([f, p]) => `${f}=${p}`);
  let value: any;
  let event: string;
  if (op === "define") {
    const existing = defined.get(arg.flag);
    if (existing !== undefined && existing !== arg.rolloutPercent) {
      return refuse(`feature-flag "${name}" trap ${trapId} define flag "${arg.flag}" rolloutPercent ${arg.rolloutPercent} drifts from the defined ${existing} — rollout is fixed per flag per run; nothing journaled`);
    }
    if (existing === undefined) defined.set(arg.flag, arg.rolloutPercent);
    value = { name, op, flag: arg.flag, subject: null,
      status: existing === undefined ? "defined" : "already-defined",
      rolloutPercent: arg.rolloutPercent, bucket: null, enabled: null,
      flags: flagList() };
    event = "feature-flag-defined";
  } else if (op === "check") {
    const percent = defined.get(arg.flag);
    if (percent === undefined) {
      return refuse(`feature-flag "${name}" trap ${trapId} check unknown flag "${arg.flag}" — defined flags are [${flagList().join(", ")}], define it first; nothing journaled`);
    }
    const bucket = parseInt(
      sha256Hex(`${name}:${arg.subject}`).slice(0, 8), 16) % 100;
    const enabled = bucket < percent;
    value = { name, op, flag: arg.flag, subject: arg.subject,
      status: enabled ? "enabled" : "disabled",
      rolloutPercent: percent, bucket, enabled, flags: flagList() };
    event = "feature-flag-checked";
  } else {
    value = { name, op, flag: null, subject: null, status: "status",
      rolloutPercent: null, bucket: null, enabled: null, flags: flagList() };
    event = "feature-flag-status";
  }
  writeTrapResult(host, "feature-flag", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}


// ------------------------------------------------------- schema-migration
export const MAX_SCHEMA_MIGRATION_STEPS = 32;
/** One schema-migration trap (2026-12-23h slice 7)
 * — see agentts.ts schemaMigration().
 * Journal-derived per name per run:
 * schema-migration-migrated carries
 * fromVersion/toVersion/state/stateHash/appliedSteps,
 * schema-migration-status the current shape, so the
 * chain is exact across SIGKILL. Steps must be the
 * contiguous chain fromVersion..toVersion (missing/
 * gap/backward refuse named) starting at the
 * journaled current version; replay returns the
 * stored result exactly once per call. */
export function resolveSchemaMigrationTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "SchemaMigrationRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`schema-migration trap ${trapId} for run ${runId} carries a non-object spec — schemaMigration is {name?, op, state?, fromVersion?, toVersion?, steps?}; nothing journaled`);
  }
  const allowed = ["name", "op", "state", "fromVersion", "toVersion", "steps"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `schema-migration trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a schema-migration trap (they would journal); nothing journaled`
      : `schema-migration trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`schema-migration trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`schema-migration trap ${trapId} name "${name}" is secret-named — name the schema, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (op !== "migrate" && op !== "status") {
    return refuse(`schema-migration "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be "migrate" or "status"; nothing journaled`);
  }
  if (op === "status" && (arg.state !== undefined ||
      arg.fromVersion !== undefined || arg.toVersion !== undefined ||
      arg.steps !== undefined)) {
    return refuse(`schema-migration "${name}" trap ${trapId} status carries state/fromVersion/toVersion/steps — status takes none; nothing journaled`);
  }
  if (op === "migrate") {
    if (!arg.state || typeof arg.state !== "object" ||
        Array.isArray(arg.state)) {
      return refuse(`schema-migration "${name}" trap ${trapId} migrate state must be a JSON object; nothing journaled`);
    }
    const secret = secretKeyPath(arg.state);
    if (secret) {
      return refuse(`schema-migration "${name}" trap ${trapId} state carries secret-named key "${secret}" — secrets never journal; nothing journaled`);
    }
    for (const field of ["fromVersion", "toVersion"] as const) {
      if (!Number.isInteger(arg[field]) || arg[field] < 0) {
        return refuse(`schema-migration "${name}" trap ${trapId} carries ${field} ${JSON.stringify(arg[field])?.slice(0, 40)} — ${field} must be a non-negative integer; nothing journaled`);
      }
    }
    if (arg.toVersion < arg.fromVersion) {
      return refuse(`schema-migration "${name}" trap ${trapId} migrate ${arg.fromVersion}->${arg.toVersion} is backward — migrations only move forward; nothing journaled`);
    }
    if (arg.toVersion === arg.fromVersion) {
      return refuse(`schema-migration "${name}" trap ${trapId} migrate ${arg.fromVersion}->${arg.toVersion} goes nowhere — toVersion must exceed fromVersion; nothing journaled`);
    }
    if (!Array.isArray(arg.steps) ||
        arg.steps.length > MAX_SCHEMA_MIGRATION_STEPS) {
      return refuse(`schema-migration "${name}" trap ${trapId} steps must be an array of at most ${MAX_SCHEMA_MIGRATION_STEPS} steps; nothing journaled`);
    }
    if (arg.steps.length !== arg.toVersion - arg.fromVersion) {
      return refuse(`schema-migration "${name}" trap ${trapId} migrate ${arg.fromVersion}->${arg.toVersion} carries ${arg.steps.length} steps — missing step, the chain needs exactly ${arg.toVersion - arg.fromVersion}; nothing journaled`);
    }
    for (let i = 0; i < arg.steps.length; i++) {
      const step = arg.steps[i];
      if (!step || typeof step !== "object" || Array.isArray(step)) {
        return refuse(`schema-migration "${name}" trap ${trapId} step ${i} is not an object — a step is {from, to, rename?, set?, drop?}; nothing journaled`);
      }
      const stepBad = unknownField(step, ["from", "to", "rename", "set", "drop"]);
      if (stepBad) {
        return refuse(isSecretStateKey(stepBad)
          ? `schema-migration "${name}" trap ${trapId} step ${i} carries secret-named field "${stepBad}" — secrets never journal; nothing journaled`
          : `schema-migration "${name}" trap ${trapId} step ${i} carries unknown field "${stepBad}" — allowed fields are from, to, rename, set, drop; nothing journaled`);
      }
      if (step.from !== arg.fromVersion + i || step.to !== step.from + 1) {
        return refuse(`schema-migration "${name}" trap ${trapId} step ${i} is ${step.from}->${step.to} — missing step in the chain, expected ${arg.fromVersion + i}->${arg.fromVersion + i + 1}; nothing journaled`);
      }
      if (step.rename !== undefined &&
          (!step.rename || typeof step.rename !== "object" ||
           Array.isArray(step.rename) ||
           Object.entries(step.rename).some(([k, v]) =>
             typeof v !== "string" || !AGENT_NAME_RE.test(v) ||
             isSecretStateKey(k) || isSecretStateKey(v as string)))) {
        return refuse(`schema-migration "${name}" trap ${trapId} step ${i} rename must map keys to valid non-secret key names; nothing journaled`);
      }
      if (step.set !== undefined &&
          (!step.set || typeof step.set !== "object" ||
           Array.isArray(step.set) || secretKeyPath(step.set))) {
        return refuse(`schema-migration "${name}" trap ${trapId} step ${i} set must be a JSON object without secret-named keys; nothing journaled`);
      }
      if (step.drop !== undefined &&
          (!Array.isArray(step.drop) ||
           step.drop.some((k: any) => typeof k !== "string" ||
             isSecretStateKey(k)))) {
        return refuse(`schema-migration "${name}" trap ${trapId} step ${i} drop must be an array of non-secret key names; nothing journaled`);
      }
    }
  }
  const journal = host.journal(runId);
  const events = ["schema-migration-migrated", "schema-migration-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "schema-migration", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`schema-migration "${name}" trap ${trapId} for run ${runId} journaled a migration but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  let currentVersion: number | null = null;
  let currentState: any = null;
  let migrations = 0;
  for (const e of journal) {
    if (e.name !== name || e.event !== "schema-migration-migrated") continue;
    currentVersion = e.toVersion;
    currentState = e.state;
    migrations++;
  }
  let value: any;
  let event: string;
  if (op === "status") {
    value = { name, op,
      status: currentVersion === null ? "unmigrated" : "status",
      fromVersion: null, toVersion: null, currentVersion,
      state: currentState,
      stateHash: currentState === null ? null
        : sha256Hex(canonicalJson(currentState)),
      appliedSteps: [], migrations };
    event = "schema-migration-status";
  } else {
    if (currentVersion !== null && arg.fromVersion !== currentVersion) {
      return refuse(`schema-migration "${name}" trap ${trapId} migrate from version ${arg.fromVersion} leaves a version gap — current journaled version is ${currentVersion}; nothing journaled`);
    }
    const state: Record<string, unknown> = { ...arg.state };
    const appliedSteps: string[] = [];
    for (const step of arg.steps) {
      for (const [from, to] of Object.entries(step.rename ?? {}) as [string, string][]) {
        if (!Object.prototype.hasOwnProperty.call(state, from)) {
          return refuse(`schema-migration "${name}" trap ${trapId} step ${step.from}->${step.to} renames missing key "${from}" — nothing journaled`);
        }
        if (Object.prototype.hasOwnProperty.call(state, to)) {
          return refuse(`schema-migration "${name}" trap ${trapId} step ${step.from}->${step.to} renames "${from}" onto existing key "${to}" — nothing journaled`);
        }
        state[to] = state[from];
        delete state[from];
      }
      for (const [k, v] of Object.entries(step.set ?? {})) state[k] = v;
      for (const k of step.drop ?? []) {
        if (!Object.prototype.hasOwnProperty.call(state, k)) {
          return refuse(`schema-migration "${name}" trap ${trapId} step ${step.from}->${step.to} drops missing key "${k}" — nothing journaled`);
        }
        delete state[k];
      }
      appliedSteps.push(`${step.from}->${step.to}`);
    }
    migrations++;
    value = { name, op, status: "migrated",
      fromVersion: arg.fromVersion, toVersion: arg.toVersion,
      currentVersion: arg.toVersion, state,
      stateHash: sha256Hex(canonicalJson(state)),
      appliedSteps, migrations };
    event = "schema-migration-migrated";
  }
  writeTrapResult(host, "schema-migration", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- quota
/** One quota trap (2026-12-23i slice 1)
 * — see agentts.ts quota(). Journal-derived per
 * name per run (quota-defined, quota-consumed, quota-refunded, quota-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveQuotaTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "QuotaRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`quota trap ${trapId} for run ${runId} carries a non-object spec — quota is {name?, op, limit?, amount?}; nothing journaled`);
  }
  const allowed = ["name", "op", "limit", "amount"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `quota trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a quota trap (they would journal); nothing journaled`
      : `quota trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`quota trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`quota trap ${trapId} name "${name}" is secret-named — name the quota, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["define", "consume", "refund", "status"].includes(op)) {
    return refuse(`quota "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["define", "consume", "refund", "status"]; nothing journaled`);
  }

  if (op === "status" && (arg.limit !== undefined || arg.amount !== undefined)) {
    return refuse(`quota "${name}" trap ${trapId} status carries limit/amount — status takes none; nothing journaled`);
  }
  if (op === "define") {
    if (!Number.isInteger(arg.limit) || arg.limit < 0 || arg.limit > 1000000000) {
      return refuse(`quota "${name}" trap ${trapId} carries limit ${JSON.stringify(arg.limit)?.slice(0, 40)} — limit must be an integer 0..1000000000; nothing journaled`);
    }
    if (arg.amount !== undefined) {
      return refuse(`quota "${name}" trap ${trapId} define carries amount — define takes limit only; nothing journaled`);
    }
  }
  if ((op === "consume" || op === "refund")) {
    if (arg.limit !== undefined) {
      return refuse(`quota "${name}" trap ${trapId} ${op} carries limit — ${op} takes amount only; nothing journaled`);
    }
    const amount = arg.amount === undefined ? 1 : arg.amount;
    if (!Number.isInteger(amount) || amount <= 0 || amount > 1000000000) {
      return refuse(`quota "${name}" trap ${trapId} carries amount ${JSON.stringify(arg.amount)?.slice(0, 40)} — amount must be a positive integer; nothing journaled`);
    }
  }
  const journal = host.journal(runId);
  const events = ["quota-defined", "quota-consumed", "quota-refunded", "quota-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "quota", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`quota "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  let limit: number | null = null;
  let used = 0;
  let consumes = 0;
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "quota-defined") limit = e.limit;
    else if (e.event === "quota-consumed") { used += e.amount; consumes++; }
    else if (e.event === "quota-refunded") used -= e.amount;
  }
  let value: any;
  let event: string;
  if (op === "define") {
    if (limit !== null && limit !== arg.limit) {
      return refuse(`quota "${name}" trap ${trapId} define limit ${arg.limit} drifts from journaled limit ${limit} — nothing journaled`);
    }
    value = { name, op, status: "defined", limit: arg.limit, used,
      remaining: arg.limit - used, amount: 0, consumes };
    event = "quota-defined";
  } else if (op === "status") {
    value = { name, op, status: limit === null ? "undefined" : "status",
      limit, used, remaining: limit === null ? null : limit - used,
      amount: 0, consumes };
    event = "quota-status";
  } else {
    const amount = arg.amount === undefined ? 1 : arg.amount;
    if (limit === null) {
      return refuse(`quota "${name}" trap ${trapId} ${op} on an undefined quota — define it first; nothing journaled`);
    }
    if (op === "consume" && used + amount > limit) {
      return refuse(`quota "${name}" trap ${trapId} consume ${amount} is over-quota — used ${used} of limit ${limit}, remaining ${limit - used}; nothing journaled`);
    }
    if (op === "refund" && amount > used) {
      return refuse(`quota "${name}" trap ${trapId} refund ${amount} is over-refund — only ${used} used; nothing journaled`);
    }
    used = op === "consume" ? used + amount : used - amount;
    if (op === "consume") consumes++;
    value = { name, op, status: op === "consume" ? "consumed" : "refunded",
      limit, used, remaining: limit - used, amount, consumes };
    event = op === "consume" ? "quota-consumed" : "quota-refunded";
  }
  writeTrapResult(host, "quota", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- snapshot-diff
/** One snapshot-diff trap (2026-12-23i slice 2)
 * — see agentts.ts snapshotDiff(). Journal-derived per
 * name per run (snapshot-diff-captured, snapshot-diff-diffed, snapshot-diff-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveSnapshotDiffTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "SnapshotDiffRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`snapshot-diff trap ${trapId} for run ${runId} carries a non-object spec — snapshotDiff is {name?, op, snapshot?, state?, against?}; nothing journaled`);
  }
  const allowed = ["name", "op", "snapshot", "state", "against"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `snapshot-diff trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a snapshot-diff trap (they would journal); nothing journaled`
      : `snapshot-diff trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`snapshot-diff trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`snapshot-diff trap ${trapId} name "${name}" is secret-named — name the snapshot-diff, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["capture", "diff", "status"].includes(op)) {
    return refuse(`snapshot-diff "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["capture", "diff", "status"]; nothing journaled`);
  }

  const validSnap = (v: any) => typeof v === "string" && v.length <= 64 &&
    AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  if (op === "status" && (arg.snapshot !== undefined ||
      arg.state !== undefined || arg.against !== undefined)) {
    return refuse(`snapshot-diff "${name}" trap ${trapId} status carries snapshot/state/against — status takes none; nothing journaled`);
  }
  if (op === "capture") {
    if (!validSnap(arg.snapshot)) {
      return refuse(`snapshot-diff "${name}" trap ${trapId} snapshot must be a valid non-secret name; nothing journaled`);
    }
    if (arg.against !== undefined) {
      return refuse(`snapshot-diff "${name}" trap ${trapId} capture carries against — capture takes snapshot+state; nothing journaled`);
    }
    if (!arg.state || typeof arg.state !== "object" || Array.isArray(arg.state)) {
      return refuse(`snapshot-diff "${name}" trap ${trapId} capture state must be a JSON object; nothing journaled`);
    }
    const secret = secretKeyPath(arg.state);
    if (secret) {
      return refuse(`snapshot-diff "${name}" trap ${trapId} state carries secret-named key "${secret}" — secrets never journal; nothing journaled`);
    }
    if (canonicalJson(arg.state).length > 65536) {
      return refuse(`snapshot-diff "${name}" trap ${trapId} state exceeds 64KB canonical JSON — nothing journaled`);
    }
  }
  if (op === "diff") {
    if (!validSnap(arg.snapshot) || !validSnap(arg.against)) {
      return refuse(`snapshot-diff "${name}" trap ${trapId} diff snapshot/against must be valid non-secret names; nothing journaled`);
    }
    if (arg.state !== undefined) {
      return refuse(`snapshot-diff "${name}" trap ${trapId} diff carries state — diff takes snapshot+against; nothing journaled`);
    }
  }
  const journal = host.journal(runId);
  const events = ["snapshot-diff-captured", "snapshot-diff-diffed", "snapshot-diff-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "snapshot-diff", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`snapshot-diff "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  const snaps = new Map<string, any>();
  for (const e of journal) {
    if (e.name !== name || e.event !== "snapshot-diff-captured") continue;
    if (!snaps.has(e.snapshot)) snaps.set(e.snapshot, e.state);
  }
  const snapshotNames = [...snaps.keys()];
  let value: any;
  let event: string;
  if (op === "capture") {
    const hash = sha256Hex(canonicalJson(arg.state));
    if (snaps.has(arg.snapshot) &&
        sha256Hex(canonicalJson(snaps.get(arg.snapshot))) !== hash) {
      return refuse(`snapshot-diff "${name}" trap ${trapId} capture "${arg.snapshot}" drifts from the journaled snapshot — nothing journaled`);
    }
    if (!snaps.has(arg.snapshot)) snapshotNames.push(arg.snapshot);
    value = { name, op, status: "captured", snapshot: arg.snapshot,
      against: null, added: [], removed: [], changed: [],
      stateHash: hash, snapshots: snapshotNames, state: arg.state };
    event = "snapshot-diff-captured";
  } else if (op === "diff") {
    for (const side of [arg.snapshot, arg.against]) {
      if (!snaps.has(side)) {
        return refuse(`snapshot-diff "${name}" trap ${trapId} diff names unknown snapshot "${side}" — captured: ${snapshotNames.join(",") || "none"}; nothing journaled`);
      }
    }
    const cur = snaps.get(arg.snapshot);
    const base = snaps.get(arg.against);
    const added = Object.keys(cur).filter((k) => !(k in base)).sort();
    const removed = Object.keys(base).filter((k) => !(k in cur)).sort();
    const changed = Object.keys(cur).filter((k) => k in base &&
      canonicalJson(cur[k]) !== canonicalJson(base[k])).sort();
    value = { name, op, status: "diffed", snapshot: arg.snapshot,
      against: arg.against, added, removed, changed,
      stateHash: sha256Hex(canonicalJson(cur)), snapshots: snapshotNames, state: null };
    event = "snapshot-diff-diffed";
  } else {
    value = { name, op, status: snapshotNames.length ? "status" : "empty",
      snapshot: null, against: null, added: [], removed: [], changed: [],
      stateHash: null, snapshots: snapshotNames, state: null };
    event = "snapshot-diff-status";
  }
  writeTrapResult(host, "snapshot-diff", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- vector-clock
/** One vector-clock trap (2026-12-23i slice 3)
 * — see agentts.ts vectorClock(). Journal-derived per
 * name per run (vector-clock-ticked, vector-clock-merged, vector-clock-compared, vector-clock-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveVectorClockTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "VectorClockRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`vector-clock trap ${trapId} for run ${runId} carries a non-object spec — vectorClock is {name?, op, node?, clock?, other?}; nothing journaled`);
  }
  const allowed = ["name", "op", "node", "clock", "other"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `vector-clock trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a vector-clock trap (they would journal); nothing journaled`
      : `vector-clock trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`vector-clock trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`vector-clock trap ${trapId} name "${name}" is secret-named — name the vector-clock, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["tick", "merge", "compare", "status"].includes(op)) {
    return refuse(`vector-clock "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["tick", "merge", "compare", "status"]; nothing journaled`);
  }

  const validNode = (v: any) => typeof v === "string" && v.length <= 64 &&
    AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validClock = (v: any) => v && typeof v === "object" &&
    !Array.isArray(v) && Object.keys(v).length <= 64 &&
    Object.entries(v).every(([k, val]) => validNode(k) &&
      Number.isInteger(val) && (val as number) >= 0);
  if (op === "status" && (arg.node !== undefined ||
      arg.clock !== undefined || arg.other !== undefined)) {
    return refuse(`vector-clock "${name}" trap ${trapId} status carries node/clock/other — status takes none; nothing journaled`);
  }
  if (op === "tick") {
    if (!validNode(arg.node)) {
      return refuse(`vector-clock "${name}" trap ${trapId} tick node must be a valid non-secret node name; nothing journaled`);
    }
    if (arg.clock !== undefined || arg.other !== undefined) {
      return refuse(`vector-clock "${name}" trap ${trapId} tick carries clock/other — tick takes node only; nothing journaled`);
    }
  }
  if (op === "merge") {
    if (!validClock(arg.clock)) {
      return refuse(`vector-clock "${name}" trap ${trapId} merge clock must map valid node names to non-negative integers; nothing journaled`);
    }
    if (arg.node !== undefined || arg.other !== undefined) {
      return refuse(`vector-clock "${name}" trap ${trapId} merge carries node/other — merge takes clock only; nothing journaled`);
    }
  }
  if (op === "compare") {
    if (!validClock(arg.other)) {
      return refuse(`vector-clock "${name}" trap ${trapId} compare other must map valid node names to non-negative integers; nothing journaled`);
    }
    if (arg.node !== undefined || arg.clock !== undefined) {
      return refuse(`vector-clock "${name}" trap ${trapId} compare carries node/clock — compare takes other only; nothing journaled`);
    }
  }
  const journal = host.journal(runId);
  const events = ["vector-clock-ticked", "vector-clock-merged", "vector-clock-compared", "vector-clock-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "vector-clock", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`vector-clock "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  let clock: Record<string, number> = {};
  let ticks = 0;
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "vector-clock-ticked" || e.event === "vector-clock-merged") {
      clock = { ...e.clock }; ticks = e.ticks;
    }
  }
  let value: any;
  let event: string;
  if (op === "tick") {
    clock = { ...clock, [arg.node]: (clock[arg.node] ?? 0) + 1 };
    ticks++;
    value = { name, op, status: "ticked", node: arg.node, clock,
      relation: null, ticks };
    event = "vector-clock-ticked";
  } else if (op === "merge") {
    clock = { ...clock };
    for (const [k, v] of Object.entries(arg.clock) as [string, number][]) {
      clock[k] = Math.max(clock[k] ?? 0, v);
    }
    ticks++;
    value = { name, op, status: "merged", node: null, clock,
      relation: null, ticks };
    event = "vector-clock-merged";
  } else if (op === "compare") {
    const keys = new Set([...Object.keys(clock), ...Object.keys(arg.other)]);
    let less = false;
    let greater = false;
    for (const k of keys) {
      const a = clock[k] ?? 0;
      const b = arg.other[k] ?? 0;
      if (a < b) less = true;
      if (a > b) greater = true;
    }
    const relation = less && greater ? "concurrent"
      : less ? "before" : greater ? "after" : "equal";
    value = { name, op, status: "compared", node: null, clock,
      relation, ticks };
    event = "vector-clock-compared";
  } else {
    value = { name, op, status: ticks ? "status" : "empty", node: null,
      clock, relation: null, ticks };
    event = "vector-clock-status";
  }
  writeTrapResult(host, "vector-clock", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- leader-election
/** One leader-election trap (2026-12-23i slice 4)
 * — see agentts.ts leaderElection(). Journal-derived per
 * name per run (leader-election-elected, leader-election-lost, leader-election-heartbeat, leader-election-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveLeaderElectionTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "LeaderElectionRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`leader-election trap ${trapId} for run ${runId} carries a non-object spec — leaderElection is {name?, op, candidate?, term?, votes?, quorum?}; nothing journaled`);
  }
  const allowed = ["name", "op", "candidate", "term", "votes", "quorum"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `leader-election trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a leader-election trap (they would journal); nothing journaled`
      : `leader-election trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`leader-election trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`leader-election trap ${trapId} name "${name}" is secret-named — name the leader-election, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["campaign", "heartbeat", "status"].includes(op)) {
    return refuse(`leader-election "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["campaign", "heartbeat", "status"]; nothing journaled`);
  }

  const validCand = (v: any) => typeof v === "string" && v.length <= 64 &&
    AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  if (op === "status" && (arg.candidate !== undefined ||
      arg.term !== undefined || arg.votes !== undefined ||
      arg.quorum !== undefined)) {
    return refuse(`leader-election "${name}" trap ${trapId} status carries candidate/term/votes/quorum — status takes none; nothing journaled`);
  }
  if (op === "campaign" || op === "heartbeat") {
    if (!validCand(arg.candidate)) {
      return refuse(`leader-election "${name}" trap ${trapId} candidate must be a valid non-secret name; nothing journaled`);
    }
    if (!Number.isInteger(arg.term) || arg.term < 1) {
      return refuse(`leader-election "${name}" trap ${trapId} carries term ${JSON.stringify(arg.term)?.slice(0, 40)} — term must be a positive integer; nothing journaled`);
    }
  }
  if (op === "campaign") {
    if (!Number.isInteger(arg.votes) || arg.votes < 0) {
      return refuse(`leader-election "${name}" trap ${trapId} carries votes ${JSON.stringify(arg.votes)?.slice(0, 40)} — votes must be a non-negative integer; nothing journaled`);
    }
    if (!Number.isInteger(arg.quorum) || arg.quorum < 1) {
      return refuse(`leader-election "${name}" trap ${trapId} carries quorum ${JSON.stringify(arg.quorum)?.slice(0, 40)} — quorum must be a positive integer; nothing journaled`);
    }
  }
  if (op === "heartbeat" && (arg.votes !== undefined || arg.quorum !== undefined)) {
    return refuse(`leader-election "${name}" trap ${trapId} heartbeat carries votes/quorum — heartbeat takes candidate+term; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["leader-election-elected", "leader-election-lost", "leader-election-heartbeat", "leader-election-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "leader-election", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`leader-election "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  let leader: string | null = null;
  let term = 0;
  let heartbeats = 0;
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "leader-election-elected") {
      leader = e.leader; term = e.term; heartbeats = 0;
    } else if (e.event === "leader-election-heartbeat") heartbeats++;
  }
  let value: any;
  let event: string;
  if (op === "campaign") {
    if (arg.term < term) {
      return refuse(`leader-election "${name}" trap ${trapId} campaign term ${arg.term} is a stale term — current term is ${term}; nothing journaled`);
    }
    if (arg.term === term && leader !== null && arg.candidate !== leader &&
        arg.votes >= arg.quorum) {
      return refuse(`leader-election "${name}" trap ${trapId} campaign "${arg.candidate}" term ${arg.term} is split-brain — "${leader}" already leads term ${term}; nothing journaled`);
    }
    if (arg.votes >= arg.quorum && arg.term > term) {
      value = { name, op, status: "elected", leader: arg.candidate,
        term: arg.term, votes: arg.votes, quorum: arg.quorum,
        heartbeats: 0 };
      event = "leader-election-elected";
    } else {
      value = { name, op, status: "lost", leader, term: arg.term,
        votes: arg.votes, quorum: arg.quorum, heartbeats };
      event = "leader-election-lost";
    }
  } else if (op === "heartbeat") {
    if (leader === null || arg.candidate !== leader) {
      return refuse(`leader-election "${name}" trap ${trapId} heartbeat from non-leader "${arg.candidate}" — leader is ${leader ?? "none"}; nothing journaled`);
    }
    if (arg.term !== term) {
      return refuse(`leader-election "${name}" trap ${trapId} heartbeat term ${arg.term} is a stale term — current term is ${term}; nothing journaled`);
    }
    heartbeats++;
    value = { name, op, status: "heartbeat", leader, term,
      votes: null, quorum: null, heartbeats };
    event = "leader-election-heartbeat";
  } else {
    value = { name, op, status: leader === null ? "leaderless" : "status",
      leader, term, votes: null, quorum: null, heartbeats };
    event = "leader-election-status";
  }
  writeTrapResult(host, "leader-election", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- merkle-proof
/** One merkle-proof trap (2026-12-23i slice 5)
 * — see agentts.ts merkleProof(). Journal-derived per
 * name per run (merkle-proof-committed, merkle-proof-proved, merkle-proof-verified, merkle-proof-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveMerkleProofTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "MerkleProofRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`merkle-proof trap ${trapId} for run ${runId} carries a non-object spec — merkleProof is {name?, op, leaves?, leaf?, index?, proof?}; nothing journaled`);
  }
  const allowed = ["name", "op", "leaves", "leaf", "index", "proof"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `merkle-proof trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a merkle-proof trap (they would journal); nothing journaled`
      : `merkle-proof trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`merkle-proof trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`merkle-proof trap ${trapId} name "${name}" is secret-named — name the merkle-proof, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["commit", "prove", "verify", "status"].includes(op)) {
    return refuse(`merkle-proof "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["commit", "prove", "verify", "status"]; nothing journaled`);
  }

  const validLeaf = (v: any) => typeof v === "string" && v.length > 0 &&
    v.length <= 256 && !isSecretStateKey(v);
  if (op === "status" && (arg.leaves !== undefined || arg.leaf !== undefined ||
      arg.index !== undefined || arg.proof !== undefined)) {
    return refuse(`merkle-proof "${name}" trap ${trapId} status carries leaves/leaf/index/proof — status takes none; nothing journaled`);
  }
  if (op === "commit") {
    if (!Array.isArray(arg.leaves) || arg.leaves.length < 1 ||
        arg.leaves.length > 256 || !arg.leaves.every(validLeaf)) {
      return refuse(`merkle-proof "${name}" trap ${trapId} leaves must be 1..256 non-secret strings; nothing journaled`);
    }
    if (arg.leaf !== undefined || arg.index !== undefined || arg.proof !== undefined) {
      return refuse(`merkle-proof "${name}" trap ${trapId} commit carries leaf/index/proof — commit takes leaves only; nothing journaled`);
    }
  }
  if (op === "prove") {
    if (!Number.isInteger(arg.index) || arg.index < 0) {
      return refuse(`merkle-proof "${name}" trap ${trapId} carries index ${JSON.stringify(arg.index)?.slice(0, 40)} — index must be a non-negative integer; nothing journaled`);
    }
    if (arg.leaves !== undefined || arg.leaf !== undefined || arg.proof !== undefined) {
      return refuse(`merkle-proof "${name}" trap ${trapId} prove carries leaves/leaf/proof — prove takes index only; nothing journaled`);
    }
  }
  if (op === "verify") {
    if (!validLeaf(arg.leaf)) {
      return refuse(`merkle-proof "${name}" trap ${trapId} verify leaf must be a non-secret string; nothing journaled`);
    }
    if (!Array.isArray(arg.proof) || arg.proof.length > 16 ||
        arg.proof.some((s: any) => !s || typeof s !== "object" ||
          typeof s.hash !== "string" || !/^[0-9a-f]{64}$/.test(s.hash) ||
          (s.side !== "left" && s.side !== "right") ||
          unknownField(s, ["hash", "side"]))) {
      return refuse(`merkle-proof "${name}" trap ${trapId} verify proof must be steps of {hash, side}; nothing journaled`);
    }
    if (arg.leaves !== undefined || arg.index !== undefined) {
      return refuse(`merkle-proof "${name}" trap ${trapId} verify carries leaves/index — verify takes leaf+proof; nothing journaled`);
    }
  }
  const journal = host.journal(runId);
  const events = ["merkle-proof-committed", "merkle-proof-proved", "merkle-proof-verified", "merkle-proof-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "merkle-proof", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`merkle-proof "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  const leafHash = (leaf: string) => sha256Hex(`leaf:${leaf}`);
  const pairHash = (a: string, b: string) => sha256Hex(`node:${a}:${b}`);
  const rootOf = (leaves: string[]): string => {
    let level = leaves.map(leafHash);
    while (level.length > 1) {
      const next: string[] = [];
      for (let i = 0; i < level.length; i += 2) {
        next.push(pairHash(level[i], level[i + 1] ?? level[i]));
      }
      level = next;
    }
    return level[0];
  };
  let committed: string[] | null = null;
  let root: string | null = null;
  for (const e of journal) {
    if (e.name !== name || e.event !== "merkle-proof-committed") continue;
    committed = e.leafList; root = e.root;
  }
  let value: any;
  let event: string;
  if (op === "commit") {
    const newRoot = rootOf(arg.leaves);
    if (root !== null && root !== newRoot) {
      return refuse(`merkle-proof "${name}" trap ${trapId} commit drifts from the journaled root — nothing journaled`);
    }
    value = { name, op, status: "committed", root: newRoot, leaf: null,
      index: null, proof: [], leaves: arg.leaves.length, valid: null,
      leafList: arg.leaves };
    event = "merkle-proof-committed";
  } else if (op === "status") {
    value = { name, op, status: root === null ? "uncommitted" : "status",
      root, leaf: null, index: null, proof: [],
      leaves: committed?.length ?? 0, valid: null, leafList: null };
    event = "merkle-proof-status";
  } else {
    if (committed === null || root === null) {
      return refuse(`merkle-proof "${name}" trap ${trapId} ${op} before commit — commit leaves first; nothing journaled`);
    }
    if (op === "prove") {
      if (arg.index >= committed.length) {
        return refuse(`merkle-proof "${name}" trap ${trapId} prove index ${arg.index} out of range — ${committed.length} leaves committed; nothing journaled`);
      }
      let level = committed.map(leafHash);
      let idx = arg.index;
      const proof: { hash: string; side: string }[] = [];
      while (level.length > 1) {
        const sib = idx % 2 === 0 ? idx + 1 : idx - 1;
        proof.push({ hash: level[sib] ?? level[idx],
          side: idx % 2 === 0 ? "right" : "left" });
        const next: string[] = [];
        for (let i = 0; i < level.length; i += 2) {
          next.push(pairHash(level[i], level[i + 1] ?? level[i]));
        }
        level = next;
        idx = Math.floor(idx / 2);
      }
      value = { name, op, status: "proved", root,
        leaf: committed[arg.index], index: arg.index, proof,
        leaves: committed.length, valid: null, leafList: null };
      event = "merkle-proof-proved";
    } else {
      let h = leafHash(arg.leaf);
      for (const step of arg.proof) {
        h = step.side === "left" ? pairHash(step.hash, h) : pairHash(h, step.hash);
      }
      if (h !== root) {
        return refuse(`merkle-proof "${name}" trap ${trapId} verify leaf "${arg.leaf}" is tampered — proof does not reach the committed root; nothing journaled`);
      }
      value = { name, op, status: "verified", root, leaf: arg.leaf,
        index: null, proof: arg.proof, leaves: committed.length,
        valid: true, leafList: null };
      event = "merkle-proof-verified";
    }
  }
  writeTrapResult(host, "merkle-proof", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- blackboard
/** One blackboard trap (2026-12-23i slice 6)
 * — see agentts.ts blackboard(). Journal-derived per
 * name per run (blackboard-posted, blackboard-claimed, blackboard-resolved, blackboard-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveBlackboardTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "BlackboardRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`blackboard trap ${trapId} for run ${runId} carries a non-object spec — blackboard is {name?, op, id?, topic?, payload?, by?, result?}; nothing journaled`);
  }
  const allowed = ["name", "op", "id", "topic", "payload", "by", "result"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `blackboard trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a blackboard trap (they would journal); nothing journaled`
      : `blackboard trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`blackboard trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`blackboard trap ${trapId} name "${name}" is secret-named — name the blackboard, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["post", "claim", "resolve", "status"].includes(op)) {
    return refuse(`blackboard "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["post", "claim", "resolve", "status"]; nothing journaled`);
  }

  const validId = (v: any) => typeof v === "string" && v.length <= 64 &&
    AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  if (op === "status" && (arg.id !== undefined || arg.topic !== undefined ||
      arg.payload !== undefined || arg.by !== undefined ||
      arg.result !== undefined)) {
    return refuse(`blackboard "${name}" trap ${trapId} status carries id/topic/payload/by/result — status takes none; nothing journaled`);
  }
  if (op === "post") {
    if (!validId(arg.id) || !validId(arg.topic)) {
      return refuse(`blackboard "${name}" trap ${trapId} post id/topic must be valid non-secret names; nothing journaled`);
    }
    if (arg.by !== undefined || arg.result !== undefined) {
      return refuse(`blackboard "${name}" trap ${trapId} post carries by/result — post takes id+topic+payload; nothing journaled`);
    }
    if (arg.payload !== undefined &&
        (!arg.payload || typeof arg.payload !== "object" ||
         Array.isArray(arg.payload) || secretKeyPath(arg.payload))) {
      return refuse(`blackboard "${name}" trap ${trapId} payload must be a JSON object without secret-named keys; nothing journaled`);
    }
  }
  if (op === "claim" || op === "resolve") {
    if (!validId(arg.id) || !validId(arg.by)) {
      return refuse(`blackboard "${name}" trap ${trapId} ${op} id/by must be valid non-secret names; nothing journaled`);
    }
    if (arg.topic !== undefined || arg.payload !== undefined) {
      return refuse(`blackboard "${name}" trap ${trapId} ${op} carries topic/payload — ${op} takes id+by${op === "resolve" ? "+result" : ""}; nothing journaled`);
    }
    if (op === "claim" && arg.result !== undefined) {
      return refuse(`blackboard "${name}" trap ${trapId} claim carries result — claim takes id+by; nothing journaled`);
    }
    if (op === "resolve" && arg.result !== undefined &&
        (!arg.result || typeof arg.result !== "object" ||
         Array.isArray(arg.result) || secretKeyPath(arg.result))) {
      return refuse(`blackboard "${name}" trap ${trapId} result must be a JSON object without secret-named keys; nothing journaled`);
    }
  }
  const journal = host.journal(runId);
  const events = ["blackboard-posted", "blackboard-claimed", "blackboard-resolved", "blackboard-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "blackboard", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`blackboard "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  const entries = new Map<string, any>();
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "blackboard-posted") {
      entries.set(e.id, { id: e.id, topic: e.topic, state: "open",
        claimedBy: null });
    } else if (e.event === "blackboard-claimed") {
      const en = entries.get(e.id);
      if (en) { en.state = "claimed"; en.claimedBy = e.claimedBy; }
    } else if (e.event === "blackboard-resolved") {
      const en = entries.get(e.id);
      if (en) en.state = "resolved";
    }
  }
  const lists = () => ({
    open: [...entries.values()].filter((e) => e.state === "open").map((e) => e.id),
    claimed: [...entries.values()].filter((e) => e.state === "claimed").map((e) => e.id),
    resolved: [...entries.values()].filter((e) => e.state === "resolved").map((e) => e.id),
  });
  let value: any;
  let event: string;
  if (op === "post") {
    if (entries.has(arg.id)) {
      return refuse(`blackboard "${name}" trap ${trapId} post duplicate id "${arg.id}" — nothing journaled`);
    }
    entries.set(arg.id, { id: arg.id, topic: arg.topic, state: "open",
      claimedBy: null });
    value = { name, op, status: "posted", id: arg.id, topic: arg.topic,
      claimedBy: null, ...lists(), payload: arg.payload ?? null, result: null };
    event = "blackboard-posted";
  } else if (op === "claim") {
    const en = entries.get(arg.id);
    if (!en) {
      return refuse(`blackboard "${name}" trap ${trapId} claim unknown id "${arg.id}" — nothing journaled`);
    }
    if (en.state !== "open") {
      return refuse(`blackboard "${name}" trap ${trapId} claim "${arg.id}" is a double-claim — already ${en.state} by ${en.claimedBy}; nothing journaled`);
    }
    en.state = "claimed"; en.claimedBy = arg.by;
    value = { name, op, status: "claimed", id: arg.id, topic: en.topic,
      claimedBy: arg.by, ...lists(), payload: null, result: null };
    event = "blackboard-claimed";
  } else if (op === "resolve") {
    const en = entries.get(arg.id);
    if (!en) {
      return refuse(`blackboard "${name}" trap ${trapId} resolve unknown id "${arg.id}" — nothing journaled`);
    }
    if (en.state === "resolved") {
      return refuse(`blackboard "${name}" trap ${trapId} resolve "${arg.id}" already resolved — nothing journaled`);
    }
    if (en.state !== "claimed" || en.claimedBy !== arg.by) {
      return refuse(`blackboard "${name}" trap ${trapId} resolve "${arg.id}" by non-claimant "${arg.by}" — claimed by ${en.claimedBy ?? "none"}; nothing journaled`);
    }
    en.state = "resolved";
    value = { name, op, status: "resolved", id: arg.id, topic: en.topic,
      claimedBy: en.claimedBy, ...lists(), payload: null, result: arg.result ?? null };
    event = "blackboard-resolved";
  } else {
    value = { name, op, status: entries.size ? "status" : "empty",
      id: null, topic: null, claimedBy: null, ...lists(), payload: null, result: null };
    event = "blackboard-status";
  }
  writeTrapResult(host, "blackboard", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- drift-detection
/** One drift-detection trap (2026-12-23i slice 7)
 * — see agentts.ts driftDetection(). Journal-derived per
 * name per run (drift-detection-baseline, drift-detection-checked, drift-detection-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveDriftDetectionTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "DriftDetectionRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`drift-detection trap ${trapId} for run ${runId} carries a non-object spec — driftDetection is {name?, op, samples?, threshold?}; nothing journaled`);
  }
  const allowed = ["name", "op", "samples", "threshold"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `drift-detection trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a drift-detection trap (they would journal); nothing journaled`
      : `drift-detection trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`drift-detection trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`drift-detection trap ${trapId} name "${name}" is secret-named — name the drift-detection, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["baseline", "check", "status"].includes(op)) {
    return refuse(`drift-detection "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["baseline", "check", "status"]; nothing journaled`);
  }

  const validSamples = (v: any) => Array.isArray(v) && v.length >= 1 &&
    v.length <= 1024 && v.every((x: any) =>
      typeof x === "number" && Number.isFinite(x));
  if (op === "status" && (arg.samples !== undefined ||
      arg.threshold !== undefined)) {
    return refuse(`drift-detection "${name}" trap ${trapId} status carries samples/threshold — status takes none; nothing journaled`);
  }
  if (op === "baseline" || op === "check") {
    if (!validSamples(arg.samples)) {
      return refuse(`drift-detection "${name}" trap ${trapId} samples must be 1..1024 finite numbers; nothing journaled`);
    }
  }
  if (op === "baseline" && arg.threshold !== undefined) {
    return refuse(`drift-detection "${name}" trap ${trapId} baseline carries threshold — baseline takes samples only; nothing journaled`);
  }
  if (op === "check" && arg.threshold !== undefined &&
      (typeof arg.threshold !== "number" ||
       !Number.isFinite(arg.threshold) || arg.threshold <= 0)) {
    return refuse(`drift-detection "${name}" trap ${trapId} carries threshold ${JSON.stringify(arg.threshold)?.slice(0, 40)} — threshold must be a positive number; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["drift-detection-baseline", "drift-detection-checked", "drift-detection-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "drift-detection", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`drift-detection "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  const stats = (xs: number[]) => {
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    const variance = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length;
    return { mean, stddev: Math.sqrt(variance) };
  };
  let base: { mean: number; stddev: number } | null = null;
  let checks = 0;
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "drift-detection-baseline") {
      base = { mean: e.baselineMean, stddev: e.baselineStddev };
    } else if (e.event === "drift-detection-checked") checks++;
  }
  let value: any;
  let event: string;
  if (op === "baseline") {
    const s = stats(arg.samples);
    if (base !== null && (base.mean !== s.mean || base.stddev !== s.stddev)) {
      return refuse(`drift-detection "${name}" trap ${trapId} re-baseline drifts from the journaled baseline mean ${base.mean} — nothing journaled`);
    }
    value = { name, op, status: "baseline", baselineMean: s.mean,
      baselineStddev: s.stddev, mean: s.mean, shift: null,
      threshold: null, samples: arg.samples.length, checks };
    event = "drift-detection-baseline";
  } else if (op === "check") {
    if (base === null) {
      return refuse(`drift-detection "${name}" trap ${trapId} check before baseline — baseline first; nothing journaled`);
    }
    const s = stats(arg.samples);
    const threshold = arg.threshold === undefined ? 2 : arg.threshold;
    const shift = Math.abs(s.mean - base.mean) /
      Math.max(base.stddev, 1e-9);
    checks++;
    value = { name, op, status: shift > threshold ? "drifted" : "stable",
      baselineMean: base.mean, baselineStddev: base.stddev,
      mean: s.mean, shift, threshold, samples: arg.samples.length,
      checks };
    event = "drift-detection-checked";
  } else {
    value = { name, op, status: base === null ? "unbaselined" : "status",
      baselineMean: base?.mean ?? null,
      baselineStddev: base?.stddev ?? null, mean: null, shift: null,
      threshold: null, samples: 0, checks };
    event = "drift-detection-status";
  }
  writeTrapResult(host, "drift-detection", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- bloom-filter
/** One bloom-filter trap (2026-12-23j slice 1)
 * — see agentts.ts bloomFilter(). Journal-derived per
 * name per run (bloom-filter-added, bloom-filter-checked, bloom-filter-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveBloomFilterTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "BloomFilterRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`bloom-filter trap ${trapId} for run ${runId} carries a non-object spec — bloomFilter is {name?, op, item?}; nothing journaled`);
  }
  const allowed = ["name", "op", "item"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `bloom-filter trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a bloom-filter trap (they would journal); nothing journaled`
      : `bloom-filter trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`bloom-filter trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`bloom-filter trap ${trapId} name "${name}" is secret-named — name the bloom-filter, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add", "check", "status"].includes(op)) {
    return refuse(`bloom-filter "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add", "check", "status"]; nothing journaled`);
  }

  if (op === "status" && arg.item !== undefined) {
    return refuse(`bloom-filter "${name}" trap ${trapId} status carries item — status takes none; nothing journaled`);
  }
  if ((op === "add" || op === "check") &&
      (typeof arg.item !== "string" || arg.item.length < 1 || arg.item.length > 128)) {
    return refuse(`bloom-filter "${name}" trap ${trapId} item must be a string of 1..128 chars; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["bloom-filter-added", "bloom-filter-checked", "bloom-filter-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "bloom-filter", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`bloom-filter "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  const positionsOf = (item: string): number[] =>
    [0, 1, 2, 3].map((i) =>
      parseInt(sha256Hex(`${item}:${i}`).slice(0, 8), 16) % 256);
  const bits = new Set<number>();
  let items = 0;
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "bloom-filter-added") {
      items++;
      for (const p of e.positions ?? []) bits.add(p);
    }
  }
  let value: any;
  let event: string;
  if (op === "add") {
    const positions = positionsOf(arg.item);
    for (const p of positions) bits.add(p);
    items++;
    value = { name, op, status: "added", item: arg.item, items,
      setBits: bits.size, bits: 256, hashes: 4, positions };
    event = "bloom-filter-added";
  } else if (op === "check") {
    const positions = positionsOf(arg.item);
    value = { name, op,
      status: positions.every((p) => bits.has(p)) ? "maybe-present" : "absent",
      item: arg.item, items, setBits: bits.size, bits: 256, hashes: 4,
      positions };
    event = "bloom-filter-checked";
  } else {
    value = { name, op, status: items === 0 ? "empty" : "status",
      item: null, items, setBits: bits.size, bits: 256, hashes: 4,
      positions: [] };
    event = "bloom-filter-status";
  }
  writeTrapResult(host, "bloom-filter", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- hyperloglog
/** One hyperloglog trap (2026-12-23j slice 2)
 * — see agentts.ts hyperLogLog(). Journal-derived per
 * name per run (hyperloglog-added, hyperloglog-estimated, hyperloglog-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveHyperLogLogTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "HyperLogLogRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`hyperloglog trap ${trapId} for run ${runId} carries a non-object spec — hyperLogLog is {name?, op, item?}; nothing journaled`);
  }
  const allowed = ["name", "op", "item"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `hyperloglog trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a hyperloglog trap (they would journal); nothing journaled`
      : `hyperloglog trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`hyperloglog trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`hyperloglog trap ${trapId} name "${name}" is secret-named — name the hyperloglog, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add", "estimate", "status"].includes(op)) {
    return refuse(`hyperloglog "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add", "estimate", "status"]; nothing journaled`);
  }

  if ((op === "estimate" || op === "status") && arg.item !== undefined) {
    return refuse(`hyperloglog "${name}" trap ${trapId} ${op} carries item — ${op} takes none; nothing journaled`);
  }
  if (op === "add" &&
      (typeof arg.item !== "string" || arg.item.length < 1 || arg.item.length > 128)) {
    return refuse(`hyperloglog "${name}" trap ${trapId} item must be a string of 1..128 chars; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["hyperloglog-added", "hyperloglog-estimated", "hyperloglog-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "hyperloglog", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`hyperloglog "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  const regs = new Array<number>(256).fill(0);
  let items = 0;
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "hyperloglog-added") {
      items++;
      if (typeof e.register === "number" && typeof e.rho === "number") {
        regs[e.register] = Math.max(regs[e.register], e.rho);
      }
    }
  }
  const estimateOf = (): number => {
    const m = 256;
    const used = regs.filter((r) => r > 0).length;
    if (used === 0) return 0;
    const zeros = m - used;
    let est: number;
    if (zeros > 0) {
      const linear = m * Math.log(m / zeros);
      est = linear <= 2.5 * m ? linear : 0;
    } else est = 0;
    if (est === 0) {
      const alpha = 0.7213 / (1 + 1.079 / m);
      const sum = regs.reduce((a, r) => a + 2 ** -r, 0);
      est = alpha * m * m / sum;
    }
    return Math.round(est * 100) / 100;
  };
  let value: any;
  let event: string;
  if (op === "add") {
    const h = parseInt(sha256Hex(arg.item).slice(0, 8), 16);
    const register = h >>> 24;
    const w = h & 0xffffff;
    const rho = w === 0 ? 25 : 24 - Math.floor(Math.log2(w));
    regs[register] = Math.max(regs[register], rho);
    items++;
    value = { name, op, status: "added", item: arg.item, items,
      estimate: estimateOf(),
      registersUsed: regs.filter((r) => r > 0).length,
      registers: 256, register, rho };
    event = "hyperloglog-added";
  } else {
    value = { name, op,
      status: op === "estimate" ? "estimated" : items === 0 ? "empty" : "status",
      item: null, items, estimate: estimateOf(),
      registersUsed: regs.filter((r) => r > 0).length,
      registers: 256, register: null, rho: null };
    event = op === "estimate" ? "hyperloglog-estimated" : "hyperloglog-status";
  }
  writeTrapResult(host, "hyperloglog", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- escrow
/** One escrow trap (2026-12-23j slice 3)
 * — see agentts.ts escrow(). Journal-derived per
 * name per run (escrow-held, escrow-released, escrow-refunded, escrow-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveEscrowTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "EscrowRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`escrow trap ${trapId} for run ${runId} carries a non-object spec — escrow is {name?, op, amount?, by?, to?}; nothing journaled`);
  }
  const allowed = ["name", "op", "amount", "by", "to"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `escrow trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a escrow trap (they would journal); nothing journaled`
      : `escrow trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`escrow trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`escrow trap ${trapId} name "${name}" is secret-named — name the escrow, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["hold", "release", "refund", "status"].includes(op)) {
    return refuse(`escrow "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["hold", "release", "refund", "status"]; nothing journaled`);
  }

  if (op !== "hold" && (arg.amount !== undefined ||
      arg.by !== undefined || arg.to !== undefined)) {
    return refuse(`escrow "${name}" trap ${trapId} ${op} carries amount/by/to — ${op} takes none; nothing journaled`);
  }
  if (op === "hold") {
    if (typeof arg.amount !== "number" || !Number.isFinite(arg.amount) ||
        arg.amount <= 0) {
      return refuse(`escrow "${name}" trap ${trapId} amount must be a positive number; nothing journaled`);
    }
    for (const f of ["by", "to"] as const) {
      if (typeof arg[f] !== "string" || arg[f].length > 64 ||
          !AGENT_NAME_RE.test(arg[f])) {
        return refuse(`escrow "${name}" trap ${trapId} ${f} must be a party name matching ${AGENT_NAME_RE}; nothing journaled`);
      }
    }
  }
  const journal = host.journal(runId);
  const events = ["escrow-held", "escrow-released", "escrow-refunded", "escrow-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "escrow", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`escrow "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  let held: any = null;
  let holds = 0;
  let settles = 0;
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "escrow-held") { held = e; holds++; }
    if (e.event === "escrow-released" || e.event === "escrow-refunded") settles++;
  }
  let value: any;
  let event: string;
  if (op === "hold") {
    if (holds > 0) {
      return refuse(`escrow "${name}" trap ${trapId} already held ${held.amount} from ${held.by} to ${held.to} — a second hold refuses; nothing journaled`);
    }
    holds++;
    value = { name, op, status: "held", amount: arg.amount,
      by: arg.by, to: arg.to, holds, settles };
    event = "escrow-held";
  } else if (op === "release" || op === "refund") {
    if (held === null) {
      return refuse(`escrow "${name}" trap ${trapId} ${op} before hold — hold first; nothing journaled`);
    }
    if (settles > 0) {
      return refuse(`escrow "${name}" trap ${trapId} already settled — double-settle refuses; nothing journaled`);
    }
    settles++;
    value = { name, op, status: op === "release" ? "released" : "refunded",
      amount: held.amount, by: held.by, to: held.to, holds, settles };
    event = op === "release" ? "escrow-released" : "escrow-refunded";
  } else {
    value = { name, op, status: held === null ? "empty" : "status",
      amount: held?.amount ?? null, by: held?.by ?? null,
      to: held?.to ?? null, holds, settles };
    event = "escrow-status";
  }
  writeTrapResult(host, "escrow", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- auction
/** One auction trap (2026-12-23j slice 4)
 * — see agentts.ts auction(). Journal-derived per
 * name per run (auction-opened, auction-bid, auction-closed, auction-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveAuctionTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "AuctionRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`auction trap ${trapId} for run ${runId} carries a non-object spec — auction is {name?, op, item?, reserve?, bidder?, amount?}; nothing journaled`);
  }
  const allowed = ["name", "op", "item", "reserve", "bidder", "amount"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `auction trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a auction trap (they would journal); nothing journaled`
      : `auction trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`auction trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`auction trap ${trapId} name "${name}" is secret-named — name the auction, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["open", "bid", "close", "status"].includes(op)) {
    return refuse(`auction "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["open", "bid", "close", "status"]; nothing journaled`);
  }

  if (op === "open") {
    if (typeof arg.item !== "string" || arg.item.length < 1 || arg.item.length > 128) {
      return refuse(`auction "${name}" trap ${trapId} item must be a string of 1..128 chars; nothing journaled`);
    }
    if (arg.reserve !== undefined && (typeof arg.reserve !== "number" ||
        !Number.isFinite(arg.reserve) || arg.reserve < 0)) {
      return refuse(`auction "${name}" trap ${trapId} reserve must be a non-negative number; nothing journaled`);
    }
    if (arg.bidder !== undefined || arg.amount !== undefined) {
      return refuse(`auction "${name}" trap ${trapId} open carries bidder/amount — open takes item/reserve; nothing journaled`);
    }
  }
  if (op === "bid") {
    if (typeof arg.bidder !== "string" || arg.bidder.length > 64 ||
        !AGENT_NAME_RE.test(arg.bidder)) {
      return refuse(`auction "${name}" trap ${trapId} bidder must match ${AGENT_NAME_RE}; nothing journaled`);
    }
    if (typeof arg.amount !== "number" || !Number.isFinite(arg.amount) ||
        arg.amount <= 0) {
      return refuse(`auction "${name}" trap ${trapId} amount must be a positive number; nothing journaled`);
    }
    if (arg.item !== undefined || arg.reserve !== undefined) {
      return refuse(`auction "${name}" trap ${trapId} bid carries item/reserve — bid takes bidder/amount; nothing journaled`);
    }
  }
  if ((op === "close" || op === "status") &&
      (arg.item !== undefined || arg.reserve !== undefined ||
       arg.bidder !== undefined || arg.amount !== undefined)) {
    return refuse(`auction "${name}" trap ${trapId} ${op} carries item/reserve/bidder/amount — ${op} takes none; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["auction-opened", "auction-bid", "auction-closed", "auction-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "auction", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`auction "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  let opened: any = null;
  let closed: any = null;
  let highBid: number | null = null;
  let highBidder: string | null = null;
  let bids = 0;
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "auction-opened") opened = e;
    if (e.event === "auction-bid") {
      bids++; highBid = e.highBid; highBidder = e.highBidder;
    }
    if (e.event === "auction-closed") closed = e;
  }
  const base = () => ({ item: opened?.item ?? null,
    reserve: opened?.reserve ?? null, highBid, highBidder, bids,
    winner: closed?.winner ?? null });
  let value: any;
  let event: string;
  if (op === "open") {
    if (opened !== null) {
      return refuse(`auction "${name}" trap ${trapId} already opened for "${opened.item}" — re-open refuses; nothing journaled`);
    }
    opened = { item: arg.item, reserve: arg.reserve ?? 0 };
    value = { name, op, status: "opened", ...base() };
    event = "auction-opened";
  } else if (op === "bid") {
    if (opened === null) {
      return refuse(`auction "${name}" trap ${trapId} bid before open — open first; nothing journaled`);
    }
    if (closed !== null) {
      return refuse(`auction "${name}" trap ${trapId} bid after close — late bid refuses; nothing journaled`);
    }
    if (highBid !== null && arg.amount <= highBid) {
      return refuse(`auction "${name}" trap ${trapId} bid ${arg.amount} does not beat high bid ${highBid} by ${highBidder}; nothing journaled`);
    }
    bids++; highBid = arg.amount; highBidder = arg.bidder;
    value = { name, op, status: "leading", ...base() };
    event = "auction-bid";
  } else if (op === "close") {
    if (opened === null) {
      return refuse(`auction "${name}" trap ${trapId} close before open — open first; nothing journaled`);
    }
    if (closed !== null) {
      return refuse(`auction "${name}" trap ${trapId} already closed — double-close refuses; nothing journaled`);
    }
    const sold = highBid !== null && highBid >= opened.reserve;
    closed = { winner: sold ? highBidder : null };
    value = { name, op, status: sold ? "sold" : "no-sale", ...base() };
    event = "auction-closed";
  } else {
    value = { name, op,
      status: opened === null ? "empty" : closed !== null ? "closed" : "open",
      ...base() };
    event = "auction-status";
  }
  writeTrapResult(host, "auction", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- invite
/** One invite trap (2026-12-23j slice 5)
 * — see agentts.ts invite(). Journal-derived per
 * name per run (invite-issued, invite-redeemed, invite-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveInviteTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "InviteRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`invite trap ${trapId} for run ${runId} carries a non-object spec — invite is {name?, op, code?, by?, maxUses?}; nothing journaled`);
  }
  const allowed = ["name", "op", "code", "by", "maxUses"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `invite trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a invite trap (they would journal); nothing journaled`
      : `invite trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`invite trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`invite trap ${trapId} name "${name}" is secret-named — name the invite, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["issue", "redeem", "status"].includes(op)) {
    return refuse(`invite "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["issue", "redeem", "status"]; nothing journaled`);
  }

  if (op === "issue") {
    if (typeof arg.code !== "string" || arg.code.length < 1 || arg.code.length > 64) {
      return refuse(`invite "${name}" trap ${trapId} code must be a string of 1..64 chars; nothing journaled`);
    }
    if (arg.maxUses !== undefined && (!Number.isInteger(arg.maxUses) ||
        arg.maxUses < 1 || arg.maxUses > 100)) {
      return refuse(`invite "${name}" trap ${trapId} maxUses must be an integer in 1..100; nothing journaled`);
    }
    if (arg.by !== undefined) {
      return refuse(`invite "${name}" trap ${trapId} issue carries by — issue takes code/maxUses; nothing journaled`);
    }
  }
  if (op === "redeem") {
    if (typeof arg.code !== "string" || arg.code.length < 1) {
      return refuse(`invite "${name}" trap ${trapId} code must be a non-empty string; nothing journaled`);
    }
    if (typeof arg.by !== "string" || arg.by.length > 64 ||
        !AGENT_NAME_RE.test(arg.by)) {
      return refuse(`invite "${name}" trap ${trapId} by must match ${AGENT_NAME_RE}; nothing journaled`);
    }
    if (arg.maxUses !== undefined) {
      return refuse(`invite "${name}" trap ${trapId} redeem carries maxUses — redeem takes code/by; nothing journaled`);
    }
  }
  if (op === "status" && (arg.code !== undefined ||
      arg.by !== undefined || arg.maxUses !== undefined)) {
    return refuse(`invite "${name}" trap ${trapId} status carries code/by/maxUses — status takes none; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["invite-issued", "invite-redeemed", "invite-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "invite", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`invite "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  let issued: any = null;
  let uses = 0;
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "invite-issued") issued = e;
    if (e.event === "invite-redeemed") uses++;
  }
  let value: any;
  let event: string;
  if (op === "issue") {
    if (issued !== null) {
      return refuse(`invite "${name}" trap ${trapId} already issued — re-issue refuses; nothing journaled`);
    }
    const maxUses = arg.maxUses ?? 1;
    value = { name, op, status: "issued", code: arg.code, uses,
      maxUses, remaining: maxUses - uses, by: null };
    event = "invite-issued";
  } else if (op === "redeem") {
    if (issued === null) {
      return refuse(`invite "${name}" trap ${trapId} redeem before issue — issue first; nothing journaled`);
    }
    if (arg.code !== issued.code) {
      return refuse(`invite "${name}" trap ${trapId} wrong code — redemption refuses; nothing journaled`);
    }
    if (uses >= issued.maxUses) {
      return refuse(`invite "${name}" trap ${trapId} exhausted at ${uses}/${issued.maxUses} uses — redemption refuses; nothing journaled`);
    }
    uses++;
    value = { name, op, status: "redeemed", code: issued.code, uses,
      maxUses: issued.maxUses, remaining: issued.maxUses - uses,
      by: arg.by };
    event = "invite-redeemed";
  } else {
    value = { name, op, status: issued === null ? "empty" : "status",
      code: issued?.code ?? null, uses,
      maxUses: issued?.maxUses ?? null,
      remaining: issued === null ? null : issued.maxUses - uses,
      by: null };
    event = "invite-status";
  }
  writeTrapResult(host, "invite", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- streak
/** One streak trap (2026-12-23j slice 6)
 * — see agentts.ts streak(). Journal-derived per
 * name per run (streak-recorded, streak-status, streak-reset), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveStreakTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "StreakRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`streak trap ${trapId} for run ${runId} carries a non-object spec — streak is {name?, op, outcome?, threshold?}; nothing journaled`);
  }
  const allowed = ["name", "op", "outcome", "threshold"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `streak trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a streak trap (they would journal); nothing journaled`
      : `streak trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`streak trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`streak trap ${trapId} name "${name}" is secret-named — name the streak, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["record", "status", "reset"].includes(op)) {
    return refuse(`streak "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["record", "status", "reset"]; nothing journaled`);
  }

  if (op === "record") {
    if (!["success", "failure"].includes(arg.outcome)) {
      return refuse(`streak "${name}" trap ${trapId} outcome must be "success" or "failure"; nothing journaled`);
    }
    if (arg.threshold !== undefined && (!Number.isInteger(arg.threshold) ||
        arg.threshold < 1 || arg.threshold > 100)) {
      return refuse(`streak "${name}" trap ${trapId} threshold must be an integer in 1..100; nothing journaled`);
    }
  }
  if ((op === "status" || op === "reset") &&
      (arg.outcome !== undefined || arg.threshold !== undefined)) {
    return refuse(`streak "${name}" trap ${trapId} ${op} carries outcome/threshold — ${op} takes none; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["streak-recorded", "streak-status", "streak-reset"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "streak", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`streak "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  let current = 0;
  let best = 0;
  let total = 0;
  let successes = 0;
  let failures = 0;
  let threshold = 3;
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "streak-recorded") {
      total++;
      threshold = e.threshold ?? threshold;
      if (e.outcome === "failure") {
        failures++; current++; best = Math.max(best, current);
      } else { successes++; current = 0; }
    } else if (e.event === "streak-reset") current = 0;
  }
  let value: any;
  let event: string;
  if (op === "record") {
    threshold = arg.threshold ?? threshold;
    total++;
    if (arg.outcome === "failure") {
      failures++; current++; best = Math.max(best, current);
    } else { successes++; current = 0; }
    value = { name, op, status: "recorded", outcome: arg.outcome,
      currentFailures: current, bestFailures: best, total, successes,
      failures, threshold, alert: current >= threshold };
    event = "streak-recorded";
  } else if (op === "reset") {
    current = 0;
    value = { name, op, status: "reset", outcome: null,
      currentFailures: current, bestFailures: best, total, successes,
      failures, threshold, alert: false };
    event = "streak-reset";
  } else {
    value = { name, op, status: total === 0 ? "empty" : "status",
      outcome: null, currentFailures: current, bestFailures: best,
      total, successes, failures, threshold,
      alert: current >= threshold };
    event = "streak-status";
  }
  writeTrapResult(host, "streak", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- calibration
/** One calibration trap (2026-12-23j slice 7)
 * — see agentts.ts calibration(). Journal-derived per
 * name per run (calibration-recorded, calibration-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveCalibrationTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "CalibrationRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`calibration trap ${trapId} for run ${runId} carries a non-object spec — calibration is {name?, op, probability?, outcome?}; nothing journaled`);
  }
  const allowed = ["name", "op", "probability", "outcome"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `calibration trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a calibration trap (they would journal); nothing journaled`
      : `calibration trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`calibration trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`calibration trap ${trapId} name "${name}" is secret-named — name the calibration, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["record", "status"].includes(op)) {
    return refuse(`calibration "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["record", "status"]; nothing journaled`);
  }

  if (op === "record") {
    if (typeof arg.probability !== "number" ||
        !Number.isFinite(arg.probability) ||
        arg.probability < 0 || arg.probability > 1) {
      return refuse(`calibration "${name}" trap ${trapId} probability must be a number in 0..1; nothing journaled`);
    }
    if (typeof arg.outcome !== "boolean") {
      return refuse(`calibration "${name}" trap ${trapId} outcome must be a boolean; nothing journaled`);
    }
  }
  if (op === "status" && (arg.probability !== undefined ||
      arg.outcome !== undefined)) {
    return refuse(`calibration "${name}" trap ${trapId} status carries probability/outcome — status takes none; nothing journaled`);
  }
  const journal = host.journal(runId);
  const events = ["calibration-recorded", "calibration-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "calibration", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`calibration "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  const pairs: { probability: number; outcome: boolean }[] = [];
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "calibration-recorded") {
      pairs.push({ probability: e.probability, outcome: e.outcome });
    }
  }
  if (op === "record") {
    pairs.push({ probability: arg.probability, outcome: arg.outcome });
  }
  const n = pairs.length;
  const stats = n === 0
    ? { brier: null, accuracy: null, meanProbability: null, baseRate: null }
    : {
        brier: pairs.reduce((a, p) =>
          a + (p.probability - (p.outcome ? 1 : 0)) ** 2, 0) / n,
        accuracy: pairs.filter((p) =>
          (p.probability >= 0.5) === p.outcome).length / n,
        meanProbability: pairs.reduce((a, p) => a + p.probability, 0) / n,
        baseRate: pairs.filter((p) => p.outcome).length / n,
      };
  let value: any;
  let event: string;
  if (op === "record") {
    value = { name, op, status: "recorded",
      probability: arg.probability, outcome: arg.outcome,
      records: n, ...stats };
    event = "calibration-recorded";
  } else {
    value = { name, op, status: n === 0 ? "empty" : "status",
      probability: null, outcome: null, records: n, ...stats };
    event = "calibration-status";
  }
  writeTrapResult(host, "calibration", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- count-min-sketch
/** One count-min-sketch trap (2026-12-23k slice 1)
 * — see agentts.ts countMinSketch(). Journal-derived per
 * name per run (count-min-sketch-added, count-min-sketch-estimated, count-min-sketch-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveCountMinSketchTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "CountMinSketchRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`count-min-sketch trap ${trapId} for run ${runId} carries a non-object spec — countMinSketch is {name?, op, item?, count?}; nothing journaled`);
  }
  const allowed = ["name", "op", "item", "count"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `count-min-sketch trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a count-min-sketch trap (they would journal); nothing journaled`
      : `count-min-sketch trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`count-min-sketch trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`count-min-sketch trap ${trapId} name "${name}" is secret-named — name the count-min-sketch, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add", "estimate", "status"].includes(op)) {
    return refuse(`count-min-sketch "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of [\"add\", \"estimate\", \"status\"]; nothing journaled`);
  }
  const validItem = (v: any) => typeof v === "string" && v.length >= 1 &&
    v.length <= 64 && !isSecretStateKey(v);
  if ((op === "add" || op === "estimate") && !validItem(arg.item)) {
    return refuse(`count-min-sketch "${name}" trap ${trapId} item must be a non-empty non-secret string of at most 64 chars; nothing journaled`);
  }
  if (op === "add" && arg.count !== undefined &&
      (!Number.isInteger(arg.count) || arg.count < 1 || arg.count > 1000)) {
    return refuse(`count-min-sketch "${name}" trap ${trapId} count must be an integer in 1..1000; nothing journaled`);
  }
  if (op === "estimate" && arg.count !== undefined) {
    return refuse(`count-min-sketch "${name}" trap ${trapId} estimate carries count — estimate takes item only; nothing journaled`);
  }
  if (op === "status" && (arg.item !== undefined || arg.count !== undefined)) {
    return refuse(`count-min-sketch "${name}" trap ${trapId} status carries item/count — status takes none; nothing journaled`);
  }

  const journal = host.journal(runId);
  const events = ["count-min-sketch-added", "count-min-sketch-estimated", "count-min-sketch-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "count-min-sketch", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`count-min-sketch "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const width = 16;
  const depth = 4;
  const counters: number[][] =
    Array.from({ length: depth }, () => Array(width).fill(0));
  const exactCounts = new Map<string, number>();
  let total = 0;
  const slot = (item: string, row: number): number => {
    let h = (2166136261 ^ Math.imul(row, 0x9e3779b9)) >>> 0;
    for (let i = 0; i < item.length; i++) {
      h ^= item.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h % width;
  };
  const applyAdd = (item: string, count: number): void => {
    for (let row = 0; row < depth; row++) counters[row][slot(item, row)] += count;
    exactCounts.set(item, (exactCounts.get(item) ?? 0) + count);
    total += count;
  };
  for (const e of journal) {
    if (e.name === name && e.event === "count-min-sketch-added") {
      applyAdd(e.item, e.count);
    }
  }
  const snapshot = (item: string) => {
    const estimate = Math.min(
      ...counters.map((row, r) => row[slot(item, r)]));
    const exact = exactCounts.get(item) ?? 0;
    return { estimate, exact, overestimate: estimate - exact,
      errorBound: Math.ceil((Math.E / width) * total),
      total, distinct: exactCounts.size, width, depth };
  };
  let value: any;
  let event: string;
  if (op === "add") {
    const count = arg.count ?? 1;
    applyAdd(arg.item, count);
    value = { name, op, status: "added", item: arg.item, count,
      ...snapshot(arg.item) };
    event = "count-min-sketch-added";
  } else if (op === "estimate") {
    value = { name, op, status: "estimated", item: arg.item, count: null,
      ...snapshot(arg.item) };
    event = "count-min-sketch-estimated";
  } else {
    value = { name, op, status: total === 0 ? "empty" : "status",
      item: null, count: null, estimate: null, exact: null,
      overestimate: null,
      errorBound: Math.ceil((Math.E / width) * total),
      total, distinct: exactCounts.size, width, depth };
    event = "count-min-sketch-status";
  }

  writeTrapResult(host, "count-min-sketch", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- reservoir
/** One reservoir trap (2026-12-23k slice 2)
 * — see agentts.ts reservoir(). Journal-derived per
 * name per run (reservoir-added, reservoir-sampled, reservoir-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveReservoirTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "ReservoirRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`reservoir trap ${trapId} for run ${runId} carries a non-object spec — reservoir is {name?, op, item?, size?, seed?}; nothing journaled`);
  }
  const allowed = ["name", "op", "item", "size", "seed"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `reservoir trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a reservoir trap (they would journal); nothing journaled`
      : `reservoir trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`reservoir trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`reservoir trap ${trapId} name "${name}" is secret-named — name the reservoir, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add", "sample", "status"].includes(op)) {
    return refuse(`reservoir "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of [\"add\", \"sample\", \"status\"]; nothing journaled`);
  }
  const validItem = (v: any) => typeof v === "string" && v.length >= 1 &&
    v.length <= 64 && !isSecretStateKey(v);
  if (op === "add" && !validItem(arg.item)) {
    return refuse(`reservoir "${name}" trap ${trapId} item must be a non-empty non-secret string of at most 64 chars; nothing journaled`);
  }
  if (arg.size !== undefined &&
      (!Number.isInteger(arg.size) || arg.size < 1 || arg.size > 64)) {
    return refuse(`reservoir "${name}" trap ${trapId} size must be an integer in 1..64; nothing journaled`);
  }
  if (arg.seed !== undefined &&
      (!Number.isInteger(arg.seed) || arg.seed < 0 || arg.seed > 2147483647)) {
    return refuse(`reservoir "${name}" trap ${trapId} seed must be an integer in 0..2147483647; nothing journaled`);
  }
  if ((op === "sample" || op === "status") &&
      (arg.item !== undefined || arg.size !== undefined || arg.seed !== undefined)) {
    return refuse(`reservoir "${name}" trap ${trapId} ${op} carries item/size/seed — ${op} takes none; nothing journaled`);
  }

  const journal = host.journal(runId);
  const events = ["reservoir-added", "reservoir-sampled", "reservoir-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "reservoir", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`reservoir "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const items: string[] = [];
  let size: number | null = null;
  let seed: number | null = null;
  for (const e of journal) {
    if (e.name !== name || e.event !== "reservoir-added") continue;
    if (size === null) { size = e.size; seed = e.seed; }
    items.push(e.item);
  }
  if (op === "add") {
    if (size === null && (arg.size === undefined || arg.seed === undefined)) {
      return refuse(`reservoir "${name}" trap ${trapId} first add must carry size and seed — they fix the reservoir; nothing journaled`);
    }
    if (size !== null && arg.size !== undefined && arg.size !== size) {
      return refuse(`reservoir "${name}" trap ${trapId} size ${arg.size} drifts from the fixed size ${size} — size is fixed per name; nothing journaled`);
    }
    if (seed !== null && arg.seed !== undefined && arg.seed !== seed) {
      return refuse(`reservoir "${name}" trap ${trapId} seed ${arg.seed} drifts from the fixed seed ${seed} — seed is fixed per name; nothing journaled`);
    }
    if (size === null) { size = arg.size; seed = arg.seed; }
    items.push(arg.item);
  }
  const sample: string[] = [];
  let replacements = 0;
  if (size !== null && seed !== null) {
    let a = seed >>> 0;
    const rand = (): number => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    items.forEach((item, i) => {
      const seen = i + 1;
      if (seen <= size!) {
        sample.push(item);
      } else {
        const j = Math.floor(rand() * seen);
        if (j < size!) { sample[j] = item; replacements++; }
      }
    });
  }
  let value: any;
  let event: string;
  if (op === "add") {
    value = { name, op, status: "added", item: arg.item, size, seed,
      seen: items.length, sample, replacements };
    event = "reservoir-added";
  } else if (op === "sample") {
    value = { name, op, status: items.length === 0 ? "empty" : "sampled",
      item: null, size, seed, seen: items.length, sample, replacements };
    event = "reservoir-sampled";
  } else {
    value = { name, op, status: items.length === 0 ? "empty" : "status",
      item: null, size, seed, seen: items.length, sample, replacements };
    event = "reservoir-status";
  }

  writeTrapResult(host, "reservoir", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- gossip
/** One gossip trap (2026-12-23k slice 3)
 * — see agentts.ts gossip(). Journal-derived per
 * name per run (gossip-merged, gossip-duplicate, gossip-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveGossipTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "GossipRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`gossip trap ${trapId} for run ${runId} carries a non-object spec — gossip is {name?, op, peer?, version?, value?}; nothing journaled`);
  }
  const allowed = ["name", "op", "peer", "version", "value"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `gossip trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a gossip trap (they would journal); nothing journaled`
      : `gossip trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`gossip trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`gossip trap ${trapId} name "${name}" is secret-named — name the gossip, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["merge", "status"].includes(op)) {
    return refuse(`gossip "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of [\"merge\", \"status\"]; nothing journaled`);
  }
  const validPeer = (v: any) => typeof v === "string" && v.length <= 64 &&
    AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  if (op === "merge") {
    if (!validPeer(arg.peer)) {
      return refuse(`gossip "${name}" trap ${trapId} peer must be a valid non-secret peer name; nothing journaled`);
    }
    if (!Number.isInteger(arg.version) || arg.version < 1) {
      return refuse(`gossip "${name}" trap ${trapId} version must be a positive integer; nothing journaled`);
    }
    if (typeof arg.value !== "string" || arg.value.length < 1 || arg.value.length > 128) {
      return refuse(`gossip "${name}" trap ${trapId} value must be a non-empty string of at most 128 chars; nothing journaled`);
    }
  }
  if (op === "status" && (arg.peer !== undefined ||
      arg.version !== undefined || arg.value !== undefined)) {
    return refuse(`gossip "${name}" trap ${trapId} status carries peer/version/value — status takes none; nothing journaled`);
  }

  const journal = host.journal(runId);
  const events = ["gossip-merged", "gossip-duplicate", "gossip-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "gossip", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`gossip "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const state: Record<string, { version: number; value: string }> = {};
  let merges = 0;
  let duplicates = 0;
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "gossip-merged") {
      state[e.peer] = { version: e.version, value: e.value };
      merges++;
    } else if (e.event === "gossip-duplicate") {
      duplicates++;
    }
  }
  const snapshot = () => {
    const sorted: Record<string, { version: number; value: string }> = {};
    for (const k of Object.keys(state).sort()) sorted[k] = state[k];
    return { state: sorted, peers: Object.keys(state).length,
      totalVersion: Object.values(state).reduce((a, p) => a + p.version, 0),
      merges, duplicates };
  };
  let value: any;
  let event: string;
  if (op === "merge") {
    const current = state[arg.peer];
    if (current && arg.version < current.version) {
      return refuse(`gossip "${name}" trap ${trapId} peer "${arg.peer}" version ${arg.version} is stale — current version is ${current.version}, version wins; nothing journaled`);
    }
    if (current && arg.version === current.version && arg.value !== current.value) {
      return refuse(`gossip "${name}" trap ${trapId} peer "${arg.peer}" version ${arg.version} conflicts with the merged value "${current.value}" — equal version, different value; nothing journaled`);
    }
    if (current && arg.version === current.version) {
      duplicates++;
      value = { name, op, status: "duplicate", peer: arg.peer,
        version: arg.version, value: arg.value, ...snapshot() };
      event = "gossip-duplicate";
    } else {
      state[arg.peer] = { version: arg.version, value: arg.value };
      merges++;
      value = { name, op, status: "merged", peer: arg.peer,
        version: arg.version, value: arg.value, ...snapshot() };
      event = "gossip-merged";
    }
  } else {
    value = { name, op,
      status: Object.keys(state).length === 0 ? "empty" : "status",
      peer: null, version: null, value: null, ...snapshot() };
    event = "gossip-status";
  }

  writeTrapResult(host, "gossip", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- anti-entropy
/** One anti-entropy trap (2026-12-23k slice 4)
 * — see agentts.ts antiEntropy(). Journal-derived per
 * name per run (anti-entropy-recorded, anti-entropy-compared, anti-entropy-repaired, anti-entropy-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveAntiEntropyTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "AntiEntropyRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`anti-entropy trap ${trapId} for run ${runId} carries a non-object spec — antiEntropy is {name?, op, key?, version?, peer?}; nothing journaled`);
  }
  const allowed = ["name", "op", "key", "version", "peer"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `anti-entropy trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a anti-entropy trap (they would journal); nothing journaled`
      : `anti-entropy trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`anti-entropy trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`anti-entropy trap ${trapId} name "${name}" is secret-named — name the anti-entropy, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["record", "compare", "repair", "status"].includes(op)) {
    return refuse(`anti-entropy "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of [\"record\", \"compare\", \"repair\", \"status\"]; nothing journaled`);
  }
  const validKey = (v: any) => typeof v === "string" && v.length <= 64 &&
    AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validPeer = (v: any) => v && typeof v === "object" &&
    !Array.isArray(v) && Object.keys(v).length <= 64 &&
    Object.entries(v).every(([k, val]) => validKey(k) &&
      Number.isInteger(val) && (val as number) >= 1);
  if (op === "record") {
    if (!validKey(arg.key)) {
      return refuse(`anti-entropy "${name}" trap ${trapId} key must be a valid non-secret key name; nothing journaled`);
    }
    if (!Number.isInteger(arg.version) || arg.version < 1) {
      return refuse(`anti-entropy "${name}" trap ${trapId} version must be a positive integer; nothing journaled`);
    }
    if (arg.peer !== undefined) {
      return refuse(`anti-entropy "${name}" trap ${trapId} record carries peer — record takes key/version only; nothing journaled`);
    }
  }
  if (op === "compare" || op === "repair") {
    if (!validPeer(arg.peer)) {
      return refuse(`anti-entropy "${name}" trap ${trapId} peer must map valid non-secret keys to positive integer versions; nothing journaled`);
    }
    if (arg.key !== undefined || arg.version !== undefined) {
      return refuse(`anti-entropy "${name}" trap ${trapId} ${op} carries key/version — ${op} takes peer only; nothing journaled`);
    }
  }
  if (op === "status" && (arg.key !== undefined ||
      arg.version !== undefined || arg.peer !== undefined)) {
    return refuse(`anti-entropy "${name}" trap ${trapId} status carries key/version/peer — status takes none; nothing journaled`);
  }

  const journal = host.journal(runId);
  const events = ["anti-entropy-recorded", "anti-entropy-compared", "anti-entropy-repaired", "anti-entropy-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "anti-entropy", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`anti-entropy "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const local: Record<string, number> = {};
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "anti-entropy-recorded") local[e.key] = e.version;
    else if (e.event === "anti-entropy-repaired") {
      for (const [k, v] of Object.entries(e.entriesAfter ?? {}) as [string, number][]) {
        local[k] = v;
      }
    }
  }
  const digestOf = (entries: Record<string, number>): string => {
    const text = Object.keys(entries).sort()
      .map((k) => `${k}=${entries[k]}`).join(",");
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
  };
  const divergence = (peer: Record<string, number>) => {
    const pull = Object.keys(peer).sort()
      .filter((k) => (local[k] ?? 0) < peer[k]);
    const push = Object.keys(local).sort()
      .filter((k) => local[k] > (peer[k] ?? 0));
    return { pull, push, divergent: pull.length + push.length };
  };
  let value: any;
  let event: string;
  if (op === "record") {
    if ((local[arg.key] ?? 0) > arg.version) {
      return refuse(`anti-entropy "${name}" trap ${trapId} key "${arg.key}" version ${arg.version} regresses below the recorded version ${local[arg.key]} — versions never regress; nothing journaled`);
    }
    local[arg.key] = arg.version;
    value = { name, op, status: "recorded", key: arg.key,
      version: arg.version, entries: Object.keys(local).length,
      digest: digestOf(local), peerDigest: null, pull: [], push: [],
      divergent: null, repaired: 0 };
    event = "anti-entropy-recorded";
  } else if (op === "compare") {
    const d = divergence(arg.peer);
    value = { name, op, status: "compared", key: null, version: null,
      entries: Object.keys(local).length, digest: digestOf(local),
      peerDigest: digestOf(arg.peer), ...d, repaired: 0 };
    event = "anti-entropy-compared";
  } else if (op === "repair") {
    const before = divergence(arg.peer);
    for (const k of before.pull) local[k] = arg.peer[k];
    const after = divergence(arg.peer);
    value = { name, op, status: "repaired", key: null, version: null,
      entries: Object.keys(local).length, digest: digestOf(local),
      peerDigest: digestOf(arg.peer), ...after,
      repaired: before.pull.length, entriesAfter: { ...local } };
    event = "anti-entropy-repaired";
  } else {
    value = { name, op,
      status: Object.keys(local).length === 0 ? "empty" : "status",
      key: null, version: null, entries: Object.keys(local).length,
      digest: digestOf(local), peerDigest: null, pull: [], push: [],
      divergent: null, repaired: 0 };
    event = "anti-entropy-status";
  }

  writeTrapResult(host, "anti-entropy", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- two-phase-commit
/** One two-phase-commit trap (2026-12-23k slice 5)
 * — see agentts.ts twoPhaseCommit(). Journal-derived per
 * name per run (two-phase-commit-prepared, two-phase-commit-committed, two-phase-commit-aborted, two-phase-commit-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveTwoPhaseCommitTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "TwoPhaseCommitRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`two-phase-commit trap ${trapId} for run ${runId} carries a non-object spec — twoPhaseCommit is {name?, op, participant?, vote?}; nothing journaled`);
  }
  const allowed = ["name", "op", "participant", "vote"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `two-phase-commit trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a two-phase-commit trap (they would journal); nothing journaled`
      : `two-phase-commit trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`two-phase-commit trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`two-phase-commit trap ${trapId} name "${name}" is secret-named — name the two-phase-commit, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["prepare", "commit", "abort", "status"].includes(op)) {
    return refuse(`two-phase-commit "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of [\"prepare\", \"commit\", \"abort\", \"status\"]; nothing journaled`);
  }
  const validParticipant = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  if (op === "prepare") {
    if (!validParticipant(arg.participant)) {
      return refuse(`two-phase-commit "${name}" trap ${trapId} participant must be a valid non-secret participant name; nothing journaled`);
    }
    if (!["yes", "no"].includes(arg.vote)) {
      return refuse(`two-phase-commit "${name}" trap ${trapId} vote must be "yes" or "no"; nothing journaled`);
    }
  }
  if (op !== "prepare" && (arg.participant !== undefined || arg.vote !== undefined)) {
    return refuse(`two-phase-commit "${name}" trap ${trapId} ${op} carries participant/vote — ${op} takes none; nothing journaled`);
  }

  const journal = host.journal(runId);
  const events = ["two-phase-commit-prepared", "two-phase-commit-committed", "two-phase-commit-aborted", "two-phase-commit-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "two-phase-commit", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`two-phase-commit "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const votes = new Map<string, string>();
  let decision: string | null = null;
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "two-phase-commit-prepared") votes.set(e.participant, e.vote);
    else if (e.event === "two-phase-commit-committed") decision = "commit";
    else if (e.event === "two-phase-commit-aborted") decision = "abort";
  }
  const snapshot = () => ({
    participants: votes.size,
    yesVotes: [...votes.values()].filter((v) => v === "yes").length,
    noVotes: [...votes.values()].filter((v) => v === "no").length,
    decision,
  });
  let value: any;
  let event: string;
  if (op === "prepare") {
    if (decision !== null) {
      return refuse(`two-phase-commit "${name}" trap ${trapId} prepare after the ${decision} decision — the decision is exactly once and final; nothing journaled`);
    }
    if (votes.has(arg.participant)) {
      return refuse(`two-phase-commit "${name}" trap ${trapId} participant "${arg.participant}" already prepared with vote "${votes.get(arg.participant)}" — each participant prepares exactly once; nothing journaled`);
    }
    votes.set(arg.participant, arg.vote);
    value = { name, op, status: "prepared", participant: arg.participant,
      vote: arg.vote, ...snapshot() };
    event = "two-phase-commit-prepared";
  } else if (op === "commit") {
    if (decision !== null) {
      return refuse(`two-phase-commit "${name}" trap ${trapId} commit after the ${decision} decision — the decision is exactly once; nothing journaled`);
    }
    if (votes.size === 0) {
      return refuse(`two-phase-commit "${name}" trap ${trapId} commit with no prepared participants — prepare first; nothing journaled`);
    }
    const no = [...votes.entries()].filter(([, v]) => v === "no")
      .map(([p]) => p);
    if (no.length > 0) {
      return refuse(`two-phase-commit "${name}" trap ${trapId} commit is a mixed decision — participant(s) ${no.join(", ")} voted no; abort instead; nothing journaled`);
    }
    decision = "commit";
    value = { name, op, status: "committed", participant: null,
      vote: null, ...snapshot() };
    event = "two-phase-commit-committed";
  } else if (op === "abort") {
    if (decision !== null) {
      return refuse(`two-phase-commit "${name}" trap ${trapId} abort after the ${decision} decision — the decision is exactly once; nothing journaled`);
    }
    decision = "abort";
    value = { name, op, status: "aborted", participant: null,
      vote: null, ...snapshot() };
    event = "two-phase-commit-aborted";
  } else {
    value = { name, op,
      status: votes.size === 0 && decision === null ? "empty" : "status",
      participant: null, vote: null, ...snapshot() };
    event = "two-phase-commit-status";
  }

  writeTrapResult(host, "two-phase-commit", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- log-replication
/** One log-replication trap (2026-12-23k slice 6)
 * — see agentts.ts logReplication(). Journal-derived per
 * name per run (log-replication-appended, log-replication-replicated, log-replication-committed, log-replication-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveLogReplicationTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "LogReplicationRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`log-replication trap ${trapId} for run ${runId} carries a non-object spec — logReplication is {name?, op, entry?, follower?, index?}; nothing journaled`);
  }
  const allowed = ["name", "op", "entry", "follower", "index"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `log-replication trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a log-replication trap (they would journal); nothing journaled`
      : `log-replication trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`log-replication trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`log-replication trap ${trapId} name "${name}" is secret-named — name the log-replication, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["append", "replicate", "commit", "status"].includes(op)) {
    return refuse(`log-replication "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of [\"append\", \"replicate\", \"commit\", \"status\"]; nothing journaled`);
  }
  const validFollower = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  if (op === "append") {
    if (typeof arg.entry !== "string" || arg.entry.length < 1 || arg.entry.length > 128) {
      return refuse(`log-replication "${name}" trap ${trapId} entry must be a non-empty string of at most 128 chars; nothing journaled`);
    }
    if (arg.follower !== undefined || arg.index !== undefined) {
      return refuse(`log-replication "${name}" trap ${trapId} append carries follower/index — append takes entry only; nothing journaled`);
    }
  }
  if (op === "replicate") {
    if (!validFollower(arg.follower)) {
      return refuse(`log-replication "${name}" trap ${trapId} follower must be a valid non-secret follower name; nothing journaled`);
    }
    if (!Number.isInteger(arg.index) || arg.index < 1) {
      return refuse(`log-replication "${name}" trap ${trapId} index must be a positive integer; nothing journaled`);
    }
    if (arg.entry !== undefined) {
      return refuse(`log-replication "${name}" trap ${trapId} replicate carries entry — replicate takes follower/index only; nothing journaled`);
    }
  }
  if (op === "commit") {
    if (!Number.isInteger(arg.index) || arg.index < 1) {
      return refuse(`log-replication "${name}" trap ${trapId} index must be a positive integer; nothing journaled`);
    }
    if (arg.entry !== undefined || arg.follower !== undefined) {
      return refuse(`log-replication "${name}" trap ${trapId} commit carries entry/follower — commit takes index only; nothing journaled`);
    }
  }
  if (op === "status" && (arg.entry !== undefined ||
      arg.follower !== undefined || arg.index !== undefined)) {
    return refuse(`log-replication "${name}" trap ${trapId} status carries entry/follower/index — status takes none; nothing journaled`);
  }

  const journal = host.journal(runId);
  const events = ["log-replication-appended", "log-replication-replicated", "log-replication-committed", "log-replication-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "log-replication", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`log-replication "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  let entries = 0;
  let commitIndex = 0;
  const followers: Record<string, number> = {};
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "log-replication-appended") entries = e.entries;
    else if (e.event === "log-replication-replicated") {
      followers[e.follower] = e.index;
    } else if (e.event === "log-replication-committed") {
      commitIndex = e.commitIndex;
    }
  }
  const snapshot = () => {
    const sorted: Record<string, number> = {};
    for (const k of Object.keys(followers).sort()) sorted[k] = followers[k];
    return { entries, commitIndex, followers: sorted,
      lag: entries - commitIndex };
  };
  let value: any;
  let event: string;
  if (op === "append") {
    entries++;
    value = { name, op, status: "appended", entry: arg.entry,
      follower: null, index: entries, ...snapshot() };
    event = "log-replication-appended";
  } else if (op === "replicate") {
    if (arg.index > entries) {
      return refuse(`log-replication "${name}" trap ${trapId} follower "${arg.follower}" index ${arg.index} is beyond the log — the log has ${entries} entries; nothing journaled`);
    }
    const next = (followers[arg.follower] ?? 0) + 1;
    if (arg.index !== next) {
      return refuse(`log-replication "${name}" trap ${trapId} follower "${arg.follower}" index ${arg.index} leaves a gap — its next index is ${next}; nothing journaled`);
    }
    followers[arg.follower] = arg.index;
    value = { name, op, status: "replicated", entry: null,
      follower: arg.follower, index: arg.index, ...snapshot() };
    event = "log-replication-replicated";
  } else if (op === "commit") {
    if (arg.index <= commitIndex) {
      return refuse(`log-replication "${name}" trap ${trapId} commit index ${arg.index} does not advance past the commit index ${commitIndex} — commit never regresses; nothing journaled`);
    }
    if (!Object.values(followers).some((i) => i >= arg.index)) {
      return refuse(`log-replication "${name}" trap ${trapId} commit index ${arg.index} is unreplicated — no follower has reached it; nothing journaled`);
    }
    commitIndex = arg.index;
    value = { name, op, status: "committed", entry: null,
      follower: null, index: arg.index, ...snapshot() };
    event = "log-replication-committed";
  } else {
    value = { name, op, status: entries === 0 ? "empty" : "status",
      entry: null, follower: null, index: null, ...snapshot() };
    event = "log-replication-status";
  }

  writeTrapResult(host, "log-replication", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- crdt-counter
/** One crdt-counter trap (2026-12-23k slice 7)
 * — see agentts.ts crdtCounter(). Journal-derived per
 * name per run (crdt-counter-incremented, crdt-counter-merged, crdt-counter-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveCrdtCounterTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "CrdtCounterRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`crdt-counter trap ${trapId} for run ${runId} carries a non-object spec — crdtCounter is {name?, op, replica?, amount?, counts?}; nothing journaled`);
  }
  const allowed = ["name", "op", "replica", "amount", "counts"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `crdt-counter trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a crdt-counter trap (they would journal); nothing journaled`
      : `crdt-counter trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`crdt-counter trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`crdt-counter trap ${trapId} name "${name}" is secret-named — name the crdt-counter, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["increment", "merge", "status"].includes(op)) {
    return refuse(`crdt-counter "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of [\"increment\", \"merge\", \"status\"]; nothing journaled`);
  }
  const validReplica = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validCounts = (v: any) => v && typeof v === "object" &&
    !Array.isArray(v) && Object.keys(v).length >= 1 &&
    Object.keys(v).length <= 64 &&
    Object.entries(v).every(([k, val]) => validReplica(k) &&
      Number.isInteger(val) && (val as number) >= 0);
  if (op === "increment") {
    if (!validReplica(arg.replica)) {
      return refuse(`crdt-counter "${name}" trap ${trapId} replica must be a valid non-secret replica name; nothing journaled`);
    }
    if (arg.amount !== undefined &&
        (!Number.isInteger(arg.amount) || arg.amount < 1 || arg.amount > 1000000)) {
      return refuse(`crdt-counter "${name}" trap ${trapId} amount must be an integer in 1..1000000; nothing journaled`);
    }
    if (arg.counts !== undefined) {
      return refuse(`crdt-counter "${name}" trap ${trapId} increment carries counts — increment takes replica/amount only; nothing journaled`);
    }
  }
  if (op === "merge") {
    if (!validCounts(arg.counts)) {
      return refuse(`crdt-counter "${name}" trap ${trapId} counts must map valid non-secret replica names to non-negative integers; nothing journaled`);
    }
    if (arg.replica !== undefined || arg.amount !== undefined) {
      return refuse(`crdt-counter "${name}" trap ${trapId} merge carries replica/amount — merge takes counts only; nothing journaled`);
    }
  }
  if (op === "status" && (arg.replica !== undefined ||
      arg.amount !== undefined || arg.counts !== undefined)) {
    return refuse(`crdt-counter "${name}" trap ${trapId} status carries replica/amount/counts — status takes none; nothing journaled`);
  }

  const journal = host.journal(runId);
  const events = ["crdt-counter-incremented", "crdt-counter-merged", "crdt-counter-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "crdt-counter", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`crdt-counter "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const counts: Record<string, number> = {};
  for (const e of journal) {
    if (e.name !== name) continue;
    if (e.event === "crdt-counter-incremented" ||
        e.event === "crdt-counter-merged") {
      for (const [k, v] of Object.entries(e.counts ?? {}) as [string, number][]) {
        counts[k] = Math.max(counts[k] ?? 0, v);
      }
    }
  }
  const snapshot = (changed: number) => {
    const sorted: Record<string, number> = {};
    for (const k of Object.keys(counts).sort()) sorted[k] = counts[k];
    return { counts: sorted,
      total: Object.values(counts).reduce((a, v) => a + v, 0),
      replicas: Object.keys(counts).length, changed };
  };
  let value: any;
  let event: string;
  if (op === "increment") {
    const amount = arg.amount ?? 1;
    counts[arg.replica] = (counts[arg.replica] ?? 0) + amount;
    value = { name, op, status: "incremented", replica: arg.replica,
      amount, ...snapshot(1) };
    event = "crdt-counter-incremented";
  } else if (op === "merge") {
    for (const [k, v] of Object.entries(arg.counts) as [string, number][]) {
      if (v < (counts[k] ?? 0)) {
        return refuse(`crdt-counter "${name}" trap ${trapId} counts["${k}"] ${v} is a regression below the known count ${counts[k]} — replica counts never regress; nothing journaled`);
      }
    }
    let changed = 0;
    for (const [k, v] of Object.entries(arg.counts) as [string, number][]) {
      if (v > (counts[k] ?? 0)) { counts[k] = v; changed++; }
    }
    value = { name, op, status: "merged", replica: null, amount: null,
      ...snapshot(changed) };
    event = "crdt-counter-merged";
  } else {
    value = { name, op,
      status: Object.keys(counts).length === 0 ? "empty" : "status",
      replica: null, amount: null, ...snapshot(0) };
    event = "crdt-counter-status";
  }

  writeTrapResult(host, "crdt-counter", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- bulkhead
/** One bulkhead trap (2026-12-23l slice 1)
 * — see agentts.ts bulkhead(). Journal-derived per
 * name per run (bulkhead-opened, bulkhead-acquired, bulkhead-released, bulkhead-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveBulkheadTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "BulkheadRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`bulkhead trap ${trapId} for run ${runId} carries a non-object spec — bulkhead is {name?, pool?, capacity?}; nothing journaled`);
  }
  const allowed = ["name", "op", "pool", "capacity"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `bulkhead trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a bulkhead trap (they would journal); nothing journaled`
      : `bulkhead trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`bulkhead trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`bulkhead trap ${trapId} name "${name}" is secret-named — name the bulkhead, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["open", "acquire", "release", "status"].includes(op)) {
    return refuse(`bulkhead "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["open", "acquire", "release", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);

  if (op === "open") {
    if (!validName(arg.pool)) return refuse(`bulkhead "${name}" trap ${trapId} pool must be a valid non-secret pool name; nothing journaled`);
    if (!Number.isInteger(arg.capacity) || arg.capacity < 1 || arg.capacity > 1000000) return refuse(`bulkhead "${name}" trap ${trapId} capacity must be an integer in 1..1000000; nothing journaled`);
  }
  if (op === "acquire" || op === "release") {
    if (!validName(arg.pool)) return refuse(`bulkhead "${name}" trap ${trapId} pool must be a valid non-secret pool name; nothing journaled`);
    if (arg.capacity !== undefined) return refuse(`bulkhead "${name}" trap ${trapId} ${op} carries capacity — ${op} takes pool only; nothing journaled`);
  }
  if (op === "status" && arg.capacity !== undefined) return refuse(`bulkhead "${name}" trap ${trapId} status carries capacity — status takes pool at most; nothing journaled`);
  if (op === "status" && arg.pool !== undefined && !validName(arg.pool)) return refuse(`bulkhead "${name}" trap ${trapId} pool must be a valid non-secret pool name; nothing journaled`);
  const journal = host.journal(runId);
  const events = ["bulkhead-opened", "bulkhead-acquired", "bulkhead-released", "bulkhead-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "bulkhead", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`bulkhead "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  const pools = new Map<string, { used: number; cap: number }>();
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  for (const it of (last?.items ?? []) as string[]) {
    const m = /^(.+)=(\d+)\/(\d+)$/.exec(it);
    if (m) pools.set(m[1], { used: Number(m[2]), cap: Number(m[3]) });
  }
  const items = () => [...pools.keys()].sort().map((p) => `${p}=${pools.get(p)!.used}/${pools.get(p)!.cap}`);
  const total = () => [...pools.values()].reduce((a, p) => a + p.used, 0);
  let value: any; let event: string;
  if (op === "open") {
    if (pools.has(arg.pool)) return refuse(`bulkhead "${name}" trap ${trapId} pool "${arg.pool}" is already open — pools open exactly once; nothing journaled`);
    pools.set(arg.pool, { used: 0, cap: arg.capacity });
    value = { name, op, status: "opened", key: arg.pool, value: arg.capacity, items: items(), total: total(), count: pools.size, changed: 1 };
    event = "bulkhead-opened";
  } else if (op === "acquire" || op === "release") {
    const p = pools.get(arg.pool);
    if (!p) return refuse(`bulkhead "${name}" trap ${trapId} pool "${arg.pool}" is not open — open it before ${op}; nothing journaled`);
    if (op === "acquire" && p.used >= p.cap) return refuse(`bulkhead "${name}" trap ${trapId} pool "${arg.pool}" is full (${p.used}/${p.cap}) — bulkhead isolation refuses overflow, other pools unaffected; nothing journaled`);
    if (op === "release" && p.used <= 0) return refuse(`bulkhead "${name}" trap ${trapId} pool "${arg.pool}" is empty (0/${p.cap}) — nothing to release; nothing journaled`);
    p.used += op === "acquire" ? 1 : -1;
    value = { name, op, status: op === "acquire" ? "acquired" : "released", key: arg.pool, value: p.used, items: items(), total: total(), count: pools.size, changed: 1 };
    event = op === "acquire" ? "bulkhead-acquired" : "bulkhead-released";
  } else {
    const p = arg.pool !== undefined ? pools.get(arg.pool) : undefined;
    if (arg.pool !== undefined && !p) return refuse(`bulkhead "${name}" trap ${trapId} pool "${arg.pool}" is not open — nothing to report; nothing journaled`);
    value = { name, op, status: pools.size === 0 ? "empty" : "status", key: arg.pool ?? null, value: p ? p.used : null, items: items(), total: total(), count: pools.size, changed: 0 };
    event = "bulkhead-status";
  }
  writeTrapResult(host, "bulkhead", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- token-bucket
/** One token-bucket trap (2026-12-23l slice 2)
 * — see agentts.ts tokenBucket(). Journal-derived per
 * name per run (token-bucket-opened, token-bucket-consumed, token-bucket-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveTokenBucketTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "TokenBucketRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`token-bucket trap ${trapId} for run ${runId} carries a non-object spec — tokenBucket is {name?, capacity?, rate?, tokens?, ticks?}; nothing journaled`);
  }
  const allowed = ["name", "op", "capacity", "rate", "tokens", "ticks"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `token-bucket trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a token-bucket trap (they would journal); nothing journaled`
      : `token-bucket trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`token-bucket trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`token-bucket trap ${trapId} name "${name}" is secret-named — name the token-bucket, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["open", "consume", "status"].includes(op)) {
    return refuse(`token-bucket "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["open", "consume", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);

  const intIn = (v: any, lo: number, hi: number) => Number.isInteger(v) && v >= lo && v <= hi;
  if (op === "open") {
    if (!intIn(arg.capacity, 1, 1000000)) return refuse(`token-bucket "${name}" trap ${trapId} capacity must be an integer in 1..1000000; nothing journaled`);
    if (!intIn(arg.rate, 0, 1000000)) return refuse(`token-bucket "${name}" trap ${trapId} rate must be an integer in 0..1000000; nothing journaled`);
    if (arg.tokens !== undefined || arg.ticks !== undefined) return refuse(`token-bucket "${name}" trap ${trapId} open carries tokens/ticks — open takes capacity/rate only; nothing journaled`);
  }
  if (op === "consume") {
    if (!intIn(arg.tokens, 1, 1000000)) return refuse(`token-bucket "${name}" trap ${trapId} tokens must be an integer in 1..1000000; nothing journaled`);
    if (arg.ticks !== undefined && !intIn(arg.ticks, 0, 1000000)) return refuse(`token-bucket "${name}" trap ${trapId} ticks must be an integer in 0..1000000; nothing journaled`);
    if (arg.capacity !== undefined || arg.rate !== undefined) return refuse(`token-bucket "${name}" trap ${trapId} consume carries capacity/rate — consume takes tokens/ticks only; nothing journaled`);
  }
  if (op === "status" && (arg.capacity !== undefined || arg.rate !== undefined || arg.tokens !== undefined || arg.ticks !== undefined)) return refuse(`token-bucket "${name}" trap ${trapId} status carries capacity/rate/tokens/ticks — status takes none; nothing journaled`);
  const journal = host.journal(runId);
  const events = ["token-bucket-opened", "token-bucket-consumed", "token-bucket-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "token-bucket", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`token-bucket "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let capacity = 0; let rate = 0; let balance = 0; let consumed = 0;
  if (last) {
    for (const it of (last.items ?? []) as string[]) {
      const m = /^(capacity|rate)=(\d+)$/.exec(it);
      if (m && m[1] === "capacity") capacity = Number(m[2]);
      if (m && m[1] === "rate") rate = Number(m[2]);
    }
    balance = last.total ?? 0; consumed = last.count ?? 0;
  }
  const items = () => capacity ? [`capacity=${capacity}`, `rate=${rate}`] : [];
  let value: any; let event: string;
  if (op === "open") {
    if (last) return refuse(`token-bucket "${name}" trap ${trapId} is already open (capacity=${capacity} rate=${rate}) — buckets open exactly once; nothing journaled`);
    capacity = arg.capacity; rate = arg.rate; balance = capacity;
    value = { name, op, status: "opened", key: null, value: capacity, items: items(), total: balance, count: 0, changed: 1 };
    event = "token-bucket-opened";
  } else if (op === "consume") {
    if (!last) return refuse(`token-bucket "${name}" trap ${trapId} consume before open — open the bucket first; nothing journaled`);
    const ticks = arg.ticks ?? 0;
    const available = Math.min(capacity, balance + rate * ticks);
    if (arg.tokens > available) return refuse(`token-bucket "${name}" trap ${trapId} consume ${arg.tokens} exceeds the refilled balance ${available} (balance=${balance} rate=${rate} ticks=${ticks} capacity=${capacity}) — over-consume refused; nothing journaled`);
    balance = available - arg.tokens; consumed += arg.tokens;
    value = { name, op, status: "consumed", key: null, value: arg.tokens, items: items(), total: balance, count: consumed, changed: 1 };
    event = "token-bucket-consumed";
  } else {
    value = { name, op, status: last ? "status" : "empty", key: null, value: null, items: items(), total: balance, count: consumed, changed: 0 };
    event = "token-bucket-status";
  }
  writeTrapResult(host, "token-bucket", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- consistent-hash
/** One consistent-hash trap (2026-12-23l slice 3)
 * — see agentts.ts consistentHash(). Journal-derived per
 * name per run (consistent-hash-added, consistent-hash-removed, consistent-hash-looked-up, consistent-hash-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveConsistentHashTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "ConsistentHashRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`consistent-hash trap ${trapId} for run ${runId} carries a non-object spec — consistentHash is {name?, node?, key?, weight?}; nothing journaled`);
  }
  const allowed = ["name", "op", "node", "key", "weight"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `consistent-hash trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a consistent-hash trap (they would journal); nothing journaled`
      : `consistent-hash trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`consistent-hash trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`consistent-hash trap ${trapId} name "${name}" is secret-named — name the consistent-hash, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add", "remove", "lookup", "status"].includes(op)) {
    return refuse(`consistent-hash "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add", "remove", "lookup", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);

  if (op === "add") {
    if (!validName(arg.node)) return refuse(`consistent-hash "${name}" trap ${trapId} node must be a valid non-secret node name; nothing journaled`);
    if (arg.weight !== undefined && (!Number.isInteger(arg.weight) || arg.weight < 1 || arg.weight > 64)) return refuse(`consistent-hash "${name}" trap ${trapId} weight must be an integer in 1..64; nothing journaled`);
    if (arg.key !== undefined) return refuse(`consistent-hash "${name}" trap ${trapId} add carries key — add takes node/weight only; nothing journaled`);
  }
  if (op === "remove") {
    if (!validName(arg.node)) return refuse(`consistent-hash "${name}" trap ${trapId} node must be a valid non-secret node name; nothing journaled`);
    if (arg.key !== undefined || arg.weight !== undefined) return refuse(`consistent-hash "${name}" trap ${trapId} remove carries key/weight — remove takes node only; nothing journaled`);
  }
  if (op === "lookup") {
    if (!validName(arg.key)) return refuse(`consistent-hash "${name}" trap ${trapId} key must be a valid non-secret key name; nothing journaled`);
    if (arg.node !== undefined || arg.weight !== undefined) return refuse(`consistent-hash "${name}" trap ${trapId} lookup carries node/weight — lookup takes key only; nothing journaled`);
  }
  if (op === "status" && (arg.node !== undefined || arg.key !== undefined || arg.weight !== undefined)) return refuse(`consistent-hash "${name}" trap ${trapId} status carries node/key/weight — status takes none; nothing journaled`);
  const journal = host.journal(runId);
  const events = ["consistent-hash-added", "consistent-hash-removed", "consistent-hash-looked-up", "consistent-hash-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "consistent-hash", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`consistent-hash "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  const nodes = new Map<string, number>();
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  for (const it of (last?.items ?? []) as string[]) {
    const m = /^(.+)=(\d+)$/.exec(it);
    if (m) nodes.set(m[1], Number(m[2]));
  }
  const items = () => [...nodes.keys()].sort().map((n) => `${n}=${nodes.get(n)}`);
  const points = () => [...nodes.values()].reduce((a, w) => a + w, 0);
  const pos = (s: string): number => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    h ^= h >>> 16; h = Math.imul(h, 2246822519); h ^= h >>> 13;
    return (h >>> 0) % 1000;
  };
  let value: any; let event: string;
  if (op === "add") {
    if (nodes.has(arg.node)) return refuse(`consistent-hash "${name}" trap ${trapId} node "${arg.node}" is already on the ring — nodes add exactly once; nothing journaled`);
    const weight = arg.weight ?? 1;
    nodes.set(arg.node, weight);
    value = { name, op, status: "added", key: arg.node, value: weight, items: items(), total: points(), count: nodes.size, changed: 1 };
    event = "consistent-hash-added";
  } else if (op === "remove") {
    const weight = nodes.get(arg.node);
    if (weight === undefined) return refuse(`consistent-hash "${name}" trap ${trapId} node "${arg.node}" is not on the ring — nothing to remove; nothing journaled`);
    nodes.delete(arg.node);
    value = { name, op, status: "removed", key: arg.node, value: weight, items: items(), total: points(), count: nodes.size, changed: 1 };
    event = "consistent-hash-removed";
  } else if (op === "lookup") {
    if (nodes.size === 0) return refuse(`consistent-hash "${name}" trap ${trapId} lookup "${arg.key}" on an empty ring — add a node first; nothing journaled`);
    const ring: { p: number; node: string }[] = [];
    for (const [node, weight] of nodes) for (let i = 0; i < weight; i++) ring.push({ p: pos(`${node}#${i}`), node });
    ring.sort((a, b) => a.p - b.p || (a.node < b.node ? -1 : 1));
    const p = pos(arg.key);
    const owner = (ring.find((r) => r.p >= p) ?? ring[0]).node;
    value = { name, op, status: "looked-up", key: `${arg.key}>${owner}`, value: p, items: items(), total: points(), count: nodes.size, changed: 0 };
    event = "consistent-hash-looked-up";
  } else {
    value = { name, op, status: nodes.size === 0 ? "empty" : "status", key: null, value: null, items: items(), total: points(), count: nodes.size, changed: 0 };
    event = "consistent-hash-status";
  }
  writeTrapResult(host, "consistent-hash", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- quorum-read
/** One quorum-read trap (2026-12-23l slice 4)
 * — see agentts.ts quorumRead(). Journal-derived per
 * name per run (quorum-read-written, quorum-read-read, quorum-read-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveQuorumReadTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "QuorumReadRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`quorum-read trap ${trapId} for run ${runId} carries a non-object spec — quorumRead is {name?, replica?, version?, data?, quorum?, minVersion?}; nothing journaled`);
  }
  const allowed = ["name", "op", "replica", "version", "data", "quorum", "minVersion"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `quorum-read trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a quorum-read trap (they would journal); nothing journaled`
      : `quorum-read trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`quorum-read trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`quorum-read trap ${trapId} name "${name}" is secret-named — name the quorum-read, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["write", "read", "status"].includes(op)) {
    return refuse(`quorum-read "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["write", "read", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);

  if (op === "write") {
    if (!validName(arg.replica)) return refuse(`quorum-read "${name}" trap ${trapId} replica must be a valid non-secret replica name; nothing journaled`);
    if (!Number.isInteger(arg.version) || arg.version < 1 || arg.version > 1000000) return refuse(`quorum-read "${name}" trap ${trapId} version must be an integer in 1..1000000; nothing journaled`);
    if (!validName(arg.data)) return refuse(`quorum-read "${name}" trap ${trapId} data must be a valid non-secret data name; nothing journaled`);
    if (arg.quorum !== undefined || arg.minVersion !== undefined) return refuse(`quorum-read "${name}" trap ${trapId} write carries quorum/minVersion — write takes replica/version/data only; nothing journaled`);
  }
  if (op === "read") {
    if (!Number.isInteger(arg.quorum) || arg.quorum < 1 || arg.quorum > 64) return refuse(`quorum-read "${name}" trap ${trapId} quorum must be an integer in 1..64; nothing journaled`);
    if (arg.minVersion !== undefined && (!Number.isInteger(arg.minVersion) || arg.minVersion < 1 || arg.minVersion > 1000000)) return refuse(`quorum-read "${name}" trap ${trapId} minVersion must be an integer in 1..1000000; nothing journaled`);
    if (arg.replica !== undefined || arg.version !== undefined || arg.data !== undefined) return refuse(`quorum-read "${name}" trap ${trapId} read carries replica/version/data — read takes quorum/minVersion only; nothing journaled`);
  }
  if (op === "status" && (arg.replica !== undefined || arg.version !== undefined || arg.data !== undefined || arg.quorum !== undefined || arg.minVersion !== undefined)) return refuse(`quorum-read "${name}" trap ${trapId} status carries replica/version/data/quorum/minVersion — status takes none; nothing journaled`);
  const journal = host.journal(runId);
  const events = ["quorum-read-written", "quorum-read-read", "quorum-read-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "quorum-read", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`quorum-read "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  const replicas = new Map<string, { version: number; data: string }>();
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  for (const it of (last?.items ?? []) as string[]) {
    const m = /^(.+)=(\d+):(.+)$/.exec(it);
    if (m) replicas.set(m[1], { version: Number(m[2]), data: m[3] });
  }
  const items = () => [...replicas.keys()].sort().map((r) => `${r}=${replicas.get(r)!.version}:${replicas.get(r)!.data}`);
  let value: any; let event: string;
  if (op === "write") {
    const cur = replicas.get(arg.replica);
    if (cur && arg.version <= cur.version) return refuse(`quorum-read "${name}" trap ${trapId} replica "${arg.replica}" version ${arg.version} does not advance the known version ${cur.version} — replica versions never regress; nothing journaled`);
    replicas.set(arg.replica, { version: arg.version, data: arg.data });
    value = { name, op, status: "written", key: arg.data, value: arg.version, items: items(), total: replicas.size, count: replicas.size, changed: 1 };
    event = "quorum-read-written";
  } else if (op === "read") {
    if (arg.quorum > replicas.size) return refuse(`quorum-read "${name}" trap ${trapId} quorum ${arg.quorum} exceeds the ${replicas.size} known replicas — no quorum can form; nothing journaled`);
    const sorted = [...replicas.values()].sort((a, b) => b.version - a.version);
    const winner = sorted[arg.quorum - 1];
    if (arg.minVersion !== undefined && winner.version < arg.minVersion) return refuse(`quorum-read "${name}" trap ${trapId} quorum ${arg.quorum} reaches only version ${winner.version}, below minVersion ${arg.minVersion} — stale quorum refused; nothing journaled`);
    value = { name, op, status: "read", key: winner.data, value: winner.version, items: items(), total: replicas.size, count: arg.quorum, changed: 0 };
    event = "quorum-read-read";
  } else {
    value = { name, op, status: replicas.size === 0 ? "empty" : "status", key: null, value: null, items: items(), total: replicas.size, count: replicas.size, changed: 0 };
    event = "quorum-read-status";
  }
  writeTrapResult(host, "quorum-read", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- shard-map
/** One shard-map trap (2026-12-23l slice 5)
 * — see agentts.ts shardMap(). Journal-derived per
 * name per run (shard-map-assigned, shard-map-rebalanced, shard-map-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveShardMapTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "ShardMapRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`shard-map trap ${trapId} for run ${runId} carries a non-object spec — shardMap is {name?, shard?, node?, nodes?}; nothing journaled`);
  }
  const allowed = ["name", "op", "shard", "node", "nodes"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `shard-map trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a shard-map trap (they would journal); nothing journaled`
      : `shard-map trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`shard-map trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`shard-map trap ${trapId} name "${name}" is secret-named — name the shard-map, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["assign", "rebalance", "status"].includes(op)) {
    return refuse(`shard-map "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["assign", "rebalance", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);

  if (op === "assign") {
    if (!validName(arg.shard)) return refuse(`shard-map "${name}" trap ${trapId} shard must be a valid non-secret shard name; nothing journaled`);
    if (!validName(arg.node)) return refuse(`shard-map "${name}" trap ${trapId} node must be a valid non-secret node name; nothing journaled`);
    if (arg.nodes !== undefined) return refuse(`shard-map "${name}" trap ${trapId} assign carries nodes — assign takes shard/node only; nothing journaled`);
  }
  if (op === "rebalance") {
    if (!Array.isArray(arg.nodes) || arg.nodes.length < 1 || arg.nodes.length > 64 || !arg.nodes.every((n: any) => validName(n))) return refuse(`shard-map "${name}" trap ${trapId} nodes must be 1..64 valid non-secret node names — an empty target set leaves shards unassigned; nothing journaled`);
    if (new Set(arg.nodes).size !== arg.nodes.length) return refuse(`shard-map "${name}" trap ${trapId} nodes carries a duplicate node — each target node once; nothing journaled`);
    if (arg.shard !== undefined || arg.node !== undefined) return refuse(`shard-map "${name}" trap ${trapId} rebalance carries shard/node — rebalance takes nodes only; nothing journaled`);
  }
  if (op === "status" && (arg.shard !== undefined || arg.node !== undefined || arg.nodes !== undefined)) return refuse(`shard-map "${name}" trap ${trapId} status carries shard/node/nodes — status takes none; nothing journaled`);
  const journal = host.journal(runId);
  const events = ["shard-map-assigned", "shard-map-rebalanced", "shard-map-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "shard-map", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`shard-map "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  const assignment = new Map<string, string>();
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  for (const it of (last?.items ?? []) as string[]) {
    const m = /^(.+)=(.+)$/.exec(it);
    if (m) assignment.set(m[1], m[2]);
  }
  const items = () => [...assignment.keys()].sort().map((s) => `${s}=${assignment.get(s)}`);
  const nodeCount = () => new Set(assignment.values()).size;
  let value: any; let event: string;
  if (op === "assign") {
    const cur = assignment.get(arg.shard);
    if (cur !== undefined) return refuse(`shard-map "${name}" trap ${trapId} shard "${arg.shard}" is already assigned to "${cur}" — shards assign exactly once, rebalance to move; nothing journaled`);
    assignment.set(arg.shard, arg.node);
    value = { name, op, status: "assigned", key: arg.shard, value: null, items: items(), total: assignment.size, count: nodeCount(), changed: 1 };
    event = "shard-map-assigned";
  } else if (op === "rebalance") {
    if (assignment.size === 0) return refuse(`shard-map "${name}" trap ${trapId} rebalance with no shards assigned — assign shards first, nothing to plan; nothing journaled`);
    const targets = [...arg.nodes].sort();
    const moves: string[] = [];
    [...assignment.keys()].sort().forEach((shard, i) => {
      const to = targets[i % targets.length];
      const from = assignment.get(shard)!;
      if (from !== to) { moves.push(`${shard}:${from}>${to}`); assignment.set(shard, to); }
    });
    value = { name, op, status: "rebalanced", key: moves.length ? moves.join(";") : "none", value: moves.length, items: items(), total: assignment.size, count: targets.length, changed: moves.length };
    event = "shard-map-rebalanced";
  } else {
    value = { name, op, status: assignment.size === 0 ? "empty" : "status", key: null, value: null, items: items(), total: assignment.size, count: nodeCount(), changed: 0 };
    event = "shard-map-status";
  }
  writeTrapResult(host, "shard-map", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- minhash
/** One minhash trap (2026-12-23l slice 6)
 * — see agentts.ts minHash(). Journal-derived per
 * name per run (minhash-added, minhash-merged, minhash-estimated, minhash-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveMinHashTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "MinHashRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`minhash trap ${trapId} for run ${runId} carries a non-object spec — minHash is {name?, item?, signature?}; nothing journaled`);
  }
  const allowed = ["name", "op", "item", "signature"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `minhash trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a minhash trap (they would journal); nothing journaled`
      : `minhash trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`minhash trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`minhash trap ${trapId} name "${name}" is secret-named — name the minhash, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add", "merge", "estimate", "status"].includes(op)) {
    return refuse(`minhash "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add", "merge", "estimate", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);

  const validSignature = (v: any) => Array.isArray(v) && v.length === 8 &&
    v.every((x: any) => Number.isInteger(x) && x >= 0 && x <= 999);
  if (op === "add") {
    if (!validName(arg.item)) return refuse(`minhash "${name}" trap ${trapId} item must be a valid non-secret item name; nothing journaled`);
    if (arg.signature !== undefined) return refuse(`minhash "${name}" trap ${trapId} add carries signature — add takes item only; nothing journaled`);
  }
  if (op === "merge" || op === "estimate") {
    if (!validSignature(arg.signature)) return refuse(`minhash "${name}" trap ${trapId} signature must be exactly 8 integer positions in 0..999; nothing journaled`);
    if (arg.item !== undefined) return refuse(`minhash "${name}" trap ${trapId} ${op} carries item — ${op} takes signature only; nothing journaled`);
  }
  if (op === "status" && (arg.item !== undefined || arg.signature !== undefined)) return refuse(`minhash "${name}" trap ${trapId} status carries item/signature — status takes none; nothing journaled`);
  const journal = host.journal(runId);
  const events = ["minhash-added", "minhash-merged", "minhash-estimated", "minhash-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "minhash", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`minhash "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let signature: number[] = last ? (last.items as string[]).map(Number) : [];
  let elements = last?.total ?? 0;
  const seen = new Set<string>();
  for (const e of journal) if (e.event === "minhash-added" && e.name === name && e.key) seen.add(e.key);
  const pos = (s: string): number => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    h ^= h >>> 16; h = Math.imul(h, 2246822519); h ^= h >>> 13;
    return (h >>> 0) % 1000;
  };
  const items = () => signature.map(String);
  let value: any; let event: string;
  if (op === "add") {
    if (seen.has(arg.item)) return refuse(`minhash "${name}" trap ${trapId} item "${arg.item}" is already in the sketch — elements add exactly once; nothing journaled`);
    const own = Array.from({ length: 8 }, (_, i) => pos(`${i}:${arg.item}`));
    signature = signature.length ? signature.map((v, i) => Math.min(v, own[i])) : own;
    elements += 1;
    value = { name, op, status: "added", key: arg.item, value: signature[0], items: items(), total: elements, count: 8, changed: 1 };
    event = "minhash-added";
  } else if (op === "merge") {
    if (!signature.length) return refuse(`minhash "${name}" trap ${trapId} merge into an empty sketch — add an element first; nothing journaled`);
    let changed = 0;
    signature = signature.map((v, i) => { const m = Math.min(v, arg.signature[i]); if (m !== v) changed++; return m; });
    value = { name, op, status: "merged", key: null, value: signature[0], items: items(), total: elements, count: 8, changed };
    event = "minhash-merged";
  } else if (op === "estimate") {
    if (!signature.length) return refuse(`minhash "${name}" trap ${trapId} estimate against an empty sketch — add an element first; nothing journaled`);
    const matches = signature.filter((v, i) => v === arg.signature[i]).length;
    value = { name, op, status: "estimated", key: null, value: matches * 125, items: items(), total: elements, count: matches, changed: 0 };
    event = "minhash-estimated";
  } else {
    value = { name, op, status: signature.length ? "status" : "empty", key: null, value: signature.length ? signature[0] : null, items: items(), total: elements, count: signature.length ? 8 : 0, changed: 0 };
    event = "minhash-status";
  }
  writeTrapResult(host, "minhash", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- t-digest
/** One t-digest trap (2026-12-23l slice 7)
 * — see agentts.ts tDigest(). Journal-derived per
 * name per run (t-digest-added, t-digest-merged, t-digest-quantile, t-digest-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveTDigestTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "TDigestRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`t-digest trap ${trapId} for run ${runId} carries a non-object spec — tDigest is {name?, sample?, centroids?, permille?}; nothing journaled`);
  }
  const allowed = ["name", "op", "sample", "centroids", "permille"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `t-digest trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a t-digest trap (they would journal); nothing journaled`
      : `t-digest trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`t-digest trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`t-digest trap ${trapId} name "${name}" is secret-named — name the t-digest, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add", "merge", "quantile", "status"].includes(op)) {
    return refuse(`t-digest "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add", "merge", "quantile", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);

  const validCentroids = (v: any) => Array.isArray(v) && v.length >= 1 && v.length <= 64 &&
    v.every((c: any) => typeof c === "string" && /^\d+(\.\d{1,3})?:[1-9]\d*$/.test(c));
  if (op === "add") {
    if (!Number.isInteger(arg.sample) || arg.sample < 0 || arg.sample > 1000000) return refuse(`t-digest "${name}" trap ${trapId} sample must be an integer in 0..1000000; nothing journaled`);
    if (arg.centroids !== undefined || arg.permille !== undefined) return refuse(`t-digest "${name}" trap ${trapId} add carries centroids/permille — add takes sample only; nothing journaled`);
  }
  if (op === "merge") {
    if (!validCentroids(arg.centroids)) return refuse(`t-digest "${name}" trap ${trapId} centroids must be 1..64 mean:count strings with a positive count; nothing journaled`);
    if (arg.sample !== undefined || arg.permille !== undefined) return refuse(`t-digest "${name}" trap ${trapId} merge carries sample/permille — merge takes centroids only; nothing journaled`);
  }
  if (op === "quantile") {
    if (!Number.isInteger(arg.permille) || arg.permille < 0 || arg.permille > 1000) return refuse(`t-digest "${name}" trap ${trapId} permille must be an integer in 0..1000; nothing journaled`);
    if (arg.sample !== undefined || arg.centroids !== undefined) return refuse(`t-digest "${name}" trap ${trapId} quantile carries sample/centroids — quantile takes permille only; nothing journaled`);
  }
  if (op === "status" && (arg.sample !== undefined || arg.centroids !== undefined || arg.permille !== undefined)) return refuse(`t-digest "${name}" trap ${trapId} status carries sample/centroids/permille — status takes none; nothing journaled`);
  const journal = host.journal(runId);
  const events = ["t-digest-added", "t-digest-merged", "t-digest-quantile", "t-digest-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "t-digest", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`t-digest "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }

  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let centroids: { mean: number; count: number }[] = ((last?.items ?? []) as string[]).map((it) => {
    const [m, c] = it.split(":");
    return { mean: Number(m), count: Number(c) };
  });
  const fmt = (mean: number) => String(Math.round(mean * 1000) / 1000);
  const items = () => centroids.map((c) => `${fmt(c.mean)}:${c.count}`);
  const total = () => centroids.reduce((a, c) => a + c.count, 0);
  const compress = () => {
    centroids.sort((a, b) => a.mean - b.mean);
    while (centroids.length > 4) {
      let best = 0;
      for (let i = 1; i + 1 < centroids.length; i++) {
        if (centroids[i + 1].mean - centroids[i].mean < centroids[best + 1].mean - centroids[best].mean) best = i;
      }
      const a = centroids[best]; const b = centroids[best + 1];
      centroids.splice(best, 2, { mean: (a.mean * a.count + b.mean * b.count) / (a.count + b.count), count: a.count + b.count });
    }
  };
  let value: any; let event: string;
  if (op === "add") {
    centroids.push({ mean: arg.sample, count: 1 });
    compress();
    value = { name, op, status: "added", key: null, value: arg.sample, items: items(), total: total(), count: centroids.length, changed: 1 };
    event = "t-digest-added";
  } else if (op === "merge") {
    for (const c of arg.centroids as string[]) {
      const [m, n] = c.split(":");
      centroids.push({ mean: Number(m), count: Number(n) });
    }
    compress();
    value = { name, op, status: "merged", key: null, value: null, items: items(), total: total(), count: centroids.length, changed: arg.centroids.length };
    event = "t-digest-merged";
  } else if (op === "quantile") {
    if (centroids.length === 0) return refuse(`t-digest "${name}" trap ${trapId} quantile of an empty digest — add a sample first; nothing journaled`);
    const rank = Math.max(1, Math.ceil((arg.permille / 1000) * total()));
    let seenCount = 0; let answer = centroids[centroids.length - 1].mean;
    for (const c of centroids) { seenCount += c.count; if (seenCount >= rank) { answer = c.mean; break; } }
    value = { name, op, status: "quantile", key: null, value: Math.round(answer * 1000) / 1000, items: items(), total: total(), count: centroids.length, changed: 0 };
    event = "t-digest-quantile";
  } else {
    value = { name, op, status: centroids.length ? "status" : "empty", key: null, value: null, items: items(), total: total(), count: centroids.length, changed: 0 };
    event = "t-digest-status";
  }
  writeTrapResult(host, "t-digest", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- ucb-bandit
/** One ucb-bandit trap (2026-12-23m slice 1)
 * — see agentts.ts ucbBandit(). Journal-derived per
 * name per run (ucb-bandit-added, ucb-bandit-pulled, ucb-bandit-chosen, ucb-bandit-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveUcbBanditTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "UcbBanditRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`ucb-bandit trap ${trapId} for run ${runId} carries a non-object spec — ucbBandit is {name?, op, arm?, rewardMilli?}; nothing journaled`);
  }
  const allowed = ["name", "op", "arm", "rewardMilli"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `ucb-bandit trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a ucb-bandit trap (they would journal); nothing journaled`
      : `ucb-bandit trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`ucb-bandit trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`ucb-bandit trap ${trapId} name "${name}" is secret-named — name the ucb-bandit, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add", "pull", "choose", "status"].includes(op)) {
    return refuse(`ucb-bandit "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add", "pull", "choose", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);

  if (op === "add") {
    if (!validName(arg.arm)) return refuse(`ucb-bandit "${name}" trap ${trapId} arm must be a non-secret name; nothing journaled`);
    if (arg.rewardMilli !== undefined) return refuse(`ucb-bandit "${name}" trap ${trapId} add carries rewardMilli — add takes arm only; nothing journaled`);
  }
  if (op === "pull") {
    if (!validName(arg.arm)) return refuse(`ucb-bandit "${name}" trap ${trapId} arm must be a non-secret name; nothing journaled`);
    if (!Number.isInteger(arg.rewardMilli) || arg.rewardMilli < 0 || arg.rewardMilli > 1000) return refuse(`ucb-bandit "${name}" trap ${trapId} rewardMilli must be an integer in 0..1000; nothing journaled`);
  }
  if ((op === "choose" || op === "status") && (arg.arm !== undefined || arg.rewardMilli !== undefined)) return refuse(`ucb-bandit "${name}" trap ${trapId} ${op} carries arm/rewardMilli — ${op} takes none; nothing journaled`);
  const journal = host.journal(runId);
  const events = ["ucb-bandit-added", "ucb-bandit-pulled", "ucb-bandit-chosen", "ucb-bandit-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "ucb-bandit", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`ucb-bandit "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);

  const arms: { arm: string; pulls: number; sum: number }[] = ((last?.items ?? []) as string[]).map((it) => {
    const [arm, pulls, sum] = it.split(":");
    return { arm, pulls: Number(pulls), sum: Number(sum) };
  });
  const items = () => arms.map((a) => `${a.arm}:${a.pulls}:${a.sum}`);
  const totalPulls = () => arms.reduce((a, x) => a + x.pulls, 0);
  let value: any; let event: string;
  if (op === "add") {
    if (arms.some((a) => a.arm === arg.arm)) return refuse(`ucb-bandit "${name}" trap ${trapId} arm "${arg.arm}" already exists — add each arm once; nothing journaled`);
    arms.push({ arm: arg.arm, pulls: 0, sum: 0 });
    value = { name, op, status: "added", key: arg.arm, value: null, items: items(), total: totalPulls(), count: arms.length, changed: 1 };
    event = "ucb-bandit-added";
  } else if (op === "pull") {
    const a = arms.find((x) => x.arm === arg.arm);
    if (!a) return refuse(`ucb-bandit "${name}" trap ${trapId} pull of unknown arm "${arg.arm}" — add it first; nothing journaled`);
    a.pulls++; a.sum += arg.rewardMilli;
    value = { name, op, status: "pulled", key: arg.arm, value: arg.rewardMilli, items: items(), total: totalPulls(), count: arms.length, changed: 1 };
    event = "ucb-bandit-pulled";
  } else if (op === "choose") {
    if (!arms.length) return refuse(`ucb-bandit "${name}" trap ${trapId} choose with no arms — add an arm first; nothing journaled`);
    const unpulled = arms.find((a) => a.pulls === 0);
    let key: string; let score: number | null;
    if (unpulled) { key = unpulled.arm; score = null; }
    else {
      let best = arms[0]; let bestScore = -Infinity;
      for (const a of arms) {
        const s = Math.round(a.sum / a.pulls) + Math.round(1000 * Math.sqrt((2 * Math.log(totalPulls())) / a.pulls));
        if (s > bestScore) { bestScore = s; best = a; }
      }
      key = best.arm; score = bestScore;
    }
    value = { name, op, status: "chosen", key, value: score, items: items(), total: totalPulls(), count: arms.length, changed: 0 };
    event = "ucb-bandit-chosen";
  } else {
    value = { name, op, status: arms.length ? "status" : "empty", key: null, value: null, items: items(), total: totalPulls(), count: arms.length, changed: 0 };
    event = "ucb-bandit-status";
  }
  writeTrapResult(host, "ucb-bandit", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- beam-search
/** One beam-search trap (2026-12-23m slice 2)
 * — see agentts.ts beamSearch(). Journal-derived per
 * name per run (beam-search-expanded, beam-search-pruned, beam-search-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveBeamSearchTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "BeamSearchRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`beam-search trap ${trapId} for run ${runId} carries a non-object spec — beamSearch is {name?, op, state?, score?, width?}; nothing journaled`);
  }
  const allowed = ["name", "op", "state", "score", "width"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `beam-search trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a beam-search trap (they would journal); nothing journaled`
      : `beam-search trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`beam-search trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`beam-search trap ${trapId} name "${name}" is secret-named — name the beam-search, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["expand", "prune", "status"].includes(op)) {
    return refuse(`beam-search "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["expand", "prune", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);

  if (op === "expand") {
    if (!validName(arg.state)) return refuse(`beam-search "${name}" trap ${trapId} state must be a non-secret name; nothing journaled`);
    if (!Number.isInteger(arg.score) || arg.score < -1000000 || arg.score > 1000000) return refuse(`beam-search "${name}" trap ${trapId} score must be an integer in -1000000..1000000; nothing journaled`);
    if (arg.width !== undefined) return refuse(`beam-search "${name}" trap ${trapId} expand carries width — expand takes state/score only; nothing journaled`);
  }
  if (op === "prune") {
    if (!Number.isInteger(arg.width) || arg.width < 1 || arg.width > 16) return refuse(`beam-search "${name}" trap ${trapId} width must be an integer in 1..16; nothing journaled`);
    if (arg.state !== undefined || arg.score !== undefined) return refuse(`beam-search "${name}" trap ${trapId} prune carries state/score — prune takes width only; nothing journaled`);
  }
  if (op === "status" && (arg.state !== undefined || arg.score !== undefined || arg.width !== undefined)) return refuse(`beam-search "${name}" trap ${trapId} status carries state/score/width — status takes none; nothing journaled`);
  const journal = host.journal(runId);
  const events = ["beam-search-expanded", "beam-search-pruned", "beam-search-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "beam-search", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`beam-search "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);

  let beam: { state: string; score: number }[] = ((last?.items ?? []) as string[]).map((it) => {
    const [state, score] = it.split(":");
    return { state, score: Number(score) };
  });
  const rank = () => beam.sort((a, b) => b.score - a.score || (a.state < b.state ? -1 : 1));
  const items = () => beam.map((b) => `${b.state}:${b.score}`);
  const total = () => beam.reduce((a, b) => a + b.score, 0);
  let value: any; let event: string;
  if (op === "expand") {
    const existing = beam.find((b) => b.state === arg.state);
    let changed = 0;
    if (!existing) { beam.push({ state: arg.state, score: arg.score }); changed = 1; }
    else if (arg.score > existing.score) { existing.score = arg.score; changed = 1; }
    rank();
    value = { name, op, status: "expanded", key: arg.state, value: arg.score, items: items(), total: total(), count: beam.length, changed };
    event = "beam-search-expanded";
  } else if (op === "prune") {
    if (!beam.length) return refuse(`beam-search "${name}" trap ${trapId} prune of an empty beam — expand a state first; nothing journaled`);
    const dropped = Math.max(0, beam.length - arg.width);
    beam = beam.slice(0, arg.width);
    value = { name, op, status: "pruned", key: beam[0].state, value: arg.width, items: items(), total: total(), count: beam.length, changed: dropped };
    event = "beam-search-pruned";
  } else {
    value = { name, op, status: beam.length ? "status" : "empty", key: beam.length ? beam[0].state : null, value: beam.length ? beam[0].score : null, items: items(), total: total(), count: beam.length, changed: 0 };
    event = "beam-search-status";
  }
  writeTrapResult(host, "beam-search", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- union-find
/** One union-find trap (2026-12-23m slice 3)
 * — see agentts.ts unionFind(). Journal-derived per
 * name per run (union-find-added, union-find-united, union-find-found, union-find-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveUnionFindTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "UnionFindRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`union-find trap ${trapId} for run ${runId} carries a non-object spec — unionFind is {name?, op, element?, other?}; nothing journaled`);
  }
  const allowed = ["name", "op", "element", "other"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `union-find trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a union-find trap (they would journal); nothing journaled`
      : `union-find trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`union-find trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`union-find trap ${trapId} name "${name}" is secret-named — name the union-find, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add", "union", "find", "status"].includes(op)) {
    return refuse(`union-find "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add", "union", "find", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);

  if (op === "add") {
    if (!validName(arg.element)) return refuse(`union-find "${name}" trap ${trapId} element must be a non-secret name; nothing journaled`);
    if (arg.other !== undefined) return refuse(`union-find "${name}" trap ${trapId} add carries other — add takes element only; nothing journaled`);
  }
  if (op === "union") {
    if (!validName(arg.element) || !validName(arg.other)) return refuse(`union-find "${name}" trap ${trapId} element/other must be non-secret names; nothing journaled`);
    if (arg.element === arg.other) return refuse(`union-find "${name}" trap ${trapId} union of "${arg.element}" with itself — union takes two distinct elements; nothing journaled`);
  }
  if (op === "find") {
    if (!validName(arg.element)) return refuse(`union-find "${name}" trap ${trapId} element must be a non-secret name; nothing journaled`);
    if (arg.other !== undefined) return refuse(`union-find "${name}" trap ${trapId} find carries other — find takes element only; nothing journaled`);
  }
  if (op === "status" && (arg.element !== undefined || arg.other !== undefined)) return refuse(`union-find "${name}" trap ${trapId} status carries element/other — status takes none; nothing journaled`);
  const journal = host.journal(runId);
  const events = ["union-find-added", "union-find-united", "union-find-found", "union-find-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "union-find", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`union-find "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);

  const nodes = new Map<string, { parent: string; rank: number }>();
  for (const it of (last?.items ?? []) as string[]) {
    const [element, parent, rank] = it.split(":");
    nodes.set(element, { parent, rank: Number(rank) });
  }
  const rootOf = (element: string): { root: string; path: string[] } => {
    const path: string[] = [];
    let cur = element;
    while (nodes.get(cur)!.parent !== cur) { path.push(cur); cur = nodes.get(cur)!.parent; }
    return { root: cur, path };
  };
  const items = () => [...nodes.keys()].sort().map((e) => `${e}:${nodes.get(e)!.parent}:${nodes.get(e)!.rank}`);
  const components = () => new Set([...nodes.keys()].map((e) => rootOf(e).root)).size;
  let value: any; let event: string;
  if (op === "add") {
    if (nodes.has(arg.element)) return refuse(`union-find "${name}" trap ${trapId} element "${arg.element}" already exists — add each element once; nothing journaled`);
    nodes.set(arg.element, { parent: arg.element, rank: 0 });
    value = { name, op, status: "added", key: arg.element, value: null, items: items(), total: nodes.size, count: components(), changed: 1 };
    event = "union-find-added";
  } else if (op === "union") {
    for (const e of [arg.element, arg.other]) {
      if (!nodes.has(e)) return refuse(`union-find "${name}" trap ${trapId} union of unknown element "${e}" — add it first; nothing journaled`);
    }
    const ra = rootOf(arg.element).root; const rb = rootOf(arg.other).root;
    let root = ra; let changed = 0;
    if (ra !== rb) {
      const na = nodes.get(ra)!; const nb = nodes.get(rb)!;
      if (na.rank < nb.rank) { na.parent = rb; root = rb; }
      else { nb.parent = ra; if (na.rank === nb.rank) na.rank++; root = ra; }
      changed = 1;
    }
    const size = [...nodes.keys()].filter((e) => rootOf(e).root === root).length;
    value = { name, op, status: "united", key: root, value: size, items: items(), total: nodes.size, count: components(), changed };
    event = "union-find-united";
  } else if (op === "find") {
    if (!nodes.has(arg.element)) return refuse(`union-find "${name}" trap ${trapId} find of unknown element "${arg.element}" — add it first; nothing journaled`);
    const { root, path } = rootOf(arg.element);
    let changed = 0;
    for (const e of path) if (nodes.get(e)!.parent !== root) { nodes.get(e)!.parent = root; changed++; }
    value = { name, op, status: "found", key: root, value: path.length, items: items(), total: nodes.size, count: components(), changed };
    event = "union-find-found";
  } else {
    value = { name, op, status: nodes.size ? "status" : "empty", key: null, value: components(), items: items(), total: nodes.size, count: components(), changed: 0 };
    event = "union-find-status";
  }
  writeTrapResult(host, "union-find", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- inverted-index
/** One inverted-index trap (2026-12-23m slice 4)
 * — see agentts.ts invertedIndex(). Journal-derived per
 * name per run (inverted-index-added, inverted-index-searched, inverted-index-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveInvertedIndexTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "InvertedIndexRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`inverted-index trap ${trapId} for run ${runId} carries a non-object spec — invertedIndex is {name?, op, doc?, terms?}; nothing journaled`);
  }
  const allowed = ["name", "op", "doc", "terms"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `inverted-index trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a inverted-index trap (they would journal); nothing journaled`
      : `inverted-index trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`inverted-index trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`inverted-index trap ${trapId} name "${name}" is secret-named — name the inverted-index, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add", "search", "status"].includes(op)) {
    return refuse(`inverted-index "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add", "search", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);

  const validTerms = (v: any) => Array.isArray(v) && v.length >= 1 && v.length <= 16 &&
    v.every((t: any) => validName(t)) && new Set(v).size === v.length;
  if (op === "add") {
    if (!validName(arg.doc)) return refuse(`inverted-index "${name}" trap ${trapId} doc must be a non-secret name; nothing journaled`);
    if (!validTerms(arg.terms)) return refuse(`inverted-index "${name}" trap ${trapId} terms must be 1..16 distinct non-secret names; nothing journaled`);
  }
  if (op === "search") {
    if (!validTerms(arg.terms)) return refuse(`inverted-index "${name}" trap ${trapId} terms must be 1..16 distinct non-secret names; nothing journaled`);
    if (arg.doc !== undefined) return refuse(`inverted-index "${name}" trap ${trapId} search carries doc — search takes terms only; nothing journaled`);
  }
  if (op === "status" && (arg.doc !== undefined || arg.terms !== undefined)) return refuse(`inverted-index "${name}" trap ${trapId} status carries doc/terms — status takes none; nothing journaled`);
  const journal = host.journal(runId);
  const events = ["inverted-index-added", "inverted-index-searched", "inverted-index-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "inverted-index", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`inverted-index "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);

  const postings = new Map<string, Set<string>>();
  for (const it of (last?.items ?? []) as string[]) {
    const [term, docs] = it.split(":");
    postings.set(term, new Set(docs.split("+")));
  }
  const items = () => [...postings.keys()].sort().map((t) => `${t}:${[...postings.get(t)!].sort().join("+")}`);
  const total = () => [...postings.values()].reduce((a, s) => a + s.size, 0);
  let value: any; let event: string;
  if (op === "add") {
    for (const [term, docs] of [...postings]) {
      docs.delete(arg.doc);
      if (!docs.size) postings.delete(term);
    }
    for (const term of arg.terms as string[]) {
      if (!postings.has(term)) postings.set(term, new Set());
      postings.get(term)!.add(arg.doc);
    }
    value = { name, op, status: "added", key: arg.doc, value: null, items: items(), total: total(), count: postings.size, changed: arg.terms.length };
    event = "inverted-index-added";
  } else if (op === "search") {
    let hits: string[] | null = null;
    for (const term of arg.terms as string[]) {
      const docs = postings.get(term);
      hits = hits === null ? [...(docs ?? [])] : hits.filter((d) => docs?.has(d));
    }
    hits = (hits ?? []).sort();
    value = { name, op, status: "searched", key: hits.length ? hits.join("+") : null, value: hits.length, items: items(), total: total(), count: postings.size, changed: 0 };
    event = "inverted-index-searched";
  } else {
    value = { name, op, status: postings.size ? "status" : "empty", key: null, value: null, items: items(), total: total(), count: postings.size, changed: 0 };
    event = "inverted-index-status";
  }
  writeTrapResult(host, "inverted-index", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- watermark
/** One watermark trap (2026-12-23m slice 5)
 * — see agentts.ts watermark(). Journal-derived per
 * name per run (watermark-observed, watermark-advanced, watermark-held, watermark-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveWatermarkTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "WatermarkRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`watermark trap ${trapId} for run ${runId} carries a non-object spec — watermark is {name?, op, eventTime?, lateness?}; nothing journaled`);
  }
  const allowed = ["name", "op", "eventTime", "lateness"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `watermark trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a watermark trap (they would journal); nothing journaled`
      : `watermark trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`watermark trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`watermark trap ${trapId} name "${name}" is secret-named — name the watermark, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["observe", "advance", "status"].includes(op)) {
    return refuse(`watermark "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["observe", "advance", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);

  if (op === "observe") {
    if (!Number.isInteger(arg.eventTime) || arg.eventTime < 0 || arg.eventTime > 1000000000) return refuse(`watermark "${name}" trap ${trapId} eventTime must be an integer in 0..1000000000; nothing journaled`);
    if (arg.lateness !== undefined) return refuse(`watermark "${name}" trap ${trapId} observe carries lateness — observe takes eventTime only; nothing journaled`);
  }
  if (op === "advance") {
    if (!Number.isInteger(arg.lateness) || arg.lateness < 0 || arg.lateness > 1000000) return refuse(`watermark "${name}" trap ${trapId} lateness must be an integer in 0..1000000; nothing journaled`);
    if (arg.eventTime !== undefined) return refuse(`watermark "${name}" trap ${trapId} advance carries eventTime — advance takes lateness only; nothing journaled`);
  }
  if (op === "status" && (arg.eventTime !== undefined || arg.lateness !== undefined)) return refuse(`watermark "${name}" trap ${trapId} status carries eventTime/lateness — status takes none; nothing journaled`);
  const journal = host.journal(runId);
  const events = ["watermark-observed", "watermark-advanced", "watermark-held", "watermark-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "watermark", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`watermark "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);

  let maxSeen: number | null = null; let seen = 0; let wm: number | null = null;
  for (const it of (last?.items ?? []) as string[]) {
    const [k, v] = it.split(":");
    if (k === "max") maxSeen = Number(v);
    if (k === "seen") seen = Number(v);
    if (k === "watermark") wm = Number(v);
  }
  const items = () => {
    const out: string[] = [];
    if (maxSeen !== null) out.push(`max:${maxSeen}`);
    if (seen) out.push(`seen:${seen}`);
    if (wm !== null) out.push(`watermark:${wm}`);
    return out;
  };
  let value: any; let event: string;
  if (op === "observe") {
    if (wm !== null && arg.eventTime <= wm) return refuse(`watermark "${name}" trap ${trapId} late event at ${arg.eventTime} — watermark is ${wm}, events at or before it are late; nothing journaled`);
    maxSeen = maxSeen === null ? arg.eventTime : Math.max(maxSeen, arg.eventTime);
    seen++;
    value = { name, op, status: "observed", key: null, value: arg.eventTime, items: items(), total: maxSeen, count: seen, changed: 1 };
    event = "watermark-observed";
  } else if (op === "advance") {
    if (maxSeen === null) return refuse(`watermark "${name}" trap ${trapId} advance before any event — observe an event first; nothing journaled`);
    const target = maxSeen - arg.lateness;
    if (wm !== null && target <= wm) {
      value = { name, op, status: "held", key: null, value: wm, items: items(), total: maxSeen, count: seen, changed: 0 };
      event = "watermark-held";
    } else {
      wm = target;
      value = { name, op, status: "advanced", key: null, value: wm, items: items(), total: maxSeen, count: seen, changed: 1 };
      event = "watermark-advanced";
    }
  } else {
    value = { name, op, status: seen ? "status" : "empty", key: null, value: wm, items: items(), total: maxSeen ?? 0, count: seen, changed: 0 };
    event = "watermark-status";
  }
  writeTrapResult(host, "watermark", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- mvcc
/** One mvcc trap (2026-12-23m slice 6)
 * — see agentts.ts mvcc(). Journal-derived per
 * name per run (mvcc-begun, mvcc-written, mvcc-read, mvcc-committed, mvcc-aborted, mvcc-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveMvccTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "MvccRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`mvcc trap ${trapId} for run ${runId} carries a non-object spec — mvcc is {name?, op, tx?, key?, data?}; nothing journaled`);
  }
  const allowed = ["name", "op", "tx", "key", "data"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `mvcc trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a mvcc trap (they would journal); nothing journaled`
      : `mvcc trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`mvcc trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`mvcc trap ${trapId} name "${name}" is secret-named — name the mvcc, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["begin", "write", "read", "commit", "abort", "status"].includes(op)) {
    return refuse(`mvcc "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["begin", "write", "read", "commit", "abort", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);

  if (op === "begin" || op === "commit" || op === "abort") {
    if (!validName(arg.tx)) return refuse(`mvcc "${name}" trap ${trapId} tx must be a non-secret name; nothing journaled`);
    if (arg.key !== undefined || arg.data !== undefined) return refuse(`mvcc "${name}" trap ${trapId} ${op} carries key/data — ${op} takes tx only; nothing journaled`);
  }
  if (op === "write") {
    if (!validName(arg.tx) || !validName(arg.key) || !validName(arg.data)) return refuse(`mvcc "${name}" trap ${trapId} tx/key/data must be non-secret names; nothing journaled`);
  }
  if (op === "read") {
    if (!validName(arg.tx) || !validName(arg.key)) return refuse(`mvcc "${name}" trap ${trapId} tx/key must be non-secret names; nothing journaled`);
    if (arg.data !== undefined) return refuse(`mvcc "${name}" trap ${trapId} read carries data — read takes tx/key only; nothing journaled`);
  }
  if (op === "status" && (arg.tx !== undefined || arg.key !== undefined || arg.data !== undefined)) return refuse(`mvcc "${name}" trap ${trapId} status carries tx/key/data — status takes none; nothing journaled`);
  const journal = host.journal(runId);
  const events = ["mvcc-begun", "mvcc-written", "mvcc-read", "mvcc-committed", "mvcc-aborted", "mvcc-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "mvcc", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`mvcc "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);

  const versions: { key: string; version: number; data: string }[] = [];
  const txs = new Map<string, { snapshot: number; state: string; writes: Map<string, string> }>();
  for (const it of (last?.items ?? []) as string[]) {
    const eq = it.indexOf("=");
    const head = it.slice(0, eq); const rest = it.slice(eq + 1);
    const at = head.lastIndexOf("@");
    const who = head.slice(0, at); const num = Number(head.slice(at + 1));
    if (rest === "committed" || rest === "aborted" || rest === "open" || rest.startsWith("open:")) {
      const writes = new Map<string, string>();
      if (rest.startsWith("open:")) for (const w of rest.slice(5).split("+")) {
        const we = w.indexOf("="); writes.set(w.slice(0, we), w.slice(we + 1));
      }
      txs.set(who, { snapshot: num, state: rest.startsWith("open") ? "open" : rest, writes });
    } else {
      versions.push({ key: who, version: num, data: rest });
    }
  }
  const latest = () => versions.reduce((a, v) => Math.max(a, v.version), 0);
  const items = () => [
    ...versions.map((v) => `${v.key}@${v.version}=${v.data}`),
    ...[...txs.entries()].map(([tx, t]) => t.state === "open" && t.writes.size
      ? `${tx}@${t.snapshot}=open:${[...t.writes.entries()].sort().map(([k, d]) => `${k}=${d}`).join("+")}`
      : `${tx}@${t.snapshot}=${t.state}`),
  ].sort();
  const openCount = () => [...txs.values()].filter((t) => t.state === "open").length;
  const openTx = (tx: string) => {
    const t = txs.get(tx);
    if (!t) return null;
    return t.state === "open" ? t : null;
  };
  let value: any; let event: string;
  if (op === "begin") {
    if (txs.has(arg.tx)) return refuse(`mvcc "${name}" trap ${trapId} transaction "${arg.tx}" already exists — begin each transaction once; nothing journaled`);
    txs.set(arg.tx, { snapshot: latest(), state: "open", writes: new Map() });
    value = { name, op, status: "begun", key: arg.tx, value: latest(), items: items(), total: versions.length, count: openCount(), changed: 1 };
    event = "mvcc-begun";
  } else if (op === "write") {
    const t = openTx(arg.tx);
    if (!t) return refuse(`mvcc "${name}" trap ${trapId} write in unknown or closed transaction "${arg.tx}" — begin it first; nothing journaled`);
    t.writes.set(arg.key, arg.data);
    value = { name, op, status: "written", key: arg.key, value: null, items: items(), total: versions.length, count: openCount(), changed: 1 };
    event = "mvcc-written";
  } else if (op === "read") {
    const t = openTx(arg.tx);
    if (!t) return refuse(`mvcc "${name}" trap ${trapId} read in unknown or closed transaction "${arg.tx}" — begin it first; nothing journaled`);
    let version: number | null = null;
    if (!t.writes.has(arg.key)) {
      for (const v of versions) if (v.key === arg.key && v.version <= t.snapshot) version = Math.max(version ?? 0, v.version);
    }
    value = { name, op, status: "read", key: arg.key, value: version, items: items(), total: versions.length, count: openCount(), changed: 0 };
    event = "mvcc-read";
  } else if (op === "commit") {
    const t = openTx(arg.tx);
    if (!t) return refuse(`mvcc "${name}" trap ${trapId} commit of unknown or closed transaction "${arg.tx}" — begin it first; nothing journaled`);
    for (const k of t.writes.keys()) {
      const clash = versions.find((v) => v.key === k && v.version > t.snapshot);
      if (clash) return refuse(`mvcc "${name}" trap ${trapId} write-write conflict on "${k}" — committed at version ${clash.version} after snapshot ${t.snapshot}; transaction stays open, nothing journaled`);
    }
    const version = t.writes.size ? latest() + 1 : t.snapshot;
    for (const [k, d] of [...t.writes.entries()].sort()) versions.push({ key: k, version, data: d });
    const changed = t.writes.size;
    t.state = "committed"; t.writes.clear();
    value = { name, op, status: "committed", key: arg.tx, value: version, items: items(), total: versions.length, count: openCount(), changed };
    event = "mvcc-committed";
  } else if (op === "abort") {
    const t = openTx(arg.tx);
    if (!t) return refuse(`mvcc "${name}" trap ${trapId} abort of unknown or closed transaction "${arg.tx}" — begin it first; nothing journaled`);
    t.state = "aborted"; t.writes.clear();
    value = { name, op, status: "aborted", key: arg.tx, value: t.snapshot, items: items(), total: versions.length, count: openCount(), changed: 1 };
    event = "mvcc-aborted";
  } else {
    value = { name, op, status: versions.length || txs.size ? "status" : "empty", key: null, value: latest(), items: items(), total: versions.length, count: openCount(), changed: 0 };
    event = "mvcc-status";
  }
  writeTrapResult(host, "mvcc", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- or-set
/** One or-set trap (2026-12-23m slice 7)
 * — see agentts.ts orSet(). Journal-derived per
 * name per run (or-set-added, or-set-removed, or-set-merged, or-set-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveOrSetTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "OrSetRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`or-set trap ${trapId} for run ${runId} carries a non-object spec — orSet is {name?, op, element?, replica?, entries?}; nothing journaled`);
  }
  const allowed = ["name", "op", "element", "replica", "entries"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `or-set trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a or-set trap (they would journal); nothing journaled`
      : `or-set trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`or-set trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`or-set trap ${trapId} name "${name}" is secret-named — name the or-set, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add", "remove", "merge", "status"].includes(op)) {
    return refuse(`or-set "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add", "remove", "merge", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);

  const validEntries = (v: any) => Array.isArray(v) && v.length >= 1 && v.length <= 64 &&
    v.every((e: any) => {
      if (typeof e !== "string") return false;
      const m = /^(!?)([A-Za-z][A-Za-z0-9_-]*)@([A-Za-z][A-Za-z0-9_-]*):([1-9]\d*)$/.exec(e);
      return !!m && !isSecretStateKey(m[2]) && !isSecretStateKey(m[3]);
    }) && new Set(v).size === v.length;
  if (op === "add") {
    if (!validName(arg.element) || !validName(arg.replica)) return refuse(`or-set "${name}" trap ${trapId} element/replica must be non-secret names; nothing journaled`);
    if (arg.entries !== undefined) return refuse(`or-set "${name}" trap ${trapId} add carries entries — add takes element/replica only; nothing journaled`);
  }
  if (op === "remove") {
    if (!validName(arg.element)) return refuse(`or-set "${name}" trap ${trapId} element must be a non-secret name; nothing journaled`);
    if (arg.replica !== undefined || arg.entries !== undefined) return refuse(`or-set "${name}" trap ${trapId} remove carries replica/entries — remove takes element only; nothing journaled`);
  }
  if (op === "merge") {
    if (!validEntries(arg.entries)) return refuse(`or-set "${name}" trap ${trapId} entries must be 1..64 distinct [!]element@replica:counter strings; nothing journaled`);
    if (arg.element !== undefined || arg.replica !== undefined) return refuse(`or-set "${name}" trap ${trapId} merge carries element/replica — merge takes entries only; nothing journaled`);
  }
  if (op === "status" && (arg.element !== undefined || arg.replica !== undefined || arg.entries !== undefined)) return refuse(`or-set "${name}" trap ${trapId} status carries element/replica/entries — status takes none; nothing journaled`);
  const journal = host.journal(runId);
  const events = ["or-set-added", "or-set-removed", "or-set-merged", "or-set-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "or-set", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`or-set "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);

  const live = new Set<string>();
  const tomb = new Set<string>();
  for (const it of (last?.items ?? []) as string[]) {
    if (it.startsWith("!")) tomb.add(it.slice(1)); else live.add(it);
  }
  const items = () => [...[...tomb].map((t) => `!${t}`), ...live].sort();
  const distinct = () => new Set([...live].map((t) => t.split("@")[0])).size;
  let value: any; let event: string;
  if (op === "add") {
    let counter = 0;
    for (const t of [...live, ...tomb]) {
      const m = /^[^@]*@([^:]*):(\d+)$/.exec(t);
      if (m && m[1] === arg.replica) counter = Math.max(counter, Number(m[2]));
    }
    counter++;
    live.add(`${arg.element}@${arg.replica}:${counter}`);
    value = { name, op, status: "added", key: arg.element, value: counter, items: items(), total: distinct(), count: live.size, changed: 1 };
    event = "or-set-added";
  } else if (op === "remove") {
    const observed = [...live].filter((t) => t.split("@")[0] === arg.element);
    if (!observed.length) return refuse(`or-set "${name}" trap ${trapId} remove of unseen element "${arg.element}" — no live tag observed; nothing journaled`);
    for (const t of observed) { live.delete(t); tomb.add(t); }
    value = { name, op, status: "removed", key: arg.element, value: observed.length, items: items(), total: distinct(), count: live.size, changed: observed.length };
    event = "or-set-removed";
  } else if (op === "merge") {
    let changed = 0;
    for (const e of arg.entries as string[]) {
      if (e.startsWith("!")) {
        const tag = e.slice(1);
        if (!tomb.has(tag)) { tomb.add(tag); changed++; }
        live.delete(tag);
      } else if (!tomb.has(e) && !live.has(e)) {
        live.add(e); changed++;
      }
    }
    value = { name, op, status: "merged", key: null, value: null, items: items(), total: distinct(), count: live.size, changed };
    event = "or-set-merged";
  } else {
    value = { name, op, status: live.size || tomb.size ? "status" : "empty", key: null, value: distinct(), items: items(), total: distinct(), count: live.size, changed: 0 };
    event = "or-set-status";
  }
  writeTrapResult(host, "or-set", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- capability-attenuation
/** One capability-attenuation trap (2026-12-23n slice 1)
 * — see agentts.ts capabilityAttenuation(). Journal-derived per
 * name per run (capability-attenuation-granted, capability-attenuation-attenuated, capability-attenuation-checked, capability-attenuation-revoked, capability-attenuation-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveCapabilityAttenuationTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "CapabilityAttenuationRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`capability-attenuation trap ${trapId} for run ${runId} carries a non-object spec — capabilityAttenuation is {name?, op, cap?, parent?, rights?, expiry?, depth?, right?, now?}; nothing journaled`);
  }
  const allowed = ["name", "op", "cap", "parent", "rights", "expiry", "depth", "right", "now"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `capability-attenuation trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a capability-attenuation trap (they would journal); nothing journaled`
      : `capability-attenuation trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`capability-attenuation trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`capability-attenuation trap ${trapId} name "${name}" is secret-named — name the capability-attenuation, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["grant", "attenuate", "check", "revoke", "status"].includes(op)) {
    return refuse(`capability-attenuation "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["grant", "attenuate", "check", "revoke", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`capability-attenuation "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "grant" || op === "attenuate") {
    if (!validName(arg.cap) || !validNames(arg.rights, 1, 16) ||
      !validInt(arg.expiry, 1, 1000000000) || !validInt(arg.depth, 0, 16))
      return refuse(`capability-attenuation "${name}" trap ${trapId} cap/rights/expiry/depth must be a non-secret cap, 1..16 distinct non-secret rights, expiry 1..1000000000, depth 0..16; nothing journaled`);
    if (op === "attenuate" && !validName(arg.parent))
      return refuse(`capability-attenuation "${name}" trap ${trapId} parent must be a non-secret name; nothing journaled`);
    if ((w = wrongOp(present(...(op === "grant" ? ["parent"] : []), "right", "now"),
      op === "grant" ? "cap/rights/expiry/depth only" : "cap/parent/rights/expiry/depth only"))) return w;
  }
  if (op === "check") {
    if (!validName(arg.cap) || !validName(arg.right) || !validInt(arg.now, 0, 1000000000))
      return refuse(`capability-attenuation "${name}" trap ${trapId} cap/right/now must be non-secret names and a tick 0..1000000000; nothing journaled`);
    if ((w = wrongOp(present("parent", "rights", "expiry", "depth"), "cap/right/now only"))) return w;
  }
  if (op === "revoke") {
    if (!validName(arg.cap))
      return refuse(`capability-attenuation "${name}" trap ${trapId} cap must be a non-secret name; nothing journaled`);
    if ((w = wrongOp(present("parent", "rights", "expiry", "depth", "right", "now"), "cap only"))) return w;
  }
  if (op === "status" && (w = wrongOp(present("cap", "parent", "rights", "expiry", "depth", "right", "now"), "none"))) return w;
  const journal = host.journal(runId);
  const events = ["capability-attenuation-granted", "capability-attenuation-attenuated", "capability-attenuation-checked", "capability-attenuation-revoked", "capability-attenuation-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "capability-attenuation", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`capability-attenuation "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  interface Cap { revoked: boolean; parent: string; expiry: number; depth: number; rights: string[] }
  const caps = new Map<string, Cap>();
  for (const it of (last?.items ?? []) as string[]) {
    const revoked = it.startsWith("!");
    const [cap, parent, expiry, depth, rights] = (revoked ? it.slice(1) : it).split("|");
    caps.set(cap, { revoked, parent, expiry: Number(expiry), depth: Number(depth), rights: rights.split("+") });
  }
  const items = () => [...caps.entries()]
    .map(([cap, c]) => `${c.revoked ? "!" : ""}${cap}|${c.parent}|${c.expiry}|${c.depth}|${[...c.rights].sort().join("+")}`).sort();
  const live = () => [...caps.values()].filter((c) => !c.revoked);
  const totals = () => ({ total: live().length, count: live().reduce((a, c) => a + c.rights.length, 0) });
  if (op === "grant" || op === "attenuate") {
    if (caps.has(arg.cap))
      return refuse(`capability-attenuation "${name}" trap ${trapId} cap "${arg.cap}" already exists — capability names are minted once; nothing journaled`);
    if (op === "attenuate") {
      const parent = caps.get(arg.parent);
      if (!parent || parent.revoked)
        return refuse(`capability-attenuation "${name}" trap ${trapId} parent "${arg.parent}" is unknown or revoked — attenuate from a live capability; nothing journaled`);
      const widened = (arg.rights as string[]).filter((r) => !parent.rights.includes(r));
      if (widened.length)
        return refuse(`capability-attenuation "${name}" trap ${trapId} attenuate widens rights [${widened.join(",")}] beyond parent "${arg.parent}" — child rights must be a subset; nothing journaled`);
      if (arg.expiry > parent.expiry)
        return refuse(`capability-attenuation "${name}" trap ${trapId} attenuate widens expiry ${arg.expiry} past parent "${arg.parent}" expiry ${parent.expiry}; nothing journaled`);
      if (arg.depth >= parent.depth)
        return refuse(`capability-attenuation "${name}" trap ${trapId} attenuate depth ${arg.depth} is not below parent "${arg.parent}" depth ${parent.depth} — delegation depth must shrink; nothing journaled`);
    }
    caps.set(arg.cap, { revoked: false, parent: op === "grant" ? "-" : arg.parent,
      expiry: arg.expiry, depth: arg.depth, rights: [...arg.rights] });
    value = { name, op, status: op === "grant" ? "granted" : "attenuated", key: arg.cap,
      value: arg.depth, items: items(), ...totals(), changed: 1 };
    event = op === "grant" ? "capability-attenuation-granted" : "capability-attenuation-attenuated";
  } else if (op === "check") {
    const cap = caps.get(arg.cap);
    if (!cap || cap.revoked)
      return refuse(`capability-attenuation "${name}" trap ${trapId} check of unknown or revoked cap "${arg.cap}"; nothing journaled`);
    if (!cap.rights.includes(arg.right))
      return refuse(`capability-attenuation "${name}" trap ${trapId} cap "${arg.cap}" does not carry right "${arg.right}"; nothing journaled`);
    if (arg.now > cap.expiry)
      return refuse(`capability-attenuation "${name}" trap ${trapId} cap "${arg.cap}" expired at ${cap.expiry}, checked at ${arg.now} — expired use refused; nothing journaled`);
    value = { name, op, status: "checked", key: arg.cap, value: cap.expiry - arg.now,
      items: items(), ...totals(), changed: 0 };
    event = "capability-attenuation-checked";
  } else if (op === "revoke") {
    const cap = caps.get(arg.cap);
    if (!cap || cap.revoked)
      return refuse(`capability-attenuation "${name}" trap ${trapId} revoke of unknown or revoked cap "${arg.cap}"; nothing journaled`);
    let changed = 0;
    const queue = [arg.cap as string];
    while (queue.length) {
      const cur = queue.shift()!;
      const c = caps.get(cur)!;
      if (!c.revoked) { c.revoked = true; changed++; }
      for (const [k, v] of caps) if (v.parent === cur && !v.revoked) queue.push(k);
    }
    value = { name, op, status: "revoked", key: arg.cap, value: changed,
      items: items(), ...totals(), changed };
    event = "capability-attenuation-revoked";
  } else {
    value = { name, op, status: caps.size ? "status" : "empty", key: null,
      value: totals().total, items: items(), ...totals(), changed: 0 };
    event = "capability-attenuation-status";
  }
  writeTrapResult(host, "capability-attenuation", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- hash-chain-audit
/** One hash-chain-audit trap (2026-12-23n slice 2)
 * — see agentts.ts hashChainAudit(). Journal-derived per
 * name per run (hash-chain-audit-appended, hash-chain-audit-verified, hash-chain-audit-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveHashChainAuditTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "HashChainAuditRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`hash-chain-audit trap ${trapId} for run ${runId} carries a non-object spec — hashChainAudit is {name?, op, payload?, entries?}; nothing journaled`);
  }
  const allowed = ["name", "op", "payload", "entries"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `hash-chain-audit trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a hash-chain-audit trap (they would journal); nothing journaled`
      : `hash-chain-audit trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`hash-chain-audit trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`hash-chain-audit trap ${trapId} name "${name}" is secret-named — name the hash-chain-audit, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["append", "verify", "status"].includes(op)) {
    return refuse(`hash-chain-audit "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["append", "verify", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`hash-chain-audit "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  const validEntries = (v: any) => Array.isArray(v) && v.length >= 1 && v.length <= 64 &&
    v.every((e: any) => {
      if (typeof e !== "string") return false;
      const m = /^([1-9]\d*):([0-9a-f]{16}):([A-Za-z][A-Za-z0-9_-]*)$/.exec(e);
      return !!m && !isSecretStateKey(m[3]);
    });
  if (op === "append") {
    if (!validName(arg.payload))
      return refuse(`hash-chain-audit "${name}" trap ${trapId} payload must be a non-secret name; nothing journaled`);
    if ((w = wrongOp(present("entries"), "payload only"))) return w;
  }
  if (op === "verify") {
    if (arg.entries !== undefined && !validEntries(arg.entries))
      return refuse(`hash-chain-audit "${name}" trap ${trapId} entries must be 1..64 seq:hash16:payload strings; nothing journaled`);
    if ((w = wrongOp(present("payload"), "entries only"))) return w;
  }
  if (op === "status" && (w = wrongOp(present("payload", "entries"), "none"))) return w;
  const journal = host.journal(runId);
  const events = ["hash-chain-audit-appended", "hash-chain-audit-verified", "hash-chain-audit-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "hash-chain-audit", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`hash-chain-audit "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  interface Rec { seq: number; hash: string; prev: string; payload: string }
  const recs: Rec[] = ((last?.items ?? []) as string[]).map((it) => {
    const [seq, hash, prev, payload] = it.split(":");
    return { seq: Number(seq), hash, prev, payload };
  });
  const GENESIS = "0000000000000000";
  const hashOf = (prev: string, payload: string) => sha256Hex(`${prev}:${payload}`).slice(0, 16);
  const items = () => recs.map((r) => `${r.seq}:${r.hash}:${r.prev}:${r.payload}`);
  const head = () => (recs.length ? recs[recs.length - 1].hash : null);
  if (op === "append") {
    const prev = head() ?? GENESIS;
    const rec = { seq: recs.length + 1, hash: hashOf(prev, arg.payload), prev, payload: arg.payload };
    recs.push(rec);
    value = { name, op, status: "appended", key: arg.payload, value: rec.seq,
      items: items(), total: recs.length, count: recs.length, changed: 1 };
    event = "hash-chain-audit-appended";
  } else if (op === "verify") {
    const entries = (arg.entries as string[] | undefined)?.map((e) => {
      const [seq, hash, payload] = e.split(":");
      return { seq: Number(seq), hash, payload };
    }) ?? recs.map((r) => ({ seq: r.seq, hash: r.hash, payload: r.payload }));
    const seen = new Set<number>();
    let prev = GENESIS;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (seen.has(e.seq))
        return refuse(`hash-chain-audit "${name}" trap ${trapId} verify fork at seq ${e.seq} — duplicate sequence, two records claim one position; nothing journaled`);
      seen.add(e.seq);
      if (e.seq !== i + 1)
        return refuse(`hash-chain-audit "${name}" trap ${trapId} verify gap at position ${i + 1} — entry carries seq ${e.seq}, the chain is not contiguous from genesis; nothing journaled`);
      const expect = hashOf(prev, e.payload);
      if (e.hash !== expect)
        return refuse(`hash-chain-audit "${name}" trap ${trapId} verify tamper at seq ${e.seq} — hash ${e.hash} does not recompute from prev ${prev} and payload "${e.payload}" (expected ${expect}); nothing journaled`);
      const journaled = recs[e.seq - 1];
      if (journaled && journaled.hash !== e.hash)
        return refuse(`hash-chain-audit "${name}" trap ${trapId} verify fork at seq ${e.seq} — entry hash ${e.hash} disagrees with the journaled chain head record ${journaled.hash}; nothing journaled`);
      prev = e.hash;
    }
    value = { name, op, status: entries.length ? "verified" : "empty", key: head(),
      value: entries.length, items: items(), total: recs.length, count: recs.length, changed: 0 };
    event = "hash-chain-audit-verified";
  } else {
    value = { name, op, status: recs.length ? "status" : "empty", key: head(),
      value: recs.length, items: items(), total: recs.length, count: recs.length, changed: 0 };
    event = "hash-chain-audit-status";
  }
  writeTrapResult(host, "hash-chain-audit", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- policy-decision
/** One policy-decision trap (2026-12-23n slice 3)
 * — see agentts.ts policyDecision(). Journal-derived per
 * name per run (policy-decision-added, policy-decision-evaluated, policy-decision-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolvePolicyDecisionTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "PolicyDecisionRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`policy-decision trap ${trapId} for run ${runId} carries a non-object spec — policyDecision is {name?, op, rule?, effect?, action?, attr?, value?, obligations?, attrs?}; nothing journaled`);
  }
  const allowed = ["name", "op", "rule", "effect", "action", "attr", "value", "obligations", "attrs"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `policy-decision trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a policy-decision trap (they would journal); nothing journaled`
      : `policy-decision trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`policy-decision trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`policy-decision trap ${trapId} name "${name}" is secret-named — name the policy-decision, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add", "evaluate", "status"].includes(op)) {
    return refuse(`policy-decision "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add", "evaluate", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`policy-decision "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  const validAttrs = (v: any) => Array.isArray(v) && v.length >= 1 && v.length <= 16 &&
    v.every((e: any) => {
      if (typeof e !== "string") return false;
      const m = /^([A-Za-z][A-Za-z0-9_-]*)=([A-Za-z][A-Za-z0-9_-]*)$/.exec(e);
      return !!m && !isSecretStateKey(m[1]) && !isSecretStateKey(m[2]);
    }) && new Set(v.map((e: string) => e.split("=")[0])).size === v.length;
  if (op === "add") {
    if (!validName(arg.rule) || !["allow", "deny"].includes(arg.effect) ||
      !validName(arg.action) || !validName(arg.attr) || !validName(arg.value) ||
      (arg.obligations !== undefined && !validNames(arg.obligations, 0, 8)))
      return refuse(`policy-decision "${name}" trap ${trapId} rule/effect/action/attr/value/obligations must be non-secret names, effect allow or deny, obligations 0..8 distinct; nothing journaled`);
    if ((w = wrongOp(present("attrs"), "rule/effect/action/attr/value/obligations only"))) return w;
  }
  if (op === "evaluate") {
    if (!validName(arg.action) || !validAttrs(arg.attrs))
      return refuse(`policy-decision "${name}" trap ${trapId} action/attrs must be a non-secret action and 1..16 distinct attr=value pairs; nothing journaled`);
    if ((w = wrongOp(present("rule", "effect", "attr", "value", "obligations"), "action/attrs only"))) return w;
  }
  if (op === "status" && (w = wrongOp(present("rule", "effect", "action", "attr", "value", "obligations", "attrs"), "none"))) return w;
  const journal = host.journal(runId);
  const events = ["policy-decision-added", "policy-decision-evaluated", "policy-decision-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "policy-decision", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`policy-decision "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  interface Rule { rule: string; effect: string; action: string; attr: string; value: string; obligations: string[] }
  const rules: Rule[] = ((last?.items ?? []) as string[]).map((it) => {
    const [rule, effect, action, pair, obs] = it.split("|");
    const [attr, value] = pair.split("=");
    return { rule, effect, action, attr, value, obligations: obs === "-" ? [] : obs.split("+") };
  });
  const items = () => rules.map((r) =>
    `${r.rule}|${r.effect}|${r.action}|${r.attr}=${r.value}|${[...r.obligations].sort().join("+") || "-"}`).sort();
  const totals = () => ({ total: rules.length, count: new Set(rules.map((r) => r.action)).size });
  if (op === "add") {
    if (rules.some((r) => r.rule === arg.rule))
      return refuse(`policy-decision "${name}" trap ${trapId} rule "${arg.rule}" already exists — rule names are registered once; nothing journaled`);
    rules.push({ rule: arg.rule, effect: arg.effect, action: arg.action, attr: arg.attr,
      value: arg.value, obligations: [...(arg.obligations ?? [])] });
    value = { name, op, status: "added", key: arg.rule, value: 1,
      items: items(), ...totals(), changed: 1, obligations: [...(arg.obligations ?? [])].sort() };
    event = "policy-decision-added";
  } else if (op === "evaluate") {
    const forAction = rules.filter((r) => r.action === arg.action);
    if (!forAction.length)
      return refuse(`policy-decision "${name}" trap ${trapId} evaluate unknown action "${arg.action}" — no rule covers it; nothing journaled`);
    const known = new Set(forAction.map((r) => r.attr));
    const presented = new Map((arg.attrs as string[]).map((e) => {
      const [k, v] = e.split("="); return [k, v] as [string, string];
    }));
    for (const k of presented.keys())
      if (!known.has(k))
        return refuse(`policy-decision "${name}" trap ${trapId} evaluate unknown attribute "${k}" for action "${arg.action}" — no rule for the action knows it; nothing journaled`);
    const matching = forAction.filter((r) => presented.get(r.attr) === r.value);
    const denies = matching.filter((r) => r.effect === "deny");
    const allows = matching.filter((r) => r.effect === "allow");
    const deciding = denies.length ? denies : allows;
    value = { name, op, status: denies.length ? "denied" : allows.length ? "allowed" : "denied",
      key: arg.action, value: deciding.length, items: items(), ...totals(), changed: 0,
      obligations: [...new Set(deciding.flatMap((r) => r.obligations))].sort() };
    event = "policy-decision-evaluated";
  } else {
    value = { name, op, status: rules.length ? "status" : "empty", key: null,
      value: rules.length, items: items(), ...totals(), changed: 0, obligations: [] };
    event = "policy-decision-status";
  }
  writeTrapResult(host, "policy-decision", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- edf-scheduler
/** One edf-scheduler trap (2026-12-23n slice 4)
 * — see agentts.ts edfScheduler(). Journal-derived per
 * name per run (edf-scheduler-submitted, edf-scheduler-completed, edf-scheduler-next, edf-scheduler-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveEdfSchedulerTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "EdfSchedulerRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`edf-scheduler trap ${trapId} for run ${runId} carries a non-object spec — edfScheduler is {name?, op, job?, deadline?, duration?, now?}; nothing journaled`);
  }
  const allowed = ["name", "op", "job", "deadline", "duration", "now"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `edf-scheduler trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a edf-scheduler trap (they would journal); nothing journaled`
      : `edf-scheduler trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`edf-scheduler trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`edf-scheduler trap ${trapId} name "${name}" is secret-named — name the edf-scheduler, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["submit", "complete", "next", "status"].includes(op)) {
    return refuse(`edf-scheduler "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["submit", "complete", "next", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`edf-scheduler "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "submit") {
    if (!validName(arg.job) || !validInt(arg.deadline, 1, 1000000000) ||
      !validInt(arg.duration, 1, 1000000) || !validInt(arg.now, 0, 1000000000))
      return refuse(`edf-scheduler "${name}" trap ${trapId} job/deadline/duration/now must be a non-secret job, deadline 1..1000000000, duration 1..1000000, now 0..1000000000; nothing journaled`);
    if (arg.deadline <= arg.now)
      return refuse(`edf-scheduler "${name}" trap ${trapId} job "${arg.job}" deadline ${arg.deadline} is not after now ${arg.now}; nothing journaled`);
  }
  if (op === "complete") {
    if (!validName(arg.job))
      return refuse(`edf-scheduler "${name}" trap ${trapId} job must be a non-secret name; nothing journaled`);
    if ((w = wrongOp(present("deadline", "duration", "now"), "job only"))) return w;
  }
  if (op === "next") {
    if (!validInt(arg.now, 0, 1000000000))
      return refuse(`edf-scheduler "${name}" trap ${trapId} now must be a tick 0..1000000000; nothing journaled`);
    if ((w = wrongOp(present("job", "deadline", "duration"), "now only"))) return w;
  }
  if (op === "status" && (w = wrongOp(present("job", "deadline", "duration", "now"), "none"))) return w;
  const journal = host.journal(runId);
  const events = ["edf-scheduler-submitted", "edf-scheduler-completed", "edf-scheduler-next", "edf-scheduler-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "edf-scheduler", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`edf-scheduler "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  interface Job { done: boolean; job: string; deadline: number; duration: number; seq: number }
  const jobs: Job[] = ((last?.items ?? []) as string[]).map((it) => {
    const done = it.startsWith("!");
    const [job, deadline, duration, seq] = (done ? it.slice(1) : it).split("|");
    return { done, job, deadline: Number(deadline), duration: Number(duration), seq: Number(seq) };
  });
  const byEdf = (a: Job, b: Job) => a.deadline - b.deadline || a.seq - b.seq;
  const items = () => [...jobs].sort(byEdf)
    .map((j) => `${j.done ? "!" : ""}${j.job}|${j.deadline}|${j.duration}|${j.seq}`);
  const pending = () => jobs.filter((j) => !j.done);
  const totals = () => ({ total: pending().length,
    count: pending().reduce((a, j) => a + j.duration, 0) });
  if (op === "submit") {
    if (jobs.some((j) => j.job === arg.job))
      return refuse(`edf-scheduler "${name}" trap ${trapId} duplicate job "${arg.job}" — job names are submitted once; nothing journaled`);
    const candidate: Job = { done: false, job: arg.job, deadline: arg.deadline,
      duration: arg.duration, seq: jobs.length + 1 };
    let t = arg.now as number;
    for (const j of [...pending(), candidate].sort(byEdf)) {
      t += j.duration;
      if (t > j.deadline)
        return refuse(`edf-scheduler "${name}" trap ${trapId} submit "${arg.job}" is infeasible — EDF from ${arg.now} finishes "${j.job}" at ${t}, past its deadline ${j.deadline}; nothing journaled`);
    }
    jobs.push(candidate);
    value = { name, op, status: "submitted", key: arg.job, value: arg.deadline,
      items: items(), ...totals(), changed: 1 };
    event = "edf-scheduler-submitted";
  } else if (op === "complete") {
    const job = jobs.find((j) => j.job === arg.job && !j.done);
    if (!job)
      return refuse(`edf-scheduler "${name}" trap ${trapId} complete of unknown or completed job "${arg.job}"; nothing journaled`);
    job.done = true;
    value = { name, op, status: "completed", key: arg.job, value: job.duration,
      items: items(), ...totals(), changed: 1 };
    event = "edf-scheduler-completed";
  } else if (op === "next") {
    const next = [...pending()].sort(byEdf)[0];
    if (!next)
      return refuse(`edf-scheduler "${name}" trap ${trapId} next on an empty schedule — no pending job; nothing journaled`);
    value = { name, op, status: "next", key: next.job, value: next.deadline - arg.now,
      items: items(), ...totals(), changed: 0 };
    event = "edf-scheduler-next";
  } else {
    value = { name, op, status: jobs.length ? "status" : "empty", key: null,
      value: totals().total, items: items(), ...totals(), changed: 0 };
    event = "edf-scheduler-status";
  }
  writeTrapResult(host, "edf-scheduler", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- weighted-fair-queue
/** One weighted-fair-queue trap (2026-12-23n slice 5)
 * — see agentts.ts weightedFairQueue(). Journal-derived per
 * name per run (weighted-fair-queue-enqueued, weighted-fair-queue-dequeued, weighted-fair-queue-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveWeightedFairQueueTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "WeightedFairQueueRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`weighted-fair-queue trap ${trapId} for run ${runId} carries a non-object spec — weightedFairQueue is {name?, op, queue?, weight?, item?, size?}; nothing journaled`);
  }
  const allowed = ["name", "op", "queue", "weight", "item", "size"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `weighted-fair-queue trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a weighted-fair-queue trap (they would journal); nothing journaled`
      : `weighted-fair-queue trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`weighted-fair-queue trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`weighted-fair-queue trap ${trapId} name "${name}" is secret-named — name the weighted-fair-queue, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["enqueue", "dequeue", "status"].includes(op)) {
    return refuse(`weighted-fair-queue "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["enqueue", "dequeue", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`weighted-fair-queue "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "enqueue") {
    if (!validName(arg.queue) || !validInt(arg.weight, 1, 1000) ||
      !validName(arg.item) || !validInt(arg.size, 1, 1000000))
      return refuse(`weighted-fair-queue "${name}" trap ${trapId} queue/weight/item/size must be non-secret names, weight 1..1000, size 1..1000000; nothing journaled`);
  }
  if (op === "dequeue") {
    if (arg.queue !== undefined && !validName(arg.queue))
      return refuse(`weighted-fair-queue "${name}" trap ${trapId} queue must be a non-secret name; nothing journaled`);
    if ((w = wrongOp(present("weight", "item", "size"), "queue only"))) return w;
  }
  if (op === "status" && (w = wrongOp(present("queue", "weight", "item", "size"), "none"))) return w;
  const journal = host.journal(runId);
  const events = ["weighted-fair-queue-enqueued", "weighted-fair-queue-dequeued", "weighted-fair-queue-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "weighted-fair-queue", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`weighted-fair-queue "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  interface Q { queue: string; weight: number; vfinish: number }
  interface It { seq: number; queue: string; item: string; size: number; finish: number }
  const queues = new Map<string, Q>();
  const pending: It[] = [];
  for (const it of (last?.items ?? []) as string[]) {
    const parts = it.split("|");
    if (parts[0] === "Q") queues.set(parts[1],
      { queue: parts[1], weight: Number(parts[2]), vfinish: Number(parts[3]) });
    else pending.push({ seq: Number(parts[1]), queue: parts[2], item: parts[3],
      size: Number(parts[4]), finish: Number(parts[5]) });
  }
  const items = () => [
    ...pending.map((i) => `I|${i.seq}|${i.queue}|${i.item}|${i.size}|${i.finish}`),
    ...[...queues.values()].map((q) => `Q|${q.queue}|${q.weight}|${q.vfinish}`),
  ].sort();
  const totals = () => ({ total: pending.length, count: queues.size });
  if (op === "enqueue") {
    const existing = queues.get(arg.queue);
    if (existing && existing.weight !== arg.weight)
      return refuse(`weighted-fair-queue "${name}" trap ${trapId} queue "${arg.queue}" weight is fixed at ${existing.weight}, enqueue carries ${arg.weight}; nothing journaled`);
    if ((arg.size * 1000) % arg.weight !== 0)
      return refuse(`weighted-fair-queue "${name}" trap ${trapId} size ${arg.size} at weight ${arg.weight} has no exact milli finish tag — size*1000 must divide by weight; nothing journaled`);
    if (pending.some((i) => i.item === arg.item))
      return refuse(`weighted-fair-queue "${name}" trap ${trapId} duplicate pending item "${arg.item}"; nothing journaled`);
    const q = existing ?? { queue: arg.queue, weight: arg.weight, vfinish: 0 };
    const vtime = pending.length ? Math.min(...pending.map((i) => i.finish)) : 0;
    const finish = Math.max(q.vfinish, vtime) + (arg.size * 1000) / arg.weight;
    q.vfinish = finish;
    queues.set(arg.queue, q);
    pending.push({ seq: (last?.seqHigh ?? 0) + 1, queue: arg.queue, item: arg.item,
      size: arg.size, finish });
    value = { name, op, status: "enqueued", key: arg.item, value: finish,
      items: items(), ...totals(), changed: 1, seqHigh: (last?.seqHigh ?? 0) + 1 };
    event = "weighted-fair-queue-enqueued";
  } else if (op === "dequeue") {
    if (arg.queue !== undefined && !queues.has(arg.queue))
      return refuse(`weighted-fair-queue "${name}" trap ${trapId} dequeue of unknown queue "${arg.queue}"; nothing journaled`);
    const candidates = pending.filter((i) => arg.queue === undefined || i.queue === arg.queue)
      .sort((a, b) => a.finish - b.finish || a.seq - b.seq);
    if (!candidates.length)
      return refuse(`weighted-fair-queue "${name}" trap ${trapId} dequeue from an empty ${arg.queue ? `queue "${arg.queue}"` : "weighted-fair-queue"}; nothing journaled`);
    const out = candidates[0];
    pending.splice(pending.indexOf(out), 1);
    value = { name, op, status: "dequeued", key: out.item, value: out.finish,
      items: items(), ...totals(), changed: 1, seqHigh: last?.seqHigh ?? 0 };
    event = "weighted-fair-queue-dequeued";
  } else {
    value = { name, op, status: queues.size ? "status" : "empty", key: null,
      value: pending.length, items: items(), ...totals(), changed: 0,
      seqHigh: last?.seqHigh ?? 0 };
    event = "weighted-fair-queue-status";
  }
  writeTrapResult(host, "weighted-fair-queue", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- a-star-planner
/** One a-star-planner trap (2026-12-23n slice 6)
 * — see agentts.ts aStarPlanner(). Journal-derived per
 * name per run (a-star-planner-planned, a-star-planner-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveAStarPlannerTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "AStarPlannerRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`a-star-planner trap ${trapId} for run ${runId} carries a non-object spec — aStarPlanner is {name?, op, edges?, heuristic?, start?, goal?}; nothing journaled`);
  }
  const allowed = ["name", "op", "edges", "heuristic", "start", "goal"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `a-star-planner trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a a-star-planner trap (they would journal); nothing journaled`
      : `a-star-planner trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`a-star-planner trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`a-star-planner trap ${trapId} name "${name}" is secret-named — name the a-star-planner, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["plan", "status"].includes(op)) {
    return refuse(`a-star-planner "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["plan", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`a-star-planner "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  const validEdges = (v: any) => Array.isArray(v) && v.length >= 1 && v.length <= 64 &&
    v.every((e: any) => {
      if (typeof e !== "string") return false;
      const m = /^([A-Za-z][A-Za-z0-9_-]*)>([A-Za-z][A-Za-z0-9_-]*):([1-9]\d*)$/.exec(e);
      return !!m && Number(m[3]) <= 1000 && !isSecretStateKey(m[1]) && !isSecretStateKey(m[2]);
    });
  const validHeuristic = (v: any) => Array.isArray(v) && v.length <= 64 &&
    v.every((e: any) => {
      if (typeof e !== "string") return false;
      const m = /^([A-Za-z][A-Za-z0-9_-]*)=(0|[1-9]\d*)$/.exec(e);
      return !!m && Number(m[2]) <= 1000000 && !isSecretStateKey(m[1]);
    }) && new Set(v.map((e: string) => e.split("=")[0])).size === v.length;
  if (op === "plan") {
    if (!validEdges(arg.edges) ||
      (arg.heuristic !== undefined && !validHeuristic(arg.heuristic)) ||
      !validName(arg.start) || !validName(arg.goal))
      return refuse(`a-star-planner "${name}" trap ${trapId} edges/heuristic/start/goal must be 1..64 from>to:cost edges, node=value heuristic, non-secret start/goal; nothing journaled`);
  }
  if (op === "status" && (w = wrongOp(present("edges", "heuristic", "start", "goal"), "none"))) return w;
  const journal = host.journal(runId);
  const events = ["a-star-planner-planned", "a-star-planner-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "a-star-planner", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`a-star-planner "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  if (op === "status") {
    value = last
      ? { name, op, status: "status", key: last.key ?? null, value: last.value ?? null,
          items: last.items ?? [], total: last.total ?? 0, count: last.count ?? 0, changed: 0 }
      : { name, op, status: "empty", key: null, value: null, items: [], total: 0, count: 0, changed: 0 };
    event = "a-star-planner-status";
  } else {
    interface Edge { from: string; to: string; cost: number }
    const edges: Edge[] = (arg.edges as string[]).map((e) => {
      const m = /^([^>]+)>([^:]+):(\d+)$/.exec(e)!;
      return { from: m[1], to: m[2], cost: Number(m[3]) };
    });
    const seenEdge = new Set<string>();
    for (const e of edges) {
      if (e.from === e.to)
        return refuse(`a-star-planner "${name}" trap ${trapId} self edge "${e.from}>${e.to}" — a node does not edge to itself; nothing journaled`);
      const k = `${e.from}>${e.to}`;
      if (seenEdge.has(k))
        return refuse(`a-star-planner "${name}" trap ${trapId} duplicate edge "${k}" — one cost per directed edge; nothing journaled`);
      seenEdge.add(k);
    }
    const nodes = new Set(edges.flatMap((e) => [e.from, e.to]));
    if (!nodes.has(arg.start))
      return refuse(`a-star-planner "${name}" trap ${trapId} unknown start "${arg.start}" — not a graph node; nothing journaled`);
    if (!nodes.has(arg.goal))
      return refuse(`a-star-planner "${name}" trap ${trapId} unknown goal "${arg.goal}" — not a graph node; nothing journaled`);
    if (arg.start === arg.goal)
      return refuse(`a-star-planner "${name}" trap ${trapId} start equals goal "${arg.start}" — nothing to plan; nothing journaled`);
    const h = new Map<string, number>((arg.heuristic as string[] | undefined ?? []).map((e) => {
      const [node, v] = e.split("="); return [node, Number(v)] as [string, number];
    }));
    const hv = (node: string) => h.get(node) ?? 0;
    if (hv(arg.goal) !== 0)
      return refuse(`a-star-planner "${name}" trap ${trapId} inadmissible heuristic — h(goal "${arg.goal}") is ${hv(arg.goal)}, must be 0; nothing journaled`);
    for (const e of edges)
      if (hv(e.from) > e.cost + hv(e.to))
        return refuse(`a-star-planner "${name}" trap ${trapId} inadmissible heuristic — h("${e.from}")=${hv(e.from)} exceeds cost ${e.cost} + h("${e.to}")=${hv(e.to)} on edge ${e.from}>${e.to}; nothing journaled`);
    const adj = new Map<string, Edge[]>();
    for (const e of edges) adj.set(e.from, [...(adj.get(e.from) ?? []), e]);
    const gScore = new Map<string, number>([[arg.start, 0]]);
    const came = new Map<string, string>();
    const open = new Set<string>([arg.start]);
    const closed = new Set<string>();
    let expanded = 0;
    while (open.size) {
      const cur = [...open].sort((a, b) =>
        (gScore.get(a)! + hv(a)) - (gScore.get(b)! + hv(b)) ||
        hv(a) - hv(b) || (a < b ? -1 : 1))[0];
      open.delete(cur);
      if (closed.has(cur)) continue;
      closed.add(cur);
      expanded++;
      if (cur === arg.goal) break;
      for (const e of adj.get(cur) ?? []) {
        const g = gScore.get(cur)! + e.cost;
        if (g < (gScore.get(e.to) ?? Infinity)) {
          gScore.set(e.to, g);
          came.set(e.to, cur);
          open.add(e.to);
        }
      }
    }
    if (!closed.has(arg.goal))
      return refuse(`a-star-planner "${name}" trap ${trapId} goal "${arg.goal}" is unreachable from start "${arg.start}"; nothing journaled`);
    const path = [arg.goal as string];
    while (path[0] !== arg.start) path.unshift(came.get(path[0])!);
    value = { name, op, status: "planned", key: arg.goal, value: gScore.get(arg.goal),
      items: path, total: path.length, count: expanded, changed: 1 };
    event = "a-star-planner-planned";
  }
  writeTrapResult(host, "a-star-planner", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- topological-plan
/** One topological-plan trap (2026-12-23n slice 7)
 * — see agentts.ts topologicalPlan(). Journal-derived per
 * name per run (topological-plan-edge-added, topological-plan-planned, topological-plan-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveTopologicalPlanTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "TopologicalPlanRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`topological-plan trap ${trapId} for run ${runId} carries a non-object spec — topologicalPlan is {name?, op, from?, to?, node?}; nothing journaled`);
  }
  const allowed = ["name", "op", "from", "to", "node"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `topological-plan trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a topological-plan trap (they would journal); nothing journaled`
      : `topological-plan trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`topological-plan trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`topological-plan trap ${trapId} name "${name}" is secret-named — name the topological-plan, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["addEdge", "plan", "status"].includes(op)) {
    return refuse(`topological-plan "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["addEdge", "plan", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`topological-plan "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "addEdge") {
    if (!validName(arg.from) || !validName(arg.to))
      return refuse(`topological-plan "${name}" trap ${trapId} from/to must be non-secret names; nothing journaled`);
    if ((w = wrongOp(present("node"), "from/to only"))) return w;
  }
  if (op === "plan" && (w = wrongOp(present("from", "to", "node"), "none"))) return w;
  if (op === "status") {
    if (arg.node !== undefined && !validName(arg.node))
      return refuse(`topological-plan "${name}" trap ${trapId} node must be a non-secret name; nothing journaled`);
    if ((w = wrongOp(present("from", "to"), "node only"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["topological-plan-edge-added", "topological-plan-planned", "topological-plan-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "topological-plan", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`topological-plan "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  const edges: string[] = [...((last?.edges ?? []) as string[])];
  const nodesOf = () => new Set(edges.flatMap((e) => e.split(">")));
  const order = (): string[] => {
    const nodes = nodesOf();
    const indeg = new Map<string, number>([...nodes].map((n) => [n, 0]));
    const adj = new Map<string, string[]>();
    for (const e of edges) {
      const [from, to] = e.split(">");
      indeg.set(to, indeg.get(to)! + 1);
      adj.set(from, [...(adj.get(from) ?? []), to].sort());
    }
    const ready = [...nodes].filter((n) => indeg.get(n) === 0).sort();
    const out: string[] = [];
    while (ready.length) {
      const cur = ready.shift()!;
      out.push(cur);
      for (const nxt of adj.get(cur) ?? []) {
        indeg.set(nxt, indeg.get(nxt)! - 1);
        if (indeg.get(nxt) === 0) { ready.push(nxt); ready.sort(); }
      }
    }
    return out;
  };
  if (op === "addEdge") {
    if (arg.from === arg.to)
      return refuse(`topological-plan "${name}" trap ${trapId} self-edge "${arg.from}>${arg.to}" — a node does not depend on itself; nothing journaled`);
    const edge = `${arg.from}>${arg.to}`;
    if (edges.includes(edge))
      return refuse(`topological-plan "${name}" trap ${trapId} duplicate edge "${edge}"; nothing journaled`);
    const adj = new Map<string, string[]>();
    for (const e of edges) {
      const [from, to] = e.split(">");
      adj.set(from, [...(adj.get(from) ?? []), to].sort());
    }
    const path: string[] = [];
    const visit = (cur: string): boolean => {
      path.push(cur);
      if (cur === arg.from) return true;
      for (const nxt of adj.get(cur) ?? [])
        if (!path.includes(nxt) && visit(nxt)) return true;
      path.pop();
      return false;
    };
    if (visit(arg.to))
      return refuse(`topological-plan "${name}" trap ${trapId} edge "${edge}" closes a cycle ${[...path, arg.to].join(">")} — cycle members ${[...new Set(path)].sort().join(",")}; nothing journaled`);
    edges.push(edge);
    edges.sort();
    value = { name, op, status: "added", key: edge, value: edges.length,
      items: [...edges], total: nodesOf().size, count: edges.length, changed: 1, edges: [...edges] };
    event = "topological-plan-edge-added";
  } else {
    const ord = order();
    if (op === "status" && arg.node !== undefined && !nodesOf().has(arg.node))
      return refuse(`topological-plan "${name}" trap ${trapId} status of unknown node "${arg.node}"; nothing journaled`);
    value = { name, op, status: edges.length ? (op === "plan" ? "planned" : "status") : "empty",
      key: op === "status" && arg.node !== undefined ? arg.node : null,
      value: op === "status" && arg.node !== undefined ? ord.indexOf(arg.node) + 1 : ord.length,
      items: ord, total: nodesOf().size, count: edges.length, changed: 0, edges: [...edges] };
    event = op === "plan" ? "topological-plan-planned" : "topological-plan-status";
  }
  writeTrapResult(host, "topological-plan", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- knapsack
/** One knapsack trap (2026-12-23o slice 1)
 * — see agentts.ts knapsack(). Journal-derived per
 * name per run (knapsack-item-added, knapsack-selected, knapsack-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveKnapsackTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "KnapsackRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`knapsack trap ${trapId} for run ${runId} carries a non-object spec — knapsack is {name?, op, item?, weight?, value?, capacity?}; nothing journaled`);
  }
  const allowed = ["name", "op", "item", "weight", "value", "capacity"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `knapsack trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a knapsack trap (they would journal); nothing journaled`
      : `knapsack trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`knapsack trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`knapsack trap ${trapId} name "${name}" is secret-named — name the knapsack, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["addItem", "select", "status"].includes(op)) {
    return refuse(`knapsack "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["addItem", "select", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`knapsack "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "addItem") {
    if (!validName(arg.item))
      return refuse(`knapsack "${name}" trap ${trapId} item must be a non-secret name; nothing journaled`);
    if (!validInt(arg.weight, 1, 1000))
      return refuse(`knapsack "${name}" trap ${trapId} weight ${JSON.stringify(arg.weight)?.slice(0, 40)} — weight must be a positive integer at most 1000 (non-positive weight refused); nothing journaled`);
    if (!validInt(arg.value, 1, 1000000))
      return refuse(`knapsack "${name}" trap ${trapId} value ${JSON.stringify(arg.value)?.slice(0, 40)} — value must be a positive integer at most 1000000 (non-positive value refused); nothing journaled`);
    if ((w = wrongOp(present("capacity"), "item/weight/value only"))) return w;
  }
  if (op === "select") {
    if (!validInt(arg.capacity, 0, 10000))
      return refuse(`knapsack "${name}" trap ${trapId} capacity ${JSON.stringify(arg.capacity)?.slice(0, 40)} is over-bound — capacity must be an integer 0..10000; nothing journaled`);
    if ((w = wrongOp(present("item", "weight", "value"), "capacity only"))) return w;
  }
  if (op === "status") {
    if (arg.item !== undefined && !validName(arg.item))
      return refuse(`knapsack "${name}" trap ${trapId} item must be a non-secret name; nothing journaled`);
    if ((w = wrongOp(present("weight", "value", "capacity"), "item only"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["knapsack-item-added", "knapsack-selected", "knapsack-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "knapsack", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`knapsack "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  const detail: string[] = [...((last?.detail ?? []) as string[])];
  let picks: string[] = [...((last?.picks ?? []) as string[])];
  const parse = (d: string) => { const [item, wt, val] = d.split(":"); return { item, weight: Number(wt), value: Number(val) }; };
  const names = () => detail.map((d) => parse(d).item);
  const sumW = () => detail.reduce((a, d) => a + parse(d).weight, 0);
  if (op === "addItem") {
    if (names().includes(arg.item))
      return refuse(`knapsack "${name}" trap ${trapId} duplicate item "${arg.item}"; nothing journaled`);
    if (detail.length >= 64)
      return refuse(`knapsack "${name}" trap ${trapId} already holds 64 items — item bound reached; nothing journaled`);
    detail.push(`${arg.item}:${arg.weight}:${arg.value}`);
    detail.sort();
    value = { name, op, status: "added", key: arg.item, value: arg.value,
      items: names(), total: sumW(), count: detail.length, changed: 1, picks, detail: [...detail] };
    event = "knapsack-item-added";
  } else if (op === "select") {
    if (!detail.length)
      return refuse(`knapsack "${name}" trap ${trapId} select with no items — addItem first; nothing journaled`);
    const cap = arg.capacity as number;
    // Exact 0/1 DP: dp[w] = best {value, picks} at exact weight w.
    const dp: ({ value: number; picks: string[] } | null)[] =
      Array.from({ length: cap + 1 }, () => null);
    dp[0] = { value: 0, picks: [] };
    for (const d of detail) {
      const it = parse(d);
      for (let wt = cap - it.weight; wt >= 0; wt--) {
        const prev = dp[wt];
        if (!prev) continue;
        const cand = { value: prev.value + it.value, picks: [...prev.picks, it.item].sort() };
        const cur = dp[wt + it.weight];
        if (!cur || cand.value > cur.value ||
            (cand.value === cur.value && cand.picks.join(",") < cur.picks.join(",")))
          dp[wt + it.weight] = cand;
      }
    }
    let best = dp[0]!; let used = 0;
    for (let wt = 0; wt <= cap; wt++) {
      const cell = dp[wt];
      if (!cell) continue;
      if (cell.value > best.value ||
          (cell.value === best.value && cell.picks.join(",") < best.picks.join(","))) {
        best = cell; used = wt;
      }
    }
    picks = best.picks;
    value = { name, op, status: "selected", key: `capacity-${cap}`, value: best.value,
      items: [...picks], total: used, count: detail.length, changed: 0, picks: [...picks], detail: [...detail] };
    event = "knapsack-selected";
  } else {
    if (arg.item !== undefined && !names().includes(arg.item))
      return refuse(`knapsack "${name}" trap ${trapId} status of unknown item "${arg.item}"; nothing journaled`);
    const found = arg.item !== undefined ? parse(detail.find((d) => parse(d).item === arg.item)!) : null;
    value = { name, op, status: detail.length ? "status" : "empty",
      key: arg.item ?? null,
      value: found ? found.weight : detail.reduce((a, d) => a + parse(d).value, 0),
      items: names(), total: sumW(), count: detail.length, changed: 0, picks, detail: [...detail] };
    event = "knapsack-status";
  }
  writeTrapResult(host, "knapsack", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- stable-matching
/** One stable-matching trap (2026-12-23o slice 2)
 * — see agentts.ts stableMatching(). Journal-derived per
 * name per run (stable-matching-proposed, stable-matching-ranked, stable-matching-matched, stable-matching-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveStableMatchingTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "StableMatchingRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`stable-matching trap ${trapId} for run ${runId} carries a non-object spec — stableMatching is {name?, op, agent?, receiver?, prefs?}; nothing journaled`);
  }
  const allowed = ["name", "op", "agent", "receiver", "prefs"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `stable-matching trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a stable-matching trap (they would journal); nothing journaled`
      : `stable-matching trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`stable-matching trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`stable-matching trap ${trapId} name "${name}" is secret-named — name the stable-matching, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["propose", "rank", "match", "status"].includes(op)) {
    return refuse(`stable-matching "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["propose", "rank", "match", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`stable-matching "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "propose" || op === "rank") {
    const who = op === "propose" ? "agent" : "receiver";
    if (!validName(arg[who]))
      return refuse(`stable-matching "${name}" trap ${trapId} ${who} must be a non-secret name; nothing journaled`);
    if (!validNames(arg.prefs, 1, 64))
      return refuse(`stable-matching "${name}" trap ${trapId} prefs must be a non-empty list of unique non-secret names (duplicate or empty preference list refused); nothing journaled`);
    if ((w = wrongOp(present(op === "propose" ? "receiver" : "agent"), `${who}/prefs only`))) return w;
  }
  if (op === "match" && (w = wrongOp(present("agent", "receiver", "prefs"), "none"))) return w;
  if (op === "status") {
    if (arg.agent !== undefined && !validName(arg.agent))
      return refuse(`stable-matching "${name}" trap ${trapId} agent must be a non-secret name; nothing journaled`);
    if ((w = wrongOp(present("receiver", "prefs"), "agent only"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["stable-matching-proposed", "stable-matching-ranked", "stable-matching-matched", "stable-matching-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "stable-matching", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`stable-matching "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  const proposals: string[] = [...((last?.proposals ?? []) as string[])];
  const rankings: string[] = [...((last?.rankings ?? []) as string[])];
  let pairs: string[] = [...((last?.pairs ?? []) as string[])];
  const toMap = (rows: string[]) => new Map(rows.map((r) => {
    const i = r.indexOf(":"); return [r.slice(0, i), r.slice(i + 1).split(",")] as [string, string[]];
  }));
  const base = (status: string, key: string | null, value: number | null,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: proposals.length, count: rankings.length, changed,
    pairs: [...pairs], proposals: [...proposals], rankings: [...rankings] });
  if (op === "propose" || op === "rank") {
    const rows = op === "propose" ? proposals : rankings;
    const who = op === "propose" ? arg.agent : arg.receiver;
    if (toMap(rows).has(who))
      return refuse(`stable-matching "${name}" trap ${trapId} duplicate ${op === "propose" ? "agent" : "receiver"} "${who}" — its preference list is already registered; nothing journaled`);
    if (rows.length >= 64)
      return refuse(`stable-matching "${name}" trap ${trapId} already holds 64 ${op === "propose" ? "agents" : "receivers"} — bound reached; nothing journaled`);
    rows.push(`${who}:${(arg.prefs as string[]).join(",")}`);
    rows.sort();
    pairs = [];
    value = base(op === "propose" ? "proposed" : "ranked", who, (arg.prefs as string[]).length,
      [...toMap(rows).keys()].sort(), 1);
    event = op === "propose" ? "stable-matching-proposed" : "stable-matching-ranked";
  } else if (op === "match") {
    const prop = toMap(proposals); const rank = toMap(rankings);
    if (!prop.size)
      return refuse(`stable-matching "${name}" trap ${trapId} match with no agents — propose first; nothing journaled`);
    for (const [agent, prefs] of prop)
      for (const r of prefs)
        if (!rank.has(r))
          return refuse(`stable-matching "${name}" trap ${trapId} incomplete preference lists — receiver "${r}" preferred by "${agent}" has no ranking; nothing journaled`);
    if (prop.size !== rank.size)
      return refuse(`stable-matching "${name}" trap ${trapId} incomplete preference lists — ${prop.size} agents vs ${rank.size} receivers, sides must be equal; nothing journaled`);
    for (const [receiver, prefs] of rank) {
      const missing = [...prop.keys()].filter((a) => !prefs.includes(a));
      if (missing.length)
        return refuse(`stable-matching "${name}" trap ${trapId} incomplete preference lists — ranking of "${receiver}" is missing agent "${missing.sort()[0]}"; nothing journaled`);
      const extra = prefs.filter((a) => !prop.has(a));
      if (extra.length)
        return refuse(`stable-matching "${name}" trap ${trapId} incomplete preference lists — ranking of "${receiver}" names unknown agent "${extra.sort()[0]}"; nothing journaled`);
    }
    for (const [agent, prefs] of prop)
      if (prefs.length !== rank.size)
        return refuse(`stable-matching "${name}" trap ${trapId} incomplete preference lists — agent "${agent}" ranks ${prefs.length} of ${rank.size} receivers; nothing journaled`);
    // Gale-Shapley: free agents propose in lexicographic order.
    const nextIdx = new Map([...prop.keys()].map((a) => [a, 0]));
    const heldBy = new Map<string, string>(); // receiver -> agent
    const free = [...prop.keys()].sort();
    while (free.length) {
      const agent = free.shift()!;
      const receiver = prop.get(agent)![nextIdx.get(agent)!];
      nextIdx.set(agent, nextIdx.get(agent)! + 1);
      const current = heldBy.get(receiver);
      if (current === undefined) { heldBy.set(receiver, agent); continue; }
      const order = rank.get(receiver)!;
      if (order.indexOf(agent) < order.indexOf(current)) {
        heldBy.set(receiver, agent);
        free.push(current); free.sort();
      } else { free.push(agent); free.sort(); }
    }
    pairs = [...heldBy.entries()].map(([r, a]) => `${a}>${r}`).sort();
    value = base("matched", null, pairs.length, [...pairs], 1);
    event = "stable-matching-matched";
  } else {
    const prop = toMap(proposals);
    if (arg.agent !== undefined && !prop.has(arg.agent))
      return refuse(`stable-matching "${name}" trap ${trapId} status of unknown agent "${arg.agent}"; nothing journaled`);
    const pair = arg.agent !== undefined ? pairs.find((p) => p.startsWith(`${arg.agent}>`)) : undefined;
    value = base(proposals.length || rankings.length ? "status" : "empty",
      pair ? pair.split(">")[1] : (arg.agent ?? null),
      pair ? 1 : pairs.length, [...pairs], 0);
    event = "stable-matching-status";
  }
  writeTrapResult(host, "stable-matching", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- aho-corasick
/** One aho-corasick trap (2026-12-23o slice 3)
 * — see agentts.ts ahoCorasick(). Journal-derived per
 * name per run (aho-corasick-pattern-added, aho-corasick-scanned, aho-corasick-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveAhoCorasickTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "AhoCorasickRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`aho-corasick trap ${trapId} for run ${runId} carries a non-object spec — ahoCorasick is {name?, op, pattern?, text?}; nothing journaled`);
  }
  const allowed = ["name", "op", "pattern", "text"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `aho-corasick trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a aho-corasick trap (they would journal); nothing journaled`
      : `aho-corasick trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`aho-corasick trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`aho-corasick trap ${trapId} name "${name}" is secret-named — name the aho-corasick, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["addPattern", "scan", "status"].includes(op)) {
    return refuse(`aho-corasick "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["addPattern", "scan", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`aho-corasick "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  const validPattern = (v: any) => typeof v === "string" &&
    v.length >= 1 && v.length <= 32 && /^[a-z][a-z0-9-]*$/.test(v) && !isSecretStateKey(v);
  if (op === "addPattern") {
    if (!validPattern(arg.pattern))
      return refuse(`aho-corasick "${name}" trap ${trapId} pattern must be a non-empty lowercase pattern of at most 32 chars (empty pattern refused); nothing journaled`);
    if ((w = wrongOp(present("text"), "pattern only"))) return w;
  }
  if (op === "scan") {
    if (typeof arg.text !== "string" || arg.text.length < 1 || arg.text.length > 512 ||
        !/^[a-z0-9 -]+$/.test(arg.text))
      return refuse(`aho-corasick "${name}" trap ${trapId} text must be 1..512 chars of lowercase letters, digits, spaces, and hyphens; nothing journaled`);
    if ((w = wrongOp(present("pattern"), "text only"))) return w;
  }
  if (op === "status") {
    if (arg.pattern !== undefined && !validPattern(arg.pattern))
      return refuse(`aho-corasick "${name}" trap ${trapId} pattern must be a non-empty lowercase pattern; nothing journaled`);
    if ((w = wrongOp(present("text"), "pattern only"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["aho-corasick-pattern-added", "aho-corasick-scanned", "aho-corasick-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "aho-corasick", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`aho-corasick "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  const patterns: string[] = [...((last?.patterns ?? []) as string[])];
  if (op === "addPattern") {
    if (patterns.includes(arg.pattern))
      return refuse(`aho-corasick "${name}" trap ${trapId} duplicate pattern "${arg.pattern}"; nothing journaled`);
    if (patterns.length >= 64)
      return refuse(`aho-corasick "${name}" trap ${trapId} already holds 64 patterns — pattern bound reached; nothing journaled`);
    patterns.push(arg.pattern);
    patterns.sort();
    value = { name, op, status: "added", key: arg.pattern, value: arg.pattern.length,
      items: [...patterns], total: patterns.length, count: patterns.length, changed: 1,
      patterns: [...patterns] };
    event = "aho-corasick-pattern-added";
  } else if (op === "scan") {
    if (!patterns.length)
      return refuse(`aho-corasick "${name}" trap ${trapId} scan with no patterns — addPattern first; nothing journaled`);
    // Aho-Corasick: trie nodes with failure links, one pass.
    interface Node { next: Map<string, number>; fail: number; out: string[] }
    const nodes: Node[] = [{ next: new Map(), fail: 0, out: [] }];
    for (const pat of patterns) {
      let cur = 0;
      for (const ch of pat) {
        if (!nodes[cur].next.has(ch)) {
          nodes[cur].next.set(ch, nodes.length);
          nodes.push({ next: new Map(), fail: 0, out: [] });
        }
        cur = nodes[cur].next.get(ch)!;
      }
      nodes[cur].out.push(pat);
    }
    const queue: number[] = [];
    for (const child of nodes[0].next.values()) { nodes[child].fail = 0; queue.push(child); }
    while (queue.length) {
      const cur = queue.shift()!;
      for (const [ch, child] of nodes[cur].next) {
        let f = nodes[cur].fail;
        while (f !== 0 && !nodes[f].next.has(ch)) f = nodes[f].fail;
        nodes[child].fail = nodes[f].next.get(ch) ?? 0;
        if (nodes[child].fail === child) nodes[child].fail = 0;
        nodes[child].out.push(...nodes[nodes[child].fail].out);
        queue.push(child);
      }
    }
    const text = arg.text as string;
    const found: { start: number; pat: string }[] = [];
    let state = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      while (state !== 0 && !nodes[state].next.has(ch)) state = nodes[state].fail;
      state = nodes[state].next.get(ch) ?? 0;
      for (const pat of nodes[state].out) found.push({ start: i - pat.length + 1, pat });
    }
    found.sort((a, b) => a.start - b.start || (a.pat < b.pat ? -1 : 1));
    const items = found.map((f) => `${f.pat}@${f.start}`);
    value = { name, op, status: "scanned", key: null, value: items.length,
      items, total: text.length, count: patterns.length, changed: 0,
      patterns: [...patterns] };
    event = "aho-corasick-scanned";
  } else {
    if (arg.pattern !== undefined && !patterns.includes(arg.pattern))
      return refuse(`aho-corasick "${name}" trap ${trapId} status of unknown pattern "${arg.pattern}"; nothing journaled`);
    value = { name, op, status: patterns.length ? "status" : "empty",
      key: arg.pattern ?? null,
      value: arg.pattern !== undefined ? arg.pattern.length : patterns.length,
      items: [...patterns], total: patterns.length, count: patterns.length, changed: 0,
      patterns: [...patterns] };
    event = "aho-corasick-status";
  }
  writeTrapResult(host, "aho-corasick", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- trie
/** One trie trap (2026-12-23o slice 4)
 * — see agentts.ts trie(). Journal-derived per
 * name per run (trie-inserted, trie-completed, trie-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveTrieTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "TrieRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`trie trap ${trapId} for run ${runId} carries a non-object spec — trie is {name?, op, term?, prefix?, limit?}; nothing journaled`);
  }
  const allowed = ["name", "op", "term", "prefix", "limit"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `trie trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a trie trap (they would journal); nothing journaled`
      : `trie trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`trie trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`trie trap ${trapId} name "${name}" is secret-named — name the trie, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["insert", "complete", "status"].includes(op)) {
    return refuse(`trie "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["insert", "complete", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`trie "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "insert") {
    if (!validName(arg.term))
      return refuse(`trie "${name}" trap ${trapId} term must be a non-empty non-secret name (empty term refused); nothing journaled`);
    if ((w = wrongOp(present("prefix", "limit"), "term only"))) return w;
  }
  if (op === "complete") {
    if (typeof arg.prefix !== "string" || arg.prefix.length < 1 || arg.prefix.length > 64 ||
        !AGENT_NAME_RE.test(arg.prefix) || isSecretStateKey(arg.prefix))
      return refuse(`trie "${name}" trap ${trapId} prefix must be a non-empty name prefix (empty prefix refused); nothing journaled`);
    if (arg.limit !== undefined && !validInt(arg.limit, 1, 50))
      return refuse(`trie "${name}" trap ${trapId} limit ${JSON.stringify(arg.limit)?.slice(0, 40)} is over-bound — limit must be an integer 1..50; nothing journaled`);
    if ((w = wrongOp(present("term"), "prefix/limit only"))) return w;
  }
  if (op === "status") {
    if (arg.term !== undefined && !validName(arg.term))
      return refuse(`trie "${name}" trap ${trapId} term must be a non-empty non-secret name; nothing journaled`);
    if ((w = wrongOp(present("prefix", "limit"), "term only"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["trie-inserted", "trie-completed", "trie-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "trie", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`trie "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  const terms: string[] = [...((last?.terms ?? []) as string[])];
  if (op === "insert") {
    if (terms.includes(arg.term))
      return refuse(`trie "${name}" trap ${trapId} duplicate term "${arg.term}"; nothing journaled`);
    if (terms.length >= 512)
      return refuse(`trie "${name}" trap ${trapId} already holds 512 terms — term bound reached; nothing journaled`);
    terms.push(arg.term);
    terms.sort();
    value = { name, op, status: "inserted", key: arg.term, value: arg.term.length,
      items: [...terms], total: terms.length, count: terms.length, changed: 1,
      terms: [...terms] };
    event = "trie-inserted";
  } else if (op === "complete") {
    // Prefix trie walk: build nodes, descend the prefix, collect subtree.
    interface Node { next: Map<string, Node>; term: string | null }
    const root: Node = { next: new Map(), term: null };
    for (const term of terms) {
      let cur = root;
      for (const ch of term) {
        if (!cur.next.has(ch)) cur.next.set(ch, { next: new Map(), term: null });
        cur = cur.next.get(ch)!;
      }
      cur.term = term;
    }
    let cur: Node | null = root;
    for (const ch of arg.prefix as string) {
      cur = cur?.next.get(ch) ?? null;
      if (!cur) break;
    }
    const matches: string[] = [];
    const walk = (node: Node) => {
      if (node.term) matches.push(node.term);
      for (const ch of [...node.next.keys()].sort()) walk(node.next.get(ch)!);
    };
    if (cur) walk(cur);
    matches.sort();
    const limit = arg.limit === undefined ? 10 : arg.limit;
    const items = matches.slice(0, limit);
    value = { name, op, status: "completed", key: arg.prefix, value: items.length,
      items, total: matches.length, count: terms.length, changed: 0,
      terms: [...terms] };
    event = "trie-completed";
  } else {
    if (arg.term !== undefined && !terms.includes(arg.term))
      return refuse(`trie "${name}" trap ${trapId} status of unknown term "${arg.term}"; nothing journaled`);
    value = { name, op, status: terms.length ? "status" : "empty",
      key: arg.term ?? null,
      value: arg.term !== undefined ? arg.term.length : terms.length,
      items: [...terms], total: terms.length, count: terms.length, changed: 0,
      terms: [...terms] };
    event = "trie-status";
  }
  writeTrapResult(host, "trie", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- viterbi
/** One viterbi trap (2026-12-23o slice 5)
 * — see agentts.ts viterbi(). Journal-derived per
 * name per run (viterbi-decoded, viterbi-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveViterbiTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "ViterbiRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`viterbi trap ${trapId} for run ${runId} carries a non-object spec — viterbi is {name?, op, states?, symbols?, observations?, startScores?, transitionScores?, emissionScores?}; nothing journaled`);
  }
  const allowed = ["name", "op", "states", "symbols", "observations", "startScores", "transitionScores", "emissionScores"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `viterbi trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a viterbi trap (they would journal); nothing journaled`
      : `viterbi trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`viterbi trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`viterbi trap ${trapId} name "${name}" is secret-named — name the viterbi, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["decode", "status"].includes(op)) {
    return refuse(`viterbi "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["decode", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`viterbi "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  const validScores = (v: any, len: number) => Array.isArray(v) && v.length === len &&
    v.every((x: any) => validInt(x, -1000000, 1000000));
  if (op === "decode") {
    if (!validNames(arg.states, 2, 8))
      return refuse(`viterbi "${name}" trap ${trapId} states must be 2..8 unique non-secret names; nothing journaled`);
    if (!validNames(arg.symbols, 1, 32))
      return refuse(`viterbi "${name}" trap ${trapId} symbols must be 1..32 unique non-secret names; nothing journaled`);
    if (!Array.isArray(arg.observations) || arg.observations.length < 1 ||
        arg.observations.length > 64 || !arg.observations.every(validName))
      return refuse(`viterbi "${name}" trap ${trapId} observations must be 1..64 non-secret names; nothing journaled`);
    const unknownObs = (arg.observations as string[]).find((o) => !(arg.symbols as string[]).includes(o));
    if (unknownObs !== undefined)
      return refuse(`viterbi "${name}" trap ${trapId} unknown observation "${unknownObs}" — not in symbols; nothing journaled`);
    if (!validScores(arg.startScores, arg.states.length))
      return refuse(`viterbi "${name}" trap ${trapId} startScores must be ${arg.states.length} integer milli log-scores, one per state; nothing journaled`);
    if (!Array.isArray(arg.transitionScores) || arg.transitionScores.length !== arg.states.length ||
        !arg.transitionScores.every((row: any) => validScores(row, arg.states.length)))
      return refuse(`viterbi "${name}" trap ${trapId} transitionScores must be ${arg.states.length} rows of ${arg.states.length} integer milli log-scores (ragged transition rows refused); nothing journaled`);
    if (!Array.isArray(arg.emissionScores) || arg.emissionScores.length !== arg.states.length ||
        !arg.emissionScores.every((row: any) => validScores(row, arg.symbols.length)))
      return refuse(`viterbi "${name}" trap ${trapId} emissionScores must be ${arg.states.length} rows of ${arg.symbols.length} integer milli log-scores (ragged emission rows refused); nothing journaled`);
  }
  if (op === "status" &&
      (w = wrongOp(present("states", "symbols", "observations", "startScores", "transitionScores", "emissionScores"), "none")))
    return w;
  const journal = host.journal(runId);
  const events = ["viterbi-decoded", "viterbi-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "viterbi", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`viterbi "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let path: string[] = [...((last?.path ?? []) as string[])];
  if (op === "decode") {
    const states = arg.states as string[];
    const symbols = arg.symbols as string[];
    const obs = (arg.observations as string[]).map((o) => symbols.indexOf(o));
    const start = arg.startScores as number[];
    const trans = arg.transitionScores as number[][];
    const emis = arg.emissionScores as number[][];
    // Viterbi DP: best {score, path} per ending state; ties to
    // the lexicographically smallest path.
    let dp = states.map((s, i) => ({ score: start[i] + emis[i][obs[0]], path: [s] }));
    for (let t = 1; t < obs.length; t++) {
      dp = states.map((s, j) => {
        let best: { score: number; path: string[] } | null = null;
        for (let i = 0; i < states.length; i++) {
          const cand = { score: dp[i].score + trans[i][j] + emis[j][obs[t]],
            path: [...dp[i].path, s] };
          if (!best || cand.score > best.score ||
              (cand.score === best.score && cand.path.join(",") < best.path.join(",")))
            best = cand;
        }
        return best!;
      });
    }
    let best = dp[0];
    for (const cell of dp)
      if (cell.score > best.score ||
          (cell.score === best.score && cell.path.join(",") < best.path.join(",")))
        best = cell;
    path = best.path;
    value = { name, op, status: "decoded", key: path[path.length - 1], value: best.score,
      items: [...path], total: obs.length, count: states.length, changed: 1,
      path: [...path] };
    event = "viterbi-decoded";
  } else {
    value = { name, op, status: path.length ? "status" : "empty",
      key: path.length ? path[path.length - 1] : null,
      value: path.length ? (last?.value ?? null) : null,
      items: [...path], total: path.length ? (last?.total ?? path.length) : 0,
      count: path.length ? (last?.count ?? 0) : 0, changed: 0, path: [...path] };
    event = "viterbi-status";
  }
  writeTrapResult(host, "viterbi", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- pagerank
/** One pagerank trap (2026-12-23o slice 6)
 * — see agentts.ts pageRank(). Journal-derived per
 * name per run (pagerank-edge-added, pagerank-ranked, pagerank-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolvePageRankTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "PageRankRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`pagerank trap ${trapId} for run ${runId} carries a non-object spec — pageRank is {name?, op, from?, to?, node?, dampingMilli?}; nothing journaled`);
  }
  const allowed = ["name", "op", "from", "to", "node", "dampingMilli"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `pagerank trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a pagerank trap (they would journal); nothing journaled`
      : `pagerank trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`pagerank trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`pagerank trap ${trapId} name "${name}" is secret-named — name the pagerank, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["addEdge", "rank", "status"].includes(op)) {
    return refuse(`pagerank "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["addEdge", "rank", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`pagerank "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "addEdge") {
    if (!validName(arg.from) || !validName(arg.to))
      return refuse(`pagerank "${name}" trap ${trapId} from/to must be non-secret names; nothing journaled`);
    if ((w = wrongOp(present("node", "dampingMilli"), "from/to only"))) return w;
  }
  if (op === "rank") {
    if (arg.dampingMilli !== undefined && !validInt(arg.dampingMilli, 0, 999))
      return refuse(`pagerank "${name}" trap ${trapId} dampingMilli ${JSON.stringify(arg.dampingMilli)?.slice(0, 40)} is over-bound — dampingMilli must be an integer 0..999; nothing journaled`);
    if ((w = wrongOp(present("from", "to", "node"), "dampingMilli only"))) return w;
  }
  if (op === "status") {
    if (arg.node !== undefined && !validName(arg.node))
      return refuse(`pagerank "${name}" trap ${trapId} node must be a non-secret name; nothing journaled`);
    if (arg.dampingMilli !== undefined && !validInt(arg.dampingMilli, 0, 999))
      return refuse(`pagerank "${name}" trap ${trapId} dampingMilli ${JSON.stringify(arg.dampingMilli)?.slice(0, 40)} is over-bound — dampingMilli must be an integer 0..999; nothing journaled`);
    if ((w = wrongOp(present("from", "to"), "node/dampingMilli only"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["pagerank-edge-added", "pagerank-ranked", "pagerank-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "pagerank", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`pagerank "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  const edges: string[] = [...((last?.edges ?? []) as string[])];
  const nodesOf = () => [...new Set(edges.flatMap((e) => e.split(">")))].sort();
  const ranks = (dampingMilli: number): { node: string; milli: number }[] => {
    const nodes = nodesOf();
    const d = dampingMilli / 1000;
    const outDeg = new Map(nodes.map((n) => [n, 0]));
    for (const e of edges) outDeg.set(e.split(">")[0], outDeg.get(e.split(">")[0])! + 1);
    let pr = new Map(nodes.map((n) => [n, 1 / nodes.length]));
    for (let iter = 0; iter < 10000; iter++) {
      const dangling = nodes.filter((n) => outDeg.get(n) === 0)
        .reduce((a, n) => a + pr.get(n)!, 0);
      const next = new Map(nodes.map((n) =>
        [n, (1 - d) / nodes.length + (d * dangling) / nodes.length]));
      for (const e of edges) {
        const [from, to] = e.split(">");
        next.set(to, next.get(to)! + (d * pr.get(from)!) / outDeg.get(from)!);
      }
      const delta = Math.max(...nodes.map((n) => Math.abs(next.get(n)! - pr.get(n)!)));
      pr = next;
      if (delta < 1e-15) break;
    }
    return nodes.map((node) => ({ node, milli: Math.round(pr.get(node)! * 1000) }))
      .sort((a, b) => b.milli - a.milli || (a.node < b.node ? -1 : 1));
  };
  if (op === "addEdge") {
    if (arg.from === arg.to)
      return refuse(`pagerank "${name}" trap ${trapId} self-edge "${arg.from}>${arg.to}" — a node does not rank itself; nothing journaled`);
    const edge = `${arg.from}>${arg.to}`;
    if (edges.includes(edge))
      return refuse(`pagerank "${name}" trap ${trapId} duplicate edge "${edge}"; nothing journaled`);
    if (edges.length >= 256)
      return refuse(`pagerank "${name}" trap ${trapId} already holds 256 edges — edge bound reached; nothing journaled`);
    edges.push(edge);
    edges.sort();
    value = { name, op, status: "added", key: edge, value: edges.length,
      items: [...edges], total: nodesOf().length, count: edges.length, changed: 1,
      edges: [...edges] };
    event = "pagerank-edge-added";
  } else {
    if (!edges.length && op === "rank")
      return refuse(`pagerank "${name}" trap ${trapId} rank with no edges — addEdge first; nothing journaled`);
    if (op === "status" && arg.node !== undefined && !nodesOf().includes(arg.node))
      return refuse(`pagerank "${name}" trap ${trapId} status of unknown node "${arg.node}"; nothing journaled`);
    const ranked = edges.length ? ranks(arg.dampingMilli === undefined ? 850 : arg.dampingMilli) : [];
    const mine = op === "status" && arg.node !== undefined
      ? ranked.find((r) => r.node === arg.node) : undefined;
    value = { name, op, status: edges.length ? (op === "rank" ? "ranked" : "status") : "empty",
      key: mine ? mine.node : (ranked[0]?.node ?? null),
      value: mine ? mine.milli : (ranked[0]?.milli ?? 0),
      items: ranked.map((r) => `${r.node}:${r.milli}`),
      total: nodesOf().length, count: edges.length, changed: 0, edges: [...edges] };
    event = op === "rank" ? "pagerank-ranked" : "pagerank-status";
  }
  writeTrapResult(host, "pagerank", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- singleflight
/** One singleflight trap (2026-12-23o slice 7)
 * — see agentts.ts singleflight(). Journal-derived per
 * name per run (singleflight-begun, singleflight-waiter-joined, singleflight-completed, singleflight-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveSingleflightTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "SingleflightRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`singleflight trap ${trapId} for run ${runId} carries a non-object spec — singleflight is {name?, op, call?, caller?, result?}; nothing journaled`);
  }
  const allowed = ["name", "op", "call", "caller", "result"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `singleflight trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a singleflight trap (they would journal); nothing journaled`
      : `singleflight trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`singleflight trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`singleflight trap ${trapId} name "${name}" is secret-named — name the singleflight, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["begin", "complete", "status"].includes(op)) {
    return refuse(`singleflight "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["begin", "complete", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`singleflight "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "begin") {
    if (!validName(arg.call) || !validName(arg.caller))
      return refuse(`singleflight "${name}" trap ${trapId} call/caller must be non-secret names; nothing journaled`);
    if ((w = wrongOp(present("result"), "call/caller only"))) return w;
  }
  if (op === "complete") {
    if (!validName(arg.call) || !validName(arg.caller) || !validName(arg.result))
      return refuse(`singleflight "${name}" trap ${trapId} call/caller/result must be non-secret names; nothing journaled`);
  }
  if (op === "status") {
    if (arg.call !== undefined && !validName(arg.call))
      return refuse(`singleflight "${name}" trap ${trapId} call must be a non-secret name; nothing journaled`);
    if ((w = wrongOp(present("caller", "result"), "call only"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["singleflight-begun", "singleflight-waiter-joined", "singleflight-completed", "singleflight-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "singleflight", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`singleflight "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let flights: string[] = [...((last?.flights ?? []) as string[])];
  let completed: string[] = [...((last?.completed ?? []) as string[])];
  const parseFlight = (f: string) => {
    const eq = f.indexOf("="); const rest = f.slice(eq + 1);
    const colon = rest.indexOf(":");
    return { call: f.slice(0, eq), leader: colon < 0 ? rest : rest.slice(0, colon),
      waiters: colon < 0 || rest.slice(colon + 1) === "" ? [] : rest.slice(colon + 1).split(",") };
  };
  const render = (call: string, leader: string, waiters: string[]) =>
    `${call}=${leader}:${[...waiters].sort().join(",")}`;
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: flights.length, count: completed.length, changed,
    flights: [...flights], completed: [...completed] });
  if (op === "begin") {
    const existing = flights.map(parseFlight).find((f) => f.call === arg.call);
    if (!existing) {
      if (flights.length >= 64)
        return refuse(`singleflight "${name}" trap ${trapId} already holds 64 flights — flight bound reached; nothing journaled`);
      flights.push(render(arg.call, arg.caller, []));
      flights.sort();
      value = base("leader", arg.call, 0, [], 1);
      event = "singleflight-begun";
    } else {
      if (existing.leader === arg.caller)
        return refuse(`singleflight "${name}" trap ${trapId} duplicate leader "${arg.caller}" for call "${arg.call}" — the flight is already led; nothing journaled`);
      if (existing.waiters.includes(arg.caller))
        return refuse(`singleflight "${name}" trap ${trapId} duplicate waiter "${arg.caller}" for call "${arg.call}"; nothing journaled`);
      existing.waiters.push(arg.caller);
      flights = flights.map((f) => parseFlight(f).call === arg.call
        ? render(arg.call, existing.leader, existing.waiters) : f).sort();
      value = base("waiter", arg.call, existing.waiters.length,
        [...existing.waiters].sort(), 1);
      event = "singleflight-waiter-joined";
    }
  } else if (op === "complete") {
    const existing = flights.map(parseFlight).find((f) => f.call === arg.call);
    if (!existing)
      return refuse(`singleflight "${name}" trap ${trapId} complete without begin for call "${arg.call}" — no flight in progress; nothing journaled`);
    if (existing.leader !== arg.caller)
      return refuse(`singleflight "${name}" trap ${trapId} complete of call "${arg.call}" by non-leader "${arg.caller}" — leader is "${existing.leader}"; nothing journaled`);
    flights = flights.filter((f) => parseFlight(f).call !== arg.call);
    completed = completed.filter((c) => !c.startsWith(`${arg.call}=`));
    completed.push(`${arg.call}=${arg.result}:${arg.caller}`);
    completed.sort();
    value = base("completed", arg.call, existing.waiters.length,
      [...existing.waiters].sort(), existing.waiters.length + 1);
    event = "singleflight-completed";
  } else {
    if (arg.call !== undefined) {
      const existing = flights.map(parseFlight).find((f) => f.call === arg.call);
      const done = completed.find((c) => c.startsWith(`${arg.call}=`));
      if (!existing && !done)
        return refuse(`singleflight "${name}" trap ${trapId} status of unknown call "${arg.call}"; nothing journaled`);
      value = existing
        ? base("status", arg.call, existing.waiters.length, [...existing.waiters].sort(), 0)
        : base("completed", arg.call, 0, [done!.split("=")[1].split(":")[0]], 0);
    } else {
      value = base(flights.length || completed.length ? "status" : "empty",
        null, flights.length, flights.map((f) => parseFlight(f).call).sort(), 0);
    }
    event = "singleflight-status";
  }
  writeTrapResult(host, "singleflight", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- edit-distance
/** One edit-distance trap (2026-12-23p slice 1)
 * — see agentts.ts editDistance(). Journal-derived per
 * name per run (edit-distance-term-added, edit-distance-nearest, edit-distance-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveEditDistanceTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "EditDistanceRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`edit-distance trap ${trapId} for run ${runId} carries a non-object spec — edit-distance is {name?, op, term?, query?, limit?}; nothing journaled`);
  }
  const allowed = ["name", "op", "term", "query", "limit"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `edit-distance trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a edit-distance trap (they would journal); nothing journaled`
      : `edit-distance trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`edit-distance trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`edit-distance trap ${trapId} name "${name}" is secret-named — name the edit-distance, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-term", "nearest", "status"].includes(op)) {
    return refuse(`edit-distance "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-term", "nearest", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`edit-distance "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-term") {
    if (!validName(arg.term))
      return refuse(`edit-distance "${name}" trap ${trapId} term must be a non-secret name; nothing journaled`);
    if ((w = wrongOp(present("query", "limit"), "term only"))) return w;
  }
  if (op === "nearest") {
    if (!validName(arg.query))
      return refuse(`edit-distance "${name}" trap ${trapId} query must be a non-secret name; nothing journaled`);
    if (arg.limit !== undefined && !validInt(arg.limit, 1, 16))
      return refuse(`edit-distance "${name}" trap ${trapId} limit must be an integer 1..16; nothing journaled`);
    if ((w = wrongOp(present("term"), "query/limit only"))) return w;
  }
  if (op === "status") {
    if (arg.term !== undefined && !validName(arg.term))
      return refuse(`edit-distance "${name}" trap ${trapId} term must be a non-secret name; nothing journaled`);
    if ((w = wrongOp(present("query", "limit"), "term only"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["edit-distance-term-added", "edit-distance-nearest", "edit-distance-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "editDistance", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`edit-distance "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let terms: string[] = [...((last?.terms ?? []) as string[])];
  let matches: string[] = [...((last?.matches ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: terms.length, count: matches.length, changed,
    terms: [...terms], matches: [...matches] });
  const distance = (a: string, b: string): number => {
    let row = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      let prev = row[0]; row[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const cur = row[j];
        row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = cur;
      }
    }
    return row[b.length];
  };
  if (op === "add-term") {
    if (terms.includes(arg.term))
      return refuse(`edit-distance "${name}" trap ${trapId} duplicate term "${arg.term}" — the vocabulary already holds it; nothing journaled`);
    if (terms.length >= 64)
      return refuse(`edit-distance "${name}" trap ${trapId} already holds 64 terms — vocabulary bound reached; nothing journaled`);
    terms.push(arg.term);
    terms.sort();
    value = base("added", arg.term, terms.length, [arg.term], 1);
    event = "edit-distance-term-added";
  } else if (op === "nearest") {
    if (!terms.length)
      return refuse(`edit-distance "${name}" trap ${trapId} nearest with no terms — add-term first; nothing journaled`);
    const limit = arg.limit ?? 3;
    const ranked = terms.map((t) => ({ term: t, dist: distance(arg.query, t) }))
      .sort((x, y) => x.dist - y.dist || (x.term < y.term ? -1 : 1));
    matches = ranked.slice(0, limit).map((r) => `${r.term}:${r.dist}`);
    value = base("nearest", arg.query, ranked[0].dist, [...matches], matches.length);
    event = "edit-distance-nearest";
  } else {
    if (arg.term !== undefined) {
      if (!terms.includes(arg.term))
        return refuse(`edit-distance "${name}" trap ${trapId} status of unknown term "${arg.term}"; nothing journaled`);
      value = base("status", arg.term, terms.length, [arg.term], 0);
    } else {
      value = base(terms.length ? "status" : "empty", null, terms.length, [...terms], 0);
    }
    event = "edit-distance-status";
  }
  writeTrapResult(host, "editDistance", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- interval-scheduling
/** One interval-scheduling trap (2026-12-23p slice 2)
 * — see agentts.ts intervalScheduling(). Journal-derived per
 * name per run (interval-scheduling-interval-added, interval-scheduling-selected, interval-scheduling-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveIntervalSchedulingTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "IntervalSchedulingRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`interval-scheduling trap ${trapId} for run ${runId} carries a non-object spec — interval-scheduling is {name?, op, task?, start?, end?}; nothing journaled`);
  }
  const allowed = ["name", "op", "task", "start", "end"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `interval-scheduling trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a interval-scheduling trap (they would journal); nothing journaled`
      : `interval-scheduling trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`interval-scheduling trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`interval-scheduling trap ${trapId} name "${name}" is secret-named — name the interval-scheduling, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-interval", "select", "status"].includes(op)) {
    return refuse(`interval-scheduling "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-interval", "select", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`interval-scheduling "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-interval") {
    if (!validName(arg.task) || !validInt(arg.start, 0, 100000) || !validInt(arg.end, 0, 100000))
      return refuse(`interval-scheduling "${name}" trap ${trapId} task must be a non-secret name and start/end integers 0..100000; nothing journaled`);
  }
  if (op === "select") {
    if ((w = wrongOp(present("task", "start", "end"), "no fields"))) return w;
  }
  if (op === "status") {
    if (arg.task !== undefined && !validName(arg.task))
      return refuse(`interval-scheduling "${name}" trap ${trapId} task must be a non-secret name; nothing journaled`);
    if ((w = wrongOp(present("start", "end"), "task only"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["interval-scheduling-interval-added", "interval-scheduling-selected", "interval-scheduling-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "intervalScheduling", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`interval-scheduling "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let intervals: string[] = [...((last?.intervals ?? []) as string[])];
  let selected: string[] = [...((last?.selected ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: intervals.length, count: selected.length, changed,
    intervals: [...intervals], selected: [...selected] });
  const parse = (s: string) => {
    const eq = s.indexOf("="); const [start, end] = s.slice(eq + 1).split(":").map(Number);
    return { task: s.slice(0, eq), start, end };
  };
  if (op === "add-interval") {
    if (intervals.some((s) => parse(s).task === arg.task))
      return refuse(`interval-scheduling "${name}" trap ${trapId} duplicate task "${arg.task}" — the plan already holds it; nothing journaled`);
    if (arg.start >= arg.end)
      return refuse(`interval-scheduling "${name}" trap ${trapId} interval "${arg.task}" start ${arg.start} must be before end ${arg.end}; nothing journaled`);
    if (intervals.length >= 64)
      return refuse(`interval-scheduling "${name}" trap ${trapId} already holds 64 intervals — interval bound reached; nothing journaled`);
    intervals.push(`${arg.task}=${arg.start}:${arg.end}`);
    intervals.sort();
    value = base("added", arg.task, arg.end - arg.start, [arg.task], 1);
    event = "interval-scheduling-interval-added";
  } else if (op === "select") {
    if (!intervals.length)
      return refuse(`interval-scheduling "${name}" trap ${trapId} select with no intervals — add-interval first; nothing journaled`);
    const sorted = intervals.map(parse)
      .sort((x, y) => x.end - y.end || x.start - y.start || (x.task < y.task ? -1 : 1));
    const chosen: typeof sorted = [];
    let lastEnd = -1;
    for (const iv of sorted) {
      if (iv.start >= lastEnd) { chosen.push(iv); lastEnd = iv.end; }
    }
    selected = chosen.map((iv) => `${iv.task}=${iv.start}:${iv.end}`);
    value = base("selected", null, chosen.reduce((s, iv) => s + iv.end - iv.start, 0),
      chosen.map((iv) => iv.task), chosen.length);
    event = "interval-scheduling-selected";
  } else {
    if (arg.task !== undefined) {
      const hit = intervals.find((s) => parse(s).task === arg.task);
      if (!hit)
        return refuse(`interval-scheduling "${name}" trap ${trapId} status of unknown task "${arg.task}"; nothing journaled`);
      const iv = parse(hit);
      value = base("status", arg.task, iv.end - iv.start, [hit], 0);
    } else {
      value = base(intervals.length ? "status" : "empty", null, intervals.length, [...intervals], 0);
    }
    event = "interval-scheduling-status";
  }
  writeTrapResult(host, "intervalScheduling", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- huffman
/** One huffman trap (2026-12-23p slice 3)
 * — see agentts.ts huffman(). Journal-derived per
 * name per run (huffman-symbol-added, huffman-built, huffman-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveHuffmanTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "HuffmanRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`huffman trap ${trapId} for run ${runId} carries a non-object spec — huffman is {name?, op, symbol?, freq?}; nothing journaled`);
  }
  const allowed = ["name", "op", "symbol", "freq"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `huffman trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a huffman trap (they would journal); nothing journaled`
      : `huffman trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`huffman trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`huffman trap ${trapId} name "${name}" is secret-named — name the huffman, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-symbol", "build", "status"].includes(op)) {
    return refuse(`huffman "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-symbol", "build", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`huffman "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-symbol") {
    if (!validName(arg.symbol) || !validInt(arg.freq, 1, 1000000))
      return refuse(`huffman "${name}" trap ${trapId} symbol must be a non-secret name and freq an integer 1..1000000; nothing journaled`);
  }
  if (op === "build") {
    if ((w = wrongOp(present("symbol", "freq"), "no fields"))) return w;
  }
  if (op === "status") {
    if (arg.symbol !== undefined && !validName(arg.symbol))
      return refuse(`huffman "${name}" trap ${trapId} symbol must be a non-secret name; nothing journaled`);
    if ((w = wrongOp(present("freq"), "symbol only"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["huffman-symbol-added", "huffman-built", "huffman-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "huffman", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`huffman "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let symbols: string[] = [...((last?.symbols ?? []) as string[])];
  let codes: string[] = [...((last?.codes ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: symbols.length, count: codes.length, changed,
    symbols: [...symbols], codes: [...codes] });
  const parse = (s: string) => {
    const i = s.lastIndexOf(":");
    return { symbol: s.slice(0, i), freq: Number(s.slice(i + 1)) };
  };
  if (op === "add-symbol") {
    if (symbols.some((s) => parse(s).symbol === arg.symbol))
      return refuse(`huffman "${name}" trap ${trapId} duplicate symbol "${arg.symbol}" — the table already holds it; nothing journaled`);
    if (symbols.length >= 64)
      return refuse(`huffman "${name}" trap ${trapId} already holds 64 symbols — symbol bound reached; nothing journaled`);
    symbols.push(`${arg.symbol}:${arg.freq}`);
    symbols.sort();
    value = base("added", arg.symbol, arg.freq, [arg.symbol], 1);
    event = "huffman-symbol-added";
  } else if (op === "build") {
    if (symbols.length < 2)
      return refuse(`huffman "${name}" trap ${trapId} build needs at least two symbols — the table holds ${symbols.length}; nothing journaled`);
    type Node = { weight: number; min: string; seq: number; symbol?: string; left?: Node; right?: Node };
    let seq = 0;
    const nodes: Node[] = symbols.map(parse)
      .map((s) => ({ weight: s.freq, min: s.symbol, seq: seq++, symbol: s.symbol }));
    while (nodes.length > 1) {
      nodes.sort((x, y) => x.weight - y.weight || (x.min < y.min ? -1 : x.min > y.min ? 1 : x.seq - y.seq));
      const left = nodes.shift()!; const right = nodes.shift()!;
      nodes.push({ weight: left.weight + right.weight,
        min: left.min < right.min ? left.min : right.min, seq: seq++, left, right });
    }
    const found = new Map<string, string>();
    const walk = (node: Node, prefix: string): void => {
      if (node.symbol !== undefined) { found.set(node.symbol, prefix || "0"); return; }
      walk(node.left!, prefix + "0"); walk(node.right!, prefix + "1");
    };
    walk(nodes[0], "");
    codes = symbols.map(parse).map((s) => `${s.symbol}:${found.get(s.symbol)}`);
    const wpl = symbols.map(parse)
      .reduce((sum, s) => sum + s.freq * (found.get(s.symbol) ?? "").length, 0);
    value = base("built", null, wpl, [...codes], codes.length);
    event = "huffman-built";
  } else {
    if (arg.symbol !== undefined) {
      const hit = symbols.find((s) => parse(s).symbol === arg.symbol);
      if (!hit)
        return refuse(`huffman "${name}" trap ${trapId} status of unknown symbol "${arg.symbol}"; nothing journaled`);
      const code = codes.find((s) => s.startsWith(`${arg.symbol}:`));
      value = base("status", arg.symbol, parse(hit).freq, [code ?? hit], 0);
    } else {
      value = base(symbols.length ? "status" : "empty", null, symbols.length, [...symbols], 0);
    }
    event = "huffman-status";
  }
  writeTrapResult(host, "huffman", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- kruskal
/** One kruskal trap (2026-12-23p slice 4)
 * — see agentts.ts kruskal(). Journal-derived per
 * name per run (kruskal-edge-added, kruskal-spanned, kruskal-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveKruskalTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "KruskalRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`kruskal trap ${trapId} for run ${runId} carries a non-object spec — kruskal is {name?, op, from?, to?, weight?, node?}; nothing journaled`);
  }
  const allowed = ["name", "op", "from", "to", "weight", "node"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `kruskal trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a kruskal trap (they would journal); nothing journaled`
      : `kruskal trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`kruskal trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`kruskal trap ${trapId} name "${name}" is secret-named — name the kruskal, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-edge", "span", "status"].includes(op)) {
    return refuse(`kruskal "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-edge", "span", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`kruskal "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-edge") {
    if (!validName(arg.from) || !validName(arg.to) || !validInt(arg.weight, 1, 1000000))
      return refuse(`kruskal "${name}" trap ${trapId} from/to must be non-secret names and weight an integer 1..1000000; nothing journaled`);
    if ((w = wrongOp(present("node"), "from/to/weight only"))) return w;
  }
  if (op === "span") {
    if ((w = wrongOp(present("from", "to", "weight", "node"), "no fields"))) return w;
  }
  if (op === "status") {
    if (arg.node !== undefined && !validName(arg.node))
      return refuse(`kruskal "${name}" trap ${trapId} node must be a non-secret name; nothing journaled`);
    if ((w = wrongOp(present("from", "to", "weight"), "node only"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["kruskal-edge-added", "kruskal-spanned", "kruskal-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "kruskal", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`kruskal "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let edges: string[] = [...((last?.edges ?? []) as string[])];
  let tree: string[] = [...((last?.tree ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: edges.length, count: tree.length, changed,
    edges: [...edges], tree: [...tree] });
  const parse = (s: string) => {
    const i = s.lastIndexOf(":");
    const [from, to] = s.slice(0, i).split("-");
    return { from, to, weight: Number(s.slice(i + 1)) };
  };
  const byWeight = (x: ReturnType<typeof parse>, y: ReturnType<typeof parse>) =>
    x.weight - y.weight || (x.from < y.from ? -1 : x.from > y.from ? 1 : x.to < y.to ? -1 : 1);
  if (op === "add-edge") {
    if (arg.from === arg.to)
      return refuse(`kruskal "${name}" trap ${trapId} self-edge "${arg.from}" — an edge needs two distinct nodes; nothing journaled`);
    const [a, b] = arg.from < arg.to ? [arg.from, arg.to] : [arg.to, arg.from];
    if (edges.some((s) => { const e = parse(s); return e.from === a && e.to === b; }))
      return refuse(`kruskal "${name}" trap ${trapId} duplicate edge "${a}-${b}" — the graph already holds it; nothing journaled`);
    if (edges.length >= 128)
      return refuse(`kruskal "${name}" trap ${trapId} already holds 128 edges — edge bound reached; nothing journaled`);
    edges.push(`${a}-${b}:${arg.weight}`);
    edges = edges.map(parse).sort(byWeight).map((e) => `${e.from}-${e.to}:${e.weight}`);
    value = base("added", `${a}-${b}`, arg.weight, [`${a}-${b}:${arg.weight}`], 1);
    event = "kruskal-edge-added";
  } else if (op === "span") {
    if (!edges.length)
      return refuse(`kruskal "${name}" trap ${trapId} span with no edges — add-edge first; nothing journaled`);
    const parent = new Map<string, string>();
    const find = (x: string): string => {
      if (!parent.has(x)) parent.set(x, x);
      let root = x;
      while (parent.get(root) !== root) root = parent.get(root)!;
      return root;
    };
    const chosen: ReturnType<typeof parse>[] = [];
    for (const e of edges.map(parse).sort(byWeight)) {
      const ra = find(e.from); const rb = find(e.to);
      if (ra !== rb) { parent.set(ra, rb); chosen.push(e); }
    }
    const nodes = new Set<string>();
    for (const e of edges.map(parse)) { nodes.add(e.from); nodes.add(e.to); }
    const components = new Set([...nodes].map(find)).size;
    if (components > 1)
      return refuse(`kruskal "${name}" trap ${trapId} disconnected graph — ${components} components over ${nodes.size} nodes, no spanning tree exists; nothing journaled`);
    tree = chosen.map((e) => `${e.from}-${e.to}:${e.weight}`);
    value = base("spanned", null, chosen.reduce((s, e) => s + e.weight, 0), [...tree], tree.length);
    event = "kruskal-spanned";
  } else {
    if (arg.node !== undefined) {
      const incident = edges.filter((s) => { const e = parse(s); return e.from === arg.node || e.to === arg.node; });
      if (!incident.length)
        return refuse(`kruskal "${name}" trap ${trapId} status of unknown node "${arg.node}"; nothing journaled`);
      value = base("status", arg.node, incident.length, incident, 0);
    } else {
      value = base(edges.length ? "status" : "empty", null, edges.length, [...edges], 0);
    }
    event = "kruskal-status";
  }
  writeTrapResult(host, "kruskal", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- k-means
/** One k-means trap (2026-12-23p slice 5)
 * — see agentts.ts kMeans(). Journal-derived per
 * name per run (k-means-point-added, k-means-clustered, k-means-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveKMeansTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "KMeansRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`k-means trap ${trapId} for run ${runId} carries a non-object spec — k-means is {name?, op, point?, x?, y?, k?, iterations?}; nothing journaled`);
  }
  const allowed = ["name", "op", "point", "x", "y", "k", "iterations"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `k-means trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a k-means trap (they would journal); nothing journaled`
      : `k-means trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`k-means trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`k-means trap ${trapId} name "${name}" is secret-named — name the k-means, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-point", "cluster", "status"].includes(op)) {
    return refuse(`k-means "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-point", "cluster", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`k-means "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-point") {
    if (!validName(arg.point) || !validInt(arg.x, -100000, 100000) || !validInt(arg.y, -100000, 100000))
      return refuse(`k-means "${name}" trap ${trapId} point must be a non-secret name and x/y integers -100000..100000; nothing journaled`);
    if ((w = wrongOp(present("k", "iterations"), "point/x/y only"))) return w;
  }
  if (op === "cluster") {
    if (!validInt(arg.k, 1, 8))
      return refuse(`k-means "${name}" trap ${trapId} k must be an integer 1..8; nothing journaled`);
    if (arg.iterations !== undefined && !validInt(arg.iterations, 1, 20))
      return refuse(`k-means "${name}" trap ${trapId} iterations must be an integer 1..20; nothing journaled`);
    if ((w = wrongOp(present("point", "x", "y"), "k/iterations only"))) return w;
  }
  if (op === "status") {
    if (arg.point !== undefined && !validName(arg.point))
      return refuse(`k-means "${name}" trap ${trapId} point must be a non-secret name; nothing journaled`);
    if ((w = wrongOp(present("x", "y", "k", "iterations"), "point only"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["k-means-point-added", "k-means-clustered", "k-means-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "kMeans", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`k-means "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let points: string[] = [...((last?.points ?? []) as string[])];
  let clusters: string[] = [...((last?.clusters ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: points.length, count: clusters.length, changed,
    points: [...points], clusters: [...clusters] });
  const parse = (s: string) => {
    const eq = s.indexOf("="); const [x, y] = s.slice(eq + 1).split(":").map(Number);
    return { point: s.slice(0, eq), x, y };
  };
  if (op === "add-point") {
    if (points.some((s) => parse(s).point === arg.point))
      return refuse(`k-means "${name}" trap ${trapId} duplicate point "${arg.point}" — the observations already hold it; nothing journaled`);
    if (points.length >= 64)
      return refuse(`k-means "${name}" trap ${trapId} already holds 64 points — point bound reached; nothing journaled`);
    points.push(`${arg.point}=${arg.x}:${arg.y}`);
    points.sort();
    value = base("added", arg.point, points.length, [`${arg.point}=${arg.x}:${arg.y}`], 1);
    event = "k-means-point-added";
  } else if (op === "cluster") {
    if (!points.length)
      return refuse(`k-means "${name}" trap ${trapId} cluster with no points — add-point first; nothing journaled`);
    if (arg.k > points.length)
      return refuse(`k-means "${name}" trap ${trapId} k ${arg.k} exceeds point count ${points.length}; nothing journaled`);
    const pts = points.map(parse);
    let centroids = pts.slice(0, arg.k).map((p) => ({ x: p.x, y: p.y }));
    const assign = () => pts.map((p) => {
      let best = 0; let bestDist = Infinity;
      centroids.forEach((c, i) => {
        const d = (p.x - c.x) ** 2 + (p.y - c.y) ** 2;
        if (d < bestDist) { bestDist = d; best = i; }
      });
      return best;
    });
    let members = assign();
    for (let round = 0; round < (arg.iterations ?? 10); round++) {
      const next = centroids.map((c, i) => {
        const mine = pts.filter((_, j) => members[j] === i);
        if (!mine.length) return c;
        return { x: Math.round(mine.reduce((s, p) => s + p.x, 0) / mine.length),
          y: Math.round(mine.reduce((s, p) => s + p.y, 0) / mine.length) };
      });
      const stable = next.every((c, i) => c.x === centroids[i].x && c.y === centroids[i].y);
      centroids = next;
      members = assign();
      if (stable) break;
    }
    clusters = centroids.map((c, i) => {
      const mine = pts.filter((_, j) => members[j] === i).map((p) => p.point);
      return `c${i}=${c.x}:${c.y}:${mine.join(",") || "-"}`;
    });
    const totalDist = pts.reduce((s, p, j) =>
      s + (p.x - centroids[members[j]].x) ** 2 + (p.y - centroids[members[j]].y) ** 2, 0);
    value = base("clustered", `k${arg.k}`, totalDist, [...clusters], pts.length);
    event = "k-means-clustered";
  } else {
    if (arg.point !== undefined) {
      const hit = points.find((s) => parse(s).point === arg.point);
      if (!hit)
        return refuse(`k-means "${name}" trap ${trapId} status of unknown point "${arg.point}"; nothing journaled`);
      value = base("status", arg.point, points.length, [hit], 0);
    } else {
      value = base(points.length ? "status" : "empty", null, points.length, [...points], 0);
    }
    event = "k-means-status";
  }
  writeTrapResult(host, "kMeans", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- naive-bayes
/** One naive-bayes trap (2026-12-23p slice 6)
 * — see agentts.ts naiveBayes(). Journal-derived per
 * name per run (naive-bayes-trained, naive-bayes-classified, naive-bayes-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveNaiveBayesTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "NaiveBayesRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`naive-bayes trap ${trapId} for run ${runId} carries a non-object spec — naive-bayes is {name?, op, label?, features?}; nothing journaled`);
  }
  const allowed = ["name", "op", "label", "features"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `naive-bayes trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a naive-bayes trap (they would journal); nothing journaled`
      : `naive-bayes trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`naive-bayes trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`naive-bayes trap ${trapId} name "${name}" is secret-named — name the naive-bayes, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["train", "classify", "status"].includes(op)) {
    return refuse(`naive-bayes "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["train", "classify", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`naive-bayes "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "train") {
    if (!validName(arg.label) || !validNames(arg.features, 1, 16))
      return refuse(`naive-bayes "${name}" trap ${trapId} label must be a non-secret name and features 1..16 distinct non-secret names; nothing journaled`);
  }
  if (op === "classify") {
    if (!validNames(arg.features, 1, 16))
      return refuse(`naive-bayes "${name}" trap ${trapId} features must be 1..16 distinct non-secret names; nothing journaled`);
    if ((w = wrongOp(present("label"), "features only"))) return w;
  }
  if (op === "status") {
    if (arg.label !== undefined && !validName(arg.label))
      return refuse(`naive-bayes "${name}" trap ${trapId} label must be a non-secret name; nothing journaled`);
    if ((w = wrongOp(present("features"), "label only"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["naive-bayes-trained", "naive-bayes-classified", "naive-bayes-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "naiveBayes", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`naive-bayes "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let examples: string[] = [...((last?.examples ?? []) as string[])];
  let scores: string[] = [...((last?.scores ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: examples.length, count: scores.length, changed,
    examples: [...examples], scores: [...scores] });
  const parse = (s: string) => {
    const i = s.indexOf(":");
    return { label: s.slice(0, i), features: s.slice(i + 1).split(",") };
  };
  if (op === "train") {
    const render = `${arg.label}:${[...arg.features].sort().join(",")}`;
    if (examples.includes(render))
      return refuse(`naive-bayes "${name}" trap ${trapId} duplicate example "${render}" — training already holds it; nothing journaled`);
    if (examples.length >= 128)
      return refuse(`naive-bayes "${name}" trap ${trapId} already holds 128 examples — example bound reached; nothing journaled`);
    examples.push(render);
    examples.sort();
    value = base("trained", arg.label,
      examples.filter((s) => parse(s).label === arg.label).length, [render], 1);
    event = "naive-bayes-trained";
  } else if (op === "classify") {
    if (!examples.length)
      return refuse(`naive-bayes "${name}" trap ${trapId} classify with no training — train first; nothing journaled`);
    const parsed = examples.map(parse);
    const vocab = new Set(parsed.flatMap((e) => e.features));
    const labels = [...new Set(parsed.map((e) => e.label))].sort();
    const scored = labels.map((label) => {
      const docs = parsed.filter((e) => e.label === label);
      const totalFeatures = docs.reduce((s, e) => s + e.features.length, 0);
      let score = Math.log(docs.length / parsed.length);
      for (const f of arg.features) {
        const hits = docs.reduce((s, e) => s + e.features.filter((x) => x === f).length, 0);
        score += Math.log((hits + 1) / (totalFeatures + vocab.size));
      }
      return { label, milli: Math.round(score * 1000) };
    }).sort((x, y) => y.milli - x.milli || (x.label < y.label ? -1 : 1));
    scores = scored.map((s) => `${s.label}:${s.milli}`);
    value = base("classified", scored[0].label, scored[0].milli, [...scores], scored.length);
    event = "naive-bayes-classified";
  } else {
    if (arg.label !== undefined) {
      const mine = examples.filter((s) => parse(s).label === arg.label);
      if (!mine.length)
        return refuse(`naive-bayes "${name}" trap ${trapId} status of unknown label "${arg.label}"; nothing journaled`);
      value = base("status", arg.label, mine.length, mine, 0);
    } else {
      value = base(examples.length ? "status" : "empty", null, examples.length, [...examples], 0);
    }
    event = "naive-bayes-status";
  }
  writeTrapResult(host, "naiveBayes", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- kalman-filter
/** One kalman-filter trap (2026-12-23p slice 7)
 * — see agentts.ts kalmanFilter(). Journal-derived per
 * name per run (kalman-filter-configured, kalman-filter-updated, kalman-filter-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveKalmanFilterTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "KalmanFilterRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`kalman-filter trap ${trapId} for run ${runId} carries a non-object spec — kalman-filter is {name?, op, estimate?, covariance?, measurement?, processNoise?, measurementNoise?}; nothing journaled`);
  }
  const allowed = ["name", "op", "estimate", "covariance", "measurement", "processNoise", "measurementNoise"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `kalman-filter trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a kalman-filter trap (they would journal); nothing journaled`
      : `kalman-filter trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`kalman-filter trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`kalman-filter trap ${trapId} name "${name}" is secret-named — name the kalman-filter, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["configure", "update", "status"].includes(op)) {
    return refuse(`kalman-filter "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["configure", "update", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`kalman-filter "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "configure") {
    if (!validInt(arg.estimate, -10000000, 10000000) || !validInt(arg.covariance, 1, 10000000) ||
        !validInt(arg.processNoise, 0, 10000000) || !validInt(arg.measurementNoise, 1, 10000000))
      return refuse(`kalman-filter "${name}" trap ${trapId} estimate must be an integer -10000000..10000000, covariance/measurementNoise integers 1..10000000, processNoise an integer 0..10000000; nothing journaled`);
    if ((w = wrongOp(present("measurement"), "estimate/covariance/processNoise/measurementNoise only"))) return w;
  }
  if (op === "update") {
    if (!validInt(arg.measurement, -10000000, 10000000))
      return refuse(`kalman-filter "${name}" trap ${trapId} measurement must be an integer -10000000..10000000; nothing journaled`);
    if ((w = wrongOp(present("estimate", "covariance", "processNoise", "measurementNoise"), "measurement only"))) return w;
  }
  if (op === "status") {
    if ((w = wrongOp(present("estimate", "covariance", "measurement", "processNoise", "measurementNoise"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["kalman-filter-configured", "kalman-filter-updated", "kalman-filter-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "kalmanFilter", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`kalman-filter "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let track: string[] = [...((last?.track ?? []) as string[])];
  let history: string[] = [...((last?.history ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: track.length, count: history.length, changed,
    track: [...track], history: [...history] });
  const parse = () => {
    const [estimate, covariance, processNoise, measurementNoise] = track[0].split(":").map(Number);
    return { estimate, covariance, processNoise, measurementNoise };
  };
  if (op === "configure") {
    if (track.length)
      return refuse(`kalman-filter "${name}" trap ${trapId} already configured — configure fixes the track once; nothing journaled`);
    track = [`${arg.estimate}:${arg.covariance}:${arg.processNoise}:${arg.measurementNoise}`];
    value = base("configured", "track", arg.estimate, [...track], 1);
    event = "kalman-filter-configured";
  } else if (op === "update") {
    if (!track.length)
      return refuse(`kalman-filter "${name}" trap ${trapId} update before configure — configure first; nothing journaled`);
    const cur = parse();
    const predicted = cur.covariance + cur.processNoise;
    const gain = predicted / (predicted + cur.measurementNoise);
    const estimate = Math.round(cur.estimate + gain * (arg.measurement - cur.estimate));
    const covariance = Math.round((1 - gain) * predicted);
    track = [`${estimate}:${covariance}:${cur.processNoise}:${cur.measurementNoise}`];
    history.push(`${arg.measurement}=${estimate}:${covariance}`);
    value = base("updated", "track", estimate, [`${estimate}:${covariance}`], 1);
    event = "kalman-filter-updated";
  } else {
    if (!track.length) {
      value = base("empty", null, 0, [], 0);
    } else {
      const cur = parse();
      value = base("status", "track", cur.estimate, [`${cur.estimate}:${cur.covariance}`], 0);
    }
    event = "kalman-filter-status";
  }
  writeTrapResult(host, "kalmanFilter", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- dijkstra
/** One dijkstra trap (2026-12-23q slice 1)
 * — see agentts.ts dijkstra(). Journal-derived per
 * name per run (dijkstra-edge-added, dijkstra-routed, dijkstra-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveDijkstraTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "DijkstraRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`dijkstra trap ${trapId} for run ${runId} carries a non-object spec — dijkstra is {name?, op, from?, to?, weight?, source?, target?}; nothing journaled`);
  }
  const allowed = ["name", "op", "from", "to", "weight", "source", "target"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `dijkstra trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a dijkstra trap (they would journal); nothing journaled`
      : `dijkstra trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`dijkstra trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`dijkstra trap ${trapId} name "${name}" is secret-named — name the dijkstra, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-edge", "route", "status"].includes(op)) {
    return refuse(`dijkstra "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-edge", "route", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`dijkstra "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-edge") {
    if (!validName(arg.from) || !validName(arg.to) || !validInt(arg.weight, 1, 1000000))
      return refuse(`dijkstra "${name}" trap ${trapId} from/to must be names and weight an integer 1..1000000; nothing journaled`);
    if ((w = wrongOp(present("source", "target"), "from/to/weight only"))) return w;
  }
  if (op === "route") {
    if (!validName(arg.source) || !validName(arg.target))
      return refuse(`dijkstra "${name}" trap ${trapId} source/target must be names; nothing journaled`);
    if ((w = wrongOp(present("from", "to", "weight"), "source/target only"))) return w;
  }
  if (op === "status") {
    if ((w = wrongOp(present("from", "to", "weight", "source", "target"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["dijkstra-edge-added", "dijkstra-routed", "dijkstra-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "dijkstra", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`dijkstra "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.edges ?? []) as string[])];
  let history: string[] = [...((last?.routes ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: state.length, count: history.length, changed,
    edges: [...state], routes: [...history] });
  const nodes = () => [...new Set(state.flatMap((e) => e.split(":")[0].split(">")))].sort();
  if (op === "add-edge") {
    if (arg.from === arg.to)
      return refuse(`dijkstra "${name}" trap ${trapId} self-edge "${arg.from}" — an edge needs two distinct nodes; nothing journaled`);
    if (state.some((e) => e.startsWith(`${arg.from}>${arg.to}:`)))
      return refuse(`dijkstra "${name}" trap ${trapId} duplicate edge "${arg.from}>${arg.to}" — each directed edge is added once; nothing journaled`);
    if (state.length >= 128)
      return refuse(`dijkstra "${name}" trap ${trapId} edge cap 128 reached; nothing journaled`);
    const edge = `${arg.from}>${arg.to}:${arg.weight}`;
    state.push(edge);
    value = base("edge-added", `${arg.from}>${arg.to}`, arg.weight, [edge], 1);
    event = "dijkstra-edge-added";
  } else if (op === "route") {
    const ns = nodes();
    if (!ns.includes(arg.source))
      return refuse(`dijkstra "${name}" trap ${trapId} unknown source "${arg.source}" — add an edge touching it first; nothing journaled`);
    if (!ns.includes(arg.target))
      return refuse(`dijkstra "${name}" trap ${trapId} unknown target "${arg.target}" — add an edge touching it first; nothing journaled`);
    const adj = new Map<string, [string, number][]>();
    for (const e of state) {
      const [pair, wgt] = e.split(":");
      const [f, t] = pair.split(">");
      adj.set(f, [...(adj.get(f) ?? []), [t, Number(wgt)]]);
    }
    const dist = new Map<string, number>([[arg.source, 0]]);
    const path = new Map<string, string[]>([[arg.source, [arg.source]]]);
    const done = new Set<string>();
    for (;;) {
      let cur: string | null = null;
      for (const n of ns) {
        if (done.has(n) || !dist.has(n)) continue;
        if (cur === null || dist.get(n)! < dist.get(cur)! ||
            (dist.get(n)! === dist.get(cur)! && path.get(n)!.join(">") < path.get(cur)!.join(">"))) cur = n;
      }
      if (cur === null) break;
      done.add(cur);
      for (const [t, wgt] of adj.get(cur) ?? []) {
        const nd = dist.get(cur)! + wgt;
        const np = [...path.get(cur)!, t];
        if (!dist.has(t) || nd < dist.get(t)! ||
            (nd === dist.get(t)! && np.join(">") < path.get(t)!.join(">"))) {
          dist.set(t, nd); path.set(t, np);
        }
      }
    }
    if (!dist.has(arg.target))
      return refuse(`dijkstra "${name}" trap ${trapId} no route from "${arg.source}" to "${arg.target}" — unreachable in the directed graph; nothing journaled`);
    history.push(`${arg.source}>${arg.target}=${dist.get(arg.target)}:${path.get(arg.target)!.join(">")}`);
    value = base("routed", arg.target, dist.get(arg.target)!, path.get(arg.target)!, 1);
    event = "dijkstra-routed";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "graph", state.length, nodes(), 0);
    event = "dijkstra-status";
  }
  writeTrapResult(host, "dijkstra", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- fenwick-tree
/** One fenwick-tree trap (2026-12-23q slice 2)
 * — see agentts.ts fenwickTree(). Journal-derived per
 * name per run (fenwick-tree-configured, fenwick-tree-added, fenwick-tree-prefixed, fenwick-tree-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveFenwickTreeTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "FenwickTreeRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`fenwick-tree trap ${trapId} for run ${runId} carries a non-object spec — fenwick-tree is {name?, op, size?, index?, delta?}; nothing journaled`);
  }
  const allowed = ["name", "op", "size", "index", "delta"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `fenwick-tree trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a fenwick-tree trap (they would journal); nothing journaled`
      : `fenwick-tree trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`fenwick-tree trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`fenwick-tree trap ${trapId} name "${name}" is secret-named — name the fenwick-tree, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["configure", "add", "prefix", "status"].includes(op)) {
    return refuse(`fenwick-tree "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["configure", "add", "prefix", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`fenwick-tree "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "configure") {
    if (!validInt(arg.size, 1, 64))
      return refuse(`fenwick-tree "${name}" trap ${trapId} size must be an integer 1..64; nothing journaled`);
    if ((w = wrongOp(present("index", "delta"), "size only"))) return w;
  }
  if (op === "add") {
    if (!validInt(arg.index, 1, 64) || !validInt(arg.delta, -1000000, 1000000) || arg.delta === 0)
      return refuse(`fenwick-tree "${name}" trap ${trapId} index must be an integer 1..64 and delta a nonzero integer -1000000..1000000; nothing journaled`);
    if ((w = wrongOp(present("size"), "index/delta only"))) return w;
  }
  if (op === "prefix") {
    if (!validInt(arg.index, 1, 64))
      return refuse(`fenwick-tree "${name}" trap ${trapId} index must be an integer 1..64; nothing journaled`);
    if ((w = wrongOp(present("size", "delta"), "index only"))) return w;
  }
  if (op === "status") {
    if ((w = wrongOp(present("size", "index", "delta"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["fenwick-tree-configured", "fenwick-tree-added", "fenwick-tree-prefixed", "fenwick-tree-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "fenwickTree", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`fenwick-tree "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.cells ?? []) as string[])];
  let history: string[] = [...((last?.history ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: state.length, count: history.length, changed,
    cells: [...state], history: [...history] });
  if (op === "configure") {
    if (state.length)
      return refuse(`fenwick-tree "${name}" trap ${trapId} already configured — configure fixes the size once; nothing journaled`);
    state = Array.from({ length: arg.size }, () => "0");
    value = base("configured", "cells", arg.size, [...state], 1);
    event = "fenwick-tree-configured";
  } else if (op === "add" || op === "prefix") {
    if (!state.length)
      return refuse(`fenwick-tree "${name}" trap ${trapId} ${op} before configure — configure first; nothing journaled`);
    if (arg.index > state.length)
      return refuse(`fenwick-tree "${name}" trap ${trapId} index ${arg.index} out of range 1..${state.length}; nothing journaled`);
    if (op === "add") {
      const next = Number(state[arg.index - 1]) + arg.delta;
      state[arg.index - 1] = String(next);
      history.push(`${arg.index}+${arg.delta}`);
      value = base("added", String(arg.index), next, [String(next)], 1);
      event = "fenwick-tree-added";
    } else {
      const sum = state.slice(0, arg.index).reduce((a, c) => a + Number(c), 0);
      history.push(`prefix${arg.index}=${sum}`);
      value = base("prefixed", String(arg.index), sum, [String(sum)], 0);
      event = "fenwick-tree-prefixed";
    }
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "cells",
      state.reduce((a, c) => a + Number(c), 0), [...state], 0);
    event = "fenwick-tree-status";
  }
  writeTrapResult(host, "fenwickTree", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- kmp
/** One kmp trap (2026-12-23q slice 3)
 * — see agentts.ts kmp(). Journal-derived per
 * name per run (kmp-configured, kmp-scanned, kmp-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveKmpTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "KmpRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`kmp trap ${trapId} for run ${runId} carries a non-object spec — kmp is {name?, op, pattern?, text?}; nothing journaled`);
  }
  const allowed = ["name", "op", "pattern", "text"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `kmp trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a kmp trap (they would journal); nothing journaled`
      : `kmp trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`kmp trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`kmp trap ${trapId} name "${name}" is secret-named — name the kmp, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["configure", "scan", "status"].includes(op)) {
    return refuse(`kmp "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["configure", "scan", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`kmp "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "configure") {
    if (!validText(arg.pattern, 64))
      return refuse(`kmp "${name}" trap ${trapId} pattern must be 1..64 chars of letters/digits/-/_; nothing journaled`);
    if ((w = wrongOp(present("text"), "pattern only"))) return w;
  }
  if (op === "scan") {
    if (!validText(arg.text, 256))
      return refuse(`kmp "${name}" trap ${trapId} text must be 1..256 chars of letters/digits/-/_; nothing journaled`);
    if ((w = wrongOp(present("pattern"), "text only"))) return w;
  }
  if (op === "status") {
    if ((w = wrongOp(present("pattern", "text"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["kmp-configured", "kmp-scanned", "kmp-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "kmp", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`kmp "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.patterns ?? []) as string[])];
  let history: string[] = [...((last?.scans ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: state.length, count: history.length, changed,
    patterns: [...state], scans: [...history] });
  if (op === "configure") {
    if (state.length)
      return refuse(`kmp "${name}" trap ${trapId} already configured — configure fixes the pattern once; nothing journaled`);
    state = [arg.pattern];
    value = base("configured", "pattern", arg.pattern.length, [arg.pattern], 1);
    event = "kmp-configured";
  } else if (op === "scan") {
    if (!state.length)
      return refuse(`kmp "${name}" trap ${trapId} scan before configure — configure first; nothing journaled`);
    const pat = state[0];
    const lps = [0];
    for (let i = 1, len = 0; i < pat.length;) {
      if (pat[i] === pat[len]) lps[i++] = ++len;
      else if (len) len = lps[len - 1];
      else lps[i++] = 0;
    }
    const offsets: number[] = [];
    for (let i = 0, j = 0; i < arg.text.length;) {
      if (arg.text[i] === pat[j]) { i++; j++; }
      if (j === pat.length) { offsets.push(i - j); j = lps[j - 1]; }
      else if (i < arg.text.length && arg.text[i] !== pat[j]) {
        if (j) j = lps[j - 1]; else i++;
      }
    }
    history.push(`${arg.text}=${offsets.join(",") || "-"}`);
    value = base("scanned", "pattern", offsets.length, offsets.map(String), 1);
    event = "kmp-scanned";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "pattern", state[0].length, [state[0]], 0);
    event = "kmp-status";
  }
  writeTrapResult(host, "kmp", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- lcs
/** One lcs trap (2026-12-23q slice 4)
 * — see agentts.ts lcs(). Journal-derived per
 * name per run (lcs-configured, lcs-computed, lcs-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveLcsTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "LcsRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`lcs trap ${trapId} for run ${runId} carries a non-object spec — lcs is {name?, op, first?, second?}; nothing journaled`);
  }
  const allowed = ["name", "op", "first", "second"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `lcs trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a lcs trap (they would journal); nothing journaled`
      : `lcs trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`lcs trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`lcs trap ${trapId} name "${name}" is secret-named — name the lcs, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["configure", "compute", "status"].includes(op)) {
    return refuse(`lcs "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["configure", "compute", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`lcs "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "configure") {
    if (!validText(arg.first, 64) || !validText(arg.second, 64))
      return refuse(`lcs "${name}" trap ${trapId} first/second must be 1..64 chars of letters/digits/-/_; nothing journaled`);
  }
  if (op === "compute") {
    if ((w = wrongOp(present("first", "second"), "no fields"))) return w;
  }
  if (op === "status") {
    if ((w = wrongOp(present("first", "second"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["lcs-configured", "lcs-computed", "lcs-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "lcs", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`lcs "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.pair ?? []) as string[])];
  let history: string[] = [...((last?.results ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: state.length, count: history.length, changed,
    pair: [...state], results: [...history] });
  if (op === "configure") {
    if (state.length)
      return refuse(`lcs "${name}" trap ${trapId} already configured — configure fixes the pair once; nothing journaled`);
    state = [arg.first, arg.second];
    value = base("configured", "pair", arg.first.length + arg.second.length,
      [arg.first, arg.second], 1);
    event = "lcs-configured";
  } else if (op === "compute") {
    if (!state.length)
      return refuse(`lcs "${name}" trap ${trapId} compute before configure — configure first; nothing journaled`);
    const [a, b] = state;
    const dp: number[][] = Array.from({ length: a.length + 1 },
      () => Array.from({ length: b.length + 1 }, () => 0));
    for (let i = 1; i <= a.length; i++)
      for (let j = 1; j <= b.length; j++)
        dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1
          : Math.max(dp[i - 1][j], dp[i][j - 1]);
    let sub = "";
    for (let i = a.length, j = b.length; i > 0 && j > 0;) {
      if (a[i - 1] === b[j - 1]) { sub = a[i - 1] + sub; i--; j--; }
      else if (dp[i - 1][j] >= dp[i][j - 1]) i--;
      else j--;
    }
    history.push(sub || "-");
    value = base("computed", "lcs", sub.length, sub ? [sub] : [], 1);
    event = "lcs-computed";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "pair", state[0].length + state[1].length,
      [...state], 0);
    event = "lcs-status";
  }
  writeTrapResult(host, "lcs", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- convex-hull
/** One convex-hull trap (2026-12-23q slice 5)
 * — see agentts.ts convexHull(). Journal-derived per
 * name per run (convex-hull-point-added, convex-hull-hulled, convex-hull-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveConvexHullTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "ConvexHullRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`convex-hull trap ${trapId} for run ${runId} carries a non-object spec — convex-hull is {name?, op, point?, x?, y?}; nothing journaled`);
  }
  const allowed = ["name", "op", "point", "x", "y"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `convex-hull trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a convex-hull trap (they would journal); nothing journaled`
      : `convex-hull trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`convex-hull trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`convex-hull trap ${trapId} name "${name}" is secret-named — name the convex-hull, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-point", "hull", "status"].includes(op)) {
    return refuse(`convex-hull "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-point", "hull", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`convex-hull "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-point") {
    if (!validName(arg.point) || !validInt(arg.x, -10000, 10000) || !validInt(arg.y, -10000, 10000))
      return refuse(`convex-hull "${name}" trap ${trapId} point must be a name and x/y integers -10000..10000; nothing journaled`);
  }
  if (op === "hull") {
    if ((w = wrongOp(present("point", "x", "y"), "no fields"))) return w;
  }
  if (op === "status") {
    if ((w = wrongOp(present("point", "x", "y"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["convex-hull-point-added", "convex-hull-hulled", "convex-hull-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "convexHull", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`convex-hull "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.points ?? []) as string[])];
  let history: string[] = [...((last?.hulls ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: state.length, count: history.length, changed,
    points: [...state], hulls: [...history] });
  if (op === "add-point") {
    if (state.some((p) => p.split(":")[0] === arg.point))
      return refuse(`convex-hull "${name}" trap ${trapId} duplicate point "${arg.point}" — each point is added once; nothing journaled`);
    if (state.some((p) => p.split(":").slice(1).join(":") === `${arg.x}:${arg.y}`))
      return refuse(`convex-hull "${name}" trap ${trapId} duplicate coordinates ${arg.x}:${arg.y} — one point per location; nothing journaled`);
    if (state.length >= 64)
      return refuse(`convex-hull "${name}" trap ${trapId} point cap 64 reached; nothing journaled`);
    const entry = `${arg.point}:${arg.x}:${arg.y}`;
    state.push(entry);
    value = base("point-added", arg.point, state.length, [entry], 1);
    event = "convex-hull-point-added";
  } else if (op === "hull") {
    if (state.length < 3)
      return refuse(`convex-hull "${name}" trap ${trapId} hull under three points — add at least three points first; nothing journaled`);
    const pts = state.map((p) => {
      const [point, x, y] = p.split(":");
      return { point, x: Number(x), y: Number(y) };
    }).sort((a, b) => a.x - b.x || a.y - b.y || (a.point < b.point ? -1 : 1));
    const cross = (o: any, a: any, b: any) =>
      (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const lower: any[] = [], upper: any[] = [];
    for (const p of pts) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    for (const p of [...pts].reverse()) {
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)];
    let area2 = 0;
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i], b = hull[(i + 1) % hull.length];
      area2 += a.x * b.y - b.x * a.y;
    }
    const names = hull.map((p) => p.point);
    history.push(names.join(","));
    value = base("hulled", "hull", Math.abs(area2), names, 1);
    event = "convex-hull-hulled";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "points", state.length,
      state.map((p) => p.split(":")[0]), 0);
    event = "convex-hull-status";
  }
  writeTrapResult(host, "convexHull", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- matrix-chain
/** One matrix-chain trap (2026-12-23q slice 6)
 * — see agentts.ts matrixChain(). Journal-derived per
 * name per run (matrix-chain-matrix-added, matrix-chain-optimized, matrix-chain-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveMatrixChainTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "MatrixChainRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`matrix-chain trap ${trapId} for run ${runId} carries a non-object spec — matrix-chain is {name?, op, matrix?, rows?, cols?}; nothing journaled`);
  }
  const allowed = ["name", "op", "matrix", "rows", "cols"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `matrix-chain trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a matrix-chain trap (they would journal); nothing journaled`
      : `matrix-chain trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`matrix-chain trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`matrix-chain trap ${trapId} name "${name}" is secret-named — name the matrix-chain, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-matrix", "optimize", "status"].includes(op)) {
    return refuse(`matrix-chain "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-matrix", "optimize", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`matrix-chain "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-matrix") {
    if (!validName(arg.matrix) || !validInt(arg.rows, 1, 1000) || !validInt(arg.cols, 1, 1000))
      return refuse(`matrix-chain "${name}" trap ${trapId} matrix must be a name and rows/cols integers 1..1000; nothing journaled`);
  }
  if (op === "optimize") {
    if ((w = wrongOp(present("matrix", "rows", "cols"), "no fields"))) return w;
  }
  if (op === "status") {
    if ((w = wrongOp(present("matrix", "rows", "cols"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["matrix-chain-matrix-added", "matrix-chain-optimized", "matrix-chain-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "matrixChain", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`matrix-chain "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.matrices ?? []) as string[])];
  let history: string[] = [...((last?.optima ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: state.length, count: history.length, changed,
    matrices: [...state], optima: [...history] });
  if (op === "add-matrix") {
    if (state.some((m) => m.split(":")[0] === arg.matrix))
      return refuse(`matrix-chain "${name}" trap ${trapId} duplicate matrix "${arg.matrix}" — each matrix is added once; nothing journaled`);
    if (state.length >= 16)
      return refuse(`matrix-chain "${name}" trap ${trapId} matrix cap 16 reached; nothing journaled`);
    if (state.length) {
      const prevCols = Number(state[state.length - 1].split(":")[1].split("x")[1]);
      if (prevCols !== arg.rows)
        return refuse(`matrix-chain "${name}" trap ${trapId} incompatible dimensions — previous matrix ends at ${prevCols} columns but "${arg.matrix}" starts at ${arg.rows} rows; nothing journaled`);
    }
    const entry = `${arg.matrix}:${arg.rows}x${arg.cols}`;
    state.push(entry);
    value = base("matrix-added", arg.matrix, arg.rows * arg.cols, [entry], 1);
    event = "matrix-chain-matrix-added";
  } else if (op === "optimize") {
    if (state.length < 2)
      return refuse(`matrix-chain "${name}" trap ${trapId} optimize under two matrices — add at least two matrices first; nothing journaled`);
    const names = state.map((m) => m.split(":")[0]);
    const dims = [Number(state[0].split(":")[1].split("x")[0]),
      ...state.map((m) => Number(m.split(":")[1].split("x")[1]))];
    const n = names.length;
    const cost: number[][] = Array.from({ length: n },
      () => Array.from({ length: n }, () => 0));
    const split: number[][] = Array.from({ length: n },
      () => Array.from({ length: n }, () => 0));
    for (let len = 2; len <= n; len++)
      for (let i = 0; i + len - 1 < n; i++) {
        const j = i + len - 1;
        cost[i][j] = Infinity;
        for (let k = i; k < j; k++) {
          const c = cost[i][k] + cost[k + 1][j] + dims[i] * dims[k + 1] * dims[j + 1];
          if (c < cost[i][j]) { cost[i][j] = c; split[i][j] = k; }
        }
      }
    const paren = (i: number, j: number): string => i === j ? names[i]
      : `(${paren(i, split[i][j])}${paren(split[i][j] + 1, j)})`;
    const p = paren(0, n - 1);
    history.push(`${cost[0][n - 1]}:${p}`);
    value = base("optimized", "chain", cost[0][n - 1], [p], 1);
    event = "matrix-chain-optimized";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "chain", state.length, [...state], 0);
    event = "matrix-chain-status";
  }
  writeTrapResult(host, "matrixChain", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- bipartite-matching
/** One bipartite-matching trap (2026-12-23q slice 7)
 * — see agentts.ts bipartiteMatching(). Journal-derived per
 * name per run (bipartite-matching-edge-added, bipartite-matching-matched, bipartite-matching-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveBipartiteMatchingTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "BipartiteMatchingRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`bipartite-matching trap ${trapId} for run ${runId} carries a non-object spec — bipartite-matching is {name?, op, left?, right?}; nothing journaled`);
  }
  const allowed = ["name", "op", "left", "right"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `bipartite-matching trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a bipartite-matching trap (they would journal); nothing journaled`
      : `bipartite-matching trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`bipartite-matching trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`bipartite-matching trap ${trapId} name "${name}" is secret-named — name the bipartite-matching, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-edge", "match", "status"].includes(op)) {
    return refuse(`bipartite-matching "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-edge", "match", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`bipartite-matching "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-edge") {
    if (!validName(arg.left) || !validName(arg.right))
      return refuse(`bipartite-matching "${name}" trap ${trapId} left/right must be names; nothing journaled`);
  }
  if (op === "match") {
    if ((w = wrongOp(present("left", "right"), "no fields"))) return w;
  }
  if (op === "status") {
    if ((w = wrongOp(present("left", "right"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["bipartite-matching-edge-added", "bipartite-matching-matched", "bipartite-matching-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "bipartiteMatching", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`bipartite-matching "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.edges ?? []) as string[])];
  let history: string[] = [...((last?.matchings ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: state.length, count: history.length, changed,
    edges: [...state], matchings: [...history] });
  if (op === "add-edge") {
    const edge = `${arg.left}>${arg.right}`;
    if (state.includes(edge))
      return refuse(`bipartite-matching "${name}" trap ${trapId} duplicate edge "${edge}" — each edge is added once; nothing journaled`);
    if (state.length >= 128)
      return refuse(`bipartite-matching "${name}" trap ${trapId} edge cap 128 reached; nothing journaled`);
    state.push(edge);
    value = base("edge-added", edge, state.length, [edge], 1);
    event = "bipartite-matching-edge-added";
  } else if (op === "match") {
    if (!state.length)
      return refuse(`bipartite-matching "${name}" trap ${trapId} match over empty graph — add an edge first; nothing journaled`);
    const adj = new Map<string, string[]>();
    for (const e of state) {
      const [l, r] = e.split(">");
      adj.set(l, [...(adj.get(l) ?? []), r].sort());
    }
    const matchR = new Map<string, string>();
    const augment = (l: string, seen: Set<string>): boolean => {
      for (const r of adj.get(l) ?? []) {
        if (seen.has(r)) continue;
        seen.add(r);
        if (!matchR.has(r) || augment(matchR.get(r)!, seen)) {
          matchR.set(r, l); return true;
        }
      }
      return false;
    };
    for (const l of [...adj.keys()].sort()) augment(l, new Set());
    const pairs = [...matchR.entries()].map(([r, l]) => `${l}=${r}`).sort();
    history.push(pairs.join(",") || "-");
    value = base("matched", "matching", pairs.length, pairs, 1);
    event = "bipartite-matching-matched";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "graph", state.length, [...state], 0);
    event = "bipartite-matching-status";
  }
  writeTrapResult(host, "bipartiteMatching", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- bellman-ford
/** One bellman-ford trap (2026-12-23r slice 1)
 * — see agentts.ts bellmanFord(). Journal-derived per
 * name per run (bellman-ford-edge-added, bellman-ford-routed, bellman-ford-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveBellmanFordTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "BellmanFordRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`bellman-ford trap ${trapId} for run ${runId} carries a non-object spec — bellman-ford is {name?, op, from?, to?, weight?}; nothing journaled`);
  }
  const allowed = ["name", "op", "from", "to", "weight"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `bellman-ford trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a bellman-ford trap (they would journal); nothing journaled`
      : `bellman-ford trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`bellman-ford trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`bellman-ford trap ${trapId} name "${name}" is secret-named — name the bellman-ford, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-edge", "route", "status"].includes(op)) {
    return refuse(`bellman-ford "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-edge", "route", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`bellman-ford "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-edge") {
    if (!validName(arg.from) || !validName(arg.to) || !validInt(arg.weight, -1000, 1000))
      return refuse(`bellman-ford "${name}" trap ${trapId} from/to must be names and weight an integer -1000..1000; nothing journaled`);
  }
  if (op === "route") {
    if (!validName(arg.from) || !validName(arg.to))
      return refuse(`bellman-ford "${name}" trap ${trapId} from/to must be names; nothing journaled`);
    if ((w = wrongOp(present("weight"), "from/to only"))) return w;
  }
  if (op === "status") {
    if ((w = wrongOp(present("from", "to", "weight"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["bellman-ford-edge-added", "bellman-ford-routed", "bellman-ford-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "bellmanFord", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`bellman-ford "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.edges ?? []) as string[])];
  let history: string[] = [...((last?.routes ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: state.length, count: history.length, changed,
    edges: [...state], routes: [...history] });
  if (op === "add-edge") {
    if (arg.from === arg.to)
      return refuse(`bellman-ford "${name}" trap ${trapId} self-edge "${arg.from}>${arg.to}" — an edge joins two distinct nodes; nothing journaled`);
    const edge = `${arg.from}>${arg.to}:${arg.weight}`;
    if (state.some((e) => e.startsWith(`${arg.from}>${arg.to}:`)))
      return refuse(`bellman-ford "${name}" trap ${trapId} duplicate edge "${arg.from}>${arg.to}" — each directed edge is added once; nothing journaled`);
    if (state.length >= 128)
      return refuse(`bellman-ford "${name}" trap ${trapId} edge cap 128 reached; nothing journaled`);
    state.push(edge);
    value = base("edge-added", edge, state.length, [edge], 1);
    event = "bellman-ford-edge-added";
  } else if (op === "route") {
    const edges = state.map((e) => {
      const m = e.match(/^(.+)>(.+):(-?\d+)$/)!;
      return { from: m[1], to: m[2], weight: Number(m[3]) };
    });
    const nodes = new Set(edges.flatMap((e) => [e.from, e.to]));
    if (!nodes.has(arg.from) || !nodes.has(arg.to))
      return refuse(`bellman-ford "${name}" trap ${trapId} unknown endpoint "${!nodes.has(arg.from) ? arg.from : arg.to}" — route endpoints must appear in an edge; nothing journaled`);
    if (arg.from === arg.to)
      return refuse(`bellman-ford "${name}" trap ${trapId} route from a node to itself "${arg.from}" — name two distinct endpoints; nothing journaled`);
    const dist = new Map<string, number>([...nodes].map((x) => [x, Infinity]));
    const prevNode = new Map<string, string>();
    dist.set(arg.from, 0);
    for (let i = 0; i < nodes.size - 1; i++) {
      let moved = false;
      for (const e of edges) {
        const du = dist.get(e.from)!;
        if (du !== Infinity && du + e.weight < dist.get(e.to)!) {
          dist.set(e.to, du + e.weight); prevNode.set(e.to, e.from); moved = true;
        }
      }
      if (!moved) break;
    }
    const tainted = new Set<string>();
    for (const e of edges) {
      const du = dist.get(e.from)!;
      if (du !== Infinity && du + e.weight < dist.get(e.to)!) tainted.add(e.to);
    }
    for (let grew = true; grew;) {
      grew = false;
      for (const e of edges)
        if (tainted.has(e.from) && !tainted.has(e.to)) { tainted.add(e.to); grew = true; }
    }
    if (tainted.has(arg.to))
      return refuse(`bellman-ford "${name}" trap ${trapId} negative cycle reachable on route "${arg.from}>${arg.to}" — the shortest distance is unbounded; nothing journaled`);
    if (dist.get(arg.to) === Infinity)
      return refuse(`bellman-ford "${name}" trap ${trapId} unreachable target "${arg.to}" from "${arg.from}" — no directed path; nothing journaled`);
    const path: string[] = [];
    for (let cur: string | undefined = arg.to; cur !== undefined; cur = prevNode.get(cur)) {
      path.unshift(cur);
      if (cur === arg.from) break;
    }
    history.push(`${arg.from}>${arg.to}:${dist.get(arg.to)}:${path.join(">")}`);
    value = base("routed", `${arg.from}>${arg.to}`, dist.get(arg.to)!, path, 1);
    event = "bellman-ford-routed";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "graph", state.length, [...state], 0);
    event = "bellman-ford-status";
  }
  writeTrapResult(host, "bellmanFord", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- segment-tree
/** One segment-tree trap (2026-12-23r slice 2)
 * — see agentts.ts segmentTree(). Journal-derived per
 * name per run (segment-tree-configured, segment-tree-updated, segment-tree-ranged, segment-tree-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveSegmentTreeTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "SegmentTreeRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`segment-tree trap ${trapId} for run ${runId} carries a non-object spec — segment-tree is {name?, op, size?, index?, value?, lo?, hi?}; nothing journaled`);
  }
  const allowed = ["name", "op", "size", "index", "value", "lo", "hi"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `segment-tree trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a segment-tree trap (they would journal); nothing journaled`
      : `segment-tree trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`segment-tree trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`segment-tree trap ${trapId} name "${name}" is secret-named — name the segment-tree, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["configure", "update", "range", "status"].includes(op)) {
    return refuse(`segment-tree "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["configure", "update", "range", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`segment-tree "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "configure") {
    if (!validInt(arg.size, 1, 64))
      return refuse(`segment-tree "${name}" trap ${trapId} size must be an integer 1..64; nothing journaled`);
    if ((w = wrongOp(present("index", "value", "lo", "hi"), "size only"))) return w;
  }
  if (op === "update") {
    if (!validInt(arg.index, 1, 64) || !validInt(arg.value, -1000000, 1000000))
      return refuse(`segment-tree "${name}" trap ${trapId} index must be an integer 1..64 and value an integer -1000000..1000000; nothing journaled`);
    if ((w = wrongOp(present("size", "lo", "hi"), "index/value only"))) return w;
  }
  if (op === "range") {
    if (!validInt(arg.lo, 1, 64) || !validInt(arg.hi, 1, 64))
      return refuse(`segment-tree "${name}" trap ${trapId} lo/hi must be integers 1..64; nothing journaled`);
    if ((w = wrongOp(present("size", "index", "value"), "lo/hi only"))) return w;
  }
  if (op === "status") {
    if ((w = wrongOp(present("size", "index", "value", "lo", "hi"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["segment-tree-configured", "segment-tree-updated", "segment-tree-ranged", "segment-tree-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "segmentTree", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`segment-tree "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.cells ?? []) as string[])];
  let history: string[] = [...((last?.queries ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: state.length, count: history.length, changed,
    cells: [...state], queries: [...history] });
  if (op === "configure") {
    if (state.length)
      return refuse(`segment-tree "${name}" trap ${trapId} already configured — configure fixes the size once; nothing journaled`);
    state = Array.from({ length: arg.size }, () => "0");
    value = base("configured", "cells", arg.size, [...state], 1);
    event = "segment-tree-configured";
  } else if (op === "update" || op === "range") {
    if (!state.length)
      return refuse(`segment-tree "${name}" trap ${trapId} ${op} before configure — configure first; nothing journaled`);
    if (op === "update") {
      if (arg.index > state.length)
        return refuse(`segment-tree "${name}" trap ${trapId} index ${arg.index} out of bounds 1..${state.length}; nothing journaled`);
      state[arg.index - 1] = String(arg.value);
      history.push(`${arg.index}=${arg.value}`);
      value = base("updated", String(arg.index), arg.value, [String(arg.value)], 1);
      event = "segment-tree-updated";
    } else {
      if (arg.lo > arg.hi || arg.hi > state.length)
        return refuse(`segment-tree "${name}" trap ${trapId} range ${arg.lo}-${arg.hi} out of bounds 1..${state.length} with lo<=hi; nothing journaled`);
      const nums = state.map(Number);
      const tree: { sum: number; min: number; max: number }[] = [];
      const build = (node: number, l: number, r: number): void => {
        if (l === r) { tree[node] = { sum: nums[l], min: nums[l], max: nums[l] }; return; }
        const mid = (l + r) >> 1;
        build(node * 2, l, mid); build(node * 2 + 1, mid + 1, r);
        const a = tree[node * 2], b = tree[node * 2 + 1];
        tree[node] = { sum: a.sum + b.sum, min: Math.min(a.min, b.min), max: Math.max(a.max, b.max) };
      };
      build(1, 0, nums.length - 1);
      const query = (node: number, l: number, r: number, ql: number, qr: number): { sum: number; min: number; max: number } | null => {
        if (qr < l || r < ql) return null;
        if (ql <= l && r <= qr) return tree[node];
        const mid = (l + r) >> 1;
        const a = query(node * 2, l, mid, ql, qr);
        const b = query(node * 2 + 1, mid + 1, r, ql, qr);
        if (!a) return b;
        if (!b) return a;
        return { sum: a.sum + b.sum, min: Math.min(a.min, b.min), max: Math.max(a.max, b.max) };
      };
      const agg = query(1, 0, nums.length - 1, arg.lo - 1, arg.hi - 1)!;
      history.push(`${arg.lo}-${arg.hi}:${agg.sum}/${agg.min}/${agg.max}`);
      value = base("ranged", `${arg.lo}-${arg.hi}`, agg.sum,
        [`sum=${agg.sum}`, `min=${agg.min}`, `max=${agg.max}`], 1);
      event = "segment-tree-ranged";
    }
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "cells",
      state.reduce((a, c) => a + Number(c), 0), [...state], 0);
    event = "segment-tree-status";
  }
  writeTrapResult(host, "segmentTree", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- rabin-karp
/** One rabin-karp trap (2026-12-23r slice 3)
 * — see agentts.ts rabinKarp(). Journal-derived per
 * name per run (rabin-karp-configured, rabin-karp-scanned, rabin-karp-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveRabinKarpTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "RabinKarpRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`rabin-karp trap ${trapId} for run ${runId} carries a non-object spec — rabin-karp is {name?, op, pattern?, text?}; nothing journaled`);
  }
  const allowed = ["name", "op", "pattern", "text"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `rabin-karp trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a rabin-karp trap (they would journal); nothing journaled`
      : `rabin-karp trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`rabin-karp trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`rabin-karp trap ${trapId} name "${name}" is secret-named — name the rabin-karp, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["configure", "scan", "status"].includes(op)) {
    return refuse(`rabin-karp "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["configure", "scan", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`rabin-karp "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "configure") {
    if (!validText(arg.pattern, 64))
      return refuse(`rabin-karp "${name}" trap ${trapId} pattern must be 1..64 chars of [A-Za-z0-9_-]; nothing journaled`);
    if ((w = wrongOp(present("text"), "pattern only"))) return w;
  }
  if (op === "scan") {
    if (!validText(arg.text, 256))
      return refuse(`rabin-karp "${name}" trap ${trapId} text must be 1..256 chars of [A-Za-z0-9_-]; nothing journaled`);
    if ((w = wrongOp(present("pattern"), "text only"))) return w;
  }
  if (op === "status") {
    if ((w = wrongOp(present("pattern", "text"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["rabin-karp-configured", "rabin-karp-scanned", "rabin-karp-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "rabinKarp", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`rabin-karp "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.patterns ?? []) as string[])];
  let history: string[] = [...((last?.scans ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: state.length, count: history.length, changed,
    patterns: [...state], scans: [...history] });
  if (op === "configure") {
    if (state.length)
      return refuse(`rabin-karp "${name}" trap ${trapId} already configured — configure fixes the pattern once; nothing journaled`);
    state = [arg.pattern];
    value = base("configured", "pattern", arg.pattern.length, [arg.pattern], 1);
    event = "rabin-karp-configured";
  } else if (op === "scan") {
    if (!state.length)
      return refuse(`rabin-karp "${name}" trap ${trapId} scan before configure — configure first; nothing journaled`);
    const pat = state[0];
    const base31 = 31, mod = 101;
    const hashOf = (s: string) => [...s].reduce((h, c) => (h * base31 + c.charCodeAt(0)) % mod, 0);
    const patHash = hashOf(pat);
    let high = 1;
    for (let i = 1; i < pat.length; i++) high = (high * base31) % mod;
    const offsets: number[] = [];
    if (arg.text.length >= pat.length) {
      let win = hashOf(arg.text.slice(0, pat.length));
      for (let i = 0; i + pat.length <= arg.text.length; i++) {
        if (win === patHash && arg.text.slice(i, i + pat.length) === pat)
          offsets.push(i);
        if (i + pat.length < arg.text.length) {
          win = (win - arg.text.charCodeAt(i) * high) % mod;
          win = (win * base31 + arg.text.charCodeAt(i + pat.length)) % mod;
          if (win < 0) win += mod;
        }
      }
    }
    history.push(`${arg.text}=${offsets.join(",") || "-"}`);
    value = base("scanned", "pattern", offsets.length, offsets.map(String), 1);
    event = "rabin-karp-scanned";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "pattern", state[0].length, [state[0]], 0);
    event = "rabin-karp-status";
  }
  writeTrapResult(host, "rabinKarp", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- suffix-array
/** One suffix-array trap (2026-12-23r slice 4)
 * — see agentts.ts suffixArray(). Journal-derived per
 * name per run (suffix-array-configured, suffix-array-searched, suffix-array-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveSuffixArrayTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "SuffixArrayRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`suffix-array trap ${trapId} for run ${runId} carries a non-object spec — suffix-array is {name?, op, text?, pattern?}; nothing journaled`);
  }
  const allowed = ["name", "op", "text", "pattern"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `suffix-array trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a suffix-array trap (they would journal); nothing journaled`
      : `suffix-array trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`suffix-array trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`suffix-array trap ${trapId} name "${name}" is secret-named — name the suffix-array, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["configure", "search", "status"].includes(op)) {
    return refuse(`suffix-array "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["configure", "search", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`suffix-array "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "configure") {
    if (!validText(arg.text, 64))
      return refuse(`suffix-array "${name}" trap ${trapId} text must be 1..64 chars of [A-Za-z0-9_-]; nothing journaled`);
    if ((w = wrongOp(present("pattern"), "text only"))) return w;
  }
  if (op === "search") {
    if (!validText(arg.pattern, 64))
      return refuse(`suffix-array "${name}" trap ${trapId} pattern must be 1..64 chars of [A-Za-z0-9_-]; nothing journaled`);
    if ((w = wrongOp(present("text"), "pattern only"))) return w;
  }
  if (op === "status") {
    if ((w = wrongOp(present("text", "pattern"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["suffix-array-configured", "suffix-array-searched", "suffix-array-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "suffixArray", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`suffix-array "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.suffixes ?? []) as string[])];
  let history: string[] = [...((last?.searches ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: state.length, count: history.length, changed,
    suffixes: [...state], searches: [...history] });
  const buildIndex = (text: string) => {
    const sa = [...text].map((_, i) => i)
      .sort((a, b) => text.slice(a) < text.slice(b) ? -1 : 1);
    const rank = new Array<number>(text.length);
    sa.forEach((pos, i) => { rank[pos] = i; });
    const lcp = new Array<number>(text.length).fill(0);
    for (let i = 0, h = 0; i < text.length; i++) {
      const r = rank[i];
      if (r === 0) continue;
      const j = sa[r - 1];
      while (text[i + h] !== undefined && text[i + h] === text[j + h]) h++;
      lcp[r] = h;
      if (h > 0) h--;
    }
    return { sa, lcp };
  };
  if (op === "configure") {
    if (state.length)
      return refuse(`suffix-array "${name}" trap ${trapId} already configured — configure fixes the text once; nothing journaled`);
    const { sa, lcp } = buildIndex(arg.text);
    state = sa.map((i) => arg.text.slice(i));
    value = base("configured", "suffix-array", arg.text.length,
      [`sa=${sa.join(",")}`, `lcp=${lcp.join(",")}`], 1);
    event = "suffix-array-configured";
  } else if (op === "search") {
    if (!state.length)
      return refuse(`suffix-array "${name}" trap ${trapId} search before configure — configure first; nothing journaled`);
    const text = state.reduce((a, s) => s.length > a.length ? s : a, "");
    const { sa } = buildIndex(text);
    let lo = 0, hi = sa.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (text.slice(sa[mid], sa[mid] + arg.pattern.length) < arg.pattern) lo = mid + 1;
      else hi = mid;
    }
    const offsets: number[] = [];
    for (let i = lo; i < sa.length &&
      text.slice(sa[i], sa[i] + arg.pattern.length) === arg.pattern; i++)
      offsets.push(sa[i]);
    offsets.sort((a, b) => a - b);
    history.push(`${arg.pattern}=${offsets.join(",") || "-"}`);
    value = base("searched", "pattern", offsets.length, offsets.map(String), 1);
    event = "suffix-array-searched";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else {
      const text = state.reduce((a, s) => s.length > a.length ? s : a, "");
      const { sa, lcp } = buildIndex(text);
      value = base("status", "suffix-array", text.length,
        [`sa=${sa.join(",")}`, `lcp=${lcp.join(",")}`], 0);
    }
    event = "suffix-array-status";
  }
  writeTrapResult(host, "suffixArray", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- tarjan-scc
/** One tarjan-scc trap (2026-12-23r slice 5)
 * — see agentts.ts tarjanScc(). Journal-derived per
 * name per run (tarjan-scc-edge-added, tarjan-scc-componented, tarjan-scc-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveTarjanSccTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "TarjanSccRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`tarjan-scc trap ${trapId} for run ${runId} carries a non-object spec — tarjan-scc is {name?, op, from?, to?}; nothing journaled`);
  }
  const allowed = ["name", "op", "from", "to"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `tarjan-scc trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a tarjan-scc trap (they would journal); nothing journaled`
      : `tarjan-scc trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`tarjan-scc trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`tarjan-scc trap ${trapId} name "${name}" is secret-named — name the tarjan-scc, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-edge", "components", "status"].includes(op)) {
    return refuse(`tarjan-scc "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-edge", "components", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`tarjan-scc "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-edge") {
    if (!validName(arg.from) || !validName(arg.to))
      return refuse(`tarjan-scc "${name}" trap ${trapId} from/to must be names; nothing journaled`);
  }
  if (op === "components") {
    if ((w = wrongOp(present("from", "to"), "no fields"))) return w;
  }
  if (op === "status") {
    if ((w = wrongOp(present("from", "to"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["tarjan-scc-edge-added", "tarjan-scc-componented", "tarjan-scc-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "tarjanScc", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`tarjan-scc "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.edges ?? []) as string[])];
  let history: string[] = [...((last?.components ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: state.length, count: history.length, changed,
    edges: [...state], components: [...history] });
  if (op === "add-edge") {
    if (arg.from === arg.to)
      return refuse(`tarjan-scc "${name}" trap ${trapId} self-edge "${arg.from}>${arg.to}" — an edge joins two distinct nodes; nothing journaled`);
    const edge = `${arg.from}>${arg.to}`;
    if (state.includes(edge))
      return refuse(`tarjan-scc "${name}" trap ${trapId} duplicate edge "${edge}" — each directed edge is added once; nothing journaled`);
    if (state.length >= 128)
      return refuse(`tarjan-scc "${name}" trap ${trapId} edge cap 128 reached; nothing journaled`);
    state.push(edge);
    value = base("edge-added", edge, state.length, [edge], 1);
    event = "tarjan-scc-edge-added";
  } else if (op === "components") {
    if (!state.length)
      return refuse(`tarjan-scc "${name}" trap ${trapId} components over empty graph — add an edge first; nothing journaled`);
    const adj = new Map<string, string[]>();
    for (const e of state) {
      const [f, t] = e.split(">");
      if (!adj.has(f)) adj.set(f, []);
      if (!adj.has(t)) adj.set(t, []);
      adj.get(f)!.push(t);
    }
    for (const v of adj.values()) v.sort();
    const index = new Map<string, number>();
    const low = new Map<string, number>();
    const onStack = new Set<string>();
    const stack: string[] = [];
    const found: string[][] = [];
    let counter = 0;
    const strongconnect = (v: string): void => {
      index.set(v, counter); low.set(v, counter); counter++;
      stack.push(v); onStack.add(v);
      for (const wNode of adj.get(v) ?? []) {
        if (!index.has(wNode)) {
          strongconnect(wNode);
          low.set(v, Math.min(low.get(v)!, low.get(wNode)!));
        } else if (onStack.has(wNode)) {
          low.set(v, Math.min(low.get(v)!, index.get(wNode)!));
        }
      }
      if (low.get(v) === index.get(v)) {
        const comp: string[] = [];
        let wNode = "";
        do { wNode = stack.pop()!; onStack.delete(wNode); comp.push(wNode); } while (wNode !== v);
        found.push(comp.sort());
      }
    };
    for (const v of [...adj.keys()].sort())
      if (!index.has(v)) strongconnect(v);
    found.sort((a, b) => a[0] < b[0] ? -1 : 1);
    const items = found.map((c) => c.join("+"));
    history.push(items.join(","));
    value = base("componented", "components", found.length, items, 1);
    event = "tarjan-scc-componented";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "graph", state.length, [...state], 0);
    event = "tarjan-scc-status";
  }
  writeTrapResult(host, "tarjanScc", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- max-flow
/** One max-flow trap (2026-12-23r slice 6)
 * — see agentts.ts maxFlow(). Journal-derived per
 * name per run (max-flow-edge-added, max-flow-flowed, max-flow-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveMaxFlowTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "MaxFlowRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`max-flow trap ${trapId} for run ${runId} carries a non-object spec — max-flow is {name?, op, from?, to?, capacity?, source?, sink?}; nothing journaled`);
  }
  const allowed = ["name", "op", "from", "to", "capacity", "source", "sink"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `max-flow trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a max-flow trap (they would journal); nothing journaled`
      : `max-flow trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`max-flow trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`max-flow trap ${trapId} name "${name}" is secret-named — name the max-flow, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-edge", "flow", "status"].includes(op)) {
    return refuse(`max-flow "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-edge", "flow", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`max-flow "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-edge") {
    if (!validName(arg.from) || !validName(arg.to) || !validInt(arg.capacity, 1, 1000000))
      return refuse(`max-flow "${name}" trap ${trapId} from/to must be names and capacity an integer 1..1000000; nothing journaled`);
    if ((w = wrongOp(present("source", "sink"), "from/to/capacity only"))) return w;
  }
  if (op === "flow") {
    if (!validName(arg.source) || !validName(arg.sink))
      return refuse(`max-flow "${name}" trap ${trapId} source/sink must be names; nothing journaled`);
    if ((w = wrongOp(present("from", "to", "capacity"), "source/sink only"))) return w;
  }
  if (op === "status") {
    if ((w = wrongOp(present("from", "to", "capacity", "source", "sink"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["max-flow-edge-added", "max-flow-flowed", "max-flow-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "maxFlow", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`max-flow "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.edges ?? []) as string[])];
  let history: string[] = [...((last?.flows ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: state.length, count: history.length, changed,
    edges: [...state], flows: [...history] });
  if (op === "add-edge") {
    if (arg.from === arg.to)
      return refuse(`max-flow "${name}" trap ${trapId} self-edge "${arg.from}>${arg.to}" — an edge joins two distinct nodes; nothing journaled`);
    const edge = `${arg.from}>${arg.to}:${arg.capacity}`;
    if (state.some((e) => e.startsWith(`${arg.from}>${arg.to}:`)))
      return refuse(`max-flow "${name}" trap ${trapId} duplicate edge "${arg.from}>${arg.to}" — each directed edge is added once; nothing journaled`);
    if (state.length >= 128)
      return refuse(`max-flow "${name}" trap ${trapId} edge cap 128 reached; nothing journaled`);
    state.push(edge);
    value = base("edge-added", edge, state.length, [edge], 1);
    event = "max-flow-edge-added";
  } else if (op === "flow") {
    const parsed = state.map((e) => {
      const m = e.match(/^(.+)>(.+):(\d+)$/)!;
      return { from: m[1], to: m[2], capacity: Number(m[3]) };
    });
    const nodes = new Set(parsed.flatMap((e) => [e.from, e.to]));
    if (!nodes.has(arg.source) || !nodes.has(arg.sink))
      return refuse(`max-flow "${name}" trap ${trapId} unknown ${!nodes.has(arg.source) ? "source" : "sink"} "${!nodes.has(arg.source) ? arg.source : arg.sink}" — source/sink must appear in an edge; nothing journaled`);
    if (arg.source === arg.sink)
      return refuse(`max-flow "${name}" trap ${trapId} same source and sink "${arg.source}" — name two distinct endpoints; nothing journaled`);
    const residual = new Map<string, Map<string, number>>();
    const link = (f: string, t: string, c: number) => {
      if (!residual.has(f)) residual.set(f, new Map());
      residual.get(f)!.set(t, (residual.get(f)!.get(t) ?? 0) + c);
    };
    for (const e of parsed) { link(e.from, e.to, e.capacity); link(e.to, e.from, 0); }
    let flow = 0;
    for (;;) {
      const parent = new Map<string, string>([[arg.source, ""]]);
      const queue = [arg.source];
      while (queue.length && !parent.has(arg.sink)) {
        const u = queue.shift()!;
        for (const v of [...(residual.get(u)?.keys() ?? [])].sort()) {
          if (!parent.has(v) && (residual.get(u)?.get(v) ?? 0) > 0) {
            parent.set(v, u); queue.push(v);
          }
        }
      }
      if (!parent.has(arg.sink)) break;
      let aug = Infinity;
      for (let v = arg.sink; v !== arg.source; v = parent.get(v)!)
        aug = Math.min(aug, residual.get(parent.get(v)!)!.get(v)!);
      for (let v = arg.sink; v !== arg.source; v = parent.get(v)!) {
        const u = parent.get(v)!;
        residual.get(u)!.set(v, residual.get(u)!.get(v)! - aug);
        residual.get(v)!.set(u, (residual.get(v)!.get(u) ?? 0) + aug);
      }
      flow += aug;
    }
    const reachable = new Set<string>([arg.source]);
    const queue = [arg.source];
    while (queue.length) {
      const u = queue.shift()!;
      for (const v of [...(residual.get(u)?.keys() ?? [])].sort())
        if (!reachable.has(v) && (residual.get(u)?.get(v) ?? 0) > 0) {
          reachable.add(v); queue.push(v);
        }
    }
    const cut = parsed
      .filter((e) => reachable.has(e.from) && !reachable.has(e.to))
      .reduce((a, e) => a + e.capacity, 0);
    history.push(`${arg.source}>${arg.sink}:${flow}:${cut}`);
    value = base("flowed", `${arg.source}>${arg.sink}`, flow,
      [`flow=${flow}`, `cut=${cut}`, `reachable=${[...reachable].sort().join(",")}`], 1);
    event = "max-flow-flowed";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "graph", state.length, [...state], 0);
    event = "max-flow-status";
  }
  writeTrapResult(host, "maxFlow", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- assignment
/** One assignment trap (2026-12-23r slice 7)
 * — see agentts.ts assignment(). Journal-derived per
 * name per run (assignment-cost-added, assignment-assigned, assignment-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveAssignmentTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "AssignmentRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`assignment trap ${trapId} for run ${runId} carries a non-object spec — assignment is {name?, op, worker?, task?, cost?}; nothing journaled`);
  }
  const allowed = ["name", "op", "worker", "task", "cost"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `assignment trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a assignment trap (they would journal); nothing journaled`
      : `assignment trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`assignment trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`assignment trap ${trapId} name "${name}" is secret-named — name the assignment, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-cost", "assign", "status"].includes(op)) {
    return refuse(`assignment "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-cost", "assign", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`assignment "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-cost") {
    if (!validName(arg.worker) || !validName(arg.task) || !validInt(arg.cost, 0, 1000000))
      return refuse(`assignment "${name}" trap ${trapId} worker/task must be names and cost an integer 0..1000000; nothing journaled`);
  }
  if (op === "assign") {
    if ((w = wrongOp(present("worker", "task", "cost"), "no fields"))) return w;
  }
  if (op === "status") {
    if ((w = wrongOp(present("worker", "task", "cost"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["assignment-cost-added", "assignment-assigned", "assignment-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "assignment", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`assignment "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.costs ?? []) as string[])];
  let history: string[] = [...((last?.assignments ?? []) as string[])];
  const base = (status: string, key: string | null, value: number,
    items: string[], changed: number) => ({ name, op, status, key, value, items,
    total: state.length, count: history.length, changed,
    costs: [...state], assignments: [...history] });
  if (op === "add-cost") {
    const cell = `${arg.worker}>${arg.task}:${arg.cost}`;
    if (state.some((e) => e.startsWith(`${arg.worker}>${arg.task}:`)))
      return refuse(`assignment "${name}" trap ${trapId} duplicate cell "${arg.worker}>${arg.task}" — each worker-task cost is added once; nothing journaled`);
    if (state.length >= 64)
      return refuse(`assignment "${name}" trap ${trapId} cost cap 64 reached; nothing journaled`);
    state.push(cell);
    value = base("cost-added", cell, state.length, [cell], 1);
    event = "assignment-cost-added";
  } else if (op === "assign") {
    if (!state.length)
      return refuse(`assignment "${name}" trap ${trapId} assign over empty matrix — add a cost first; nothing journaled`);
    const grid = new Map<string, number>();
    const workers = new Set<string>();
    const tasks = new Set<string>();
    for (const e of state) {
      const m = e.match(/^(.+)>(.+):(\d+)$/)!;
      grid.set(`${m[1]}>${m[2]}`, Number(m[3]));
      workers.add(m[1]); tasks.add(m[2]);
    }
    const ws = [...workers].sort();
    const ts = [...tasks].sort();
    if (ws.length !== ts.length || ws.length > 8 ||
        ws.some((wkr) => ts.some((tsk) => !grid.has(`${wkr}>${tsk}`))))
      return refuse(`assignment "${name}" trap ${trapId} incomplete matrix — need a complete square cost matrix of at most 8 workers/tasks, got ${ws.length} workers and ${ts.length} tasks with ${state.length} cells; nothing journaled`);
    const n = ws.length;
    const dp = new Array<number>(1 << n).fill(Infinity);
    const pick = new Array<number>(1 << n).fill(-1);
    dp[0] = 0;
    for (let mask = 0; mask < (1 << n); mask++) {
      const i = [...Array(n).keys()].filter((b) => mask & (1 << b)).length;
      if (i >= n || dp[mask] === Infinity) continue;
      for (let j = 0; j < n; j++) {
        if (mask & (1 << j)) continue;
        const next = mask | (1 << j);
        const total = dp[mask] + grid.get(`${ws[i]}>${ts[j]}`)!;
        if (total < dp[next]) { dp[next] = total; pick[next] = j; }
      }
    }
    const pairs: string[] = [];
    for (let mask = (1 << n) - 1; mask !== 0;) {
      const j = pick[mask];
      const i = [...Array(n).keys()].filter((b) => mask & (1 << b)).length - 1;
      pairs.unshift(`${ws[i]}=${ts[j]}`);
      mask &= ~(1 << j);
    }
    history.push(pairs.join(","));
    value = base("assigned", "assignment", dp[(1 << n) - 1], pairs, 1);
    event = "assignment-assigned";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "matrix", state.length, [...state], 0);
    event = "assignment-status";
  }
  writeTrapResult(host, "assignment", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- floyd-warshall
/** One floyd-warshall trap (2026-12-23s slice 1)
 * — see agentts.ts floydWarshall(). Journal-derived per
 * name per run (floyd-warshall-edge-added, floyd-warshall-all-pairs, floyd-warshall-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveFloydWarshallTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "FloydWarshallRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`floyd-warshall trap ${trapId} for run ${runId} carries a non-object spec — floyd-warshall is {name?, op, from?, to?, weight?}; nothing journaled`);
  }
  const allowed = ["name", "op", "from", "to", "weight"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `floyd-warshall trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a floyd-warshall trap (they would journal); nothing journaled`
      : `floyd-warshall trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`floyd-warshall trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`floyd-warshall trap ${trapId} name "${name}" is secret-named — name the floyd-warshall, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-edge", "all-pairs", "status"].includes(op)) {
    return refuse(`floyd-warshall "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-edge", "all-pairs", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNum = (v: any, hi: number) =>
    typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const r6 = (v: number) => { const r = Math.round(v * 1e6) / 1e6; return Object.is(r, -0) ? 0 : r; };
  const fmt = (v: number) => String(r6(v));
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`floyd-warshall "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-edge") {
    if (!validName(arg.from) || !validName(arg.to) || !validInt(arg.weight, -1000000, 1000000))
      return refuse(`floyd-warshall "${name}" trap ${trapId} from/to must be names and weight an integer -1000000..1000000; nothing journaled`);
    if (arg.from === arg.to)
      return refuse(`floyd-warshall "${name}" trap ${trapId} self-edge "${arg.from}" — an edge needs two distinct nodes; nothing journaled`);
  }
  if (op === "all-pairs") {
    if ((w = wrongOp(present("weight"), "optional from/to only"))) return w;
    if ((arg.from === undefined) !== (arg.to === undefined) ||
        (arg.from !== undefined && (!validName(arg.from) || !validName(arg.to))))
      return refuse(`floyd-warshall "${name}" trap ${trapId} from/to must both be names or both absent; nothing journaled`);
  }
  if (op === "status") {
    if ((w = wrongOp(present("from", "to", "weight"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["floyd-warshall-edge-added", "floyd-warshall-all-pairs", "floyd-warshall-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "floyd-warshall", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`floyd-warshall "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.edges ?? []) as string[])];
  let history: string[] = [...((last?.routes ?? []) as string[])];
  const base = (status: string, key: string | null, value: number | null,
    items: string[], changed: number, total = state.length) => ({ name, op, status, key, value, items,
    total, count: history.length, changed,
    edges: [...state], routes: [...history] });
  if (op === "add-edge") {
    const edge = `${arg.from}>${arg.to}:${arg.weight}`;
    if (state.some((e) => e.startsWith(`${arg.from}>${arg.to}:`)))
      return refuse(`floyd-warshall "${name}" trap ${trapId} duplicate edge "${arg.from}>${arg.to}" — each directed edge is added once; nothing journaled`);
    const nodes = new Set<string>();
    for (const e of state) { const m = e.match(/^(.+)>(.+):(-?\d+)$/)!; nodes.add(m[1]); nodes.add(m[2]); }
    nodes.add(arg.from); nodes.add(arg.to);
    if (nodes.size > 16)
      return refuse(`floyd-warshall "${name}" trap ${trapId} node cap 16 reached; nothing journaled`);
    if (state.length >= 64)
      return refuse(`floyd-warshall "${name}" trap ${trapId} edge cap 64 reached; nothing journaled`);
    state.push(edge);
    value = base("edge-added", edge, state.length, [edge], 1);
    event = "floyd-warshall-edge-added";
  } else if (op === "all-pairs") {
    if (!state.length)
      return refuse(`floyd-warshall "${name}" trap ${trapId} all-pairs over empty graph — no known nodes, add an edge first; nothing journaled`);
    const nodeSet = new Set<string>();
    const parsed: [string, string, number][] = [];
    for (const e of state) { const m = e.match(/^(.+)>(.+):(-?\d+)$/)!; parsed.push([m[1], m[2], Number(m[3])]); nodeSet.add(m[1]); nodeSet.add(m[2]); }
    const nodes = [...nodeSet].sort();
    if (arg.from !== undefined && (!nodeSet.has(arg.from) || !nodeSet.has(arg.to)))
      return refuse(`floyd-warshall "${name}" trap ${trapId} unknown node "${!nodeSet.has(arg.from) ? arg.from : arg.to}" — known nodes are ${nodes.join(",")}; nothing journaled`);
    const idx = new Map(nodes.map((nd, i) => [nd, i]));
    const n = nodes.length;
    const dist = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => i === j ? 0 : Infinity));
    const nxt: (string | null)[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => i === j ? nodes[i] : null));
    for (const [f, t, wt] of parsed) { dist[idx.get(f)!][idx.get(t)!] = wt; nxt[idx.get(f)!][idx.get(t)!] = t; }
    for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const via = dist[i][k] + dist[k][j];
      if (via < dist[i][j]) { dist[i][j] = via; nxt[i][j] = nxt[i][k]; }
    }
    for (let i = 0; i < n; i++) if (dist[i][i] < 0)
      return refuse(`floyd-warshall "${name}" trap ${trapId} negative cycle through "${nodes[i]}" — shortest paths are unbounded; nothing journaled`);
    const item = (i: number, j: number) => `${nodes[i]}>${nodes[j]}=${dist[i][j] === Infinity ? "inf" : dist[i][j]}/${nxt[i][j] ?? "-"}`;
    let items: string[]; let key: string; let totalDist = 0;
    if (arg.from !== undefined) {
      const i = idx.get(arg.from)!, j = idx.get(arg.to)!;
      if (dist[i][j] === Infinity)
        return refuse(`floyd-warshall "${name}" trap ${trapId} unreachable pair "${arg.from}>${arg.to}" — no directed path; nothing journaled`);
      items = [item(i, j)]; key = `${arg.from}>${arg.to}`; totalDist = dist[i][j];
    } else {
      items = [];
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        items.push(item(i, j));
        if (dist[i][j] !== Infinity) totalDist += dist[i][j];
      }
      key = "all-pairs";
    }
    history.push(items.join(";"));
    value = base("all-pairs", key, totalDist, items, 1);
    event = "floyd-warshall-all-pairs";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "graph", state.length, [...state], 0);
    event = "floyd-warshall-status";
  }
  writeTrapResult(host, "floyd-warshall", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- welford
/** One welford trap (2026-12-23s slice 2)
 * — see agentts.ts welford(). Journal-derived per
 * name per run (welford-observed, welford-stats, welford-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveWelfordTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "WelfordRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`welford trap ${trapId} for run ${runId} carries a non-object spec — welford is {name?, op, value?}; nothing journaled`);
  }
  const allowed = ["name", "op", "value"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `welford trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a welford trap (they would journal); nothing journaled`
      : `welford trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`welford trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`welford trap ${trapId} name "${name}" is secret-named — name the welford, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["observe", "stats", "status"].includes(op)) {
    return refuse(`welford "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["observe", "stats", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNum = (v: any, hi: number) =>
    typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const r6 = (v: number) => { const r = Math.round(v * 1e6) / 1e6; return Object.is(r, -0) ? 0 : r; };
  const fmt = (v: number) => String(r6(v));
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`welford "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "observe") {
    if (!validNum(arg.value, 1000000000))
      return refuse(`welford "${name}" trap ${trapId} value must be a finite number with abs at most 1000000000 — non-finite values never enter the aggregate; nothing journaled`);
  }
  if (op === "stats") {
    if ((w = wrongOp(present("value"), "no fields"))) return w;
  }
  if (op === "status") {
    if ((w = wrongOp(present("value"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["welford-observed", "welford-stats", "welford-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "welford", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`welford "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.aggregate ?? []) as string[])];
  let history: string[] = [...((last?.summaries ?? []) as string[])];
  const base = (status: string, key: string | null, value: number | null,
    items: string[], changed: number, total = state.length) => ({ name, op, status, key, value, items,
    total, count: history.length, changed,
    aggregate: [...state], summaries: [...history] });
  const parseAgg = () => {
    if (!state.length) return { n: 0, mean: 0, m2: 0, min: 0, max: 0 };
    const m = state[0].match(/^n=(\d+),mean=([^,]+),m2=([^,]+),min=([^,]+),max=(.+)$/)!;
    return { n: Number(m[1]), mean: Number(m[2]), m2: Number(m[3]), min: Number(m[4]), max: Number(m[5]) };
  };
  const agg = parseAgg();
  const statsItems = (a: typeof agg) => {
    const variance = a.m2 / a.n;
    const sample = a.n > 1 ? a.m2 / (a.n - 1) : 0;
    return [`count=${a.n}`, `mean=${fmt(a.mean)}`, `variance=${fmt(variance)}`,
      `sampleVariance=${fmt(sample)}`, `stddev=${fmt(Math.sqrt(variance))}`,
      `min=${fmt(a.min)}`, `max=${fmt(a.max)}`];
  };
  if (op === "observe") {
    if (agg.n >= 1000000)
      return refuse(`welford "${name}" trap ${trapId} observation cap 1000000 reached; nothing journaled`);
    const n = agg.n + 1;
    const delta = arg.value - agg.mean;
    const mean = agg.mean + delta / n;
    const m2 = agg.m2 + delta * (arg.value - mean);
    const next = { n, mean, m2,
      min: agg.n ? Math.min(agg.min, arg.value) : arg.value,
      max: agg.n ? Math.max(agg.max, arg.value) : arg.value };
    state = [`n=${n},mean=${mean},m2=${m2},min=${next.min},max=${next.max}`];
    value = base("observed", `n=${n}`, r6(mean), statsItems(next), 1, n);
    event = "welford-observed";
  } else if (op === "stats") {
    if (!agg.n)
      return refuse(`welford "${name}" trap ${trapId} stats over empty — observe a value first; nothing journaled`);
    const items = statsItems(agg);
    history.push(items.join(","));
    value = base("stats", "stats", r6(agg.mean), items, 1, agg.n);
    event = "welford-stats";
  } else {
    if (!agg.n) value = base("empty", null, 0, [], 0, 0);
    else value = base("status", "aggregate", r6(agg.mean), statsItems(agg), 0, agg.n);
    event = "welford-status";
  }
  writeTrapResult(host, "welford", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- linear-regression
/** One linear-regression trap (2026-12-23s slice 3)
 * — see agentts.ts linearRegression(). Journal-derived per
 * name per run (linear-regression-point-added, linear-regression-fitted, linear-regression-predicted, linear-regression-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveLinearRegressionTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "LinearRegressionRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`linear-regression trap ${trapId} for run ${runId} carries a non-object spec — linear-regression is {name?, op, x?, y?}; nothing journaled`);
  }
  const allowed = ["name", "op", "x", "y"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `linear-regression trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a linear-regression trap (they would journal); nothing journaled`
      : `linear-regression trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`linear-regression trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`linear-regression trap ${trapId} name "${name}" is secret-named — name the linear-regression, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-point", "fit", "predict", "status"].includes(op)) {
    return refuse(`linear-regression "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-point", "fit", "predict", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNum = (v: any, hi: number) =>
    typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const r6 = (v: number) => { const r = Math.round(v * 1e6) / 1e6; return Object.is(r, -0) ? 0 : r; };
  const fmt = (v: number) => String(r6(v));
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`linear-regression "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-point") {
    if (!validNum(arg.x, 1000000) || !validNum(arg.y, 1000000))
      return refuse(`linear-regression "${name}" trap ${trapId} x/y must be finite numbers with abs at most 1000000; nothing journaled`);
  }
  if (op === "fit") {
    if ((w = wrongOp(present("x", "y"), "no fields"))) return w;
  }
  if (op === "predict") {
    if ((w = wrongOp(present("y"), "x only"))) return w;
    if (!validNum(arg.x, 1000000))
      return refuse(`linear-regression "${name}" trap ${trapId} x must be a finite number with abs at most 1000000; nothing journaled`);
  }
  if (op === "status") {
    if ((w = wrongOp(present("x", "y"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["linear-regression-point-added", "linear-regression-fitted", "linear-regression-predicted", "linear-regression-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "linear-regression", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`linear-regression "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.points ?? []) as string[])];
  let history: string[] = [...((last?.fits ?? []) as string[])];
  const base = (status: string, key: string | null, value: number | null,
    items: string[], changed: number, total = state.length) => ({ name, op, status, key, value, items,
    total, count: history.length, changed,
    points: [...state], fits: [...history] });
  if (op === "add-point") {
    const point = `${fmt(arg.x)},${fmt(arg.y)}`;
    if (state.includes(point))
      return refuse(`linear-regression "${name}" trap ${trapId} duplicate point "${point}" — each observation is added once; nothing journaled`);
    if (state.length >= 256)
      return refuse(`linear-regression "${name}" trap ${trapId} point cap 256 reached; nothing journaled`);
    state.push(point);
    value = base("point-added", point, state.length, [point], 1);
    event = "linear-regression-point-added";
  } else if (op === "fit") {
    if (state.length < 2)
      return refuse(`linear-regression "${name}" trap ${trapId} fit over fewer than two points — add at least two points first; nothing journaled`);
    const pts = state.map((p) => p.split(",").map(Number) as [number, number]);
    const n = pts.length;
    const xbar = pts.reduce((s, p) => s + p[0], 0) / n;
    const ybar = pts.reduce((s, p) => s + p[1], 0) / n;
    let sxx = 0, sxy = 0, syy = 0;
    for (const [x, y] of pts) { sxx += (x - xbar) ** 2; sxy += (x - xbar) * (y - ybar); syy += (y - ybar) ** 2; }
    if (sxx === 0)
      return refuse(`linear-regression "${name}" trap ${trapId} degenerate x-variance — every x is ${fmt(xbar)}, slope is undefined; nothing journaled`);
    const slope = sxy / sxx;
    const intercept = ybar - slope * xbar;
    const r2 = syy === 0 ? 1 : (sxy * sxy) / (sxx * syy);
    const items = [`slope=${fmt(slope)}`, `intercept=${fmt(intercept)}`, `r2=${fmt(r2)}`, `count=${n}`];
    history.push(items.join(","));
    value = base("fitted", "fit", r6(slope), items, 1);
    event = "linear-regression-fitted";
  } else if (op === "predict") {
    if (!history.length)
      return refuse(`linear-regression "${name}" trap ${trapId} predict before fit — fit the points first; nothing journaled`);
    const m = history[history.length - 1].match(/^slope=([^,]+),intercept=([^,]+),r2=([^,]+),count=(\d+)$/)!;
    const y = Number(m[1]) * arg.x + Number(m[2]);
    const items = [`x=${fmt(arg.x)}`, `y=${fmt(y)}`];
    value = base("predicted", `x=${fmt(arg.x)}`, r6(y), items, 1);
    event = "linear-regression-predicted";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "points", state.length, [...state], 0);
    event = "linear-regression-status";
  }
  writeTrapResult(host, "linear-regression", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- decision-tree
/** One decision-tree trap (2026-12-23s slice 4)
 * — see agentts.ts decisionTree(). Journal-derived per
 * name per run (decision-tree-example-added, decision-tree-trained, decision-tree-classified, decision-tree-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveDecisionTreeTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "DecisionTreeRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`decision-tree trap ${trapId} for run ${runId} carries a non-object spec — decision-tree is {name?, op, features?, label?}; nothing journaled`);
  }
  const allowed = ["name", "op", "features", "label"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `decision-tree trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a decision-tree trap (they would journal); nothing journaled`
      : `decision-tree trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`decision-tree trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`decision-tree trap ${trapId} name "${name}" is secret-named — name the decision-tree, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-example", "train", "classify", "status"].includes(op)) {
    return refuse(`decision-tree "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-example", "train", "classify", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNum = (v: any, hi: number) =>
    typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const r6 = (v: number) => { const r = Math.round(v * 1e6) / 1e6; return Object.is(r, -0) ? 0 : r; };
  const fmt = (v: number) => String(r6(v));
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`decision-tree "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  const validFeatures = (v: any) => Array.isArray(v) && v.length >= 1 && v.length <= 8 &&
    v.every((f: any) => typeof f === "string" && /^[A-Za-z][A-Za-z0-9_-]*=[A-Za-z0-9_-]+$/.test(f) &&
      !isSecretStateKey(f.split("=")[0])) &&
    new Set(v.map((f: string) => f.split("=")[0])).size === v.length;
  if (op === "add-example") {
    if (!validFeatures(arg.features) || !validText(arg.label, 64))
      return refuse(`decision-tree "${name}" trap ${trapId} features must be 1..8 key=value strings with distinct keys and label a plain word; nothing journaled`);
  }
  if (op === "train") {
    if ((w = wrongOp(present("features", "label"), "no fields"))) return w;
  }
  if (op === "classify") {
    if ((w = wrongOp(present("label"), "features only"))) return w;
    if (!validFeatures(arg.features))
      return refuse(`decision-tree "${name}" trap ${trapId} features must be 1..8 key=value strings with distinct keys; nothing journaled`);
  }
  if (op === "status") {
    if ((w = wrongOp(present("features", "label"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["decision-tree-example-added", "decision-tree-trained", "decision-tree-classified", "decision-tree-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "decision-tree", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`decision-tree "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.examples ?? []) as string[])];
  let history: string[] = [...((last?.trees ?? []) as string[])];
  const base = (status: string, key: string | null, value: number | null,
    items: string[], changed: number, total = state.length) => ({ name, op, status, key, value, items,
    total, count: history.length, changed,
    examples: [...state], trees: [...history] });
  const encodeFeatures = (fs: string[]) => [...fs].sort().join(",");
  if (op === "add-example") {
    if (state.length >= 64)
      return refuse(`decision-tree "${name}" trap ${trapId} example cap 64 reached; nothing journaled`);
    const example = `${encodeFeatures(arg.features)}=>${arg.label}`;
    state.push(example);
    value = base("example-added", example, state.length, [example], 1);
    event = "decision-tree-example-added";
  } else if (op === "train") {
    if (!state.length)
      return refuse(`decision-tree "${name}" trap ${trapId} train over empty — add an example first; nothing journaled`);
    const examples = state.map((e) => {
      const [feat, label] = e.split("=>");
      const map = new Map(feat.split(",").map((kv) => kv.split("=") as [string, string]));
      return { map, label, feat };
    });
    const keySets = new Set(examples.map((e) => [...e.map.keys()].sort().join(",")));
    if (keySets.size !== 1)
      return refuse(`decision-tree "${name}" trap ${trapId} inconsistent feature keys — every example needs the same feature keys; nothing journaled`);
    const byFeat = new Map<string, string>();
    for (const e of examples) {
      const prev = byFeat.get(e.feat);
      if (prev !== undefined && prev !== e.label)
        return refuse(`decision-tree "${name}" trap ${trapId} inconsistent labels for "${e.feat}" — both "${prev}" and "${e.label}"; nothing journaled`);
      byFeat.set(e.feat, e.label);
    }
    const entropy = (rows: typeof examples) => {
      const counts = new Map<string, number>();
      for (const r of rows) counts.set(r.label, (counts.get(r.label) ?? 0) + 1);
      let h = 0;
      for (const c of counts.values()) { const p = c / rows.length; h -= p * Math.log2(p); }
      return h;
    };
    const majority = (rows: typeof examples) => {
      const counts = new Map<string, number>();
      for (const r of rows) counts.set(r.label, (counts.get(r.label) ?? 0) + 1);
      return [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0];
    };
    const build = (rows: typeof examples, features: string[], depth: number): any => {
      if (new Set(rows.map((r) => r.label)).size === 1 || !features.length || depth >= 4)
        return { label: majority(rows) };
      const baseH = entropy(rows);
      let bestFeature: string | null = null; let bestGain = 0;
      for (const f of [...features].sort()) {
        const groups = new Map<string, typeof examples>();
        for (const r of rows) {
          const v = r.map.get(f)!;
          if (!groups.has(v)) groups.set(v, []);
          groups.get(v)!.push(r);
        }
        let rest = 0;
        for (const g of groups.values()) rest += (g.length / rows.length) * entropy(g);
        const gain = baseH - rest;
        if (gain > bestGain + 1e-12) { bestGain = gain; bestFeature = f; }
      }
      if (!bestFeature) return { label: majority(rows) };
      const groups = new Map<string, typeof examples>();
      for (const r of rows) {
        const v = r.map.get(bestFeature)!;
        if (!groups.has(v)) groups.set(v, []);
        groups.get(v)!.push(r);
      }
      const branches: Record<string, any> = {};
      for (const v of [...groups.keys()].sort())
        branches[v] = build(groups.get(v)!, features.filter((f) => f !== bestFeature), depth + 1);
      return { feature: bestFeature, branches };
    };
    const tree = build(examples, [...examples[0].map.keys()], 0);
    const rules: string[] = [];
    const walk = (node: any, path: string[]) => {
      if (node.label !== undefined) { rules.push(`${path.length ? path.join(",") : "*"}=>${node.label}`); return; }
      for (const v of Object.keys(node.branches).sort())
        walk(node.branches[v], [...path, `${node.feature}=${v}`]);
    };
    walk(tree, []);
    history.push(JSON.stringify(tree));
    value = base("trained", "tree", rules.length, rules, 1);
    event = "decision-tree-trained";
  } else if (op === "classify") {
    if (!history.length)
      return refuse(`decision-tree "${name}" trap ${trapId} classify before train — train the examples first; nothing journaled`);
    const input = new Map((arg.features as string[]).map((kv) => kv.split("=") as [string, string]));
    let node = JSON.parse(history[history.length - 1]);
    const path: string[] = [];
    while (node.label === undefined) {
      const v = input.get(node.feature);
      if (v === undefined)
        return refuse(`decision-tree "${name}" trap ${trapId} missing feature "${node.feature}" — classify needs every split feature; nothing journaled`);
      if (!(v in node.branches))
        return refuse(`decision-tree "${name}" trap ${trapId} unknown feature value "${node.feature}=${v}" — trained values are ${Object.keys(node.branches).sort().join(",")}; nothing journaled`);
      path.push(`${node.feature}=${v}`);
      node = node.branches[v];
    }
    const items = [`label=${node.label}`, `path=${path.length ? path.join(",") : "*"}`];
    value = base("classified", node.label, path.length, items, 1);
    event = "decision-tree-classified";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "examples", state.length, [...state], 0);
    event = "decision-tree-status";
  }
  writeTrapResult(host, "decision-tree", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- min-cost-flow
/** One min-cost-flow trap (2026-12-23s slice 5)
 * — see agentts.ts minCostFlow(). Journal-derived per
 * name per run (min-cost-flow-edge-added, min-cost-flow-flowed, min-cost-flow-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveMinCostFlowTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "MinCostFlowRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`min-cost-flow trap ${trapId} for run ${runId} carries a non-object spec — min-cost-flow is {name?, op, from?, to?, capacity?, cost?, source?, sink?, amount?}; nothing journaled`);
  }
  const allowed = ["name", "op", "from", "to", "capacity", "cost", "source", "sink", "amount"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `min-cost-flow trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a min-cost-flow trap (they would journal); nothing journaled`
      : `min-cost-flow trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`min-cost-flow trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`min-cost-flow trap ${trapId} name "${name}" is secret-named — name the min-cost-flow, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-edge", "flow", "status"].includes(op)) {
    return refuse(`min-cost-flow "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-edge", "flow", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNum = (v: any, hi: number) =>
    typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const r6 = (v: number) => { const r = Math.round(v * 1e6) / 1e6; return Object.is(r, -0) ? 0 : r; };
  const fmt = (v: number) => String(r6(v));
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`min-cost-flow "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-edge") {
    if ((w = wrongOp(present("source", "sink", "amount"), "from/to/capacity/cost only"))) return w;
    if (!validName(arg.from) || !validName(arg.to) || !validInt(arg.capacity, 1, 1000000) || !validInt(arg.cost, 0, 1000000))
      return refuse(`min-cost-flow "${name}" trap ${trapId} from/to must be names, capacity an integer 1..1000000 and cost an integer 0..1000000; nothing journaled`);
    if (arg.from === arg.to)
      return refuse(`min-cost-flow "${name}" trap ${trapId} self-edge "${arg.from}" — an edge needs two distinct nodes; nothing journaled`);
  }
  if (op === "flow") {
    if ((w = wrongOp(present("from", "to", "capacity", "cost"), "source/sink/amount only"))) return w;
    if (!validName(arg.source) || !validName(arg.sink) || !validInt(arg.amount, 1, 1000000))
      return refuse(`min-cost-flow "${name}" trap ${trapId} source/sink must be names and amount an integer 1..1000000; nothing journaled`);
    if (arg.source === arg.sink)
      return refuse(`min-cost-flow "${name}" trap ${trapId} same source and sink "${arg.source}" — flow needs two distinct nodes; nothing journaled`);
  }
  if (op === "status") {
    if ((w = wrongOp(present("from", "to", "capacity", "cost", "source", "sink", "amount"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["min-cost-flow-edge-added", "min-cost-flow-flowed", "min-cost-flow-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "min-cost-flow", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`min-cost-flow "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.edges ?? []) as string[])];
  let history: string[] = [...((last?.flows ?? []) as string[])];
  const base = (status: string, key: string | null, value: number | null,
    items: string[], changed: number, total = state.length) => ({ name, op, status, key, value, items,
    total, count: history.length, changed,
    edges: [...state], flows: [...history] });
  if (op === "add-edge") {
    const edge = `${arg.from}>${arg.to}:${arg.capacity}@${arg.cost}`;
    if (state.some((e) => e.startsWith(`${arg.from}>${arg.to}:`)))
      return refuse(`min-cost-flow "${name}" trap ${trapId} duplicate edge "${arg.from}>${arg.to}" — each directed edge is added once; nothing journaled`);
    const nodes = new Set<string>();
    for (const e of state) { const m = e.match(/^(.+)>(.+):(\d+)@(\d+)$/)!; nodes.add(m[1]); nodes.add(m[2]); }
    nodes.add(arg.from); nodes.add(arg.to);
    if (nodes.size > 32)
      return refuse(`min-cost-flow "${name}" trap ${trapId} node cap 32 reached; nothing journaled`);
    if (state.length >= 128)
      return refuse(`min-cost-flow "${name}" trap ${trapId} edge cap 128 reached; nothing journaled`);
    state.push(edge);
    value = base("edge-added", edge, state.length, [edge], 1);
    event = "min-cost-flow-edge-added";
  } else if (op === "flow") {
    const parsed = state.map((e) => {
      const m = e.match(/^(.+)>(.+):(\d+)@(\d+)$/)!;
      return { from: m[1], to: m[2], cap: Number(m[3]), cost: Number(m[4]), flow: 0 };
    }).sort((a, b) => a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : 1);
    const nodeSet = new Set<string>();
    for (const e of parsed) { nodeSet.add(e.from); nodeSet.add(e.to); }
    if (!nodeSet.has(arg.source) || !nodeSet.has(arg.sink))
      return refuse(`min-cost-flow "${name}" trap ${trapId} unknown ${!nodeSet.has(arg.source) ? "source" : "sink"} "${!nodeSet.has(arg.source) ? arg.source : arg.sink}" — known nodes are ${[...nodeSet].sort().join(",") || "none"}; nothing journaled`);
    const nodes = [...nodeSet].sort();
    let sent = 0; let totalCost = 0;
    while (sent < arg.amount) {
      const dist = new Map<string, number>(nodes.map((nd) => [nd, Infinity]));
      const prev = new Map<string, { edge: typeof parsed[number]; dir: 1 | -1 }>();
      dist.set(arg.source, 0);
      for (let iter = 0; iter < nodes.length; iter++) {
        let changed = false;
        for (const e of parsed) {
          if (e.flow < e.cap && dist.get(e.from)! + e.cost < dist.get(e.to)!) {
            dist.set(e.to, dist.get(e.from)! + e.cost);
            prev.set(e.to, { edge: e, dir: 1 }); changed = true;
          }
          if (e.flow > 0 && dist.get(e.to)! - e.cost < dist.get(e.from)!) {
            dist.set(e.from, dist.get(e.to)! - e.cost);
            prev.set(e.from, { edge: e, dir: -1 }); changed = true;
          }
        }
        if (!changed) break;
      }
      if (dist.get(arg.sink) === Infinity)
        return refuse(`min-cost-flow "${name}" trap ${trapId} infeasible amount ${arg.amount} from "${arg.source}" to "${arg.sink}" — at most ${sent} can flow; nothing journaled`);
      let aug = arg.amount - sent;
      for (let cur = arg.sink; cur !== arg.source;) {
        const p = prev.get(cur)!;
        aug = Math.min(aug, p.dir === 1 ? p.edge.cap - p.edge.flow : p.edge.flow);
        cur = p.dir === 1 ? p.edge.from : p.edge.to;
      }
      for (let cur = arg.sink; cur !== arg.source;) {
        const p = prev.get(cur)!;
        p.edge.flow += p.dir * aug;
        cur = p.dir === 1 ? p.edge.from : p.edge.to;
      }
      sent += aug;
      totalCost += aug * dist.get(arg.sink)!;
    }
    const items = parsed.filter((e) => e.flow > 0)
      .map((e) => `${e.from}>${e.to}=${e.flow}/${e.cap}@${e.cost}`);
    history.push(`${arg.source}>${arg.sink}:${arg.amount}:${totalCost}`);
    value = base("flowed", `${arg.source}>${arg.sink}:${arg.amount}`, totalCost, items, 1);
    event = "min-cost-flow-flowed";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "graph", state.length, [...state], 0);
    event = "min-cost-flow-status";
  }
  writeTrapResult(host, "min-cost-flow", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- longest-increasing-subsequence
/** One longest-increasing-subsequence trap (2026-12-23s slice 6)
 * — see agentts.ts longestIncreasingSubsequence(). Journal-derived per
 * name per run (longest-increasing-subsequence-configured, longest-increasing-subsequence-lis, longest-increasing-subsequence-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveLongestIncreasingSubsequenceTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "LongestIncreasingSubsequenceRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`longest-increasing-subsequence trap ${trapId} for run ${runId} carries a non-object spec — longest-increasing-subsequence is {name?, op, values?}; nothing journaled`);
  }
  const allowed = ["name", "op", "values"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `longest-increasing-subsequence trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a longest-increasing-subsequence trap (they would journal); nothing journaled`
      : `longest-increasing-subsequence trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`longest-increasing-subsequence trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`longest-increasing-subsequence trap ${trapId} name "${name}" is secret-named — name the longest-increasing-subsequence, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["configure", "lis", "status"].includes(op)) {
    return refuse(`longest-increasing-subsequence "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["configure", "lis", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNum = (v: any, hi: number) =>
    typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const r6 = (v: number) => { const r = Math.round(v * 1e6) / 1e6; return Object.is(r, -0) ? 0 : r; };
  const fmt = (v: number) => String(r6(v));
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`longest-increasing-subsequence "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "configure") {
    if (!Array.isArray(arg.values) || arg.values.length < 1 || arg.values.length > 128 ||
        !arg.values.every((v: any) => validInt(v, -1000000, 1000000)))
      return refuse(`longest-increasing-subsequence "${name}" trap ${trapId} values must be 1..128 integers -1000000..1000000 — an empty sequence has no subsequence; nothing journaled`);
  }
  if (op === "lis") {
    if ((w = wrongOp(present("values"), "no fields"))) return w;
  }
  if (op === "status") {
    if ((w = wrongOp(present("values"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["longest-increasing-subsequence-configured", "longest-increasing-subsequence-lis", "longest-increasing-subsequence-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "longest-increasing-subsequence", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`longest-increasing-subsequence "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.sequence ?? []) as string[])];
  let history: string[] = [...((last?.subsequences ?? []) as string[])];
  const base = (status: string, key: string | null, value: number | null,
    items: string[], changed: number, total = state.length) => ({ name, op, status, key, value, items,
    total, count: history.length, changed,
    sequence: [...state], subsequences: [...history] });
  const seq = state.length ? state[0].split(",").map(Number) : [];
  if (op === "configure") {
    if (state.length)
      return refuse(`longest-increasing-subsequence "${name}" trap ${trapId} reconfigure — the sequence is fixed once as ${state[0]}; nothing journaled`);
    state = [(arg.values as number[]).join(",")];
    value = base("configured", "sequence", arg.values.length,
      (arg.values as number[]).map(String), 1, arg.values.length);
    event = "longest-increasing-subsequence-configured";
  } else if (op === "lis") {
    if (!state.length)
      return refuse(`longest-increasing-subsequence "${name}" trap ${trapId} lis before configure — configure the sequence first; nothing journaled`);
    const tails: number[] = []; // indices into seq
    const prev = new Array<number>(seq.length).fill(-1);
    for (let i = 0; i < seq.length; i++) {
      let lo = 0, hi = tails.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (seq[tails[mid]] < seq[i]) lo = mid + 1; else hi = mid;
      }
      if (lo > 0) prev[i] = tails[lo - 1];
      if (lo === tails.length) tails.push(i); else tails[lo] = i;
    }
    const sub: number[] = [];
    for (let i = tails[tails.length - 1]; i !== -1; i = prev[i]) sub.unshift(seq[i]);
    history.push(sub.join(","));
    value = base("lis", "lis", sub.length, sub.map(String), 1, seq.length);
    event = "longest-increasing-subsequence-lis";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0, 0);
    else value = base("status", "sequence", seq.length, seq.map(String), 0, seq.length);
    event = "longest-increasing-subsequence-status";
  }
  writeTrapResult(host, "longest-increasing-subsequence", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- closest-pair
/** One closest-pair trap (2026-12-23s slice 7)
 * — see agentts.ts closestPair(). Journal-derived per
 * name per run (closest-pair-point-added, closest-pair-closest, closest-pair-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveClosestPairTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "ClosestPairRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`closest-pair trap ${trapId} for run ${runId} carries a non-object spec — closest-pair is {name?, op, id?, x?, y?}; nothing journaled`);
  }
  const allowed = ["name", "op", "id", "x", "y"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `closest-pair trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a closest-pair trap (they would journal); nothing journaled`
      : `closest-pair trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`closest-pair trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`closest-pair trap ${trapId} name "${name}" is secret-named — name the closest-pair, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-point", "closest", "status"].includes(op)) {
    return refuse(`closest-pair "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-point", "closest", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNum = (v: any, hi: number) =>
    typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const r6 = (v: number) => { const r = Math.round(v * 1e6) / 1e6; return Object.is(r, -0) ? 0 : r; };
  const fmt = (v: number) => String(r6(v));
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`closest-pair "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-point") {
    if (!validName(arg.id) || !validNum(arg.x, 1000000) || !validNum(arg.y, 1000000))
      return refuse(`closest-pair "${name}" trap ${trapId} id must be a name and x/y finite numbers with abs at most 1000000; nothing journaled`);
  }
  if (op === "closest") {
    if ((w = wrongOp(present("id", "x", "y"), "no fields"))) return w;
  }
  if (op === "status") {
    if ((w = wrongOp(present("id", "x", "y"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["closest-pair-point-added", "closest-pair-closest", "closest-pair-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "closest-pair", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`closest-pair "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.points ?? []) as string[])];
  let history: string[] = [...((last?.pairs ?? []) as string[])];
  const base = (status: string, key: string | null, value: number | null,
    items: string[], changed: number, total = state.length) => ({ name, op, status, key, value, items,
    total, count: history.length, changed,
    points: [...state], pairs: [...history] });
  if (op === "add-point") {
    const point = `${arg.id}=${fmt(arg.x)},${fmt(arg.y)}`;
    if (state.some((p) => p.startsWith(`${arg.id}=`)))
      return refuse(`closest-pair "${name}" trap ${trapId} duplicate id "${arg.id}" — each point id is added once; nothing journaled`);
    if (state.some((p) => p.split("=")[1] === `${fmt(arg.x)},${fmt(arg.y)}`))
      return refuse(`closest-pair "${name}" trap ${trapId} duplicate point "${fmt(arg.x)},${fmt(arg.y)}" — those coordinates are already present; nothing journaled`);
    if (state.length >= 128)
      return refuse(`closest-pair "${name}" trap ${trapId} point cap 128 reached; nothing journaled`);
    state.push(point);
    value = base("point-added", point, state.length, [point], 1);
    event = "closest-pair-point-added";
  } else if (op === "closest") {
    if (state.length < 2)
      return refuse(`closest-pair "${name}" trap ${trapId} closest over fewer than two points — add at least two points first; nothing journaled`);
    const pts = state.map((p) => {
      const [id, coords] = p.split("=");
      const [x, y] = coords.split(",").map(Number);
      return { id, x, y };
    }).sort((a, b) => a.id < b.id ? -1 : 1);
    let best: { a: string; b: string; d: number } | null = null;
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
      const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
      if (!best || d < best.d - 1e-12) best = { a: pts[i].id, b: pts[j].id, d };
    }
    const items = [`pair=${best!.a}~${best!.b}`, `distance=${fmt(best!.d)}`];
    history.push(`${best!.a}~${best!.b}:${fmt(best!.d)}`);
    value = base("closest", `${best!.a}~${best!.b}`, r6(best!.d), items, 1);
    event = "closest-pair-closest";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "points", state.length, [...state], 0);
    event = "closest-pair-status";
  }
  writeTrapResult(host, "closest-pair", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- traveling-salesman
/** One traveling-salesman trap (2026-12-23t slice 1)
 * — see agentts.ts travelingSalesman(). Journal-derived per
 * name per run (traveling-salesman-configured, traveling-salesman-tour, traveling-salesman-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveTravelingSalesmanTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "TravelingSalesmanRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`traveling-salesman trap ${trapId} for run ${runId} carries a non-object spec — traveling-salesman is {name?, op, cities?, distances?}; nothing journaled`);
  }
  const allowed = ["name", "op", "cities", "distances"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `traveling-salesman trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a traveling-salesman trap (they would journal); nothing journaled`
      : `traveling-salesman trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`traveling-salesman trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`traveling-salesman trap ${trapId} name "${name}" is secret-named — name the traveling-salesman, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["configure", "tour", "status"].includes(op)) {
    return refuse(`traveling-salesman "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["configure", "tour", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNum = (v: any, hi: number) =>
    typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const r6 = (v: number) => { const r = Math.round(v * 1e6) / 1e6; return Object.is(r, -0) ? 0 : r; };
  const fmt = (v: number) => String(r6(v));
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`traveling-salesman "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "configure") {
    if (!validNames(arg.cities, 2, 10) || !Array.isArray(arg.distances) ||
        arg.distances.length !== arg.cities.length * arg.cities.length ||
        !arg.distances.every((d: any) => validInt(d, 0, 1000000)))
      return refuse(`traveling-salesman "${name}" trap ${trapId} cities must be 2 to 10 unique names and distances a flat square matrix of integers 0..1000000 — duplicate city or bad matrix; nothing journaled`);
    const n = arg.cities.length;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      if (i === j && arg.distances[i * n + j] !== 0)
        return refuse(`traveling-salesman "${name}" trap ${trapId} diagonal distance for "${arg.cities[i]}" must be 0; nothing journaled`);
      if (i !== j && arg.distances[i * n + j] <= 0)
        return refuse(`traveling-salesman "${name}" trap ${trapId} off-diagonal distances must be positive; nothing journaled`);
      if (arg.distances[i * n + j] !== arg.distances[j * n + i])
        return refuse(`traveling-salesman "${name}" trap ${trapId} asymmetric distances between "${arg.cities[i]}" and "${arg.cities[j]}" — the matrix must be symmetric; nothing journaled`);
    }
  }
  if (op === "tour" || op === "status") {
    if ((w = wrongOp(present("cities", "distances"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["traveling-salesman-configured", "traveling-salesman-tour", "traveling-salesman-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "traveling-salesman", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`traveling-salesman "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.cities ?? []) as string[])];
  let history: string[] = [...((last?.tours ?? []) as string[])];
  const base = (status: string, key: string | null, value: number | null,
    items: string[], changed: number, total = state.length) => ({ name, op, status, key, value, items,
    total, count: history.length, changed,
    cities: [...state], tours: [...history] });
  if (op === "configure") {
    if (state.length)
      return refuse(`traveling-salesman "${name}" trap ${trapId} reconfigure refused — "${name}" is already configured; nothing journaled`);
    const n = arg.cities.length;
    state = arg.cities.map((c: string, i: number) =>
      `${c}:${arg.distances.slice(i * n, i * n + n).join(",")}`);
    value = base("configured", arg.cities.join(","), n, [...state], 1);
    event = "traveling-salesman-configured";
  } else if (op === "tour") {
    if (!state.length)
      return refuse(`traveling-salesman "${name}" trap ${trapId} tour before configure — configure cities and distances first; nothing journaled`);
    const cities = state.map((s) => s.split(":")[0]);
    const dist = state.map((s) => s.split(":")[1].split(",").map(Number));
    const rest = cities.slice(1).sort();
    let best: { tour: string[]; cost: number } | null = null;
    const permute = (prefix: string[], left: string[]) => {
      if (!left.length) {
        const tour = [cities[0], ...prefix, cities[0]];
        let cost = 0;
        for (let i = 0; i + 1 < tour.length; i++)
          cost += dist[cities.indexOf(tour[i])][cities.indexOf(tour[i + 1])];
        if (!best || cost < best.cost) best = { tour, cost };
        return;
      }
      for (let i = 0; i < left.length; i++)
        permute([...prefix, left[i]], left.filter((_, j) => j !== i));
    };
    permute([], rest);
    const tourStr = best!.tour.join(">");
    history.push(`${tourStr}:${best!.cost}`);
    value = base("tour", tourStr, best!.cost, [`tour=${tourStr}`, `cost=${best!.cost}`], 1);
    event = "traveling-salesman-tour";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "cities", state.length, [...state], 0);
    event = "traveling-salesman-status";
  }
  writeTrapResult(host, "traveling-salesman", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- k-nearest-neighbors
/** One k-nearest-neighbors trap (2026-12-23t slice 2)
 * — see agentts.ts kNearestNeighbors(). Journal-derived per
 * name per run (k-nearest-neighbors-example-added, k-nearest-neighbors-classified, k-nearest-neighbors-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveKNearestNeighborsTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "KNearestNeighborsRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`k-nearest-neighbors trap ${trapId} for run ${runId} carries a non-object spec — k-nearest-neighbors is {name?, op, id?, label?, x?, y?, k?}; nothing journaled`);
  }
  const allowed = ["name", "op", "id", "label", "x", "y", "k"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `k-nearest-neighbors trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a k-nearest-neighbors trap (they would journal); nothing journaled`
      : `k-nearest-neighbors trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`k-nearest-neighbors trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`k-nearest-neighbors trap ${trapId} name "${name}" is secret-named — name the k-nearest-neighbors, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-example", "classify", "status"].includes(op)) {
    return refuse(`k-nearest-neighbors "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-example", "classify", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNum = (v: any, hi: number) =>
    typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const r6 = (v: number) => { const r = Math.round(v * 1e6) / 1e6; return Object.is(r, -0) ? 0 : r; };
  const fmt = (v: number) => String(r6(v));
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`k-nearest-neighbors "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-example") {
    if ((w = wrongOp(present("k"), "id/label/x/y"))) return w;
    if (!validName(arg.id) || !validName(arg.label) || !validNum(arg.x, 1000000) || !validNum(arg.y, 1000000))
      return refuse(`k-nearest-neighbors "${name}" trap ${trapId} id/label must be names and x/y finite numbers with abs at most 1000000; nothing journaled`);
  }
  if (op === "classify") {
    if ((w = wrongOp(present("id", "label"), "x/y/k"))) return w;
    if (!validNum(arg.x, 1000000) || !validNum(arg.y, 1000000) || !validInt(arg.k, 1, 128))
      return refuse(`k-nearest-neighbors "${name}" trap ${trapId} x/y must be finite numbers and k an integer 1..128; nothing journaled`);
  }
  if (op === "status") {
    if ((w = wrongOp(present("id", "label", "x", "y", "k"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["k-nearest-neighbors-example-added", "k-nearest-neighbors-classified", "k-nearest-neighbors-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "k-nearest-neighbors", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`k-nearest-neighbors "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.examples ?? []) as string[])];
  let history: string[] = [...((last?.classifications ?? []) as string[])];
  const base = (status: string, key: string | null, value: number | null,
    items: string[], changed: number, total = state.length) => ({ name, op, status, key, value, items,
    total, count: history.length, changed,
    examples: [...state], classifications: [...history] });
  if (op === "add-example") {
    const ex = `${arg.id}=${arg.label}:${fmt(arg.x)},${fmt(arg.y)}`;
    if (state.some((p) => p.startsWith(`${arg.id}=`)))
      return refuse(`k-nearest-neighbors "${name}" trap ${trapId} duplicate id "${arg.id}" — each example id is added once; nothing journaled`);
    if (state.length >= 128)
      return refuse(`k-nearest-neighbors "${name}" trap ${trapId} example cap 128 reached; nothing journaled`);
    state.push(ex);
    value = base("example-added", ex, state.length, [ex], 1);
    event = "k-nearest-neighbors-example-added";
  } else if (op === "classify") {
    if (!state.length)
      return refuse(`k-nearest-neighbors "${name}" trap ${trapId} classify over no examples — add labelled examples first; nothing journaled`);
    if (arg.k > state.length)
      return refuse(`k-nearest-neighbors "${name}" trap ${trapId} k=${arg.k} exceeds examples=${state.length} — k must not exceed the example count; nothing journaled`);
    const pts = state.map((p) => {
      const [id, rest] = p.split("=");
      const [label, coords] = rest.split(":");
      const [x, y] = coords.split(",").map(Number);
      return { id, label, d: Math.hypot(x - arg.x, y - arg.y) };
    }).sort((a, b) => a.d - b.d || (a.id < b.id ? -1 : 1));
    const near = pts.slice(0, arg.k);
    const votes = new Map<string, number>();
    for (const p of near) votes.set(p.label, (votes.get(p.label) ?? 0) + 1);
    const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    const [label, won] = ranked[0];
    const items = [`label=${label}`,
      `votes=${ranked.map(([l, v]) => `${l}:${v}`).join(";")}`,
      `neighbors=${near.map((p) => p.id).join(";")}`];
    history.push(`${fmt(arg.x)},${fmt(arg.y)}->${label}`);
    value = base("classified", label, won, items, 1);
    event = "k-nearest-neighbors-classified";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "examples", state.length, [...state], 0);
    event = "k-nearest-neighbors-status";
  }
  writeTrapResult(host, "k-nearest-neighbors", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- dbscan
/** One dbscan trap (2026-12-23t slice 3)
 * — see agentts.ts dbscan(). Journal-derived per
 * name per run (dbscan-point-added, dbscan-clustered, dbscan-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveDbscanTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "DbscanRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`dbscan trap ${trapId} for run ${runId} carries a non-object spec — dbscan is {name?, op, id?, x?, y?, eps?, minPts?}; nothing journaled`);
  }
  const allowed = ["name", "op", "id", "x", "y", "eps", "minPts"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `dbscan trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a dbscan trap (they would journal); nothing journaled`
      : `dbscan trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`dbscan trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`dbscan trap ${trapId} name "${name}" is secret-named — name the dbscan, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-point", "cluster", "status"].includes(op)) {
    return refuse(`dbscan "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-point", "cluster", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNum = (v: any, hi: number) =>
    typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const r6 = (v: number) => { const r = Math.round(v * 1e6) / 1e6; return Object.is(r, -0) ? 0 : r; };
  const fmt = (v: number) => String(r6(v));
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`dbscan "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-point") {
    if ((w = wrongOp(present("eps", "minPts"), "id/x/y"))) return w;
    if (!validName(arg.id) || !validNum(arg.x, 1000000) || !validNum(arg.y, 1000000))
      return refuse(`dbscan "${name}" trap ${trapId} id must be a name and x/y finite numbers with abs at most 1000000; nothing journaled`);
  }
  if (op === "cluster") {
    if ((w = wrongOp(present("id", "x", "y"), "eps/minPts"))) return w;
    if (!validNum(arg.eps, 1000000) || arg.eps <= 0 || !validInt(arg.minPts, 1, 128))
      return refuse(`dbscan "${name}" trap ${trapId} eps must be a positive finite number and minPts an integer 1..128; nothing journaled`);
  }
  if (op === "status") {
    if ((w = wrongOp(present("id", "x", "y", "eps", "minPts"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["dbscan-point-added", "dbscan-clustered", "dbscan-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "dbscan", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`dbscan "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.points ?? []) as string[])];
  let history: string[] = [...((last?.clusterings ?? []) as string[])];
  const base = (status: string, key: string | null, value: number | null,
    items: string[], changed: number, total = state.length) => ({ name, op, status, key, value, items,
    total, count: history.length, changed,
    points: [...state], clusterings: [...history] });
  if (op === "add-point") {
    const point = `${arg.id}=${fmt(arg.x)},${fmt(arg.y)}`;
    if (state.some((p) => p.startsWith(`${arg.id}=`)))
      return refuse(`dbscan "${name}" trap ${trapId} duplicate id "${arg.id}" — each point id is added once; nothing journaled`);
    if (state.some((p) => p.split("=")[1] === `${fmt(arg.x)},${fmt(arg.y)}`))
      return refuse(`dbscan "${name}" trap ${trapId} duplicate point "${fmt(arg.x)},${fmt(arg.y)}" — those coordinates are already present; nothing journaled`);
    if (state.length >= 128)
      return refuse(`dbscan "${name}" trap ${trapId} point cap 128 reached; nothing journaled`);
    state.push(point);
    value = base("point-added", point, state.length, [point], 1);
    event = "dbscan-point-added";
  } else if (op === "cluster") {
    if (!state.length)
      return refuse(`dbscan "${name}" trap ${trapId} cluster over no points — add points first; nothing journaled`);
    const pts = state.map((p) => {
      const [id, coords] = p.split("=");
      const [x, y] = coords.split(",").map(Number);
      return { id, x, y };
    }).sort((a, b) => a.id < b.id ? -1 : 1);
    const neighbors = (p: { x: number; y: number }) =>
      pts.filter((q) => Math.hypot(p.x - q.x, p.y - q.y) <= arg.eps);
    const label = new Map<string, number>();
    let clusters = 0;
    for (const p of pts) {
      if (label.has(p.id)) continue;
      const near = neighbors(p);
      if (near.length < arg.minPts) { label.set(p.id, -1); continue; }
      const cid = clusters++;
      const queue = [p];
      label.set(p.id, cid);
      while (queue.length) {
        const cur = queue.shift()!;
        const cn = neighbors(cur);
        if (cn.length < arg.minPts) continue;
        for (const q of cn) {
          if (label.get(q.id) === -1) label.set(q.id, cid);
          if (!label.has(q.id)) { label.set(q.id, cid); queue.push(q); }
        }
      }
    }
    const items: string[] = [];
    for (let c = 0; c < clusters; c++)
      items.push(`cluster${c}=${pts.filter((p) => label.get(p.id) === c).map((p) => p.id).join(";")}`);
    const noise = pts.filter((p) => label.get(p.id) === -1).map((p) => p.id);
    items.push(`noise=${noise.join(";") || "-"}`);
    history.push(`eps${fmt(arg.eps)}:min${arg.minPts}:${clusters}`);
    value = base("clustered", `clusters:${clusters}`, clusters, items, 1);
    event = "dbscan-clustered";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "points", state.length, [...state], 0);
    event = "dbscan-status";
  }
  writeTrapResult(host, "dbscan", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- exponential-smoothing
/** One exponential-smoothing trap (2026-12-23t slice 4)
 * — see agentts.ts exponentialSmoothing(). Journal-derived per
 * name per run (exponential-smoothing-observed, exponential-smoothing-forecast, exponential-smoothing-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveExponentialSmoothingTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "ExponentialSmoothingRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`exponential-smoothing trap ${trapId} for run ${runId} carries a non-object spec — exponential-smoothing is {name?, op, value?, alpha?, horizon?}; nothing journaled`);
  }
  const allowed = ["name", "op", "value", "alpha", "horizon"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `exponential-smoothing trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a exponential-smoothing trap (they would journal); nothing journaled`
      : `exponential-smoothing trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`exponential-smoothing trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`exponential-smoothing trap ${trapId} name "${name}" is secret-named — name the exponential-smoothing, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["observe", "forecast", "status"].includes(op)) {
    return refuse(`exponential-smoothing "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["observe", "forecast", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNum = (v: any, hi: number) =>
    typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const r6 = (v: number) => { const r = Math.round(v * 1e6) / 1e6; return Object.is(r, -0) ? 0 : r; };
  const fmt = (v: number) => String(r6(v));
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`exponential-smoothing "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "observe") {
    if ((w = wrongOp(present("alpha", "horizon"), "value"))) return w;
    if (!validNum(arg.value, 1000000))
      return refuse(`exponential-smoothing "${name}" trap ${trapId} value must be a finite number with abs at most 1000000; nothing journaled`);
  }
  if (op === "forecast") {
    if ((w = wrongOp(present("value"), "alpha/horizon"))) return w;
    if (!validNum(arg.alpha, 1) || arg.alpha <= 0 || !validInt(arg.horizon, 1, 64))
      return refuse(`exponential-smoothing "${name}" trap ${trapId} alpha must be in (0,1] and horizon an integer 1..64; nothing journaled`);
  }
  if (op === "status") {
    if ((w = wrongOp(present("value", "alpha", "horizon"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["exponential-smoothing-observed", "exponential-smoothing-forecast", "exponential-smoothing-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "exponential-smoothing", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`exponential-smoothing "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.observations ?? []) as string[])];
  let history: string[] = [...((last?.forecasts ?? []) as string[])];
  const base = (status: string, key: string | null, value: number | null,
    items: string[], changed: number, total = state.length) => ({ name, op, status, key, value, items,
    total, count: history.length, changed,
    observations: [...state], forecasts: [...history] });
  if (op === "observe") {
    if (state.length >= 1024)
      return refuse(`exponential-smoothing "${name}" trap ${trapId} observation cap 1024 reached; nothing journaled`);
    state.push(fmt(arg.value));
    value = base("observed", fmt(arg.value), state.length, [fmt(arg.value)], 1);
    event = "exponential-smoothing-observed";
  } else if (op === "forecast") {
    if (!state.length)
      return refuse(`exponential-smoothing "${name}" trap ${trapId} forecast over no observations — observe values first; nothing journaled`);
    let level = Number(state[0]);
    for (let i = 1; i < state.length; i++)
      level = arg.alpha * Number(state[i]) + (1 - arg.alpha) * level;
    const flat = Array.from({ length: arg.horizon }, () => fmt(level)).join(";");
    history.push(`alpha${fmt(arg.alpha)}:h${arg.horizon}:${fmt(level)}`);
    value = base("forecast", "forecast", r6(level),
      [`level=${fmt(level)}`, `forecast=${flat}`], 1);
    event = "exponential-smoothing-forecast";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "observations", state.length, [...state], 0);
    event = "exponential-smoothing-status";
  }
  writeTrapResult(host, "exponential-smoothing", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- markov-chain
/** One markov-chain trap (2026-12-23t slice 5)
 * — see agentts.ts markovChain(). Journal-derived per
 * name per run (markov-chain-transition-added, markov-chain-predicted, markov-chain-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveMarkovChainTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "MarkovChainRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`markov-chain trap ${trapId} for run ${runId} carries a non-object spec — markov-chain is {name?, op, from?, to?, count?, state?, steps?}; nothing journaled`);
  }
  const allowed = ["name", "op", "from", "to", "count", "state", "steps"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `markov-chain trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a markov-chain trap (they would journal); nothing journaled`
      : `markov-chain trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`markov-chain trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`markov-chain trap ${trapId} name "${name}" is secret-named — name the markov-chain, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["add-transition", "predict", "status"].includes(op)) {
    return refuse(`markov-chain "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["add-transition", "predict", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNum = (v: any, hi: number) =>
    typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const r6 = (v: number) => { const r = Math.round(v * 1e6) / 1e6; return Object.is(r, -0) ? 0 : r; };
  const fmt = (v: number) => String(r6(v));
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`markov-chain "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "add-transition") {
    if ((w = wrongOp(present("state", "steps"), "from/to/count"))) return w;
    if (!validName(arg.from) || !validName(arg.to) || !validInt(arg.count, 1, 1000000))
      return refuse(`markov-chain "${name}" trap ${trapId} from/to must be names and count an integer 1..1000000; nothing journaled`);
  }
  if (op === "predict") {
    if ((w = wrongOp(present("from", "to", "count"), "state/steps"))) return w;
    if (!validName(arg.state) || !validInt(arg.steps, 1, 64))
      return refuse(`markov-chain "${name}" trap ${trapId} state must be a name and steps an integer 1..64; nothing journaled`);
  }
  if (op === "status") {
    if ((w = wrongOp(present("from", "to", "count", "state", "steps"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["markov-chain-transition-added", "markov-chain-predicted", "markov-chain-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "markov-chain", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`markov-chain "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.transitions ?? []) as string[])];
  let history: string[] = [...((last?.predictions ?? []) as string[])];
  const base = (status: string, key: string | null, value: number | null,
    items: string[], changed: number, total = state.length) => ({ name, op, status, key, value, items,
    total, count: history.length, changed,
    transitions: [...state], predictions: [...history] });
  if (op === "add-transition") {
    const tr = `${arg.from}>${arg.to}:${arg.count}`;
    if (state.some((p) => p.startsWith(`${arg.from}>${arg.to}:`)))
      return refuse(`markov-chain "${name}" trap ${trapId} duplicate transition "${arg.from}>${arg.to}" — each transition is added once; nothing journaled`);
    if (state.length >= 256)
      return refuse(`markov-chain "${name}" trap ${trapId} transition cap 256 reached; nothing journaled`);
    state.push(tr);
    value = base("transition-added", tr, state.length, [tr], 1);
    event = "markov-chain-transition-added";
  } else if (op === "predict") {
    if (!state.length)
      return refuse(`markov-chain "${name}" trap ${trapId} predict over no transitions — add transitions first; nothing journaled`);
    const rows = new Map<string, { to: string; count: number }[]>();
    for (const p of state) {
      const [pair, c] = p.split(":");
      const [from, to] = pair.split(">");
      if (!rows.has(from)) rows.set(from, []);
      rows.get(from)!.push({ to, count: Number(c) });
    }
    if (!rows.has(arg.state))
      return refuse(`markov-chain "${name}" trap ${trapId} unknown state "${arg.state}" — it has no outgoing transitions; nothing journaled`);
    let dist = new Map<string, number>([[arg.state, 1]]);
    for (let s = 0; s < arg.steps; s++) {
      const next = new Map<string, number>();
      for (const [st, prob] of dist) {
        const row = rows.get(st);
        if (!row) { next.set(st, (next.get(st) ?? 0) + prob); continue; }
        const total = row.reduce((a, r) => a + r.count, 0);
        for (const r of row)
          next.set(r.to, (next.get(r.to) ?? 0) + prob * r.count / total);
      }
      dist = next;
    }
    const entries = [...dist.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1);
    const top = [...entries].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
    const items = entries.map(([st, prob]) => `${st}=${fmt(prob)}`);
    history.push(`${arg.state}+${arg.steps}:${items.join(";")}`);
    value = base("predicted", top[0], r6(top[1]), items, 1);
    event = "markov-chain-predicted";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "transitions", state.length, [...state], 0);
    event = "markov-chain-status";
  }
  writeTrapResult(host, "markov-chain", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}

// ------------------------------------------------------- gradient-descent
/** One gradient-descent trap (2026-12-23t slice 6)
 * — see agentts.ts gradientDescent(). Journal-derived per
 * name per run (gradient-descent-configured, gradient-descent-minimized, gradient-descent-status), exact
 * across SIGKILL; replay returns the stored result
 * exactly once per call. */
export function resolveGradientDescentTrap(
  host: AgentTrapHost, runId: string, trapId: string, arg: any,
): TrapAnswer {
  const refuse = (message: string): TrapAnswer => ({ throw: { name: "GradientDescentRefusal", message } });
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) {
    return refuse(`gradient-descent trap ${trapId} for run ${runId} carries a non-object spec — gradient-descent is {name?, op, a?, b?, c?, x0?, lr?, steps?}; nothing journaled`);
  }
  const allowed = ["name", "op", "a", "b", "c", "x0", "lr", "steps"];
  const bad = unknownField(arg, allowed);
  if (bad) {
    return refuse(isSecretStateKey(bad)
      ? `gradient-descent trap ${trapId} for run ${runId} carries secret-named field "${bad}" — secrets never cross a gradient-descent trap (they would journal); nothing journaled`
      : `gradient-descent trap ${trapId} for run ${runId} carries unknown field "${bad}" — allowed fields are ${allowed.join(", ")}; nothing journaled`);
  }
  const name = arg.name === undefined ? "default" : arg.name;
  if (typeof name !== "string" || name.length > 64 || !AGENT_NAME_RE.test(name)) {
    return refuse(`gradient-descent trap ${trapId} name must match ${AGENT_NAME_RE} and be at most 64 chars; nothing journaled`);
  }
  if (isSecretStateKey(name)) {
    return refuse(`gradient-descent trap ${trapId} name "${name}" is secret-named — name the gradient-descent, never a credential; nothing journaled`);
  }
  const op = arg.op;
  if (!["configure", "minimize", "status"].includes(op)) {
    return refuse(`gradient-descent "${name}" trap ${trapId} carries op ${JSON.stringify(op)?.slice(0, 40)} — op must be one of ["configure", "minimize", "status"]; nothing journaled`);
  }
  const validName = (v: any) => typeof v === "string" &&
    v.length <= 64 && AGENT_NAME_RE.test(v) && !isSecretStateKey(v);
  const validInt = (v: any, lo: number, hi: number) =>
    Number.isInteger(v) && v >= lo && v <= hi;
  const validNum = (v: any, hi: number) =>
    typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= hi;
  const validNames = (v: any, lo: number, hi: number) => Array.isArray(v) &&
    v.length >= lo && v.length <= hi && v.every(validName) &&
    new Set(v).size === v.length;
  const validText = (v: any, hi: number) => typeof v === "string" &&
    v.length >= 1 && v.length <= hi && /^[A-Za-z0-9_-]+$/.test(v) && !isSecretStateKey(v);
  const r6 = (v: number) => { const r = Math.round(v * 1e6) / 1e6; return Object.is(r, -0) ? 0 : r; };
  const fmt = (v: number) => String(r6(v));
  const wrongOp = (present: string[], takes: string) =>
    present.length ? refuse(`gradient-descent "${name}" trap ${trapId} ${op} carries ${present.join("/")} — ${op} takes ${takes}; nothing journaled`) : null;
  const present = (...fs: string[]) => fs.filter((f) => arg[f] !== undefined);
  let w: TrapAnswer | null;
  if (op === "configure") {
    if (!validNum(arg.a, 1000000) || !validNum(arg.b, 1000000) || !validNum(arg.c, 1000000) ||
        !validNum(arg.x0, 1000000) || !validNum(arg.lr, 1000000) || !validInt(arg.steps, 1, 10000))
      return refuse(`gradient-descent "${name}" trap ${trapId} a/b/c/x0/lr must be finite numbers and steps an integer 1..10000; nothing journaled`);
    if (arg.a <= 0)
      return refuse(`gradient-descent "${name}" trap ${trapId} non-convex quadratic a=${fmt(arg.a)} — a must be positive; nothing journaled`);
    if (arg.lr <= 0 || arg.lr >= 1 / arg.a)
      return refuse(`gradient-descent "${name}" trap ${trapId} unstable learning rate lr=${fmt(arg.lr)} — need 0 < lr < 1/a=${fmt(1 / arg.a)}; nothing journaled`);
  }
  if (op === "minimize" || op === "status") {
    if ((w = wrongOp(present("a", "b", "c", "x0", "lr", "steps"), "no fields"))) return w;
  }
  const journal = host.journal(runId);
  const events = ["gradient-descent-configured", "gradient-descent-minimized", "gradient-descent-status"];
  if (journal.some((e) => events.includes(e.event) && e.trapId === trapId)) {
    try {
      const stored = readTrapResult(host, "gradient-descent", runId, trapId);
      if (stored) return { value: stored };
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    return refuse(`gradient-descent "${name}" trap ${trapId} for run ${runId} journaled a record but its result store entry is missing — refusing to re-decide; nothing journaled`);
  }
  const last = [...journal].reverse().find((e) => events.includes(e.event) && e.name === name);
  let value: any; let event: string;
  let state: string[] = [...((last?.config ?? []) as string[])];
  let history: string[] = [...((last?.runs ?? []) as string[])];
  const base = (status: string, key: string | null, value: number | null,
    items: string[], changed: number, total = state.length) => ({ name, op, status, key, value, items,
    total, count: history.length, changed,
    config: [...state], runs: [...history] });
  if (op === "configure") {
    if (state.length)
      return refuse(`gradient-descent "${name}" trap ${trapId} reconfigure refused — "${name}" is already configured; nothing journaled`);
    state = [`a=${fmt(arg.a)}`, `b=${fmt(arg.b)}`, `c=${fmt(arg.c)}`,
      `x0=${fmt(arg.x0)}`, `lr=${fmt(arg.lr)}`, `steps=${arg.steps}`];
    value = base("configured", state.join(","), arg.steps, [...state], 1);
    event = "gradient-descent-configured";
  } else if (op === "minimize") {
    if (!state.length)
      return refuse(`gradient-descent "${name}" trap ${trapId} minimize before configure — configure the quadratic first; nothing journaled`);
    const cfg = new Map(state.map((s) => {
      const [k, v] = s.split("="); return [k, Number(v)] as [string, number];
    }));
    let x = cfg.get("x0")!;
    for (let i = 0; i < cfg.get("steps")!; i++)
      x = x - cfg.get("lr")! * (2 * cfg.get("a")! * x + cfg.get("b")!);
    const f = cfg.get("a")! * x * x + cfg.get("b")! * x + cfg.get("c")!;
    history.push(`x=${fmt(x)}:f=${fmt(f)}`);
    value = base("minimized", `x=${fmt(x)}`, r6(x),
      [`x=${fmt(x)}`, `f=${fmt(f)}`, `steps=${cfg.get("steps")}`], 1);
    event = "gradient-descent-minimized";
  } else {
    if (!state.length) value = base("empty", null, 0, [], 0);
    else value = base("status", "config", state.length, [...state], 0);
    event = "gradient-descent-status";
  }
  writeTrapResult(host, "gradient-descent", runId, trapId, value);
  host.journalEvent(runId, { event, runId, trapId, ...value });
  return { value };
}
