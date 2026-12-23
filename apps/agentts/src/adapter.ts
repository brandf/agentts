// adapter — the Layer 3 environment-adapter seam (BRA-44).
//
// The host (Layer 2) owns trap interpretation: JSON-clean check,
// schema validation, repair loop, fork/join, journal, registry. It
// does NOT execute traps itself — it asks the adapter. The adapter is
// the ONLY layer that knows about an environment (mock canned answers,
// the coordinator's direct execution, Muse later, Claude Code later).
// Swapping the adapter must not touch core, host, scheduler, or
// workflows — the swap test proves that boundary for the mock adapter.
//
// The adapter answers four trap types. sleep / cron / clock are NOT
// adapter calls: the clock is host-owned (virtual in tests, real wall
// time in production), so the host answers those itself and journals
// the clock-advance. A gate answer of HOLD means "held open until a
// human answers" — the host suspends the run and waits for
// deliverGate; the adapter never blocks on a human.
//
// Adapters live in apps/agentts/plugins/<name>/ (Layer 3's home,
// BRA-68): one folder per environment, holding the adapter
// implementation (plugins/<name>/src/<name>-adapter.ts) next to the
// loadable seam (plugins/<name>/src/adapter.ts, see
// host.loadAdapter). The Host constructor's default adapter is the
// same MockAdapter class, kept as the fallback when no adapter is
// configured at all.

import type { TrapTimeouts } from "./trap-timeouts";

export const HOLD = Symbol("adapter-hold");

/** What an adapter returns for one trap: resume with a value, or
 * throw at the call site. The optional provenance is host-side
 * only — only `value`/`throw` cross into the engine (BRA-57):
 * `worker` names the worker (id/process) that produced the answer
 * when the adapter can name one (the pool's worker id for muse
 * jobs; absent for canned/local answers, where the adapter name
 * is the identity), `tokens` the tokens consumed when known
 * (no adapter reports tokens today — the field exists so the
 * journal can carry them when one does). The host journals both
 * on the trap-result/trap-error event. `auto` (BRA-119) marks a
 * gate answer no human gave: an adapter sets it when it answers
 * a gate by itself — the mock adapter's auto-"yes" — so the host
 * can log it loudly and mark the journal event. A delivered
 * (human) answer and a queued (deliberate) answer never carry
 * it. Like worker/tokens it never crosses into the engine. `canned`
 * (BRA-120) marks an exec answer the mock adapter simulated: the
 * command was not run — the mock returned its default `{stdout: "",
 * exitCode: 0}` — so the host can mark the journal event and the
 * operator can see the result is simulated. A `cat` read, an
 * `echo hi`, and a queued (deliberate) answer never carry it. Like
 * auto it never crosses into the engine. `cacheHit`/`cacheKey`
 * (cross-run trap result cache) mark an exec answer the HOST served
 * from <stateDir>/trap-cache/ instead of dispatching to the adapter
 * — the command was not re-run; `cacheKey` names the cache entry
 * (the sha256 of the key material) so the journal reader can find
 * it on disk. Host-set only, never adapter-set. Like canned it
 * never crosses into the engine. */
export type TrapAnswer =
  | { value: unknown; worker?: string; tokens?: number; auto?: boolean; canned?: boolean; cacheHit?: boolean; cacheKey?: string; heartbeatMissed?: { gapMs: number; lastSignalAt: string | null } }
  | { throw: unknown; worker?: string; tokens?: number; auto?: boolean; canned?: boolean; cacheHit?: boolean; cacheKey?: string; heartbeatMissed?: { gapMs: number; lastSignalAt: string | null } };

/** What the host passes to the adapter for one trap. */
export interface TrapContext {
  runId: string;
  /** The run's namespace (next-slices slice 4): an adapter
   * that talks to the worker server presents it on every
   * request so the server scopes the job to this project.
   * Absent only for contexts built outside the host (= the
   * default namespace). */
  namespace?: string;
  /** The namespace's auth token (namespace-auth slice),
   * when the Host was authenticated with one. An adapter
   * that talks to the worker server presents it ONLY as
   * the X-AgentTS-Namespace-Token header — never in a job
   * body/input (job records are persisted and logged) and
   * never in a journal. Absent for tokenless namespaces. */
  namespaceToken?: string;
  trapId: string;
  /** The trap's ordinal within the run (0-based). */
  ordinal: number;
  /** Streaming trap output (slice 15): the run's journal file.
   * An adapter answering a `stream: true` exec/job trap runs the
   * command through the stream runner (src/progress.ts), which
   * appends `trap-progress` events to this journal live while
   * the trap runs. Absent only for contexts built outside the
   * host (tests, async collect paths) — a streaming trap there
   * must refuse named, never silently not stream. */
  journalPath?: string;
  /** Emit one progress event synchronously (in-process
   * adapters): the host journals it as `trap-progress` with the
   * next seq. `data` (JSON) wins over `line` when both given.
   * Best-effort reporting only — progress never changes the
   * trap's terminal answer. */
  progress?: (stream: "stdout" | "stderr" | "progress", line: string, data?: unknown) => void;
  /** Secrets + environments (slice 18): the exact child
   * process environment for this trap, computed host-side —
   * the driver's env minus every declared secret host
   * variable, plus this exec's injected secrets (env-only
   * injection; values never journaled or crossed into the
   * workflow). An adapter that spawns a child for the trap
   * (exec command, direct job worker, stream runner) spawns
   * with exactly this env, never bare process.env inheritance
   * — inheritance would hand every plain exec the secret the
   * protected-environment gate exists to protect. Absent only
   * for contexts built outside the host. */
  env?: Record<string, string>;
  /** Per-trap timeouts (trap-timeouts slice): the validated
   * bounds declared in the trap spec, when any. An adapter
   * that spawns a process enforces startToCloseMs as its
   * spawn bound and heartbeatMs as the max progress-signal
   * gap (via the stream runner); the host measures every
   * attempt regardless, so an adapter that ignores this
   * still cannot silently overrun a bound — its late answer
   * settles as a named TrapTimeout / heartbeat park. Absent
   * = no bounds declared. */
  timeouts?: TrapTimeouts;
}

export interface Adapter {
  /** Stable name, e.g. "mock", "direct". Journaled on first use. */
  readonly name: string;
  /**
   * Answer one trap. Return { value } to resume with a value,
   * { throw } to throw at the call site, HOLD (gate only) to hold
   * the run open until a human answers. Must be synchronous in v0:
   * the host drives runs in a synchronous loop (the C host is
   * spawned per slice with spawnSync); a worker that needs real
   * time uses a blocking spawn (see direct adapter). Async adapters
   * are a later step (BRA-48/49 worker pool).
   */
  answer(type: string, arg: any, ctx: TrapContext): TrapAnswer | typeof HOLD;
}

/** Optional capability: queue a canned answer for the next trap of
 * a type (test adapters). The host's queueAnswer/setCanned
 * pass-throughs delegate here when the loaded adapter implements it. */
export interface CannedAdapter extends Adapter {
  queueAnswer(type: string, answer: TrapAnswer | unknown): void;
  setCanned(
    type: string,
    fn: (type: string, arg: any, ctx: TrapContext) => TrapAnswer | undefined,
  ): void;
  queueGateAnswer(answer: unknown): void;
}

export function isCannedAdapter(a: Adapter): a is CannedAdapter {
  return typeof (a as CannedAdapter).queueAnswer === "function";
}
