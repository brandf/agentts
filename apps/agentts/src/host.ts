#!/usr/bin/env bun
/**
 * AgentTS host executable v0 (Linear BRA-44) — the Layer 2 host.
 *
 * Ported from the BRA-45 mock plugin (same dispatch / fork-join /
 * repair / gate / extraction logic, same journal event shapes so the
 * two stay comparable — the swap test proves it). What changes here:
 *  - Blobs live ON DISK (stateDir/blobs/), not in memory: a held gate
 *    must survive the CLI process exiting, so a later process can
 *    resume the run from the stored blob alone.
 *  - The journal is a FILE (stateDir/journals/<run>.journal, JSONL),
 *    the source of truth; the in-memory list is a read cache, reloaded
 *    from disk on construction. Every event goes through the
 *    check-then-serialize helper first (a non-JSON event fails loudly,
 *    never writes a corrupt line).
 *  - The run registry is PERSISTED (stateDir/runs/<run>.json) so a
 *    new process over the same stateDir can resume a suspended run.
 *  - Trap execution is delegated to a Layer 3 ADAPTER (see
 *    adapter.ts): mock (canned answers, virtual clock) or direct
 *    (real worker processes, real exec, held gates, local decision
 *    model). The host never executes a trap's meaning itself.
 *  - A run QUEUE (stateDir/queue.json, plugin-internal — NOT Linear;
 *    Linear holds task->runId + mirrored status only, see
 *    task-backend.ts).
 *  - The first-run pipeline (gate.ts / extract.ts / validate.ts) is
 *    shared verbatim with the mock plugin — same code, copied, not
 *    rewritten. The host's extract.ts additionally walks transitive
 *    relative imports so library workflows (JudgeFixLoop) extract.
 *
 * Trap contracts are ENFORCED at the boundary (BRA-46): schemas are
 * extracted from the workflow's types at first run, cached by content
 * hash; every trap result is JSON-clean-checked first (the agentts
 * module's toJsonValue — ONE implementation defines "clean JSON"
 * everywhere) and then AJV-validated against the cached output schema
 * before the workflow resumes. A failure throws at the call site with
 * the precise error, journaled — and is RETRYABLE via the repair loop
 * (same trapId, error attached; see dispatchTrap).
 *
 * TypeScript, Bun. No C. The C host binary is invoked per run-slice
 * (v0 shape, same as the core's reference driver).
 */
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import * as os from "node:os";
import {
  collectClosureFiles,
  collectWorkflowFiles,
  extractWorkflow,
  resolveAgenttsModule,
  siteKeyFor,
  type Extraction,
  type SiteEntry,
} from "./extract";
import { toJsonValue, JsonBoundaryError, TRAP_SITE_KEY, type TrapSite } from "./agentts";
import { compilerVersion, EXPECTED_TS_VERSION } from "./gate";
import { runChecker, runGateWithLayering } from "./checker";
import { SchemaValidator, formatSchemaIssues, type SchemaIssue } from "./validate";
import {
  HOLD,
  isCannedAdapter,
  type Adapter,
  type TrapAnswer,
  type TrapContext,
} from "./adapter";
import { MockAdapter } from "../plugins/mock/src/mock-adapter";
import { decideLocal } from "./decision-model";
import { appendTrapActual } from "./cost-model";
import { recordRunLedger } from "./run-ledger";
import { checkDispatchBudget } from "./token-budgets";
import { QuotaTracker } from "./quotas";
import { workerServerUrl, type SystemEvent, type SystemEventType } from "./worker-protocol";
import { httpGetSync } from "./worker-http";
import { atomicWriteFile, CorruptionLog, type CorruptionRecord } from "./corruption";
import {
  resolveEvalTrap,
  resolvePinTrap,
  resolveCompactTrap,
  resolveRetrieveContextTrap,
  resolveSandboxTrap,
  resolveStructuredTrap,
  resolveHandoffTrap,
  resolveToolCallTrap,
  resolveModelCallTrap,
  resolveGuardrailTrap,
  resolveGroundedAnswerTrap,
  resolveApprovalEscalationTrap,
  resolveTraceSpanTrap,
  resolveFeedbackTrap,
  resolveAgentPlanTrap,
  resolveRetryPolicyTrap,
  resolveCircuitBreakerTrap,
  resolveFallbackChainTrap,
  resolveConsensusVoteTrap,
  resolveReflectionTrap,
  resolveFileWatchTrap,
  resolveDependencyWaitTrap,
  resolveLineageTrap,
  resolveLeaseTrap,
  resolveBarrierTrap,
  resolvePriorityQueueTrap,
  resolveSamplingTrap,
  resolveDiffTrap,
  resolveAssertionTrap,
  resolveRoutingTrap,
  resolveDeduplicationTrap,
  resolveBatchingTrap,
  resolveAggregationTrap,
  resolveRankingTrap,
  resolveJoinTrap,
  resolveWindowCounterTrap,
  resolveSemaphoreTrap,
  resolveCacheTrap,
  resolvePaginationTrap,
  resolveDebounceTrap,
  resolveFencingTrap,
  resolveOutboxTrap,
  resolveFeatureFlagTrap,
  resolveSchemaMigrationTrap,
  resolveQuotaTrap,
  resolveSnapshotDiffTrap,
  resolveVectorClockTrap,
  resolveLeaderElectionTrap,
  resolveMerkleProofTrap,
  resolveBlackboardTrap,
  resolveDriftDetectionTrap,
  resolveBloomFilterTrap,
  resolveHyperLogLogTrap,
  resolveEscrowTrap,
  resolveAuctionTrap,
  resolveInviteTrap,
  resolveStreakTrap,
  resolveCalibrationTrap,
  resolveCountMinSketchTrap,
  resolveReservoirTrap,
  resolveGossipTrap,
  resolveAntiEntropyTrap,
  resolveTwoPhaseCommitTrap,
  resolveLogReplicationTrap,
  resolveCrdtCounterTrap,
  resolveBulkheadTrap,
  resolveTokenBucketTrap,
  resolveConsistentHashTrap,
  resolveQuorumReadTrap,
  resolveShardMapTrap,
  resolveMinHashTrap,
  resolveTDigestTrap,
  resolveUcbBanditTrap,
  resolveBeamSearchTrap,
  resolveUnionFindTrap,
  resolveInvertedIndexTrap,
  resolveWatermarkTrap,
  resolveMvccTrap,
  resolveOrSetTrap,
  resolveCapabilityAttenuationTrap,
  resolveHashChainAuditTrap,
  resolvePolicyDecisionTrap,
  resolveEdfSchedulerTrap,
  resolveWeightedFairQueueTrap,
  resolveAStarPlannerTrap,
  resolveTopologicalPlanTrap,
  resolveKnapsackTrap,
  resolveStableMatchingTrap,
  resolveAhoCorasickTrap,
  resolveTrieTrap,
  resolveViterbiTrap,
  resolvePageRankTrap,
  resolveSingleflightTrap,
  resolveEditDistanceTrap,
  resolveIntervalSchedulingTrap,
  resolveHuffmanTrap,
  resolveKruskalTrap,
  resolveKMeansTrap,
  resolveNaiveBayesTrap,
  resolveKalmanFilterTrap,
  resolveDijkstraTrap,
  resolveFenwickTreeTrap,
  resolveKmpTrap,
  resolveLcsTrap,
  resolveConvexHullTrap,
  resolveMatrixChainTrap,
  resolveBipartiteMatchingTrap,
  resolveBellmanFordTrap,
  resolveSegmentTreeTrap,
  resolveRabinKarpTrap,
  resolveSuffixArrayTrap,
  resolveTarjanSccTrap,
  resolveMaxFlowTrap,
  resolveAssignmentTrap,
  resolveFloydWarshallTrap,
  resolveWelfordTrap,
  resolveLinearRegressionTrap,
  resolveDecisionTreeTrap,
  resolveMinCostFlowTrap,
  resolveLongestIncreasingSubsequenceTrap,
  resolveClosestPairTrap,
  resolveTravelingSalesmanTrap,
  resolveKNearestNeighborsTrap,
  resolveDbscanTrap,
  resolveExponentialSmoothingTrap,
  resolveMarkovChainTrap,
  resolveGradientDescentTrap,
  resolveGraphColoringTrap,
  resolvePerceptronTrap,
  resolveLogisticRegressionTrap,
  resolvePrincipalComponentTrap,
  validateAssertionAnswer,
  lineageAncestors,
  lineageDescendants,
  resolveObserveTrap,
  resolveDelegateTrap,
  resolveCheckpointTrap,
  resolveBudgetAlertTrap,
  resolveMemoryRecallTrap,
  resolveRetrieveTrap,
  validateFeedbackAnswer,
  validateBudgetRaiseAnswer,
  type AgentTrapHost,
} from "./agent-traps";
import {
  CHAT_APPROVE_SIGNAL,
  CHAT_WORKFLOW_COMPILER,
  ChatWorkflowRefusal,
  canonicalJson,
  chatWorkflowHash,
  compileChatWorkflow,
  validateChatInstruction,
} from "./chat-workflow";
import {
  AutomationRefusal,
  MAX_AUTOMATION_DEPTH,
  MAX_AUTOMATION_RULES,
  automationMatches,
  automationRunId,
  readAutomations,
  substituteAutomationInput,
  validateAutomationRule,
  writeAutomations,
  type AutomationEvent,
  type AutomationProvenance,
  type AutomationRule,
} from "./automations";
import {
  AssetRefusal,
  MAX_ASSETS,
  MAX_BACKFILL_INTERVALS,
  assetBackfillRunId,
  assetChangeRunId,
  backfillIntervals,
  hashAssetFile,
  intervalStartMs,
  readAssets,
  substituteAssetInput,
  validateAsset,
  writeAssets,
  type Asset,
  type AssetProvenance,
} from "./assets";
import {
  MAX_DUE_SLOTS_PER_CHECK,
  MAX_SCHEDULES,
  ScheduleRefusal,
  readSchedules,
  scheduleRunId,
  substituteScheduleInput,
  validateSchedule,
  writeSchedules,
  type Schedule,
  type ScheduleProvenance,
} from "./schedules";

/** Re-exported for callers that report on corrupt state (the shape
 * lives in corruption.ts, shared with the WorkerServer — BRA-76). */
export type { CorruptionRecord } from "./corruption";
export type { AutomationEvent, AutomationProvenance, AutomationRule } from "./automations";
export { AutomationRefusal } from "./automations";
export type { Asset, AssetProvenance } from "./assets";
export { AssetRefusal } from "./assets";
export type { Schedule, ScheduleProvenance } from "./schedules";
export { ScheduleRefusal } from "./schedules";
import {
  ArtifactRefusal,
  canonicalArtifactJson,
  getArtifactVersion,
  listArtifacts,
  putArtifact as storePutArtifact,
  validateArtifactName,
  type ArtifactRef,
} from "./artifacts";
export type { ArtifactRef } from "./artifacts";
export { ArtifactRefusal } from "./artifacts";
import {
  EnvironmentRefusal,
  MAX_ENVIRONMENTS,
  environmentIn,
  environmentKey,
  environmentsIn,
  MAX_SECRETS_PER_EXEC,
  childEnv,
  maskSecrets,
  readEnvironments,
  validateEnvironmentName,
  validateSecretMap,
  writeEnvironments,
  type EnvironmentRecord,
} from "./environments";
export type { EnvironmentRecord } from "./environments";
import {
  ContinueAsNewRefusal,
  MAX_CONTINUE_GENERATIONS,
  SearchAttributeRefusal,
  VersionRefusal,
  applySearchAttributeUpsert,
  matchesSearchAttributes,
  matchesVisibilityQuery,
  validateChangeId,
  validateSearchAttributeUpsert,
  validateSearchAttributes,
  validateVersionBounds,
  validateVisibilityQuery,
  type SearchAttributes,
  type SearchPredicate,
  type VisibilityQuery,
} from "./run-lifecycle";
export type {
  SearchAttributes,
  SearchAttributeValue,
  SearchPredicate,
  VisibilityQuery,
} from "./run-lifecycle";
export {
  ContinueAsNewRefusal,
  SearchAttributeRefusal,
  VersionRefusal,
  VisibilityQueryRefusal,
} from "./run-lifecycle";
import {
  StateEditRefusal,
  applyRunStatePatch,
  boundLocalsFromStateEvents,
  diffRunState,
  validateRunState,
  validateRunStatePatch,
  type RunState,
  type RunStateDiff,
  type RunStatePatch,
} from "./run-state";
export type { RunState, RunStateDiff, RunStatePatch, RunStateValue } from "./run-state";
export { StateEditRefusal } from "./run-state";
import {
  StoreRefusal,
  countStoreEntries,
  deleteStoreEntry,
  getStoreEntry,
  listStoreEntries,
  putStoreEntry,
  searchStoreEntries,
  type StoreEntry,
  type StoreSearchOptions,
} from "./memory-store";
export type { StoreEntry } from "./memory-store";
export { StoreRefusal } from "./memory-store";
export { EnvironmentRefusal } from "./environments";
import {
  DEFAULT_NAMESPACE,
  MAX_NAMESPACES,
  NamespaceRefusal,
  hashNamespaceToken,
  namespaceExists,
  namespaceOf,
  namespaceTokenMatches,
  publicNamespaceRecord,
  readNamespaces,
  requireNamespaceAuth,
  requireRegisteredNamespace,
  validateNamespaceDescription,
  validateNamespaceName,
  validateNamespaceToken,
  writeNamespaces,
  type NamespaceRecord,
} from "./namespaces";
export type { NamespaceRecord } from "./namespaces";
export { NamespaceAuthRefusal, NamespaceRefusal } from "./namespaces";
import {
  MAX_POOLS,
  MAX_POOL_STARTS_KEPT,
  PoolRefusal,
  readPools,
  validatePool,
  validatePoolName,
  writePools,
  type Pool,
  type PoolWait,
} from "./pools";
export type { Pool, PoolWait } from "./pools";
export { PoolRefusal } from "./pools";
import {
  MAX_WEBHOOKS,
  WebhookRefusal,
  readWebhooks,
  substituteWebhookInput,
  validateWebhook,
  validateWebhookName,
  validateWebhookPayload,
  verifyWebhookSignature,
  webhookEventId,
  webhookPayloadHash,
  webhookRunId,
  writeWebhooks,
  type Webhook,
  type WebhookFieldType,
  type WebhookProvenance,
} from "./webhooks";
export type { Webhook, WebhookProvenance } from "./webhooks";
export { WebhookRefusal } from "./webhooks";
import {
  DeadlineRefusal,
  computeForecast,
  forecastDetail,
  forecastLevelRank,
  validateRunDeadline,
  type DeadlineAlert,
  type Forecast,
  type RunDeadline,
} from "./deadlines";
export type { DeadlineAlert, Forecast, RunDeadline } from "./deadlines";
export { DeadlineRefusal } from "./deadlines";
import {
  WorkflowRefRefusal,
  installWorkflowRefSource,
  isWorkflowRefLiteral,
  parseWorkflowRef,
  publishWorkflowRefRecord,
  readWorkflowRefs,
  resolveWorkflowRef,
  validateDeclaredSchema,
  workflowRegistryDir,
  type WorkflowRefRecord,
} from "./workflow-refs";
export type { WorkflowRefRecord } from "./workflow-refs";
export { WorkflowRefRefusal } from "./workflow-refs";
import { loadJournalTree, profileTree } from "./profiler";
import {
  MAX_PROGRESS_LINE_CHARS,
  readProgress,
  type ProgressEvent,
  type ProgressRead,
} from "./progress";
export type { ProgressEvent, ProgressRead } from "./progress";
import {
  heartbeatGap,
  trapTimeoutPlain,
  trapTimeoutThrow,
  validateTrapTimeouts,
  type HeartbeatPark,
  type TrapTimeoutKind,
  type TrapTimeouts,
} from "./trap-timeouts";
export type { HeartbeatPark, TrapTimeoutKind, TrapTimeouts } from "./trap-timeouts";

/** The host refuses to start a workflow when the TypeScript compiler
 * is unavailable (or the pinned version is not the one loaded): the
 * first-run gate needs it, and a silent skip would reopen the hole
 * the gate exists to close. AGENTTS_NO_COMPILER=1 forces this path
 * (test hook — the refusal is otherwise untestable without uninstalling
 * typescript). */
export class HostRefusalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostRefusalError";
  }
}

/** queue.json is corrupt AND its backup is corrupt (or missing), so
 * there is no consistent queue to load (BRA-77, BRA-62 G5). Thrown
 * by readQueue — never a silent empty queue. The message names both
 * files and what a human should do; deleting queue.json to start
 * empty is a human decision, not something the host does on its own
 * (it would drop every queued run). */
export class CorruptQueueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CorruptQueueError";
  }
}

/** Max suspensions in one uninterrupted driveToCompletion loop
 * (BRA-76, BRA-62 G12). An infinite-loop guard, not a quota: a
 * workflow that suspends forever would otherwise drive the queue
 * forever. Real workflows today are well under 50 (the briefing
 * parent has ~2 combinators; branch drives are separate — see the
 * BRA-62 audit), so 50 is a guard against a runaway, not a limit a
 * healthy run should approach. Hitting it fails the run loudly
 * (DriveCapError, plus a `drive-cap` journal event) with the blob
 * intact from the last suspension. */
export const MAX_DRIVE_ROUNDS = 50;

/**
 * Split the wrapper-attached call site off a trap arg (BRA-73).
 * The agentts wrappers attach the site under TRAP_SITE_KEY — the
 * only channel from inside the engine to the host, since the C core
 * emits the trap event from the arg alone. The host strips the key
 * before dispatch (no adapter, repair handler, or schema lookup
 * ever sees it) and journals the site as the trap event's
 * top-level `site`, so the journaled arg stays exactly the spec the
 * author passed. A malformed site value (not from our wrappers —
 * an author who used the reserved key as a spec key) is dropped
 * with no site, never trusted: a forged site in the journal would
 * be worse than a missing one.
 */
function splitTrapSite(arg: any): { arg: any; site: TrapSite | null } {
  if (arg === null || typeof arg !== "object" || Array.isArray(arg)) return { arg, site: null };
  const rec = arg as Record<string, unknown>;
  if (!(TRAP_SITE_KEY in rec)) return { arg, site: null };
  const { [TRAP_SITE_KEY]: _dropped, ...rest } = rec;
  const raw = rec[TRAP_SITE_KEY];
  if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
    const s = raw as Record<string, unknown>;
    if (
      typeof s.file === "string" &&
      typeof s.line === "number" &&
      Number.isFinite(s.line) &&
      typeof s.column === "number" &&
      Number.isFinite(s.column)
    ) {
      return { arg: rest, site: { file: s.file, line: s.line, column: s.column } };
    }
  }
  return { arg: rest, site: null };
}

/** A run needed more than MAX_DRIVE_ROUNDS suspensions in one
 * uninterrupted drive (BRA-76, BRA-62 G12). Thrown by
 * driveToCompletion — runQueue marks the entry failed with this
 * message, so `queue run` exits 1 and prints it. The remedy is to
 * split the workflow into fewer than MAX_DRIVE_ROUNDS traps per
 * drive, not to re-drive: the run is suspended at a trap with its
 * blob intact, but a failed queue entry is never retried. */
export class DriveCapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DriveCapError";
  }
}

/** Trap-code pin (BRA-89): the code that answers a run's
 * job/decide/exec traps, content-pinned at submit. `files` maps an
 * absolute path to the sha256 of its content as submitted. The pin
 * lives on the queue entry and the run entry (like frozenHash /
 * engineVersion), so a fresh process resuming the run finds it
 * without the submitting process.
 *
 * What is pinned, per run (computeTrapPin — the precise rule):
 *   - decision-model.ts, always: every run can reach a decide trap
 *     (directly, or via decisionCascade), and the engine version
 *     does not cover host TS source.
 *   - The run adapter's own files (seam + implementation): the
 *     adapter IS the trap-answering code for its traps.
 *   - One worker script per extracted job spec, resolved from the
 *     live adapter's own registry (DirectAdapter.workerPathFor —
 *     the briefing adapter IS a DirectAdapter with its workers
 *     registered, so the same call resolves briefing-worker.ts);
 *     the mock adapter's bugfix-worker.ts for bugfix-* specs
 *     (its runBugfix import is a live import, not a registry).
 *   - One jobspec prose file per extracted job spec
 *     (plugins/muse/jobspecs/<spec>.md, when one exists).
 *   - Any `<name>.ts` under the repo's workflows/ dir that the
 *     run's frozen workflow closure names as `workflows/<subdir>/<name>.ts`
 *     (the exec'd-script path, e.g. briefing-prep.ts, which the
 *     workflow runs via `bun workflows/dogfood/briefing-prep.ts`).
 * What is NOT pinned, deliberately: the workflow closure itself
 * (already frozen byte-identical by BRA-71 — the frozen copy IS
 * its pin), the C host + dquickts engine (covered by
 * engineVersion), host core source (host.ts, extract.ts, ... — the
 * checker cannot check itself from inside; editing host source
 * mid-run is out of scope), and muse pool worker scripts (the
 * pool workers run scripts from their own --workers-config, which
 * the host never sees — the jobspec prose IS pinned, and the
 * server snapshots it at enqueue so an already-dispatched pool
 * job keeps its enqueue-time prose; see worker-server.ts).
 * A run with no pinned file for a trap (e.g. a spec with no
 * jobspec file and no registered worker) still dispatches — the
 * pin covers what exists, and the adapter's own loud error fires
 * for an unregistered spec. */
export interface TrapPin {
  files: Record<string, string>;
}

/** One queue entry (plugin-internal dispatch queue — NOT Linear). */
export interface QueueEntry {
  runId: string;
  workflowPath: string;
  adapter: string;
  status: "queued" | "running" | "held" | "done" | "failed" | "cancelled";
  taskId?: string;
  /** Launching session (BRA-211): the session that submitted this
   * run (e.g. a lead chat id), recorded at submit. Absent for runs
   * submitted before BRA-211 (legacy: no launcher recorded, never
   * fabricated). */
  launchedBy?: string;
  /** Owning session (BRA-211, addendum): the session that executes
   * and drives this run — its queue holds the run's jobs, it claims
   * them and collects the result. Only a job-looping session (a
   * lead) can be an owner; the engine records the owner as given
   * and does NOT validate lead-ness — the launcher is responsible
   * for naming a lead. The Director launches with owner set to the
   * lead and never owns. Absent = no owner (legacy behavior: the
   * run works exactly as today, it just cannot use owner-targeting).
   * The owner OR the launcher may cancel the run
   * (cancelWorkflowRun). */
  owner?: string;
  /** Owning namespace (backlog slice 20): the per-project
   * isolation boundary this run belongs to. Absent = the
   * default namespace (every run submitted before slice 20,
   * and default-namespace submits — the field is only
   * stamped outside default, so legacy queue files stay
   * byte-identical). A Host operating in another namespace
   * cannot see, drive, signal, or cancel this run: it
   * answers exactly like an unknown runId. Children, forks,
   * replays, continue-as-new successors, and automation /
   * schedule / asset triggered runs inherit it. */
  namespace?: string;
  /** Why a cancelled run was cancelled (BRA-211). Present only on
   * cancelled entries; `result()` reports it as the error. */
  cancelReason?: string;
  /** Keep this run past GC (BRA-178): a kept run is never
   * collected, at any age. Set at submit via `agentts run --keep`
   * (default false — absent means not kept). Also settable after
   * submit via the human-mark verb `queue keep <runId>`
   * (--unkeep clears it; Dec 22 slice 4). */
  keep?: boolean;
  /** Run priority, Linear scale (1 urgent … 4 low, default 3).
   * runQueue drives highest priority first (FIFO inside a tier). */
  priority?: number;
  /** The validated input JSON for the workflow's entry function
   * (absent when the entry takes no parameter). Stored here so a
   * later process can start the run from the queue alone. */
  input?: unknown;
  /** Frozen workflow copy (BRA-71, BRA-62 G9): the content-hash of
   * the workflow closure as submitted, and the frozen entry file
   * under stateDir/frozen/<hash>/. A resumed run executes and
   * validates against the frozen copy, never the live file — so an
   * edit (or deletion) of the workflow mid-run cannot change what
   * the run executes. Absent for runs submitted before BRA-71
   * (legacy: they resume from the live file as before). */
  frozenHash?: string;
  frozenPath?: string;
  /** Engine build that wrote this run's snapshot (BRA-71, BRA-62
   * G10): `dquickts-<pin>+durablets-<hash>` — see engineVersion().
   * Recorded for provenance; since BRA-132 the resume gate compares
   * the snapshot format identity (formatIdentity), not this string.
   * Absent for runs started before BRA-71 (legacy: no version was
   * recorded, so there is nothing to compare — they proceed). */
  engineVersion?: string;
  /** Snapshot format identity (BRA-132): `snapfmt-<sig8hex>:<pin>:
   * <native names>` — the build signature read from the snapshot
   * blob's header, the dquickts pin, and the ordered host native
   * names. Stamped by storeBlob after each suspension, so it tracks
   * the latest writer. The resume gate compares this, not the full
   * engine version: a logic-only durablets.c change leaves it
   * unchanged, so parked runs resume. Absent for runs last
   * suspended before BRA-132 (legacy: the gate falls back to
   * comparing the live blob's header signature only). */
  formatIdentity?: string;
  /** Trap-code pin (BRA-89): the content hashes of the code that
   * answers this run's job/decide/exec traps, recorded at submit —
   * worker scripts, jobspec prose, the decision model, the
   * adapter's own files, and any workflow-exec'd script the run
   * references (see TrapPin / computeTrapPin). A dispatch whose
   * live file no longer matches its pinned hash is refused loudly
   * (trap-code-mismatch), never answered from changed code.
   * Absent for runs submitted before BRA-89 (legacy: they proceed
   * unchecked, like BRA-71's legacy runs). */
  trapPin?: TrapPin;
  enqueuedAt: string;
  error?: string;
  /** Run-level cost budget (backlog slice 4): the per-run cap the
   * submitter set with --max-tokens / --max-wall-ms. Enforced in
   * driveStepOnce BEFORE each fresh trap dispatch (see
   * costParkFor): a dispatch that would cross the cap is refused
   * named and the run parks held with a costPark record — it is
   * not a failure, and raising the cap (agentts budget) re-queues
   * it. Absent = no per-run cap (today's behavior). Distinct from
   * budgetHold (BRA-169): that is the per-WORKFLOW expected-cost
   * check at enqueue; this is THIS run's actual+declared spend. */
  costBudget?: RunCostBudget;
  /** Cost-budget park record (backlog slice 4): present while the
   * run is parked held at a trap whose dispatch the cost cap
   * refused. Carries the usage the agent decides on; cleared when
   * a raised cap lets the pending trap dispatch. */
  costPark?: CostPark;
  /** Heartbeat park record (trap-timeouts slice): present
   * while the run is parked held at a trap whose attempt
   * missed its heartbeat bound (no progress signal inside
   * heartbeatMs). Not a failure: `agentts inbox resume`
   * clears it and re-queues the run for a fresh attempt.
   * Cleared on resume/terminal. A synchronous child's park
   * has no queue entry of its own — the journal trap-timeout
   * parked event is its record and the parent entry is the
   * held one (see heartbeatParkFor). */
  heartbeatPark?: HeartbeatPark;
  /** Token-budget hold (BRA-169): present when the entry was
   * enqueued held because the dispatch budget check held it (or
   * could not verify its cost). The numbers the lead decides on;
   * releaseBudgetHold clears it when the run fits. Absent for
   * gate-held entries and for entries enqueued before BRA-169. */
  budgetHold?: {
    workflow: string;
    budget: number;
    expected: number | null;
    expectedSource: "estimate" | "ledger-median" | null;
    verdict: "held" | "unknown-cost";
    reason: string;
    detail: string;
    heldAt: string;
  };
  /** Fork-from-trap provenance (fork slice): present when this run
   * was branched from another run at a trap boundary by
   * Host.forkRunAtTrap. The run's journal was SEEDED before enqueue
   * with the source's recorded answers for traps before
   * `trapOrdinal` (fork-seed + forkSeed trap-dispatched events), so
   * the drive replays history and dispatches fresh from trap
   * `trapOrdinal` on. startRunFrom must not delete a fork's journal
   * (the seed IS the replay record), and queue repair must not read
   * seeded events as dispatch activity. Absent for ordinary runs. */
  forkedFrom?: { runId: string; trapOrdinal: number };
  /** Replay/eval provenance (replay slice): present when this run
   * was enqueued by Host.replayRun to re-execute the recorded run
   * `runId` from trap 0 with fresh dispatches — same input, and
   * either the source's frozen workflow (identical replay) or a
   * newly frozen workflow / different adapter (the new prompt /
   * model / code under eval). No journal is seeded: every trap
   * dispatches fresh, and Host.replayDiff scores the resulting
   * trap sequence against the source's recorded one. Held-state
   * edits recorded in the source are honored at dispatch time
   * (see applyReplayStateEdits): the provenance is also the
   * lineage the driver reads the source journal through. The
   * provenance is what replayDiff checks before scoring, so a
   * diff can never silently score against the wrong golden run.
   * Absent for ordinary runs and forks. */
  replayOf?: { runId: string };
  /** Workflow-from-chat provenance (slice 7): present when this run
   * was compiled from a structured chat instruction by
   * Host.fromChat. `hash` is the content address of the normalized
   * instruction (source + manifest under
   * <stateDir>/chat-workflows/<hash>.*); `gated` is true when this
   * run is a gated first run (it suspends at the chat-approve
   * signal gate before any step), false for the approved variant.
   * signalRun reads it to record the hash's approval when the
   * chat-approve gate is answered "approve". Absent for ordinary
   * runs. */
  chatWorkflow?: { hash: string; title: string; gated: boolean };
  /** Concurrency group (backlog slice 8, GitHub Actions
   * semantics): runs sharing a group are one lane — only the
   * newest should matter. Recorded at submit via
   * `agentts run --concurrency-group G`. Absent = no group
   * (today's behavior: nothing supersedes this run). */
  concurrencyGroup?: string;
  /** Cancel-in-progress (slice 8): when true, THIS run's enqueue
   * atomically cancelled every older queued/running/held run in
   * its concurrency group (see enqueue). Present only as true;
   * a group without it queues behind older runs, cancelling
   * nothing. Meaningless without concurrencyGroup — that
   * combination is refused named at submit. */
  cancelInProgress?: true;
  /** Superseded provenance (slice 8): present on a run cancelled
   * automatically because `runId` was submitted into its
   * concurrency group with cancel-in-progress. cancelReason
   * carries the same fact in prose; this is the structured form
   * query/result readers use. */
  supersededBy?: { runId: string; group: string };
  /** The older runs this run's enqueue cancelled (slice 8),
   * oldest first. Present only when non-empty. */
  supersededRunIds?: string[];
  /** Idempotency key (backlog slice 9): recorded at submit via
   * `agentts run --idempotency-key K`. A later submit carrying
   * the same key and the same request (see
   * idempotencyFingerprint) returns THIS entry instead of
   * enqueueing a second run — in any status, including done /
   * failed / cancelled (the key names the original attempt; a
   * fresh attempt needs a fresh key). The key is remembered
   * while this queue entry is retained; --keep preserves it
   * past GC. Absent = no key (today's behavior: every submit
   * is a new run). */
  idempotencyKey?: string;
  /** Hash of the keyed request (slice 9): frozen workflow
   * content + validated input + execution options (adapter,
   * cost budget, concurrency group, …), computed in enqueue.
   * Same key + same fingerprint = duplicate, returns the
   * existing run; same key + different fingerprint = conflict,
   * refused named, nothing enqueued — a key must never
   * silently return a run the caller did not ask for.
   * Provenance (launchedBy/owner) is deliberately excluded:
   * a retry by a different session is still the same request.
   * Present exactly when idempotencyKey is. */
  idempotencyFingerprint?: string;
  /** Transient duplicate marker (slice 9): set ONLY on the
   * copy enqueue returns for an idempotent duplicate submit,
   * never persisted on the stored entry — the stored run was
   * submitted once; the duplicate is a fact about the second
   * submit call, not about the run. */
  idempotentDuplicate?: true;
  /** Automation provenance (backlog slice 11): present when this
   * run was started by an automation rule firing on a lifecycle
   * event (see automations.ts) — the rule, the event, the source
   * run whose event fired it, and the chain depth (the depth cap
   * reads it back when THIS run's events fire rules). Absent for
   * hand-submitted runs (depth 0). */
  automation?: AutomationProvenance;
  /** Asset provenance (backlog slice 12): present when this run
   * was started by an asset — a data change on the watched file
   * or a backfilled partition interval (see assets.ts). The
   * deterministic runId + this record are the exactly-once key:
   * a re-check / re-backfill finds it and starts nothing twice.
   * Absent for hand-submitted runs. */
  asset?: AssetProvenance;
  /** Detached-child provenance (backlog slice 13): present when
   * this run was started by a parent workflow's detached run()
   * (parentClosePolicy in the run spec). The parent, the trap
   * that started it, the policy the author chose, the child-chain
   * depth (cap MAX_CHILD_DEPTH), and — once the parent has closed
   * and the policy has been applied — the action taken. This
   * record on the queue entry is the durable source of truth for
   * parent-close: it survives the parent process, so a parent
   * that closes in one process and a driver that reconciles in
   * the next still honor the policy exactly once (parentClosed
   * is the applied marker). Absent for synchronous run() children
   * (no queue entry — driven inline by the parent) and ordinary
   * runs. */
  child?: ChildProvenance;
  /** Cooperative cancellation request (slice 13): present while a
   * request-cancel parent-close (or any future requester) has
   * asked this run to cancel but the CancellationError has not
   * yet been delivered into the workflow. Delivery happens at
   * the next queue drive (deliverCancelRequest): catchable, so
   * cleanup traps run and the run may still finish done. Cleared
   * on delivery. Distinct from status "cancelled" (the hard
   * BRA-211 flag): a requested run is still live and queryable. */
  cancelRequested?: CancelRequest;
  /** Schedule provenance (backlog slice 14): present when this
   * run was started by a durable timer / recurring schedule
   * firing (see schedules.ts) — the schedule, the instant it
   * was scheduled for, the firing sequence, and whether the
   * firing was late (missed). The deterministic runId + this
   * record are the exactly-once key: a re-check after a crash
   * finds it and starts nothing twice. Absent for
   * hand-submitted runs. */
  schedule?: ScheduleProvenance;
  /** Search attributes (backlog slice 19): typed key-values
   * indexing this run for `agentts search` — set at submit
   * (--search-attr), upserted in-workflow
   * (upsertSearchAttributes, queue entry updated under the
   * queue lock before the trap answer returns, journal
   * search-attributes-updated is the audit copy), inherited
   * by a continue-as-new successor and a fork. Absent = no
   * attributes (legacy runs search by status only). */
  searchAttributes?: SearchAttributes;
  /** Continue-as-new provenance (slice 19): present when
   * this run is the successor a parent run continued into
   * via continueAsNew() — the parent, the trap that
   * continued, and this run's generation (1 = first
   * continuation). The deterministic successor runId
   * (<parent>-can-<generation>) + this record are the
   * exactly-once key: a parent re-dispatch after a crash
   * finds it and starts no second successor. Absent for
   * ordinary runs (generation 0). */
  continuedFrom?: ContinuedFromProvenance;
  /** Run-state document carried across a continue-as-new
   * rollover (next-slices 2026-12-23 slice 5): the
   * predecessor's document as it stood at the rollover (or
   * the spec's runState replacement), recorded on the
   * successor's queue entry so it lands atomically with
   * the enqueue — a crash around the rollover reuses the
   * one successor with its state intact, and the successor
   * journal starts bounded (no replayed state history).
   * runStateFor reads it until the successor's own first
   * state-set/state-edited event supersedes it. Absent =
   * nothing carried (ordinary run, or empty document). */
  carriedRunState?: RunState;
  /** Concurrency pool (next-slices slice 1): the pool this
   * run was admitted under — named explicitly with --pool or
   * joined automatically through the pool's workflow-type
   * binding (see pools.ts). Admission (limit + rate) is
   * decided at drive time; excess runs stay queued with a
   * poolWait record, FIFO. Absent = unpooled. */
  pool?: string;
  /** Present while this run is queued waiting on its pool
   * (pool full / rate-limited / disabled / missing), cleared
   * on admission. The named queueing record queue list and
   * query surface. */
  poolWait?: PoolWait;
  /** When this run was admitted from its pool queue (or
   * first started in the pool). The journal's pool-wait
   * events predate the start and are wiped with the fresh
   * journal at start, so this entry field is the durable
   * admission record. */
  poolAdmittedAt?: string;
  /** Webhook provenance (next-slices slice 2): present when
   * an external event delivery started this run — webhook,
   * event id, payload hash. The deterministic runId + this
   * record are the exactly-once key: a duplicate delivery
   * finds it and starts nothing; the same event id with a
   * different payload conflicts named. */
  webhook?: WebhookProvenance;
  /** Deadline (next-slices slice 3): set at submit
   * (--deadline/--deadline-in) or later (agentts deadline).
   * The forecast check alerts before the miss from profiler
   * rates; see deadlines.ts. Absent = no deadline. */
  deadline?: RunDeadline;
  /** Last deadline alert fired (level escalation record —
   * an alert fires once per level per deadline). */
  deadlineAlert?: DeadlineAlert;
  /** Durability mode (next-slices 2026-12-23 slice 6): named
   * at submit via `agentts run --durability sync|async`.
   * Absent = sync, the default and the pre-slice behavior
   * exactly (legacy queue files stay byte-identical): journal
   * appends land immediately and are fsynced at suspension
   * and terminal boundaries, so a driver SIGKILL loses no
   * recorded trap answer. "async" batches journal appends in
   * driver memory (flush at the batch bound, at terminal
   * lifecycle, and on graceful driver shutdown) and defers
   * the suspension fsyncs — it survives a clean exit with
   * every record present, but a driver kill may lose the
   * unflushed tail; recovery then restarts the run from its
   * input, reusing flushed (recorded) trap answers and
   * re-dispatching unrecorded traps, named by a
   * durability-recovery journal event. Children (sync and
   * detached), forks, replays, and continue-as-new
   * successors inherit it; automation/schedule/webhook/
   * asset/from-chat triggered runs have no parent run and
   * take the sync default. The queue entry itself is always
   * written immediately in both modes (shared file; submit
   * ack and status flips are never deferred) — the mode
   * governs journal + snapshot-blob durability. */
  durability?: DurabilityMode;
  /** Workflow-ref provenance (next-slices 2026-12-23 slice
   * 7): present when this run was submitted by pinned ref
   * (`agentts run --ref name@version`, or a detached
   * run({workflow:"ref:name@version"}) child). Carries the
   * ref, the published closure hash, and the DECLARED
   * input/output schemas (null = none declared; the
   * extracted entry schema is then the contract) so the
   * settle-time output check runs in whatever process
   * drives the run, without re-reading the registry.
   * Absent = submitted by path (today's behavior). */
  workflowRef?: WorkflowRefProvenance;
  /** Shared workflow registry this run resolves ref:
   * children against (slice 7): recorded when the submitter
   * named --registry-dir (or the run itself came from a
   * ref in a non-default registry), so a driver in another
   * process/repo resolves the same refs. Absent = the
   * state dir's own registry (or the env/config default). */
  workflowRegistryDir?: string;
}

/** Workflow-ref provenance on a queue entry (slice 7). */
export interface WorkflowRefProvenance {
  ref: string;
  name: string;
  version: string;
  /** Published closure hash the run's frozen source came from. */
  hash: string;
  inputSchema: unknown | null;
  outputSchema: unknown | null;
}

/** Per-run durability mode (next-slices 2026-12-23 slice 6).
 * See QueueEntry.durability for the contract. */
export type DurabilityMode = "sync" | "async";

/** Async journal batch bounds (slice 6): a buffered run's
 * journal flushes (append + fsync) when either bound is
 * reached, at terminal lifecycle, on cancel, and on graceful
 * shutdown (runQueue return / CLI exit / flushDurability).
 * The bound is the observable flush boundary: at most this
 * many events (or bytes) can be lost to a driver kill. */
export const ASYNC_JOURNAL_BATCH_EVENTS = 32;
export const ASYNC_JOURNAL_BATCH_BYTES = 256 * 1024;

/** Plain-words tradeoff for one durability mode (slice 6) —
 * the single wording query/status/timeline/CLI share, so the
 * surfaces never disagree about what the mode promises. */
export function durabilityDetail(mode: DurabilityMode): string {
  return mode === "async"
    ? "async (journal records are batched in driver memory and flushed at the batch bound, at the end of the run, and on a clean driver exit — a clean exit loses nothing; a driver kill may lose the unflushed tail, and recovery restarts from the input reusing recorded trap answers and re-running unrecorded steps, named in the journal)"
    : "sync (the default: journal records are written as they happen and flushed to disk at every suspension and at the end of the run — a driver kill loses no recorded step)";
}

/** Validate a durability-mode submit option (slice 6).
 * Returns the mode as given, or undefined when absent (the
 * sync default). An unknown/garbage value is refused named
 * before anything is written — silently treating it as sync
 * would give the submitter a durability tradeoff they did
 * not name, and silently treating it as async would risk
 * records they believed durable. */
export function validateDurabilityMode(
  mode: unknown,
): DurabilityMode | undefined {
  if (mode === undefined) return undefined;
  if (mode === "sync" || mode === "async") return mode;
  throw new HostRefusalError(
    `durability refused: --durability must be "sync" or "async" (got ${JSON.stringify(mode) ?? String(mode)}) — nothing submitted`,
  );
}

/** Validate workflow-ref provenance (slice 7) at submit /
 * enqueue: the ref must parse pinned, name/version must
 * agree with it, the hash must be a sha256, and declared
 * schemas must be valid declared schemas. Returns a clean
 * copy, or undefined when absent. A garbage provenance
 * refuses named before anything is written — a run must
 * never carry a contract nobody declared. */
export function validateWorkflowRefProvenance(
  prov: WorkflowRefProvenance | undefined,
): WorkflowRefProvenance | undefined {
  if (prov === undefined) return undefined;
  const parts = parseWorkflowRef(prov?.ref, "workflow ref submit");
  if (prov.name !== parts.name || prov.version !== parts.version) {
    throw new WorkflowRefRefusal(
      `workflow ref submit refused: provenance name/version (${JSON.stringify(prov.name)}/${JSON.stringify(prov.version)}) disagree with ref ${parts.ref} — nothing submitted`,
    );
  }
  if (typeof prov.hash !== "string" || !/^[0-9a-f]{64}$/.test(prov.hash)) {
    throw new WorkflowRefRefusal(
      `workflow ref submit refused: provenance hash for ${parts.ref} is not a sha256 — nothing submitted`,
    );
  }
  return {
    ref: parts.ref,
    name: parts.name,
    version: parts.version,
    hash: prov.hash,
    inputSchema:
      prov.inputSchema == null
        ? null
        : validateDeclaredSchema(prov.inputSchema, `workflow ref ${parts.ref} input schema`),
    outputSchema:
      prov.outputSchema == null
        ? null
        : validateDeclaredSchema(prov.outputSchema, `workflow ref ${parts.ref} output schema`),
  };
}

/** Continue-as-new provenance on a queue entry (slice 19). */
export interface ContinuedFromProvenance {
  runId: string;
  trapId: string;
  generation: number;
}

/** Parent-close policy for a detached child workflow (slice 13,
 * Temporal's ParentClosePolicy): what happens to the child when
 * the parent closes (done / failed / cancelled) while the child
 * is still live. See agentts.ts run() for the author contract. */
export type ParentClosePolicy = "terminate" | "request-cancel" | "abandon";

/** Detached-child provenance on a queue entry (slice 13). */
export interface ChildProvenance {
  parentRunId: string;
  parentTrapId: string;
  /** The workflow literal as written in the parent's run spec. */
  workflow: string;
  parentClosePolicy: ParentClosePolicy;
  /** Child-chain depth: 1 for a top-level parent's child. */
  depth: number;
  /** Set when the parent closed and the policy was applied —
   * the exactly-once marker. `action`: terminated /
   * cancel-requested / abandoned / already-terminal. */
  parentClosed?: {
    parentStatus: string;
    action: "terminated" | "cancel-requested" | "abandoned" | "already-terminal";
    at: string;
  };
}

/** A pending cooperative cancellation request (slice 13). */
export interface CancelRequest {
  reason: string;
  trigger: string;
  requestedBy?: string;
  at: string;
}

/** Max detached-child chain depth (slice 13): a child starting a
 * detached child starting… is capped like automation chains, so a
 * self-spawning workflow fails named instead of forking forever. */
export const MAX_CHILD_DEPTH = 8;

/** Validate a parent-close policy value (slice 13). Returns the
 * policy, or undefined when absent (synchronous child). A garbage
 * policy is refused named before anything is started — silently
 * treating it as synchronous (or as abandon) would orphan or
 * block a child the author meant to govern. */
export function validateParentClosePolicy(
  policy: unknown,
  trapId: string,
): ParentClosePolicy | undefined {
  if (policy === undefined) return undefined;
  if (policy === "terminate" || policy === "request-cancel" || policy === "abandon") {
    return policy;
  }
  throw new Error(
    `run trap ${trapId}: parentClosePolicy must be "terminate", "request-cancel", or "abandon" (got ${JSON.stringify(policy)}) — nothing started`,
  );
}

/** Validate an idempotency-key submit option (slice 9). Returns
 * the key as given, or undefined for no key. Refusals are loud
 * and named, before anything is written: an empty /
 * whitespace-only key (every keyless-looking submit would
 * collide on it), control characters (a newline in a key is
 * log injection into every named duplicate line), or a key
 * over 256 chars. The key is otherwise exact — "k" and " k"
 * are different keys, as given. */
export function validateIdempotencyKey(
  key: string | undefined,
): string | undefined {
  if (key === undefined) return undefined;
  if (typeof key !== "string" || key.trim().length === 0) {
    throw new HostRefusalError(
      `idempotency-key refused: key must be a non-empty string (got ${JSON.stringify(key)}) — nothing submitted`,
    );
  }
  if (/[\u0000-\u001f\u007f]/.test(key)) {
    throw new HostRefusalError(
      `idempotency-key refused: key ${JSON.stringify(key)} contains control characters — nothing submitted`,
    );
  }
  if (key.length > 256) {
    throw new HostRefusalError(
      `idempotency-key refused: key is ${key.length} chars (max 256) — nothing submitted`,
    );
  }
  return key;
}

/** Validate a concurrency-group submit option (slice 8). Returns
 * the group as given, or undefined for no group. Refusals are
 * loud and named, before anything is written: cancel-in-progress
 * without a group (it would silently cancel nothing — the exact
 * failure the flag exists to prevent), an empty/whitespace-only
 * group, control characters (a newline in a group name is log
 * injection into every named cancel line), or a group over 128
 * chars. Interior spaces are fine ("deploy prod" is one lane). */
export function validateConcurrencyGroup(
  group: string | undefined,
  cancelInProgress: boolean | undefined,
): string | undefined {
  if (group === undefined) {
    if (cancelInProgress) {
      throw new HostRefusalError(
        `concurrency-group refused: --cancel-in-progress needs --concurrency-group G — without a group it would cancel nothing; nothing submitted`,
      );
    }
    return undefined;
  }
  if (typeof group !== "string" || group.trim().length === 0) {
    throw new HostRefusalError(
      `concurrency-group refused: group must be a non-empty string (got ${JSON.stringify(group)}) — nothing submitted`,
    );
  }
  if (/[\u0000-\u001f\u007f]/.test(group)) {
    throw new HostRefusalError(
      `concurrency-group refused: group ${JSON.stringify(group)} contains control characters — nothing submitted`,
    );
  }
  if (group.length > 128) {
    throw new HostRefusalError(
      `concurrency-group refused: group is ${group.length} chars (max 128) — nothing submitted`,
    );
  }
  return group;
}

/** Driver lock (BRA-72, BRA-62 G13): one driver per state dir.
 * The lock is a directory `<stateDir>/driver.lock/` holding
 * `holder.json` and a `heartbeat` file — see acquireDriverLock. */
export interface DriverLockHolder {
  pid: number;
  startedAt: string;
  command: string;
}
export interface DriverLockHandle {
  stateDir: string;
  heartbeatTimer: ReturnType<typeof setInterval>;
}
/** One repair decision for a stranded "running" queue entry (BRA-72,
 * BRA-62 G2). `to` is the entry's new status — "left-running" means
 * the repair refused to touch it (inconsistent state; a human must
 * inspect it). */
export interface RepairAction {
  runId: string;
  from: "running";
  to: "queued" | "done" | "failed" | "left-running";
  reason: string;
  /** Short error for the queue entry when `to` is "failed". */
  error?: string;
}
export interface RepairReport {
  /** Number of "running" entries inspected. */
  inspected: number;
  actions: RepairAction[];
}
/** How often a driving process refreshes its lock heartbeat. */
export const DRIVER_LOCK_HEARTBEAT_MS = 10_000;
/** A live pid whose heartbeat is older than this is ambiguous
 * (probably a reused pid, or a driver wedged in a blocking call). */
export const DRIVER_LOCK_AMBIGUOUS_MS = 30 * 60 * 1000;
/** A lock dir with no holder record younger than this is a holder
 * mid-write — treat as live, not stale. */
export const DRIVER_LOCK_EMPTY_GRACE_MS = 60_000;
/** How long a submit waits for the enqueue lock before refusing
 * (BRA-82). The critical section is a read + two atomic writes —
 * milliseconds — so 30s of waiting means something is deeply
 * wrong, not contention; refuse loudly rather than hang. */
export const ENQUEUE_LOCK_WAIT_MS = 30_000;
/** Poll interval while waiting for the enqueue lock (BRA-82). */
export const ENQUEUE_LOCK_POLL_MS = 5;
/** A live pid holding the enqueue lock longer than this is stale
 * (BRA-82): a normal critical section is bounded milliseconds, so
 * a 30s-old lock means the holder crashed or stopped without its
 * pid dying (SIGSTOP, wedged). Breaking it is safe — the writes
 * it guards are atomic tmp+rename — except for a stopped holder
 * that resumes afterwards, which would write a stale snapshot;
 * that needs a process stopped >30s mid-section resuming at
 * exactly the wrong moment, and is documented, not hidden. */
export const ENQUEUE_LOCK_STALE_MS = 30_000;
/** A queue-lock dir with no holder record younger than this is a
 * holder mid-write — treat as live, not stale (BRA-82). */
export const ENQUEUE_LOCK_EMPTY_GRACE_MS = 5_000;

/** In-flight notifyEvent POSTs (BRA-96): fire-and-forget fetch
 * promises, tracked so a process that exits explicitly can flush
 * them first (see flushNotifications). A process that lets its
 * event loop drain needs no flush — fetch() keeps the loop alive
 * until the POST settles. Module-level, not per-Host: a CLI
 * invocation builds its Hosts sequentially and flushes once, in
 * main()'s finally, whatever command ran. */
const pendingNotifications = new Set<Promise<void>>();

/** Await every in-flight notifyEvent POST (BRA-96). The CLI awaits
 * this before process.exit() — an explicit exit abandons pending
 * fetches, so without the flush the run-submitted event from a
 * submit would be lost and the tick agent would never wake to drive
 * the run (BRA-110 caught exactly that: the standin drives only on
 * run-submitted). Drains in a loop so a notification posted while
 * flushing is awaited too. Best-effort throughout: the per-POST
 * 2s timeout bounds the flush, and a POST that fails still
 * settles (its rejection is swallowed in notifyEvent). */
export async function flushNotifications(): Promise<void> {
  while (pendingNotifications.size > 0) {
    await Promise.allSettled([...pendingNotifications]);
  }
}

/** A per-run cost cap (backlog slice 4): token and/or trap-wall
 * ceiling for ONE run, set at submit (--max-tokens / --max-wall-ms)
 * and raisable mid-flight (agentts budget). At least one cap is
 * required; each is a positive integer. */
export interface RunCostBudget {
  /** Max tokens this run may spend: adapter-reported actuals when
   * an answer carries them, else the job/decide spec's declared
   * tokensEst. A trap with neither is unknown-cost for tokens —
   * counted in usage as neither reported nor declared, never
   * invented as zero-cost proof. */
  maxTokens?: number;
  /** Max host-measured trap dispatch wall time (ms), summed over
   * dispatched traps. Gate-hold waiting and workflow compute
   * between traps are not dispatch wall and do not count; a
   * real-mode sleep's declared ms is checked before it waits. */
  maxWallMs?: number;
}

/** A run's cost usage so far (backlog slice 4), journal-derived
 * from trap-dispatched events (fork-seed replays excluded — the
 * fork did not re-pay for history), so a fresh process over the
 * same state dir reads the same numbers (cross-shift). */
export interface RunCostUsage {
  /** Tokens spent: reported actuals + declared estimates. */
  tokens: number;
  /** Dispatched traps whose answer reported actual tokens. */
  tokensReportedTraps: number;
  /** Dispatched traps charged at their declared tokensEst. */
  tokensDeclaredTraps: number;
  /** Traps dispatched (trap-dispatched events, deduped by trapId). */
  trapsDispatched: number;
  /** Summed trap dispatch wall time (ms). */
  wallMs: number;
}

/** The park record when a run's cost cap refuses a dispatch. */
export interface CostPark {
  reason: "cost-budget-exceeded";
  /** One line naming cap, usage, and the refused trap. */
  detail: string;
  trapId: string;
  type: string;
  budget: RunCostBudget;
  usage: RunCostUsage;
  /** The refused trap's declared tokensEst, or null when it
   * declared none (unknown token cost). */
  nextTokensEst: number | null;
  parkedAt: string;
}

/** What `agentts result <runId>` returns: the run's status, and the
 * validated output JSON once it is done. */
export interface RunResult {
  runId: string;
  status: "pending" | "running" | "held" | "done" | "failed" | "cancelled";
  /** The entry function's return value, validated against the
   * extracted Output schema. Present only when done. */
  output?: unknown;
  /** Why the run failed, or why the result is unavailable. */
  error?: string;
}

/** A pending named signal (signals + queries slice): a gate trap
 * carrying `signal: "<name>"` (see GateSpec in agentts.ts) that the
 * run is suspended at. `delivered` is true once a validated signal
 * answer is queued on disk awaiting the next queue drive — the run
 * is still suspended at the trap until that drive resumes it, so a
 * duplicate signal in that window is refused, never queued behind
 * the first answer (it would answer the NEXT gate). */
export interface PendingSignal {
  name: string;
  question: string | null;
  options: string[] | null;
  trapId: string;
  delivered: boolean;
}

/** What `agentts query <runId> [name]` returns (Host.queryRun): the
 * suspended run's state, read mid-flight from the queue entry +
 * journal (the sources of truth), without driving anything. */
export interface RunQuery {
  runId: string;
  /** The namespace this run belongs to (slice 20). */
  namespace: string;
  /** Latest queue status, or journal-derived when no queue entry. */
  status: string;
  workflow: string | null;
  pendingSignal: PendingSignal | null;
  /** Traps resolved so far (trap-result + trap-error events). */
  trapsResolved: number;
  lastTrap: { trapId: string; type: string } | null;
  /** The run's cost cap, or null when none was set. */
  costBudget: RunCostBudget | null;
  /** Journal-derived usage so far (agent-visible spend). */
  usage: RunCostUsage;
  /** Present while parked held by the cost cap, else null. */
  costPark: CostPark | null;
  /** Present while parked held by a heartbeat miss (own
   * trap, or a synchronous child's), else null. */
  heartbeatPark: HeartbeatPark | null;
  /** Trap timeout taxonomy events this run journaled
   * (trap-timeout), oldest first: kind is
   * schedule-to-start | start-to-close | heartbeat, action
   * settled (catchable TrapTimeout throw delivered) or
   * parked (heartbeat miss held for inbox resume). Empty
   * when no bound ever fired. */
  trapTimeouts: {
    trapId: string;
    type: string;
    kind: TrapTimeoutKind;
    action: "settled" | "parked";
    boundMs: number;
    observedMs: number;
    detail: string;
  }[];
  /** Concurrency group (slice 8), or null when ungrouped. */
  concurrencyGroup: string | null;
  /** True when this run's enqueue cancelled older group runs. */
  cancelInProgress: boolean;
  /** Concurrency pool this run belongs to, or null. */
  pool: string | null;
  /** Why this run is queued waiting on its pool, or null. */
  poolWait: PoolWait | null;
  /** When the pool admitted this run, or null. */
  poolAdmittedAt: string | null;
  /** Webhook provenance when an external event started this
   * run, else null. */
  webhook: WebhookProvenance | null;
  /** The run's deadline, or null. */
  deadline: RunDeadline | null;
  /** Last deadline-forecast alert fired, or null. */
  deadlineAlert: DeadlineAlert | null;
  /** Current forecast vs the deadline, or null when the
   * run carries no deadline. */
  forecast: Forecast | null;
  /** Who superseded this run (slice 8), else null. */
  supersededBy: { runId: string; group: string } | null;
  /** Older runs this run superseded (slice 8), oldest first. */
  supersededRunIds: string[];
  /** Idempotency key this run was submitted under (slice 9),
   * or null when submitted without one. The fingerprint stays
   * internal — the key is the caller-visible identity. */
  idempotencyKey: string | null;
  /** Automation provenance (slice 11) when a rule started this
   * run, else null. */
  automation: AutomationProvenance | null;
  /** Asset provenance (slice 12) when an asset change/backfill
   * started this run, else null. */
  asset: AssetProvenance | null;
  /** Detached-child provenance (slice 13) when a parent workflow
   * started this run detached, else null — including the action
   * taken when the parent closed. */
  child: ChildProvenance | null;
  /** Detached children THIS run started (slice 13), oldest first,
   * with each child's live status and parent-close action. */
  children: {
    runId: string;
    workflow: string;
    parentClosePolicy: ParentClosePolicy;
    status: string;
    parentCloseAction: string | null;
  }[];
  /** Pending cooperative cancellation request (slice 13), else
   * null. */
  cancelRequested: CancelRequest | null;
  /** Schedule provenance (slice 14) when a durable timer /
   * recurring schedule started this run, else null. */
  schedule: ScheduleProvenance | null;
  /** The timer this run is currently suspended in (slice 14),
   * journal-derived: a sleep/cron trap with a recorded
   * deadline and no result yet — e.g. the driver was killed
   * mid-sleep and the run awaits its wake on the next queue
   * run. Null when no timer is pending. `overdue` is true
   * when the deadline already passed: the next drive wakes
   * it immediately, exactly once. */
  pendingTimer: {
    trapId: string;
    type: "sleep" | "cron";
    deadline: string;
    overdue: boolean;
  } | null;
  /** Streaming trap output (slice 15), journal-derived: how
   * many trap-progress events the run has emitted, the last
   * seq (the subscribe resume cursor), total dropped past the
   * per-trap cap, and the latest progress event. Live while a
   * streaming trap runs — query reads the journal file, so a
   * fresh process sees progress a blocked driver has not
   * ingested yet. */
  progress: {
    count: number;
    lastSeq: number;
    dropped: number;
    last: ProgressEvent | null;
  };
  /** Artifacts this run put/got (slice 16), journal-derived
   * from artifact-put / artifact-get events, oldest first —
   * the typed outputs this run passed by name, with version
   * + hash. Empty when the run touched no artifact. */
  artifacts: {
    op: "put" | "get";
    name: string;
    version: number;
    hash: string;
    typeName: string | null;
    trapId: string;
  }[];
  /** Saga transitions this run journaled (slice 17),
   * journal-derived from saga-* events, oldest first —
   * begin/step/hook, then on failure compensate /
   * compensated / compensation-failed in reverse
   * registration order, ending done or failed. Empty when
   * the run ran no saga. */
  sagas: {
    op: string;
    saga: string;
    step: string | null;
    detail: string | null;
    trapId: string;
  }[];
  /** Environment touches this run journaled (slice 18),
   * journal-derived from environment-* events, oldest
   * first — gate-held/approved/denied/use with secret NAMES
   * only (values are never journaled). Empty when the run
   * named no environment. */
  environments: {
    op: string;
    environment: string;
    secrets: string[];
    trapId: string;
  }[];
  /** Search attributes (slice 19): the run's current typed
   * key-values — queue entry merged with journal upserts
   * for a run with no queue entry (sync child). Empty when
   * none were set. `agentts search --attr k=v` finds runs
   * by these. */
  searchAttributes: SearchAttributes;
  /** Version markers (slice 19), journal-derived from
   * version-marker events, oldest first — each patch
   * decision this run recorded, with the branch taken
   * ("new" fresh/CAN successor, "old" pre-patch lineage,
   * "recorded" inherited marker, "deprecated"). Empty when
   * the run took no patch decision. */
  versions: {
    changeId: string;
    version: number;
    branch: string;
    deprecated: boolean;
    trapId: string;
  }[];
  /** Continue-as-new link (slice 19): the successor this
   * run continued into, journal-derived, else null. */
  continuedAsNew: { successorRunId: string; generation: number; carriedStateKeys: string[] } | null;
  /** Continue-as-new provenance (slice 19) when this run
   * is a successor, else null. */
  continuedFrom: ContinuedFromProvenance | null;
  /** Durability mode (next-slices 2026-12-23 slice 6): the
   * mode named at submit (sync default when none was), the
   * plain-words tradeoff, and how many journal events THIS
   * process still holds unflushed for the run tree (the
   * observable async flush boundary; 0 in a fresh process
   * and always 0 for sync). `recoveries` counts
   * durability-recovery events in the journal — async
   * tail-loss restarts, named. */
  durability: {
    mode: DurabilityMode;
    detail: string;
    bufferedEvents: number;
    recoveries: number;
  };
  /** Workflow-ref provenance (next-slices 2026-12-23 slice
   * 7) when this run was submitted by pinned ref, else
   * null. */
  workflowRef: WorkflowRefProvenance | null;
  /** Run state (next-slices slice 5): the workflow's
   * published working document, journal-derived from the
   * last state-set/state-edited event. Empty when the
   * workflow never set state. While the run is held,
   * `agentts state edit <runId> '<patch>'` edits it. */
  runState: RunState;
  /** Bound snapshot locals: the workflow called
   * bindRunState(), so a held-state edit refreshes its bound
   * locals object in place on resume (journal-derived from
   * the boundLocals state-set). False when never bound. */
  boundLocals: boolean;
  /** Held-state edits (next-slices slice 5), journal-derived
   * from state-edited events, oldest first — who edited,
   * which keys changed (values live in the journal diff),
   * and when. Empty when never edited. */
  stateEdits: {
    editedBy: string | null;
    keys: string[];
    wallTs: string | null;
  }[];
  /** Cross-thread store touches (next-slices slice 6),
   * journal-derived from store-put / store-delete events,
   * oldest first — key + revision + tags, never values.
   * Empty when the run put/deleted no memory. */
  store: {
    op: "put" | "delete";
    key: string;
    revision: number;
    tags: string[];
    trapId: string;
  }[];
  /** Dynamic fanouts this run journaled (next-slices slice
   * 7), journal-derived from fanout-* events, oldest first —
   * begin (count + partial-failure policy + branch ids),
   * branch-ok / branch-failed per branch, done (succeeded /
   * failed counts) or failed (fail-fast). Empty when the run
   * fanned out nothing. */
  fanouts: {
    op: string;
    fanout: string;
    count: number | null;
    policy: string | null;
    /** Wave width bound on the begin event (null = unbounded
     * wave / not a begin event). */
    maxParallel: number | null;
    branchIds: string[] | null;
    branchId: string | null;
    index: number | null;
    succeeded: number | null;
    failed: number | null;
    detail: string | null;
    trapId: string;
  }[];
}

/** What `agentts state edit <runId> '<patch>'` returns
 * (Host.editRunState, next-slices slice 5): the journaled
 * diff and the full state document after the edit. The run
 * stays held — resume it through its normal verb
 * (deliver-gate / inbox resume / budget raise) and the
 * workflow's next getRunState() — and its bound snapshot
 * locals, when bound — observes `state`. */
export interface StateEditResult {
  runId: string;
  status: "held";
  diff: RunStateDiff;
  state: RunState;
  /** The run bound snapshot locals (bindRunState): the edit
   * refreshes the bound locals object in place on resume,
   * no getRunState() re-read needed. */
  boundLocals: boolean;
  detail: string;
}

/** What `agentts state <runId>` returns (Host.runStateInfo):
 * the current document, whether an edit is allowed right
 * now (held only), and the edit history. */
export interface RunStateInfo {
  runId: string;
  namespace: string;
  status: string;
  editable: boolean;
  state: RunState;
  /** The workflow bound snapshot locals (bindRunState): an
   * edit refreshes the bound locals in place on resume. */
  boundLocals: boolean;
  edits: { editedBy: string | null; keys: string[]; wallTs: string | null }[];
}

/** One schedule check outcome (slice 14): what happened to
 * one schedule (or one due slot), named in `detail` — a
 * firing started, a slot already started, not yet due,
 * disabled/completed, or failed with the reason and what
 * retries. */
export interface ScheduleOutcome {
  schedule: string;
  kind: "fired" | "skipped" | "not-due" | "disabled" | "completed" | "failed";
  runId?: string;
  status?: string;
  scheduledFor?: string;
  missed?: boolean;
  detail: string;
}

/** One asset check/backfill outcome (slice 12): what happened
 * to one asset (or one interval), named in `detail` — a change
 * started, an interval backfilled/skipped, unchanged, disabled,
 * or failed with the reason and what retries. */
export interface AssetOutcome {
  asset: string;
  kind: "unchanged" | "change" | "backfill" | "skipped" | "failed" | "disabled";
  runId?: string;
  status?: string;
  hash?: string;
  intervalStart?: string;
  intervalEnd?: string;
  detail: string;
}

/** One parked decision (parked-decision inbox slice): a held run
 * waiting on a human/agent decision, with the age + context an
 * agent needs to triage it without opening the journal. Derived
 * fresh from the queue entry + journal on every read (cross-shift:
 * a fresh process over the same state dir lists the same inbox). */
export interface ParkedDecision {
  runId: string;
  /** The namespace the parked run belongs to (slice 20). */
  namespace: string;
  /** Why it is parked: an unnamed human gate, a named signal gate,
   * a cost-budget park (slice 4), a token-budget hold (BRA-169),
   * a heartbeat-miss park (trap-timeouts slice), a child
   * run's gate holding this parent (BRA-105), or a held
   * entry with no recognized decision record ("held" — listed,
   * never hidden, but resume refuses named). */
  kind: "gate" | "signal" | "cost-budget" | "token-budget" | "heartbeat-timeout" | "held-child" | "held";
  status: "held";
  workflow: string;
  taskId: string | null;
  launchedBy: string | null;
  owner: string | null;
  priority: number | null;
  enqueuedAt: string;
  /** When the run parked (gate-held journal wallTs / costPark /
   * budgetHold heldAt; enqueuedAt when no park record exists). */
  parkedAt: string;
  /** Milliseconds parked as of the inbox read (never negative). */
  ageMs: number;
  /** The decision context: gate question, or the park detail line. */
  question: string | null;
  options: string[] | null;
  signal: string | null;
  trapId: string | null;
  /** For held-child: the descendant run actually at the gate. */
  childRunId: string | null;
  detail: string;
  /** The exact verb that resumes this item. */
  resumeHint: string;
}

/** What `agentts inbox resume <runId> ...` returns. */
export interface ParkedResume {
  runId: string;
  kind: ParkedDecision["kind"];
  /** "queued" = resumed, drive with queue run; "held" = the
   * decision was applied but the run is still parked (a cost-cap
   * raise that does not yet fit). */
  status: "queued" | "held";
  detail: string;
}

/** What `agentts fork <runId> --at-trap N [--as ID]` returns
 * (Host.forkRunAtTrap): the new run, queued, with its journal seeded
 * to replay the source's traps before the boundary. */
export interface ForkRunResult {
  runId: string;
  forkedFrom: { runId: string; trapOrdinal: number };
  /** Root traps replayed from recorded answers (the boundary N). */
  replayedTraps: number;
  /** Completed pre-boundary combinator branch journals seeded. */
  seededBranches: number;
  status: "queued" | "held";
}

/** What `agentts from-chat '<instruction-json>' [--as ID]` returns
 * (Host.fromChat): the chat-born run, queued. `hash` is the
 * content address of the normalized instruction; `workflowPath` is
 * the materialized source under <stateDir>/chat-workflows/;
 * `gatedFirstRun` is true when this run suspends at the
 * chat-approve gate before any step (no approval recorded for the
 * hash yet), false when a prior approval lets it run ungated. */
export interface FromChatResult {
  runId: string;
  hash: string;
  title: string;
  steps: number;
  gatedFirstRun: boolean;
  workflowPath: string;
  manifestPath: string;
  status: "queued" | "held";
}

/** What `agentts replay <runId> [--workflow PATH] [--adapter NAME]
 * [--as ID]` returns (Host.replayRun): the replay run, queued to
 * re-execute the recorded source from trap 0 with fresh dispatches. */
export interface ReplayRunResult {
  runId: string;
  replayOf: { runId: string };
  /** The workflow the replay will execute (the override, or the
   * source's workflow path when replaying the recorded code). */
  workflowPath: string;
  /** True when a --workflow override froze to a different closure
   * hash than the source's recorded frozen copy — the new prompt /
   * code under eval. False for an identical-code replay (including
   * an override file byte-identical to the recorded closure). */
  workflowChanged: boolean;
  /** The adapter the replay's traps will dispatch through (the
   * override, or the source's adapter — the new model under eval
   * when it differs). */
  adapter: string;
  /** Traps in the source's recorded sequence (root + combinator
   * branches + child runs) the replay will be scored against. */
  recordedTraps: number;
  /** Held-state edits recorded in the source tree (root +
   * branches + child runs) that the replay will honor: each
   * edit's patch is re-applied to the replay's state document
   * just before the replay dispatches the trap the source was
   * held at when the edit landed, so the replayed workflow
   * observes the edited state exactly as the recorded one
   * did. Empty when the source was never edited. */
  stateEdits: ReplayStateEditInfo[];
  /** Union of the edited state keys, sorted — the fields a
   * human/agent changed mid-run, named up front so an eval
   * divergence is never misread as a code/model change. */
  editedKeys: string[];
  status: "queued" | "held";
}

/** One recorded held-state edit (next-slices slice 5) as
 * replay/eval sees it: where in the run tree it landed, which
 * keys it changed, who edited, and the trap ordinal the
 * replay re-applies it before (the trap the source was held
 * at when the edit was journaled; 0 for an edit journaled
 * before any trap, e.g. a budget hold or a fork seed). Values
 * stay in the journals — surfaces name keys, not payloads. */
export interface ReplayStateEditInfo {
  /** Run-tree path of the journal the edit landed in: "" for
   * the root run, else the branch/child path relative to the
   * root (e.g. "fork-0/branch-1", "trap-0/child"). */
  path: string;
  /** Edit ordinal within that journal (0-based, oldest first). */
  index: number;
  /** State keys the edit set or deleted, sorted. */
  keys: string[];
  editedBy: string | null;
  applyBeforeTrapOrdinal: number;
}

/** One trap's verdict in a replay diff (Host.replayDiff), aligned by
 * trap identity: branch path + ordinal (`trap-0` at the root,
 * `fork-0/branch-1/trap-0` in a combinator branch,
 * `trap-0/child/trap-0` in a child run). An inserted trap shifts
 * later ordinals, so the cascade after an insertion is named trap
 * by trap rather than hidden by sequence alignment. */
export interface ReplayTrapDiff {
  /** Trap identity (branch path + ordinal), stable across the two
   * runs because trap ids are deterministic ordinals. */
  key: string;
  ordinal: number;
  kind:
    | "same"
    | "type-changed"
    | "arg-changed"
    | "answer-changed"
    | "missing-in-replay"
    | "extra-in-replay"
    | "unrecorded-in-source"
    | "unresolved-in-replay";
  source: { type: string; argHash: string; answerHash: string | null } | null;
  replay: { type: string; argHash: string; answerHash: string | null } | null;
  /** One line naming the verdict with the hashes that prove it. */
  detail: string;
}

/** What `agentts replay diff <runId> <replayId>` returns
 * (Host.replayDiff): the scored comparison of a replay's trap
 * sequence, status, and output against the recorded source's.
 * Pure journal + queue derivation — no timestamps, so a fresh
 * process over the same state dir produces the identical diff
 * (cross-shift). `identical` is the eval gate: every trap same,
 * same terminal status, same output (or same failure), and the
 * same final state documents across the tree. */
export interface ReplayDiff {
  sourceRunId: string;
  replayRunId: string;
  sourceStatus: string;
  replayStatus: string;
  statusMatch: boolean;
  sourceWorkflow: string;
  replayWorkflow: string;
  workflowChanged: boolean;
  sourceAdapter: string;
  replayAdapter: string;
  identical: boolean;
  score: {
    /** Traps whose type, arg, and answer all match the recording. */
    matchedTraps: number;
    recordedTraps: number;
    replayTraps: number;
    /** matched / max(recorded, replay); 1 when both are empty. */
    trapScore: number;
    outputMatch: boolean;
  };
  /** The first non-same trap in recorded order, or null. */
  firstDivergence: { key: string; kind: ReplayTrapDiff["kind"]; detail: string } | null;
  traps: ReplayTrapDiff[];
  output: {
    kind: "same" | "changed" | "source-only" | "replay-only" | "none";
    sourceHash: string | null;
    replayHash: string | null;
    /** Hash of the failure message when that side failed. */
    sourceErrorHash: string | null;
    replayErrorHash: string | null;
  };
  /** Held-state edits recorded in the source and whether the
   * replay honored each one (re-applied its patch, journaled
   * in the replay as state-edited with a replayedStateEdit
   * marker), plus the final state documents compared across
   * the tree. An edit the replay never reached (new code
   * returned/failed before the held trap) is honored: false
   * and named — the divergence it causes is attributed to
   * the edit, never silently to the code/model under eval.
   * `identical` requires stateMatch: the final documents are
   * part of the recorded outcome. */
  stateEdits: {
    edits: Array<
      ReplayStateEditInfo & {
        honored: boolean;
        /** One line naming the verdict for this edit. */
        detail: string;
      }
    >;
    /** Union of the source's edited keys, sorted. */
    editedKeys: string[];
    /** True when every recorded edit was honored (vacuously
     * true when the source was never edited). */
    honored: boolean;
    /** Keys edited by hand on the REPLAY itself while it was
     * held (not the honored source edits), sorted — a manual
     * intervention in the eval run, named so it is never
     * mistaken for the code/model under eval. */
    replayManualEditedKeys: string[];
    /** Hash of the source tree's final state documents
     * (path -> document); null when no run in the tree ever
     * set state. */
    sourceStateHash: string | null;
    replayStateHash: string | null;
    stateMatch: boolean;
  };
  /** One-line verdict naming the score and the first divergence. */
  summary: string;
}

/** A delivery record (BRA-65): the outbox entry the tick agent
 * writes when a run reaches a terminal state. The delivery path is
 * the outbox — results used to sit in a file until someone ran
 * `result <runId>`; now the tick agent fetches the result and
 * records it here, and the coordinator (Meroki) reads the outbox.
 * A failed run's delivery carries needsAttention: true — that IS
 * the escalation for a terminal failure. */
export interface DeliveryRecord {
  runId: string;
  /** The delivered run's namespace (slice 20); absent =
   * default (records written before slice 20). */
  namespace?: string;
  workflowPath: string;
  status: "done" | "failed";
  /** The validated output JSON (done runs only). */
  output?: unknown;
  /** Why the run failed (failed runs only). */
  error?: string;
  /** A failed delivery needs the coordinator's eyes. */
  needsAttention: boolean;
  deliveredAt: string;
  /** Who delivered it ("tick-agent" in production). */
  deliveredBy: string;
}

/** An escalation record (BRA-65): something stuck that needs the
 * coordinator's judgment — a held gate (a human must answer), a
 * queue entry stranded at "running" (a driver died mid-drive; the
 * tick agent reports it, never flips it — BRA-62 G2). The tick
 * agent writes these; the watchdog surfaces them. */
export interface EscalationRecord {
  kind: "gate-held" | "stuck-running" | "other";
  runId?: string;
  /** The escalating namespace (slice 20); absent = default. */
  namespace?: string;
  reason: string;
  detail?: unknown;
  at: string;
  escalatedBy: string;
}

/** A precise JSON-boundary issue: path + what it was + what to do.
 * The plugin's journal + repair feedback carry this shape; it is
 * built from the module's JsonBoundaryError (one issue per failure —
 * toJsonValue throws on the FIRST bad value, fail-fast). */
export interface JsonIssue {
  path: string;
  what: string;
  fix: string;
}

export function formatIssues(issues: JsonIssue[]): string {
  return issues.map((i) => `${i.path}: ${i.what} — ${i.fix}`).join("; ");
}

/** Adapt the module's single-issue boundary error to the plugin's
 * JsonIssue shape. The error message already carries path + detail +
 * fix; `what` is the machine-readable kind, `fix` the full message. */
export function boundaryIssue(e: JsonBoundaryError): JsonIssue {
  return { path: e.path, what: e.kind, fix: e.message };
}

export interface RepairContext {
  type: string;
  arg: any;
  trapId: string;
  runId: string;
  trapSite: string;
  attempt: number;
  /** Which boundary stage failed: the JSON-clean check or schema validation. */
  phase: "json-clean" | "output";
  /** Precise issues from the failed stage. */
  issues: (JsonIssue | SchemaIssue)[];
  /** The answer that failed, for the repair to fix. */
  previousAnswer: unknown;
}

export type RepairHandler = (ctx: RepairContext) => TrapAnswer | undefined;
export type CannedFn = (
  type: string,
  arg: any,
  ctx: TrapContext,
) => TrapAnswer | undefined;

export interface HostConfig {
  /** C host binary. Defaults to the core's built binary (resolved from
   *  the plugin location, working dir or staged, or $DURABLETS_HOST). */
  hostPath?: string;
  /** State dir: slices/ (transient .snap/.out/.log), blobs/ (disk blob
   *  store), journals/ (JSONL, source of truth), runs/ (persisted run
   *  entries), cache/ (schema cache), queue.json. Defaults to a fresh
   *  mkdtemp dir. */
  stateDir?: string;
  /** Back-compat alias for stateDir (the mock plugin's workdir). */
  workdir?: string;
  /** Per-run clock start (ISO string or epoch ms). Default 2027-01-01
   *  (virtual mode). Real mode starts from wall time instead. */
  initialTime?: string | number;
  /** "virtual": sleep/cron jump the per-run clock instantly (tests);
   *  "real": sleep/cron actually wait (production). Default "virtual". */
  clock?: "virtual" | "real";
  /** The environment adapter. Default: MockAdapter (gates auto). */
  adapter?: Adapter;
  /** Workers-config (BRA-56 / BRA-111): { spec: absolute worker
   * script path }. Applied to the Host's own adapter when it
   * supports registerWorker, and to every fresh DirectAdapter the
   * Host loads for a queued entry (adapterForEntry) — so a run
   * submitted with --adapter direct + a workers-config is driven
   * with those workers no matter which process drives it (CLI
   * `queue run` or the worker server's driver). Without this, the
   * server driver built a plain DirectAdapter per request and a
   * briefing run failed loudly at its first job with "no worker
   * registered". Paths must already be absolute (loadWorkersConfig
   * resolves them); scripts must exist. Default: none. */
  workersConfig?: Record<string, string>;
  /** "auto" answers gates at once; "hold" keeps a gate open until an
   *  answer is delivered. Only used when no adapter is given (builds
   *  the default MockAdapter). Default "auto". */
  gates?: "auto" | "hold";
  /** Repair re-answers attempted after a boundary failure before the
   *  host throws. Default 3. */
  maxRepairAttempts?: number;
  /** Max in-engine decide calls per second (BRA-49 quota, opt-in:
   * default 0 = unlimited). When set, a decide trap waits (bounded:
   * the window is 1s, so the wait is at most ~1s) for its slot
   * instead of executing immediately. Token budgets do not apply
   * here — decideLocal consumes no tokens; they are enforced at
   * pool dispatch from declared tokensEst (see quotas.ts). */
  maxDecisionsPerSec?: number;
  /** In-process event sink (BRA-116): when set, notifyEvent calls
   * this instead of POSTing to the worker server over HTTP. The
   * worker server passes its own emitEvent here for its driver
   * Hosts — a Host driving inside the server process delivers the
   * event in-process, with no network round-trip and no dependence
   * on the listener being up. (Before BRA-96 the HTTP path was a
   * blocking curl spawn that could deadlock the server's own event
   * loop; the fetch is async now, but the sink stays as the
   * zero-cost path.) Hosts outside the server (the CLI) leave this
   * unset and notify over HTTP as before. Best-effort either way:
   * a throwing sink is swallowed, like a failed POST. */
  onEvent?: (
    type: SystemEventType,
    detail: { runId?: string; jobId?: string; trapId?: string; detail?: unknown; namespace?: string },
  ) => void;
  /** The namespace this Host operates in (backlog slice 20):
   * the per-project isolation boundary. Runs submitted
   * through this Host land in it; runs, artifacts,
   * environments, rules, schedules, and assets outside it
   * are invisible and untouchable through it (a
   * cross-namespace runId answers like an unknown runId).
   * Default: "default", which always exists and holds all
   * pre-slice-20 work. Any other namespace must already be
   * registered (`agentts namespace add <name>`) — an
   * unregistered name refuses named at construction, so a
   * typo cannot silently open a fresh silo. */
  namespace?: string;
  /** The namespace's auth token (namespace-auth slice),
   * required at construction when the namespace was
   * registered with one — missing/wrong refuses named
   * NamespaceAuthRefusal before any state is read for the
   * caller. A namespace without a token ignores it
   * (back-compat). Held in memory only: presented to the
   * worker server as a header on notify/enqueue paths,
   * masked out of journals, never persisted. */
  namespaceToken?: string;
  /** Shared workflow registry dir (next-slices 2026-12-23
   * slice 7): where published name@version refs live, so
   * another repo/state dir resolves the same refs.
   * Default: $AGENTTS_WORKFLOW_REGISTRY_DIR, else
   * <stateDir>/workflow-refs. A run submitted with an
   * explicit registry records it on its queue entry, and
   * ref: children resolve against the recorded dir. */
  workflowRegistryDir?: string;
}

export const prefixFor = (runId: string): string => runId.replace(/\//g, "_");

/**
 * One concurrently driven fork branch, handed to a branch-worker
 * process (src/branch-worker.ts) as a spec JSON file. Carries
 * everything the worker needs to build the same Host the parent
 * drives with (stateDir, namespace, adapter by name, clock,
 * workers-config, registry dir, C host binary) plus the branch
 * identity startBranch needs. Written under slices/ by
 * doAllJoin's concurrent collect driver; the worker answers by
 * writing { rc } | { error } to resultPath as its last act.
 */
export interface BranchWorkerSpec {
  stateDir: string;
  namespace: string;
  adapterName: string;
  clock: "virtual" | "real";
  initialTimeMs: number;
  workersConfig: Record<string, string>;
  maxRepairAttempts: number;
  maxDecisionsPerSec: number;
  workflowRegistryDir?: string;
  hostPath: string;
  child: string;
  index: number;
  snap: string;
  env: Record<string, string>;
  forkId: string;
  parentRunId: string;
  resultPath: string;
}

/** Hard cap on branch-worker processes one fork drives at once
 * (fanout-parallel slice). The fork width (fanout/matrix
 * maxParallel wave) is the concurrency the author asked for;
 * this cap is the host's resource bound on top of it — a
 * 256-branch wave must not spawn 256 host processes. Branches
 * beyond the cap start as earlier ones complete, still inside
 * the same fork/join. $AGENTTS_BRANCH_WORKERS overrides
 * (integer 1..64; 1 forces the sequential in-process driver). */
const MAX_BRANCH_WORKERS = 8;
/** Nested concurrent forks: a branch worker may itself drive a
 * collect fork concurrently one level down; deeper forks drive
 * sequentially in-process, so worker processes cannot multiply
 * without bound (cap^depth). Depth travels in the worker env. */
const MAX_BRANCH_WORKER_DEPTH = 1;
const shaBuf = (b: Buffer): string => crypto.createHash("sha256").update(b).digest("hex");

/** Stable JSON for hashing: object keys sorted recursively, so two
 * structurally equal trap args hash equal regardless of key order
 * (the journaled arg and the replayed arg are parsed from different
 * serializations). Arrays keep order; primitives as JSON. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`)
    .join(",")}}`;
}

/** Fork divergence guard hash: sha256 of the stable-stringified trap
 * arg, 16 hex chars — enough to name a mismatch, short enough to
 * read in a journal. Recorded in the fork-seed expect list at fork
 * time; re-checked against the replayed trap's arg before the
 * recorded answer is delivered (driveStepOnce). */
export function trapArgHash(arg: unknown): string {
  return crypto.createHash("sha256").update(stableStringify(arg)).digest("hex").slice(0, 16);
}
const shaFile = (p: string): string => shaBuf(fs.readFileSync(p));

/** BRA-171: a trap-result JSON string is delivered to the C host as
 * argv[3] of the `resume` spawn, and Linux caps any single argv
 * string at 128KB (MAX_ARG_STRLEN = 131072 bytes). Results at or
 * above this many bytes go through a scratch file instead (marker
 * `agentts-file:<path>`, read by the C host) — 64KB is half the cap,
 * leaving margin for the `throw:` prefix and argv overhead, and far
 * above any result a normal trap returns. Measured in bytes, not
 * characters: multi-byte UTF-8 counts against the cap. */
export const RESULT_ARG_INLINE_MAX_BYTES = 64 * 1024;
/** Marker prefix for a file-backed trap result (BRA-171). It starts
 * with `a`, which no JSON document starts with — the marker can
 * never collide with an inline result. */
export const RESULT_ARG_FILE_PREFIX = "agentts-file:";
/** BRA-214: the bound on a file-backed trap result. Results at or
 * above RESULT_ARG_INLINE_MAX_BYTES travel through a scratch file
 * (BRA-171) instead of argv — the file path is the mechanism that
 * lets a large result through, and it has no argv limit. But the C
 * host reads the whole file into memory (read_text_file), so an
 * unbounded result is a memory hazard: above this many bytes the
 * host refuses loudly, naming the limit, before the file is written
 * or the resume is spawned. 16MB is 100x the largest known
 * legitimate result (the real-tree copy manifest, ~162KB) and the
 * same bound the spawn-stdout capture already uses
 * (SPAWN_STDOUT_MAX_BYTES) — far above any result a trap should
 * carry (bulk data goes through files, per the BRA-159 transport
 * pattern) and far below any memory hazard. */
export const RESULT_FILE_MAX_BYTES = 16 * 1024 * 1024;

/** Driver-template version (BRA-94): bump when the driver template
 * in driverFor changes — the bundle cache key includes it, so a
 * template change misses instead of reusing a bundle built from
 * the old template. */
const DRIVER_TEMPLATE_VERSION = 1;

/** BRA-90: checkpoint manifest (bra90-chain-v1) for the hash-linked
 * snapshot chain. `keyframeHash` names the keyframe file under
 * blobs/keyframes/; `deltaHash` names the delta bytes (null at a
 * base/keyframe checkpoint). */
interface CheckpointManifest {
  format: "bra90-chain-v1";
  kind: "base" | "keyframe" | "delta";
  keyframeHash: string;
  deltaHash: string | null;
  prevCheckpointHash: string | null;
  ordinal: number;
  sinceKeyframe: number;
  baseSize: number;
  lastDelta: number | null;
  trigger: "initial" | "interval" | "ratio" | "full-only" | null;
}

/** Candidate DurableTS package dirs (same layouts as
 * resolveHostPath's binary candidates): the staged repo and the
 * working-dir layout. The first one holding src/durablets.c wins.
 *
 * $AGENTTS_DURABLETS_DIR comes first when set: run.sh exports it
 * (BRA-103) as the package dir the C host binary was built from.
 * The host cannot find the package by relative resolution when it
 * runs from run.sh's scratch copy ($SCRATCH/host-src holds
 * apps/agentts only, not packages/), and run.sh is the only party
 * that knows which durablets.c the binary was built from — so the
 * export, not a guess, is what keeps the recorded hash the hash of
 * the actual source. In place it is the same dir the relative
 * candidates resolve to, so the export is harmless there. */
function durabletsPackageDirs(): string[] {
  const here = path.dirname(new URL(import.meta.url).pathname);
  return [
    ...(process.env.AGENTTS_DURABLETS_DIR ? [process.env.AGENTTS_DURABLETS_DIR] : []),
    path.resolve(here, "..", "..", "..", "packages", "durablets"),
    path.resolve(here, "..", "..", "agentts-repo", "packages", "durablets"),
  ];
}

/** The dquickts pin the vendored engine was built from, read from
 * the vendored tree's VENDORED_FROM stamp (the documented source of
 * truth — re-vendor.sh writes it on every re-vendor). "unknown"
 * when the stamp is missing or unparseable: the version still
 * distinguishes durablets.c changes, but a dquickts-only change
 * would not be caught. */
/** The dquickts upstream pin (first 12 hex of the commit) from the
 * VENDORED_FROM stamp of the tree the engine was built against.
 * Which tree that is: $DQUICKTS when set (re-vendor.sh / run.sh set
 * it while proving a candidate tree — without this, a candidate
 * whose only change is in dquickts would record the DEFAULT tree's
 * pin, and the version check would not distinguish the two builds),
 * else the vendored tree in the durablets package (the Makefile
 * default, packages/durablets/vendor/dquickts), else the legacy
 * VM-local minimal tree. The stamp carries the ABBREVIATED
 * commit (7 hex, "96a9a79"), not the full 40 — accept 7..40. */
function readDquicktsPin(): string {
  const candidates = [
    ...(process.env.DQUICKTS ? [path.join(process.env.DQUICKTS, "VENDORED_FROM")] : []),
    // The Makefile default: the vendored tree inside the package.
    ...durabletsPackageDirs().map((d) => path.join(d, "vendor", "dquickts", "VENDORED_FROM")),
    // Legacy VM-local minimal tree (Brandon's working copy).
    path.join(os.homedir(), "workspace", "dquickts-build-minimal", "VENDORED_FROM"),
  ];
  for (const stampPath of candidates) {
    try {
      const stamp = fs.readFileSync(stampPath, "utf8");
      const m = stamp.match(/Pinned commit:\s*([0-9a-f]{7,40})/);
      if (m) return m[1].slice(0, 12);
    } catch {
      /* stamp missing or unreadable — try the next candidate */
    }
  }
  return "unknown";
}

/** Content hash (first 16 hex) of the DurableTS C host source.
 * "unknown" when the package dir cannot be found (a broken install
 * — the binary could not have been built from this tree anyway). */
function hashDurabletsC(): string {
  for (const dir of durabletsPackageDirs()) {
    const p = path.join(dir, "src", "durablets.c");
    if (fs.existsSync(p)) return shaFile(p).slice(0, 16);
  }
  return "unknown";
}

/** BRA-214: the hash of the C host's own sources, in the Makefile's
 * fixed order (durablets.c then durablets.h) — the same recipe the
 * Makefile bakes into the binary as ENGINE_SOURCE_HASH, so this is
 * what a binary built from this source reports via `durablets
 * version`. Full hex (unlike hashDurabletsC's first-16, which feeds
 * the engine version). "unknown" when either source is missing: a
 * binary built without the Makefile flag reports "unknown" too, so
 * a missing source is a mismatch, never a pass. */
function engineSourceHash(): string {
  for (const dir of durabletsPackageDirs()) {
    const c = path.join(dir, "src", "durablets.c");
    const h = path.join(dir, "src", "durablets.h");
    if (fs.existsSync(c) && fs.existsSync(h)) {
      return shaBuf(Buffer.concat([fs.readFileSync(c), fs.readFileSync(h)]));
    }
  }
  return "unknown";
}

// ------------------------------------------- snapshot format identity (BRA-132)
//
// BRA-71 gated resume on the FULL engine version
// (`dquickts-<pin>+durablets-<hash>`) — any durablets.c change, even a
// logic-only bug fix that leaves the snapshot format untouched, refused
// every parked run. BRA-132 narrows the gate to the snapshot FORMAT
// identity: the inputs to the build signature in quickjs-snapshot.c
// snap_natives_init, plus the dquickts pin, plus the host native names.
// A resume is refused only when the format identity differs — i.e. when
// the snapshot genuinely could not load, or could load but would bind
// different host natives. The full engine version is still recorded on
// every run for provenance; it is no longer the gate.
//
// The identity has three parts, in order:
//   1. The build signature (u32) — FNV-1a over CONFIG_VERSION, the
//      snapshot format version (11), BC_VERSION, the atom/class counts,
//      sizeof(JSValue), JS_LIMB_BITS, the builtin native lists (name +
//      def_type/magic), the data/control natives, and the host's
//      native_count + func_list_count + func lists. It covers NAMES and
//      SHAPES of natives, never C implementation bodies — so a logic-only
//      durablets.c change leaves it unchanged. It is READ from the
//      snapshot blob's own header (the writer stores it there), never
//      reimplemented in TS: reimplementing it would mean parsing the
//      builtin tables, the atom enum, and conditional #defines
//      (JS_LIMB_BITS is 64 vs 32 by target) plus a compiler-determined
//      sizeof(JSValue) — fragile, drift-prone duplication of the C.
//   2. The dquickts pin — included even though the signature covers
//      names/shapes, not implementations: the upstream tree is the unit
//      of implementation change, and a pin bump is a deliberate engine
//      upgrade. A pin change always refuses, even if the signature
//      happens to be identical.
//   3. The host native names, ordered — NOT in the signature.
//      snap_natives_push (quickjs-snapshot.c:442) hashes nothing; it
//      only appends the pointer to the registry table, and only
//      host->native_count is hashed. ADDING a native moves the count
//      (caught by the signature); RENAMING one does not (names live
//      only in durablets_register's JS_SetPropertyStr calls, which are
//      not signature inputs). A rename would load fine at layer 2
//      (indices are positional) while the resumed workflow's global
//      lookups failed or resolved to the wrong function — so the names
//      are carried explicitly, parsed from durablets.c's registry
//      (three-way count agreement: registered names, the
//      durablets_natives[] array, and the .native_count literal).
//      Caveat, accepted by the BRA-132 decision: durablets.c LOGIC is
//      not in the identity — resume under a native-behavior fix means
//      the run continues under the fixed behavior. The native set is
//      six functions, changed rarely and always under review.
//
// Identity string: `snapfmt-<sig8hex>:<pin>:<name1,name2,...>`.
// Legacy signature-only form (pre-BRA-132 runs, names never recorded):
// `snapfmt-<sig8hex>`. Synthetic form under the override hook:
// `override:<override-string>` (see currentFormatIdentity).
//
// Blob header layout (quickjs-snapshot.c snap_write_header): magic
// `QJSSNAP\n` (8B) + LEB128 format version + u8 kind + u64 base id +
// u32 build signature, host byte order (LE here). Delta blobs carry
// the same header. Require magic + version 11, else throw loudly.

/** Snapshot blob magic, 8 bytes including the trailing newline. */
export const SNAPSHOT_MAGIC = "QJSSNAP\n";
/** Snapshot format version the reader accepts (quickjs-snapshot.c:60). */
export const SNAPSHOT_FORMAT_VERSION = 11;

/** Read the build signature (u32) from a snapshot blob's header.
 * Returns null when the file does not exist — the caller decides
 * what that means (legacy runs have no blob to protect). Throws
 * loudly on a truncated file, a bad magic, or an unsupported format
 * version: a present-but-unreadable blob is a real problem, never a
 * reason to proceed silently. */
export function readSnapshotBuildSignature(blobPath: string): number | null {
  if (!fs.existsSync(blobPath)) return null;
  const buf = fs.readFileSync(blobPath);
  // Minimum header: 8 magic + 1 version + 1 kind + 8 base id + 4 signature.
  if (buf.length < 22) {
    throw new Error(
      `snapshot blob ${blobPath} is too short to hold a snapshot header (${buf.length} bytes) — refusing to resume from a corrupt blob`,
    );
  }
  if (buf.subarray(0, 8).toString("latin1") !== SNAPSHOT_MAGIC) {
    throw new Error(
      `snapshot blob ${blobPath} has a bad magic — refusing to resume from a corrupt blob (expected ${JSON.stringify(SNAPSHOT_MAGIC)})`,
    );
  }
  // LEB128 unsigned version, right after the magic.
  let version = 0;
  let shift = 0;
  let off = 8;
  for (;;) {
    if (off >= buf.length) {
      throw new Error(`snapshot blob ${blobPath} has a truncated version field — refusing to resume from a corrupt blob`);
    }
    const b = buf[off++];
    version |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
    if (shift > 28) {
      throw new Error(`snapshot blob ${blobPath} has an unparsable version field — refusing to resume from a corrupt blob`);
    }
  }
  if (version !== SNAPSHOT_FORMAT_VERSION) {
    throw new Error(
      `snapshot blob ${blobPath} has snapshot format version ${version}, expected ${SNAPSHOT_FORMAT_VERSION} — refusing to resume from a snapshot written by another engine format`,
    );
  }
  // u8 kind + u64 base id, then the u32 build signature (LE).
  const sigOff = off + 1 + 8;
  if (buf.length < sigOff + 4) {
    throw new Error(`snapshot blob ${blobPath} is too short to hold a build signature — refusing to resume from a corrupt blob`);
  }
  return buf.readUInt32LE(sigOff);
}

/** Parse the ordered host native names from durablets.c source: the
 * JS_SetPropertyStr names inside durablets_register, in registration
 * order. Cross-checks three counts and throws loudly on any shape
 * mismatch — registered names vs the durablets_natives[] array vs
 * the .native_count literal — so an edit that changes one without
 * the others can never silently produce a wrong identity. */
export function parseHostNativeNames(durabletsCSource: string): string[] {
  const regMatch = /void\s+durablets_register\s*\(\s*JSContext\s*\*\s*ctx\s*\)\s*\{/.exec(durabletsCSource);
  if (!regMatch) {
    throw new Error(
      "cannot parse host native names: durablets_register not found in durablets.c — the registry shape changed; update parseHostNativeNames before resuming runs under this engine",
    );
  }
  // Brace-match the function body from its opening brace.
  let depth = 0;
  let i = regMatch.index + regMatch[0].length - 1; // at the '{'
  const bodyStart = i + 1;
  let bodyEnd = -1;
  for (; i < durabletsCSource.length; i++) {
    const ch = durabletsCSource[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        bodyEnd = i;
        break;
      }
    }
  }
  if (bodyEnd < 0) {
    throw new Error(
      "cannot parse host native names: durablets_register body is unterminated in durablets.c — refusing to build a format identity from a corrupt source",
    );
  }
  const body = durabletsCSource.slice(bodyStart, bodyEnd);
  const names: string[] = [];
  const nameRe = /JS_SetPropertyStr\s*\(\s*ctx\s*,\s*global\s*,\s*"([^"]+)"\s*,/g;
  for (const m of body.matchAll(nameRe)) names.push(m[1]);
  if (names.length === 0) {
    throw new Error(
      "cannot parse host native names: no JS_SetPropertyStr registrations found in durablets_register — refusing to build a format identity from an empty registry",
    );
  }
  const arrayCount = (durabletsCSource.match(/\(const void \*\)js_[A-Za-z0-9_]+\s*,/g) ?? []).length;
  const countMatch = /\.native_count\s*=\s*(\d+)/.exec(durabletsCSource);
  if (!countMatch) {
    throw new Error(
      "cannot parse host native names: .native_count literal not found in durablets.c — the host struct shape changed; update parseHostNativeNames before resuming runs under this engine",
    );
  }
  const declaredCount = Number(countMatch[1]);
  if (names.length !== arrayCount || names.length !== declaredCount) {
    throw new Error(
      `host native counts disagree in durablets.c: ${names.length} registered names, ${arrayCount} durablets_natives[] entries, .native_count = ${declaredCount} — refusing to build a format identity until the registry is consistent`,
    );
  }
  return names;
}

/** Build a format identity string from its parts. */
export function formatIdentityFor(signature: number, pin: string, natives: string[]): string {
  return `snapfmt-${(signature >>> 0).toString(16).padStart(8, "0")}:${pin}:${natives.join(",")}`;
}

/** Split a format identity into its parts. Returns null on a shape
 * mismatch (not a snapfmt identity at all). The legacy signature-only
 * form has pin/natives null. */
export function splitFormatIdentity(identity: string): { signature: string; pin: string | null; natives: string[] | null } | null {
  const m = /^snapfmt-([0-9a-f]{8})(?::([^:]*):(.*))?$/.exec(identity);
  if (!m) return null;
  return { signature: m[1], pin: m[2] ?? null, natives: m[3] === undefined ? null : m[3] === "" ? [] : m[3].split(",") };
}

interface RunEntry {
  runId: string;
  status: "running" | "suspended" | "done" | "failed";
  snap: string;
  out: string;
  log: string;
  env: Record<string, string>;
  rc: number | null;
  kind: "trap" | "combinator" | "done" | "error" | null;
  ordinal: number | null;
  fork: any | null;
  parentForkId: string | null;
  branch: number | null;
  /** Parentage for a run/call child run (BRA-105): the parent run
   * and the run trap that started this child. Null for top-level
   * runs and fork branches (which use parentForkId/branch). The
   * child runId itself is derived from the trap (`<trapId>/child`),
   * so these fields are the readable record, not the identity. */
  parentRunId?: string;
  parentTrapId?: string;
  /** Launching session (BRA-211): the session that submitted this
   * run, copied from the queue entry when the run starts (see
   * startRunFrom); run/call children inherit it from the parent
   * (see startChildRun). Absent for runs submitted before BRA-211. */
  launchedBy?: string;
  /** Owning session (BRA-211, addendum): the session that executes
   * and drives this run, copied from the queue entry when the run
   * starts; run/call children and fork branches inherit it from the
   * parent. Recorded as given, never validated. Absent = no owner. */
  owner?: string;
  /** Owning namespace (slice 20), copied from the queue entry
   * at start; sync children and fork branches inherit the
   * parent's. Absent = default. A Host in another namespace
   * does not load this entry into its registry. */
  namespace?: string;
  /** Original workflow path (not the bundle): re-extraction on resume
   * reads the same source, so the cache hits and the gate never
   * re-runs for a resumed run. For runs started after BRA-71 this is
   * the FROZEN entry path (stateDir/frozen/<hash>/...) — the
   * execution path — while the queue entry keeps the live author
   * path for display. For legacy runs it is the original live path. */
  workflowPath?: string;
  /** Frozen workflow copy (BRA-71, BRA-62 G9) — see QueueEntry:
   * the closure hash and frozen entry path recorded at submit, so a
   * fresh process resuming this run finds the frozen copy without
   * the queue. Absent for legacy runs. */
  frozenHash?: string;
  frozenPath?: string;
  /** Engine build that wrote this run's snapshot (BRA-71, BRA-62
   * G10) — see QueueEntry. Recorded for provenance; since BRA-132
   * the resume gate compares formatIdentity, not this string.
   * Absent for legacy runs. */
  engineVersion?: string;
  /** Snapshot format identity (BRA-132) — see QueueEntry. Stamped
   * by storeBlob after each suspension. Absent for runs last
   * suspended before BRA-132. */
  formatIdentity?: string;
  /** Trap-code pin (BRA-89) — see QueueEntry. Absent for runs
   * started before BRA-89 (legacy: no pin was recorded, so there
   * is nothing to compare — they proceed unchecked). */
  trapPin?: TrapPin;
}

function resolveHostPath(): string {
  // BRA-67: an explicitly set $DURABLETS_HOST that no longer exists
  // (e.g. a VM replacement wiped the build it pointed at) is a loud
  // error, not a silent fallback to a different binary — falling back
  // would run a stale build the operator did not choose, and the G10
  // version check only catches it at resume time, if at all. Unset
  // $DURABLETS_HOST still falls through to the repo candidates.
  if (process.env.DURABLETS_HOST) {
    if (fs.existsSync(process.env.DURABLETS_HOST)) return process.env.DURABLETS_HOST;
    throw new Error(
      `C host binary not found at $DURABLETS_HOST=${process.env.DURABLETS_HOST} (the path is set but the file is gone — rebuild it with make -C <core> durablets, or unset $DURABLETS_HOST to fall back to the repo candidates)`,
    );
  }
  const here = path.dirname(new URL(import.meta.url).pathname);
  const candidates = [
    // The Makefile's default OUT_DIR is ./out/ — the built binary.
    path.resolve(here, "..", "..", "agentts-repo", "packages", "durablets", "out", "durablets"),
    path.resolve(here, "..", "..", "..", "packages", "durablets", "out", "durablets"),
    // Working dir: <workspace>/agentts-host/src → <workspace>/agentts-repo/...
    path.resolve(here, "..", "..", "agentts-repo", "packages", "durablets", "durablets"),
    // Staged: <repo>/apps/agentts/src → <repo>/packages/...
    path.resolve(here, "..", "..", "..", "packages", "durablets", "durablets"),
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error(
    `C host binary not found (tried ${candidates.join(", ")}); build it with make -C <core> durablets or set $DURABLETS_HOST`,
  );
}

/** The adapter a run executes under when neither the submit nor the
 * driver named one (BRA-116): direct on the production state dir
 * (~/workspace/agentts-state), mock elsewhere. ONE rule, two callers
 * — the CLI's makeHost (src/cli.ts) and the worker server's driver
 * endpoints (src/worker-server.ts) — so the server drive and the
 * operator drive never disagree about what a run executes under.
 * enqueue records the submitting Host's adapter on the entry (which
 * is how the rule reaches the run); the driving Host's own adapter
 * is the fallback for legacy entries that carry none, so the two
 * callers must still apply the same rule. */
export function defaultAdapterName(stateDir: string): "mock" | "direct" {
  return path.resolve(stateDir) ===
    path.resolve(path.join(os.homedir(), "workspace", "agentts-state"))
    ? "direct"
    : "mock";
}

/** Build a Host the way the CLI's `queue run` (no flags) does: the
 * default adapter for the state dir, virtual clock, auto gates, and
 * the local decision model wired into a mock adapter (BRA-54: the
 * mock's canned decide cannot answer revise/keep/converged, so a
 * decide-heavy workflow would loop unconverged without it). The
 * worker server's driver endpoints build one of these PER REQUEST
 * (BRA-116 decision, recorded here because the alternative — one
 * Host held by the server — is tempting and wrong):
 * - A held Host's in-memory journals + registry go stale the moment
 *   another process drives the same state dir (a CLI `queue run`
 *   writes newer journals/snapshots to disk; the held Host would
 *   then drive from its old snapshot and `result()` would read its
 *   old journal). A fresh Host loads current disk state, exactly
 *   like the CLI does today — same semantics as the operator path,
 *   no new staleness hazard.
 * - A held Host pins every journal it has touched in memory
 *   forever (BRA-98 made construction lazy, but a loaded run's
 *   list still grows unboundedly while it is driven) — unbounded
 *   growth in a long-lived server. A per-request Host releases
 *   them when the request ends.
 * - Cost is small: the Host constructor is 0.4–1.6ms at bench
 *   journal sizes (host_construct_ms), and makeDriverHost as a
 *   whole measured ~8ms standalone (adapter load included) —
 *   negligible next to the drive work itself; the extract cache is
 *   on disk (stateDir/cache), so a fresh Host does not pay cold tsc.
 * The caller is responsible for the driver lock (runQueue acquires
 * it) and for disposing of nothing — the Host holds no long-lived
 * resources beyond its heartbeat timer, which runQueue's lock
 * release clears. */
/** Load a workers-config file (BRA-56 / BRA-111): JSON
 * { spec: workerScriptPath }. Paths resolve against the cwd;
 * every script must exist. Loud on a missing file, bad JSON, a
 * non-plain-object body, a non-string value, or a missing script
 * — never a silent skip. Shared by the CLI's makeHost and the
 * worker server's driver host, so the two callers never disagree
 * about what a config means. Returns spec -> absolute path. */
export function loadWorkersConfig(file: string): Record<string, string> {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    throw new Error(`workers config: cannot read ${file}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(
      `workers config: ${file} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`workers config: ${file} must be a JSON object { spec: scriptPath }`);
  }
  const out: Record<string, string> = {};
  for (const [spec, script] of Object.entries(parsed)) {
    if (typeof script !== "string") {
      throw new Error(`workers config: spec "${spec}" has a non-string script path`);
    }
    const resolved = path.isAbsolute(script) ? script : path.resolve(script);
    if (!fs.existsSync(resolved)) {
      throw new Error(`workers config: script for spec "${spec}" not found: ${resolved}`);
    }
    out[spec] = resolved;
  }
  return out;
}

/** The namespace a run is recorded in, read straight from
 * disk without constructing a Host (next-slices slice 4:
 * the worker server's sync enqueue / gate-notify paths stamp
 * and check a job's namespace against its run's — building
 * a driver Host per enqueue would load every journal).
 * Authority order mirrors Host.runNamespaceIfKnown: latest
 * queue entry, then the run-entry file, then the journal's
 * namespace stamp. Null = no record of the run in this
 * state dir. A corrupt queue.json throws named (fail
 * closed — guessing default could file a job cross-project). */
export function recordedRunNamespace(stateDir: string, runId: string): string | null {
  if (!runId) return null;
  const queuePath = path.join(stateDir, "queue.json");
  if (fs.existsSync(queuePath)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(queuePath, "utf8"));
    } catch (e) {
      throw new Error(
        `queue.json is corrupt (${e instanceof Error ? e.message : String(e)}) — refusing to guess run ${runId}'s namespace`,
      );
    }
    if (!Array.isArray(parsed)) {
      throw new Error(`queue.json is corrupt (parsed value is not an array) — refusing to guess run ${runId}'s namespace`);
    }
    for (let i = parsed.length - 1; i >= 0; i--) {
      const e = parsed[i] as { runId?: unknown; namespace?: unknown };
      if (e && e.runId === runId) {
        return typeof e.namespace === "string" ? e.namespace : DEFAULT_NAMESPACE;
      }
    }
  }
  const entryPath = path.join(stateDir, "runs", prefixFor(runId) + ".json");
  if (fs.existsSync(entryPath)) {
    try {
      const entry = JSON.parse(fs.readFileSync(entryPath, "utf8")) as {
        runId?: unknown;
        namespace?: unknown;
      };
      if (entry && entry.runId === runId) {
        return typeof entry.namespace === "string" ? entry.namespace : DEFAULT_NAMESPACE;
      }
    } catch {
      /* a corrupt run entry is the Host loader's to report;
         the journal below still names the namespace */
    }
  }
  const journalPath = path.join(stateDir, "journals", prefixFor(runId) + ".journal");
  if (fs.existsSync(journalPath)) {
    let saw = false;
    for (const line of fs.readFileSync(journalPath, "utf8").split("\n")) {
      if (!line.trim()) continue;
      let e: { namespace?: unknown; event?: unknown; lifecycle?: unknown };
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      saw = true;
      if (typeof e.namespace === "string") return e.namespace;
      if (e.event === "lifecycle" && e.lifecycle === "started") break;
    }
    if (saw) return DEFAULT_NAMESPACE;
  }
  return null;
}

export async function makeDriverHost(
  stateDir: string,
  opts: { onEvent?: HostConfig["onEvent"]; workersConfigPath?: string; namespace?: string; namespaceToken?: string } = {},
): Promise<Host> {
  const name = defaultAdapterName(stateDir);
  const adapter = await Host.loadAdapter(name);
  // BRA-111: the server driver honors a workers-config (from
  // `worker serve --workers-config` / AGENTTS_WORKERS_CONFIG),
  // read fresh on every drive so a config edit takes effect
  // without a restart. A missing/bad file fails this drive loudly
  // (the /queue/run handler answers 500) — never a silent
  // plain-adapter drive.
  const workersConfig = opts.workersConfigPath
    ? loadWorkersConfig(opts.workersConfigPath)
    : undefined;
  const host = new Host({ stateDir, adapter, clock: "virtual", onEvent: opts.onEvent, workersConfig, namespace: opts.namespace, namespaceToken: opts.namespaceToken });
  if (name === "mock" && adapter instanceof MockAdapter) {
    adapter.setCanned("decide", (_type, arg) => ({ value: decideLocal(arg.question, arg.options) }));
  }
  return host;
}

/** BRA-118: does this bundle text contain genuine top-level
 * import/export syntax? A real parse (Bun.Transpiler.scan) — the
 * old line regexes (`/^\s*export\s/m`, `/^\s*import\s/m`)
 * false-positived on `import`/`export` at line starts inside
 * string literals, template literals, and comments (e.g. a Python
 * script embedded in a workflow). Only static import statements
 * and any exports count: dynamic `import()` was never refused by
 * the old check either, and `import.meta` is not an import.
 * Throws loudly when the text cannot be scanned — an
 * unverifiable bundle is refused, never run. */
export function bundleHasModuleSyntax(text: string, outPath: string): boolean {
  const transpiler = new Bun.Transpiler({ loader: "js" });
  let scanned: { imports: { kind: string; path: string }[]; exports: string[] };
  try {
    scanned = transpiler.scan(text);
  } catch (e) {
    throw new Error(
      `bundle ${outPath} could not be scanned for import/export syntax — refusing to run: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  return scanned.exports.length > 0 || scanned.imports.some((i) => i.kind === "import-statement");
}

/** Validate a per-run cost cap (backlog slice 4): at least one
 * cap, each a positive integer. Throws HostRefusalError naming
 * the bad field — a garbage cap is refused at submit, never
 * silently dropped or defaulted to unlimited. */
export function validateRunCostBudget(budget: RunCostBudget): RunCostBudget {
  if (!budget || typeof budget !== "object" || Array.isArray(budget)) {
    throw new HostRefusalError(`cost-budget refused: budget must be an object {maxTokens?, maxWallMs?} (got ${JSON.stringify(budget)}) — nothing enqueued`);
  }
  const out: RunCostBudget = {};
  for (const key of ["maxTokens", "maxWallMs"] as const) {
    const v = budget[key];
    if (v === undefined) continue;
    if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) {
      throw new HostRefusalError(
        `cost-budget refused: ${key} must be a positive integer (got ${JSON.stringify(v)}) — nothing enqueued`,
      );
    }
    out[key] = v;
  }
  if (out.maxTokens === undefined && out.maxWallMs === undefined) {
    throw new HostRefusalError(
      `cost-budget refused: a cost budget needs at least one cap (--max-tokens and/or --max-wall-ms) — nothing enqueued`,
    );
  }
  return out;
}

export class Host {
  readonly hostPath: string;
  /** BRA-214: whether this Host has verified its C host binary was
   * built from the source it is driving against (assertEngineSourceHash).
   * Checked once per Host — the engine cannot change mid-process —
   * and only on the file-backed delivery path. */
  private verifiedEngineSourceHash = false;
  /** State dir (blobs, journals, runs, cache, queue). */
  readonly stateDir: string;
  /** The namespace this Host operates in (slice 20). */
  readonly namespace: string;
  /** The presented namespace token (namespace-auth slice),
   * verified at construction when the namespace requires
   * one. In-memory only — header presentation + journal
   * masking; never persisted or journaled. */
  private readonly namespaceToken?: string;
  /** Explicit shared workflow registry dir (slice 7), when
   * configured; resolution falls back to the env var, then
   * <stateDir>/workflow-refs (workflowRegistryDir()). */
  readonly workflowRegistryDirOverride?: string;
  /** Transient slice files (.snap/.out/.log) live here. */
  readonly workdir: string;
  readonly cacheDir: string;
  readonly clockMode: "virtual" | "real";
  /** In-process event sink (BRA-116, see HostConfig.onEvent). */
  private readonly onEvent?: HostConfig["onEvent"];
  /** The environment adapter. Swapped per queue entry by runQueue
   * (an entry is driven with the adapter it was submitted with) —
   * deliberately NOT readonly; the swap is restored in a finally. */
  adapter: Adapter;
  readonly maxRepairAttempts: number;
  /** Decide quota as configured (see HostConfig.maxDecisionsPerSec),
   * kept so a branch worker builds the same quota tracker. The
   * quota itself is per process: concurrent branch workers each
   * enforce it independently (named residual — the bound is on
   * decide rate per driver, and branches are separate drivers). */
  readonly maxDecisionsPerSec: number;
  private initialClockMs: number;
  private clocks = new Map<string, number>();
  /** In-memory journals, keyed by EXACT run id — populated lazily
   * by loadJournal on first access (BRA-98), never at construction.
   * A run present here is loaded (its list mirrors the file, kept
   * in sync by journalEvent); a run absent here is NOT loaded, and
   * journalEvent appends to its file only. Never cache a missing
   * file: a later journalEvent may create it. */
  private journals = new Map<string, any[]>();
  /** Durability mode by ROOT runId (slice 6), memoized from
   * the queue entry: the mode is fixed at enqueue and runIds
   * are never reused for a different mode (enqueue re-stamps
   * the memo), so one queue read per root per Host process
   * is enough. Branches (`<root>/fork-0/branch-1`) and sync
   * children (`<root>/trap-N/child`) resolve through their
   * root — they inherit the root run's mode by construction.
   * A root with no queue entry (stepwise startRun) is sync. */
  private durabilityByRoot = new Map<string, DurabilityMode>();
  /** Unflushed async journal lines by exact runId (slice 6):
   * serialized JSONL lines held in driver memory until the
   * batch bound / terminal / graceful shutdown flush. The
   * in-memory journal list already carries these events, so
   * this process reads its own writes; other processes see
   * the journal only up to the last flush — that visibility
   * lag is part of the named async tradeoff. */
  private journalBuffers = new Map<string, { lines: string[]; bytes: number }>();
  /** Runs whose journal startRunFrom must KEEP on a fresh
   * start (slice 6 durability recovery, the fork-seed
   * pattern): the flushed journal is the recorded-answer
   * record the recovery restart replays. Consumed by
   * startRunFrom. */
  private keepJournalOnStart = new Set<string>();
  /** Root runId -> replay source runId (null = not a replay),
   * memoized for applyReplayStateEdits: provenance is fixed at
   * enqueue and runIds are never reused, so one queue read per
   * root per Host process is enough. */
  private replaySourceByRoot = new Map<string, string | null>();
  /** Corrupt-state report (BRA-77, BRA-62 G5+G15; BRA-84 run
   * entries): every corrupt journal line this Host quarantined on
   * load, every queue recovery, and every run-entry recovery or
   * unrecoverable run entry, in load order. A corrupt journal line
   * is skipped, never fatal; a corrupt queue.json is recovered from
   * its backup (see readQueue) or throws CorruptQueueError; a
   * corrupt run entry is recovered from its backup (see
   * loadRunEntriesFromDisk) or dropped from the registry and
   * recorded here — the Host still starts, and queue repair then
   * classifies that run left-running when its journal shows trap
   * activity (see classifyStrandedEntry). The durable record
   * is stateDir/corruption.log (append-only, deduped by
   * kind+file+lineNo+excerpt). */
  readonly corruption: CorruptionRecord[] = [];
  /** Last queue recovery from queue.json.bak (BRA-77 G5), if any —
   * set by readQueue when queue.json was corrupt and the backup
   * parsed. Null when the queue loaded clean. */
  lastQueueRecovery: { at: string; entries: number } | null = null;
  /** Run entries recovered from their runs/*.json.bak backup
   * (BRA-84), in load order — set by loadRunEntriesFromDisk when a
   * torn run entry was restored from its backup. Empty when every
   * entry loaded clean. */
  readonly runEntryRecoveries: Array<{ runId: string; at: string }> = [];
  private corruptionKeys = new Set<string>();
  /** Filename stems (prefixFor(runId)) of run entries that were
   * corrupt on load with no usable backup (BRA-84) — the entry was
   * dropped from the registry, so classifyStrandedEntry would
   * otherwise report a generic "registry lost". The stem lets the
   * repair report name the actual cause (corrupt entry file, no
   * backup) while the run still stays left-running: re-driving
   * could double-execute the dispatched trap, so the caution
   * stands — it is just no longer silent about why. */
  private corruptRunEntryStems = new Set<string>();
  /** Per-trap dispatch provenance, recorded in driveStepOnce and
   * attached to the trap-result/trap-error event in ingestLog
   * (BRA-57). Keyed by trapId (globally unique: runId/trap-N). */
  private pendingTrapMeta = new Map<string, { adapter: string; worker?: string; wallMs: number; tokens?: number; auto?: boolean; canned?: boolean; cacheHit?: boolean; cacheKey?: string }>();
  private registry = new Map<string, RunEntry>();
  /** Final exit codes of runs that completed (their registry entries
   * are gone — the registry only holds in-flight runs). Lets driveToCompletion()
   * return 0 for a run that completed in one slice instead of
   * throwing "no run entry". */
  private finished = new Map<string, number>();
  private extractions = new Map<string, Extraction>();
  /** runId -> execution workflow path (set by prepareRun). For runs
   * started after BRA-71 this is the FROZEN entry path
   * (stateDir/frozen/<hash>/...); for legacy runs it is the original
   * live path. The queue entry keeps the live author path for
   * display. */
  private workflowPaths = new Map<string, string>();
  /** runId -> frozen workflow copy (BRA-71, BRA-62 G9), set when
   * the run's closure is frozen (submit / startRun). The frozen
   * copy is the execution path from then on; see freezeWorkflow. */
  private frozenCopies = new Map<string, { hash: string; entryPath: string }>();
  /** runId -> namespace for runs started inside a drive (sync
   * children, fork branches — slice 7 fanout branches hit
   * this): their lifecycle-started event is ingested before
   * their registry entry exists, so enrichRunStart needs the
   * inherited namespace recorded up front or the journal stamp
   * reads "default" and a settled child in a non-default
   * namespace answers like an unknown run. The journal stamp
   * is the durable record; this map is process-local. */
  private runNamespaceHints = new Map<string, string>();
  /** runId -> trap-code pin (BRA-89), set when the run's pin is
   * computed (submit / startRun). The durable record is the queue
   * entry + the run entry (like the frozen copy); this map is the
   * in-process copy. See computeTrapPin. */
  private trapPins = new Map<string, TrapPin>();
  /** runId -> pinned bundle + source map (BRA-73): trap sites are
   * bundle coordinates, so the bundle that ran + its map must be
   * findable from the run. Set by pinBundle in startRun (the only
   * place a bundle is built); the lifecycle-started event records
   * the paths, so the pin survives a process restart even though
   * this map does not. */
  private bundlePins = new Map<string, { bundlePath: string; bundleMapPath: string | null }>();
  /** Cached engine version (BRA-71, BRA-62 G10) — see
   * engineVersion(). The engine cannot change mid-process. */
  private cachedEngineVersion: string | null = null;
  /** BRA-132: this engine's snapshot format identity (null until
   * computed), the parsed host native names, and the build
   * signature read from a snapshot blob header. The engine cannot
   * change mid-process, so all three are cached per Host. */
  private cachedFormatIdentity: string | null = null;
  private cachedHostNativeNames: string[] | null = null;
  private cachedEngineSignature: number | null = null;
  private logOffsets = new Map<string, number>();
  /** Signal that killed the C host on the last slice (runHost), if any — forensics for the
   * host-crash journal event (G1, BRA-74). Null when the C host exited normally. */
  private lastHostSignal: string | null = null;
  private validator = new SchemaValidator();
  private repairHandlers = new Map<string, RepairHandler>();
  private defaultRepair: RepairHandler | undefined;
  private pendingGate = new Set<string>();
  /** Secret values resolved for a run in THIS process (slice
   * 18), for masking: journalEvent scrubs every string it
   * writes against these, so a value an exec printed — or a
   * later trap arg/result carrying it — never lands in the
   * journal. In-memory only, never persisted; a fresh
   * process re-resolves (and re-registers) at re-dispatch
   * before anything for that trap is journaled. */
  private runSecrets = new Map<string, Set<string>>();
  /** Runs parked by their cost cap in this drive (backlog slice
   * 4): the in-process twin of pendingGate — driveToCompletion
   * stops and runQueue marks held on it. The durable record is
   * the queue entry's costPark + the cost-budget-parked journal
   * event, so a fresh process sees the park without this set. */
  private pendingCostPark = new Map<string, CostPark>();
  /** In-process twin of the heartbeat park (trap-timeouts
   * slice): driveToCompletion stops and runQueue marks held
   * on it. The durable record is the queue entry's
   * heartbeatPark + the trap-timeout parked journal event
   * (journal-only for a synchronous child / branch). */
  private pendingHeartbeatPark = new Map<string, HeartbeatPark>();
  /** Validated inputs, per run (set by prepareRun/submit; the driver
   * embeds them). Also persisted in the queue entry, so a later
   * process can start the run from the queue alone. */
  private inputs = new Map<string, unknown>();
  /** Decide-rate quota for the in-engine decide path (BRA-49).
   * Default unlimited; see HostConfig.maxDecisionsPerSec. */
  private decideQuotas: QuotaTracker;
  /** Workers-config map (BRA-111): spec -> absolute worker script
   * path, applied to every DirectAdapter this Host uses (own +
   * per-entry fresh loads). See HostConfig.workersConfig. */
  private workersConfig: Record<string, string>;

  constructor(config: HostConfig = {}) {
    this.hostPath = config.hostPath ?? resolveHostPath();
    this.stateDir = config.stateDir ?? config.workdir ?? fs.mkdtempSync(path.join(os.tmpdir(), "agentts-host-"));
    this.workdir = path.join(this.stateDir, "slices");
    for (const d of ["slices", "blobs", "journals", "runs", "cache", "frozen", "trap-cache"]) {
      fs.mkdirSync(path.join(this.stateDir, d), { recursive: true });
    }
    this.cacheDir = path.join(this.stateDir, "cache");
    // Slice 20: resolve + verify the namespace before
    // anything else reads state. The registry is read even
    // for default: a corrupt registry fails closed for
    // every caller rather than orphaning the projects it
    // names. An unregistered non-default namespace refuses
    // named — create it first (agentts namespace add).
    this.namespace = requireRegisteredNamespace(
      this.stateDir,
      config.namespace ?? DEFAULT_NAMESPACE,
    );
    // Namespace-auth: a token namespace refuses construction
    // without the matching token — every Host surface (CLI
    // verbs, server driver endpoints, library callers) is
    // authenticated at this one choke point. A tokenless
    // namespace passes untouched (back-compat, named).
    requireNamespaceAuth(this.stateDir, this.namespace, config.namespaceToken);
    this.namespaceToken = config.namespaceToken;
    // Slice 7: validate an explicit registry dir at
    // construction (a garbage dir refuses named, not at
    // first publish/resolve).
    this.workflowRegistryDirOverride =
      config.workflowRegistryDir !== undefined
        ? workflowRegistryDir(this.stateDir, config.workflowRegistryDir)
        : undefined;
    this.clockMode = config.clock ?? "virtual";
    this.onEvent = config.onEvent;
    this.adapter = config.adapter ?? new MockAdapter({ gates: config.gates ?? "auto" });
    this.workersConfig = config.workersConfig ?? {};
    // A workers-config registers worker scripts on the adapter
    // (BRA-111) — own adapter here, per-entry fresh adapters in
    // adapterForEntry.
    this.applyWorkersConfig(this.adapter);
    // Wire the journal callback onto the adapter (BRA-61): the muse
    // adapter reports mid-flight pool transitions (nudge, re-queue,
    // retry attempt) as it observes them, and the host journals
    // them into the run journal as they happen — a hung job's events
    // must land while the job is still stuck, not only when the trap
    // finally resolves.
    this.wireJobEvents(this.adapter);
    this.maxRepairAttempts = config.maxRepairAttempts ?? 3;
    this.maxDecisionsPerSec =
      config.maxDecisionsPerSec ?? Number(process.env.AGENTTS_MAX_DECISIONS_PER_SEC ?? 0);
    this.decideQuotas = new QuotaTracker({
      maxDecisionsPerSec: this.maxDecisionsPerSec,
    });
    this.initialClockMs =
      typeof config.initialTime === "number"
        ? config.initialTime
        : Date.parse(config.initialTime ?? "2027-01-01T00:00:00.000Z");
    // Cross-process durability: reload run entries from disk so a
    // new Host over the same stateDir sees prior runs (held gates
    // resume across CLI invocations). Journals are NOT loaded here
    // (BRA-98): each run's journal loads lazily on first access
    // (see loadJournal), so construction is O(1) in journal volume
    // instead of O(all history).
    this.loadRunEntriesFromDisk();
  }

  // ------------------------------------- namespaces (backlog slice 20)
  //
  // Per-project isolation: this Host operates in ONE
  // namespace (config.namespace, default "default"). Every
  // run/record it creates lands there; everything outside
  // it is invisible and untouchable through this Host — a
  // cross-namespace runId answers exactly like an unknown
  // runId (no status, owner, workflow, or namespace named),
  // so one project can neither see nor cancel another's
  // work by accident. See namespaces.ts for the contract.

  /** Is this record in the Host's namespace? Absent field =
   * default (pre-slice-20 records). */
  private inNamespace(rec: { namespace?: string } | null | undefined): boolean {
    return namespaceOf(rec) === this.namespace;
  }

  /** The namespace a run belongs to, from the durable
   * records in authority order: latest queue entry, then
   * the registry entry, then the journal's run-start stamp
   * (a settled sync child / collected run may have only a
   * journal left). No record at all = default — an unknown
   * runId is indistinguishable from a cross-namespace one
   * by design, and both refuse with the unknown-run words. */
  private runNamespace(runId: string, q?: QueueEntry[]): string {
    return this.runNamespaceIfKnown(runId, q) ?? DEFAULT_NAMESPACE;
  }

  /** The namespace a run belongs to, or null when this state
   * dir has no record of the run at all (next-slices slice 4:
   * the worker server stamps a job from the run's recorded
   * namespace and refuses a caller selection that disagrees
   * — it must tell "known run in another namespace" apart
   * from "no such run", which runNamespace deliberately
   * merges for visibility refusals). Registry entries are
   * namespace-filtered at load, so a registry hit here is
   * always this Host's namespace; queue + journal records
   * are read raw. */
  runNamespaceIfKnown(runId: string, q?: QueueEntry[]): string | null {
    const qe = this.latestQueueEntry(q ?? this.readQueue(), runId);
    if (qe) return namespaceOf(qe);
    const reg = this.registry.get(runId);
    if (reg) return namespaceOf(reg);
    const hint = this.runNamespaceHints.get(runId);
    if (hint) return hint;
    let sawJournal = false;
    for (const e of this.loadJournal(runId)) {
      sawJournal = true;
      if (typeof e.namespace === "string") return e.namespace;
      if (e.event === "lifecycle" && e.lifecycle === "started") break;
    }
    return sawJournal ? DEFAULT_NAMESPACE : null;
  }

  /** Refuse (with the caller's unknown-run error) when the
   * run lives outside this Host's namespace. The error is
   * the SAME one an unknown runId gets — cross-namespace
   * existence is never confirmed. */
  private assertRunVisible(runId: string, makeError: () => Error, q?: QueueEntry[]): void {
    if (this.runNamespace(runId, q) !== this.namespace) throw makeError();
  }

  /** Public form for CLI verbs that read run files directly
   * (status/profile): throws the unknown-run refusal when
   * the run is outside this Host's namespace. */
  assertRunInNamespace(runId: string): void {
    try {
      this.assertRunVisible(
        runId,
        () => new HostRefusalError(`no run ${runId} in ${this.stateDir}`),
      );
    } catch (e) {
      // A corrupt queue must not make a journal-only read
      // (status/timeline, slice 6/21) report the run missing:
      // visibility then rests on the journal's recorded
      // namespace alone (the lifecycle-started event carries
      // it; absent = default, so a non-default caller still
      // sees nothing). The caller surfaces the corruption.
      if (!(e instanceof CorruptQueueError)) throw e;
      this.assertRunVisible(
        runId,
        () => new HostRefusalError(`no run ${runId} in ${this.stateDir}`),
        [],
      );
    }
  }

  /** Queue entries in this Host's namespace (slice 20) —
   * the list surface (CLI queue list / runs, worker server
   * queue list) reads through here so another project's
   * runs are never listed. readQueue stays the raw record
   * for internal drive/repair logic. */
  visibleEntries(): QueueEntry[] {
    return this.readQueue().filter((e) => this.inNamespace(e));
  }

  /** Every registered namespace, default first, then
   * name-sorted. Default is implicit (createdAt "") and
   * never token-protected. Records are the public
   * projection: tokenRequired named, tokenHash never
   * returned (a leaked hash is a guessing oracle). */
  listNamespaces(): NamespaceRecord[] {
    const store = readNamespaces(this.stateDir);
    return [
      { name: DEFAULT_NAMESPACE, createdAt: "", tokenRequired: false },
      ...Object.values(store.namespaces)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(publicNamespaceRecord),
    ];
  }

  /** Create a namespace, optionally with an auth token
   * (namespace-auth slice: only the salted hash is stored;
   * the returned record is the public projection).
   * Duplicate (incl. "default") and garbage names/tokens
   * refuse named, nothing written. The write is under the
   * queue lock so it cannot race a remove. */
  addNamespace(name: string, description?: string, token?: string): NamespaceRecord {
    const valid = validateNamespaceName(name);
    const desc = validateNamespaceDescription(description);
    const tokenHash = token !== undefined ? hashNamespaceToken(validateNamespaceToken(token)) : undefined;
    if (valid === DEFAULT_NAMESPACE) {
      throw new NamespaceRefusal(
        `namespace refused: "default" already exists (it is the implicit namespace holding pre-slice-20 work) — pick another name; nothing written`,
      );
    }
    return this.withQueueLock(() => {
      const store = readNamespaces(this.stateDir);
      if (valid in store.namespaces) {
        throw new NamespaceRefusal(
          `namespace refused: namespace ${JSON.stringify(valid)} already exists in ${this.stateDir} — nothing written`,
        );
      }
      if (Object.keys(store.namespaces).length + 1 >= MAX_NAMESPACES) {
        throw new NamespaceRefusal(
          `namespace refused: ${Object.keys(store.namespaces).length + 1} namespaces already exist (max ${MAX_NAMESPACES}) — remove one first; nothing written`,
        );
      }
      const record: NamespaceRecord = {
        name: valid,
        ...(desc ? { description: desc } : {}),
        createdAt: new Date().toISOString(),
        ...(tokenHash ? { tokenHash } : {}),
      };
      store.namespaces[valid] = record;
      writeNamespaces(this.stateDir, store);
      return publicNamespaceRecord(record);
    });
  }

  /** Set or rotate a namespace's auth token (namespace-auth
   * slice): the path for a namespace registered before
   * tokens existed, and for rotation. When a token is
   * already set, the CURRENT token must be presented —
   * rotation without it would let any caller lock the
   * project out of its own namespace. Setting the first
   * token on a tokenless namespace is an operator action
   * like registration itself (state-dir access, named).
   * There is deliberately no clear-token: dropping auth is
   * a downgrade done by hand-editing the registry or
   * remove+re-add while empty, never a casual verb.
   * Returns the public projection; plaintext never stored. */
  setNamespaceToken(name: string, token: string, currentToken?: string): NamespaceRecord {
    const valid = validateNamespaceName(name);
    const tokenHash = hashNamespaceToken(validateNamespaceToken(token));
    if (valid === DEFAULT_NAMESPACE) {
      throw new NamespaceRefusal(
        `namespace refused: "default" is the implicit namespace and cannot take a token (legacy work stays reachable) — register a named namespace with a token instead; nothing written`,
      );
    }
    return this.withQueueLock(() => {
      const store = readNamespaces(this.stateDir);
      const record = store.namespaces[valid];
      if (!record) {
        throw new NamespaceRefusal(
          `namespace refused: no namespace ${JSON.stringify(valid)} in ${this.stateDir} — create it first: agentts namespace add ${valid} --state-dir ${this.stateDir}; nothing written`,
        );
      }
      if (record.tokenHash &&
          !(currentToken && namespaceTokenMatches(record.tokenHash, currentToken))) {
        throw new NamespaceRefusal(
          `namespace auth refused: rotating the token for namespace ${JSON.stringify(valid)} requires the current token (--namespace-token / $AGENTTS_NAMESPACE_TOKEN) — nothing written`,
        );
      }
      record.tokenHash = tokenHash;
      writeNamespaces(this.stateDir, store);
      return publicNamespaceRecord(record);
    });
  }

  /** Remove a namespace. Refuses named: "default" (implicit),
   * unknown, or still holding work — queue entries, rules,
   * schedules, assets, environments, or artifacts in it.
   * The history is the record; deleting the boundary must
   * not strand it. Counts are named so the operator knows
   * what to clear. */
  removeNamespace(name: string, presentedToken?: string): NamespaceRecord {
    const valid = validateNamespaceName(name);
    if (valid === DEFAULT_NAMESPACE) {
      throw new NamespaceRefusal(
        `namespace refused: "default" is the implicit namespace and cannot be removed — nothing written`,
      );
    }
    return this.withQueueLock(() => {
      const store = readNamespaces(this.stateDir);
      const record = store.namespaces[valid];
      if (!record) {
        throw new NamespaceRefusal(
          `namespace refused: no namespace ${JSON.stringify(valid)} in ${this.stateDir} — nothing written`,
        );
      }
      // Namespace-auth: deleting a token namespace's
      // boundary requires its token, exactly like operating
      // in it — otherwise the token could be stripped by
      // removing and re-adding the empty namespace.
      requireNamespaceAuth(this.stateDir, valid, presentedToken);
      const held: string[] = [];
      const runs = this.readQueue().filter((e) => namespaceOf(e) === valid).length;
      if (runs) held.push(`${runs} run(s)`);
      const rules = readAutomations(this.stateDir).filter((r) => namespaceOf(r) === valid).length;
      if (rules) held.push(`${rules} automation rule(s)`);
      const schedules = readSchedules(this.stateDir).filter((r) => namespaceOf(r) === valid).length;
      if (schedules) held.push(`${schedules} schedule(s)`);
      const assets = readAssets(this.stateDir).filter((r) => namespaceOf(r) === valid).length;
      if (assets) held.push(`${assets} asset(s)`);
      const envs = environmentsIn(readEnvironments(this.stateDir), valid).length;
      if (envs) held.push(`${envs} environment(s)`);
      const artifacts = listArtifacts(this.stateDir, valid).artifacts.length;
      if (artifacts) held.push(`${artifacts} artifact(s)`);
      const pools = readPools(this.stateDir).filter((r) => namespaceOf(r) === valid).length;
      if (pools) held.push(`${pools} pool(s)`);
      const webhooks = readWebhooks(this.stateDir).filter((r) => namespaceOf(r) === valid).length;
      if (webhooks) held.push(`${webhooks} webhook(s)`);
      const storeEntries = countStoreEntries(this.stateDir, valid);
      if (storeEntries) held.push(`${storeEntries} store entr${storeEntries === 1 ? "y" : "ies"}`);
      if (held.length) {
        throw new NamespaceRefusal(
          `namespace refused: namespace ${JSON.stringify(valid)} still holds ${held.join(", ")} — clear them first (the history is the record; removing the boundary must not strand it); nothing written`,
        );
      }
      delete store.namespaces[valid];
      writeNamespaces(this.stateDir, store);
      return publicNamespaceRecord(record);
    });
  }

  // ------------------------------------------- frozen copy + engine version (BRA-71, BRA-62 G9+G10)

  /** The engine build that writes and reads snapshots:
   * `dquickts-<pin12>+durablets-<hash16>` — the dquickts pin (from
   * the vendored tree's VENDORED_FROM stamp) plus a content hash of
   * the DurableTS C host source. Source-derived, never
   * binary-derived: the binary is rebuilt fresh on every run.sh
   * invocation into a scratch dir, so a binary hash would change on
   * every rebuild and refuse every cross-process resume. Cached per
   * Host (the engine cannot change mid-process).
   *
   * Recorded on every run for provenance. Since BRA-132 it is NOT
   * the resume gate — the gate compares the snapshot format
   * identity (formatIdentity / currentFormatIdentity): a logic-only
   * durablets.c change leaves the format identity unchanged, so
   * parked runs resume under it. See the module-level BRA-132
   * comment above hashDurabletsC.
   *
   * AGENTTS_ENGINE_VERSION_OVERRIDE (test hook) returns the override
   * verbatim — that is how the test simulates a different engine
   * build. Same pattern as AGENTTS_NO_COMPILER and
   * AGENTTS_CRASH_AFTER_DISPATCH. */
  engineVersion(): string {
    const override = process.env.AGENTTS_ENGINE_VERSION_OVERRIDE;
    if (override) return override;
    if (!this.cachedEngineVersion) {
      this.cachedEngineVersion = `dquickts-${readDquicktsPin()}+durablets-${hashDurabletsC()}`;
    }
    return this.cachedEngineVersion;
  }

  // ------------------------------------------- snapshot format identity (BRA-132)
  // The resume gate compares the format identity, not the full engine
  // version — see the module-level BRA-132 comment above. The full
  // version is provenance; the identity is the gate.

  /** The ordered host native names, parsed from durablets.c's
   * registry (see parseHostNativeNames). Cached per Host. A missing
   * durablets.c tolerates to [] — same as hashDurabletsC's
   * "unknown" — so the identity degrades to signature+pin only
   * instead of failing every run; a present-but-unparseable registry
   * throws loudly (a wrong identity is worse than no gate). */
  hostNativeNames(): string[] {
    if (!this.cachedHostNativeNames) {
      this.cachedHostNativeNames = [];
      for (const dir of durabletsPackageDirs()) {
        const f = path.join(dir, "src", "durablets.c");
        if (fs.existsSync(f)) {
          this.cachedHostNativeNames = parseHostNativeNames(fs.readFileSync(f, "utf8"));
          break;
        }
      }
    }
    return this.cachedHostNativeNames;
  }

  /** This engine's snapshot format identity. Under the
   * AGENTTS_ENGINE_VERSION_OVERRIDE hook the identity is the
   * synthetic `override:<override-string>` — the override is a
   * reporting fiction about the full version, and it must never
   * match a real recorded identity (that is how test-bra71 B1 keeps
   * refusing: recorded real identity != synthetic current). A run
   * recorded AND driven under the same override proceeds via the
   * fast path in assertEngineVersion (recorded full == current
   * full) before the format comparison is reached. Cached per Host
   * (the engine cannot change mid-process). */
  currentFormatIdentity(): string {
    if (!this.cachedFormatIdentity) {
      const override = process.env.AGENTTS_ENGINE_VERSION_OVERRIDE;
      if (override) {
        this.cachedFormatIdentity = `override:${override}`;
      } else {
        this.cachedFormatIdentity = formatIdentityFor(this.currentEngineSignature(), readDquicktsPin(), this.hostNativeNames());
      }
    }
    return this.cachedFormatIdentity;
  }

  /** This engine's build signature (u32), read from a snapshot blob
   * header — never reimplemented in TS (see the BRA-132 comment
   * above: sizeof(JSValue) is compiler-determined and the signature
   * inputs include conditional #defines). In-process cached, then a
   * disk cache keyed by the exact full engine version (a different
   * engine is a different key, so stale entries are impossible),
   * then a direct C-host probe. The probe runs only when the full
   * strings differ AND the disk cache misses — the fast path
   * (recorded full == current full) pays nothing. */
  private currentEngineSignature(): number {
    if (this.cachedEngineSignature !== null) return this.cachedEngineSignature;
    const cachePath = this.engineFormatCachePath();
    try {
      const raw = JSON.parse(fs.readFileSync(cachePath, "utf8"));
      if (raw && typeof raw.formatSignature === "string" && /^[0-9a-f]{8}$/.test(raw.formatSignature)) {
        this.cachedEngineSignature = parseInt(raw.formatSignature, 16);
        return this.cachedEngineSignature;
      }
    } catch {
      // No cache entry, or an unparsable one — probe and (re)write it.
    }
    const sig = this.probeEngineSignature();
    this.cachedEngineSignature = sig;
    try {
      atomicWriteFile(cachePath, JSON.stringify({ formatSignature: sig.toString(16).padStart(8, "0") }));
    } catch {
      // The cache is an optimization, not the gate — a failed write
      // just means the next process probes again.
    }
    return sig;
  }

  /** Disk-cache path for this engine's format signature. Keyed by
   * the exact full engine version string (sha256), so a different
   * engine build can never read another build's cached signature. */
  private engineFormatCachePath(): string {
    return path.join(this.cacheDir, `engine-format-${shaBuf(Buffer.from(this.engineVersion(), "utf8"))}.json`);
  }

  /** Direct C-host probe: run a hand-written ~10-line bundle (plain
   * JS, no imports, no build step — the C host evals the file
   * directly as a global script) that calls __agentts_begin() then
   * suspends once on trap("sleep", {ms: 1000}), and read the build
   * signature from the blob header it writes. Fully synchronous
   * (~50 ms), no tsc, no nested Host, no stranded runs, no
   * notifyEvent noise — the C host is spawned directly via
   * spawnSync, NOT via this.runHost (which would ingest the probe's
   * log lines into the outer run's journal). save() returns
   * g_suspend_kind (2 trap / 3 combinator), so `run` exits 2 on
   * suspension. Throws loudly on any unexpected exit. */
  private probeEngineSignature(): number {
    const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentts-format-probe-"));
    try {
      const bundlePath = path.join(probeDir, "probe.js");
      const blobPath = path.join(probeDir, "probe.snap");
      fs.writeFileSync(
        bundlePath,
        [
          "// BRA-132 format probe: suspend once so the C host writes a blob",
          "// whose header carries this engine's build signature. Plain JS,",
          "// no imports, no build step — the C host evals it directly.",
          "__agentts_begin();",
          'trap("sleep", { ms: 1000 });',
          "",
        ].join("\n"),
      );
      const r = spawnSync(this.hostPath, ["run", bundlePath, blobPath], {
        encoding: "utf8",
        env: { ...process.env },
        timeout: 30_000,
      });
      if (r.status !== 2) {
        throw new Error(
          `engine format probe failed: the C host exited ${r.status ?? "unknown"} (expected 2, suspended at the sleep trap) — stderr: ${(r.stderr ?? "").trim().slice(-500)}`,
        );
      }
      const sig = readSnapshotBuildSignature(blobPath);
      if (sig === null) {
        throw new Error(`engine format probe failed: the C host suspended but wrote no snapshot blob at ${blobPath}`);
      }
      return sig;
    } finally {
      try {
        fs.rmSync(probeDir, { recursive: true, force: true });
      } catch {
        // Best effort — a leftover probe dir is harmless scratch.
      }
    }
  }

  /** Stamp the snapshot format identity on a run after a suspension
   * (called from storeBlob, once the checkpoint is durable): read
   * the signature from the just-written blob's header, combine with
   * the dquickts pin and the host native names, and record it on
   * the registry entry + queue entry, unconditionally (overwrite)
   * so the record tracks the latest writer. Throws loudly if the
   * just-written blob is unreadable or the registry is
   * unparseable — a wrong identity is worse than no gate, and the
   * parse is pinned by test-bra132. */
  private stampFormatIdentity(runId: string, snapPath: string): void {
    const sig = readSnapshotBuildSignature(snapPath);
    if (sig === null) {
      throw new Error(
        `cannot stamp format identity for ${runId}: snapshot file ${snapPath} is missing just after storeBlob wrote it — refusing to resume from a checkpoint with no verifiable format`,
      );
    }
    const identity = formatIdentityFor(sig, readDquicktsPin(), this.hostNativeNames());
    const reg = this.registry.get(runId);
    if (reg) {
      reg.formatIdentity = identity;
      this.saveRunEntry(runId);
    }
    this.stampQueueEntry(runId, { formatIdentity: identity });
  }

  /** The build signatures of a run's live checkpoint files (delta +
   * keyframe, or the single blob) — for the pre-BRA-132 legacy path
   * of the gate, where no format identity was ever recorded.
   * Returns null when there is no live snapshot on disk (nothing
   * to protect — the caller proceeds, same as today's legacy
   * behavior). Throws loudly (via readSnapshotBuildSignature) when
   * a present file is unreadable. */
  private readLiveBlobSignatures(runId: string): number[] | null {
    const manifest = this.readManifest(runId);
    const files: string[] = [];
    if (manifest) {
      if (manifest.kind === "delta") {
        files.push(this.deltaPath(runId));
        if (manifest.keyframeHash) files.push(this.keyframePath(manifest.keyframeHash));
      } else {
        files.push(this.blobPath(runId));
      }
    } else {
      files.push(this.blobPath(runId));
    }
    const sigs: number[] = [];
    for (const f of files) {
      const sig = readSnapshotBuildSignature(f);
      if (sig === null) return null;
      sigs.push(sig);
    }
    return sigs;
  }

  /** Freeze a workflow's closure (G9): copy the entry file + its
   * transitive relative imports + the agentts module it imports
   * into stateDir/frozen/<closureHash>/, preserving their relative
   * layout from their longest common ancestor dir, so every
   * relative import resolves exactly as it did originally. The
   * closure hash covers (relative path, content) of every file, so
   * the store is content-addressed: identical source reuses the
   * same directory, and an edited file gets a different hash. The
   * copy is built in a tmp dir and renamed into place (atomic) so
   * a crash mid-freeze never leaves a partial frozen copy behind.
   * Returns the frozen entry path + hash. */
  freezeWorkflow(workflowPath: string): { hash: string; entryPath: string } {
    const abs = path.resolve(workflowPath);
    const source = fs.readFileSync(abs, "utf8");
    // BRA-105: the closure is the imports PLUS the transitive literal
    // run-call targets — a child workflow is code the parent may
    // execute, so it is pinned with the parent at submit.
    const files = collectClosureFiles(abs);
    // The agentts module the closure imports: resolve from every
    // closure file, not just the entry — a workflow that only calls a
    // library (BRA-106: the trap calls live in the lib) never imports
    // agentts itself, so entry-only resolution drops the module from
    // the frozen copy and the gate then fails on the lib's import.
    // First hit wins; every file in one closure resolves to the same
    // module.
    let modulePath: string | null = resolveAgenttsModule(source, path.dirname(abs));
    if (!modulePath) {
      for (const f of files) {
        modulePath = resolveAgenttsModule(fs.readFileSync(f, "utf8"), path.dirname(f));
        if (modulePath) break;
      }
    }
    const all = [...files];
    if (modulePath && fs.existsSync(modulePath)) all.push(path.resolve(modulePath));
    // Longest common ancestor dir of all closure files (segment-wise,
    // so it always terminates).
    const split = (p: string): string[] => p.split(path.sep).filter(Boolean);
    let commonSegs = split(path.dirname(all[0]));
    for (const f of all.slice(1)) {
      const segs = split(path.dirname(f));
      let i = 0;
      while (i < commonSegs.length && i < segs.length && commonSegs[i] === segs[i]) i++;
      commonSegs = commonSegs.slice(0, i);
    }
    const common = path.sep + commonSegs.join(path.sep);
    const rels = all.map((f) => path.relative(common, f)).sort();
    const h = crypto.createHash("sha256");
    for (const rel of rels) {
      h.update(rel);
      h.update("\0");
      h.update(fs.readFileSync(path.join(common, rel)));
      h.update("\0");
    }
    const hash = h.digest("hex");
    const destDir = path.join(this.stateDir, "frozen", hash);
    const entryRel = path.relative(common, abs);
    const entryPath = path.join(destDir, entryRel);
    const complete = rels.every((rel) => fs.existsSync(path.join(destDir, rel)));
    if (!complete) {
      const tmp = path.join(this.stateDir, "frozen", `.tmp-${hash}-${process.pid}`);
      fs.mkdirSync(tmp, { recursive: true });
      for (const rel of rels) {
        const dest = path.join(tmp, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(common, rel), dest);
      }
      if (fs.existsSync(destDir)) fs.rmSync(destDir, { recursive: true, force: true });
      fs.renameSync(tmp, destDir);
    }
    return { hash, entryPath };
  }

  // --------------------------------- BRA-85: state-dir relocation
  //
  // A state dir is the sole carrier of run state, so it must be
  // self-contained: copying or moving it to a new path must not break
  // resume of its suspended runs. Before BRA-85 the registry
  // (runs/<run>.json) and queue.json pinned ABSOLUTE paths under the
  // original state dir — frozenPath, snap, out, log — so a relocated
  // copy failed loudly in requireFrozen ("frozen copy missing") and
  // its slices were never found.
  //
  // Two halves, both in the Host (Layer 2):
  //
  // 1. STORE RELATIVE (going forward): frozenPath is persisted
  //    relative to the state dir ("frozen/<hash>/...") — see
  //    frozenRelPath, applied at the two persistence points
  //    (saveRunEntry, writeQueueLocked). The in-memory form stays
  //    absolute (the execution path), so no consumer changes.
  //    workflowPath is NOT relativized: it can also be a live author
  //    path outside the state dir, so only its frozen case is
  //    re-rooted at load (see rebaseRunEntry).
  //
  // 2. REBASE AT LOAD (legacy + relocated): every stored path is
  //    resolved against the CURRENT state dir when it is read —
  //    readQueue for queue entries, registerLoadedRunEntry for
  //    registry entries — and again defensively at use in
  //    requireFrozen. The rule, per path, prefers the copy under
  //    THIS state dir when it exists, falls back to the stored
  //    absolute path when that exists (a legacy non-moved dir keeps
  //    working byte-identically), and otherwise returns the
  //    current-location path so the loud error names the actionable
  //    location. Nothing is ever silently dropped: a path that
  //    exists nowhere still throws in requireFrozen, as before.
  //    snap/out/log are pure functions of runId
  //    (slices/<prefix>.snap/.out/.log), so their rebase is just the
  //    current workdir path for the run.
  //
  // Load-time rebase (not use-time) is the single place on purpose:
  // every consumer — resume (startRunFrom/loadBlob/deliverResult),
  // gate delivery, repair (classifyStrandedEntry), profile
  // (enrichRunStart), output(), snapPath() — reads the registry or
  // queue, so all of them see rebased paths with no per-consumer
  // fix. The queue entry's live workflowPath is never rebased: it
  // points at the author's file by design, outside the state dir.
  // Journal events keep their historical absolute paths (display
  // only — rewriting journal history would falsify the record).

  /** The stored form of a frozen entry path: relative to the state
   * dir ("frozen/<hash>/...") when the file lives under it, the
   * absolute path otherwise (a frozen copy always lives under the
   * state dir, so the otherwise-branch is defensive only). An
   * already-relative value passes through untouched. */
  private frozenRelPath(entryPath: string): string {
    if (!path.isAbsolute(entryPath)) return entryPath;
    const rel = path.relative(this.stateDir, entryPath);
    return rel.startsWith("..") || path.isAbsolute(rel) ? entryPath : rel;
  }

  /** Resolve a stored frozenPath against the CURRENT state dir.
   * Relative (BRA-85 form) resolves under this state dir. Absolute
   * (legacy form): prefer the frozen/ subtree under this state dir
   * when it exists — a relocated copy must execute from its own
   * frozen copy, not the original's — then the stored path itself
   * when it exists (a non-moved legacy dir), else the rebased path
   * so requireFrozen's loud error names the current location. */
  private resolveFrozenPath(stored: string): string {
    if (!path.isAbsolute(stored)) return path.join(this.stateDir, stored);
    const segs = stored.split(path.sep);
    const idx = segs.lastIndexOf("frozen");
    if (idx < 0) return stored;
    const rebased = path.join(this.stateDir, ...segs.slice(idx));
    if (fs.existsSync(rebased)) return rebased;
    if (fs.existsSync(stored)) return stored;
    return rebased;
  }

  /** Rebase one queue entry read from disk: its frozenPath resolves
   * against the current state dir (relative or legacy absolute).
   * Pure — it never writes; the next queue write persists the
   * rebased (relative-stored) form via writeQueueLocked. The live
   * workflowPath is left untouched by design (see above). */
  private rebaseQueueEntry(e: QueueEntry): QueueEntry {
    if (e.frozenPath) e.frozenPath = this.resolveFrozenPath(e.frozenPath);
    return e;
  }

  /** Rebase one registry entry read from disk: frozenPath as above;
   * snap/out/log to the current workdir when the current-location
   * file exists, else keep the stored path when IT exists, else the
   * current-location path (the loud failure then names it);
   * workflowPath re-rooted only when it names a frozen copy that no
   * longer exists at the stored location (a live author path is
   * left untouched). Pure — the next saveRunEntry persists it. */
  private rebaseRunEntry(e: RunEntry): RunEntry {
    if (e.frozenPath) e.frozenPath = this.resolveFrozenPath(e.frozenPath);
    const p = prefixFor(e.runId);
    for (const key of ["snap", "out", "log"] as const) {
      const ext = key === "snap" ? ".snap" : key === "out" ? ".out" : ".log";
      const current = path.join(this.workdir, p + ext);
      const stored = e[key];
      if (fs.existsSync(current)) e[key] = current;
      else if (stored && fs.existsSync(stored)) e[key] = stored;
      else e[key] = current;
    }
    if (e.workflowPath && !fs.existsSync(e.workflowPath)) {
      const segs = e.workflowPath.split(path.sep);
      const idx = segs.lastIndexOf("frozen");
      if (idx >= 0) {
        const rebased = path.join(this.stateDir, ...segs.slice(idx));
        if (fs.existsSync(rebased)) e.workflowPath = rebased;
      }
    }
    return e;
  }

  /** The frozen copy recorded for a run (in-memory first, then the
   * registry entry, then the queue entry — so a fresh process
   * resuming the run finds it). Null when no copy was recorded
   * (legacy run, pre-BRA-71): the caller falls back to the live
   * workflow path. Throws loudly when a copy IS recorded but its
   * files are gone — falling back to the live file there would
   * silently execute a different source, the exact hazard G9
   * closes. */
  private frozenFor(runId: string): { hash: string; entryPath: string } | null {
    const mem = this.frozenCopies.get(runId);
    if (mem) return this.requireFrozen(mem, runId);
    const reg = this.registry.get(runId);
    if (reg?.frozenHash && reg?.frozenPath) {
      return this.requireFrozen({ hash: reg.frozenHash, entryPath: reg.frozenPath }, runId);
    }
    const q = this.latestQueueEntry(this.readQueue(), runId);
    if (q?.frozenHash && q?.frozenPath) {
      return this.requireFrozen({ hash: q.frozenHash, entryPath: q.frozenPath }, runId);
    }
    // A fork branch runs the parent's frozen closure (its code
    // is the parent's workflow): a run() trap inside a branch
    // (dynamic fanout child branches, slice 7) resolves the
    // child against the parent's frozen entry. Branches started
    // by startBranch inherit the fields directly; this fallback
    // covers a branch registry entry loaded cross-shift that
    // predates the inheritance — parentForkId is
    // "<parentRunId>/fork-<n>".
    if (reg?.parentForkId) {
      const parentRunId = reg.parentForkId.replace(/\/fork-\d+$/, "");
      if (parentRunId && parentRunId !== runId) return this.frozenFor(parentRunId);
    }
    return null;
  }

  private requireFrozen(f: { hash: string; entryPath: string }, runId: string): { hash: string; entryPath: string } {
    // BRA-85: resolve defensively at use as well as at load — a
    // stored path that bypassed the load rebase (or an in-memory
    // entry built before a move) still resolves against the current
    // state dir instead of failing on a stale absolute path.
    const entryPath = this.resolveFrozenPath(f.entryPath);
    if (!fs.existsSync(entryPath)) {
      throw new Error(
        `frozen copy missing for run ${runId}: ${entryPath} (hash ${f.hash.slice(0, 12)}) was deleted — cannot resume the run from its submitted source; re-submit the workflow to start a fresh run`,
      );
    }
    return { hash: f.hash, entryPath };
  }

  /** Record a run's frozen copy + engine version + trap-code pin on
   * its queue entry (if one exists — submit does this at enqueue;
   * startRun does it when it freezes on demand, e.g. the admit
   * path, which enqueues without submitting). */
  private stampQueueEntry(runId: string, fields: { frozenHash?: string; frozenPath?: string; engineVersion?: string; formatIdentity?: string; trapPin?: TrapPin }): void {
    // BRA-82: a read-modify-write — hold the enqueue lock across
    // it so a concurrent submit cannot interleave and lose either
    // the stamp or the new entry.
    this.withQueueLock(() => {
      const q = this.readQueue();
      const e = this.latestQueueEntry(q, runId);
      if (!e) return;
      Object.assign(e, fields);
      this.writeQueue(q);
    });
  }

  /** Refuse loudly to resume a snapshot from a different engine
   * build (G10). Called in runQueue's resume branch, before the
   * snapshot is touched. A run with no recorded version (legacy,
   * pre-BRA-71) has nothing to compare and proceeds — the check
   * only protects runs started after BRA-71. On mismatch the run
   * is marked failed with the version error by runQueue's catch
   * (the blob stays on disk, so restoring the matching engine and
   * re-queueing can still resume it).
   *
   * BRA-132 narrows the gate: the full engine version is provenance,
   * not the gate — the comparison is the snapshot FORMAT identity
   * (see the module-level BRA-132 comment). A logic-only durablets.c
   * change leaves the format identity unchanged, so parked runs
   * resume; a dquickts pin change, a native add, or a native rename
   * changes it and still refuses. The journal event keeps the full
   * recorded/current strings (test-bra71 B1 asserts them) and adds
   * the format identities. */
  private assertEngineVersion(runId: string, reg: RunEntry, q: QueueEntry): void {
    const recordedFull = reg.engineVersion ?? q.engineVersion ?? null;
    const recordedFormat = reg.formatIdentity ?? q.formatIdentity ?? null;
    const currentFull = this.engineVersion();
    // Legacy (pre-BRA-71): nothing was ever recorded — proceed as before.
    if (!recordedFull && !recordedFormat) return;
    // Same engine build — fast path, no probe, no disk cache, no blob read.
    if (recordedFull && recordedFull === currentFull) return;
    // The full strings differ: compare snapshot format identities.
    const current = this.currentFormatIdentity();
    let recorded = recordedFormat;
    let legacySigOnly = false;
    if (!recorded) {
      // Pre-BRA-132 run: no format identity was ever recorded. Two
      // checks, both of which must pass:
      //   (a) Pin — the recorded full version carries it
      //       (`dquickts-<pin>+...`). A pin bump is a deliberate
      //       engine upgrade and refuses even when the signature
      //       happens to be identical: the pin is NOT a signature
      //       input (verified in snap_natives_init), so the
      //       signature alone would NOT catch a pin-only change.
      //       Uncheckable when no full version was recorded
      //       (pre-BRA-71) or the recorded string is an override —
      //       then the signature check below still applies.
      //   (b) Signature — the live snapshot's own header carries
      //       the writing engine's build signature. A native ADD is
      //       caught here (host->native_count is hashed); a RENAME
      //       is not (names were never recorded) — documented limit.
      // No live snapshot on disk: nothing to protect, proceed
      // (same as today's legacy behavior).
      const recordedPin = recordedFull ? (/^dquickts-([0-9a-f]+)\+/.exec(recordedFull)?.[1] ?? null) : null;
      const pinOk = recordedPin === null || recordedPin === readDquicktsPin();
      const sigs = this.readLiveBlobSignatures(runId);
      if (sigs === null) return;
      const cur = splitFormatIdentity(current);
      const sigOk = cur !== null && sigs.every((s) => s.toString(16).padStart(8, "0") === cur.signature);
      if (pinOk && sigOk) return;
      // Fall through to the refusal with a signature-only identity.
      recorded = `snapfmt-${sigs[0].toString(16).padStart(8, "0")}`;
      legacySigOnly = true;
    } else if (recorded === current) {
      return;
    }
    // Mismatch — refuse loudly, as before: the blob stays on disk so
    // restoring the matching engine and re-queueing can still resume
    // the run.
    const recordedDesc = legacySigOnly
      ? `${recorded} (signature only — pre-BRA-132 run, native names were never recorded)`
      : recorded;
    const currentDesc = current.startsWith("override:")
      ? `${current} (override hook — no real format identity)`
      : current;
    const msg =
      `refusing to resume ${runId}: snapshot was written by engine ${recordedFull ?? "(unrecorded)"} (snapshot format ${recordedDesc}) but this host is engine ${currentFull} (snapshot format ${currentDesc}) — resume requires the same snapshot format; restore the ${recordedFull ?? "original"} engine build to resume this run, or start a fresh run`;
    this.journalEvent(runId, {
      event: "engine-version-mismatch",
      runId,
      recorded: recordedFull,
      current: currentFull,
      recordedFormat: recorded,
      currentFormat: current,
    });
    throw new Error(msg);
  }

  // ------------------------------------------- trap-code pin (BRA-89)
  //
  // BRA-71 froze the workflow source, but the code that ANSWERS a
  // run's traps — worker scripts, jobspec prose, the decision
  // model, the adapter itself, exec'd scripts — lives outside the
  // frozen closure and is resolved from the live tree at trap
  // time. A library update could therefore change an in-flight
  // run's answers while its frozenHash/engineVersion still
  // checked out. The pin closes that half of the promise.
  //
  // Direction (b) — hash-pin + loud refusal — chosen over (a)
  // extend-the-frozen-closure, for three reasons. First, one
  // mechanism at one choke point (dispatchTrap) covers all five
  // answer paths — direct spawn, briefing spawn, the mock
  // adapter's live import, the pool jobspec read, and exec'd
  // scripts — with no per-adapter path plumbing: (a) would need
  // the server to serve per-run frozen jobspec content to remote
  // pool workers, a dynamic per-run import in the sync mock
  // adapter, and rewriting workflow exec args at dispatch (which
  // would falsify the journaled arg). Second, it matches the
  // existing BRA-71 G10 pattern: a run whose code changed under
  // it is refused loudly, the blob kept, restore-and-resume
  // possible — the codebase already treats that as the sanctioned
  // response. Third, it is the smaller change, and the pin is
  // checkable from the queue entry alone (no frozen-dir surgery).
  // The price is explicit: a mid-run edit FAILS the run instead
  // of letting it finish on the old code. That is the documented
  // trade — a loud failure naming the file, never a silent change
  // of what the run executes.
  //
  // The check runs in dispatchTrap, before the adapter answers,
  // for job/decide/exec only: sleep/cron/clock are host-owned
  // (no external code), and a gate answer comes from a human, not
  // from code. A trap already dispatched (BRA-75 journal check
  // re-delivers its recorded answer) never re-checks — its answer
  // was already recorded under the pinned code. Legacy runs with
  // no pin proceed unchecked (nothing to compare), like BRA-71's
  // legacy runs.

  /** Resolve one plugin file the way loadAdapter resolves its
   * seam: $AGENTTS_PLUGINS_DIR first (run.sh sets it when the
   * host runs from a scratch copy), then the sibling plugins/
   * dir, then the staged-repo layout. Null when no candidate
   * exists — the caller skips a missing file (a missing adapter
   * file would already have failed loudly at load). */
  private pluginFile(name: string, rel: string): string | null {
    const here = path.dirname(new URL(import.meta.url).pathname);
    const envDir = process.env.AGENTTS_PLUGINS_DIR;
    const candidates = [
      ...(envDir ? [path.resolve(envDir, name, "src", rel)] : []),
      path.resolve(here, "..", "plugins", name, "src", rel),
      path.resolve(here, "..", "..", "agentts-repo", "apps", "agentts", "plugins", name, "src", rel),
    ];
    for (const c of candidates) if (fs.existsSync(c)) return c;
    return null;
  }

  /** The jobspec dir the way the worker server resolves it:
   * $AGENTTS_JOBSPEC_DIR, else the plugins/muse/jobspecs dir next
   * to this file (or under $AGENTTS_PLUGINS_DIR). */
  private jobspecDir(): string {
    if (process.env.AGENTTS_JOBSPEC_DIR) return path.resolve(process.env.AGENTTS_JOBSPEC_DIR);
    const here = path.dirname(new URL(import.meta.url).pathname);
    const envDir = process.env.AGENTTS_PLUGINS_DIR;
    const candidates = [
      ...(envDir ? [path.resolve(envDir, "muse", "jobspecs")] : []),
      path.resolve(here, "..", "plugins", "muse", "jobspecs"),
      path.resolve(here, "..", "..", "agentts-repo", "apps", "agentts", "plugins", "muse", "jobspecs"),
    ];
    for (const c of candidates) if (fs.existsSync(c)) return c;
    return candidates[0];
  }

  /** Compute a run's trap-code pin (see TrapPin for the precise
   * rule). Call AFTER prepareRun: it reads the extraction's job
   * specs and the frozen entry path (workflowPaths holds the
   * frozen path once prepareRun ran on it). The adapter is the
   * live instance that will answer the run's traps — its
   * workerPathFor (when it has one) resolves the run's specs to
   * worker scripts, so a --workers-config override is pinned as
   * submitted, not as defaulted. Files that do not exist are
   * skipped, never pinned as missing: a run whose spec has no
   * jobspec file, or whose adapter has no registry entry for a
   * spec, still dispatches, and the adapter's own loud error
   * fires for an unregistered spec. */
  computeTrapPin(runId: string, adapter: Adapter): TrapPin {
    const here = path.dirname(new URL(import.meta.url).pathname);
    const files: Record<string, string> = {};
    const add = (p: string | null | undefined): void => {
      if (!p) return;
      const abs = path.resolve(p);
      if (!fs.existsSync(abs) || abs in files) return;
      files[abs] = shaFile(abs);
    };
    // 1. The decision model, always (see TrapPin).
    add(path.join(here, "decision-model.ts"));
    // 2. The run adapter's own files (seam + implementation).
    const adapterFiles: Record<string, string[]> = {
      direct: ["adapter.ts", "direct-adapter.ts"],
      briefing: ["adapter.ts"],
      mock: ["adapter.ts", "mock-adapter.ts"],
      muse: ["adapter.ts", "muse-adapter.ts"],
    };
    for (const rel of adapterFiles[adapter.name] ?? ["adapter.ts"]) {
      add(this.pluginFile(adapter.name, rel));
    }
    // The briefing adapter delegates to DirectAdapter (it returns
    // one with its workers registered), so its implementation file
    // is the direct adapter's too.
    if (adapter.name === "briefing") add(this.pluginFile("direct", "direct-adapter.ts"));
    // 3. Worker scripts + jobspec prose, per extracted job spec.
    const extraction = this.extractions.get(runId);
    const specs = extraction
      ? Object.keys(extraction.sites)
          .filter((k) => k.startsWith("job:"))
          .map((k) => k.slice("job:".length))
      : [];
    const workerPathFor = (adapter as unknown as { workerPathFor?: (spec: string) => string | null }).workerPathFor;
    for (const spec of specs) {
      if (typeof workerPathFor === "function") {
        try {
          add(workerPathFor.call(adapter, spec));
        } catch {
          /* a registry read that throws pins nothing — the adapter
             still fails loudly at dispatch for an unregistered spec */
        }
      }
      if (adapter.name === "mock" && spec.startsWith("bugfix-")) {
        add(path.join(here, "..", "workflows", "dogfood", "bugfix-worker.ts"));
      }
      const jobspec = path.join(this.jobspecDir(), `${spec}.md`);
      if (fs.existsSync(jobspec)) add(jobspec);
    }
    // 4. Exec'd scripts the run references: any `workflows/<name>.ts`
    // or `workflows/<subdir>/<name>.ts` (library/ or dogfood/)
    // named in the frozen workflow closure (entry + transitive
    // relative imports, already frozen by BRA-71) is a script the
    // workflow runs via an exec trap (`bun workflows/<subdir>/<name>.ts`,
    // relative to the host cwd — the live file, never the frozen
    // dir). The closure text is the authority: a workflow that
    // never names such a script pins none.
    const frozenEntry = this.workflowPaths.get(runId);
    if (frozenEntry) {
      const repoRoot = path.resolve(here, "..");
      for (const f of collectWorkflowFiles(frozenEntry)) {
        let text: string;
        try {
          text = fs.readFileSync(f, "utf8");
        } catch {
          continue;
        }
        for (const m of text.matchAll(/workflows\/((?:[A-Za-z0-9_.-]+\/)?[A-Za-z0-9_.-]+\.ts)/g)) {
          add(path.join(repoRoot, "workflows", m[1]));
        }
      }
    }
    return { files };
  }

  /** The trap-code pin recorded for a run (in-memory first, then
   * the registry entry, then the queue entry — so a fresh process
   * resuming the run finds it). Null when no pin was recorded
   * (legacy run, pre-BRA-89): the caller proceeds unchecked. */
  private trapPinFor(runId: string): TrapPin | null {
    const mem = this.trapPins.get(runId);
    if (mem) return mem;
    const reg = this.registry.get(runId);
    if (reg?.trapPin) return reg.trapPin;
    const q = this.latestQueueEntry(this.readQueue(), runId);
    if (q?.trapPin) return q.trapPin;
    return null;
  }

  /** Refuse loudly to answer a trap from trap code that changed
   * since submit (BRA-89). Called in dispatchTrap, before the
   * adapter answers. A changed or deleted pinned file journals a
   * trap-code-mismatch event (naming the file and both hashes)
   * and throws — runQueue's catch marks the run failed with this
   * message, and the snapshot blob stays on disk, so restoring
   * the file and re-queueing can still resume the run (the trap
   * was never dispatched, so no answer was recorded under the
   * changed code). */
  private assertTrapPin(runId: string, trapId: string): void {
    const pin = this.trapPinFor(runId);
    if (!pin) return;
    for (const file of Object.keys(pin.files).sort()) {
      const recorded = pin.files[file];
      let current: string | null = null;
      try {
        current = fs.existsSync(file) ? shaFile(file) : null;
      } catch {
        current = null;
      }
      if (current === recorded) continue;
      const msg =
        `refusing to answer trap ${trapId} for run ${runId}: trap-code pin mismatch — ${file} changed since submit ` +
        `(pinned sha256 ${recorded.slice(0, 12)}…, now ${current === null ? "missing" : `sha256 ${current.slice(0, 12)}…`}) — ` +
        `a library update must not change in-flight runs; restore ${file} to its submitted content and re-queue the run, or start a fresh run`;
      this.journalEvent(runId, {
        event: "trap-code-mismatch",
        runId,
        trapId,
        file,
        recorded,
        current,
      });
      throw new Error(msg);
    }
  }

  // ------------------------------------------------------- plugin loading
  /**
   * Load an adapter from apps/agentts/plugins/<name>/src/adapter.ts
   * (a module exporting createAdapter() or a default Adapter).
   * Every adapter name goes through the same plugin seam — there
   * is no built-in short-circuit (BRA-68 removed the last one,
   * "direct"; BRA-53 had already removed "mock"). "mock" loads
   * from plugins/mock/src/adapter.ts, "direct" from
   * plugins/direct/src/adapter.ts, "muse" from
   * plugins/muse/src/adapter.ts. The canned answers live in the
   * implementation file next to each seam
   * (plugins/<name>/src/<name>-adapter.ts), shared by the Host
   * constructor default and the plugin seam — one copy, not two.
   * A name that resolves to no plugin is a loud error, never a
   * silent default.
   */
  static async loadAdapter(name: string, opts?: Record<string, unknown>): Promise<Adapter> {
    const here = path.dirname(new URL(import.meta.url).pathname);
    // $AGENTTS_PLUGINS_DIR (set by run.sh when the host runs from a
    // scratch copy) is a directory containing <name>/src/adapter.ts.
    const envDir = process.env.AGENTTS_PLUGINS_DIR;
    const candidates = [
      ...(envDir ? [path.resolve(envDir, name, "src", "adapter.ts")] : []),
      path.resolve(here, "..", "plugins", name, "src", "adapter.ts"),
      path.resolve(here, "..", "..", "agentts-repo", "apps", "agentts", "plugins", name, "src", "adapter.ts"),
    ];
    for (const c of candidates) {
      if (!fs.existsSync(c)) continue;
      const mod: any = await import(c);
      if (typeof mod.createAdapter === "function") return mod.createAdapter(opts) as Adapter;
      if (mod.default) return mod.default as Adapter;
      throw new Error(`plugin adapter ${c} exports neither createAdapter() nor a default adapter`);
    }
    throw new Error(
      `unknown adapter "${name}" (tried ${candidates.join(", ")})`,
    );
  }

  /** Wire the job-event callback onto an adapter that supports it
   * (BRA-61). The muse adapter reports mid-flight pool transitions
   * through onJobEvent / setJobEventHandler; the host journals each
   * one into the run journal as it arrives (journalEvent is the
   * choke point, so the events carry wallTs like every other
   * journal event). Adapters without the seam (mock, direct) are
   * untouched — the check is structural, not a type import, so the
   * host never depends on the muse adapter's class. */
  private wireJobEvents(adapter: Adapter): void {
    const set = (adapter as any)?.setJobEventHandler;
    if (typeof set !== "function") return;
    set.call(adapter, (ctx: TrapContext, ev: { event: string; jobId: string; spec: string; detail: Record<string, unknown> }) => {
      this.journalEvent(ctx.runId, {
        event: ev.event,
        runId: ctx.runId,
        trapId: ctx.trapId,
        jobId: ev.jobId,
        spec: ev.spec,
        ...ev.detail,
      });
    });
  }

  /** Register this Host's workers-config on an adapter that
   * supports it (BRA-111). Structural, like wireJobEvents: the
   * host never imports the direct adapter's class (layering), so
   * it calls registerWorker only when the adapter has one.
   * Adapters without the seam (mock, muse) are untouched — a
   * workers-config on a non-direct adapter is the caller's loud
   * error (the CLI enforces it), never a silent skip here. A
   * config entry overrides the adapter's default registration
   * for that spec (the trap pin records the override as
   * submitted, not as defaulted). */
  private applyWorkersConfig(adapter: Adapter): void {
    const register = (adapter as any)?.registerWorker;
    if (typeof register !== "function") return;
    for (const [spec, script] of Object.entries(this.workersConfig)) {
      register.call(adapter, spec, script);
    }
  }

  /**
   * Load a full plugin ENGINE class from
   * apps/agentts/plugins/<name>/src/<name>-plugin.ts (the mock plugin
   * is the first: it exports MockPlugin). The host drives it
   * in-process (see runWithPlugin) and mirrors its journals to disk.
   * The CLI's default path uses the host's own disk engine above —
   * the mock plugin's in-memory blob store cannot resume a held gate
   * across processes, and its private store cannot be seeded from
   * disk, so wrapping it as the durable engine is not possible.
   */
  static async loadPlugin(name: string): Promise<any> {
    const here = path.dirname(new URL(import.meta.url).pathname);
    // $AGENTTS_PLUGINS_DIR (set by run.sh when the host runs from a
    // scratch copy) is a directory containing <name>/src/<name>-plugin.ts.
    const envDir = process.env.AGENTTS_PLUGINS_DIR;
    const candidates = [
      ...(envDir ? [path.resolve(envDir, name, "src", `${name}-plugin.ts`)] : []),
      path.resolve(here, "..", "plugins", name, "src", `${name}-plugin.ts`),
      path.resolve(here, "..", "..", "agentts-repo", "apps", "agentts", "plugins", name, "src", `${name}-plugin.ts`),
    ];
    for (const c of candidates) {
      if (!fs.existsSync(c)) continue;
      const mod: any = await import(c);
      const cls = mod.MockPlugin ?? mod.Host ?? mod.default;
      if (typeof cls !== "function") {
        throw new Error(`plugin ${c} exports no plugin class (MockPlugin/Host/default)`);
      }
      return cls;
    }
    throw new Error(`plugin "${name}" not found (tried ${candidates.join(", ")})`);
  }

  /** Drive a loaded plugin engine in-process and mirror its journals
   * to this host's disk journal dir (the swap-test path). */
  async runWithPlugin(plugin: any, workflowPath: string, runId: string): Promise<number> {
    const rc0 = plugin.startRun(workflowPath, runId);
    let rc = plugin.drive(runId);
    if (rc0 === 0) rc = 0;
    try {
      const dir = path.join(this.stateDir, "journals");
      plugin.dumpJournals(dir);
    } catch {
      /* journal mirroring is best-effort on the plugin path */
    }
    return rc;
  }

  // ------------------------------------------------------------- queue
  queuePath(): string {
    return path.join(this.stateDir, "queue.json");
  }
  /** Previous good queue (BRA-77 G5): writeQueue backs the current
   * queue.json up here — atomically, and only when it parses — so a
   * torn or externally corrupted queue.json can be recovered. The
   * backup is at most one write behind the queue. */
  queueBackupPath(): string {
    return path.join(this.stateDir, "queue.json.bak");
  }
  private corruptionLogPath(): string {
    return path.join(this.stateDir, "corruption.log");
  }
  /** Durable corruption log (BRA-77, shared with the WorkerServer
   * since BRA-76 — see corruption.ts). Lazily built: the path needs
   * stateDir, which the constructor sets. */
  private corruptionLogInstance: CorruptionLog | null = null;
  private corruptionLog(): CorruptionLog {
    if (!this.corruptionLogInstance) {
      this.corruptionLogInstance = new CorruptionLog(this.corruptionLogPath());
    }
    return this.corruptionLogInstance;
  }
  /** Record one corrupt-state finding (BRA-77): in the public
   * `corruption` report and, durably, in stateDir/corruption.log
   * (append-only JSONL). Deduped in-process (a journal file can be
   * parsed more than once in one Host's lifetime — a re-run deletes
   * the cached list and the run is driven again, and two run ids
   * can share one file via the prefixFor collision) and across
   * processes (a quarantined line stays in its journal file, so
   * every new Host that first accesses the run re-quarantines it).
   * The in-memory report keeps the record even when the file
   * already holds it — only the file append dedupes across
   * processes. Best-effort: a failure to write the log never
   * fails the load. */
  private recordCorruption(rec: CorruptionRecord): void {
    const key = `${rec.kind}|${rec.file}|${rec.lineNo}|${rec.excerpt}`;
    if (this.corruptionKeys.has(key)) return;
    this.corruptionKeys.add(key);
    this.corruption.push(rec);
    this.corruptionLog().append(rec);
  }
  /** Parse a queue file: the parsed value must be an array of
   * entries, or the file is corrupt. Returns null on any failure
   * (missing file, unparseable JSON, non-array) with the reason. */
  private parseQueueFile(p: string): { queue: QueueEntry[] | null; reason: string | null } {
    if (!fs.existsSync(p)) return { queue: null, reason: "missing" };
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(p, "utf8"));
    } catch (e) {
      return { queue: null, reason: `unparseable JSON (${e instanceof Error ? e.message : String(e)})` };
    }
    if (!Array.isArray(parsed)) return { queue: null, reason: "parsed value is not an array" };
    return { queue: parsed as QueueEntry[], reason: null };
  }
  readQueue(): QueueEntry[] {
    const p = this.queuePath();
    if (!fs.existsSync(p)) return [];
    const { queue, reason } = this.parseQueueFile(p);
    // BRA-85: rebase stored paths against the current state dir, so
    // a relocated copy resumes (see rebaseQueueEntry).
    if (queue) return queue.map((e) => this.rebaseQueueEntry(e));
    // Corrupt queue.json (BRA-77 G5): recover from the backup when
    // it parses, and say so loudly — the recovery is reported
    // (console + corruption.log + lastQueueRecovery), never silent.
    // A backup is at most one write behind, and a slightly stale
    // queue is exactly what the BRA-72 repair re-classifies and the
    // BRA-75 journal check guards against double-dispatch — so
    // recovering here is safe where silently returning [] was not
    // (that dropped every queued run).
    const backup = this.parseQueueFile(this.queueBackupPath());
    if (backup.queue) {
      // Restore the recovered queue atomically. writeQueue would
      // back the corrupt queue.json up first — it only backs up a
      // queue that parses, so the good backup is never clobbered.
      this.writeQueue(backup.queue);
      const at = new Date().toISOString();
      this.lastQueueRecovery = { at, entries: backup.queue.length };
      this.recordCorruption({
        kind: "queue-recovered",
        file: "queue.json",
        lineNo: 0,
        reason: `queue.json is corrupt (${reason}) — recovered ${backup.queue.length} entries from queue.json.bak`,
        excerpt: reason ?? "corrupt",
        at,
      });
      console.warn(
        `CORRUPT QUEUE: queue.json is corrupt (${reason}) — recovered ${backup.queue.length} entries from queue.json.bak; see ${this.corruptionLogPath()}`,
      );
      // BRA-85: rebase the recovered entries too (see above).
      return backup.queue.map((e) => this.rebaseQueueEntry(e));
    }
    // Both files corrupt (or the backup is missing): fail loudly.
    // Never return [] — that silently dropped the whole queue.
    throw new CorruptQueueError(
      `queue.json is corrupt (${reason}) and queue.json.bak is ${backup.reason === "missing" ? "missing" : `also corrupt (${backup.reason})`} — refusing to guess. ` +
        `Inspect ${p} and ${this.queueBackupPath()}, restore a known-good copy, or delete queue.json to start with an empty queue (that drops every queued run).`,
    );
  }
  private writeQueue(q: QueueEntry[]): void {
    // BRA-82: a bare write is still serialized against other
    // processes — when no caller already holds the enqueue lock,
    // take it for the write itself. Callers doing a
    // read-modify-write hold the lock across the whole sequence
    // (see withQueueLock), and the reentrancy depth below makes
    // the nested acquire a no-op instead of a deadlock.
    if (this.queueLockDepth === 0) {
      this.withQueueLock(() => this.writeQueueLocked(q));
      return;
    }
    this.writeQueueLocked(q);
  }
  private writeQueueLocked(q: QueueEntry[]): void {
    // Back the current queue up first — but only when it parses.
    // A corrupt queue.json must never clobber a good backup: the
    // backup is the recovery source, and readQueue depends on it.
    const current = this.parseQueueFile(this.queuePath());
    if (current.queue) {
      atomicWriteFile(this.queueBackupPath(), JSON.stringify(current.queue, null, 2));
    }
    // BRA-85: persist frozenPath state-dir-relative, so a copied or
    // moved state dir stays self-contained (the backup above keeps
    // the previous file verbatim). In-memory entries keep the
    // resolved absolute path — only the stored form is relative.
    const stored = q.map((e) =>
      e.frozenPath ? { ...e, frozenPath: this.frozenRelPath(e.frozenPath) } : e,
    );
    atomicWriteFile(this.queuePath(), JSON.stringify(stored, null, 2));
  }
  /** Enqueue a workflow run (plugin-internal dispatch queue).
   * BRA-82: the read-modify-write runs under the enqueue lock —
   * two concurrent submits each read the same queue and the
   * second write used to overwrite the first, losing an entry
   * (last writer wins). The lock makes the whole sequence atomic
   * across processes.
   * Defect 20: a runId that already completed (done/failed) may
   * NOT be re-submitted. The refusal is loud (HostRefusalError,
   * surfaced by the CLI as REFUSED:) and names the completed run.
   * The completed run's report is settled — a re-submit would make
   * the report ambiguous — so re-drive with carryForwardResume, or
   * submit a fresh runId. (The original rationale — that a
   * first-match lookup would find the completed entry and a new
   * queued entry would never dispatch — is superseded by defect
   * 25: entry resolution is now the most recent entry, see
   * latestQueueEntry.) A cancelled runId MAY still be
   * re-submitted (see cancelWorkflowRun): the old cancel does not
   * stick to the new run (a fresh lifecycle "started" event
   * starts a fresh status segment).
   * Defect 25: the entry for a runId is its most recent one
   * (latestQueueEntry) — a cancelled entry kept first no longer
   * shadows the re-queued entry, which dispatches and reports as
   * the live run.
   * Slice 9: with an idempotencyKey, a duplicate submit (same
   * key, same request fingerprint) returns the existing entry
   * flagged idempotentDuplicate instead of enqueueing — one
   * key, one run, in any status. Same key, different request
   * is a named conflict refusal. The check is first inside the
   * queue lock, so concurrent duplicates still create one run
   * and a retry cancels nothing. */
  enqueue(workflowPath: string, runId: string, opts: { adapter?: string; taskId?: string; priority?: number; launchedBy?: string; owner?: string; keep?: boolean; input?: unknown; frozenHash?: string; frozenPath?: string; engineVersion?: string; trapPin?: TrapPin; tokensEst?: number; splittable?: boolean; costBudget?: RunCostBudget; forkedFrom?: { runId: string; trapOrdinal: number }; replayOf?: { runId: string }; chatWorkflow?: { hash: string; title: string; gated: boolean }; automation?: AutomationProvenance; asset?: AssetProvenance; child?: ChildProvenance; schedule?: ScheduleProvenance; concurrencyGroup?: string; cancelInProgress?: boolean; idempotencyKey?: string; runIdWasExplicit?: boolean; searchAttributes?: SearchAttributes; continuedFrom?: ContinuedFromProvenance; carriedRunState?: RunState; namespace?: string; pool?: string; webhook?: WebhookProvenance; deadline?: RunDeadline; durability?: DurabilityMode; workflowRef?: WorkflowRefProvenance; workflowRegistryDir?: string } = {}): QueueEntry {
    // Run-level cost budget (backlog slice 4): validate the cap
    // before anything is written — a garbage cap refused named at
    // submit, never silently dropped (a dropped cap is an
    // uncapped run the submitter believes is capped).
    const costBudget = opts.costBudget !== undefined ? validateRunCostBudget(opts.costBudget) : undefined;
    // Concurrency group (backlog slice 8): same discipline — a
    // garbage group (or cancel-in-progress with no group) is
    // refused named before anything is written or cancelled.
    const concurrencyGroup = validateConcurrencyGroup(opts.concurrencyGroup, opts.cancelInProgress);
    const cancelInProgress = concurrencyGroup !== undefined && opts.cancelInProgress === true;
    // Idempotency key (backlog slice 9): same discipline — a
    // garbage key is refused named before anything is written.
    // The fingerprint names the REQUEST: frozen workflow
    // content (the path only when no frozen copy exists, i.e.
    // a direct enqueue), the validated input, and the execution
    // options. launchedBy/owner are provenance, excluded on
    // purpose — a retry from a different session is the same
    // request and must return the existing run, not conflict.
    // engineVersion/trapPin are excluded too: retrying after an
    // upgrade returns the original run, never a conflict.
    const idempotencyKey = validateIdempotencyKey(opts.idempotencyKey);
    // Durability mode (slice 6): same discipline — an
    // unknown mode refused named before anything is written.
    const durability = validateDurabilityMode(opts.durability);
    // Slice 7: same discipline for workflow-ref provenance.
    const workflowRef = validateWorkflowRefProvenance(opts.workflowRef);
    // Search attributes (slice 19): same discipline — a
    // garbage attribute map is refused named before
    // anything is written, never silently dropped (a
    // dropped attribute is a run search cannot find).
    // Namespace (slice 20): a run lands in the Host's
    // namespace, period. An explicit opts.namespace naming
    // another one is a caller bug (or a cross-project start
    // attempt) — refused named before anything is written;
    // there is no cross-namespace submit.
    if (opts.namespace !== undefined && validateNamespaceName(opts.namespace) !== this.namespace) {
      throw new NamespaceRefusal(
        `namespace refused: this host operates in namespace ${JSON.stringify(this.namespace)} and cannot submit into ${JSON.stringify(opts.namespace)} — nothing submitted`,
      );
    }
    let searchAttributes: SearchAttributes | undefined;
    try {
      searchAttributes = validateSearchAttributes(opts.searchAttributes, "submit");
    } catch (e) {
      if (e instanceof SearchAttributeRefusal) throw new HostRefusalError(e.message);
      throw e;
    }
    if (searchAttributes && !Object.keys(searchAttributes).length) {
      searchAttributes = undefined;
    }
    let idempotencyFingerprint: string | undefined;
    if (idempotencyKey !== undefined) {
      const material = {
        v: 1,
        workflow: opts.frozenHash
          ? { frozenHash: opts.frozenHash }
          : { path: path.resolve(workflowPath) },
        adapter: opts.adapter ?? this.adapter.name,
        hasInput: opts.input !== undefined,
        input: opts.input ?? null,
        taskId: opts.taskId ?? null,
        keep: opts.keep === true,
        priority: opts.priority ?? null,
        tokensEst: opts.tokensEst ?? null,
        splittable: opts.splittable === true,
        costBudget: costBudget ?? null,
        concurrencyGroup: concurrencyGroup ?? null,
        cancelInProgress,
        forkedFrom: opts.forkedFrom ?? null,
        replayOf: opts.replayOf ?? null,
        chatWorkflow: opts.chatWorkflow ?? null,
        automation: opts.automation ?? null,
        asset: opts.asset ?? null,
        child: opts.child ?? null,
        schedule: opts.schedule ?? null,
        searchAttributes: searchAttributes ?? null,
        continuedFrom: opts.continuedFrom ?? null,
        carriedRunState: opts.carriedRunState ?? null,
        pool: opts.pool ?? null,
        webhook: opts.webhook ?? null,
        deadline: opts.deadline ?? null,
        // Slice 6: the durability tradeoff is part of the
        // request — a same-key retry naming a different mode
        // is a different request, never a silent duplicate.
        durability: durability ?? null,
        // Slice 7: the pinned ref + declared schemas are
        // part of the request — a same-key retry under a
        // different ref/version is a different request.
        workflowRef: workflowRef ?? null,
        // Slice 20: keys are scoped per namespace, so the
        // fingerprint names it too (a same-key submit in
        // another namespace never even reaches this compare —
        // the lookup below is namespace-scoped).
        namespace: this.namespace,
      };
      try {
        // JSON-clean check first: stableStringify would recurse
        // forever on a circular input; a keyed request that
        // cannot be fingerprinted is refused, never guessed at.
        JSON.stringify(material);
      } catch {
        throw new HostRefusalError(
          `idempotency-key refused: the request for key ${JSON.stringify(idempotencyKey)} is not JSON-clean and cannot be fingerprinted — nothing submitted`,
        );
      }
      idempotencyFingerprint = crypto
        .createHash("sha256")
        .update(stableStringify(material))
        .digest("hex");
    }
    return this.withQueueLock(() => {
    const q = this.readQueue();
    // Idempotent duplicate (slice 9): checked FIRST inside the
    // queue lock — before the duplicate-runId guard, defect 20,
    // the token-budget check, and any cancel-in-progress
    // supersede — so a retry returns the existing run in
    // whatever status it reached, is never refused for being a
    // re-submit, and cancels nothing (a retried superseder must
    // not cancel the run that superseded IT). The lock is the
    // atomic point: two concurrent submits with one key create
    // exactly one entry; the loser returns the winner's run.
    // Same key with a DIFFERENT request (fingerprint mismatch,
    // or an explicitly requested runId that is not the existing
    // run's) is a conflict: refused named, nothing enqueued,
    // nothing cancelled — returning the wrong run silently is
    // the failure the fingerprint exists to prevent. An
    // auto-generated runId (runIdWasExplicit false, set by
    // submit) never conflicts: the existing run's id is the
    // answer. A stored keyed entry with no fingerprint (hand-
    // edited queue) cannot be verified as the same request, so
    // it conflicts too — fail closed.
    if (idempotencyKey !== undefined) {
      const existing = q.find((e) => e.idempotencyKey === idempotencyKey && this.inNamespace(e));
      if (existing) {
        if (existing.idempotencyFingerprint !== idempotencyFingerprint) {
          throw new HostRefusalError(
            `idempotency-key conflict: key ${JSON.stringify(idempotencyKey)} was already submitted as run ${existing.runId} with a different request (workflow/input/options differ) — nothing submitted; use a fresh key for a fresh run`,
          );
        }
        if (opts.runIdWasExplicit !== false && runId !== existing.runId) {
          throw new HostRefusalError(
            `idempotency-key conflict: key ${JSON.stringify(idempotencyKey)} was already submitted as run ${existing.runId}, but this submit explicitly requested runId ${runId} — nothing submitted; drop --run-id to get the existing run, or use a fresh key`,
          );
        }
        return { ...existing, idempotentDuplicate: true as const };
      }
    }
    const liveSameId = q.find((e) => e.runId === runId && (e.status === "queued" || e.status === "running" || e.status === "held"));
    if (liveSameId) {
      // Slice 20: runIds are globally unique (journals/blobs
      // key on them), but a collision with another
      // namespace's run confirms nothing about it — no
      // status, no namespace, just already-exists.
      if (!this.inNamespace(liveSameId)) {
        throw new HostRefusalError(
          `run ${runId} already exists — runIds are unique across namespaces; pick a fresh runId. Nothing submitted.`,
        );
      }
      throw new Error(`run ${runId} is already queued/running/held`);
    }
    // Defect 20: refuse a same-runId re-submit after completion.
    // A done/failed entry stays in the queue forever, and the
    // completed run's report is settled — a re-submit would make
    // the report ambiguous. Refuse loudly here, at submit time,
    // before anything is written: no queued entry is ever
    // created, so a driver can never mistake the old report for
    // a re-drive's outcome. Cancelled stays allowed (see the
    // enqueue doc): a cancelled runId may be re-submitted and
    // starts fresh.
    const terminal = q.find((e) => e.runId === runId && (e.status === "done" || e.status === "failed"));
    if (terminal && !this.inNamespace(terminal)) {
      throw new HostRefusalError(
        `run ${runId} already exists — runIds are unique across namespaces; pick a fresh runId. Nothing submitted.`,
      );
    }
    if (terminal) {
      throw new HostRefusalError(
        `run ${runId} already ${terminal.status} — cannot re-submit a completed runId (the completed run's report is settled — a re-submit would make the report ambiguous). Re-drive with carryForwardResume, or submit a fresh runId.`,
      );
    }
    // BRA-169: per-workflow token budget, enforced at dispatch.
    // The check runs here, inside the enqueue lock, after the
    // duplicate / defect-20 guards and before anything is written:
    // a refusal throws and no entry is ever created; a hold
    // enqueues the entry with status "held" and the numbers on
    // it. The workflow key is the workflowPath as submitted,
    // resolved — the same key the ledger and the audit use, so
    // the entry, the ledger, and the budgets agree. A garbage
    // caller estimate throws out of the check (loud, before
    // anything is written) — never silently substituted.
    const budgetCheck = checkDispatchBudget(this.stateDir, {
      workflow: path.resolve(workflowPath),
      ...(opts.tokensEst !== undefined ? { estimatedTokens: opts.tokensEst } : {}),
      splittable: opts.splittable ?? false,
    });
    if (
      budgetCheck.verdict === "refused-no-budget" ||
      budgetCheck.verdict === "split" ||
      budgetCheck.verdict === "escalated"
    ) {
      throw new HostRefusalError(`token-budget: ${budgetCheck.detail}`);
    }
    const holdVerdict =
      budgetCheck.verdict === "held"
        ? ("held" as const)
        : budgetCheck.verdict === "unknown-cost"
          ? ("unknown-cost" as const)
          : null;
    const holdBudget = budgetCheck.budget;
    const budgetHold =
      holdVerdict !== null && holdBudget !== null
        ? {
            workflow: budgetCheck.workflow,
            budget: holdBudget,
            expected: budgetCheck.expected,
            expectedSource: budgetCheck.expectedSource,
            verdict: holdVerdict,
            reason: budgetCheck.reason,
            detail: budgetCheck.detail,
            heldAt: new Date().toISOString(),
          }
        : undefined;
    // Concurrency pool (next-slices slice 1): resolve the
    // run's pool inside the lock, before anything is written —
    // explicit --pool (must exist, be enabled, and match its
    // workflow-type binding) or the type-bound pool for this
    // workflow, joined automatically. A refusal here enqueues
    // nothing and cancels nothing.
    const pool = this.resolvePoolForSubmit(workflowPath, opts.pool);
    const entry: QueueEntry = {
      runId,
      workflowPath: path.resolve(workflowPath),
      adapter: opts.adapter ?? this.adapter.name,
      status: holdVerdict !== null ? "held" : "queued",
      ...(opts.taskId ? { taskId: opts.taskId } : {}),
      ...(opts.launchedBy ? { launchedBy: opts.launchedBy } : {}),
      ...(opts.owner ? { owner: opts.owner } : {}),
      ...(this.namespace !== DEFAULT_NAMESPACE ? { namespace: this.namespace } : {}),
      ...(opts.keep ? { keep: true } : {}),
      ...(typeof opts.priority === "number" ? { priority: opts.priority } : {}),
      ...(opts.input !== undefined ? { input: opts.input } : {}),
      ...(opts.frozenHash ? { frozenHash: opts.frozenHash } : {}),
      ...(opts.frozenPath ? { frozenPath: opts.frozenPath } : {}),
      ...(opts.engineVersion ? { engineVersion: opts.engineVersion } : {}),
      ...(opts.trapPin ? { trapPin: opts.trapPin } : {}),
      ...(opts.forkedFrom ? { forkedFrom: opts.forkedFrom } : {}),
      ...(opts.replayOf ? { replayOf: opts.replayOf } : {}),
      ...(opts.chatWorkflow ? { chatWorkflow: opts.chatWorkflow } : {}),
      ...(opts.automation ? { automation: opts.automation } : {}),
      ...(opts.asset ? { asset: opts.asset } : {}),
      ...(opts.child ? { child: opts.child } : {}),
      ...(opts.schedule ? { schedule: opts.schedule } : {}),
      ...(opts.webhook ? { webhook: opts.webhook } : {}),
      ...(opts.deadline ? { deadline: opts.deadline } : {}),
      ...(durability ? { durability } : {}),
      ...(workflowRef ? { workflowRef } : {}),
      ...(opts.workflowRegistryDir ? { workflowRegistryDir: opts.workflowRegistryDir } : {}),
      ...(searchAttributes ? { searchAttributes } : {}),
      ...(opts.continuedFrom ? { continuedFrom: opts.continuedFrom } : {}),
      ...(opts.carriedRunState && Object.keys(opts.carriedRunState).length
        ? { carriedRunState: opts.carriedRunState }
        : {}),
      ...(pool ? { pool } : {}),
      ...(costBudget ? { costBudget } : {}),
      ...(budgetHold ? { budgetHold } : {}),
      ...(concurrencyGroup ? { concurrencyGroup } : {}),
      ...(cancelInProgress ? { cancelInProgress: true as const } : {}),
      ...(idempotencyKey ? { idempotencyKey, idempotencyFingerprint } : {}),
      enqueuedAt: new Date().toISOString(),
    };
    // Concurrency groups, cancel-in-progress (backlog slice 8):
    // submitting into a group with cancel-in-progress supersedes
    // every older live run in the group — queued, running, or
    // held (a held gate/cost-park/budget-hold is still in
    // progress; leaving it would park a decision nobody should
    // answer). The flip is the BRA-211 flag: a running victim's
    // driver stops it at the next step boundary, a queued/held
    // victim never drives again. This runs INSIDE the enqueue
    // lock, after every refusal above (duplicate runId, defect
    // 20, token-budget) and in the same queue write as the new
    // entry, so a refused submit cancels nothing and no process
    // can observe the new run queued beside a still-live older
    // one. Terminal runs (done/failed/cancelled) are untouched —
    // a settled report is never rewritten — and the new run
    // never cancels itself (same-runId live entries already
    // refused above; a cancelled same-runId entry is terminal).
    // Authority: naming the group IS the authority (GitHub
    // Actions semantics) — the supersede does not check the
    // victim's owner/launcher the way manual cancel does, but
    // the journal record names both sides so it is never silent.
    const superseded: { entry: QueueEntry; previousStatus: string }[] = [];
    if (cancelInProgress && concurrencyGroup) {
      for (const e of q) {
        if (e.runId === runId || e.concurrencyGroup !== concurrencyGroup) continue;
        // Slice 20: groups are per-namespace lanes — a
        // same-named group in another project is a different
        // lane and is never superseded from here.
        if (!this.inNamespace(e)) continue;
        if (e.status !== "queued" && e.status !== "running" && e.status !== "held") continue;
        superseded.push({ entry: e, previousStatus: e.status });
        e.status = "cancelled";
        e.cancelReason =
          `superseded by run ${runId} in concurrency group ${JSON.stringify(concurrencyGroup)} (cancel-in-progress)`;
        e.supersededBy = { runId, group: concurrencyGroup };
        // A cancelled run is not parked: drop the park records so
        // query/inbox never present it as awaiting a decision.
        delete e.costPark;
        delete e.budgetHold;
        delete e.heartbeatPark;
      }
      if (superseded.length) entry.supersededRunIds = superseded.map((s) => s.entry.runId);
    }
    q.push(entry);
    this.writeQueue(q);
    // Slice 6: stamp the mode memo from the landed entry, so
    // this process journals the new run (and any supersede
    // victims, resolved from their own entries) under the
    // right mode without a queue re-read.
    this.durabilityByRoot.set(runId.split("/")[0], durability ?? "sync");
    // Journal each supersede after the queue write (the flag is
    // the contract; the journal is the named record), still
    // inside the lock so a concurrent submit cannot interleave.
    for (const s of superseded) {
      this.journalEvent(s.entry.runId, {
        event: "run-cancelled",
        runId: s.entry.runId,
        reason: s.entry.cancelReason,
        trigger: "concurrency-cancel-in-progress",
        group: concurrencyGroup,
        supersededBy: runId,
        previousStatus: s.previousStatus,
        ...(opts.launchedBy ? { cancelledBy: opts.launchedBy } : {}),
        ...(s.entry.launchedBy ? { launchedBy: s.entry.launchedBy } : {}),
        ...(s.entry.owner ? { owner: s.entry.owner } : {}),
      });
      // Slice 11: a superseded run is a cancelled run — its
      // lifecycle event fires automation rules like a manual
      // cancel. notifyEvent defers firing while the queue lock
      // is held, so the triggered submit cannot interleave with
      // this enqueue's write.
      this.notifyEvent("run-cancelled", {
        runId: s.entry.runId,
        detail: { reason: s.entry.cancelReason, trigger: "concurrency-cancel-in-progress", supersededBy: runId },
      });
    }
    // Slice 13: a superseded parent has closed — its detached
    // children's parent-close policies apply in the same
    // enqueue (queue lock is reentrant per-process), so no
    // process observes the superseder queued beside a child
    // that should have been terminated.
    for (const s of superseded) {
      this.applyParentClosePolicy(s.entry.runId, "cancelled");
    }
    return entry;
    });
  }

  /** Release a token-budget-held queue entry (BRA-169): re-check
   * the workflow's budget fresh (ledger + budgets as they stand
   * now) and flip held -> queued only when the run now fits. The
   * release is the answer to "a held run is not a failed run, and
   * it must not starve" — without it a held entry could never run
   * again. Throws loudly (HostRefusalError) when the entry is not
   * budget-held, or when the re-check still does not allow it
   * (still over budget, still unknown cost, or still no budget) —
   * the numbers name what is still blocking. Clearing the hold is
   * part of the flip: a released entry carries no budgetHold, so
   * a later hold is a fresh decision, not a stale one. A budget
   * recorded or raised after the hold, token reporting arriving
   * for the workflow, or the budgets file removed (disarming
   * enforcement) are the ways a hold clears. An estimate helps
   * only a NEW runId: releaseBudgetHold takes no estimate, and
   * the duplicate guard refuses re-submit of a held runId. */
  releaseBudgetHold(runId: string): QueueEntry {
    return this.withQueueLock(() => {
      const q = this.readQueue();
      const entry = this.latestQueueEntry(q, runId);
      if (!entry || !this.inNamespace(entry)) {
        throw new HostRefusalError(`token-budget: no queue entry for run ${runId} — nothing to release`);
      }
      if (entry.status !== "held" || !entry.budgetHold) {
        throw new HostRefusalError(
          `token-budget: run ${runId} is not budget-held (status ${entry.status}) — only a budget-held entry can be released`,
        );
      }
      const recheck = checkDispatchBudget(this.stateDir, { workflow: entry.budgetHold.workflow });
      if (recheck.verdict !== "allow") {
        throw new HostRefusalError(`token-budget: run ${runId} still does not fit — ${recheck.detail}`);
      }
      entry.status = "queued";
      delete entry.budgetHold;
      this.writeQueue(q);
      return entry;
    });
  }

  // ------------------------------------- run-level cost budget (slice 4)
  //
  // The per-run cap, distinct from BRA-169's per-workflow
  // expected-cost check at enqueue and BRA-49's pool-wide quotas:
  // THIS run may spend at most maxTokens / maxWallMs, enforced
  // before each fresh trap dispatch in driveStepOnce. A dispatch
  // that would cross the cap is refused named (costParkFor) and
  // the run parks held — snapshot intact at the trap, not failed —
  // until an agent raises the cap (setRunCostBudget / `agentts
  // budget`), which re-checks the pending trap and re-queues only
  // when it now fits. Usage is journal-derived (runCostUsage), so
  // the park, the query, and the release all read the same numbers
  // in any process (cross-shift). A trap that itself crosses the
  // cap (actuals over the estimate, a long exec) cannot be
  // un-spent: the park lands at the NEXT dispatch, and a run whose
  // final trap crosses completes with the overage visible in
  // query usage. Residuals, named: combinator-branch and child-run
  // traps dispatch under their own runIds and are not charged to
  // the parent (the parent's run trap wallMs does include the
  // child's drive); a job/decide trap with no declared tokensEst
  // and no reported actuals is unknown token cost — it dispatches
  // while usage is under the cap and parks once usage reaches it.

  /** A run's cost usage from its journal: trap-dispatched events
   * deduped by trapId (last wins), fork-seed replays excluded.
   * Tokens: the answer's reported actuals when present, else the
   * declared tokensEst recorded on the event, else unknown
   * (neither count). Wall: summed dispatch wallMs. */
  runCostUsage(runId: string): RunCostUsage {
    const byTrap = new Map<string, any>();
    for (const e of this.journal(runId)) {
      if (e.event !== "trap-dispatched" || e.forkSeed === true) continue;
      if (typeof e.trapId === "string") byTrap.set(e.trapId, e);
    }
    const usage: RunCostUsage = {
      tokens: 0,
      tokensReportedTraps: 0,
      tokensDeclaredTraps: 0,
      trapsDispatched: byTrap.size,
      wallMs: 0,
    };
    for (const e of byTrap.values()) {
      if (typeof e.wallMs === "number" && Number.isFinite(e.wallMs) && e.wallMs > 0) {
        usage.wallMs += e.wallMs;
      }
      const reported = e.result?.tokens;
      if (typeof reported === "number" && Number.isFinite(reported) && reported >= 0) {
        usage.tokens += reported;
        usage.tokensReportedTraps += 1;
      } else if (typeof e.tokensEst === "number" && Number.isFinite(e.tokensEst) && e.tokensEst >= 0) {
        usage.tokens += e.tokensEst;
        usage.tokensDeclaredTraps += 1;
      }
    }
    return usage;
  }

  /** Would dispatching this trap cross the run's cost cap? Returns
   * the park record when it would, null when it fits (or no cap).
   * Pure read: journal + the given budget; writes nothing. */
  private costParkFor(runId: string, budget: RunCostBudget, trapEv: any): CostPark | null {
    const usage = this.runCostUsage(runId);
    const arg = trapEv.arg ?? {};
    const nextTokensEst =
      typeof arg.tokensEst === "number" && Number.isFinite(arg.tokensEst) && arg.tokensEst >= 0
        ? arg.tokensEst
        : null;
    const breaches: string[] = [];
    if (budget.maxTokens !== undefined) {
      if (usage.tokens > budget.maxTokens) {
        breaches.push(`tokens ${usage.tokens} already exceeds maxTokens ${budget.maxTokens}`);
      } else if (nextTokensEst !== null && usage.tokens + nextTokensEst > budget.maxTokens) {
        breaches.push(
          `tokens ${usage.tokens} + next declared tokensEst ${nextTokensEst} exceeds maxTokens ${budget.maxTokens}`,
        );
      } else if (
        nextTokensEst === null &&
        (trapEv.type === "job" || trapEv.type === "decide") &&
        usage.tokens >= budget.maxTokens
      ) {
        breaches.push(
          `tokens ${usage.tokens} at maxTokens ${budget.maxTokens} and the next ${trapEv.type} trap declares no tokensEst (unknown token cost)`,
        );
      }
    }
    if (budget.maxWallMs !== undefined) {
      if (usage.wallMs >= budget.maxWallMs) {
        breaches.push(`trap wallMs ${usage.wallMs} at/over maxWallMs ${budget.maxWallMs}`);
      } else if (
        trapEv.type === "sleep" &&
        this.clockMode === "real" &&
        typeof arg.ms === "number" &&
        usage.wallMs + arg.ms > budget.maxWallMs
      ) {
        breaches.push(
          `trap wallMs ${usage.wallMs} + declared sleep ${arg.ms}ms exceeds maxWallMs ${budget.maxWallMs}`,
        );
      }
    }
    if (!breaches.length) return null;
    const caps = [
      budget.maxTokens !== undefined ? `maxTokens ${budget.maxTokens}` : null,
      budget.maxWallMs !== undefined ? `maxWallMs ${budget.maxWallMs}` : null,
    ].filter(Boolean).join(", ");
    return {
      reason: "cost-budget-exceeded",
      detail:
        `COST BUDGET PARKED run ${runId} at trap ${trapEv.trapId} (${trapEv.type}): ${breaches.join("; ")} ` +
        `(usage tokens ${usage.tokens} [${usage.tokensReportedTraps} reported, ${usage.tokensDeclaredTraps} declared traps], ` +
        `wallMs ${usage.wallMs}, ${usage.trapsDispatched} traps dispatched; cap ${caps}) — dispatch refused, ` +
        `run parked held (not failed); raise with: agentts budget ${runId}` +
        `${budget.maxTokens !== undefined ? " --max-tokens N" : ""}${budget.maxWallMs !== undefined ? " --max-wall-ms N" : ""}` +
        ` --state-dir ${this.stateDir}, then queue run`,
      trapId: trapEv.trapId,
      type: trapEv.type,
      budget,
      usage,
      nextTokensEst,
      parkedAt: new Date().toISOString(),
    };
  }

  /** Set/raise a run's cost cap (backlog slice 4) — the agent's
   * answer to a cost park, and a way to cap a queued run before it
   * drives. Merges over the existing cap (raising one dimension
   * keeps the other). When the run is cost-parked, the pending
   * trap is re-checked against the new cap: fits -> park cleared,
   * held -> queued; still over -> the park record is refreshed
   * with the new numbers and the run stays held (the raise is
   * applied and reported, never silently dropped). Unknown or
   * terminal runs refuse named, nothing changed. Does NOT drive. */
  setRunCostBudget(
    runId: string,
    budget: RunCostBudget,
  ): { runId: string; status: string; costBudget: RunCostBudget; usage: RunCostUsage; costPark: CostPark | null } {
    const validated = validateRunCostBudget(budget);
    return this.withQueueLock(() => {
      const q = this.readQueue();
      const entry = this.latestQueueEntry(q, runId);
      if (!entry || !this.inNamespace(entry)) {
        throw new HostRefusalError(`cost-budget refused: no run ${runId} in ${this.stateDir} — nothing changed`);
      }
      if (entry.status === "done" || entry.status === "failed" || entry.status === "cancelled") {
        throw new HostRefusalError(
          `cost-budget refused: run ${runId} is ${entry.status} — a settled run's cap cannot change; nothing changed`,
        );
      }
      const merged: RunCostBudget = { ...(entry.costBudget ?? {}), ...validated };
      entry.costBudget = merged;
      let released = false;
      if (entry.costPark) {
        const trapEv = this.lastTrap(runId);
        const park = trapEv ? this.costParkFor(runId, merged, trapEv) : null;
        if (park) {
          entry.costPark = park;
          entry.status = "held";
        } else {
          delete entry.costPark;
          entry.status = "queued";
          released = true;
        }
      }
      this.writeQueue(q);
      this.pendingCostPark.delete(runId);
      if (this.journal(runId).length > 0) {
        this.journalEvent(runId, {
          event: "cost-budget-updated",
          runId,
          budget: merged,
          released,
          status: entry.status,
        });
      }
      return {
        runId,
        status: entry.status,
        costBudget: merged,
        usage: this.runCostUsage(runId),
        costPark: entry.costPark ?? null,
      };
    });
  }

  // ------------------------------------------- enqueue lock (BRA-82)
  /** The enqueue lock: a SEPARATE lock from the driver lock, and
   * deliberately so. The driver lock is held for a whole `queue
   * run` drive (minutes to hours); sharing it would serialize
   * submits against long drives and make a submit fail outright
   * whenever a driver is live — the exact failure BRA-82's
   * reproduction hits (concurrent submit during a live drive).
   * The enqueue lock is a brief critical section instead: one
   * queue read-modify-write (enqueue, repair, a status flip, a
   * stamp, a gate re-queue), milliseconds, held only for that
   * sequence and released immediately.
   *
   * Same mkdir-atomic pattern as the driver lock (BRA-72): the
   * lock is a directory `<stateDir>/queue.lock/` holding
   * `holder.json` {pid, startedAt, command}. No heartbeat — a
   * critical section is bounded milliseconds, so there is nothing
   * to refresh; liveness is the holder pid plus the lock's age.
   * A lock is STALE when its holder pid is dead (a crashed submit
   * leaves exactly this behind) or when a live pid has held it
   * longer than ENQUEUE_LOCK_STALE_MS (a stopped/wedged holder —
   * see the constant's comment for the accepted residual risk).
   * A stale lock is broken by the next acquirer and the submit
   * proceeds; a live lock makes the acquirer WAIT (poll every
   * ENQUEUE_LOCK_POLL_MS, up to ENQUEUE_LOCK_WAIT_MS) and then
   * refuse loudly — a submit waits briefly, it never fails fast
   * on contention and never wedges the queue forever.
   *
   * Lock order is driver lock (outer) -> enqueue lock (inner):
   * runQueue and repair hold the driver lock for the drive and
   * take the enqueue lock briefly per queue write; enqueue takes
   * only the enqueue lock, never the driver lock — so no cycle,
   * and a submit waiting briefly on the enqueue lock is never
   * mistaken for a stuck driver (the driver lock is untouched
   * by submits). Reentrancy is per-process (queueLockDepth): a
   * nested acquire in the same process is a no-op, so writeQueue
   * can auto-lock a bare write without deadlocking inside a
   * withQueueLock block. */
  private queueLockDepth = 0;
  /** Lifecycle events whose automation firing is deferred until
   * the queue lock is released (slice 11): an event emitted
   * inside a queue-lock critical section (a concurrency-group
   * supersede cancel) must not submit the triggered run until
   * the section's write is durable and the lock is free. */
  private pendingAutomationEvents: Array<{
    type: SystemEventType;
    detail: { runId?: string; jobId?: string; trapId?: string; detail?: unknown };
  }> = [];
  private queueLockDir(): string {
    return path.join(this.stateDir, "queue.lock");
  }
  /** Is the queue lock in `dir` live, stale (dead holder pid), or
   * stale with a live pid (held past ENQUEUE_LOCK_STALE_MS)? */
  private inspectQueueLock(dir: string): "live" | "stale" | "stale-live-pid" {
    const holder = this.readLockHolder(dir);
    if (!holder) {
      // No holder record: a holder may be mid-write (it just
      // created the dir). Young = live, old = stale.
      let ageMs = Number.POSITIVE_INFINITY;
      try {
        ageMs = Date.now() - fs.statSync(dir).mtimeMs;
      } catch {
        return "stale";
      }
      return ageMs > ENQUEUE_LOCK_EMPTY_GRACE_MS ? "stale" : "live";
    }
    let alive = false;
    try {
      process.kill(holder.pid, 0);
      alive = true;
    } catch (e: any) {
      if (e?.code === "ESRCH") alive = false;
      else if (e?.code === "EPERM") alive = true; // exists, cannot signal
      else throw e;
    }
    if (!alive) return "stale";
    let ageMs = Number.POSITIVE_INFINITY;
    try {
      ageMs = Date.now() - fs.statSync(dir).mtimeMs;
    } catch {
      return "stale";
    }
    return ageMs > ENQUEUE_LOCK_STALE_MS ? "stale-live-pid" : "live";
  }
  /** Acquire the enqueue lock, BLOCKING: wait while a live holder
   * holds it, break a stale one and retry. Throws
   * HostRefusalError after ENQUEUE_LOCK_WAIT_MS of waiting. */
  acquireQueueLock(): void {
    if (this.queueLockDepth > 0) {
      this.queueLockDepth++;
      return;
    }
    const dir = this.queueLockDir();
    const deadline = Date.now() + ENQUEUE_LOCK_WAIT_MS;
    for (;;) {
      try {
        fs.mkdirSync(dir);
      } catch (e: any) {
        if (e?.code !== "EEXIST") throw e;
        const verdict = this.inspectQueueLock(dir);
        const holder = this.readLockHolder(dir);
        if (verdict === "live") {
          if (Date.now() >= deadline) {
            throw new HostRefusalError(
              `queue lock for ${this.stateDir} held by a live submit (pid ${holder?.pid ?? "?"}, started ${holder?.startedAt ?? "?"}) for over ${ENQUEUE_LOCK_WAIT_MS / 1000}s — refusing to queue concurrently; retry the submit`,
            );
          }
          Bun.sleepSync(ENQUEUE_LOCK_POLL_MS);
          continue;
        }
        // Stale (dead pid), or stale with a live pid: break it and
        // retry. A live-pid break is loud — the holder is wedged
        // or stopped, not driving; see ENQUEUE_LOCK_STALE_MS.
        if (verdict === "stale-live-pid") {
          console.error(
            `WARNING: breaking a stale queue lock for ${this.stateDir} (holder pid ${holder?.pid ?? "?"} alive but held over ${ENQUEUE_LOCK_STALE_MS / 1000}s — wedged or stopped, not in a normal critical section)`,
          );
        }
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          /* fall through to the retry */
        }
        continue;
      }
      // We own it now.
      const holder: DriverLockHolder = {
        pid: process.pid,
        startedAt: new Date().toISOString(),
        command: process.argv.slice(1).join(" ") || "agentts",
      };
      fs.writeFileSync(path.join(dir, "holder.json"), JSON.stringify(holder, null, 2));
      this.queueLockDepth = 1;
      return;
    }
  }
  /** Release a queue lock this process holds. Only removes the
   * lock dir when the holder pid is ours — never delete another
   * submitter's lock. */
  releaseQueueLock(): void {
    if (this.queueLockDepth === 0) return;
    this.queueLockDepth--;
    if (this.queueLockDepth > 0) return;
    const dir = this.queueLockDir();
    const holder = this.readLockHolder(dir);
    if (holder?.pid === process.pid) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best-effort: a leftover dir with a dead pid is stale and
           the next acquirer breaks it */
      }
    }
    // Slice 11: fire automations deferred while the lock was
    // held. Drained in emission order; a firing may itself
    // submit (taking the lock again) and defer further events,
    // which this loop then drains too.
    while (this.pendingAutomationEvents.length > 0 && this.queueLockDepth === 0) {
      const pending = this.pendingAutomationEvents.splice(0);
      for (const ev of pending) this.fireAutomations(ev.type, ev.detail);
    }
  }
  /** Run `fn` with the enqueue lock held (BRA-82): the lock makes
   * a queue read-modify-write atomic across processes. */
  private withQueueLock<T>(fn: () => T): T {
    this.acquireQueueLock();
    try {
      return fn();
    } finally {
      this.releaseQueueLock();
    }
  }
  /**
   * The most recent queue entry for a runId (defect 25). The queue keeps a
   * cancelled entry first and the re-queued entry after it, so the FIRST
   * match is the dead entry — the drive flip, result(), and every other
   * "the entry for runId X" lookup would find the cancelled entry and
   * the re-queued entry would never dispatch. The entry for a runId is
   * its most recent one: the re-submit supersedes the cancelled entry.
   * The invariant that makes this exact: for a given runId the entries
   * are ordered [terminal..., live] with at most one live entry —
   * enqueue refuses a re-submit while queued/running/held, and
   * defect 20 refuses one after done/failed — so the last match is
   * the live entry when one exists, else the most recent terminal
   * entry. Scans from the end; `.findLast()` does not type-check
   * under this target (ES2022). */
  private latestQueueEntry(q: readonly QueueEntry[], runId: string): QueueEntry | undefined {
    for (let i = q.length - 1; i >= 0; i--) {
      if (q[i].runId === runId) return q[i];
    }
    return undefined;
  }

  /** Re-read the queue under the enqueue lock, mutate one entry,
   * write it back (BRA-82). The fresh read matters: a driver
   * holding a snapshot of the queue across a drive would
   * otherwise clobber entries enqueued mid-drive on its next
   * write. The entry mutated is the most recent one for the
   * runId (defect 25: latestQueueEntry) — a cancelled entry kept
   * first must not shadow the re-queued entry. Returns false
   * when the entry is gone (nothing to update). */
  private updateQueueEntry(runId: string, mutate: (e: QueueEntry) => void): boolean {
    return this.withQueueLock(() => {
      const q = this.readQueue();
      const e = this.latestQueueEntry(q, runId);
      if (!e) return false;
      mutate(e);
      this.writeQueue(q);
      return true;
    });
  }

  /** Human-mark verb (Dec 22 slice 4): set/clear keep on the most
   * recent queue entry for runId, under the enqueue lock.
   * Returns false when no entry exists (caller refuses named). */
  setRunKeep(runId: string, keep: boolean): boolean {
    // Slice 20: another namespace's run is not markable —
    // same answer as no entry.
    if (!this.inNamespace(this.latestQueueEntry(this.readQueue(), runId))) return false;
    return this.updateQueueEntry(runId, (e) => {
      if (keep) e.keep = true;
      else delete e.keep;
    });
  }

  /**
   * Emit a system event to the worker server's event hub (BRA-65):
   * the tick agent's wake signal. Best-effort by design — the
   * server may not be running (a mock-adapter test with no tick
   * agent), in which case the POST fails fast and is swallowed.
   * A dropped event only delays the tick agent's wake (bounded by
   * the tick timeout + the catch-up sweep), never loses work: the
   * event is a notification, the queue/journal/store on disk is
   * the source of truth. Never throws, and never blocks the drive:
   * the POST is a fire-and-forget in-process fetch (BRA-96 — the
   * old blocking curl spawn cost ~8.5ms of the ~10.5ms per event),
   * so the drive pays only the ~0.3ms initiation. fetch() keeps
   * the Bun event loop alive until it settles, so the POST still
   * lands before a process that lets its loop drain exits (proven
   * by tests/test-bra96.ts). BUT an explicit process.exit() abandons
   * in-flight fetches — a CLI that notifies and then exits MUST
   * await flushNotifications() first, or the event is lost (the
   * submit CLI lost run-submitted exactly this way and the tick
   * standin never drove the run — BRA-110 caught it). The CLI
   * flushes in main()'s finally. AbortSignal.timeout(2000) bounds
   * how long delivery can hold process exit at 2s, as the old curl
   * --max-time did.
   */
  notifyEvent(
    type: SystemEventType,
    detail: { runId?: string; jobId?: string; trapId?: string; detail?: unknown } = {},
  ): void {
    // Slice 4: the event carries this Host's namespace so the
    // worker server scopes it (tick drain + run existence).
    // Default is omitted — legacy event bodies stay identical.
    const stamped =
      this.namespace !== DEFAULT_NAMESPACE ? { ...detail, namespace: this.namespace } : detail;
    if (this.onEvent) {
      try {
        this.onEvent(type, stamped);
      } catch {
        /* event delivery is best-effort */
      }
    } else try {
      const posted = fetch(`${workerServerUrl()}/event`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          // Namespace-auth: the event POST authenticates as
          // this Host's namespace (header only, never body —
          // the body is journaled server-side as an event).
          ...(this.namespaceToken
            ? { "x-agentts-namespace-token": this.namespaceToken }
            : {}),
        },
        body: JSON.stringify({ type, at: new Date().toISOString(), ...stamped } satisfies SystemEvent),
        signal: AbortSignal.timeout(2000),
      });
      // BRA-96: track the in-flight POST so an explicit exit can
      // flush it (see flushNotifications). The settled promise never
      // rejects — a failed POST is swallowed, exactly as before.
      const settled = posted.then(
        () => undefined,
        () => undefined,
      );
      pendingNotifications.add(settled);
      settled.then(() => {
        pendingNotifications.delete(settled);
      });
    } catch {
      /* event delivery is best-effort */
    }
    // Automations (slice 11): the lifecycle event itself starts
    // the rule's workflow — synchronously, in the process that
    // emitted the event, no polling. Deferred while the queue
    // lock is held (releaseQueueLock drains), so a triggered
    // submit never interleaves with a queue critical section.
    // Firing never throws into the lifecycle path: the event is
    // already durable; a firing failure is named in the source
    // journal + the rule's lastError instead (fireAutomations).
    if (this.queueLockDepth > 0) {
      this.pendingAutomationEvents.push({ type, detail });
    } else {
      this.fireAutomations(type, detail);
    }
  }

  // ------------------------------------------- automations (slice 11)
  /** List automation rules (fresh read — cross-shift: a rule
   * created by another process is listed). Corrupt store refuses
   * named (AutomationRefusal), never an empty list. */
  listAutomations(): AutomationRule[] {
    // Slice 20: only this namespace's rules are listed.
    return readAutomations(this.stateDir).filter((r) => this.inNamespace(r));
  }

  /** Create a rule. Validated named before anything is written;
   * duplicate name refused; the store write is under the queue
   * lock so it cannot race a firing's fireCount update. */
  addAutomation(input: {
    name: string;
    on: string;
    workflowPath: string;
    matchRunId?: string;
    matchWorkflow?: string;
    input?: unknown;
    adapter?: string;
    keep?: boolean;
  }): AutomationRule {
    const fields = validateAutomationRule(input);
    return this.withQueueLock(() => {
      const rules = readAutomations(this.stateDir);
      if (rules.some((r) => r.name === fields.name && this.inNamespace(r))) {
        throw new AutomationRefusal(
          `automation refused: rule ${JSON.stringify(fields.name)} already exists — remove it first or pick another name; nothing written`,
        );
      }
      const mine = rules.filter((r) => this.inNamespace(r)).length;
      if (mine >= MAX_AUTOMATION_RULES) {
        throw new AutomationRefusal(
          `automation refused: ${mine} rules already exist in namespace ${JSON.stringify(this.namespace)} (max ${MAX_AUTOMATION_RULES}) — remove one first; nothing written`,
        );
      }
      const rule: AutomationRule = {
        ...fields,
        ...(this.namespace !== DEFAULT_NAMESPACE ? { namespace: this.namespace } : {}),
        enabled: true,
        createdAt: new Date().toISOString(),
        fireCount: 0,
      };
      rules.push(rule);
      writeAutomations(this.stateDir, rules);
      return rule;
    });
  }

  /** Remove a rule by name. Unknown name refused named. */
  removeAutomation(name: string): AutomationRule {
    return this.withQueueLock(() => {
      const rules = readAutomations(this.stateDir);
      const i = rules.findIndex((r) => r.name === name && this.inNamespace(r));
      if (i < 0) {
        throw new AutomationRefusal(
          `automation refused: no rule ${JSON.stringify(name)} in ${this.stateDir} — nothing removed`,
        );
      }
      const [removed] = rules.splice(i, 1);
      writeAutomations(this.stateDir, rules);
      return removed;
    });
  }

  /** Enable/disable a rule. A disabled rule stays listed and
   * never fires. Unknown name refused named. */
  setAutomationEnabled(name: string, enabled: boolean): AutomationRule {
    return this.withQueueLock(() => {
      const rules = readAutomations(this.stateDir);
      const rule = rules.find((r) => r.name === name && this.inNamespace(r));
      if (!rule) {
        throw new AutomationRefusal(
          `automation refused: no rule ${JSON.stringify(name)} in ${this.stateDir} — nothing changed`,
        );
      }
      rule.enabled = enabled;
      writeAutomations(this.stateDir, rules);
      return rule;
    });
  }

  /** Fire every rule matching one lifecycle event (slice 11).
   * Called synchronously from notifyEvent (or drained by
   * releaseQueueLock for events emitted under the queue lock).
   * Each matching rule starts its workflow through the ordinary
   * submit path (freeze + gate + input validation + trap pin),
   * with a deterministic runId so a duplicate delivery of the
   * same event starts nothing twice. The triggered run inherits
   * the source's owner (the lead who drives the chain) and,
   * unless the rule names an adapter, its adapter; launchedBy
   * names the rule. Never throws: a firing failure (deleted
   * workflow, input the action refuses, corrupt store, depth
   * cap) is journaled on the source run as automation-failed,
   * recorded on the rule's lastError, and printed named — the
   * source run's outcome is already durable and must not be
   * rewritten by its automation. */
  private fireAutomations(
    type: SystemEventType,
    detail: { runId?: string; jobId?: string; trapId?: string; detail?: unknown },
  ): void {
    let rules: AutomationRule[];
    try {
      rules = readAutomations(this.stateDir);
    } catch (e) {
      console.error(
        `automation: cannot fire on ${type}${detail.runId ? ` for run ${detail.runId}` : ""}: ${e instanceof Error ? e.message : String(e)}`,
      );
      if (detail.runId && this.latestQueueEntry(this.readQueue(), detail.runId)) {
        this.journalEvent(detail.runId, {
          event: "automation-failed",
          runId: detail.runId,
          triggerEvent: type,
          error: e instanceof Error ? e.message : String(e),
        });
      }
      return;
    }
    // Slice 20: a rule fires only in its own namespace, for
    // a source run in that namespace. Events are emitted by
    // the Host driving/submitting/cancelling the source —
    // already that namespace's Host — so this filter is the
    // belt to that braces: another project's rule can never
    // chain off this project's run.
    rules = rules.filter((r) => this.inNamespace(r));
    if (rules.length === 0) return;
    const source = detail.runId
      ? this.latestQueueEntry(this.readQueue(), detail.runId)
      : undefined;
    if (source && !this.inNamespace(source)) return;
    // run-submitted carries the workflow in detail (the entry
    // also has it); other events read it off the source entry.
    const detailWorkflow =
      detail.detail && typeof detail.detail === "object"
        ? (detail.detail as { workflowPath?: unknown }).workflowPath
        : undefined;
    const sourceWorkflow =
      source?.workflowPath ?? (typeof detailWorkflow === "string" ? detailWorkflow : null);
    for (const rule of rules) {
      if (!automationMatches(rule, type, { runId: detail.runId, workflowPath: sourceWorkflow })) {
        continue;
      }
      const event = type as AutomationEvent;
      const sourceRunId = detail.runId ?? "";
      const fail = (error: string): void => {
        console.error(
          `automation ${JSON.stringify(rule.name)} failed on ${event} from run ${sourceRunId}: ${error}`,
        );
        if (detail.runId && source) {
          this.journalEvent(detail.runId, {
            event: "automation-failed",
            runId: detail.runId,
            rule: rule.name,
            triggerEvent: event,
            error,
          });
        }
        try {
          this.withQueueLock(() => {
            const fresh = readAutomations(this.stateDir);
            const r = fresh.find((x) => x.name === rule.name && this.inNamespace(x));
            if (r) {
              r.lastError = error;
              writeAutomations(this.stateDir, fresh);
            }
          });
        } catch {
          /* the journal + stderr record stands */
        }
      };
      if (!detail.runId || !source) {
        fail(`event carries no source queue entry to chain from — nothing started`);
        continue;
      }
      const depth = (source.automation?.depth ?? 0) + 1;
      if (depth > MAX_AUTOMATION_DEPTH) {
        fail(
          `automation chain depth cap ${MAX_AUTOMATION_DEPTH} reached (source run ${sourceRunId} is depth ${source.automation?.depth}) — nothing started; a rule is triggering itself`,
        );
        continue;
      }
      const runId = automationRunId(rule.name, event, sourceRunId, detail.trapId, this.namespace);
      const existing = this.latestQueueEntry(this.readQueue(), runId);
      if (existing) {
        const prov = existing.automation;
        if (prov && prov.rule === rule.name && prov.event === event && prov.sourceRunId === sourceRunId) {
          // Duplicate delivery of the same event: exactly-once.
          console.error(
            `automation ${JSON.stringify(rule.name)}: ${event} from run ${sourceRunId} already started ${runId} (status ${existing.status}) — duplicate delivery, nothing started`,
          );
          continue;
        }
        fail(`triggered runId ${runId} already exists without this rule's provenance (status ${existing.status}) — nothing started`);
        continue;
      }
      try {
        const input =
          rule.input !== undefined
            ? substituteAutomationInput(rule.input, {
                runId: sourceRunId,
                event,
                workflow: sourceWorkflow ?? "",
                status: source.status,
              })
            : undefined;
        const submitted = this.submit(rule.workflowPath, {
          runId,
          input,
          adapter: rule.adapter ?? source.adapter,
          launchedBy: `automation:${rule.name}`,
          ...(source.owner ? { owner: source.owner } : {}),
          keep: rule.keep ? true : undefined,
          automation: { rule: rule.name, event, sourceRunId, depth },
        });
        this.journalEvent(sourceRunId, {
          event: "automation-fired",
          runId: sourceRunId,
          rule: rule.name,
          triggerEvent: event,
          triggeredRunId: submitted.runId,
          depth,
        });
        console.error(
          `automation ${JSON.stringify(rule.name)}: ${event} from run ${sourceRunId} started ${submitted.runId} (status ${submitted.status})`,
        );
        this.withQueueLock(() => {
          const fresh = readAutomations(this.stateDir);
          const r = fresh.find((x) => x.name === rule.name && this.inNamespace(x));
          if (r) {
            r.fireCount += 1;
            r.lastFiredAt = new Date().toISOString();
            r.lastTriggeredRunId = submitted.runId;
            delete r.lastError;
            writeAutomations(this.stateDir, fresh);
          }
        });
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      }
    }
  }

  // ------------------------------------------- pools (next-slices slice 1)
  /** List pools (fresh read — cross-shift). Corrupt store
   * refuses named (PoolRefusal), never an empty list. */
  listPools(): Pool[] {
    return readPools(this.stateDir).filter((r) => this.inNamespace(r));
  }

  /** Create a pool. Validated named before anything is
   * written; duplicate name and duplicate workflow-type
   * binding refused; store write under the queue lock so it
   * cannot race an admission's start record. */
  addPool(input: {
    name: string;
    workflowPath?: string;
    limit: number;
    rateLimit?: number;
    rateWindowMs?: number;
  }): Pool {
    const fields = validatePool(input);
    return this.withQueueLock(() => {
      const pools = readPools(this.stateDir);
      if (pools.some((r) => r.name === fields.name && this.inNamespace(r))) {
        throw new PoolRefusal(
          `pool refused: pool ${JSON.stringify(fields.name)} already exists — remove it first or pick another name; nothing written`,
        );
      }
      if (fields.workflowPath) {
        const bound = pools.find((r) => r.workflowPath === fields.workflowPath && this.inNamespace(r));
        if (bound) {
          throw new PoolRefusal(
            `pool refused: workflow ${fields.workflowPath} is already bound to pool ${JSON.stringify(bound.name)} — one pool per workflow type, so the automatic lane is never ambiguous; nothing written`,
          );
        }
      }
      const mine = pools.filter((r) => this.inNamespace(r)).length;
      if (mine >= MAX_POOLS) {
        throw new PoolRefusal(
          `pool refused: ${mine} pools already exist in namespace ${JSON.stringify(this.namespace)} (max ${MAX_POOLS}) — remove one first; nothing written`,
        );
      }
      const pool: Pool = {
        ...fields,
        ...(this.namespace !== DEFAULT_NAMESPACE ? { namespace: this.namespace } : {}),
        enabled: true,
        createdAt: new Date().toISOString(),
        starts: [],
        startCount: 0,
      };
      pools.push(pool);
      writePools(this.stateDir, pools);
      return pool;
    });
  }

  /** Remove a pool. Unknown refused named; a pool live runs
   * still reference refuses with counts — removing it would
   * strand them waiting on a missing pool. Terminal runs'
   * pool provenance stays as history. */
  removePool(name: string): Pool {
    validatePoolName(name);
    return this.withQueueLock(() => {
      const pools = readPools(this.stateDir);
      const i = pools.findIndex((r) => r.name === name && this.inNamespace(r));
      if (i < 0) {
        throw new PoolRefusal(
          `pool refused: no pool ${JSON.stringify(name)} in ${this.stateDir} — nothing removed`,
        );
      }
      const latest = new Map<string, QueueEntry>();
      for (const e of this.readQueue()) latest.set(e.runId, e);
      const live = [...latest.values()].filter(
        (e) => e.pool === name && this.inNamespace(e) &&
          (e.status === "queued" || e.status === "running" || e.status === "held"),
      );
      if (live.length) {
        throw new PoolRefusal(
          `pool refused: pool ${JSON.stringify(name)} still holds ${live.length} live run(s) (${live.map((e) => `${e.runId}:${e.status}`).join(", ")}) — let them settle or cancel them first; nothing removed`,
        );
      }
      const [removed] = pools.splice(i, 1);
      writePools(this.stateDir, pools);
      return removed;
    });
  }

  /** Enable/disable a pool. Disabled pauses new starts:
   * queued runs wait named, new submits into it refuse
   * named, already-started runs still resume. */
  setPoolEnabled(name: string, enabled: boolean): Pool {
    validatePoolName(name);
    return this.withQueueLock(() => {
      const pools = readPools(this.stateDir);
      const pool = pools.find((r) => r.name === name && this.inNamespace(r));
      if (!pool) {
        throw new PoolRefusal(
          `pool refused: no pool ${JSON.stringify(name)} in ${this.stateDir} — nothing changed`,
        );
      }
      pool.enabled = enabled;
      writePools(this.stateDir, pools);
      return pool;
    });
  }

  /** Resolve a submit's pool (called inside the enqueue
   * lock): explicit name wins; else the workflow-type-bound
   * pool joins automatically; else unpooled. Refusals are
   * PoolRefusal, named, before anything is written. A
   * corrupt store refuses every submit named (fail closed —
   * the type binding cannot be checked against a store that
   * cannot be read). */
  private resolvePoolForSubmit(workflowPath: string, explicit: string | undefined): string | undefined {
    const pools = readPools(this.stateDir).filter((r) => this.inNamespace(r));
    const resolved = path.resolve(workflowPath);
    if (explicit !== undefined) {
      const pool = pools.find((r) => r.name === explicit);
      if (!pool) {
        throw new PoolRefusal(
          `pool refused: no pool ${JSON.stringify(explicit)} in namespace ${JSON.stringify(this.namespace)} — create it with agentts pool add, or drop --pool; nothing submitted`,
        );
      }
      if (!pool.enabled) {
        throw new PoolRefusal(
          `pool refused: pool ${JSON.stringify(explicit)} is disabled — enable it or drop --pool; nothing submitted`,
        );
      }
      if (pool.workflowPath && pool.workflowPath !== resolved) {
        throw new PoolRefusal(
          `pool refused: pool ${JSON.stringify(explicit)} is bound to workflow ${pool.workflowPath}, not ${resolved} — nothing submitted`,
        );
      }
      return pool.name;
    }
    const bound = pools.find((r) => r.workflowPath === resolved);
    if (!bound) return undefined;
    if (!bound.enabled) {
      throw new PoolRefusal(
        `pool refused: workflow ${resolved} is bound to pool ${JSON.stringify(bound.name)}, which is disabled — enable the pool to submit this workflow; nothing submitted`,
      );
    }
    return bound.name;
  }

  /** Drive-time pool admission (next-slices slice 1). True =
   * drive it now; false = it stays queued, named. The whole
   * check + start record + poolWait update runs under the
   * queue lock, so a concurrent submit/pool edit cannot
   * interleave. Already-started runs (in pool.starts) always
   * admit — a resume after a gate answer or a driver kill is
   * not a new start and never recounts the rate window. */
  private poolAdmission(entry: QueueEntry): boolean {
    if (!entry.pool) return true;
    const poolName = entry.pool;
    return this.withQueueLock(() => {
      const q = this.readQueue();
      const latest = new Map<string, { e: QueueEntry; i: number }>();
      q.forEach((e, i) => latest.set(e.runId, { e, i }));
      const mine = latest.get(entry.runId)?.e;
      if (!mine || mine.status !== "queued" || mine.pool !== poolName) return true;
      const live = [...latest.values()]
        .filter(({ e }) => e.pool === poolName && this.inNamespace(e) &&
          (e.status === "queued" || e.status === "running" || e.status === "held"))
        .sort((a, b) => a.e.enqueuedAt !== b.e.enqueuedAt
          ? (a.e.enqueuedAt < b.e.enqueuedAt ? -1 : 1)
          : a.i - b.i)
        .map(({ e }) => e);
      const position = live.findIndex((e) => e.runId === entry.runId) + 1;
      const wait = (reason: PoolWait["reason"], detail: string, retryAt?: string): false => {
        const prev = mine.poolWait;
        mine.poolWait = {
          pool: poolName, reason, detail, position,
          ...(retryAt ? { retryAt } : {}),
          since: prev && prev.reason === reason ? prev.since : new Date().toISOString(),
        };
        this.writeQueue(q);
        if (!prev || prev.reason !== reason || prev.detail !== detail) {
          this.journalEvent(entry.runId, {
            event: "pool-wait", runId: entry.runId, pool: poolName,
            reason, detail, position, ...(retryAt ? { retryAt } : {}),
          });
        }
        console.error(`pool ${JSON.stringify(poolName)}: run ${entry.runId} queued — ${detail}`);
        return false;
      };
      let pools: Pool[];
      try {
        pools = readPools(this.stateDir);
      } catch (e) {
        return wait("pool-store-corrupt",
          `pool store cannot be read (${e instanceof Error ? e.message : String(e)}) — start refused named until it is repaired; queued, not failed`);
      }
      const pool = pools.find((r) => r.name === poolName && this.inNamespace(r));
      if (!pool) {
        return wait("pool-missing",
          `pool ${JSON.stringify(poolName)} no longer exists — start refused named; recreate it or cancel the run; queued, not failed`);
      }
      // Already-started proof: the start record, or the
      // journal itself (a start record pruned out of an old
      // rate window must not make a resumed run a "new"
      // start that waits behind its own pool).
      const alreadyStarted = pool.starts.some((st) => st.runId === entry.runId) ||
        this.journal(entry.runId).some(
          (e) => e.event === "trap" || (e.event === "lifecycle" && e.lifecycle === "started"),
        );
      if (!alreadyStarted) {
        const refuseStart = (reason: PoolWait["reason"], detail: string, retryAt?: string): false => {
          pool.lastRefusal = { runId: entry.runId, reason, detail, at: new Date().toISOString() };
          writePools(this.stateDir, pools);
          return wait(reason, detail, retryAt);
        };
        if (!pool.enabled) {
          return refuseStart("pool-disabled",
            `pool ${JSON.stringify(poolName)} is disabled — new starts are paused; queued FIFO, not failed`);
        }
        const ahead = position - 1;
        if (ahead >= pool.limit) {
          return refuseStart("pool-full",
            `pool ${JSON.stringify(poolName)} full: limit ${pool.limit}, ${ahead} live run(s) ahead — FIFO position ${position}; queued, not started`);
        }
        const now = Date.now();
        if (pool.rateLimit !== undefined && pool.rateWindowMs !== undefined) {
          const inWindow = pool.starts.filter((st) => now - Date.parse(st.at) < pool.rateWindowMs!);
          if (inWindow.length >= pool.rateLimit) {
            const retryAt = new Date(Date.parse(inWindow[0].at) + pool.rateWindowMs).toISOString();
            return refuseStart("rate-limited",
              `pool ${JSON.stringify(poolName)} rate limit refused start: ${inWindow.length} start(s) in the last ${pool.rateWindowMs}ms (cap ${pool.rateLimit}) — retry at ${retryAt}; queued FIFO, not failed`,
              retryAt);
          }
        }
        // Admit: record the first start durably BEFORE the
        // drive, so a kill mid-exec cannot recount it.
        pool.starts.push({ runId: entry.runId, at: new Date(now).toISOString() });
        if (pool.rateWindowMs !== undefined) {
          pool.starts = pool.starts.filter((st) => now - Date.parse(st.at) < pool.rateWindowMs! || st.runId === entry.runId);
        }
        if (pool.starts.length > MAX_POOL_STARTS_KEPT) {
          pool.starts = pool.starts.slice(-MAX_POOL_STARTS_KEPT);
        }
        pool.startCount += 1;
        pool.lastStartedRunId = entry.runId;
        pool.lastStartedAt = new Date(now).toISOString();
        delete pool.lastRefusal;
        writePools(this.stateDir, pools);
      }
      if (mine.poolWait || !alreadyStarted) {
        const wasWaiting = mine.poolWait;
        delete mine.poolWait;
        mine.poolAdmittedAt = new Date().toISOString();
        this.writeQueue(q);
        if (wasWaiting) {
          console.error(
            `pool ${JSON.stringify(poolName)}: run ${entry.runId} admitted (was queued: ${wasWaiting.reason})`,
          );
        }
      }
      return true;
    });
  }

  // ------------------------------------------- webhooks (next-slices slice 2)
  /** List webhooks (fresh read — cross-shift). Corrupt store
   * refuses named (WebhookRefusal), never an empty list. */
  listWebhooks(): Webhook[] {
    return readWebhooks(this.stateDir).filter((r) => this.inNamespace(r));
  }

  /** Create a webhook endpoint. Validated named before
   * anything is written; duplicate name refused. */
  addWebhook(input: {
    name: string;
    workflowPath: string;
    eventType?: string;
    require?: Record<string, WebhookFieldType>;
    input?: unknown;
    secretEnv?: string;
    adapter?: string;
    owner?: string;
    keep?: boolean;
  }): Webhook {
    const fields = validateWebhook(input);
    return this.withQueueLock(() => {
      const webhooks = readWebhooks(this.stateDir);
      if (webhooks.some((r) => r.name === fields.name && this.inNamespace(r))) {
        throw new WebhookRefusal(
          `webhook refused: webhook ${JSON.stringify(fields.name)} already exists — remove it first or pick another name; nothing written`,
        );
      }
      const mine = webhooks.filter((r) => this.inNamespace(r)).length;
      if (mine >= MAX_WEBHOOKS) {
        throw new WebhookRefusal(
          `webhook refused: ${mine} webhooks already exist in namespace ${JSON.stringify(this.namespace)} (max ${MAX_WEBHOOKS}) — remove one first; nothing written`,
        );
      }
      const webhook: Webhook = {
        ...fields,
        ...(this.namespace !== DEFAULT_NAMESPACE ? { namespace: this.namespace } : {}),
        enabled: true,
        createdAt: new Date().toISOString(),
        fireCount: 0,
      };
      webhooks.push(webhook);
      writeWebhooks(this.stateDir, webhooks);
      return webhook;
    });
  }

  /** Remove a webhook. Unknown refused named. Triggered runs
   * and their provenance stay — removal stops future
   * deliveries, it does not rewrite history. */
  removeWebhook(name: string): Webhook {
    validateWebhookName(name);
    return this.withQueueLock(() => {
      const webhooks = readWebhooks(this.stateDir);
      const i = webhooks.findIndex((r) => r.name === name && this.inNamespace(r));
      if (i < 0) {
        throw new WebhookRefusal(
          `webhook refused: no webhook ${JSON.stringify(name)} in ${this.stateDir} — nothing removed`,
        );
      }
      const [removed] = webhooks.splice(i, 1);
      writeWebhooks(this.stateDir, webhooks);
      return removed;
    });
  }

  /** Enable/disable a webhook. A disabled webhook refuses
   * deliveries named and starts nothing. */
  setWebhookEnabled(name: string, enabled: boolean): Webhook {
    validateWebhookName(name);
    return this.withQueueLock(() => {
      const webhooks = readWebhooks(this.stateDir);
      const webhook = webhooks.find((r) => r.name === name && this.inNamespace(r));
      if (!webhook) {
        throw new WebhookRefusal(
          `webhook refused: no webhook ${JSON.stringify(name)} in ${this.stateDir} — nothing changed`,
        );
      }
      webhook.enabled = enabled;
      writeWebhooks(this.stateDir, webhooks);
      return webhook;
    });
  }

  /** Deliver one external event to a webhook (next-slices
   * slice 2): verify signature, validate payload, dedupe by
   * event id, start the workflow exactly once. Shared by
   * the CLI verb and the worker server's POST /webhook/<name>
   * so semantics cannot drift. Every refusal is
   * WebhookRefusal, named, with nothing started, and is
   * recorded as the webhook's lastError. A duplicate
   * delivery returns the existing run named as a duplicate
   * (not an error — redelivery is normal webhook behavior);
   * the same event id with a different payload conflicts. */
  deliverWebhook(
    name: string,
    rawPayload: string,
    opts: { eventId?: string; signature?: string } = {},
  ): { runId: string; eventId: string; duplicate: boolean; status: string } {
    validateWebhookName(name);
    const webhook = readWebhooks(this.stateDir).find(
      (r) => r.name === name && this.inNamespace(r),
    );
    if (!webhook) {
      throw new WebhookRefusal(
        `webhook refused: no webhook ${JSON.stringify(name)} in namespace ${JSON.stringify(this.namespace)} — nothing started`,
      );
    }
    const recordError = (error: string): void => {
      try {
        this.withQueueLock(() => {
          const fresh = readWebhooks(this.stateDir);
          const w = fresh.find((r) => r.name === name && this.inNamespace(r));
          if (w) {
            w.lastError = error;
            writeWebhooks(this.stateDir, fresh);
          }
        });
      } catch {
        /* the refusal itself is the record the caller gets */
      }
    };
    try {
      if (!webhook.enabled) {
        throw new WebhookRefusal(
          `webhook refused: webhook ${JSON.stringify(name)} is disabled — nothing started`,
        );
      }
      verifyWebhookSignature(webhook, rawPayload, opts.signature);
      const { payload, eventType } = validateWebhookPayload(webhook, rawPayload);
      const payloadHash = webhookPayloadHash(payload);
      const eventId = webhookEventId(opts.eventId, payload, payloadHash);
      const runId = webhookRunId(name, eventId, this.namespace);
      const provenance: WebhookProvenance = {
        webhook: name,
        eventId,
        payloadHash,
        ...(eventType ? { eventType } : {}),
      };
      const existing = this.latestQueueEntry(this.readQueue(), runId);
      if (existing) {
        const prov = existing.webhook;
        if (prov && prov.webhook === name && prov.eventId === eventId) {
          if (prov.payloadHash !== payloadHash) {
            throw new WebhookRefusal(
              `webhook refused: event ${JSON.stringify(eventId)} for webhook ${JSON.stringify(name)} was already delivered as run ${runId} with a different payload — an event id must name one event; nothing started`,
            );
          }
          return { runId, eventId, duplicate: true, status: existing.status };
        }
        throw new WebhookRefusal(
          `webhook refused: triggered runId ${runId} already exists without this webhook's provenance (status ${existing.status}) — nothing started`,
        );
      }
      const input = webhook.input !== undefined
        ? substituteWebhookInput(webhook.input, { webhook: name, eventId, eventType, payload })
        : payload;
      let submitted: { runId: string; status: string };
      try {
        submitted = this.submit(webhook.workflowPath, {
          runId,
          input,
          adapter: webhook.adapter,
          launchedBy: `webhook:${name}`,
          ...(webhook.owner ? { owner: webhook.owner } : {}),
          keep: webhook.keep ? true : undefined,
          webhook: provenance,
        });
      } catch (e) {
        // A concurrent duplicate delivery may have won the
        // enqueue between the check above and submit: if the
        // run now exists with this provenance + payload, this
        // delivery IS the duplicate, not a failure.
        const raced = this.latestQueueEntry(this.readQueue(), runId);
        if (raced?.webhook?.webhook === name && raced.webhook.eventId === eventId &&
          raced.webhook.payloadHash === payloadHash) {
          return { runId, eventId, duplicate: true, status: raced.status };
        }
        throw new WebhookRefusal(
          `webhook refused: delivery of event ${JSON.stringify(eventId)} to webhook ${JSON.stringify(name)} failed to start: ${e instanceof Error ? e.message : String(e)} — nothing started`,
        );
      }
      this.withQueueLock(() => {
        const fresh = readWebhooks(this.stateDir);
        const w = fresh.find((r) => r.name === name && this.inNamespace(r));
        if (w) {
          w.fireCount += 1;
          w.lastDeliveredAt = new Date().toISOString();
          w.lastEventId = eventId;
          w.lastTriggeredRunId = submitted.runId;
          delete w.lastError;
          writeWebhooks(this.stateDir, fresh);
        }
      });
      return { runId: submitted.runId, eventId, duplicate: false, status: submitted.status };
    } catch (e) {
      if (e instanceof WebhookRefusal) recordError(e.message);
      throw e;
    }
  }


  // ------------------------------------------- deadlines (next-slices slice 3)
  /** Set/replace/clear a live run's deadline. Unknown,
   * cross-namespace, and terminal runs refuse named (a
   * deadline on a settled run forecasts nothing). Changing
   * the deadline re-arms alerting (the alert record names
   * the deadline it was for). */
  setRunDeadline(runId: string, deadline: RunDeadline | null): QueueEntry {
    if (deadline !== null) {
      validateRunDeadline({ at: deadline.at, warnBeforeMs: deadline.warnBeforeMs });
    }
    return this.withQueueLock(() => {
      const q = this.readQueue();
      const entry = this.latestQueueEntry(q, runId);
      if (!entry || !this.inNamespace(entry)) {
        throw new DeadlineRefusal(`deadline refused: no run ${runId} in ${this.stateDir} — nothing written`);
      }
      if (entry.status === "done" || entry.status === "failed" || entry.status === "cancelled") {
        throw new DeadlineRefusal(
          `deadline refused: run ${runId} is already ${entry.status} — a deadline forecasts a live run; nothing written`,
        );
      }
      if (deadline === null) {
        delete entry.deadline;
        delete entry.deadlineAlert;
      } else {
        entry.deadline = deadline;
        if (entry.deadlineAlert && entry.deadlineAlert.deadline !== deadline.at) {
          delete entry.deadlineAlert;
        }
      }
      this.writeQueue(q);
      this.journalEvent(runId, {
        event: deadline === null ? "deadline-cleared" : "deadline-set",
        runId,
        ...(deadline ? { deadline: deadline.at, warnBeforeMs: deadline.warnBeforeMs } : {}),
      });
      return entry;
    });
  }

  /** Profiler-rate history for one workflow: median inputs
   * from its completed runs' journals (total wall time +
   * trap count, the profiler's own measures). Corrupt or
   * missing journals are skipped, never invented. Bounded
   * to the 50 most recent completed runs. */
  private deadlineHistory(entry: QueueEntry): { durationsMs: number[]; trapCounts: number[] } {
    const latest = new Map<string, QueueEntry>();
    for (const e of this.readQueue()) latest.set(e.runId, e);
    const done = [...latest.values()]
      .filter((e) => e.runId !== entry.runId && e.status === "done" &&
        e.workflowPath === entry.workflowPath && this.inNamespace(e))
      .sort((a, b) => (a.enqueuedAt < b.enqueuedAt ? 1 : -1))
      .slice(0, 50);
    const durationsMs: number[] = [];
    const trapCounts: number[] = [];
    for (const e of done) {
      try {
        const profile = profileTree(
          loadJournalTree(path.join(this.stateDir, "journals"), e.runId),
        );
        if (profile.totalWallMs !== null && profile.totalWallMs > 0) {
          durationsMs.push(profile.totalWallMs);
        }
        if (profile.totalTraps > 0) trapCounts.push(profile.totalTraps);
      } catch {
        /* a corrupt history journal contributes no rate */
      }
    }
    return { durationsMs, trapCounts };
  }

  /** Forecast one entry vs its deadline (entry must carry
   * one). Pure read: alerting is checkDeadlines' job. */
  forecastForEntry(entry: QueueEntry): Forecast {
    const events = this.journal(entry.runId);
    const started = events.find(
      (e) => e.event === "lifecycle" && e.lifecycle === "started" && typeof e.wallTs === "string",
    );
    const startMs = started ? Date.parse(started.wallTs) : Date.parse(entry.enqueuedAt);
    const trapsResolved = events.filter(
      (e) => e.event === "trap-result" || e.event === "trap-error",
    ).length;
    const terminal = entry.status === "done" || entry.status === "failed" || entry.status === "cancelled";
    const lastWall = [...events].reverse().find((e) => typeof e.wallTs === "string");
    const history = this.deadlineHistory(entry);
    return computeForecast({
      runId: entry.runId,
      status: entry.status,
      deadline: entry.deadline!,
      alert: entry.deadlineAlert ?? null,
      nowMs: Date.now(),
      startMs: Number.isFinite(startMs) ? startMs : Date.now(),
      trapsResolved,
      historyDurationsMs: history.durationsMs,
      historyTrapCounts: history.trapCounts,
      settledMs: terminal && lastWall ? Date.parse(lastWall.wallTs) : null,
    });
  }

  /** Forecast one run by id. No deadline / unknown /
   * cross-namespace refuse named like query. */
  forecastRun(runId: string): Forecast {
    const entry = this.latestQueueEntry(this.readQueue(), runId);
    if (!entry || !this.inNamespace(entry)) {
      throw new DeadlineRefusal(`deadline refused: no run ${runId} in ${this.stateDir}`);
    }
    if (!entry.deadline) {
      throw new DeadlineRefusal(
        `deadline refused: run ${runId} carries no deadline — set one with agentts deadline ${runId} --deadline-in <duration>`,
      );
    }
    return this.forecastForEntry(entry);
  }

  /** Every deadline-carrying run's forecast in this
   * namespace, oldest deadline first. */
  listForecasts(): Forecast[] {
    const latest = new Map<string, QueueEntry>();
    for (const e of this.readQueue()) latest.set(e.runId, e);
    return [...latest.values()]
      .filter((e) => e.deadline && this.inNamespace(e))
      .sort((a, b) => (a.deadline!.at < b.deadline!.at ? -1 : 1))
      .map((e) => this.forecastForEntry(e));
  }

  /** Fire due deadline alerts (next-slices slice 3): every
   * live deadline-carrying run in this namespace is
   * forecast; a level escalation (at-risk -> forecast-miss
   * -> overdue) for the current deadline alerts once —
   * journal deadline-alert, deadlineAlert on the entry,
   * notifyEvent("deadline-forecast") so the agent (or an
   * automation rule) is notified pre-miss. Returns every
   * forecast with whether this check alerted. */
  checkDeadlines(): { forecast: Forecast; alerted: boolean }[] {
    const outcomes: { forecast: Forecast; alerted: boolean }[] = [];
    const latest = new Map<string, QueueEntry>();
    for (const e of this.readQueue()) latest.set(e.runId, e);
    const live = [...latest.values()].filter(
      (e) => e.deadline && this.inNamespace(e) &&
        (e.status === "queued" || e.status === "running" || e.status === "held"),
    );
    // Restore wiped alert journal records for every
    // deadline entry, terminal included (a run that settled
    // in the drive that wiped its alert still gets its
    // history back at the end-of-drive check).
    for (const entry of [...latest.values()].filter(
      (e) => e.deadline && e.deadlineAlert && this.inNamespace(e),
    )) {
      const standing = entry.deadlineAlert!;
      if (standing.deadline === entry.deadline!.at &&
        !this.journal(entry.runId).some(
          (e) => e.event === "deadline-alert" && e.level === standing.level &&
            e.deadline === standing.deadline,
        )) {
        this.journalEvent(entry.runId, {
          event: "deadline-alert",
          runId: entry.runId,
          level: standing.level,
          deadline: standing.deadline,
          eta: standing.eta,
          detail: standing.detail,
          restored: true,
        });
      }
    }
    for (const entry of live) {
      const forecast = this.forecastForEntry(entry);
      const rank = forecastLevelRank(forecast.level);
      const prev = entry.deadlineAlert;
      const prevRank = prev && prev.deadline === entry.deadline!.at
        ? forecastLevelRank(prev.level)
        : 0;
      let alerted = false;
      if (rank > 0 && rank > prevRank) {
        const alert: DeadlineAlert = {
          level: forecast.level as DeadlineAlert["level"],
          deadline: entry.deadline!.at,
          eta: forecast.eta,
          detail: forecastDetail(forecast),
          alertedAt: new Date().toISOString(),
        };
        this.withQueueLock(() => {
          const q = this.readQueue();
          const fresh = this.latestQueueEntry(q, entry.runId);
          if (fresh && fresh.deadline?.at === alert.deadline) {
            fresh.deadlineAlert = alert;
            this.writeQueue(q);
          }
        });
        this.journalEvent(entry.runId, {
          event: "deadline-alert",
          runId: entry.runId,
          level: alert.level,
          deadline: alert.deadline,
          eta: alert.eta,
          detail: alert.detail,
          basis: forecast.basis,
        });
        this.notifyEvent("deadline-forecast", {
          runId: entry.runId,
          detail: { level: alert.level, deadline: alert.deadline, eta: alert.eta, detail: alert.detail },
        });
        forecast.alert = alert;
        alerted = true;
      }
      outcomes.push({ forecast, alerted });
    }
    return outcomes;
  }

  // ------------------------------------------- assets (slice 12)
  /** List assets (fresh read — cross-shift). Corrupt store
   * refuses named (AssetRefusal), never an empty list. */
  listAssets(): Asset[] {
    return readAssets(this.stateDir).filter((a) => this.inNamespace(a));
  }

  /** Create an asset: validate named, record the current
   * content hash as the baseline (creation itself starts
   * nothing — the data as it stands is accounted for; the
   * NEXT change starts a run), and for a partitioned asset
   * set coveredThrough to the current interval's start
   * (earlier intervals are explicit-backfill territory).
   * Duplicate name refused; store write under the queue lock
   * so it cannot race a check's state advance. */
  addAsset(input: {
    name: string;
    watchPath: string;
    workflowPath: string;
    input?: unknown;
    adapter?: string;
    owner?: string;
    keep?: boolean;
    every?: string;
  }): Asset {
    const fields = validateAsset(input);
    const baseline = hashAssetFile(fields.watchPath);
    return this.withQueueLock(() => {
      const assets = readAssets(this.stateDir);
      if (assets.some((a) => a.name === fields.name && this.inNamespace(a))) {
        throw new AssetRefusal(
          `asset refused: asset ${JSON.stringify(fields.name)} already exists — remove it first or pick another name; nothing written`,
        );
      }
      const mineAssets = assets.filter((a) => this.inNamespace(a)).length;
      if (mineAssets >= MAX_ASSETS) {
        throw new AssetRefusal(
          `asset refused: ${mineAssets} assets already exist in namespace ${JSON.stringify(this.namespace)} (max ${MAX_ASSETS}) — remove one first; nothing written`,
        );
      }
      const now = new Date();
      const asset: Asset = {
        ...fields,
        ...(this.namespace !== DEFAULT_NAMESPACE ? { namespace: this.namespace } : {}),
        enabled: true,
        createdAt: now.toISOString(),
        lastHash: baseline.hash,
        lastSize: baseline.size,
        changeCount: 0,
        fireCount: 0,
        ...(fields.intervalMs !== undefined
          ? { coveredThrough: new Date(intervalStartMs(now.getTime(), fields.intervalMs)).toISOString() }
          : {}),
      };
      assets.push(asset);
      writeAssets(this.stateDir, assets);
      return asset;
    });
  }

  /** Remove an asset by name. Unknown name refused named.
   * Triggered runs and their provenance stay — removal stops
   * future triggers, it does not rewrite history. */
  removeAsset(name: string): Asset {
    return this.withQueueLock(() => {
      const assets = readAssets(this.stateDir);
      const i = assets.findIndex((a) => a.name === name && this.inNamespace(a));
      if (i < 0) {
        throw new AssetRefusal(
          `asset refused: no asset ${JSON.stringify(name)} in ${this.stateDir} — nothing removed`,
        );
      }
      const [removed] = assets.splice(i, 1);
      writeAssets(this.stateDir, assets);
      return removed;
    });
  }

  /** Enable/disable an asset. A disabled asset stays listed,
   * never triggers on check, and refuses backfill named.
   * Changes/intervals that pass while disabled are NOT
   * accounted: re-enabling then checking sees the accumulated
   * change / missed intervals and fires them then. */
  setAssetEnabled(name: string, enabled: boolean): Asset {
    return this.withQueueLock(() => {
      const assets = readAssets(this.stateDir);
      const asset = assets.find((a) => a.name === name && this.inNamespace(a));
      if (!asset) {
        throw new AssetRefusal(
          `asset refused: no asset ${JSON.stringify(name)} in ${this.stateDir} — nothing changed`,
        );
      }
      asset.enabled = enabled;
      writeAssets(this.stateDir, assets);
      return asset;
    });
  }

  /** Mutate one stored asset under the queue lock (fresh read,
   * so a concurrent check's advance is never clobbered).
   * Returns false when the asset vanished mid-check. */
  private mutateAsset(name: string, fn: (asset: Asset) => void): boolean {
    return this.withQueueLock(() => {
      const assets = readAssets(this.stateDir);
      const asset = assets.find((a) => a.name === name && this.inNamespace(a));
      if (!asset) return false;
      fn(asset);
      writeAssets(this.stateDir, assets);
      return true;
    });
  }

  /** Start one asset run through the ordinary submit path, or
   * find the deterministic run already started for this exact
   * change/interval (exactly-once). A runId that exists
   * WITHOUT this asset's matching provenance is a collision:
   * refused named, nothing started, state not advanced. */
  private startAssetRun(
    asset: Asset,
    runId: string,
    provenance: AssetProvenance,
  ): { runId: string; status: string; started: boolean } {
    const matches = (e: QueueEntry | undefined): boolean => {
      const p = e?.asset;
      if (!p || p.asset !== provenance.asset || p.kind !== provenance.kind) return false;
      return provenance.kind === "change"
        ? p.seq === provenance.seq && p.hash === provenance.hash
        : p.intervalStart === provenance.intervalStart &&
            p.intervalEnd === provenance.intervalEnd;
    };
    const existing = this.latestQueueEntry(this.readQueue(), runId);
    if (existing) {
      if (matches(existing)) {
        return { runId, status: existing.status, started: false };
      }
      throw new AssetRefusal(
        `asset ${JSON.stringify(asset.name)}: triggered runId ${runId} already exists without this asset's provenance (status ${existing.status}) — nothing started, state not advanced`,
      );
    }
    const input =
      asset.input !== undefined
        ? substituteAssetInput(asset.input, {
            asset: asset.name,
            watchPath: asset.watchPath,
            hash: provenance.hash,
            previousHash: provenance.previousHash ?? "",
            kind: provenance.kind,
            intervalStart: provenance.intervalStart ?? "",
            intervalEnd: provenance.intervalEnd ?? "",
          })
        : undefined;
    try {
      const submitted = this.submit(asset.workflowPath, {
        runId,
        input,
        adapter: asset.adapter,
        launchedBy: `asset:${asset.name}`,
        ...(asset.owner ? { owner: asset.owner } : {}),
        keep: asset.keep ? true : undefined,
        asset: provenance,
      });
      return { runId: submitted.runId, status: submitted.status, started: true };
    } catch (e) {
      // A concurrent check won the submit race: the run exists
      // with this provenance — exactly-once, not a failure.
      const winner = this.latestQueueEntry(this.readQueue(), runId);
      if (winner && matches(winner)) {
        return { runId, status: winner.status, started: false };
      }
      throw e;
    }
  }

  /** Materialize one partition interval (missed catch-up or
   * explicit backfill). On success/duplicate the caller
   * advances coverage; a failure throws named and coverage
   * stays put so the interval retries. */
  private startAssetInterval(
    asset: Asset,
    startMs: number,
    hash: string,
    missed: boolean,
  ): AssetOutcome {
    const intervalStart = new Date(startMs).toISOString();
    const intervalEnd = new Date(startMs + asset.intervalMs!).toISOString();
    const runId = assetBackfillRunId(asset.name, intervalStart, intervalEnd, this.namespace);
    const r = this.startAssetRun(asset, runId, {
      asset: asset.name,
      kind: "backfill",
      hash,
      intervalStart,
      intervalEnd,
      missed,
    });
    if (r.started) {
      this.mutateAsset(asset.name, (a) => {
        a.fireCount += 1;
        a.lastFiredAt = new Date().toISOString();
        a.lastTriggeredRunId = r.runId;
      });
    }
    return {
      asset: asset.name,
      kind: r.started ? "backfill" : "skipped",
      runId: r.runId,
      status: r.status,
      intervalStart,
      intervalEnd,
      detail: r.started
        ? `backfill ${intervalStart}..${intervalEnd} started ${r.runId} (status ${r.status})`
        : `backfill ${intervalStart}..${intervalEnd} already materialized as ${r.runId} (status ${r.status}) — skipped, nothing started twice`,
    };
  }

  /** Check assets for data changes + missed intervals (slice
   * 12). For each enabled asset: hash the watched file;
   * backfill every completed interval since coveredThrough
   * (oldest first, capped per check, remainder named); then,
   * if the hash moved, start the change run exactly once and
   * advance the baseline. A failure (missing data file,
   * collision, input the workflow refuses) is named in the
   * outcome + the asset's lastError and advances NOTHING past
   * the failed item — the next check retries it. One asset's
   * failure never blocks another asset's check. `name`
   * restricts to one asset (unknown name refused named).
   * `nowMs` is injectable for tests of interval math. */
  checkAssets(name?: string, nowMs: number = Date.now()): AssetOutcome[] {
    // Slice 20: only this namespace's assets are checked —
    // queue run in one project never fires another's asset.
    const assets = readAssets(this.stateDir).filter((a) => this.inNamespace(a));
    const selected = name === undefined ? assets : assets.filter((a) => a.name === name);
    if (name !== undefined && selected.length === 0) {
      throw new AssetRefusal(
        `asset refused: no asset ${JSON.stringify(name)} in ${this.stateDir} — nothing checked`,
      );
    }
    const outcomes: AssetOutcome[] = [];
    for (const asset of selected) {
      if (!asset.enabled) {
        outcomes.push({
          asset: asset.name,
          kind: "disabled",
          detail: `asset ${JSON.stringify(asset.name)} is disabled — not checked, change/intervals not accounted`,
        });
        continue;
      }
      const nowIso = new Date(nowMs).toISOString();
      let hash: string;
      let size: number;
      try {
        ({ hash, size } = hashAssetFile(asset.watchPath));
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        this.mutateAsset(asset.name, (a) => {
          a.lastCheckedAt = nowIso;
          a.lastError = error;
        });
        outcomes.push({ asset: asset.name, kind: "failed", detail: error });
        continue;
      }
      let failed = false;
      // Missed intervals first (oldest data first), then the
      // current change.
      if (asset.intervalMs !== undefined && asset.coveredThrough !== undefined) {
        const horizon = intervalStartMs(nowMs, asset.intervalMs);
        let covered = Date.parse(asset.coveredThrough);
        let startedIntervals = 0;
        while (covered < horizon && startedIntervals < MAX_BACKFILL_INTERVALS) {
          try {
            outcomes.push(this.startAssetInterval(asset, covered, hash, true));
          } catch (e) {
            const error = e instanceof Error ? e.message : String(e);
            this.mutateAsset(asset.name, (a) => {
              a.lastCheckedAt = nowIso;
              a.lastError = error;
            });
            outcomes.push({
              asset: asset.name,
              kind: "failed",
              intervalStart: new Date(covered).toISOString(),
              intervalEnd: new Date(covered + asset.intervalMs).toISOString(),
              detail: `missed interval ${new Date(covered).toISOString()}..${new Date(covered + asset.intervalMs).toISOString()} backfill failed: ${error} — coverage not advanced past it, next check retries`,
            });
            failed = true;
            break;
          }
          covered += asset.intervalMs;
          startedIntervals++;
          const coveredIso = new Date(covered).toISOString();
          this.mutateAsset(asset.name, (a) => {
            // Never move coverage backwards (a concurrent
            // explicit backfill may have advanced it further).
            if (a.coveredThrough === undefined || Date.parse(a.coveredThrough) < covered) {
              a.coveredThrough = coveredIso;
            }
          });
          asset.coveredThrough = coveredIso;
        }
        if (!failed && covered < horizon) {
          const remaining = (horizon - covered) / asset.intervalMs;
          outcomes.push({
            asset: asset.name,
            kind: "skipped",
            detail: `${remaining} more missed interval(s) remain past the ${MAX_BACKFILL_INTERVALS}-interval check cap — the next check continues the backfill`,
          });
        }
      }
      if (failed) continue;
      if (hash !== asset.lastHash) {
        const seq = asset.changeCount + 1;
        const runId = assetChangeRunId(asset.name, seq, hash, this.namespace);
        try {
          const r = this.startAssetRun(asset, runId, {
            asset: asset.name,
            kind: "change",
            hash,
            previousHash: asset.lastHash,
            seq,
          });
          // Advance the baseline only now that the change's
          // run exists. The fresh-read guard keeps a
          // concurrent check that already accounted for this
          // exact change from double-counting it.
          this.mutateAsset(asset.name, (a) => {
            a.lastCheckedAt = nowIso;
            if (a.lastHash === hash && a.changeCount >= seq) return;
            a.lastHash = hash;
            a.lastSize = size;
            a.changeCount = Math.max(a.changeCount, seq);
            a.fireCount += 1;
            a.lastFiredAt = nowIso;
            a.lastChangedAt = nowIso;
            a.lastTriggeredRunId = r.runId;
            delete a.lastError;
          });
          outcomes.push({
            asset: asset.name,
            kind: r.started ? "change" : "skipped",
            runId: r.runId,
            status: r.status,
            hash,
            detail: r.started
              ? `data changed (${asset.watchPath} sha256 ${asset.lastHash.slice(0, 12)} -> ${hash.slice(0, 12)}) — started ${r.runId} (status ${r.status})`
              : `data change already started as ${r.runId} (status ${r.status}) — duplicate check, nothing started twice`,
          });
          asset.lastHash = hash;
          asset.changeCount = seq;
        } catch (e) {
          const error = e instanceof Error ? e.message : String(e);
          this.mutateAsset(asset.name, (a) => {
            a.lastCheckedAt = nowIso;
            a.lastError = error;
          });
          outcomes.push({
            asset: asset.name,
            kind: "failed",
            hash,
            detail: `data changed (${asset.watchPath} sha256 ${asset.lastHash.slice(0, 12)} -> ${hash.slice(0, 12)}) but starting the run failed: ${error} — baseline not advanced, next check retries`,
          });
        }
        continue;
      }
      // Unchanged: account the check, clear a stale error
      // (the file is readable again), start nothing.
      this.mutateAsset(asset.name, (a) => {
        a.lastCheckedAt = nowIso;
        a.lastSize = size;
        delete a.lastError;
      });
      if (!outcomes.some((o) => o.asset === asset.name)) {
        outcomes.push({
          asset: asset.name,
          kind: "unchanged",
          hash,
          detail: `unchanged (${asset.watchPath} sha256 ${hash.slice(0, 12)}) — nothing started`,
        });
      }
    }
    return outcomes;
  }

  /** Explicit backfill (slice 12): materialize every partition
   * interval in [from, to) for one asset, one deterministic
   * run per interval, already-materialized intervals skipped
   * named. The whole range validates before anything starts
   * (aligned bounds, cap, asset exists/enabled/partitioned,
   * data file readable). A per-interval failure is named and
   * the rest of the range still materializes; the outcome
   * list says exactly which intervals started, skipped, or
   * failed. Coverage (coveredThrough) advances only when the
   * range is contiguous with it and every interval in the
   * range is accounted for. */
  backfillAsset(name: string, fromRaw: string, toRaw: string): AssetOutcome[] {
    const assets = readAssets(this.stateDir);
    const asset = assets.find((a) => a.name === name && this.inNamespace(a));
    if (!asset) {
      throw new AssetRefusal(
        `asset refused: no asset ${JSON.stringify(name)} in ${this.stateDir} — nothing backfilled`,
      );
    }
    if (!asset.enabled) {
      throw new AssetRefusal(
        `asset refused: asset ${JSON.stringify(name)} is disabled — enable it first; nothing backfilled`,
      );
    }
    if (asset.intervalMs === undefined) {
      throw new AssetRefusal(
        `asset refused: asset ${JSON.stringify(name)} has no partition interval (added without --every) — backfill needs intervals; nothing backfilled`,
      );
    }
    const starts = backfillIntervals(name, asset.intervalMs, fromRaw, toRaw);
    const { hash } = hashAssetFile(asset.watchPath);
    const outcomes: AssetOutcome[] = [];
    let allAccounted = true;
    for (const startMs of starts) {
      try {
        outcomes.push(this.startAssetInterval(asset, startMs, hash, false));
      } catch (e) {
        allAccounted = false;
        const error = e instanceof Error ? e.message : String(e);
        const intervalStart = new Date(startMs).toISOString();
        const intervalEnd = new Date(startMs + asset.intervalMs).toISOString();
        outcomes.push({
          asset: asset.name,
          kind: "failed",
          intervalStart,
          intervalEnd,
          detail: `backfill ${intervalStart}..${intervalEnd} failed: ${error}`,
        });
      }
    }
    if (allAccounted) {
      const from = starts[0];
      const to = starts[starts.length - 1] + asset.intervalMs;
      this.mutateAsset(asset.name, (a) => {
        delete a.lastError;
        if (
          a.coveredThrough !== undefined &&
          Date.parse(a.coveredThrough) >= from &&
          Date.parse(a.coveredThrough) < to
        ) {
          a.coveredThrough = new Date(to).toISOString();
        }
      });
    } else {
      this.mutateAsset(asset.name, (a) => {
        a.lastError = outcomes.find((o) => o.kind === "failed")?.detail;
      });
    }
    return outcomes;
  }

  // ------------------------------------------- schedules (slice 14)
  /** List schedules (fresh read — cross-shift). Corrupt store
   * refuses named (ScheduleRefusal), never an empty list. */
  listSchedules(): Schedule[] {
    return readSchedules(this.stateDir).filter((x) => this.inNamespace(x));
  }

  /** Create a schedule: validate named (exactly one timing,
   * workflow exists, deadline in the future), persist the
   * deadline — creation itself starts nothing; the firing
   * happens on a check at/after nextFireAt, in whatever
   * process runs it, however long after this one exits.
   * Duplicate name refused; store write under the queue lock
   * so it cannot race a check's state advance. */
  addSchedule(input: {
    name: string;
    workflowPath: string;
    input?: unknown;
    adapter?: string;
    owner?: string;
    keep?: boolean;
    at?: string;
    in?: string;
    every?: string;
  }): Schedule {
    const now = new Date();
    const fields = validateSchedule(input, now.getTime());
    return this.withQueueLock(() => {
      const schedules = readSchedules(this.stateDir);
      if (schedules.some((s) => s.name === fields.name && this.inNamespace(s))) {
        throw new ScheduleRefusal(
          `schedule refused: schedule ${JSON.stringify(fields.name)} already exists — remove it first or pick another name; nothing written`,
        );
      }
      const mineSchedules = schedules.filter((x) => this.inNamespace(x)).length;
      if (mineSchedules >= MAX_SCHEDULES) {
        throw new ScheduleRefusal(
          `schedule refused: ${mineSchedules} schedules already exist in namespace ${JSON.stringify(this.namespace)} (max ${MAX_SCHEDULES}) — remove one first; nothing written`,
        );
      }
      const schedule: Schedule = {
        ...fields,
        ...(this.namespace !== DEFAULT_NAMESPACE ? { namespace: this.namespace } : {}),
        enabled: true,
        createdAt: now.toISOString(),
        fireCount: 0,
      };
      schedules.push(schedule);
      writeSchedules(this.stateDir, schedules);
      return schedule;
    });
  }

  /** Remove a schedule by name. Unknown name refused named.
   * Triggered runs and their provenance stay — removal stops
   * future firings, it does not rewrite history. */
  removeSchedule(name: string): Schedule {
    return this.withQueueLock(() => {
      const schedules = readSchedules(this.stateDir);
      const i = schedules.findIndex((s) => s.name === name && this.inNamespace(s));
      if (i < 0) {
        throw new ScheduleRefusal(
          `schedule refused: no schedule ${JSON.stringify(name)} in ${this.stateDir} — nothing removed`,
        );
      }
      const [removed] = schedules.splice(i, 1);
      writeSchedules(this.stateDir, schedules);
      return removed;
    });
  }

  /** Enable/disable a schedule. A disabled schedule stays
   * listed and never fires; slots that pass while disabled
   * are NOT accounted — re-enabling then checking fires the
   * accumulated due slots (missed, named). A completed
   * one-shot timer refuses re-enable named: it fired its
   * once, and resurrecting it would fire a second time
   * under a name whose history says done. */
  setScheduleEnabled(name: string, enabled: boolean): Schedule {
    return this.withQueueLock(() => {
      const schedules = readSchedules(this.stateDir);
      const schedule = schedules.find((s) => s.name === name && this.inNamespace(s));
      if (!schedule) {
        throw new ScheduleRefusal(
          `schedule refused: no schedule ${JSON.stringify(name)} in ${this.stateDir} — nothing changed`,
        );
      }
      if (enabled && schedule.completedAt !== undefined) {
        throw new ScheduleRefusal(
          `schedule refused: schedule ${JSON.stringify(name)} is a completed one-shot timer (fired ${schedule.completedAt} as ${schedule.lastTriggeredRunId ?? "?"}) — it cannot fire again; remove it and add a new timer; nothing changed`,
        );
      }
      schedule.enabled = enabled;
      writeSchedules(this.stateDir, schedules);
      return schedule;
    });
  }

  /** Mutate one stored schedule under the queue lock (fresh
   * read, so a concurrent check's advance is never
   * clobbered). Returns false when it vanished mid-check. */
  private mutateSchedule(name: string, fn: (schedule: Schedule) => void): boolean {
    return this.withQueueLock(() => {
      const schedules = readSchedules(this.stateDir);
      const schedule = schedules.find((s) => s.name === name && this.inNamespace(s));
      if (!schedule) return false;
      fn(schedule);
      writeSchedules(this.stateDir, schedules);
      return true;
    });
  }

  /** Start one schedule firing through the ordinary submit
   * path, or find the deterministic run already started for
   * this exact slot (exactly-once). A runId that exists
   * WITHOUT this schedule's matching provenance is a
   * collision: refused named, nothing started, state not
   * advanced. On a fresh start the timer-fired lifecycle
   * event fires (automations on timer-fired chain off it),
   * carrying the triggered runId + slot. */
  private startScheduleRun(
    schedule: Schedule,
    provenance: ScheduleProvenance,
    firedAtIso: string,
  ): { runId: string; status: string; started: boolean } {
    const runId = scheduleRunId(provenance.schedule, provenance.seq, provenance.scheduledFor, this.namespace);
    const matches = (e: QueueEntry | undefined): boolean => {
      const p = e?.schedule;
      return (
        p !== undefined &&
        p.schedule === provenance.schedule &&
        p.seq === provenance.seq &&
        p.scheduledFor === provenance.scheduledFor
      );
    };
    const existing = this.latestQueueEntry(this.readQueue(), runId);
    if (existing) {
      if (matches(existing)) {
        return { runId, status: existing.status, started: false };
      }
      throw new ScheduleRefusal(
        `schedule ${JSON.stringify(schedule.name)}: triggered runId ${runId} already exists without this schedule's provenance (status ${existing.status}) — nothing started, state not advanced`,
      );
    }
    const input =
      schedule.input !== undefined
        ? substituteScheduleInput(schedule.input, {
            schedule: schedule.name,
            kind: provenance.kind,
            scheduledFor: provenance.scheduledFor,
            firedAt: firedAtIso,
            seq: String(provenance.seq),
            missed: String(provenance.missed),
          })
        : undefined;
    try {
      const submitted = this.submit(schedule.workflowPath, {
        runId,
        input,
        adapter: schedule.adapter,
        launchedBy: `schedule:${schedule.name}`,
        ...(schedule.owner ? { owner: schedule.owner } : {}),
        keep: schedule.keep ? true : undefined,
        schedule: provenance,
      });
      this.notifyEvent("timer-fired", {
        runId: submitted.runId,
        detail: {
          type: "schedule",
          schedule: schedule.name,
          kind: provenance.kind,
          scheduledFor: provenance.scheduledFor,
          seq: provenance.seq,
          missed: provenance.missed,
        },
      });
      return { runId: submitted.runId, status: submitted.status, started: true };
    } catch (e) {
      // A concurrent check won the submit race: the run exists
      // with this provenance — exactly-once, not a failure.
      const winner = this.latestQueueEntry(this.readQueue(), runId);
      if (winner && matches(winner)) {
        return { runId, status: winner.status, started: false };
      }
      throw e;
    }
  }

  /** Check schedules for due firings (slice 14). For each
   * enabled, uncompleted schedule whose nextFireAt has
   * arrived: fire that slot exactly once and advance —
   * one-shot completes, recurring steps to the next
   * epoch-aligned slot and keeps firing while slots are due
   * (missed backlog oldest-first, capped per check,
   * remainder named). A failure (collision, input the
   * workflow refuses, deleted workflow) is named in the
   * outcome + the schedule's lastError and advances NOTHING
   * past the failed slot — the next check retries it. One
   * schedule's failure never blocks another's. `name`
   * restricts to one schedule (unknown name refused named).
   * `nowMs` is injectable for tests of slot math. */
  checkSchedules(name?: string, nowMs: number = Date.now()): ScheduleOutcome[] {
    // Slice 20: only this namespace's schedules fire here.
    const schedules = readSchedules(this.stateDir).filter((x) => this.inNamespace(x));
    const selected = name === undefined ? schedules : schedules.filter((s) => s.name === name);
    if (name !== undefined && selected.length === 0) {
      throw new ScheduleRefusal(
        `schedule refused: no schedule ${JSON.stringify(name)} in ${this.stateDir} — nothing checked`,
      );
    }
    const outcomes: ScheduleOutcome[] = [];
    const nowIso = new Date(nowMs).toISOString();
    for (const schedule of selected) {
      if (schedule.completedAt !== undefined) {
        outcomes.push({
          schedule: schedule.name,
          kind: "completed",
          runId: schedule.lastTriggeredRunId,
          scheduledFor: schedule.lastScheduledFor,
          detail: `one-shot timer already fired ${schedule.completedAt} as ${schedule.lastTriggeredRunId ?? "?"} — complete, never fires again`,
        });
        continue;
      }
      if (!schedule.enabled) {
        outcomes.push({
          schedule: schedule.name,
          kind: "disabled",
          scheduledFor: schedule.nextFireAt,
          detail: `schedule ${JSON.stringify(schedule.name)} is disabled — not checked, due slots not accounted (next ${schedule.nextFireAt})`,
        });
        continue;
      }
      let dueMs = Date.parse(schedule.nextFireAt);
      if (dueMs > nowMs) {
        this.mutateSchedule(schedule.name, (s) => {
          s.lastCheckedAt = nowIso;
          delete s.lastError;
        });
        outcomes.push({
          schedule: schedule.name,
          kind: "not-due",
          scheduledFor: schedule.nextFireAt,
          detail: `not due — next firing ${schedule.nextFireAt} (${dueMs - nowMs}ms from check)`,
        });
        continue;
      }
      let firedSlots = 0;
      let failed = false;
      while (dueMs <= nowMs && firedSlots < MAX_DUE_SLOTS_PER_CHECK) {
        const scheduledFor = new Date(dueMs).toISOString();
        const seq = schedule.fireCount + 1;
        const missed =
          schedule.kind === "every"
            ? dueMs + schedule.everyMs! <= nowMs
            : dueMs < nowMs;
        const provenance: ScheduleProvenance = {
          schedule: schedule.name,
          kind: schedule.kind,
          scheduledFor,
          seq,
          missed,
        };
        let r: { runId: string; status: string; started: boolean };
        try {
          r = this.startScheduleRun(schedule, provenance, nowIso);
        } catch (e) {
          const error = e instanceof Error ? e.message : String(e);
          this.mutateSchedule(schedule.name, (s) => {
            s.lastCheckedAt = nowIso;
            s.lastError = error;
          });
          outcomes.push({
            schedule: schedule.name,
            kind: "failed",
            scheduledFor,
            missed,
            detail: `firing scheduled for ${scheduledFor} failed: ${error} — nextFireAt not advanced, next check retries`,
          });
          failed = true;
          break;
        }
        // Advance only now that the slot's run exists. The
        // fresh-read guard (nextFireAt still this slot) keeps
        // a concurrent check that already accounted for this
        // exact slot from double-counting it.
        const nextMs = schedule.kind === "every" ? dueMs + schedule.everyMs! : null;
        this.mutateSchedule(schedule.name, (s) => {
          s.lastCheckedAt = nowIso;
          if (Date.parse(s.nextFireAt) !== dueMs || s.fireCount >= seq) return;
          s.fireCount = seq;
          s.lastFiredAt = nowIso;
          s.lastScheduledFor = scheduledFor;
          s.lastTriggeredRunId = r.runId;
          delete s.lastError;
          if (nextMs === null) {
            s.completedAt = nowIso;
            s.enabled = false;
          } else {
            s.nextFireAt = new Date(nextMs).toISOString();
          }
        });
        outcomes.push({
          schedule: schedule.name,
          kind: r.started ? "fired" : "skipped",
          runId: r.runId,
          status: r.status,
          scheduledFor,
          missed,
          detail: r.started
            ? `${missed ? "missed slot" : "due"} ${scheduledFor} fired ${r.runId} (status ${r.status})${schedule.kind === "once" ? " — one-shot timer complete" : ""}`
            : `slot ${scheduledFor} already started as ${r.runId} (status ${r.status}) — duplicate check, nothing started twice`,
        });
        schedule.fireCount = seq;
        schedule.lastTriggeredRunId = r.runId;
        firedSlots++;
        if (nextMs === null) {
          schedule.completedAt = nowIso;
          break;
        }
        dueMs = nextMs;
        schedule.nextFireAt = new Date(dueMs).toISOString();
      }
      if (!failed && schedule.kind === "every" && dueMs <= nowMs) {
        const remaining = Math.floor((nowMs - dueMs) / schedule.everyMs!) + 1;
        outcomes.push({
          schedule: schedule.name,
          kind: "skipped",
          scheduledFor: new Date(dueMs).toISOString(),
          detail: `${remaining} more due slot(s) remain past the ${MAX_DUE_SLOTS_PER_CHECK}-slot check cap — the next check continues firing them`,
        });
      }
    }
    return outcomes;
  }

  // ------------------------------------------- driver lock + repair (BRA-72)
  /** The driver lock (BRA-62 G13): one driver per state dir. The lock
   * is a directory `<stateDir>/driver.lock/` — `mkdir` is the atomic
   * primitive (no flock binding in Bun/Node, no new dependency).
   * It holds `holder.json` {pid, startedAt, command} and a `heartbeat`
   * file (ISO timestamp, refreshed every 10s while driving and before
   * / after each entry, so a slow-but-live driver stays fresh even
   * when a blocking trap stalls the event loop between refreshes).
   * A lock is STALE when its holder pid is dead (kill(pid, 0) throws
   * ESRCH) — a crashed driver leaves exactly this behind. A lock is
   * LIVE when the pid is alive and the heartbeat is fresh. A lock is
   * AMBIGUOUS when the pid is alive but the heartbeat is stale
   * (probably a reused pid, or a driver wedged in a blocking call):
   * refuse by default; `--force` on `queue repair` breaks it, loudly,
   * and only a human who has confirmed the holder is dead may use it
   * — never the tick agent, never automation. The lock is held for
   * the WHOLE drive (acquired in runQueue, released in a finally),
   * so a second driver — manual or a second tick agent — fails
   * loudly instead of corrupting a run (startRunFrom deletes the
   * journal on a re-run). */
  lastRepairReport: RepairReport | null = null;

  private driverLockDir(): string {
    return path.join(this.stateDir, "driver.lock");
  }
  private readLockHolder(dir: string): DriverLockHolder | null {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, "holder.json"), "utf8"));
      if (parsed && typeof parsed.pid === "number") return parsed as DriverLockHolder;
      return null;
    } catch {
      return null;
    }
  }
  private readLockHeartbeat(dir: string): number | null {
    try {
      const ms = Date.parse(fs.readFileSync(path.join(dir, "heartbeat"), "utf8").trim());
      return Number.isFinite(ms) ? ms : null;
    } catch {
      return null;
    }
  }
  private writeLockHeartbeat(dir: string): void {
    // tmp+rename: a torn heartbeat must never corrupt the holder file.
    const tmp = path.join(dir, `.heartbeat.${process.pid}.tmp`);
    fs.writeFileSync(tmp, new Date().toISOString());
    fs.renameSync(tmp, path.join(dir, "heartbeat"));
  }
  /** Best-effort heartbeat refresh (the lock dir may have been
   * force-broken out from under this drive — never fail a drive
   * over it). */
  private refreshLockHeartbeat(): void {
    try {
      this.writeLockHeartbeat(this.driverLockDir());
    } catch {
      /* best-effort */
    }
  }
  /** Is the lock in `dir` live, stale, or ambiguous? */
  private inspectDriverLock(dir: string): "live" | "stale" | "ambiguous" {
    const holder = this.readLockHolder(dir);
    if (!holder) {
      // No holder record: a holder may be mid-write (it just created
      // the dir). Young = live, old = stale.
      let ageMs = Number.POSITIVE_INFINITY;
      try {
        ageMs = Date.now() - fs.statSync(dir).mtimeMs;
      } catch {
        return "stale";
      }
      return ageMs > DRIVER_LOCK_EMPTY_GRACE_MS ? "stale" : "live";
    }
    let alive = false;
    try {
      process.kill(holder.pid, 0);
      alive = true;
    } catch (e: any) {
      if (e?.code === "ESRCH") alive = false;
      else if (e?.code === "EPERM") alive = true; // exists, cannot signal
      else throw e;
    }
    if (!alive) return "stale";
    const beat = this.readLockHeartbeat(dir);
    if (beat === null) return "ambiguous";
    return Date.now() - beat > DRIVER_LOCK_AMBIGUOUS_MS ? "ambiguous" : "live";
  }
  /** Acquire the driver lock for the whole drive (non-blocking).
   * Throws HostRefusalError when a live driver holds it. A stale
   * lock is broken (its holder is provably gone) and the acquire
   * retried. `force` breaks an ambiguous — or live — lock, loudly;
   * only a human who has confirmed the holder is dead may pass it. */
  acquireDriverLock(opts: { force?: boolean } = {}): DriverLockHandle {
    const dir = this.driverLockDir();
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        fs.mkdirSync(dir);
      } catch (e: any) {
        if (e?.code !== "EEXIST") throw e;
        const verdict = this.inspectDriverLock(dir);
        const holder = this.readLockHolder(dir);
        if (verdict === "live" && !opts.force) {
          throw new HostRefusalError(
            `driver already running for ${this.stateDir} (pid ${holder?.pid ?? "?"}, started ${holder?.startedAt ?? "?"}) — refusing to drive concurrently; wait for it to finish, or run \`agentts queue repair\` once it is gone`,
          );
        }
        if (verdict === "ambiguous" && !opts.force) {
          throw new HostRefusalError(
            `driver lock for ${this.stateDir} is ambiguous (pid ${holder?.pid} alive but heartbeat stale — probably a reused pid, or a driver wedged in a blocking call) — refusing to break it; confirm the holder is dead, then \`agentts queue repair --force\``,
          );
        }
        // Stale, or forced: break it and retry. A forced break is
        // loud — the caller (queue repair) prints it.
        if (opts.force) {
          console.error(
            `WARNING: forcibly breaking the driver lock for ${this.stateDir} (holder pid ${holder?.pid ?? "?"}, verdict ${verdict}) — only valid after confirming the holder is dead`,
          );
        }
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          /* fall through to the retry */
        }
        continue;
      }
      // We own it now.
      const holder: DriverLockHolder = {
        pid: process.pid,
        startedAt: new Date().toISOString(),
        command: process.argv.slice(1).join(" ") || "agentts",
      };
      fs.writeFileSync(path.join(dir, "holder.json"), JSON.stringify(holder, null, 2));
      this.writeLockHeartbeat(dir);
      const timer = setInterval(() => {
        try {
          this.writeLockHeartbeat(dir);
        } catch {
          /* heartbeat is best-effort; pid liveness is the signal */
        }
      }, DRIVER_LOCK_HEARTBEAT_MS);
      (timer as unknown as { unref?: () => void }).unref?.();
      return { stateDir: path.resolve(this.stateDir), heartbeatTimer: timer };
    }
    throw new HostRefusalError(`could not acquire the driver lock for ${this.stateDir} after 3 attempts`);
  }
  /** Release a lock this process holds. Only removes the lock dir
   * when the holder pid is ours — never delete another driver's lock. */
  releaseDriverLock(handle: DriverLockHandle): void {
    clearInterval(handle.heartbeatTimer);
    const dir = this.driverLockDir();
    const holder = this.readLockHolder(dir);
    if (holder?.pid === process.pid) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best-effort: a leftover dir with a dead pid is stale and
           the next acquirer breaks it */
      }
    }
  }
  /** Repair stranded "running" queue entries (BRA-62 G2). CALLER MUST
   * HOLD the driver lock: the lock is what makes "running" mean
   * "stranded" — with no live driver, every running entry's driver
   * is provably gone, so flipping one is safe. Never flips an entry
   * while a driver might be alive. Every action is reported
   * (returned) and journaled on the run as a `queue-repaired` event
   * — except for a never-started run, whose journal startRunFrom
   * deletes when it is re-driven; the printed report is the record
   * there. "held" entries are never touched (a gate answer may be
   * pending — held is a legitimate state, not a stranded one). */
  private repairStrandedEntries(): RepairReport {
    // BRA-82: a read-modify-write — hold the enqueue lock across
    // it (inside the driver lock, which the caller holds) so a
    // concurrent submit cannot interleave and lose either the
    // repair flip or the new entry.
    return this.withQueueLock(() => {
    const q = this.readQueue();
    const actions: RepairAction[] = [];
    let changed = false;
    for (const entry of q) {
      if (entry.status !== "running") continue;
      // Slice 20: another namespace's stranded entry is its
      // own project's repair — never flipped or journaled
      // from here (its driver lock story is the same, but
      // the decision belongs to that namespace's queue run).
      if (!this.inNamespace(entry)) continue;
      const action = this.classifyStrandedEntry(entry);
      actions.push(action);
      if (action.to !== "left-running") {
        entry.status = action.to;
        if (action.to === "failed") entry.error = action.error ?? action.reason;
        changed = true;
      }
      this.journalEvent(entry.runId, {
        event: "queue-repaired",
        runId: entry.runId,
        from: "running",
        to: action.to,
        reason: action.reason,
      });
    }
    if (changed) this.writeQueue(q);
    return { inspected: actions.length, actions };
    });
  }
  /** Classify one stranded "running" entry by verifying its state
   * against the journal + registry + blob on disk. */
  private classifyStrandedEntry(entry: QueueEntry): RepairAction {
    const runId = entry.runId;
    const events = this.journal(runId);
    const completed = events.some((e) => e.event === "lifecycle" && e.lifecycle === "completed");
    if (completed) {
      // The C host writes the result file immediately BEFORE the
      // lifecycle "completed" event, so a completed event means the
      // run finished — the driver crashed before the queue write.
      const hasResult = fs.existsSync(this.resultPath(runId));
      return {
        runId,
        from: "running",
        to: "done",
        reason: `journal shows lifecycle completed — the run finished and the driver crashed before the queue write${hasResult ? "" : " (result file missing — \`agentts result\` will report it)"}`,
      };
    }
    const failedEv = events.find((e) => e.event === "lifecycle" && e.lifecycle === "failed");
    if (failedEv) {
      const err = typeof failedEv.error === "string" && failedEv.error.length > 0 ? failedEv.error : "run failed (see journal)";
      return { runId, from: "running", to: "failed", reason: `journal shows lifecycle failed: ${err}`, error: err };
    }
    const reg = this.registry.get(runId);
    if (reg) {
      if (reg.rc === 2 || reg.rc === 3) {
        if (fs.existsSync(this.blobPath(runId))) {
          return {
            runId,
            from: "running",
            to: "queued",
            reason: "suspended at a trap/fork with its snapshot blob on disk — re-drive resumes from the blob (the BRA-75 journal check guards re-dispatch)",
          };
        }
        return {
          runId,
          from: "running",
          to: "failed",
          reason: "suspended but the snapshot blob is missing — the run cannot be resumed (G1); marking failed rather than re-driving into a doomed resume",
          error: "snapshot blob missing; cannot resume",
        };
      }
      if (reg.rc === 0) {
        return { runId, from: "running", to: "done", reason: "registry shows the run completed" };
      }
      if (reg.rc === 1) {
        // G1 (BRA-74): the last slice ended rc 1. The lifecycle checks above already ran, so
        // there is no lifecycle "failed" event — this is a C-host crash mid-slice, not a workflow
        // failure. The last blob is the resume point.
        if (fs.existsSync(this.blobPath(runId))) {
          return {
            runId,
            from: "running",
            to: "queued",
            reason: "C-host crash mid-slice (registry shows exit 1, no lifecycle-failed event) — last snapshot blob intact, re-drive resumes from the blob (G1; the BRA-75 journal check guards re-dispatch)",
          };
        }
        return {
          runId,
          from: "running",
          to: "failed",
          reason: "C-host crash mid-slice (registry shows exit 1) but the snapshot blob is missing — the run cannot be resumed",
          error: "snapshot blob missing; cannot resume after C-host crash",
        };
      }
      return {
        runId,
        from: "running",
        to: "failed",
        reason: `registry shows the run exited ${reg.rc}`,
        error: `run exited ${reg.rc}`,
      };
    }
    // No registry entry: the run either never started, or its
    // registry record is lost. DISPATCH activity in the journal is
    // the tell — a dispatch only happens on a drive after the
    // suspension completed and the registry entry was saved (the
    // dispatch path runs on a subsequent drive; see driveStepOnce),
    // so a dispatch event with no registry entry means the record
    // is gone, and re-driving would restart from scratch and could
    // double-execute the dispatched trap. A plain "trap" or "fork"
    // event does NOT imply a saved registry: it is the suspension
    // itself, journaled by ingestLog when the slice exits — ~80ms
    // before the registry entry is saved (defect 17; measured 82ms
    // in the first-slice probe). A fresh process in that window sees
    // the trap/fork event but no registry entry, and the run is
    // healthy, mid-suspension — the trap was never dispatched, so
    // re-driving starts it fresh without double-executing anything.
    // (A "trap-error" IS a dispatch event: the C host emits it on
    // resume when the delivered answer is a throw — the dispatch
    // happened. The fatal case never reaches here: the lifecycle
    // "failed" check above runs first.)
    // Fork-from-trap: seeded trap-dispatched events (forkSeed) are
    // replay record, not dispatch activity — a fork whose driver
    // died before its registry entry landed re-drives from scratch
    // and replays the seed, executing nothing twice. For a fork
    // entry the tell is a FRESH dispatch (trap-dispatch, or a
    // non-seeded trap-dispatched) past the boundary: only that
    // could double-execute. Replayed trap-result/trap-error events
    // alone are safe to re-drive for the same reason.
    const dispatchActivity = entry.forkedFrom
      ? events.some(
          (e) => (e.event === "trap-dispatch" || e.event === "trap-dispatched") && e.forkSeed !== true,
        )
      : events.some(
          (e) =>
            ["trap-dispatch", "trap-dispatched", "trap-result", "trap-error"].includes(e.event) &&
            e.forkSeed !== true,
        );
    if (dispatchActivity) {
      // BRA-84: when the missing entry is missing because its file
      // was corrupt with no usable backup (not merely never
      // written), say so — the repair report is the operator-visible
      // surface for a run that would otherwise look like an
      // unexplained inconsistency. The verdict is unchanged
      // (left-running): re-driving would restart from scratch and
      // could double-execute the dispatched trap.
      const corruptEntry = this.corruptRunEntryStems.has(prefixFor(runId));
      return {
        runId,
        from: "running",
        to: "left-running",
        reason: corruptEntry
          ? "journal shows dispatch activity but the registry entry file is corrupt and no usable backup exists (see corruption.log) — state is inconsistent (registry lost); re-driving would restart from scratch and could double-execute the dispatched trap. Left for a human to inspect."
          : "journal shows dispatch activity but there is no registry entry — state is inconsistent (registry lost); re-driving would restart from scratch and could double-execute the dispatched trap. Left for a human to inspect.",
      };
    }
    // No dispatch activity: either the run never started, or it
    // suspended at a plain trap/fork and the registry entry had not
    // landed yet (the suspend window). Either way the trap was never
    // dispatched, so re-driving starts it fresh without
    // double-executing anything (the BRA-75 journal check guards
    // the resume path when a blob is present).
    const suspendedAtTrap = events.some((e) => e.event === "trap" || e.event === "fork");
    return {
      runId,
      from: "running",
      to: "queued",
      reason: suspendedAtTrap
        ? "no registry entry and no dispatch activity — the run suspended at a trap/fork but the registry entry had not landed yet (the suspend window: the journal event lands ~80ms before the registry entry is saved); the trap was never dispatched, so re-drive starts it fresh"
        : "no registry entry and no dispatch activity in the journal — the run never started (driver crashed before the first slice); re-drive starts it fresh",
    };
  }
  /** Repair stranded "running" entries: acquire the driver lock,
   * repair, release. Throws HostRefusalError when a live driver
   * holds the lock. `force` breaks an ambiguous (or live) lock —
   * human-only, after confirming the holder is dead. */
  repairQueue(opts: { force?: boolean } = {}): RepairReport {
    const lock = this.acquireDriverLock(opts);
    try {
      return this.repairStrandedEntries();
    } finally {
      this.releaseDriverLock(lock);
    }
  }

  /** Async tail-loss detection (slice 6): an async run whose
   * snapshot/registry say it suspended (rc 1/2/3) but whose
   * journal ON DISK lacks that suspension point — the driver
   * was killed before the buffered tail flushed, so the blob
   * is ahead of the journal and resuming from it would
   * dispatch a trap the journal never recorded (and lose
   * the recorded answers' provenance). Returns the recovery
   * facts, or null when the journal covers the suspension
   * (ordinary resume), the run is sync (its journal is never
   * behind — a missing suspension point there is the
   * existing loud-failure path, untouched), or this process
   * still holds the buffered tail (nothing was lost).
   * The journal is re-read from disk, never the cache: a
   * cache loaded before the kill could hide flushed events
   * and false-trigger a restart. A torn final line (host
   * loss mid-flush) is quarantined named by the parse, as
   * always — recovery proceeds on the readable prefix. */
  private asyncTailLost(
    entry: QueueEntry,
  ): { pendingOrdinal: number | null; recordedTraps: number; journalEvents: number } | null {
    if (entry.durability !== "async") return null;
    const reg = this.registry.get(entry.runId);
    if (!reg || (reg.rc !== 1 && reg.rc !== 2 && reg.rc !== 3)) return null;
    const jf = this.journalPath(entry.runId);
    const onDisk = fs.existsSync(jf) ? this.parseJournalLines(jf, entry.runId) : [];
    // Events this process still holds buffered are not lost —
    // count them (a same-process re-drive sees its whole
    // journal). But a fresh driver's buffer holding only the
    // queue-repaired event it just journaled must not mask
    // the tail its predecessor lost, so the check is on the
    // merged record, not on buffer non-emptiness.
    const buffered = (this.journalBuffers.get(entry.runId)?.lines ?? []).flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
    const events = [...onDisk, ...buffered];
    if (!this.journals.has(entry.runId)) this.journals.set(entry.runId, onDisk);
    if (
      events.some(
        (e) => e.event === "lifecycle" && (e.lifecycle === "completed" || e.lifecycle === "failed"),
      )
    ) {
      return null;
    }
    const trapOrdinals = events
      .filter((e) => e.event === "trap" && typeof e.ordinal === "number")
      .map((e) => e.ordinal as number);
    const maxTrapOrdinal = trapOrdinals.length ? Math.max(...trapOrdinals) : null;
    const hasFork = events.some((e) => e.event === "fork");
    const lost =
      reg.rc === 2
        ? reg.ordinal === null || maxTrapOrdinal === null || maxTrapOrdinal < reg.ordinal
        : reg.rc === 3
          ? !hasFork
          : maxTrapOrdinal === null && !hasFork;
    if (!lost) return null;
    const recorded = new Set(
      events
        .filter(
          (e) =>
            (e.event === "trap-dispatched" || e.event === "trap-result" || e.event === "trap-error") &&
            typeof e.trapId === "string",
        )
        .map((e) => e.trapId as string),
    );
    return {
      pendingOrdinal: reg.ordinal,
      recordedTraps: recorded.size,
      journalEvents: events.length,
    };
  }

  /** Durability recovery (slice 6): name the lost tail in
   * the journal (write-through + fsync — the recovery record
   * itself must never be buffered), then clear the
   * registry/checkpoint so the caller restarts the run from
   * its input with the flushed journal kept: recorded trap
   * answers replay from it (BRA-75), unrecorded traps
   * re-dispatch — the named async tradeoff, never silent
   * corruption and never a torn-record crash. */
  private beginDurabilityRecovery(
    entry: QueueEntry,
    lost: { pendingOrdinal: number | null; recordedTraps: number; journalEvents: number },
  ): void {
    this.flushDurability(entry.runId);
    const event = {
      event: "durability-recovery",
      runId: entry.runId,
      durability: "async",
      pendingOrdinal: lost.pendingOrdinal,
      recordedTraps: lost.recordedTraps,
      journalEvents: lost.journalEvents,
      reason:
        "async durability: the driver was killed before the buffered journal tail flushed, so the snapshot is ahead of the journal on disk — restarting from the input; recorded trap answers are reused, unrecorded steps re-run",
      wallTs: new Date().toISOString(),
    };
    fs.mkdirSync(path.join(this.stateDir, "journals"), { recursive: true });
    fs.appendFileSync(this.journalPath(entry.runId), JSON.stringify(event) + "\n");
    this.fsyncJournal(entry.runId);
    const list = this.journals.get(entry.runId);
    if (list !== undefined) list.push(event);
    console.error(
      `durability-recovery: run ${entry.runId} (async) lost its unflushed journal tail — restarting from input, ${lost.recordedTraps} recorded trap answer(s) reused, unrecorded steps re-run`,
    );
    this.registry.delete(entry.runId);
    this.finished.delete(entry.runId);
    this.saveRunEntry(entry.runId);
    this.discardCheckpoint(entry.runId);
    this.keepJournalOnStart.add(entry.runId);
  }

  /** Drive every queued run to completion (or a held gate). This is
   * THE run path — submit → runQueue → result. Priority order
   * (BRA-49): highest priority first (1 urgent … 4 low, missing =
   * 3), FIFO inside a tier. Sequential, coordinator executes
   * directly — no worker pool (BRA-48/49). Returns the entries with
   * their final statuses. A queued entry whose run is already
   * started (held at a gate, answer delivered) is RESUMED, not
   * restarted — startRun would wipe its journal and snapshot. */
  async runQueue(): Promise<QueueEntry[]> {
    const lock = this.acquireDriverLock();
    try {
      // G2 (BRA-72): with the lock held no driver is alive, so every
      // "running" entry is provably stranded — repair them before
      // driving. The report is stashed for the CLI to print; a repair
      // is never silent.
      this.lastRepairReport = this.repairStrandedEntries();
      // Assets (slice 12): a data change / missed interval
      // starts its run before the drive snapshot, so the
      // triggered run drives in THIS queue run — the change
      // starts the work with no separate check step and no
      // polling daemon. A corrupt asset store or a failed
      // firing is named on stderr and never breaks the drive
      // (the baseline/coverage did not advance; the next drive
      // retries). Unchanged/disabled assets stay silent here —
      // `asset check` is the verbose verb.
      try {
        for (const outcome of this.checkAssets()) {
          if (outcome.kind !== "unchanged" && outcome.kind !== "disabled") {
            console.error(`asset ${JSON.stringify(outcome.asset)}: ${outcome.detail}`);
          }
        }
      } catch (e) {
        console.error(
          `asset check failed before drive: ${e instanceof Error ? e.message : String(e)} — driving the queue anyway`,
        );
      }
      // Schedules (slice 14): a durable timer / recurring
      // slot that came due while no process was running
      // fires before the drive snapshot, so the triggered
      // run drives in THIS queue run — the deadline survives
      // kills and downtime with no polling daemon. A corrupt
      // schedule store or a failed firing is named on stderr
      // and never breaks the drive (nextFireAt did not
      // advance; the next drive retries). Not-due/disabled/
      // completed schedules stay silent here — `schedule
      // check` is the verbose verb.
      try {
        for (const outcome of this.checkSchedules()) {
          if (outcome.kind !== "not-due" && outcome.kind !== "disabled" && outcome.kind !== "completed") {
            console.error(`schedule ${JSON.stringify(outcome.schedule)}: ${outcome.detail}`);
          }
        }
      } catch (e) {
        console.error(
          `schedule check failed before drive: ${e instanceof Error ? e.message : String(e)} — driving the queue anyway`,
        );
      }
      // Deadlines (next-slices slice 3): forecast every live
      // deadline-carrying run before driving, so an at-risk /
      // forecast-miss alert fires pre-miss in this process —
      // named on stderr + journal + event bus, never breaking
      // the drive. No daemon: a run crossing into forecast-
      // miss mid-drive alerts at the next check/drive.
      try {
        for (const outcome of this.checkDeadlines()) {
          if (outcome.alerted) {
            console.error(
              `deadline-forecast: run ${outcome.forecast.runId} ${outcome.forecast.level} — ${forecastDetail(outcome.forecast)}`,
            );
          }
        }
      } catch (e) {
        console.error(
          `deadline check failed before drive: ${e instanceof Error ? e.message : String(e)} — driving the queue anyway`,
        );
      }
      // Parent-close policies (slice 13): a parent that closed
      // in a process that died before applying its children's
      // policies gets them applied now, before driving — a
      // terminated child never drives, a cancel-requested child
      // is delivered below, an abandoned child drives on.
      // Named on stderr like asset outcomes; a reconcile failure
      // never breaks the drive (the markers did not advance;
      // the next drive retries).
      try {
        for (const outcome of this.reconcileParentClosePolicies()) {
          console.error(
            `parent-close: child ${outcome.childRunId} policy "${outcome.policy}" -> ${outcome.action} (reconciled)`,
          );
        }
      } catch (e) {
        console.error(
          `parent-close reconcile failed before drive: ${e instanceof Error ? e.message : String(e)} — driving the queue anyway`,
        );
      }
      // Approval-escalation wake sweep (PM 2026-12-23c slice
      // 4): a held approval whose wakeAtMs (next escalation
      // or expiry, journaled on approval-parked/-escalated)
      // has passed is re-queued so THIS drive re-dispatches
      // the trap and the resolver escalates/expires it named
      // — no polling daemon, the deadline survives process
      // exits in the journal. A sweep failure never breaks
      // the drive (the next drive retries).
      try {
        const nowMs = Date.now();
        for (const entry of this.readQueue()) {
          if (entry.status !== "held" || !this.inNamespace(entry)) continue;
          let wake: any = null;
          for (const e of this.journal(entry.runId)) {
            if (e.event === "approval-parked" || e.event === "approval-escalated") wake = e;
            else if ((e.event === "approval-approved" || e.event === "approval-rejected" ||
                      e.event === "approval-expired") && wake && e.trapId === wake.trapId) wake = null;
            else if ((e.event === "trap-result" || e.event === "trap-error") && wake && e.trapId === wake.trapId) wake = null;
          }
          if (wake && Number.isFinite(wake.wakeAtMs) && wake.wakeAtMs <= nowMs) {
            this.updateQueueEntry(entry.runId, (e) => {
              if (e.status === "held") e.status = "queued";
            });
          }
        }
      } catch (e) {
        console.error(
          `approval wake sweep failed before drive: ${e instanceof Error ? e.message : String(e)} — driving the queue anyway`,
        );
      }
      // Automations (slice 11): a lifecycle event during this
      // drive starts the rule's run synchronously; that triggered
      // run is driven in a follow-up pass of THIS drive, so the
      // chain completes with no polling and no second queue run.
      // Pass 0 is the ordinary snapshot (BRA-82: entries enqueued
      // mid-drive by hand still wait for the next drive); later
      // passes drive only automation-triggered entries not yet
      // driven. Bounded by the chain depth cap + 1 passes.
      const drivenThisDrive = new Set<string>();
      // Slice 13: detached children enqueued mid-drive also
      // drive in follow-up passes (an abandoned child completes
      // in the same queue run; a terminated one is already
      // cancelled and skipped; a cancel-requested one is
      // delivered, not driven). The bound covers the deepest
      // automation chain plus the deepest child chain; the
      // depth caps make both finite.
      for (let pass = 0; pass <= MAX_AUTOMATION_DEPTH + MAX_CHILD_DEPTH + 1; pass++) {
      const q = this.readQueue();
      const order = q
        // Slice 20: this drive drives ONLY its namespace's
        // runs — another project's queued work neither runs
        // nor is reported here.
        .filter((e) => this.inNamespace(e))
        .filter((e) => pass === 0 || ((e.automation !== undefined || e.child !== undefined || e.continuedFrom !== undefined) && !drivenThisDrive.has(e.runId)))
        .map((e, i) => ({ e, i }))
        .sort((a, b) => {
          const pa = typeof a.e.priority === "number" ? a.e.priority : 3;
          const pb = typeof b.e.priority === "number" ? b.e.priority : 3;
          if (pa !== pb) return pa - pb;
          if (a.e.enqueuedAt !== b.e.enqueuedAt) return a.e.enqueuedAt < b.e.enqueuedAt ? -1 : 1;
          return a.i - b.i;
        })
        .map((x) => x.e);
      if (!order.some((e) => e.status === "queued" || (e.status === "held" && e.cancelRequested))) break;
      for (const entry of order) {
        // Slice 13: a pending cooperative cancellation request
        // is DELIVERED at this drive, never driven past — fresh
        // read, because the parent may have closed earlier in
        // this same pass after the snapshot was taken.
        const fresh = this.latestQueueEntry(this.readQueue(), entry.runId);
        if (fresh?.cancelRequested && (fresh.status === "queued" || fresh.status === "held")) {
          drivenThisDrive.add(entry.runId);
          await this.deliverCancelRequest(fresh);
          continue;
        }
        if (entry.status !== "queued") continue;
        // Pools (next-slices slice 1): admission is decided
        // here, at drive time — a pooled run past the limit
        // or the rate cap stays queued, named (poolWait on
        // the entry, pool-wait in its journal), FIFO. It is
        // not failed and not dropped; a later drive admits
        // it when a slot/window frees.
        if (!this.poolAdmission(entry)) continue;
        drivenThisDrive.add(entry.runId);
        // BRA-82: the status flip re-reads the queue under the
        // enqueue lock (updateQueueEntry) instead of writing back
        // this drive's snapshot — a submit landing mid-drive
        // would otherwise be clobbered by the next write of the
        // stale snapshot. Entries enqueued after the snapshot
        // above are simply not driven this pass; they stay queued
        // for the next drive.
        // BRA-211 check-then-act (check 1 of 2 — drive start): flip
        // queued -> running only when the entry is still queued — a
        // cancel landing between the snapshot read and this flip
        // must not resurrect the run. A flip that finds the entry
        // no longer queued skips the drive for it.
        let flipped = false;
        this.updateQueueEntry(entry.runId, (e) => {
          if (e.status === "queued") {
            e.status = "running";
            flipped = true;
          }
        });
        if (!flipped) continue;
        // BRA-211 check-then-act (check 2 of 2 — before the first
        // slice): the flip above and the first slice are separated
        // by an await (adapterForEntry below), so a cancel from
        // another process can land in between. Re-read the live
        // entry and skip the drive when it is cancelled — the run's
        // state is the source of truth, not this drive's snapshot.
        // The per-step check inside driveToCompletion covers every
        // advance after the first.
        if (this.isRunCancelled(entry.runId)) continue;
        // Fresh heartbeat before a drive that may block the event
        // loop for minutes (a long exec/sleep trap stalls the
        // interval refresh above).
        this.refreshLockHeartbeat();
        // The adapter is a property of the RUN (chosen at submit and
        // recorded on the queue entry), not of the driving process: a
        // `queue run` in a fresh process must drive the run with the
        // adapter it was submitted with, not the Host's default. Swap
        // it in for this entry only (runQueue drives entries one at a
        // time, so the swap is safe) and restore it afterwards.
        const prevAdapter = this.adapter;
        try {
          this.adapter = await this.adapterForEntry(entry);
          let rc: number;
          const suspended = this.registry.get(entry.runId);
          // Slice 6: an async run whose unflushed tail died
          // with its driver restarts from its input (recorded
          // answers replayed, recovery named) instead of
          // resuming a blob its journal cannot account for.
          const tailLost = this.asyncTailLost(entry);
          if (tailLost) {
            this.beginDurabilityRecovery(entry, tailLost);
            rc = await this.startRun(entry.workflowPath, entry.runId, entry.input);
            const fz = this.frozenCopies.get(entry.runId);
            const tp = this.trapPins.get(entry.runId);
            this.journalEvent(entry.runId, {
              event: "queue-started",
              runId: entry.runId,
              ...(fz ? { frozenHash: fz.hash } : {}),
              ...(tp ? { trapPin: tp.files } : {}),
              engineVersion: this.engineVersion(),
              durabilityRecovery: true,
            });
            rc = this.driveToCompletion(entry.runId);
          } else if (suspended && (suspended.rc === 2 || suspended.rc === 3)) {
            // Already started (held): resume it from its snapshot.
            // G10 (BRA-71): refuse loudly FIRST when the engine
            // changed under the run — a snapshot is same-engine-only.
            this.assertEngineVersion(entry.runId, suspended, entry);
            this.ensureExtraction(entry.runId);
            rc = this.driveToCompletion(entry.runId);
          } else if (suspended && suspended.rc === 1) {
            // G1 (BRA-74): the last slice ended rc 1. The journal says whether it was a genuine
            // workflow failure (lifecycle "failed" — fail it with that reason) or a C-host crash
            // (no lifecycle event — resume from the last intact blob instead of restarting from
            // scratch, which would wipe the journal and could double-execute the dispatched trap).
            // resumeFromCrash throws loudly when the run cannot be resumed.
            const outcome = this.classifySliceCrash(entry.runId);
            if (outcome === "completed") {
              rc = 0;
            } else if (outcome === "failed") {
              rc = 1;
            } else if (this.resumeFromCrash(entry.runId)) {
              this.ensureExtraction(entry.runId);
              rc = this.driveToCompletion(entry.runId);
            } else {
              throw new Error(
                `C host crashed mid-slice on ${entry.runId} and the run cannot be resumed (no intact snapshot blob or no suspension point in the journal) — see the host-crash journal event; restore the blob or start a fresh run`,
              );
            }
          } else {
            rc = await this.startRun(entry.workflowPath, entry.runId, entry.input);
            // The frozen hash + engine version that started this run
            // (BRA-71): the forensics record of which source and
            // which engine build the run executes under. The
            // trap-code pin (BRA-89) joins them: which trap code
            // the run's answers are pinned to.
            const fz = this.frozenCopies.get(entry.runId);
            const tp = this.trapPins.get(entry.runId);
            this.journalEvent(entry.runId, {
              event: "queue-started",
              runId: entry.runId,
              ...(fz ? { frozenHash: fz.hash } : {}),
              ...(tp ? { trapPin: tp.files } : {}),
              engineVersion: this.engineVersion(),
            });
            rc = this.driveToCompletion(entry.runId);
          }
          if (this.pendingGate.has(entry.runId) || this.pendingCostPark.has(entry.runId) || this.pendingHeartbeatPark.has(entry.runId) || this.hasHeldChildRun(entry.runId)) {
            entry.status = "held";
          } else if (rc === 0) {
            // Slice 7 settle check: a run submitted by pinned
            // ref with a DECLARED output schema must satisfy
            // it to settle done — a mismatch is a named
            // failure (queue error + journal event), never a
            // silent done carrying an out-of-contract result.
            const refOutputError = this.workflowRefOutputError(entry);
            if (refOutputError) {
              entry.status = "failed";
              entry.error = refOutputError;
              this.journalEvent(entry.runId, {
                event: "workflow-ref-output-mismatch",
                runId: entry.runId,
                ref: entry.workflowRef?.ref,
                error: refOutputError,
              });
            } else {
              entry.status = "done";
            }
          } else {
            entry.status = "failed";
            // Prefer the recorded failure reason: the C host writes the
            // exception's "Name: message" on the failed lifecycle
            // event. Fall back to the exit code when there is none.
            const failed = this.journal(entry.runId).find(
              (e) => e.event === "lifecycle" && e.lifecycle === "failed",
            );
            entry.error =
              failed && typeof failed.error === "string" && failed.error.length > 0
                ? failed.error
                : `run exited ${rc}`;
          }
        } catch (e) {
          entry.status = "failed";
          entry.error = e instanceof Error ? e.message : String(e);
        } finally {
          this.adapter = prevAdapter;
        }
        // BRA-82: same fresh-read status write as the "running"
        // flip above — the entry's final status/error are copied
        // onto the current queue, never written back over a
        // snapshot that predates a concurrent submit.
        // BRA-211 check-then-act (backstop): a cancel landing
        // mid-drive wins over the drive's outcome — never overwrite
        // a "cancelled" entry with the slice's done/failed. The
        // per-step check in driveToCompletion normally stops the
        // drive before another advance; this flip covers the slice
        // already in flight when the cancel landed. The cancelled
        // run is never driven again; its slice result is discarded,
        // not reported.
        const finalStatus = entry.status;
        const finalError = entry.error;
        this.updateQueueEntry(entry.runId, (e) => {
          if (e.status !== "cancelled") {
            e.status = finalStatus;
            if (finalError !== undefined) e.error = finalError;
          }
        });
        // BRA-211: re-read the live entry — a cancel landing
        // mid-drive suppresses the completion/failure notification
        // and the ledger record. A cancelled run is neither done
        // nor failed; like a held run it leaves no ledger entry.
        const liveStatus = this.latestQueueEntry(this.readQueue(), entry.runId)?.status;
        const terminalStatus = liveStatus === "cancelled" ? "cancelled" : entry.status;
        // The state above is durable (queue.json written) before the
        // event fires: a tick agent woken by it reads the new status.
        if (terminalStatus === "done") {
          this.notifyEvent("workflow-completed", { runId: entry.runId });
        } else if (terminalStatus === "failed") {
          this.notifyEvent("workflow-failed", { runId: entry.runId, detail: { error: entry.error ?? null } });
        } else if (terminalStatus === "held") {
          // A cost-parked run wakes the tick agent under its own
          // name, with the park detail — it needs a budget
          // decision, not a gate answer.
          const park = this.pendingCostPark.get(entry.runId);
          const hbPark = this.pendingHeartbeatPark.get(entry.runId) ?? this.heartbeatParkFor(entry.runId);
          if (park) {
            this.notifyEvent("cost-budget-parked", { runId: entry.runId, trapId: park.trapId, detail: { detail: park.detail, usage: park.usage, budget: park.budget } });
          } else if (hbPark) {
            // Heartbeat park wakes the tick agent under its
            // own name — it needs a resume decision, not a
            // gate answer.
            this.notifyEvent("heartbeat-timeout-parked", { runId: entry.runId, trapId: hbPark.trapId, detail: { detail: hbPark.detail, heartbeatMs: hbPark.heartbeatMs, gapMs: hbPark.gapMs } });
          } else {
            this.notifyEvent("gate-held", { runId: entry.runId });
          }
        }
        // BRA-165: a terminal run leaves one ledger record (wall
        // clock + trap/job counts + tokens, explicit unknown when
        // none reported). recordRunLedger never throws, so a ledger
        // failure cannot fail the run it measures. Held runs get no
        // entry — they are not terminal; the entry lands when the
        // resumed run completes.
        if (terminalStatus === "done" || terminalStatus === "failed") {
          recordRunLedger(this.stateDir, {
            runId: entry.runId,
            workflow: entry.workflowPath,
            status: terminalStatus,
            adapter: entry.adapter,
            ...(entry.error ? { error: entry.error } : {}),
          });
        }
        // Slice 13: the parent has closed — honor its detached
        // children's parent-close policies now (terminate /
        // request-cancel / abandon), named in both journals.
        // A held parent has NOT closed: its children are
        // untouched until it settles. If this process dies
        // before this line, the next drive's reconcile applies
        // the same policies from the queue record.
        if (terminalStatus === "done" || terminalStatus === "failed" || terminalStatus === "cancelled") {
          this.applyParentClosePolicy(entry.runId, terminalStatus);
        }
      }
      }
      // Deadlines again after the drive: a run that crossed
      // into forecast-miss while driving alerts now, and a
      // pre-drive alert whose journal record the fresh start
      // wiped is restored (checkDeadlines). Never breaks the
      // drive's return.
      try {
        for (const outcome of this.checkDeadlines()) {
          if (outcome.alerted) {
            console.error(
              `deadline-forecast: run ${outcome.forecast.runId} ${outcome.forecast.level} — ${forecastDetail(outcome.forecast)}`,
            );
          }
        }
      } catch (e) {
        console.error(
          `deadline check failed after drive: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
      // BRA-82: return the current queue, not this drive's
      // snapshot — a concurrent submit's entry is in it.
      // Slice 20: scoped to this namespace — the caller
      // (CLI queue run) prints exactly what it may see.
      return this.readQueue().filter((e) => this.inNamespace(e));
    } finally {
      // Slice 6: graceful driver shutdown flushes every
      // async journal buffer before the lock releases — a
      // clean queue-run exit loses no record, held runs
      // included. (A SIGKILL skips this; that loss window
      // is the named async tradeoff.)
      try {
        this.flushDurability();
      } finally {
        this.releaseDriverLock(lock);
      }
    }
  }

  // ---------------------------------------------------------- host clock
  /** A run's clock, created at the configured start the first time
   * the run touches it. PER RUN, not per host: runs in one host are
   * hermetic — a run's output must not depend on what another run
   * advanced the clock to first (a shared clock made the second run
   * of the same workflow print different times, caught by the gate
   * re-gate test). Virtual mode jumps instantly (tests); real mode
   * starts from wall time and sleep/cron actually wait. */
  private clockMsFor(runId: string): number {
    const v = this.clocks.get(runId);
    if (v !== undefined) return v;
    const start = this.clockMode === "real" ? Date.now() : this.initialClockMs;
    this.clocks.set(runId, start);
    return start;
  }
  nowMs(runId: string): number {
    return this.clockMsFor(runId);
  }
  nowISO(runId: string): string {
    return new Date(this.clockMsFor(runId)).toISOString();
  }
  private advanceClock(ms: number, runId: string, reason: string): void {
    const from = this.clockMsFor(runId);
    const to = from + ms;
    this.clocks.set(runId, to);
    this.journalEvent(runId, {
      event: "clock-advance",
      runId,
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      reason,
    });
  }
  private advanceClockTo(targetMs: number, runId: string, reason: string): void {
    if (targetMs > this.clockMsFor(runId)) this.advanceClock(targetMs - this.clockMsFor(runId), runId, reason);
  }
  /** Actually wait (real clock mode only): Bun.sleepSync blocks the
   * synchronous drive loop — the v0 drive is sync throughout, so a
   * real sleep is a blocking wait, not a suspension to a timer. */
  private waitReal(ms: number): void {
    if (ms > 0) Bun.sleepSync(ms);
  }

  // ------------------------------------------------------- canned answers
  /** Queue an answer (value or {throw}) for the next trap of this type.
   * Delegates to the adapter when it is a canned adapter (mock);
   * the direct adapter has no canned answers — queueing there is a
   * loud error, never a silent no-op. */
  queueAnswer(type: string, answer: TrapAnswer | unknown): void {
    if (!isCannedAdapter(this.adapter)) {
      throw new Error(`adapter "${this.adapter.name}" does not take canned answers`);
    }
    this.adapter.queueAnswer(type, answer);
  }
  /** The adapter a queued entry was submitted with. When it matches
   * the Host's own adapter, use that one (it may carry canned answers
   * or a workers config); otherwise load a fresh one by name through
   * the plugin seam (Host.loadAdapter — every name, mock/direct/muse
   * alike; BRA-68 removed the mock short-circuit here too). */
  private async adapterForEntry(entry: QueueEntry): Promise<Adapter> {
    const name = entry.adapter ?? this.adapter.name;
    if (name === this.adapter.name) return this.adapter;
    const adapter = await Host.loadAdapter(name);
    // A fresh adapter gets the Host's workers-config (BRA-111) as
    // well as the journal wiring — otherwise a run submitted with
    // --adapter direct + a workers-config would lose its workers
    // the moment a different-adapter Host drove it (the server
    // driver's own adapter is mock on scratch dirs, direct on the
    // production dir; either way the entry's adapter is a fresh
    // load here).
    this.applyWorkersConfig(adapter);
    // A fresh adapter gets the same journal wiring as the Host's
    // own (BRA-61) — otherwise a run driven with a fresh muse
    // adapter would lose its mid-flight pool events.
    this.wireJobEvents(adapter);
    return adapter;
  }

  /** Override the canned handler for a trap type entirely. */
  setCanned(type: string, fn: CannedFn): void {
    if (!isCannedAdapter(this.adapter)) {
      throw new Error(`adapter "${this.adapter.name}" does not take canned handlers`);
    }
    this.adapter.setCanned(type, fn);
  }
  /** Repair handler for a trap type (see dispatchTrap). */
  setRepairHandler(type: string, fn: RepairHandler): void {
    this.repairHandlers.set(type, fn);
  }
  setDefaultRepairHandler(fn: RepairHandler): void {
    this.defaultRepair = fn;
  }

  /** Queryable reflection rounds (PM 2026-12-23e slice 4):
   * journaled rounds + accepts + exhaustions for a run,
   * optionally filtered by name. */
  listReflection(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`reflection refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`reflection refused: no run ${runId} — nothing to list`);
    }
    const out: any[] = [];
    for (const e of events) {
      if (name !== undefined && e.name !== name) continue;
      if (e.event === "reflection-round") {
        out.push({
          status: "round", name: e.name, runId,
          maxRounds: e.maxRounds, round: e.round,
          verdict: e.verdict, critique: e.critique ?? null,
          score: e.score ?? null, roundsUsed: e.roundsUsed,
          remaining: e.remaining, stopped: e.stopped,
          accepted: e.accepted, exhausted: e.exhausted,
          reason: e.reason, nextRound: e.nextRound ?? null,
        });
      } else if (e.event === "reflection-accepted") {
        out.push({
          status: "accepted", name: e.name, runId,
          maxRounds: e.maxRounds, round: e.round,
          roundsUsed: e.roundsUsed, reason: e.reason,
        });
      } else if (e.event === "reflection-exhausted") {
        out.push({
          status: "exhausted", name: e.name, runId,
          maxRounds: e.maxRounds, round: e.round,
          roundsUsed: e.roundsUsed, reason: e.reason,
        });
      }
    }
    return out;
  }

  /** Queryable file watches (PM 2026-12-23e slice 5):
   * journaled starts + changes + timeouts for a run,
   * optionally filtered by name. */
  listFileWatch(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`file-watch refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`file-watch refused: no run ${runId} — nothing to list`);
    }
    const out: any[] = [];
    for (const e of events) {
      if (name !== undefined && e.name !== name) continue;
      if (e.event === "file-watch-started") {
        out.push({
          status: "started", name: e.name, runId, path: e.path,
          timeoutMs: e.timeoutMs, pollMs: e.pollMs,
          expectedHash: e.expectedHash ?? null,
          baselineHash: e.baselineHash ?? null,
          initialHash: e.initialHash ?? null,
          initialExists: e.initialExists === true,
        });
      } else if (e.event === "file-watch-changed" || e.event === "file-watch-timeout") {
        out.push({
          status: e.event === "file-watch-changed" ? "changed" : "timeout",
          name: e.name, runId, path: e.path, changed: e.changed,
          timedOut: e.timedOut, reason: e.reason, exists: e.exists,
          hash: e.hash ?? null, previousHash: e.previousHash ?? null,
          size: e.size ?? null, timeoutMs: e.timeoutMs,
          pollMs: e.pollMs, polls: e.polls, waitedMs: e.waitedMs,
        });
      }
    }
    return out;
  }

  /** Queryable dependency waits (PM 2026-12-23e slice 6):
   * journaled starts + satisfied/failed/timeout
   * terminals for a run, optionally filtered by name. */
  listDependencyWait(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`dependency-wait refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`dependency-wait refused: no run ${runId} — nothing to list`);
    }
    const out: any[] = [];
    for (const e of events) {
      if (name !== undefined && e.name !== name) continue;
      if (e.event === "dependency-wait-started") {
        out.push({
          status: "started", name: e.name, runId,
          dependencies: e.dependencies ?? [],
          timeoutMs: e.timeoutMs, pollMs: e.pollMs,
        });
      } else if (e.event === "dependency-wait-satisfied" ||
                 e.event === "dependency-wait-failed" ||
                 e.event === "dependency-wait-timeout") {
        out.push({
          status: e.reason, name: e.name, runId,
          satisfied: e.satisfied, failed: e.failed,
          timedOut: e.timedOut, reason: e.reason,
          dependencies: e.dependencies ?? [],
          timeoutMs: e.timeoutMs, pollMs: e.pollMs,
          polls: e.polls, waitedMs: e.waitedMs,
        });
      }
    }
    return out;
  }

  /** Queryable lineage (PM 2026-12-23e slice 7):
   * journaled lineage-recorded edges for a run,
   * optionally filtered by name. With `node`, one
   * query entry per named graph containing the node:
   * its transitive ancestors/descendants in the
   * recorded graph; a node in no graph refuses named. */
  listLineage(runId: string, name?: string, node?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`lineage refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`lineage refused: no run ${runId} — nothing to list`);
    }
    const recorded = events.filter((e) =>
      e.event === "lineage-recorded" &&
      (name === undefined || e.name === name));
    if (node !== undefined) {
      const graphs = new Map<string, { edges: any[]; nodes: Set<string> }>();
      for (const e of recorded) {
        let g = graphs.get(e.name);
        if (!g) { g = { edges: [], nodes: new Set() }; graphs.set(e.name, g); }
        if (Array.isArray(e.nodes)) for (const n of e.nodes) g.nodes.add(n);
        if (Array.isArray(e.recorded)) {
          for (const edge of e.recorded) {
            if (edge && typeof edge.from === "string" && typeof edge.to === "string" &&
                !g.edges.some((x: any) => x.from === edge.from && x.to === edge.to)) {
              g.edges.push({ from: edge.from, to: edge.to });
              g.nodes.add(edge.from); g.nodes.add(edge.to);
            }
          }
        }
      }
      const out: any[] = [];
      for (const [graphName, g] of graphs) {
        if (!g.nodes.has(node)) continue;
        out.push({
          status: "query", name: graphName, runId, node,
          ancestors: lineageAncestors(g.edges, node),
          descendants: lineageDescendants(g.edges, node),
          edges: g.edges, nodes: [...g.nodes].sort(),
          edgeCount: g.edges.length, nodeCount: g.nodes.size,
        });
      }
      if (!out.length) {
        throw new HostRefusalError(
          `lineage refused: node "${node}" is not in any recorded lineage graph for run ${runId}${name !== undefined ? ` named "${name}"` : ""} — query a recorded node`);
      }
      return out;
    }
    return recorded.map((e) => ({
      status: "recorded", name: e.name, runId,
      inputs: e.inputs ?? [], output: e.output,
      recorded: e.recorded ?? [], edges: e.edges ?? [],
      nodes: e.nodes ?? [], query: e.query,
      ancestors: e.ancestors ?? [],
      descendants: e.descendants ?? [],
      edgeCount: e.edgeCount, nodeCount: e.nodeCount,
    }));
  }

  /** Queryable lease (PM 2026-12-23f slice 1):
   * journaled lease-acquired/-renewed/-released/-status transitions, optionally filtered by name. */
  listLease(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`lease refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`lease refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["lease-acquired", "lease-renewed", "lease-released", "lease-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        holder: e.holder ?? null,
        action: e.action ?? null,
        ttlMs: e.ttlMs ?? null,
        acquiredAtMs: e.acquiredAtMs ?? null,
        expiresAtMs: e.expiresAtMs ?? null,
        previousHolder: e.previousHolder ?? null,
        reclaimedFrom: e.reclaimedFrom ?? null,
        requestedBy: e.requestedBy ?? null,
      }));
  }

  /** Queryable barrier (PM 2026-12-23f slice 2):
   * journaled barrier-arrived/-released/-timeout records, optionally filtered by name. */
  listBarrier(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`barrier refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`barrier refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["barrier-arrived", "barrier-released", "barrier-timeout"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        parties: e.parties ?? null,
        party: e.party ?? null,
        quorum: e.quorum ?? null,
        arrived: e.arrived ?? null,
        missing: e.missing ?? null,
        duplicate: e.duplicate ?? null,
        released: e.released ?? null,
        timedOut: e.timedOut ?? null,
        deadlineMs: e.deadlineMs ?? null,
      }));
  }

  /** Queryable priority-queue (PM 2026-12-23f slice 3):
   * journaled priority-queue op records, optionally filtered by name. */
  listPriorityQueue(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`priority-queue refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`priority-queue refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["priority-queue-enqueued", "priority-queue-dequeued", "priority-queue-acked", "priority-queue-nacked", "priority-queue-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        item: e.item ?? null,
        priority: e.priority ?? null,
        deliveryId: e.deliveryId ?? null,
        attempts: e.attempts ?? null,
        pending: e.pending ?? null,
        inflight: e.inflight ?? null,
        dead: e.dead ?? null,
      }));
  }

  /** Queryable sampling (PM 2026-12-23f slice 4):
   * journaled sampling-sampled records, optionally filtered by name. */
  listSampling(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`sampling refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`sampling refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["sampling-sampled"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        seed: e.seed ?? null,
        items: e.items ?? null,
        count: e.count ?? null,
        sample: e.sample ?? null,
        algorithm: e.algorithm ?? null,
        sampleHash: e.sampleHash ?? null,
      }));
  }

  /** Queryable diff (PM 2026-12-23f slice 5):
   * journaled diff-computed records, optionally filtered by name. */
  listDiff(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`diff refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`diff refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["diff-computed"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        changes: e.changes ?? null,
        added: e.added ?? null,
        removed: e.removed ?? null,
        changed: e.changed ?? null,
        total: e.total ?? null,
        identical: e.identical ?? null,
      }));
  }

  /** Assertion decision (PM 2026-12-23f slice 6):
   * validate an operator override/fail against the
   * parked assertion trap and queue it — a wrong
   * decision refuses named before anything queues,
   * the run stays held. */
  deliverAssertion(runId: string, input: { decision: unknown; by?: unknown; reason?: unknown }): { decision: string; by: string; reason: string } {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`assertion refused: no assertion pending for ${runId} — nothing queued`);
    }
    const pending = this.pendingGateTrap(runId);
    if (!pending || pending.type !== "assertion") {
      throw new HostRefusalError(
        `assertion refused: run ${runId} is not parked at an assertion trap — nothing queued`,
      );
    }
    let answer: { decision: "override" | "fail"; by: string; reason: string };
    try {
      answer = validateAssertionAnswer(input);
    } catch (e) {
      throw new HostRefusalError(
        `assertion refused: ${e instanceof Error ? e.message : String(e)} — nothing queued, run ${runId} stays held`,
      );
    }
    this.deliverGateAnswer(runId, { answer: answer.decision, ...answer });
    return answer;
  }

  /** Queryable assertion (PM 2026-12-23f slice 6):
   * journaled assertion-passed/-parked/-overridden/
   * -failed records, optionally filtered by name;
   * a parked record with no settlement is pending. */
  listAssertion(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`assertion refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`assertion refused: no run ${runId} — nothing to list`);
    }
    const settledTraps = new Set(events
      .filter((e) => e.event === "assertion-overridden" || e.event === "assertion-failed")
      .map((e) => e.trapId));
    return events
      .filter((e) => ["assertion-passed", "assertion-parked",
        "assertion-overridden", "assertion-failed"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event === "assertion-parked" && !settledTraps.has(e.trapId)
          ? "pending" : e.event,
        name: e.name, runId,
        condition: e.condition ?? null,
        message: e.message ?? null,
        by: e.by ?? null,
        reason: e.reason ?? null,
      }));
  }

  /** Queryable routing (PM 2026-12-23f slice 7):
   * journaled routing-routed decisions, optionally filtered by name. */
  listRouting(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`routing refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`routing refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["routing-routed"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        target: e.target ?? null,
        matchedRuleIndex: e.matchedRuleIndex ?? null,
        reason: e.reason ?? null,
        ruleCount: e.ruleCount ?? null,
        inputHash: e.inputHash ?? null,
        matchedField: e.matchedField ?? null,
        matchedOp: e.matchedOp ?? null,
      }));
  }

  /** Queryable deduplication (PM 2026-12-23g slice 1):
   * journaled deduplication-seen, deduplication-duplicate records, optionally filtered by name. */
  listDeduplication(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`deduplication refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`deduplication refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["deduplication-seen", "deduplication-duplicate"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        item: e.item ?? null,
        duplicate: e.duplicate ?? null,
        window: e.window ?? null,
        seenCount: e.seenCount ?? null,
        duplicateCount: e.duplicateCount ?? null,
        totalCount: e.totalCount ?? null,
        evicted: e.evicted ?? null,
      }));
  }

  /** Queryable batching (PM 2026-12-23g slice 2):
   * journaled batching-added, batching-flushed, batching-status records, optionally filtered by name. */
  listBatching(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`batching refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`batching refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["batching-added", "batching-flushed", "batching-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        item: e.item ?? null,
        batch: e.batch ?? null,
        batchIndex: e.batchIndex ?? null,
        flushReason: e.flushReason ?? null,
        partial: e.partial ?? null,
        size: e.size ?? null,
        pendingCount: e.pendingCount ?? null,
      }));
  }

  /** Queryable aggregation (PM 2026-12-23g slice 3):
   * journaled aggregation-computed records, optionally filtered by name. */
  listAggregation(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`aggregation refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`aggregation refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["aggregation-computed"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        count: e.count ?? null,
        sum: e.sum ?? null,
        min: e.min ?? null,
        max: e.max ?? null,
        avg: e.avg ?? null,
        minItem: e.minItem ?? null,
        maxItem: e.maxItem ?? null,
        itemsHash: e.itemsHash ?? null,
      }));
  }

  /** Queryable ranking (PM 2026-12-23g slice 4):
   * journaled ranking-ranked records, optionally filtered by name. */
  listRanking(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`ranking refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`ranking refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["ranking-ranked"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        ranked: e.ranked ?? null,
        count: e.count ?? null,
        limit: e.limit ?? null,
        order: e.order ?? null,
        tieBreak: e.tieBreak ?? null,
        rankingHash: e.rankingHash ?? null,
      }));
  }

  /** Queryable join (PM 2026-12-23g slice 5):
   * journaled join-arrived, join-joined, join-closed, join-status records, optionally filtered by name. */
  listJoin(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`join refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`join refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["join-arrived", "join-joined", "join-closed", "join-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        side: e.side ?? null,
        key: e.key ?? null,
        item: e.item ?? null,
        matched: e.matched ?? null,
        leftItem: e.leftItem ?? null,
        rightItem: e.rightItem ?? null,
        pendingLeft: e.pendingLeft ?? null,
        pendingRight: e.pendingRight ?? null,
        unmatchedLeft: e.unmatchedLeft ?? null,
        unmatchedRight: e.unmatchedRight ?? null,
        matchedCount: e.matchedCount ?? null,
      }));
  }

  /** Queryable window-counter (PM 2026-12-23g slice 6):
   * journaled window-counter-hit, window-counter-refused, window-counter-status records, optionally filtered by name. */
  listWindowCounter(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`window-counter refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`window-counter refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["window-counter-hit", "window-counter-refused", "window-counter-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        mode: e.mode ?? null,
        limit: e.limit ?? null,
        windowMs: e.windowMs ?? null,
        amount: e.amount ?? null,
        count: e.count ?? null,
        remaining: e.remaining ?? null,
        allowed: e.allowed ?? null,
        reason: e.reason ?? null,
        resetsAtMs: e.resetsAtMs ?? null,
      }));
  }

  /** Queryable semaphore (PM 2026-12-23g slice 7):
   * journaled semaphore-acquired, semaphore-released, semaphore-status records, optionally filtered by name. */
  listSemaphore(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`semaphore refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`semaphore refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["semaphore-acquired", "semaphore-released", "semaphore-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        holder: e.holder ?? null,
        action: e.action ?? null,
        permits: e.permits ?? null,
        holders: e.holders ?? null,
        available: e.available ?? null,
        status2: e.status ?? null,
      }));
  }


  /** Queryable cache (PM 2026-12-23h slice 1):
   * journaled cache-set, cache-hit, cache-miss, cache-expired, cache-invalidated, cache-status records, optionally filtered by name. */
  listCache(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`cache refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`cache refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["cache-set", "cache-hit", "cache-miss", "cache-expired", "cache-invalidated", "cache-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        key: e.key ?? null,
        op: e.op ?? null,
        entryStatus: e.status ?? null,
        version: e.version ?? null,
        expiresAt: e.expiresAt ?? null,
      }));
  }


  /** Queryable pagination (PM 2026-12-23h slice 2):
   * journaled pagination-opened, pagination-page, pagination-status records, optionally filtered by name. */
  listPagination(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`pagination refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`pagination refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["pagination-opened", "pagination-page", "pagination-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        pageStatus: e.status ?? null,
        offset: e.offset ?? null,
        nextOffset: e.nextOffset ?? null,
        total: e.total ?? null,
        done: e.done ?? null,
      }));
  }


  /** Queryable debounce (PM 2026-12-23h slice 3):
   * journaled debounce-pushed, debounce-flushed, debounce-status records, optionally filtered by name. */
  listDebounce(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`debounce refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`debounce refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["debounce-pushed", "debounce-flushed", "debounce-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        burstStatus: e.status ?? null,
        burst: e.burst ?? null,
        pending: e.pending ?? null,
        reason: e.reason ?? null,
      }));
  }


  /** Queryable fencing (PM 2026-12-23h slice 4):
   * journaled fencing-acquired, fencing-written, fencing-released, fencing-status records, optionally filtered by name. */
  listFencing(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`fencing refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`fencing refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["fencing-acquired", "fencing-written", "fencing-released", "fencing-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        holder: e.holder ?? null,
        op: e.op ?? null,
        fenceStatus: e.status ?? null,
        token: e.token ?? null,
        currentHolder: e.currentHolder ?? null,
      }));
  }


  /** Queryable outbox (PM 2026-12-23h slice 5):
   * journaled outbox-published, outbox-acked, outbox-pending, outbox-duplicate, outbox-status records, optionally filtered by name. */
  listOutbox(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`outbox refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`outbox refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["outbox-published", "outbox-acked", "outbox-pending", "outbox-duplicate", "outbox-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        id: e.id ?? null,
        messageStatus: e.status ?? null,
        pending: e.pending ?? null,
        published: e.published ?? null,
        acked: e.acked ?? null,
      }));
  }


  /** Queryable feature-flag (PM 2026-12-23h slice 6):
   * journaled feature-flag-defined, feature-flag-checked, feature-flag-status records, optionally filtered by name. */
  listFeatureFlag(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`feature-flag refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`feature-flag refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["feature-flag-defined", "feature-flag-checked", "feature-flag-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        flag: e.flag ?? null,
        subject: e.subject ?? null,
        flagStatus: e.status ?? null,
        rolloutPercent: e.rolloutPercent ?? null,
        bucket: e.bucket ?? null,
        enabled: e.enabled ?? null,
      }));
  }


  /** Queryable schema-migration (PM 2026-12-23h slice 7):
   * journaled schema-migration-migrated, schema-migration-status records, optionally filtered by name. */
  listSchemaMigration(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`schema-migration refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`schema-migration refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["schema-migration-migrated", "schema-migration-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        migrationStatus: e.status ?? null,
        fromVersion: e.fromVersion ?? null,
        toVersion: e.toVersion ?? null,
        currentVersion: e.currentVersion ?? null,
        stateHash: e.stateHash ?? null,
      }));
  }


  /** Queryable quota (PM 2026-12-23i slice 1):
   * journaled quota-defined, quota-consumed, quota-refunded, quota-status records, optionally filtered by name. */
  listQuota(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`quota refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`quota refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["quota-defined", "quota-consumed", "quota-refunded", "quota-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        quotaStatus: e.status ?? null,
        limit: e.limit ?? null,
        used: e.used ?? null,
        remaining: e.remaining ?? null,
      }));
  }


  /** Queryable snapshot-diff (PM 2026-12-23i slice 2):
   * journaled snapshot-diff-captured, snapshot-diff-diffed, snapshot-diff-status records, optionally filtered by name. */
  listSnapshotDiff(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`snapshot-diff refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`snapshot-diff refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["snapshot-diff-captured", "snapshot-diff-diffed", "snapshot-diff-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        snapshotDiffStatus: e.status ?? null,
        snapshot: e.snapshot ?? null,
        against: e.against ?? null,
        stateHash: e.stateHash ?? null,
      }));
  }


  /** Queryable vector-clock (PM 2026-12-23i slice 3):
   * journaled vector-clock-ticked, vector-clock-merged, vector-clock-compared, vector-clock-status records, optionally filtered by name. */
  listVectorClock(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`vector-clock refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`vector-clock refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["vector-clock-ticked", "vector-clock-merged", "vector-clock-compared", "vector-clock-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        vectorClockStatus: e.status ?? null,
        node: e.node ?? null,
        relation: e.relation ?? null,
        ticks: e.ticks ?? null,
      }));
  }


  /** Queryable leader-election (PM 2026-12-23i slice 4):
   * journaled leader-election-elected, leader-election-lost, leader-election-heartbeat, leader-election-status records, optionally filtered by name. */
  listLeaderElection(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`leader-election refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`leader-election refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["leader-election-elected", "leader-election-lost", "leader-election-heartbeat", "leader-election-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        leaderElectionStatus: e.status ?? null,
        leader: e.leader ?? null,
        term: e.term ?? null,
        heartbeats: e.heartbeats ?? null,
      }));
  }


  /** Queryable merkle-proof (PM 2026-12-23i slice 5):
   * journaled merkle-proof-committed, merkle-proof-proved, merkle-proof-verified, merkle-proof-status records, optionally filtered by name. */
  listMerkleProof(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`merkle-proof refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`merkle-proof refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["merkle-proof-committed", "merkle-proof-proved", "merkle-proof-verified", "merkle-proof-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        merkleProofStatus: e.status ?? null,
        root: e.root ?? null,
        leaves: e.leaves ?? null,
        valid: e.valid ?? null,
      }));
  }


  /** Queryable blackboard (PM 2026-12-23i slice 6):
   * journaled blackboard-posted, blackboard-claimed, blackboard-resolved, blackboard-status records, optionally filtered by name. */
  listBlackboard(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`blackboard refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`blackboard refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["blackboard-posted", "blackboard-claimed", "blackboard-resolved", "blackboard-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        blackboardStatus: e.status ?? null,
        id: e.id ?? null,
        claimedBy: e.claimedBy ?? null,
        open: e.open ?? null,
      }));
  }


  /** Queryable drift-detection (PM 2026-12-23i slice 7):
   * journaled drift-detection-baseline, drift-detection-checked, drift-detection-status records, optionally filtered by name. */
  listDriftDetection(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`drift-detection refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`drift-detection refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["drift-detection-baseline", "drift-detection-checked", "drift-detection-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        driftDetectionStatus: e.status ?? null,
        baselineMean: e.baselineMean ?? null,
        mean: e.mean ?? null,
        shift: e.shift ?? null,
        checks: e.checks ?? null,
      }));
  }


  /** Queryable bloom-filter (PM 2026-12-23j slice 1):
   * journaled bloom-filter-added, bloom-filter-checked, bloom-filter-status records, optionally filtered by name. */
  listBloomFilter(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`bloom-filter refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`bloom-filter refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["bloom-filter-added", "bloom-filter-checked", "bloom-filter-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        bloomFilterStatus: e.status ?? null,
        item: e.item ?? null,
        items: e.items ?? null,
        setBits: e.setBits ?? null,
      }));
  }


  /** Queryable hyperloglog (PM 2026-12-23j slice 2):
   * journaled hyperloglog-added, hyperloglog-estimated, hyperloglog-status records, optionally filtered by name. */
  listHyperLogLog(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`hyperloglog refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`hyperloglog refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["hyperloglog-added", "hyperloglog-estimated", "hyperloglog-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        hyperLogLogStatus: e.status ?? null,
        item: e.item ?? null,
        items: e.items ?? null,
        estimate: e.estimate ?? null,
      }));
  }


  /** Queryable escrow (PM 2026-12-23j slice 3):
   * journaled escrow-held, escrow-released, escrow-refunded, escrow-status records, optionally filtered by name. */
  listEscrow(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`escrow refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`escrow refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["escrow-held", "escrow-released", "escrow-refunded", "escrow-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        escrowStatus: e.status ?? null,
        amount: e.amount ?? null,
        by: e.by ?? null,
        to: e.to ?? null,
        settles: e.settles ?? null,
      }));
  }


  /** Queryable auction (PM 2026-12-23j slice 4):
   * journaled auction-opened, auction-bid, auction-closed, auction-status records, optionally filtered by name. */
  listAuction(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`auction refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`auction refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["auction-opened", "auction-bid", "auction-closed", "auction-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        auctionStatus: e.status ?? null,
        item: e.item ?? null,
        highBid: e.highBid ?? null,
        highBidder: e.highBidder ?? null,
        winner: e.winner ?? null,
      }));
  }


  /** Queryable invite (PM 2026-12-23j slice 5):
   * journaled invite-issued, invite-redeemed, invite-status records, optionally filtered by name. */
  listInvite(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`invite refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`invite refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["invite-issued", "invite-redeemed", "invite-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        inviteStatus: e.status ?? null,
        uses: e.uses ?? null,
        maxUses: e.maxUses ?? null,
        remaining: e.remaining ?? null,
        by: e.by ?? null,
      }));
  }


  /** Queryable streak (PM 2026-12-23j slice 6):
   * journaled streak-recorded, streak-status, streak-reset records, optionally filtered by name. */
  listStreak(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`streak refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`streak refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["streak-recorded", "streak-status", "streak-reset"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        streakStatus: e.status ?? null,
        outcome: e.outcome ?? null,
        currentFailures: e.currentFailures ?? null,
        alert: e.alert ?? null,
      }));
  }


  /** Queryable calibration (PM 2026-12-23j slice 7):
   * journaled calibration-recorded, calibration-status records, optionally filtered by name. */
  listCalibration(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`calibration refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`calibration refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["calibration-recorded", "calibration-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        calibrationStatus: e.status ?? null,
        records: e.records ?? null,
        brier: e.brier ?? null,
        accuracy: e.accuracy ?? null,
      }));
  }

  /** Queryable count-min-sketch (PM 2026-12-23k slice 1):
   * journaled count-min-sketch-added, count-min-sketch-estimated, count-min-sketch-status records, optionally filtered by name. */
  listCountMinSketch(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`count-min-sketch refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`count-min-sketch refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["count-min-sketch-added", "count-min-sketch-estimated", "count-min-sketch-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        countMinSketchStatus: e.status ?? null,
        item: e.item ?? null,
        estimate: e.estimate ?? null,
        exact: e.exact ?? null,
        total: e.total ?? null,
      }));
  }

  /** Queryable reservoir (PM 2026-12-23k slice 2):
   * journaled reservoir-added, reservoir-sampled, reservoir-status records, optionally filtered by name. */
  listReservoir(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`reservoir refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`reservoir refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["reservoir-added", "reservoir-sampled", "reservoir-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        reservoirStatus: e.status ?? null,
        item: e.item ?? null,
        seen: e.seen ?? null,
        replacements: e.replacements ?? null,
      }));
  }

  /** Queryable gossip (PM 2026-12-23k slice 3):
   * journaled gossip-merged, gossip-duplicate, gossip-status records, optionally filtered by name. */
  listGossip(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`gossip refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`gossip refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["gossip-merged", "gossip-duplicate", "gossip-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        gossipStatus: e.status ?? null,
        peer: e.peer ?? null,
        version: e.version ?? null,
        peers: e.peers ?? null,
        totalVersion: e.totalVersion ?? null,
      }));
  }

  /** Queryable anti-entropy (PM 2026-12-23k slice 4):
   * journaled anti-entropy-recorded, anti-entropy-compared, anti-entropy-repaired, anti-entropy-status records, optionally filtered by name. */
  listAntiEntropy(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`anti-entropy refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`anti-entropy refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["anti-entropy-recorded", "anti-entropy-compared", "anti-entropy-repaired", "anti-entropy-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        antiEntropyStatus: e.status ?? null,
        key: e.key ?? null,
        entries: e.entries ?? null,
        digest: e.digest ?? null,
        divergent: e.divergent ?? null,
      }));
  }

  /** Queryable two-phase-commit (PM 2026-12-23k slice 5):
   * journaled two-phase-commit-prepared, two-phase-commit-committed, two-phase-commit-aborted, two-phase-commit-status records, optionally filtered by name. */
  listTwoPhaseCommit(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`two-phase-commit refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`two-phase-commit refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["two-phase-commit-prepared", "two-phase-commit-committed", "two-phase-commit-aborted", "two-phase-commit-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        twoPhaseCommitStatus: e.status ?? null,
        participant: e.participant ?? null,
        participants: e.participants ?? null,
        yesVotes: e.yesVotes ?? null,
        noVotes: e.noVotes ?? null,
        decision: e.decision ?? null,
      }));
  }

  /** Queryable log-replication (PM 2026-12-23k slice 6):
   * journaled log-replication-appended, log-replication-replicated, log-replication-committed, log-replication-status records, optionally filtered by name. */
  listLogReplication(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`log-replication refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`log-replication refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["log-replication-appended", "log-replication-replicated", "log-replication-committed", "log-replication-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        logReplicationStatus: e.status ?? null,
        entry: e.entry ?? null,
        follower: e.follower ?? null,
        index: e.index ?? null,
        entries: e.entries ?? null,
        commitIndex: e.commitIndex ?? null,
      }));
  }

  /** Queryable crdt-counter (PM 2026-12-23k slice 7):
   * journaled crdt-counter-incremented, crdt-counter-merged, crdt-counter-status records, optionally filtered by name. */
  listCrdtCounter(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`crdt-counter refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`crdt-counter refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["crdt-counter-incremented", "crdt-counter-merged", "crdt-counter-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        crdtCounterStatus: e.status ?? null,
        replica: e.replica ?? null,
        total: e.total ?? null,
        replicas: e.replicas ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable bulkhead (PM 2026-12-23l slice 1):
   * journaled bulkhead-opened, bulkhead-acquired, bulkhead-released, bulkhead-status records, optionally filtered by name. */
  listBulkhead(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`bulkhead refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`bulkhead refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["bulkhead-opened", "bulkhead-acquired", "bulkhead-released", "bulkhead-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        bulkheadStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable token-bucket (PM 2026-12-23l slice 2):
   * journaled token-bucket-opened, token-bucket-consumed, token-bucket-status records, optionally filtered by name. */
  listTokenBucket(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`token-bucket refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`token-bucket refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["token-bucket-opened", "token-bucket-consumed", "token-bucket-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        tokenBucketStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable consistent-hash (PM 2026-12-23l slice 3):
   * journaled consistent-hash-added, consistent-hash-removed, consistent-hash-looked-up, consistent-hash-status records, optionally filtered by name. */
  listConsistentHash(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`consistent-hash refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`consistent-hash refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["consistent-hash-added", "consistent-hash-removed", "consistent-hash-looked-up", "consistent-hash-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        consistentHashStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable quorum-read (PM 2026-12-23l slice 4):
   * journaled quorum-read-written, quorum-read-read, quorum-read-status records, optionally filtered by name. */
  listQuorumRead(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`quorum-read refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`quorum-read refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["quorum-read-written", "quorum-read-read", "quorum-read-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        quorumReadStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable shard-map (PM 2026-12-23l slice 5):
   * journaled shard-map-assigned, shard-map-rebalanced, shard-map-status records, optionally filtered by name. */
  listShardMap(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`shard-map refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`shard-map refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["shard-map-assigned", "shard-map-rebalanced", "shard-map-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        shardMapStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable minhash (PM 2026-12-23l slice 6):
   * journaled minhash-added, minhash-merged, minhash-estimated, minhash-status records, optionally filtered by name. */
  listMinHash(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`minhash refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`minhash refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["minhash-added", "minhash-merged", "minhash-estimated", "minhash-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        minHashStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable t-digest (PM 2026-12-23l slice 7):
   * journaled t-digest-added, t-digest-merged, t-digest-quantile, t-digest-status records, optionally filtered by name. */
  listTDigest(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`t-digest refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`t-digest refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["t-digest-added", "t-digest-merged", "t-digest-quantile", "t-digest-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        tDigestStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable ucb-bandit (PM 2026-12-23m slice 1):
   * journaled ucb-bandit-added, ucb-bandit-pulled, ucb-bandit-chosen, ucb-bandit-status records, optionally filtered by name. */
  listUcbBandit(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`ucb-bandit refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`ucb-bandit refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["ucb-bandit-added", "ucb-bandit-pulled", "ucb-bandit-chosen", "ucb-bandit-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        ucbBanditStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable beam-search (PM 2026-12-23m slice 2):
   * journaled beam-search-expanded, beam-search-pruned, beam-search-status records, optionally filtered by name. */
  listBeamSearch(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`beam-search refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`beam-search refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["beam-search-expanded", "beam-search-pruned", "beam-search-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        beamSearchStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable union-find (PM 2026-12-23m slice 3):
   * journaled union-find-added, union-find-united, union-find-found, union-find-status records, optionally filtered by name. */
  listUnionFind(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`union-find refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`union-find refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["union-find-added", "union-find-united", "union-find-found", "union-find-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        unionFindStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable inverted-index (PM 2026-12-23m slice 4):
   * journaled inverted-index-added, inverted-index-searched, inverted-index-status records, optionally filtered by name. */
  listInvertedIndex(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`inverted-index refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`inverted-index refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["inverted-index-added", "inverted-index-searched", "inverted-index-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        invertedIndexStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable watermark (PM 2026-12-23m slice 5):
   * journaled watermark-observed, watermark-advanced, watermark-held, watermark-status records, optionally filtered by name. */
  listWatermark(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`watermark refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`watermark refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["watermark-observed", "watermark-advanced", "watermark-held", "watermark-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        watermarkStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable mvcc (PM 2026-12-23m slice 6):
   * journaled mvcc-begun, mvcc-written, mvcc-read, mvcc-committed, mvcc-aborted, mvcc-status records, optionally filtered by name. */
  listMvcc(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`mvcc refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`mvcc refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["mvcc-begun", "mvcc-written", "mvcc-read", "mvcc-committed", "mvcc-aborted", "mvcc-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        mvccStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable or-set (PM 2026-12-23m slice 7):
   * journaled or-set-added, or-set-removed, or-set-merged, or-set-status records, optionally filtered by name. */
  listOrSet(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`or-set refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`or-set refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["or-set-added", "or-set-removed", "or-set-merged", "or-set-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        orSetStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable capability-attenuation (PM 2026-12-23n slice 1):
   * journaled capability-attenuation-granted, capability-attenuation-attenuated, capability-attenuation-checked, capability-attenuation-revoked, capability-attenuation-status records, optionally filtered by name. */
  listCapabilityAttenuation(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`capability-attenuation refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`capability-attenuation refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["capability-attenuation-granted", "capability-attenuation-attenuated", "capability-attenuation-checked", "capability-attenuation-revoked", "capability-attenuation-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        capabilityAttenuationStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable hash-chain-audit (PM 2026-12-23n slice 2):
   * journaled hash-chain-audit-appended, hash-chain-audit-verified, hash-chain-audit-status records, optionally filtered by name. */
  listHashChainAudit(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`hash-chain-audit refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`hash-chain-audit refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["hash-chain-audit-appended", "hash-chain-audit-verified", "hash-chain-audit-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        hashChainAuditStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable policy-decision (PM 2026-12-23n slice 3):
   * journaled policy-decision-added, policy-decision-evaluated, policy-decision-status records, optionally filtered by name. */
  listPolicyDecision(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`policy-decision refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`policy-decision refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["policy-decision-added", "policy-decision-evaluated", "policy-decision-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        policyDecisionStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable edf-scheduler (PM 2026-12-23n slice 4):
   * journaled edf-scheduler-submitted, edf-scheduler-completed, edf-scheduler-next, edf-scheduler-status records, optionally filtered by name. */
  listEdfScheduler(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`edf-scheduler refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`edf-scheduler refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["edf-scheduler-submitted", "edf-scheduler-completed", "edf-scheduler-next", "edf-scheduler-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        edfSchedulerStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable weighted-fair-queue (PM 2026-12-23n slice 5):
   * journaled weighted-fair-queue-enqueued, weighted-fair-queue-dequeued, weighted-fair-queue-status records, optionally filtered by name. */
  listWeightedFairQueue(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`weighted-fair-queue refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`weighted-fair-queue refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["weighted-fair-queue-enqueued", "weighted-fair-queue-dequeued", "weighted-fair-queue-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        weightedFairQueueStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable a-star-planner (PM 2026-12-23n slice 6):
   * journaled a-star-planner-planned, a-star-planner-status records, optionally filtered by name. */
  listAStarPlanner(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`a-star-planner refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`a-star-planner refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["a-star-planner-planned", "a-star-planner-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        aStarPlannerStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable topological-plan (PM 2026-12-23n slice 7):
   * journaled topological-plan-edge-added, topological-plan-planned, topological-plan-status records, optionally filtered by name. */
  listTopologicalPlan(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`topological-plan refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`topological-plan refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["topological-plan-edge-added", "topological-plan-planned", "topological-plan-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        topologicalPlanStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable knapsack (PM 2026-12-23o slice 1):
   * journaled knapsack-item-added, knapsack-selected, knapsack-status records, optionally filtered by name. */
  listKnapsack(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`knapsack refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`knapsack refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["knapsack-item-added", "knapsack-selected", "knapsack-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        knapsackStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable stable-matching (PM 2026-12-23o slice 2):
   * journaled stable-matching-proposed, stable-matching-ranked, stable-matching-matched, stable-matching-status records, optionally filtered by name. */
  listStableMatching(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`stable-matching refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`stable-matching refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["stable-matching-proposed", "stable-matching-ranked", "stable-matching-matched", "stable-matching-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        stableMatchingStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable aho-corasick (PM 2026-12-23o slice 3):
   * journaled aho-corasick-pattern-added, aho-corasick-scanned, aho-corasick-status records, optionally filtered by name. */
  listAhoCorasick(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`aho-corasick refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`aho-corasick refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["aho-corasick-pattern-added", "aho-corasick-scanned", "aho-corasick-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        ahoCorasickStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable trie (PM 2026-12-23o slice 4):
   * journaled trie-inserted, trie-completed, trie-status records, optionally filtered by name. */
  listTrie(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`trie refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`trie refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["trie-inserted", "trie-completed", "trie-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        trieStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable viterbi (PM 2026-12-23o slice 5):
   * journaled viterbi-decoded, viterbi-status records, optionally filtered by name. */
  listViterbi(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`viterbi refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`viterbi refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["viterbi-decoded", "viterbi-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        viterbiStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable pagerank (PM 2026-12-23o slice 6):
   * journaled pagerank-edge-added, pagerank-ranked, pagerank-status records, optionally filtered by name. */
  listPageRank(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`pagerank refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`pagerank refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["pagerank-edge-added", "pagerank-ranked", "pagerank-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        pageRankStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable singleflight (PM 2026-12-23o slice 7):
   * journaled singleflight-begun, singleflight-waiter-joined, singleflight-completed, singleflight-status records, optionally filtered by name. */
  listSingleflight(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`singleflight refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`singleflight refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["singleflight-begun", "singleflight-waiter-joined", "singleflight-completed", "singleflight-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        singleflightStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable edit-distance (PM 2026-12-23p slice 1):
   * journaled edit-distance-term-added, edit-distance-nearest, edit-distance-status records, optionally filtered by name. */
  listEditDistance(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`edit-distance refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`edit-distance refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["edit-distance-term-added", "edit-distance-nearest", "edit-distance-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        editDistanceStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable interval-scheduling (PM 2026-12-23p slice 2):
   * journaled interval-scheduling-interval-added, interval-scheduling-selected, interval-scheduling-status records, optionally filtered by name. */
  listIntervalScheduling(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`interval-scheduling refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`interval-scheduling refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["interval-scheduling-interval-added", "interval-scheduling-selected", "interval-scheduling-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        intervalSchedulingStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable huffman (PM 2026-12-23p slice 3):
   * journaled huffman-symbol-added, huffman-built, huffman-status records, optionally filtered by name. */
  listHuffman(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`huffman refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`huffman refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["huffman-symbol-added", "huffman-built", "huffman-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        huffmanStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable kruskal (PM 2026-12-23p slice 4):
   * journaled kruskal-edge-added, kruskal-spanned, kruskal-status records, optionally filtered by name. */
  listKruskal(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`kruskal refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`kruskal refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["kruskal-edge-added", "kruskal-spanned", "kruskal-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        kruskalStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable k-means (PM 2026-12-23p slice 5):
   * journaled k-means-point-added, k-means-clustered, k-means-status records, optionally filtered by name. */
  listKMeans(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`k-means refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`k-means refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["k-means-point-added", "k-means-clustered", "k-means-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        kMeansStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable naive-bayes (PM 2026-12-23p slice 6):
   * journaled naive-bayes-trained, naive-bayes-classified, naive-bayes-status records, optionally filtered by name. */
  listNaiveBayes(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`naive-bayes refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`naive-bayes refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["naive-bayes-trained", "naive-bayes-classified", "naive-bayes-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        naiveBayesStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable kalman-filter (PM 2026-12-23p slice 7):
   * journaled kalman-filter-configured, kalman-filter-updated, kalman-filter-status records, optionally filtered by name. */
  listKalmanFilter(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`kalman-filter refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`kalman-filter refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["kalman-filter-configured", "kalman-filter-updated", "kalman-filter-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        kalmanFilterStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable dijkstra (PM 2026-12-23q slice 1):
   * journaled dijkstra-edge-added, dijkstra-routed, dijkstra-status records, optionally filtered by name. */
  listDijkstra(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`dijkstra refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`dijkstra refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["dijkstra-edge-added", "dijkstra-routed", "dijkstra-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        dijkstraStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable fenwick-tree (PM 2026-12-23q slice 2):
   * journaled fenwick-tree-configured, fenwick-tree-added, fenwick-tree-prefixed, fenwick-tree-status records, optionally filtered by name. */
  listFenwickTree(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`fenwick-tree refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`fenwick-tree refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["fenwick-tree-configured", "fenwick-tree-added", "fenwick-tree-prefixed", "fenwick-tree-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        fenwickTreeStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable kmp (PM 2026-12-23q slice 3):
   * journaled kmp-configured, kmp-scanned, kmp-status records, optionally filtered by name. */
  listKmp(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`kmp refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`kmp refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["kmp-configured", "kmp-scanned", "kmp-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        kmpStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable lcs (PM 2026-12-23q slice 4):
   * journaled lcs-configured, lcs-computed, lcs-status records, optionally filtered by name. */
  listLcs(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`lcs refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`lcs refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["lcs-configured", "lcs-computed", "lcs-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        lcsStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable convex-hull (PM 2026-12-23q slice 5):
   * journaled convex-hull-point-added, convex-hull-hulled, convex-hull-status records, optionally filtered by name. */
  listConvexHull(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`convex-hull refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`convex-hull refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["convex-hull-point-added", "convex-hull-hulled", "convex-hull-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        convexHullStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable matrix-chain (PM 2026-12-23q slice 6):
   * journaled matrix-chain-matrix-added, matrix-chain-optimized, matrix-chain-status records, optionally filtered by name. */
  listMatrixChain(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`matrix-chain refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`matrix-chain refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["matrix-chain-matrix-added", "matrix-chain-optimized", "matrix-chain-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        matrixChainStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable bipartite-matching (PM 2026-12-23q slice 7):
   * journaled bipartite-matching-edge-added, bipartite-matching-matched, bipartite-matching-status records, optionally filtered by name. */
  listBipartiteMatching(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`bipartite-matching refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`bipartite-matching refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["bipartite-matching-edge-added", "bipartite-matching-matched", "bipartite-matching-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        bipartiteMatchingStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable bellman-ford (PM 2026-12-23r slice 1):
   * journaled bellman-ford-edge-added, bellman-ford-routed, bellman-ford-status records, optionally filtered by name. */
  listBellmanFord(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`bellman-ford refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`bellman-ford refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["bellman-ford-edge-added", "bellman-ford-routed", "bellman-ford-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        bellmanFordStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable segment-tree (PM 2026-12-23r slice 2):
   * journaled segment-tree-configured, segment-tree-updated, segment-tree-ranged, segment-tree-status records, optionally filtered by name. */
  listSegmentTree(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`segment-tree refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`segment-tree refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["segment-tree-configured", "segment-tree-updated", "segment-tree-ranged", "segment-tree-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        segmentTreeStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable rabin-karp (PM 2026-12-23r slice 3):
   * journaled rabin-karp-configured, rabin-karp-scanned, rabin-karp-status records, optionally filtered by name. */
  listRabinKarp(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`rabin-karp refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`rabin-karp refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["rabin-karp-configured", "rabin-karp-scanned", "rabin-karp-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        rabinKarpStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable suffix-array (PM 2026-12-23r slice 4):
   * journaled suffix-array-configured, suffix-array-searched, suffix-array-status records, optionally filtered by name. */
  listSuffixArray(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`suffix-array refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`suffix-array refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["suffix-array-configured", "suffix-array-searched", "suffix-array-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        suffixArrayStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable tarjan-scc (PM 2026-12-23r slice 5):
   * journaled tarjan-scc-edge-added, tarjan-scc-componented, tarjan-scc-status records, optionally filtered by name. */
  listTarjanScc(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`tarjan-scc refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`tarjan-scc refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["tarjan-scc-edge-added", "tarjan-scc-componented", "tarjan-scc-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        tarjanSccStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable max-flow (PM 2026-12-23r slice 6):
   * journaled max-flow-edge-added, max-flow-flowed, max-flow-status records, optionally filtered by name. */
  listMaxFlow(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`max-flow refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`max-flow refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["max-flow-edge-added", "max-flow-flowed", "max-flow-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        maxFlowStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable assignment (PM 2026-12-23r slice 7):
   * journaled assignment-cost-added, assignment-assigned, assignment-status records, optionally filtered by name. */
  listAssignment(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`assignment refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`assignment refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["assignment-cost-added", "assignment-assigned", "assignment-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        assignmentStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable floyd-warshall (PM 2026-12-23s slice 1):
   * journaled floyd-warshall-edge-added, floyd-warshall-all-pairs, floyd-warshall-status records, optionally filtered by name. */
  listFloydWarshall(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`floyd-warshall refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`floyd-warshall refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["floyd-warshall-edge-added", "floyd-warshall-all-pairs", "floyd-warshall-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        floydWarshallStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable welford (PM 2026-12-23s slice 2):
   * journaled welford-observed, welford-stats, welford-status records, optionally filtered by name. */
  listWelford(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`welford refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`welford refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["welford-observed", "welford-stats", "welford-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        welfordStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable linear-regression (PM 2026-12-23s slice 3):
   * journaled linear-regression-point-added, linear-regression-fitted, linear-regression-predicted, linear-regression-status records, optionally filtered by name. */
  listLinearRegression(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`linear-regression refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`linear-regression refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["linear-regression-point-added", "linear-regression-fitted", "linear-regression-predicted", "linear-regression-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        linearRegressionStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable decision-tree (PM 2026-12-23s slice 4):
   * journaled decision-tree-example-added, decision-tree-trained, decision-tree-classified, decision-tree-status records, optionally filtered by name. */
  listDecisionTree(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`decision-tree refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`decision-tree refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["decision-tree-example-added", "decision-tree-trained", "decision-tree-classified", "decision-tree-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        decisionTreeStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable min-cost-flow (PM 2026-12-23s slice 5):
   * journaled min-cost-flow-edge-added, min-cost-flow-flowed, min-cost-flow-status records, optionally filtered by name. */
  listMinCostFlow(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`min-cost-flow refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`min-cost-flow refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["min-cost-flow-edge-added", "min-cost-flow-flowed", "min-cost-flow-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        minCostFlowStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable longest-increasing-subsequence (PM 2026-12-23s slice 6):
   * journaled longest-increasing-subsequence-configured, longest-increasing-subsequence-lis, longest-increasing-subsequence-status records, optionally filtered by name. */
  listLongestIncreasingSubsequence(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`longest-increasing-subsequence refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`longest-increasing-subsequence refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["longest-increasing-subsequence-configured", "longest-increasing-subsequence-lis", "longest-increasing-subsequence-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        longestIncreasingSubsequenceStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable closest-pair (PM 2026-12-23s slice 7):
   * journaled closest-pair-point-added, closest-pair-closest, closest-pair-status records, optionally filtered by name. */
  listClosestPair(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`closest-pair refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`closest-pair refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["closest-pair-point-added", "closest-pair-closest", "closest-pair-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        closestPairStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable traveling-salesman (PM 2026-12-23t slice 1):
   * journaled traveling-salesman-configured, traveling-salesman-tour, traveling-salesman-status records, optionally filtered by name. */
  listTravelingSalesman(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`traveling-salesman refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`traveling-salesman refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["traveling-salesman-configured", "traveling-salesman-tour", "traveling-salesman-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        travelingSalesmanStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable k-nearest-neighbors (PM 2026-12-23t slice 2):
   * journaled k-nearest-neighbors-example-added, k-nearest-neighbors-classified, k-nearest-neighbors-status records, optionally filtered by name. */
  listKNearestNeighbors(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`k-nearest-neighbors refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`k-nearest-neighbors refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["k-nearest-neighbors-example-added", "k-nearest-neighbors-classified", "k-nearest-neighbors-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        kNearestNeighborsStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable dbscan (PM 2026-12-23t slice 3):
   * journaled dbscan-point-added, dbscan-clustered, dbscan-status records, optionally filtered by name. */
  listDbscan(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`dbscan refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`dbscan refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["dbscan-point-added", "dbscan-clustered", "dbscan-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        dbscanStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable exponential-smoothing (PM 2026-12-23t slice 4):
   * journaled exponential-smoothing-observed, exponential-smoothing-forecast, exponential-smoothing-status records, optionally filtered by name. */
  listExponentialSmoothing(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`exponential-smoothing refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`exponential-smoothing refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["exponential-smoothing-observed", "exponential-smoothing-forecast", "exponential-smoothing-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        exponentialSmoothingStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable markov-chain (PM 2026-12-23t slice 5):
   * journaled markov-chain-transition-added, markov-chain-predicted, markov-chain-status records, optionally filtered by name. */
  listMarkovChain(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`markov-chain refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`markov-chain refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["markov-chain-transition-added", "markov-chain-predicted", "markov-chain-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        markovChainStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable gradient-descent (PM 2026-12-23t slice 6):
   * journaled gradient-descent-configured, gradient-descent-minimized, gradient-descent-status records, optionally filtered by name. */
  listGradientDescent(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`gradient-descent refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`gradient-descent refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["gradient-descent-configured", "gradient-descent-minimized", "gradient-descent-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        gradientDescentStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable graph-coloring (PM 2026-12-23t slice 7):
   * journaled graph-coloring-edge-added, graph-coloring-colored, graph-coloring-status records, optionally filtered by name. */
  listGraphColoring(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`graph-coloring refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`graph-coloring refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["graph-coloring-edge-added", "graph-coloring-colored", "graph-coloring-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        graphColoringStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable perceptron (PM 2026-12-23u slice 1):
   * journaled perceptron-example-added, perceptron-trained, perceptron-classified, perceptron-status records, optionally filtered by name. */
  listPerceptron(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`perceptron refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`perceptron refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["perceptron-example-added", "perceptron-trained", "perceptron-classified", "perceptron-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        perceptronStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable logistic-regression (PM 2026-12-23u slice 2):
   * journaled logistic-regression-example-added, logistic-regression-trained, logistic-regression-predicted, logistic-regression-status records, optionally filtered by name. */
  listLogisticRegression(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`logistic-regression refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`logistic-regression refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["logistic-regression-example-added", "logistic-regression-trained", "logistic-regression-predicted", "logistic-regression-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        logisticRegressionStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** Queryable principal-component (PM 2026-12-23u slice 3):
   * journaled principal-component-point-added, principal-component-computed, principal-component-status records, optionally filtered by name. */
  listPrincipalComponent(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`principal-component refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`principal-component refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => ["principal-component-point-added", "principal-component-computed", "principal-component-status"].includes(e.event) &&
        (name === undefined || e.name === name))
      .map((e) => ({
        status: e.event, name: e.name, runId,
        op: e.op ?? null,
        principalComponentStatus: e.status ?? null,
        key: e.key ?? null,
        total: e.total ?? null,
        count: e.count ?? null,
        changed: e.changed ?? null,
      }));
  }

  /** State of another run for dependency-wait (PM
   * 2026-12-23e slice 6): the latest queue entry's
   * status when the run is in this namespace, settled
   * by a terminal journal lifecycle when the queue
   * lags (driver killed after the lifecycle event,
   * before the queue flip). Null when no such run is
   * visible here — unknown and another namespace's
   * run alike, existence never confirmed across the
   * boundary. Journal-only settled runs (sync child /
   * collected) read done/failed/cancelled from their
   * journal; a journal with no terminal and no queue
   * entry is a run still in flight elsewhere: running. */
  dependencyRunState(runId: string): string | null {
    const entry = this.latestQueueEntry(this.readQueue(), runId);
    if (entry && !this.inNamespace(entry)) return null;
    if (!entry && this.runNamespaceIfKnown(runId, []) !== this.namespace &&
        this.runNamespaceIfKnown(runId, []) !== null) return null;
    this.refreshJournal(runId);
    const events = this.journal(runId);
    let status = entry?.status as string | undefined;
    if (!status || !["done", "failed", "cancelled"].includes(status)) {
      // Terminal lifecycle of the CURRENT segment only: a
      // cancelled runId may be re-submitted, and its fresh
      // lifecycle "started" opens a new segment — the old
      // segment's terminal must not settle the new run.
      let terminal: string | undefined;
      for (const e of events) {
        if (e.event === "lifecycle" && e.lifecycle === "started") terminal = undefined;
        else if (e.event === "lifecycle" && e.lifecycle === "completed") terminal = "done";
        else if (e.event === "lifecycle" && e.lifecycle === "failed") terminal = "failed";
        else if (e.event === "run-cancelled") terminal = "cancelled";
      }
      if (terminal) status = terminal;
    }
    if (status) return status;
    return events.length ? "running" : null;
  }

  /** Queue a gate answer for a run (consumed by its next gate trap).
   * Host-owned, keyed by run: the direct adapter holds every gate,
   * so the answer cannot live in the adapter. Persisted to disk
   * (runs/<run>.gate-answers.json) — a delivered answer must survive
   * the delivering process, since the run is driven later by
   * `queue run`, possibly in another process. One store, not two:
   * there is no in-memory copy. */
  private gateAnswersPath(runId: string): string {
    return path.join(this.stateDir, "runs", `${prefixFor(runId)}.gate-answers.json`);
  }
  private readGateAnswers(runId: string): unknown[] {
    const p = this.gateAnswersPath(runId);
    if (!fs.existsSync(p)) return [];
    try {
      const v = JSON.parse(fs.readFileSync(p, "utf8"));
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }
  private writeGateAnswers(runId: string, answers: unknown[]): void {
    fs.mkdirSync(path.join(this.stateDir, "runs"), { recursive: true });
    fs.writeFileSync(this.gateAnswersPath(runId), JSON.stringify(answers));
  }
  queueGateAnswer(runId: string, answer: unknown): void {
    const list = this.readGateAnswers(runId);
    list.push(answer);
    this.writeGateAnswers(runId, list);
  }
  /** Take (and consume) the next queued gate answer for a run.
   * Returns { found: false } when none is queued (a queued answer
   * is a JSON value, so it is never undefined — the flag, not the
   * value, decides). */
  private takeGateAnswer(runId: string): { found: boolean; value?: unknown } {
    const list = this.readGateAnswers(runId);
    if (!list.length) return { found: false };
    const value = list.shift();
    this.writeGateAnswers(runId, list);
    return { found: true, value };
  }
  isGatePending(runId: string): boolean {
    return this.pendingGate.has(runId);
  }

  // ------------------------------------------------------------- journals
  /** The journal writer: every event goes through check-then-serialize
   * first (JSONL has the same requirement as the trap boundary). A
   * non-JSON event is a host bug — fail loudly, never write a corrupt
   * journal line. The event is appended to the run's JSONL journal
   * FILE (the source of truth) and, when the run's journal is loaded,
   * to the in-memory list as well (see the BRA-98 note below).
   *
   * Journal format v2 (BRA-57): every event is stamped here with
   * `wallTs`, its wall-clock timestamp (ISO, ms precision). This is
   * the single choke point, so host-authored events AND core events
   * ingested from the C host both carry it. An event that already
   * carries one (a re-journaled line) keeps it: the stamp is when
   * the event was first written, not when it was re-read. Additive
   * over v1 — old readers ignore the new fields, and the profiler
   * treats missing fields as unknown, never invented.
   *
   * The event is appended to the run's JSONL journal FILE (the
   * source of truth) and, when the run's journal is already loaded
   * (BRA-98), to the in-memory list as well. When it is not loaded
   * the file append is the whole write — no load, no partial list
   * (see below). */
  journalEvent(runId: string, event: any): void {
    // Slice 18 masking: no journal event for a run that has
    // resolved secrets may carry a secret value, whatever
    // surface produced it (exec stdout, a later trap arg, an
    // error message). Masked to "***" before the write.
    const secrets = this.runSecrets.get(runId);
    if (secrets?.size) event = maskSecrets(event, secrets);
    // Namespace-auth: the namespace token is masked out of
    // every journal event this Host writes, whatever surface
    // produced it (a workflow input echoing it, an error
    // naming it) — the plaintext never lands in a journal.
    if (this.namespaceToken) event = maskSecrets(event, [this.namespaceToken]);
    const clean = toJsonValue(event, "journal event"); // throws JsonBoundaryError on a bad event
    if (clean !== null && typeof clean === "object" && !("wallTs" in (clean as Record<string, unknown>))) {
      (clean as Record<string, unknown>).wallTs = new Date().toISOString();
    }
    // BRA-98: the file is the source of truth; the in-memory list
    // only mirrors it when the run's journal is already loaded. If
    // it is not loaded, append to the file only and do NOT load —
    // pulling the run's whole history into RAM for a write would
    // defeat lazy loading, and a later journal() reads the file
    // fresh, so the event is never lost. Never create a partial
    // list here: a list holding only the new events would shadow
    // the on-disk history on the next journal() call.
    const line = JSON.stringify(clean) + "\n";
    if (this.durabilityModeFor(runId) === "async") {
      // Slice 6 async: buffer the serialized line in driver
      // memory; the flush boundary (batch bound / terminal /
      // graceful shutdown) appends + fsyncs the batch. The
      // in-memory list must mirror the buffered events, so
      // load the journal first — a partial list holding only
      // buffered events would shadow the on-disk history on
      // the next journal() call (the BRA-98 hazard). A
      // missing file loads as [] uncached; cache it here:
      // this process is the run's writer, and the buffer +
      // list together are its complete record until flush.
      let list = this.journals.get(runId);
      if (list === undefined) {
        list = this.loadJournal(runId);
        if (!this.journals.has(runId)) this.journals.set(runId, list);
      }
      list.push(clean);
      let buf = this.journalBuffers.get(runId);
      if (!buf) {
        buf = { lines: [], bytes: 0 };
        this.journalBuffers.set(runId, buf);
      }
      buf.lines.push(line);
      buf.bytes += line.length;
      if (
        buf.lines.length >= ASYNC_JOURNAL_BATCH_EVENTS ||
        buf.bytes >= ASYNC_JOURNAL_BATCH_BYTES
      ) {
        this.flushDurability(runId);
      }
      return;
    }
    const list = this.journals.get(runId);
    if (list !== undefined) list.push(clean);
    fs.mkdirSync(path.join(this.stateDir, "journals"), { recursive: true });
    fs.appendFileSync(this.journalPath(runId), line);
  }
  /** The durability mode governing one run's journal (slice
   * 6): the ROOT run's queue-entry mode (branches and sync
   * children inherit it), sync when the entry names none or
   * no entry exists. Memoized per root (see
   * durabilityByRoot); enqueue re-stamps the memo. */
  durabilityModeFor(runId: string): DurabilityMode {
    const root = runId.split("/")[0];
    const memo = this.durabilityByRoot.get(root);
    if (memo !== undefined) return memo;
    let mode: DurabilityMode = "sync";
    try {
      const entry = this.latestQueueEntry(this.readQueue(), root);
      if (entry?.durability === "async" || entry?.durability === "sync") {
        mode = entry.durability;
      }
    } catch {
      // A corrupt queue must not break journaling itself —
      // readQueue's own callers surface the corruption
      // loudly; here the safe default is sync (write now).
      mode = "sync";
    }
    this.durabilityByRoot.set(root, mode);
    return mode;
  }
  /** Unflushed async journal events held by THIS process for
   * one run tree (slice 6) — the observable flush boundary
   * query reports. A fresh process holds none: its journal
   * reads are exactly what reached disk. */
  durabilityBufferedEvents(runId: string): number {
    let n = 0;
    for (const [id, buf] of this.journalBuffers) {
      if (id === runId || id.startsWith(runId + "/")) n += buf.lines.length;
    }
    return n;
  }
  /** Flush buffered async journal lines to disk (append +
   * fsync), one run tree or every buffered run (slice 6).
   * The graceful-shutdown half of the async contract:
   * runQueue calls it on return, the CLI calls it before
   * process exit, and a library driver calls it before a
   * clean stop — after it, a fresh process sees every
   * record this process journaled. Sync runs hold no
   * buffer, so this is a no-op for them. Returns the number
   * of events flushed. A failed append throws loudly and
   * keeps the buffer (a retry may duplicate lines already
   * appended; recorded-answer lookup takes the latest per
   * trapId, so duplicates never double-dispatch). */
  flushDurability(runId?: string): number {
    let flushed = 0;
    for (const [id, buf] of [...this.journalBuffers]) {
      if (runId !== undefined && id !== runId && !id.startsWith(runId + "/")) continue;
      if (!buf.lines.length) continue;
      fs.mkdirSync(path.join(this.stateDir, "journals"), { recursive: true });
      fs.appendFileSync(this.journalPath(id), buf.lines.join(""));
      flushed += buf.lines.length;
      this.journalBuffers.delete(id);
      this.fsyncJournal(id);
    }
    return flushed;
  }
  /** BRA-99: fsync the run's journal file so the journaled record
   * survives host-level loss, not just process death. Threat model
   * (decided Nov 17, 2026): process-crash + bounded host-loss. A
   * process crash loses nothing without fsync (the OS page cache
   * survives it); only host loss loses the unflushed tail, and the
   * OS flushes dirty pages within ~30 s, so the loss window is the
   * last ~30 s of journaling. Without this, the fsynced blob can say
   * a trap completed while the journal has no trap-result, so the
   * BRA-75 re-dispatch check cannot find the answer and the trap
   * re-dispatches (duplicate execution for non-idempotent jobs).
   * Cost (measured on this VM, /home): append+fsync median ~11 ms
   * vs append-only ~0.01 ms — paid only at suspension boundaries
   * (storeBlob) and terminal lifecycle events, never per event
   * (per-event fsync would cost ~13 s on a 200-trap run; ruled out
   * quantitatively). A missing journal file means nothing was
   * journaled yet — nothing to make durable, skip silently. */
  private fsyncJournal(runId: string): void {
    const p = this.journalPath(runId);
    if (!fs.existsSync(p)) return;
    const fd = fs.openSync(p, "r");
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }
  /** Same durability for the C-host log as fsyncJournal gives the
   * journal (see above): the log is the forensics record, and a
   * stale log must not be observable after a slice completes. A
   * missing log file means nothing was written yet — nothing to make
   * durable, skip silently. */
  private fsyncLog(logPath: string): void {
    if (!fs.existsSync(logPath)) return;
    const fd = fs.openSync(logPath, "r");
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }
  journalPath(runId: string): string {
    return path.join(this.stateDir, "journals", prefixFor(runId) + ".journal");
  }
  /** Load one run's journal from disk on first access (BRA-98:
   * lazy per-run loading — construction loads no journals, so a
   * Host over a state dir with years of history costs O(1) to
   * build and O(that run) when the run is first driven). The parsed
   * list is cached in `journals` under the EXACT run id: the path
   * comes from journalPath(runId), so the old lossy filename ->
   * runId derivation (and the double parse it forced in
   * registerLoadedRunEntry) is gone — a run id containing "_" now
   * loads correctly, where the eager loader keyed it under "…/…"
   * and journal() returned [] for it. A file that exists is cached
   * even when it parses to zero good events; a missing file is
   * NOT cached, so a journalEvent that creates the file afterwards
   * is picked up by the next journal() call. Corrupt lines are
   * quarantined exactly as the eager loader did (BRA-77 G15):
   * skipped, recorded via recordCorruption (durable corruption.log,
   * deduped), and warned about here — the discovery just moves
   * from construction to first access of the run. */
  private loadJournal(runId: string): any[] {
    const cached = this.journals.get(runId);
    if (cached !== undefined) return cached;
    const jf = this.journalPath(runId);
    if (!fs.existsSync(jf)) return [];
    const before = this.corruption.length;
    const events = this.parseJournalLines(jf, runId);
    this.journals.set(runId, events);
    const quarantined = this.corruption.length - before;
    if (quarantined) {
      console.warn(
        `CORRUPT JOURNAL: ${quarantined} corrupt line(s) quarantined in ${path.basename(jf)} (run ${runId}) — good lines kept, see ${this.corruptionLogPath()}`,
      );
    }
    return events;
  }
  journal(runId: string): any[] {
    return [...this.loadJournal(runId)];
  }
  /** Parse one journal file's lines tolerantly (BRA-77 G15): a line
   * is a journal event only when it parses to a plain object with a
   * string `event` field. Anything else — garbage, truncated JSON,
   * a JSON value that is not an event (a number, null, an object
   * without `event`) — is quarantined: skipped from the returned
   * list and recorded via recordCorruption. The file itself is left
   * untouched (the bad line stays for forensics; each load
   * re-quarantines it idempotently) — rewriting it in the
   * constructor could race a live driver appending to the same
   * file. Returns the good events, in file order. */
  private parseJournalLines(file: string, runId: string): any[] {
    const events: any[] = [];
    const lines = fs.readFileSync(file, "utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (e) {
        this.recordCorruption({
          kind: "journal-line",
          file: path.basename(file),
          lineNo: i + 1,
          runId,
          reason: `unparseable JSON (${e instanceof Error ? e.message : String(e)})`,
          excerpt: line.slice(0, 120),
          at: new Date().toISOString(),
        });
        continue;
      }
      if (
        parsed === null ||
        typeof parsed !== "object" ||
        Array.isArray(parsed) ||
        typeof (parsed as Record<string, unknown>).event !== "string"
      ) {
        this.recordCorruption({
          kind: "journal-line",
          file: path.basename(file),
          lineNo: i + 1,
          runId,
          reason: "parsed JSON is not a journal event (not a plain object with a string `event` field)",
          excerpt: line.slice(0, 120),
          at: new Date().toISOString(),
        });
        continue;
      }
      events.push(parsed);
    }
    return events;
  }
  /** Dump in-memory journals as JSONL files into a dir (for evidence
   * / inspection; the host's own record is already the journal file
   * under stateDir/journals). BRA-98: only journals this Host has
   * loaded so far are dumped — a run never accessed here is not
   * loaded, and its file on disk is already the complete record. */
  dumpJournals(dir: string): void {
    fs.mkdirSync(dir, { recursive: true });
    for (const [runId, events] of this.journals) {
      const lines = events.map((e) => JSON.stringify(toJsonValue(e, "journal event"))).join("\n");
      fs.writeFileSync(path.join(dir, prefixFor(runId) + ".journal"), lines + (lines ? "\n" : ""));
    }
  }

  // --------------------------------------------------- persisted registry
  private runEntryPath(runId: string): string {
    return path.join(this.stateDir, "runs", prefixFor(runId) + ".json");
  }
  /** Previous good run entry (BRA-84): saveRunEntry mirrors the
   * entry here, atomically, BEFORE writing the entry file itself —
   * so a torn or externally corrupted runs/<run>.json can be
   * recovered on load.
   *
   * Why a mirror, not the BRA-77 queue pattern (back up the previous
   * good file before overwriting)? A suspended run's entry is
   * typically saved exactly once before the strand (startRunFrom
   * saves it, then the drive is killed mid-dispatch) — there IS no
   * previous good file to back up, so the queue pattern would leave
   * the common case with no backup at all. Mirroring the new content
   * first closes that hole: a kill at any point leaves each file old
   * or new (atomicWriteFile is tmp+rename), never torn, and the
   * backup is never older than the entry.
   *
   * The mirror does NOT protect against a bad in-memory entry (it
   * copies it) — but the threat model is a torn/corrupt file on
   * disk, and JSON.stringify of the registry entry cannot produce
   * one. The one-save staleness a kill between the two writes can
   * leave (entry older than the backup) is harmless: the entry is
   * only the pointer — the journal + blob are the resume truth, and
   * rc 1/2/3 all repair to "queued" when the blob is intact, while
   * resumeFromCrash derives the suspension point from the journal,
   * not from entry.rc. */
  private runEntryBackupPath(runId: string): string {
    return `${this.runEntryPath(runId)}.bak`;
  }
  /** Parse a run-entry file: the parsed value must be a plain object
   * with a non-empty string runId and an rc of 1, 2, or 3 — the same
   * load rule loadRunEntriesFromDisk has always applied (rc 0
   * entries are never persisted: a completed run's registry entry is
   * deleted, see saveRunEntry). Returns null on any failure
   * (missing file, unparseable JSON, wrong shape) with the reason.
   * A file that parses but fails validation is corrupt for recovery
   * purposes too — a torn write can leave behind valid JSON of the
   * wrong shape, and silently accepting it would resume the wrong
   * run state. */
  private parseRunEntryFile(p: string): { entry: RunEntry | null; reason: string | null } {
    if (!fs.existsSync(p)) return { entry: null, reason: "missing" };
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(p, "utf8"));
    } catch (e) {
      return { entry: null, reason: `unparseable JSON (${e instanceof Error ? e.message : String(e)})` };
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { entry: null, reason: "parsed value is not a run entry object" };
    }
    const e = parsed as RunEntry;
    if (typeof e.runId !== "string" || !e.runId) {
      return { entry: null, reason: "parsed value has no runId" };
    }
    if (e.rc !== 1 && e.rc !== 2 && e.rc !== 3) {
      return { entry: null, reason: `run entry has rc ${String(e.rc)} (only rc 1/2/3 are resumable)` };
    }
    return { entry: e, reason: null };
  }
  /** Persist a run entry (registry) to disk after every mutation, so
   * a new process over the same stateDir can resume the run. */
  saveRunEntry(runId: string): void {
    const e = this.registry.get(runId);
    if (!e) {
      const p = this.runEntryPath(runId);
      if (fs.existsSync(p)) fs.rmSync(p);
      // A stale backup must not survive the run: a later run reusing
      // this runId must never recover the finished run's entry.
      const b = this.runEntryBackupPath(runId);
      if (fs.existsSync(b)) fs.rmSync(b);
      return;
    }
    fs.mkdirSync(path.join(this.stateDir, "runs"), { recursive: true });
    // BRA-85: persist frozenPath state-dir-relative (see
    // frozenRelPath) — the in-memory entry keeps the resolved
    // absolute path; only the stored form is relative. workflowPath
    // stays as-is (it can be a live author path outside the state
    // dir; its frozen case is re-rooted at load).
    const stored = e.frozenPath ? { ...e, frozenPath: this.frozenRelPath(e.frozenPath) } : e;
    const content = JSON.stringify(stored, null, 2);
    // BRA-84: mirror first, then the entry — both atomic
    // (tmp+rename). A kill mid-save leaves each file old or new,
    // never torn; a torn entry file is always recoverable from the
    // mirror. See runEntryBackupPath for why this mirrors the new
    // content instead of backing up the previous file.
    atomicWriteFile(this.runEntryBackupPath(runId), content);
    atomicWriteFile(this.runEntryPath(runId), content);
  }
  /** Register one loaded run entry (shared by the clean-load and
   * backup-recovery paths): the registry entry, the log offset so a
   * new process does not re-journal old slices, and the journal
   * re-key under the exact run id. */
  private registerLoadedRunEntry(e: RunEntry): void {
    // BRA-85: rebase stored paths against the current state dir
    // before anything reads them (snap/out/log offsets below use
    // the rebased e.log). Covers the clean-load and backup-recovery
    // paths alike — both funnel through here.
    e = this.rebaseRunEntry(e);
    // G1 (BRA-74): a persisted rc 1 entry is a live, resumable run, not a dead one — the last
    // slice ended rc 1, and the journal decides whether it was a genuine workflow failure
    // (lifecycle "failed", classified downstream by classifyStrandedEntry / runQueue) or a
    // C-host crash (no lifecycle event, resumable from the blob via resumeFromCrash). Before
    // this fix only rc 2/3 entries were reloaded, so a crash-recorded run was invisible to
    // repair and came back "left-running" (registry lost) instead of resuming.
    this.registry.set(e.runId, e);
    if (e.rc === 2 || e.rc === 3) this.finished.delete(e.runId);
    // The .log file already holds this run's earlier slices:
    // start the ingest offset at its current size, or the new
    // process would re-journal every old event (duplicates in
    // the journal file, which is the source of truth).
    if (e.log && fs.existsSync(e.log)) {
      this.logOffsets.set(e.log, fs.statSync(e.log).size);
    }
    // BRA-98: the run's journal is NOT loaded here — it loads
    // lazily on first journal() access, keyed by the exact run id
    // via journalPath, so the old lossy re-key (and its second
    // parse of the file) is gone. A corrupt journal line is
    // quarantined when the run is first driven, not at load; the
    // registry entry itself never depends on the journal parsing,
    // so a bad line can no longer make a suspended run invisible
    // to repair.
  }
  private loadRunEntriesFromDisk(): void {
    const dir = path.join(this.stateDir, "runs");
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith(".json")) continue;
      // Gate answers live in the same directory
      // (runs/<run>.gate-answers.json) and are not run entries —
      // the old loader skipped them implicitly via the runId/rc
      // validation; skip them explicitly so a valid gate-answers
      // file is never reported as a corrupt run entry.
      if (f.endsWith(".gate-answers.json")) continue;
      const p = path.join(dir, f);
      const { entry, reason } = this.parseRunEntryFile(p);
      if (entry) {
        // Slice 20: another namespace's run entry never
        // enters this Host's registry (registryHas, gate
        // delivery, and resume all read it).
        if (this.inNamespace(entry)) this.registerLoadedRunEntry(entry);
        continue;
      }
      // Corrupt run entry (BRA-84): recover from the backup when it
      // parses and validates, and say so loudly — the recovery is
      // reported (console + corruption.log + runEntryRecoveries),
      // never silent. A recovered entry resumes through the normal
      // BRA-74 path: it is registered exactly as if it had loaded
      // clean, so queue repair re-queues it from its intact blob
      // instead of leaving it left-running.
      const stem = f.slice(0, -".json".length);
      const backupPath = `${p}.bak`;
      const backup = this.parseRunEntryFile(backupPath);
      if (backup.entry && !this.inNamespace(backup.entry)) {
        // Slice 20: another namespace's entry — its repair
        // is that project's, reported by its own Host.
        continue;
      }
      if (backup.entry) {
        // Restore the recovered entry atomically, from the backup's
        // raw bytes. saveRunEntry would do the same, but the
        // in-memory registry is not the source here — the backup
        // file is.
        atomicWriteFile(p, fs.readFileSync(backupPath, "utf8"));
        this.registerLoadedRunEntry(backup.entry);
        const at = new Date().toISOString();
        this.runEntryRecoveries.push({ runId: backup.entry.runId, at });
        this.recordCorruption({
          kind: "run-entry-recovered",
          file: f,
          lineNo: 0,
          runId: backup.entry.runId,
          reason: `runs/${f} is corrupt (${reason}) — recovered run ${backup.entry.runId} (rc ${backup.entry.rc}) from runs/${f}.bak`,
          excerpt: reason ?? "corrupt",
          at,
        });
        console.warn(
          `CORRUPT RUN ENTRY: runs/${f} is corrupt (${reason}) — recovered run ${backup.entry.runId} (rc ${backup.entry.rc}) from runs/${f}.bak; see ${this.corruptionLogPath()}`,
        );
        continue;
      }
      // No usable backup: the entry is dropped from the registry —
      // but LOUDLY, never silently. The Host still starts: one bad
      // run entry must not brick the whole state dir (unlike
      // queue.json, which is the whole queue — a corrupt queue with
      // no backup throws CorruptQueueError instead). The run is not
      // lost without a trace: the corruption is in the `corruption`
      // report, in corruption.log, and on stderr, and the stem is
      // remembered so queue repair can name the cause when it
      // classifies the run left-running (trap activity + no registry
      // entry). Re-driving here would restart from scratch and could
      // double-execute the dispatched trap — that caution is why the
      // entry is dropped rather than guessed at, and why repair
      // leaves the run for a human instead of re-queueing it.
      this.corruptRunEntryStems.add(stem);
      const at = new Date().toISOString();
      this.recordCorruption({
        kind: "run-entry-corrupt",
        file: f,
        lineNo: 0,
        runId: stem.replace(/_/g, "/"),
        reason: `runs/${f} is corrupt (${reason}) and runs/${f}.bak is ${backup.reason === "missing" ? "missing" : `also corrupt (${backup.reason})`} — entry dropped; the run cannot be resumed without its registry entry`,
        excerpt: reason ?? "corrupt",
        at,
      });
      console.warn(
        `CORRUPT RUN ENTRY: runs/${f} is corrupt (${reason}) and runs/${f}.bak is ${backup.reason === "missing" ? "missing" : `also corrupt (${backup.reason})`} — entry dropped (no usable backup); the run is left for queue repair to classify (left-running when its journal shows trap activity). See ${this.corruptionLogPath()}`,
      );
    }
  }

  // ------------------------------------------------------------- registry
  registrySize(): number {
    return this.registry.size;
  }
  registryHas(runId: string): boolean {
    return this.registry.has(runId);
  }
  registryIds(): string[] {
    return [...this.registry.keys()];
  }
  /** Snapshot path of a registered run (test hook: hash it to prove
   * the parent snapshot is untouched while children run). */
  snapPath(runId: string): string | null {
    return this.registry.get(runId)?.snap ?? null;
  }
  /** Latest fork event of a run, if it suspended at a combinator. */
  forkOf(runId: string): any | null {
    return this.registry.get(runId)?.fork ?? null;
  }
  /** Last exit code of a registered run (test hook). */
  runRc(runId: string): number | null {
    return this.registry.get(runId)?.rc ?? null;
  }
  output(runId: string): string {
    const e = this.registry.get(runId);
    const outPath = e ? e.out : path.join(this.workdir, prefixFor(runId) + ".out");
    return fs.existsSync(outPath) ? fs.readFileSync(outPath, "utf8") : "";
  }

  // ----------------------------------------------------------- blob store
  /** Disk blob store: the host's. The core produces/consumes blob
   * bytes at a path the host passes; it never chooses blob paths.
   * The live .snap file is a transient slice — stateDir/blobs/ is the
   * store, so a held gate survives the process exiting and a later
   * process resumes from the stored copy alone.
   *
   * BRA-90: the store is a hash-linked snapshot chain (one keyframe
   * + one delta per checkpoint), not a single full copy:
   *   blobs/<prefix>.snap            — verbatim copy of the latest
   *     KEYFRAME bytes (never a bare delta: BRA-76 C1 needs this
   *     file > 1000 bytes after a 50-sleep run, and a delta of a
   *     counter-only workflow is ~150-300 B).
   *   blobs/<prefix>.delta           — the latest delta bytes
   *     (verbatim copy of the live slice snap at a delta
   *     suspension; absent until the first delta).
   *   blobs/keyframes/<sha256>.snap  — immutable keyframe bytes,
   *     content-addressed, shared across forks (a branch never
   *     copies its fork-point keyframe).
   *   blobs/<prefix>.checkpoint.json — the checkpoint manifest,
   *     written LAST (the commit point) via tmp+fsync+rename.
   * The 4.71x/10.35x savings are bytes WRITTEN over a run, not
   * bytes stored: the live set is a keyframe + the latest delta,
   * marginally MORE stored than one full snapshot, and load is
   * slightly slower (one keyframe + one delta to read). The wins
   * are write amplification over long runs and fork storage. */
  blobPath(runId: string): string {
    return path.join(this.stateDir, "blobs", prefixFor(runId) + ".snap");
  }

  // --------------------------------------------- BRA-90 snapshot chain
  /** Checkpoint manifest (bra90-chain-v1). `keyframeHash` names the
   * keyframe file under blobs/keyframes/; `deltaHash` names the
   * delta bytes (null at a base/keyframe checkpoint). A checkpoint
   * is identified by sha256(keyframeHash + ":" + (deltaHash ?? "")).
   * `prevCheckpointHash` links to the previous checkpoint in this
   * chain (the fork-point checkpoint for a branch's first
   * checkpoint). `sinceKeyframe` counts suspensions since the
   * keyframe (0 at a keyframe); `lastDelta` is the previous delta's
   * byte size (null until a delta exists). */
  private keyframeInterval(): number {
    const raw = process.env.DURABLETS_KEYFRAME_INTERVAL;
    if (raw === undefined || raw === "") return 25;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0) {
      throw new Error(`DURABLETS_KEYFRAME_INTERVAL must be a non-negative integer, got ${JSON.stringify(raw)}`);
    }
    return n;
  }
  /** Pure + recomputable: given the previous checkpoint (null = no
   * chain yet), what does the NEXT suspension write? The slice env
   * (chainEnvFor, before the slice) and storeBlob (after it) both
   * call this with the same manifest, so they always agree. The
   * keyframe rule is the prototype's, measured in the BRA-90 audit:
   * rebase when suspensions-since-keyframe reaches the interval
   * (keyframes land at ordinals 0, 25, 50, ... — at most 24
   * consecutive deltas at interval 25), or when the previous delta
   * exceeds 75% of the estimated full snapshot
   * (delta/(base+delta) > 0.75, integer test 4*delta >
   * 3*(base+delta)), interval evaluated first. Interval 0 means a
   * full snapshot (keyframe) at every suspension. */
  private decideSave(prev: CheckpointManifest | null): {
    mode: "base" | "delta";
    kind: "base" | "keyframe" | "delta";
    trigger: "initial" | "interval" | "ratio" | "full-only" | null;
    ordinal: number;
    sinceKeyframe: number;
  } {
    const interval = this.keyframeInterval();
    if (!prev) return { mode: "base", kind: "base", trigger: "initial", ordinal: 0, sinceKeyframe: 0 };
    const ordinal = prev.ordinal + 1;
    if (interval === 0) return { mode: "base", kind: "keyframe", trigger: "full-only", ordinal, sinceKeyframe: 0 };
    const since = prev.sinceKeyframe + 1;
    if (since >= interval) return { mode: "base", kind: "keyframe", trigger: "interval", ordinal, sinceKeyframe: 0 };
    if (
      prev.lastDelta !== null && prev.lastDelta > 0 &&
      4 * prev.lastDelta > 3 * (prev.baseSize + prev.lastDelta)
    ) {
      return { mode: "base", kind: "keyframe", trigger: "ratio", ordinal, sinceKeyframe: 0 };
    }
    return { mode: "delta", kind: "delta", trigger: null, ordinal, sinceKeyframe: since };
  }
  private checkpointId(m: CheckpointManifest): string {
    return crypto.createHash("sha256").update(`${m.keyframeHash}:${m.deltaHash ?? ""}`).digest("hex");
  }
  private checkpointPath(runId: string): string {
    return path.join(this.stateDir, "blobs", prefixFor(runId) + ".checkpoint.json");
  }
  private deltaPath(runId: string): string {
    return path.join(this.stateDir, "blobs", prefixFor(runId) + ".delta");
  }
  private keyframePath(hash: string): string {
    return path.join(this.stateDir, "blobs", "keyframes", hash + ".snap");
  }
  /** Read a run's checkpoint manifest, or null when it has no
   * checkpoint (legacy run, or none stored yet). A manifest that
   * exists but does not parse or is not a bra90-chain-v1 record is
   * a loud failure, never a guess: the checkpoint is unusable and
   * the run cannot be resumed from it. */
  private readManifest(runId: string): CheckpointManifest | null {
    const p = this.checkpointPath(runId);
    if (!fs.existsSync(p)) return null;
    let m: any;
    try {
      m = JSON.parse(fs.readFileSync(p, "utf8"));
    } catch {
      throw new Error(
        `corrupt checkpoint manifest for ${runId} at ${p} — the checkpoint is unusable; the run cannot be resumed from it (a previous checkpoint, if any, is intact)`,
      );
    }
    if (
      !m || m.format !== "bra90-chain-v1" || !["base", "keyframe", "delta"].includes(m.kind) ||
      typeof m.keyframeHash !== "string" || (m.deltaHash !== null && typeof m.deltaHash !== "string") ||
      (m.prevCheckpointHash !== null && typeof m.prevCheckpointHash !== "string") ||
      !Number.isInteger(m.ordinal) || !Number.isInteger(m.sinceKeyframe) ||
      !Number.isInteger(m.baseSize) || (m.lastDelta !== null && !Number.isInteger(m.lastDelta)) ||
      ![null, "initial", "interval", "ratio", "full-only"].includes(m.trigger)
    ) {
      throw new Error(
        `corrupt checkpoint manifest for ${runId} at ${p} — the manifest is not a bra90-chain-v1 record; the checkpoint is unusable and the run cannot be resumed from it`,
      );
    }
    return m as CheckpointManifest;
  }
  /** The chain instructions for the NEXT slice of a run, computed
   * fresh from the checkpoint manifest on disk (never cached, never
   * stored in the run entry): which snapshot the C host should
   * write (DURABLETS_SAVE_MODE), and which keyframe a delta
   * checkpoint resumes against (DURABLETS_BASE_PATH). A run with no
   * manifest writes a base with no base path — the legacy/full
   * behaviour. Callers merge this into the env they pass to
   * runHost, for the run whose checkpoint the slice resumes from
   * (the parent's manifest for a branch's first slice). */
  private chainEnvFor(runId: string): Record<string, string> {
    const prev = this.readManifest(runId);
    const d = this.decideSave(prev);
    const env: Record<string, string> = { DURABLETS_SAVE_MODE: d.mode };
    // The READ needs the base whenever the checkpoint being resumed
    // from is a delta — regardless of what this slice will write (a
    // keyframe-triggered slice still reads the old delta first, then
    // writes a base that replaces it). A base/keyframe checkpoint
    // reads as a full snapshot and attaches its own base on read.
    if (prev && prev.kind === "delta") env.DURABLETS_BASE_PATH = this.keyframePath(prev.keyframeHash);
    return env;
  }
  /** tmp + fsync + rename + sha-verify both sides (the G4 pattern
   * storeBlob used for the single .snap copy, factored out so the
   * keyframe, delta and .snap copies share it). */
  private atomicCopyVerified(src: string, dest: string, opts: { fsync?: boolean } = {}): void {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.${process.pid}.tmp`;
    fs.copyFileSync(src, tmp);
    // BRA-95: the source hash is computed ONCE and reused for both
    // verifications. The old code hashed src twice (once per check)
    // — the same file, the same bytes — so the second computation
    // was pure waste: ~0.85 ms per copy at 500KB, ~0.05 ms at 10KB
    // (measured median of 21, ~/workspace/bra95-measure.ts), two
    // copies per base-mode suspension. Caching is also more correct:
    // the copy was taken from src as it was when check A ran, so
    // check B must compare the dest against that same src — a fresh
    // hash would fail spuriously if src changed mid-call. Neither
    // CHECK is dropped: check A gates the copy before rename (a
    // torn copy never reaches its final path, so it cannot poison a
    // hash-named keyframe), and check B is the only verification of
    // the artifact at its final path after rename. The tmp hash and
    // the dst hash are each load-bearing for a different half of
    // the G4 "sha-verify both sides" guarantee; only the duplicate
    // src computation was redundant.
    const srcHash = shaFile(src);
    if (shaFile(tmp) !== srcHash) throw new Error(`blob store mismatch: ${src} -> ${dest}`);
    // Slice 6: an async run defers this fsync (the rename
    // still lands, so a process kill sees the copy; only
    // host loss can lose it — the named tradeoff). Sync
    // keeps the fsync-before-rename exactly as before.
    if (opts.fsync !== false) {
      const tmpFd = fs.openSync(tmp, "r");
      try {
        fs.fsyncSync(tmpFd);
      } finally {
        fs.closeSync(tmpFd);
      }
    }
    fs.renameSync(tmp, dest);
    if (shaFile(dest) !== srcHash) throw new Error(`blob store mismatch: ${src} -> ${dest}`);
  }
  /** Write the checkpoint manifest LAST — it is the commit point:
   * a crash before this rename leaves the previous checkpoint
   * intact. tmp + fsync + rename, then read back and verify the
   * committed record is the one written. */
  private writeManifest(runId: string, manifest: CheckpointManifest, opts: { fsync?: boolean } = {}): void {
    const dest = this.checkpointPath(runId);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(manifest));
    if (opts.fsync !== false) {
      const tmpFd = fs.openSync(tmp, "r");
      try {
        fs.fsyncSync(tmpFd);
      } finally {
        fs.closeSync(tmpFd);
      }
    }
    fs.renameSync(tmp, dest);
    const back = JSON.parse(fs.readFileSync(dest, "utf8")) as CheckpointManifest;
    if (this.checkpointId(back) !== this.checkpointId(manifest)) {
      throw new Error(`checkpoint manifest mismatch for ${runId}`);
    }
  }
  /** Mark-and-sweep over the blob store: delete keyframe files no
   * live checkpoint references. A run's manifest pins its keyframe
   * while it lives (a branch's manifest pins the shared fork-point
   * keyframe too); a completed run's manifest is discarded, so its
   * keyframe becomes collectable. If any manifest fails to parse,
   * the sweep is skipped entirely — never delete while the store
   * is in a state this host cannot fully read. */
  private pruneKeyframes(): void {
    const blobsDir = path.join(this.stateDir, "blobs");
    const kfDir = path.join(blobsDir, "keyframes");
    if (!fs.existsSync(kfDir)) return;
    const referenced = new Set<string>();
    for (const f of fs.readdirSync(blobsDir)) {
      if (!f.endsWith(".checkpoint.json")) continue;
      let m: any;
      try {
        m = JSON.parse(fs.readFileSync(path.join(blobsDir, f), "utf8"));
      } catch {
        return; // unreadable store: delete nothing
      }
      if (m && typeof m.keyframeHash === "string") referenced.add(m.keyframeHash);
    }
    for (const f of fs.readdirSync(kfDir)) {
      if (!f.endsWith(".snap")) continue;
      if (!referenced.has(f.slice(0, -".snap".length))) fs.rmSync(path.join(kfDir, f));
    }
  }
  /** Drop a run's checkpoint (manifest + delta) when the run
   * completes or is re-started, so a finished run's keyframe is no
   * longer pinned and a re-run with the same runId starts a fresh
   * chain. The .snap file is left alone (test-facing; the next
   * suspension's store overwrites it). Only terminal completion
   * discards — a run that fails with a throw (drive cap, plugin
   * error) keeps its checkpoint intact for forensics/resume, as
   * the DriveCapError message promises. */
  private discardCheckpoint(runId: string): void {
    const m = this.checkpointPath(runId);
    if (fs.existsSync(m)) fs.rmSync(m);
    const d = this.deltaPath(runId);
    if (fs.existsSync(d)) fs.rmSync(d);
  }
  private storeBlob(runId: string, snap: string, prev?: CheckpointManifest | null): void {
    // BRA-99: the suspension boundary — make BOTH halves of the
    // resume record durable here, in this order. The journal is
    // fsynced FIRST: if the process dies mid-store, the ahead half
    // is the journal (recoverable — the BRA-75 check finds the
    // recorded trap answers), never the blob (a durable blob with a
    // stale journal re-dispatches an already-executed trap). The
    // journal already holds the suspended lifecycle event by the
    // time storeBlob runs (ingestLog journals it before the caller
    // sees rc 2/3), so this fsync covers it. Then the blob copies
    // are fsynced before rename: the stored blob had the same class
    // of gap vs the C host's fsynced live snap. Cost: ~11 ms
    // journal + ~8-10 ms per fsynced copy per suspension on this VM
    // (~19 ms for the single-copy shape; the chain adds one more
    // fsynced copy at a base/keyframe suspension) — the decided
    // price of the process-crash + bounded-host-loss threat model.
    // BRA-90: the chain commit. `prev` is the checkpoint the slice
    // resumed from — the run's own manifest by default; startBranch
    // passes the parent's manifest, so the child's first checkpoint
    // extends the parent's chain at the fork point. The decision
    // (decideSave) is recomputed here from the same manifest the
    // slice env was computed from, so the two always agree. Commit
    // order: (1) journal fsync; (2) keyframe file (hash-named,
    // skipped when already present — a fork shares it); (3) the
    // .snap copy for a base/keyframe, or the .delta copy for a
    // delta (plus the .snap keyframe copy when it is missing or
    // holds other bytes, which covers a branch's first delta);
    // (4) the manifest LAST — the commit point; a crash before it
    // leaves the previous checkpoint intact. Then prune
    // unreferenced keyframes. The live snap this copies is never
    // torn (the C host's save_snapshot is atomic since BRA-83).
    // Slice 6: an async run defers every fsync in this commit
    // (journal buffer not flushed, blob copies + manifest
    // renamed without fsync) — the blob may then be ahead of
    // the journal on disk, which is exactly the tail-loss
    // shape durability recovery detects and names. Sync is
    // unchanged.
    const durable = this.durabilityModeFor(runId) !== "async";
    if (durable) this.fsyncJournal(runId);
    const prevManifest = prev !== undefined ? prev : this.readManifest(runId);
    const d = this.decideSave(prevManifest);
    const snapSize = fs.statSync(snap).size;
    const snapHash = shaFile(snap);
    let keyframeHash: string;
    let deltaHash: string | null;
    let baseSize: number;
    let lastDelta: number | null;
    if (d.mode === "base") {
      keyframeHash = snapHash;
      deltaHash = null;
      baseSize = snapSize;
      lastDelta = null;
      const kf = this.keyframePath(keyframeHash);
      if (!fs.existsSync(kf)) {
        this.atomicCopyVerified(snap, kf, { fsync: durable });
      } else if (shaFile(kf) !== snapHash) {
        throw new Error(`keyframe hash collision for ${runId}: ${kf} exists with different bytes`);
      }
      this.atomicCopyVerified(snap, this.blobPath(runId), { fsync: durable });
    } else {
      // A delta is meaningless without its base: the keyframe must
      // be on disk (it is named by the previous manifest). Refuse
      // to commit a delta whose base is gone, rather than leaving
      // a checkpoint that can never resume.
      keyframeHash = prevManifest!.keyframeHash;
      deltaHash = snapHash;
      baseSize = prevManifest!.baseSize;
      lastDelta = snapSize;
      const kf = this.keyframePath(keyframeHash);
      if (!fs.existsSync(kf)) {
        throw new Error(
          `BRA-90: keyframe ${keyframeHash} missing for ${runId} — the delta cannot be stored without its base; the checkpoint is not committed`,
        );
      }
      this.atomicCopyVerified(snap, this.deltaPath(runId), { fsync: durable });
      const snapDest = this.blobPath(runId);
      if (!fs.existsSync(snapDest) || shaFile(snapDest) !== keyframeHash) {
        this.atomicCopyVerified(kf, snapDest, { fsync: durable });
      }
    }
    const manifest: CheckpointManifest = {
      format: "bra90-chain-v1",
      kind: d.kind,
      keyframeHash,
      deltaHash,
      prevCheckpointHash: prevManifest ? this.checkpointId(prevManifest) : null,
      ordinal: d.ordinal,
      sinceKeyframe: d.sinceKeyframe,
      baseSize,
      lastDelta,
      trigger: d.trigger,
    };
    this.writeManifest(runId, manifest, { fsync: durable });
    this.pruneKeyframes();
    // BRA-132: stamp the snapshot format identity from the
    // just-written slice blob's header, so the resume gate compares
    // the format that actually wrote this checkpoint — not the full
    // engine version. After the manifest commit, so the stamp
    // describes a durable checkpoint.
    this.stampFormatIdentity(runId, snap);
  }
  private loadBlob(runId: string, snap: string): void {
    const manifest = this.readManifest(runId);
    if (!manifest) {
      // Legacy checkpoint (no manifest): the single .snap file, as
      // before — a blob written before the chain still resumes.
      const stored = this.blobPath(runId);
      if (!fs.existsSync(stored)) throw new Error(`no stored blob for ${runId}`);
      fs.copyFileSync(stored, snap);
      if (shaFile(snap) !== shaFile(stored)) throw new Error(`blob restore mismatch for ${runId}`);
      return;
    }
    // Chain checkpoint: the live slice snap gets the checkpoint
    // bytes — the delta for a delta checkpoint, the keyframe copy
    // (.snap) for a base/keyframe checkpoint. The C host reads the
    // base from the keyframe file (DURABLETS_BASE_PATH, set per
    // slice by chainEnvFor). No hash is checked here: the engine
    // rejects a truncated or mismatched pair loudly on read, and
    // that rejection IS the load-time verification — a host-side
    // check would change the crash-recovery error path BRA-76/83
    // pin (a truncated .snap must surface as "C host crashed
    // resuming", naming the blob path). What IS checked here is
    // presence: a checkpoint naming a file that is not on disk
    // throws a named error, never a bare-base resume — resuming
    // the base alone would silently rewind the run.
    const src = manifest.kind === "delta" ? this.deltaPath(runId) : this.blobPath(runId);
    if (!fs.existsSync(src)) {
      throw new Error(
        `BRA-90: missing ${manifest.kind === "delta" ? "delta" : "keyframe"} file for ${runId} (${src}) — the checkpoint names it but it is not on disk; refusing to resume from the bare base (that would silently rewind the run)`,
      );
    }
    if (manifest.kind === "delta") {
      const kf = this.keyframePath(manifest.keyframeHash);
      if (!fs.existsSync(kf)) {
        throw new Error(
          `BRA-90: missing keyframe file for ${runId} (${kf}) — the delta checkpoint names it but it is not on disk; refusing to resume from the bare base (that would silently rewind the run)`,
        );
      }
    }
    fs.copyFileSync(src, snap);
    if (shaFile(snap) !== shaFile(src)) throw new Error(`blob restore mismatch for ${runId}`);
  }
  blobStored(runId: string): boolean {
    // A chain checkpoint is a manifest (+ delta/keyframe files); a
    // legacy checkpoint is the single .snap file.
    return fs.existsSync(this.checkpointPath(runId)) || fs.existsSync(this.blobPath(runId));
  }
  storedBlobHash(runId: string): string | null {
    // The hash of the checkpoint bytes loadBlob would copy to the
    // live snap: the delta for a delta checkpoint, the keyframe
    // copy (.snap) for a base/keyframe checkpoint, the .snap for a
    // legacy checkpoint. (At the first suspension the checkpoint is
    // always a base, so the round-trip test's hash still compares
    // against the .snap bytes.)
    const manifest = this.readManifest(runId);
    const p = manifest
      ? manifest.kind === "delta"
        ? this.deltaPath(runId)
        : this.blobPath(runId)
      : this.blobPath(runId);
    return fs.existsSync(p) ? shaFile(p) : null;
  }
  /** Test hook: delete the live blob file. The run must still resume
   * from the stored disk copy alone. */
  deleteLiveBlob(runId: string): void {
    const e = this.registry.get(runId);
    if (e && fs.existsSync(e.snap)) fs.rmSync(e.snap);
  }
  restoreBlob(runId: string): void {
    const e = this.registry.get(runId);
    if (!e) throw new Error(`no run entry for ${runId}`);
    this.loadBlob(runId, e.snap);
  }

  /**
   * BRA-73: enrich a lifecycle-started event with the run-start
   * fields the profiler needs, from host-side records (the C core
   * knows none of these — it only emits the bare lifecycle event):
   *   - workflowHash: the extraction sourceHash for this run
   *     (reused from the extraction the host already computed —
   *     never a second hash of the source).
   *   - workflowPath: the submitted (live author) path from the
   *     queue entry; a run with no queue entry falls back to the
   *     registry/frozen path.
   *   - submittedAt: the queue entry's enqueuedAt (the submit→start
   *     wait is started.wallTs − submittedAt).
   *   - bundlePath / bundleMapPath: the pinned bundle + source map
   *     the trap sites' coordinates refer to (see pinBundle).
   * Fields with no source are omitted, never invented. Called from
   * ingestLog inside a try/catch — enrichment must never fail the
   * journal write.
   */
  private enrichRunStart(runId: string, ev: any): void {
    const extraction = this.extractions.get(runId);
    if (extraction) ev.workflowHash = extraction.sourceHash;
    const q = this.latestQueueEntry(this.readQueue(), runId);
    const wp =
      q?.workflowPath ?? this.registry.get(runId)?.workflowPath ?? this.workflowPaths.get(runId);
    if (wp) ev.workflowPath = wp;
    if (q?.enqueuedAt) ev.submittedAt = q.enqueuedAt;
    // Slice 20: stamp the run's namespace on its start
    // event, so a journal-only record (settled sync child,
    // collected queue entry) still names its boundary. A run
    // started inside a drive (sync child / fork branch) has
    // no queue entry and no registry entry yet at ingest —
    // its inherited namespace rides runNamespaceHints.
    ev.namespace = q
      ? namespaceOf(q)
      : (this.runNamespaceHints.get(runId) ?? namespaceOf(this.registry.get(runId)));
    const pin = this.bundlePins.get(runId);
    if (pin) {
      ev.bundlePath = pin.bundlePath;
      if (pin.bundleMapPath) ev.bundleMapPath = pin.bundleMapPath;
    }
  }

  // ---------------------------------------------------------------- spawn
  private ingestLog(logPath: string): void {
    const prev = this.logOffsets.get(logPath) || 0;
    if (!fs.existsSync(logPath)) return;
    const buf = fs.readFileSync(logPath);
    if (buf.length <= prev) return;
    const text = buf.subarray(prev).toString("utf8");
    this.logOffsets.set(logPath, buf.length);
    for (const line of text.split("\n")) {
      const m = line.match(/^\[durablets\] (\{.*\})\s*$/);
      if (!m) continue;
      let ev: any;
      try {
        ev = JSON.parse(m[1]);
      } catch {
        continue;
      }
      const runId: string = ev.runId;
      if (!runId) continue;
      // BRA-57: a trap-result/trap-error is emitted by the C host on
      // resume, so the host cannot attach dispatch provenance to it
      // at dispatch time — it is recorded in pendingTrapMeta (see
      // driveStepOnce) and attached here, when the event is ingested:
      // the adapter that answered, the worker id when the adapter
      // named one, the host-measured dispatch wall time, tokens when
      // known. Consumed on attach; a trap that never resumes leaves
      // a stale entry, which is harmless.
      if ((ev.event === "trap-result" || ev.event === "trap-error") && typeof ev.trapId === "string") {
        const meta = this.pendingTrapMeta.get(ev.trapId);
        if (meta) {
          this.pendingTrapMeta.delete(ev.trapId);
          ev.adapter = meta.adapter;
          if (meta.worker !== undefined) ev.worker = meta.worker;
          ev.wallMs = meta.wallMs;
          if (meta.tokens !== undefined) ev.tokens = meta.tokens;
          // BRA-119: the trap-result event carries the auto marking
          // too, so a journal reader sees the gate was auto-answered
          // from the result event alone.
          if (meta.auto === true) ev.auto = true;
          // BRA-120: same for canned — a journal reader sees the
          // exec result was simulated from the result event alone.
          if (meta.canned === true) ev.canned = true;
          // Trap cache: same for a cache hit — a journal reader
          // sees the exec was answered from trap-cache (and which
          // entry) from the result event alone.
          if (meta.cacheHit === true) {
            ev.cacheHit = true;
            if (typeof meta.cacheKey === "string") ev.cacheKey = meta.cacheKey;
          }
        }
      }
      // BRA-73: promote the wrapper-captured call site to the trap
      // event's top-level `site` and strip the transport key from
      // the journaled arg, so the journaled arg stays exactly the
      // spec the author passed. A trap with no site (a direct
      // trap() caller, or an unparseable stack) simply carries none
      // — the profiler treats a missing site as unknown, never
      // invented. And enrich a run's lifecycle-started event with
      // the run-start fields the profiler needs (workflowHash is
      // the extraction sourceHash — reused, never recomputed;
      // submittedAt is the queue entry's enqueuedAt). Fields whose
      // source is unavailable (a stepwise run with no queue entry
      // has no submittedAt; a branch run has no extraction of its
      // own) are omitted, not invented. Enrichment is best-effort:
      // it must never fail ingesting the journal, so any failure
      // here leaves the event as the core emitted it.
      if (ev.event === "trap" && typeof ev.trapId === "string") {
        const { arg, site } = splitTrapSite(ev.arg);
        if (site) ev.site = site;
        ev.arg = arg;
      }
      if (ev.event === "lifecycle" && ev.lifecycle === "started") {
        try {
          this.enrichRunStart(runId, ev);
        } catch {
          /* enrichment is best-effort — the event journals as emitted */
        }
      }
      // The plugin journals every core event (its journal, plugin-side).
      this.journalEvent(runId, ev);
      // The registry follows lifecycle events ONLY.
      if (ev.event === "lifecycle") {
        const e = this.registry.get(runId);
        if (e) {
          if (ev.lifecycle === "completed") e.status = "done";
          else if (ev.lifecycle === "failed") e.status = "failed";
          else if (ev.lifecycle === "suspended") e.status = "suspended";
          else e.status = "running";
        }
        if (ev.lifecycle === "completed" || ev.lifecycle === "failed") {
          this.registry.delete(runId);
          this.saveRunEntry(runId);
          // BRA-99: the run's final record must be durable, not just
          // written — fsync the journal so a host loss after this
          // point cannot lose the terminal lifecycle event (a run
          // whose completion is only in the page cache looks
          // unfinished to the next process). The lifecycle event was
          // journaled just above, so this fsync covers it.
          // Slice 6: terminal lifecycle is an async flush
          // boundary too — a completed/failed async run's whole
          // journal lands (append + fsync) here, both modes.
          this.flushDurability(runId);
          this.fsyncJournal(runId);
        }
      }
    }
  }

  /** BRA-174: Bun/Node spawnSync caps captured stdout at ~1MB by
   * default (maxBuffer); anything larger fails the spawn with ENOBUFS.
   * The C host's stdout is workflow console output plus one
   * `branch <i> outcome: <json>` line per fork branch (durablets.c
   * write_outcome prints the FULL branch outcome), so a branch
   * returning a large value — or a chatty slice — can exceed 1MB and
   * kill the run with a confusing spawn error. 16MB is ~10x the
   * largest known payload (~1.7MB arXiv list page), far below anything
   * that would threaten memory on this VM. Keep in sync with the
   * sibling sites: workflows/dogfood/briefing-worker.ts fetchText,
   * plugins/mock/src/mock-plugin.ts runHost,
   * plugins/muse/src/muse-adapter.ts exec + runExec,
   * plugins/direct/src/direct-adapter.ts exec, src/worker-http.ts
   * httpSync, src/cli.ts worker get-job/complete-job spawn,
   * src/task-backend.ts linearCall. (The engine probe and bundleSync
   * spawns in this file are NOT raised: the probe bundle prints
   * nothing to stdout, and bun build prints a short summary while
   * the bundle bytes go to a file.) */
  private static readonly SPAWN_STDOUT_MAX_BYTES = 16 * 1024 * 1024;

  private runHost(
    args: string[],
    outPath: string,
    logPath: string,
    envExtra: Record<string, string>,
  ): number {
    const env = { ...process.env, ...envExtra } as Record<string, string>;
    // Namespace-auth: the token never reaches the C host /
    // workflow process env — workflow code is the caller's,
    // not the operator's, and must not read the credential
    // that authenticated its own namespace.
    delete env.AGENTTS_NAMESPACE_TOKEN;
    fs.appendFileSync(outPath, "");
    fs.appendFileSync(logPath, "");
    const r = spawnSync(this.hostPath, args, { env, encoding: "utf8", maxBuffer: Host.SPAWN_STDOUT_MAX_BYTES });
    this.lastHostSignal = r.signal ?? null;
    if (r.stdout) fs.appendFileSync(outPath, r.stdout);
    if (r.stderr) fs.appendFileSync(logPath, r.stderr);
    // Defense in depth (chunk-runner misattribution): fsync the log
    // so it cannot go stale vs the fsynced journal. The log lost its
    // latest slice's append on a host loss while the journal kept it.
    // Cost is one fsync per slice (~11 ms on this VM, the BRA-99
    // figure) — paid at slice boundaries, never per event.
    // Slice 6: an async run defers this fsync with the rest.
    const sliceRunId = envExtra.AGENTTS_RUN_ID;
    if (!sliceRunId || this.durabilityModeFor(sliceRunId) !== "async") {
      this.fsyncLog(logPath);
    }
    if (r.error) throw new Error(`host spawn failed: ${r.error}`);
    this.ingestLog(logPath);
    return r.status ?? 1;
  }

  private refresh(entry: RunEntry): void {
    const events = this.journal(entry.runId);
    if (entry.rc === 2) {
      const traps = events.filter((e) => e.event === "trap");
      entry.kind = "trap";
      entry.ordinal = traps.length ? traps[traps.length - 1].ordinal : null;
      entry.fork = null;
    } else if (entry.rc === 3) {
      entry.kind = "combinator";
      const forks = events.filter((e) => e.event === "fork");
      entry.fork = forks.length ? forks[forks.length - 1] : null;
      entry.ordinal = null;
    } else if (entry.rc === 0) {
      entry.kind = "done";
    } else {
      entry.kind = "error";
    }
  }

  private clean(prefix: string): void {
    // Remove stale per-run artifacts.
    const suffixes = [".snap", ".out", ".log", ".outcome.json", ".join-throw.json", ".join-value.json", ".join-aggregate.json", ".cancel.json"];
    for (const f of fs.readdirSync(this.workdir)) {
      if (!f.startsWith(prefix + ".")) continue;
      if (f.startsWith(prefix + ".join-value-")) {
        fs.rmSync(path.join(this.workdir, f));
        this.logOffsets.delete(path.join(this.workdir, f));
        continue;
      }
      if (suffixes.some((s) => f.endsWith(s))) {
        fs.rmSync(path.join(this.workdir, f));
        this.logOffsets.delete(path.join(this.workdir, f));
      }
    }
    // The schema cache lives under the workdir; never delete it here.
  }

  // ------------------------------------------------------- extraction hook
  /** How many first-run gates this plugin instance has run. A second
   * run of the same workflow version must not increment it — the
   * cached gate result + schemas are reused. */
  gateRuns = 0;

  /** How many M2 checker runs this plugin instance has run (BRA-29).
   * Same caching rule as gateRuns: a second run of the same
   * workflow version reuses the cached checker result and does not
   * increment it. The checker runs in the onExtracted hook, after
   * extraction and before the cache write — a throw there aborts
   * before the entry is written, so a checker-failing workflow is
   * never cached as gated. */
  checkerRuns = 0;

  /** Extract (or load from the content-hash cache) a workflow's trap
   * contracts. Returns the workflow path itself — the workflow runs
   * as-is, verbatim: there is no transform (the landed BRA-46 module
   * guarantees the trap arg is exactly the spec the author passed).
   * Throws ExtractionError — loudly, before any spawn — when a trap
   * call has no extractable type.
   *
   * The first-run pipeline (CHECK → EXTRACT → CHECKER → CACHE) is IN
   * the run path, not beside it: prepareRun is the only way to start
   * a run, and the gate runs automatically on a cache miss (new
   * content hash). The gate hook throws GateError — structured
   * diagnostics back to the authoring agent — when the workflow does
   * not type-check; extraction throws ExtractionError when a type
   * cannot be validated; the M2 checker (onExtracted hook, BRA-29)
   * throws CheckerError when a class/empty contract, a wiring
   * mismatch, or a layering violation is found. Either way the run
   * never starts, and a checker failure aborts before the cache
   * write, so it is never cached as gated. */
  /** Refuse to start a workflow when the TypeScript compiler is
   * unavailable (or not the pinned version). The gate needs it; a
   * silent skip would reopen the hole the gate exists to close.
   * A missing typescript package fails even earlier — at module load
   * (the CLI reports that as a refusal too). */
  ensureCompiler(): void {
    if (process.env.AGENTTS_NO_COMPILER === "1") {
      throw new HostRefusalError(
        "TypeScript compiler unavailable (AGENTTS_NO_COMPILER=1) — refusing to start the workflow rather than silently skipping the first-run gate",
      );
    }
    if (compilerVersion() !== EXPECTED_TS_VERSION) {
      throw new HostRefusalError(
        `TypeScript compiler version mismatch: expected ${EXPECTED_TS_VERSION} (pinned), found ${compilerVersion()} — refusing to start the workflow`,
      );
    }
  }

  /** Restore a run's extraction from the content-hash cache (a
   * resumed run never re-extracts: the cache hit skips the gate and
   * reuses the pinned schemas). Called when a fresh Host over the
   * same stateDir resumes a run it did not start. Resolves the
   * FROZEN copy first (BRA-71 G9): extraction reads the frozen
   * source, so the cache hits on the submitted version and the gate
   * never re-runs — an edit of the live file cannot change what
   * the resumed run validates against. Falls back to the live path
   * only for legacy runs with no frozen copy recorded. */
  ensureExtraction(runId: string): void {
    if (this.extractions.has(runId)) return;
    const frozen = this.frozenFor(runId);
    if (frozen) {
      this.prepareRun(frozen.entryPath, runId);
      return;
    }
    // A completed run has no registry entry (the registry only holds
    // in-flight runs), and a fresh process has no in-memory
    // workflowPaths — but the queue entry (queue.json, on disk)
    // records the workflow path, so a `result` in a new process can
    // still restore the extraction from cache.
    const wp =
      this.workflowPaths.get(runId) ??
      this.registry.get(runId)?.workflowPath ??
      this.latestQueueEntry(this.readQueue(), runId)?.workflowPath;
    if (!wp) {
      throw new Error(
        `cannot resume ${runId}: no workflow path recorded, so the extraction cannot be restored from cache`,
      );
    }
    this.prepareRun(wp, runId);
  }

  prepareRun(workflowPath: string, runId: string): { extraction: Extraction } {
    this.ensureCompiler();
    this.workflowPaths.set(runId, path.resolve(workflowPath));
    const gateRunsBefore = this.gateRuns;
    const extraction = extractWorkflow(workflowPath, this.cacheDir, {
      onFirstRun: (program) => {
        this.gateRuns++;
        // Layering first, then tsc: a forbidden import need not
        // type-check to be a violation (runGateWithLayering).
        runGateWithLayering(program, workflowPath);
      },
      // M2 checker (BRA-29): the gate's AgentTS-specific half. It
      // runs on the same program, after extraction, before the cache
      // write — and it IS the gate's type-check for the rules tsc
      // cannot express (class/empty contracts, schema-level wiring,
      // layering). Throws CheckerError with structured diagnostics.
      onExtracted: (entry, program) => {
        this.checkerRuns++;
        runChecker(program, workflowPath, entry);
      },
    });
    this.extractions.set(runId, extraction);
    // Footprint (bra143 kill-class): a gate/extraction cache miss
    // builds one or more full TypeScript programs (gate program +
    // per-file schema generators). The programs are dead once the
    // extraction returns — the cached entry is plain JSON — but the
    // heap they grew is retained while this process blocks in
    // spawnSync driving nested worker/CLI processes, so nested
    // hosts stack retained gate heaps (~1.65GiB RSS measured for
    // one leg-A child; tree peak 2.35GiB) and the OOM killer picks
    // the largest. A synchronous full GC after a cache-miss gate
    // releases the dead programs before the drive spawns anything.
    // Cache hits never built a program, so they never pay for GC.
    if (this.gateRuns !== gateRunsBefore) {
      try {
        (globalThis as any).Bun?.gc?.(true);
      } catch {
        // GC is a footprint hint only; never fail a prepared run.
      }
    }
    return { extraction };
  }

  /** Validate a workflow's input against its entry contract (the
   * workflow boundary is a trap boundary too: JSON-clean first, then
   * schema — the same order as the trap boundary) and store the
   * validated input for the driver. A workflow whose entry takes no
   * parameter refuses an input; one that takes a parameter refuses
   * to start without one. */
  private validateAndStoreInput(runId: string, input: unknown): void {
    const extraction = this.extractions.get(runId);
    if (!extraction) throw new Error(`no extraction for ${runId} — call prepareRun first`);
    const entry = extraction.entry;
    if (!entry.inputType) {
      if (input !== undefined) {
        throw new HostRefusalError(
          `workflow ${entry.name} takes no input but an input was provided — remove --input-file`,
        );
      }
      this.inputs.delete(runId);
      return;
    }
    if (input === undefined) {
      throw new HostRefusalError(
        `workflow ${entry.name} requires an input (${entry.inputType}) — pass --input-file <json>`,
      );
    }
    let clean: unknown;
    try {
      clean = toJsonValue(input, "input");
    } catch (e) {
      if (e instanceof JsonBoundaryError) {
        throw new HostRefusalError(`input is not JSON-clean: ${e.message}`);
      }
      throw e;
    }
    const issues = this.validator.validate(clean, entry.inputSchema);
    if (issues.length) {
      throw new HostRefusalError(
        `input does not match ${entry.inputType}: ${issues.map((i) => `${i.path}: ${i.message}`).join("; ")}`,
      );
    }
    this.inputs.set(runId, clean);
  }

  /** Generate the host driver for a run: global code that arms the
   * entry guard (__agentts_begin) and calls the exported entry
   * function with the validated input JSON. The entry function MUST
   * stay a plain sync function called from global code (module
   * frames cannot suspend; the core evals a global script) — the
   * driver is that global code, not author code. Written to
   * runs/<runId>.driver.ts; the caller bundles it. For a 0-arg
   * entry the driver calls it with no arguments. */
  driverFor(runId: string): string {
    const wp = this.workflowPaths.get(runId);
    const extraction = this.extractions.get(runId);
    if (!wp || !extraction) {
      throw new Error(`no prepared run ${runId} — call prepareRun first`);
    }
    const hasInput = extraction.entry.inputType !== null;
    const inputJson = hasInput ? JSON.stringify(this.inputs.get(runId)) : "";
    const driverPath = path.join(this.stateDir, "runs", `${prefixFor(runId)}.driver.ts`);
    fs.mkdirSync(path.dirname(driverPath), { recursive: true });
    const driver =
      `// Host-generated driver for ${runId} (not author code): arm the\n` +
      `// entry guard, then call the workflow's exported entry function\n` +
      `// from global code with the validated input JSON.\n` +
      `import entry from ${JSON.stringify(wp)};\n` +
      `declare function __agentts_begin(): void;\n` +
      `__agentts_begin();\n` +
      (hasInput ? `entry(${inputJson});\n` : `entry();\n`);
    fs.writeFileSync(driverPath, driver);
    return driverPath;
  }

  /** Submit a workflow + input: gate + extract + validate the input,
   * then enqueue. Returns the runId immediately; the run proceeds
   * when `queue run` drives it (or `run --wait` drives it inline).
   * This is the ONLY way to start a run — there is no in-process
   * drive mode. */
  submit(
    workflowPath: string,
    opts: {
      runId?: string;
      input?: unknown;
      adapter?: string;
      taskId?: string;
      priority?: number;
      /** Launching session (BRA-211): recorded on the queue entry
       * and, at start, on the run entry. Absent = legacy, no
       * launcher recorded. */
      launchedBy?: string;
      /** Owning session (BRA-211, addendum): the session that
       * executes and drives the run. Recorded as given, never
       * validated. Absent = no owner (legacy behavior). */
      owner?: string;
      /** Keep this run past GC (BRA-178): recorded on the queue
       * entry at submit via `agentts run --keep`. Absent/false =
       * not kept (the default). */
      keep?: boolean;
      /** Caller-supplied expected tokens for this run (BRA-169):
       * overrides the ledger median in the dispatch budget check.
       * Absent = the check reads the ledger. A CLI flag for this
       * is a follow-up, not v0. */
      tokensEst?: number;
      /** The caller can cut this run into budget-sized pieces
       * (BRA-169): an over-budget run then splits instead of
       * holding. Absent/false = not splittable. */
      splittable?: boolean;
      /** Per-run cost cap (backlog slice 4): --max-tokens /
       * --max-wall-ms. Absent = uncapped. Validated in enqueue. */
      costBudget?: RunCostBudget;
      /** Workflow-from-chat provenance (slice 7): set only by
       * Host.fromChat, recorded on the queue entry. */
      chatWorkflow?: { hash: string; title: string; gated: boolean };
      /** Concurrency group (slice 8): --concurrency-group G.
       * Absent = no group. Validated before freeze/enqueue. */
      concurrencyGroup?: string;
      /** Cancel-in-progress (slice 8): this submit cancels older
       * live runs in the group. Needs concurrencyGroup. */
      cancelInProgress?: boolean;
      /** Idempotency key (slice 9): --idempotency-key K. A
       * duplicate submit with the same key + same request
       * returns the existing run (idempotentDuplicate true)
       * instead of enqueueing a second one; same key +
       * different request is refused named. Absent = every
       * submit is a new run. Validated before freeze/enqueue. */
      idempotencyKey?: string;
      /** Automation provenance (slice 11): set only by
       * fireAutomations, recorded on the queue entry. */
      automation?: AutomationProvenance;
      /** Asset provenance (slice 12): set only by the asset
       * check/backfill paths, recorded on the queue entry. */
      asset?: AssetProvenance;
      /** Detached-child provenance (slice 13): set only by the
       * detached run() trap path, recorded on the queue entry. */
      child?: ChildProvenance;
      /** Schedule provenance (slice 14): set only by the
       * schedule check path, recorded on the queue entry. */
      schedule?: ScheduleProvenance;
      /** Search attributes (slice 19): --search-attr
       * key=value / key:=<json>. Absent = none. Validated
       * before freeze/enqueue. */
      searchAttributes?: SearchAttributes;
      /** Continue-as-new provenance (slice 19): set only by
       * the continueAsNew trap path, recorded on the
       * successor's queue entry. */
      continuedFrom?: ContinuedFromProvenance;
      /** Carried run state (next-slices 2026-12-23 slice
       * 5): set only by the continueAsNew trap path. */
      carriedRunState?: RunState;
      /** Namespace (slice 20): must equal the Host's
       * namespace when given — there is no cross-namespace
       * submit. Absent = the Host's namespace. */
      namespace?: string;
      /** Concurrency pool (next-slices slice 1): --pool NAME.
       * Absent = join the workflow-type-bound pool if one
       * exists, else unpooled. Validated before freeze. */
      pool?: string;
      /** Webhook provenance (next-slices slice 2): set only
       * by deliverWebhook, recorded on the queue entry. */
      webhook?: WebhookProvenance;
      /** Deadline (next-slices slice 3): --deadline /
       * --deadline-in. Validated before freeze. */
      deadline?: RunDeadline;
      /** Durability mode (next-slices 2026-12-23 slice 6):
       * --durability sync|async. Absent = sync default.
       * Validated before freeze. */
      durability?: DurabilityMode;
      /** Workflow-ref provenance (next-slices 2026-12-23
       * slice 7): set only by submitWorkflowRef / the ref:
       * child paths, recorded on the queue entry. The
       * declared input schema is checked here, before
       * freeze/enqueue; the declared output schema is
       * checked at settle. */
      workflowRef?: WorkflowRefProvenance;
      /** Shared registry dir (slice 7): recorded on the
       * queue entry so ref: children resolve against it in
       * whatever process drives the run. */
      workflowRegistryDir?: string;
    } = {},
  ): { runId: string; supersededRunIds: string[]; idempotentDuplicate: boolean; status: string; namespace: string; pool: string | null; durability: DurabilityMode } {
    // Slice 8: validate the group before freezing anything — a
    // refused group writes no files and cancels nothing.
    validateConcurrencyGroup(opts.concurrencyGroup, opts.cancelInProgress);
    // Slice 20: same for a cross-namespace submit — refused
    // before freezing anything.
    if (opts.namespace !== undefined && validateNamespaceName(opts.namespace) !== this.namespace) {
      throw new NamespaceRefusal(
        `namespace refused: this host operates in namespace ${JSON.stringify(this.namespace)} and cannot submit into ${JSON.stringify(opts.namespace)} — nothing submitted`,
      );
    }
    // Slice 9: same for the idempotency key.
    validateIdempotencyKey(opts.idempotencyKey);
    // Slice 6: same for the durability mode.
    validateDurabilityMode(opts.durability);
    // Slice 7: same for workflow-ref provenance — a garbage
    // ref/schema refuses named before freezing anything,
    // and the DECLARED input schema is checked against the
    // input here: a mismatch enqueues nothing.
    const workflowRef = validateWorkflowRefProvenance(opts.workflowRef);
    if (workflowRef?.inputSchema != null) {
      let cleanInput: unknown;
      try {
        cleanInput = opts.input === undefined ? undefined : toJsonValue(opts.input, "input");
      } catch (e) {
        if (e instanceof JsonBoundaryError) {
          throw new HostRefusalError(`input is not JSON-clean: ${e.message}`);
        }
        throw e;
      }
      const issues = this.validator.validate(cleanInput, workflowRef.inputSchema);
      if (issues.length) {
        throw new WorkflowRefRefusal(
          `workflow ref ${workflowRef.ref} refused: input does not match the declared input schema for ${workflowRef.ref}: ${formatSchemaIssues(issues)} — nothing enqueued`,
        );
      }
    }
    const workflowRegistryDirRecorded =
      opts.workflowRegistryDir !== undefined
        ? workflowRegistryDir(this.stateDir, opts.workflowRegistryDir)
        : undefined;
    // Pools: a garbage pool name refuses before freezing;
    // existence/binding resolve in enqueue under the lock.
    if (opts.pool !== undefined) validatePoolName(opts.pool);
    // Deadlines: re-validate the normalized spec before
    // freezing (a garbage deadline must never ride along).
    if (opts.deadline !== undefined) {
      validateRunDeadline({ at: opts.deadline.at, warnBeforeMs: opts.deadline.warnBeforeMs });
    }
    // Slice 19: same for search attributes — refused named
    // before freezing anything.
    try {
      validateSearchAttributes(opts.searchAttributes, "submit");
    } catch (e) {
      if (e instanceof SearchAttributeRefusal) throw new HostRefusalError(e.message);
      throw e;
    }
    const runId = opts.runId ?? `run-${path.basename(workflowPath, ".ts")}-${Date.now()}`;
    // BRA-71 G9: freeze the workflow closure FIRST, then prepare
    // (extract + gate) and drive from the frozen copy — the run
    // executes and validates against the submitted source even if
    // the author edits the file afterwards. The queue entry keeps
    // the live path for display; frozenPath is the execution path.
    const frozen = this.freezeWorkflow(workflowPath);
    this.frozenCopies.set(runId, frozen);
    this.prepareRun(frozen.entryPath, runId);
    this.validateAndStoreInput(runId, opts.input);
    // BRA-89: pin the trap code AFTER extraction (the pin needs the
    // extracted job specs) and BEFORE enqueue — the queue entry
    // carries the pin, so a fresh process resuming the run finds
    // it without the submitting process.
    const trapPin = this.computeTrapPin(runId, this.adapter);
    this.trapPins.set(runId, trapPin);
    const enqueued = this.enqueue(workflowPath, runId, {
      adapter: opts.adapter,
      taskId: opts.taskId,
      priority: opts.priority,
      launchedBy: opts.launchedBy,
      owner: opts.owner,
      keep: opts.keep,
      tokensEst: opts.tokensEst,
      splittable: opts.splittable,
      costBudget: opts.costBudget,
      chatWorkflow: opts.chatWorkflow,
      concurrencyGroup: opts.concurrencyGroup,
      cancelInProgress: opts.cancelInProgress,
      idempotencyKey: opts.idempotencyKey,
      automation: opts.automation,
      asset: opts.asset,
      child: opts.child,
      schedule: opts.schedule,
      searchAttributes: opts.searchAttributes,
      continuedFrom: opts.continuedFrom,
      carriedRunState: opts.carriedRunState,
      pool: opts.pool,
      webhook: opts.webhook,
      deadline: opts.deadline,
      durability: opts.durability,
      workflowRef,
      workflowRegistryDir: workflowRegistryDirRecorded,
      // Slice 9: an auto-generated runId must not conflict with
      // the existing keyed run — only an explicitly requested
      // runId that differs from it is a conflict (see enqueue).
      runIdWasExplicit: opts.runId !== undefined,
      input: this.inputs.get(runId),
      frozenHash: frozen.hash,
      frozenPath: frozen.entryPath,
      engineVersion: this.engineVersion(),
      trapPin,
    });
    // Slice 9: an idempotent duplicate enqueued nothing — no
    // run-submitted notification (there is no new work to wake
    // for; the original submit already woke the driver), no
    // superseded list re-reported (those cancels happened at
    // the original submit), and the runId returned is the
    // EXISTING run's, which may differ from the auto-generated
    // one this call froze under — drop that call's in-process
    // freeze/pin records so they cannot shadow a later submit.
    if (enqueued.idempotentDuplicate) {
      if (enqueued.runId !== runId) {
        this.frozenCopies.delete(runId);
        this.trapPins.delete(runId);
        this.inputs.delete(runId);
      }
      return {
        runId: enqueued.runId,
        supersededRunIds: [],
        idempotentDuplicate: true,
        status: enqueued.status,
        namespace: this.namespace,
        pool: enqueued.pool ?? null,
        durability: enqueued.durability ?? "sync",
      };
    }
    // A submitted run is pending work — wake the tick agent so it
    // drives the queue instead of waiting out its tick timeout.
    this.notifyEvent("run-submitted", { runId, detail: { workflowPath: path.resolve(workflowPath) } });
    return {
      runId,
      supersededRunIds: enqueued.supersededRunIds ?? [],
      idempotentDuplicate: false,
      status: enqueued.status,
      namespace: this.namespace,
      pool: enqueued.pool ?? null,
      durability: enqueued.durability ?? "sync",
    };
  }

  /** The run's result file (<run>.result.json in slices/, written
   * by the C host when a top-level run completes). */
  resultPath(runId: string): string {
    return path.join(this.workdir, `${prefixFor(runId)}.result.json`);
  }

  /** Fetch a run's result by runId: the validated output JSON once
   * it is done, or the current status otherwise. The output is
   * validated against the extracted Output schema before it is
   * returned — a result that does not match the entry's declared
   * output is a failure, not a result. */
  result(runId: string): RunResult {
    // Slice 20: another namespace's run has no result here —
    // the same pending/no-run answer an unknown runId gets.
    if (this.runNamespace(runId) !== this.namespace) {
      return { runId, status: "pending", error: `no run ${runId}` };
    }
    const queued = this.latestQueueEntry(this.readQueue(), runId);
    if (queued) {
      if (queued.status === "done") {
        return this.readResultFile(runId, "done");
      }
      if (queued.status === "failed") {
        return { runId, status: "failed", error: queued.error ?? `run ${runId} failed` };
      }
      // BRA-211: a cancelled run reports cancelled, never pending or
      // running — the queue entry is the record, even when the run
      // was cancelled mid-drive and its slice wrote more afterwards.
      if (queued.status === "cancelled") {
        return { runId, status: "cancelled", error: queued.cancelReason ?? `run ${runId} was cancelled` };
      }
      // BRA-169: a budget-held run's result is unavailable because
      // of the budget hold — the hold's detail is the why (gate
      // holds carry no error; the CLI tells them apart by it).
      // Backlog slice 4: a cost-parked run's result is unavailable
      // because the cap refused the next dispatch — the park
      // detail (cap + usage) is the why, like budgetHold below.
      if (queued.status === "held" && queued.costPark) {
        return { runId, status: "held", error: queued.costPark.detail };
      }
      if (queued.status === "held" && queued.heartbeatPark) {
        return { runId, status: "held", error: queued.heartbeatPark.detail };
      }
      if (queued.status === "held" && queued.budgetHold) {
        return { runId, status: "held", error: queued.budgetHold.detail };
      }
      return { runId, status: queued.status === "held" ? "held" : queued.status === "running" ? "running" : "pending" };
    }
    // Not a queued run (stepwise/cancel tests): derive from the run
    // entry + finished map + journal.
    const finishedRc = this.finished.get(runId);
    if (finishedRc === 0) return this.readResultFile(runId, "done");
    // BRA-131: prefer the journal's real error (childFailureMessage
    // already does this for child runs) over the bare exit code.
    if (finishedRc !== undefined)
      return { runId, status: "failed", error: this.childFailureMessage(runId, `run ${runId} exited ${finishedRc}`) };
    const entry = this.registry.get(runId);
    if (entry) {
      if (entry.rc === 2 && this.isGateSuspended(runId)) return { runId, status: "held" };
      // BRA-131: a registry entry with a terminal rc is a settled
      // run, not a running one — cancelRun (and the crash path) leave
      // the entry in place with rc 1, and a fresh process over the
      // same stateDir loads it with an empty finished map. Derive
      // from the entry's rc, with the journal's error for a failure.
      if (entry.rc === 0) return this.readResultFile(runId, "done");
      if (entry.rc === 1)
        return { runId, status: "failed", error: this.childFailureMessage(runId, `run ${runId} exited 1`) };
      return { runId, status: "running" };
    }
    const events = this.journal(runId);
    if (!events.length) return { runId, status: "pending", error: `no run ${runId}` };
    const done = events.some((e) => e.event === "lifecycle" && e.lifecycle === "completed");
    if (done) return this.readResultFile(runId, "done");
    // BRA-131: same journal fallback as childOutcome — a run that
    // failed on its first slice has no registry entry (the slice
    // path deletes it) and an empty finished map in a fresh process,
    // but its journal carries the lifecycle "failed" event.
    const failed = [...events].reverse().find((e) => e.event === "lifecycle" && e.lifecycle === "failed");
    if (failed)
      return { runId, status: "failed", error: this.childFailureMessage(runId, `run ${runId} failed`) };
    return { runId, status: "running" };
  }

  private readResultFile(runId: string, status: "done"): RunResult {
    const p = this.resultPath(runId);
    if (!fs.existsSync(p)) {
      return { runId, status, error: `run ${runId} completed but the result file is missing (${p}) — the C host did not write it` };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(p, "utf8"));
    } catch (e) {
      return { runId, status, error: `run ${runId} result file is not valid JSON: ${e instanceof Error ? e.message : String(e)}` };
    }
    this.ensureExtraction(runId);
    const extraction = this.extractions.get(runId)!;
    const issues = this.validator.validate(parsed, extraction.entry.outputSchema);
    if (issues.length) {
      return {
        runId,
        status,
        error: `result does not match ${extraction.entry.outputType}: ${issues.map((i) => `${i.path}: ${i.message}`).join("; ")}`,
      };
    }
    // Slice 7: a declared output schema guards the result
    // read too (a run settled before the settle check, or a
    // synchronous ref child's result) — never hand back an
    // out-of-contract value as a clean result.
    const refProv = this.latestQueueEntry(this.readQueue(), runId)?.workflowRef;
    if (refProv?.outputSchema != null) {
      const refIssues = this.validator.validate(parsed, refProv.outputSchema);
      if (refIssues.length) {
        return {
          runId,
          status,
          error: `workflow ref ${refProv.ref} output mismatch: result does not match the declared output schema for ${refProv.ref}: ${formatSchemaIssues(refIssues)}`,
        };
      }
    }
    return { runId, status, output: parsed };
  }

  // ------------------------------------------------------- delivery outbox (BRA-65)
  /** The delivery outbox: <stateDir>/deliveries/<runId>.json + the
   * append-only deliveries.log. The tick agent writes a record here
   * when a run reaches a terminal state; the coordinator reads the
   * outbox. This is the delivery path — results used to sit in a
   * file until someone ran `result <runId>`. */
  deliveriesDir(): string {
    return path.join(this.stateDir, "deliveries");
  }
  private deliveryPath(runId: string): string {
    return path.join(this.deliveriesDir(), `${prefixFor(runId)}.json`);
  }
  /** Every delivery record, oldest first (best-effort parse: a
   * corrupt record is skipped, never fatal). */
  listDeliveries(): DeliveryRecord[] {
    const dir = this.deliveriesDir();
    if (!fs.existsSync(dir)) return [];
    const out: DeliveryRecord[] = [];
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith(".json")) continue;
      try {
        const rec = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as DeliveryRecord;
        if (rec && typeof rec.runId === "string" && this.inNamespace(rec)) out.push(rec);
      } catch {
        /* a corrupt delivery record is skipped, never fatal */
      }
    }
    return out.sort((a, b) => (a.deliveredAt < b.deliveredAt ? -1 : 1));
  }
  deliveryFor(runId: string): DeliveryRecord | null {
    const p = this.deliveryPath(runId);
    if (!fs.existsSync(p)) return null;
    try {
      const rec = JSON.parse(fs.readFileSync(p, "utf8")) as DeliveryRecord;
      // Slice 20: another namespace's delivery is invisible.
      return this.inNamespace(rec) ? rec : null;
    } catch {
      return null;
    }
  }
  /**
   * Record a run's delivery: fetch its (validated) result and write
   * the outbox record, atomically, plus one line in deliveries.log.
   * A done run delivers its output; a failed run delivers its error
   * with needsAttention: true (that IS the escalation for a terminal
   * failure). A run that is not terminal yet is a loud error — there
   * is nothing to deliver. Idempotent: re-delivering the same run
   * overwrites the same record (same runId, same output).
   */
  recordDelivery(runId: string, deliveredBy = "tick-agent"): DeliveryRecord {
    const res = this.result(runId);
    const workflowPath =
      this.latestQueueEntry(this.readQueue(), runId)?.workflowPath ??
      this.registry.get(runId)?.workflowPath ??
      "";
    let record: DeliveryRecord;
    if (res.status === "done") {
      record = {
        runId,
        ...(this.namespace !== DEFAULT_NAMESPACE ? { namespace: this.namespace } : {}),
        workflowPath,
        status: "done",
        output: res.output,
        needsAttention: false,
        deliveredAt: new Date().toISOString(),
        deliveredBy,
      };
    } else if (res.status === "failed") {
      record = {
        runId,
        ...(this.namespace !== DEFAULT_NAMESPACE ? { namespace: this.namespace } : {}),
        workflowPath,
        status: "failed",
        error: res.error ?? `run ${runId} failed`,
        needsAttention: true,
        deliveredAt: new Date().toISOString(),
        deliveredBy,
      };
    } else {
      throw new Error(`run ${runId} is ${res.status} — nothing to deliver yet`);
    }
    const dir = this.deliveriesDir();
    fs.mkdirSync(dir, { recursive: true });
    const p = this.deliveryPath(runId);
    const tmp = p + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2));
    fs.renameSync(tmp, p);
    fs.appendFileSync(path.join(dir, "deliveries.log"), JSON.stringify(record) + "\n");
    return record;
  }

  // ------------------------------------------------------- escalations (BRA-65)
  escalationsDir(): string {
    return path.join(this.stateDir, "escalations");
  }
  listEscalations(): EscalationRecord[] {
    const dir = this.escalationsDir();
    if (!fs.existsSync(dir)) return [];
    const out: EscalationRecord[] = [];
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith(".json")) continue;
      try {
        const rec = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as EscalationRecord;
        if (rec && typeof rec.kind === "string" && typeof rec.reason === "string" && this.inNamespace(rec)) out.push(rec);
      } catch {
        /* a corrupt escalation is skipped, never fatal */
      }
    }
    return out.sort((a, b) => (a.at < b.at ? -1 : 1));
  }
  /**
   * Write an escalation record (something stuck that needs the
   * coordinator's judgment). The tick agent is the writer; the
   * watchdog surfaces these. Returns the path written.
   */
  writeEscalation(
    rec: Omit<EscalationRecord, "at" | "escalatedBy">,
    escalatedBy = "tick-agent",
  ): string {
    if (!rec.kind || typeof rec.reason !== "string" || !rec.reason) {
      throw new Error("escalation requires a kind and a non-empty reason");
    }
    // Slice 20: an escalation naming a run must name one in
    // this namespace — another project's run cannot be
    // escalated (or confirmed) from here.
    if (rec.runId !== undefined) {
      this.assertRunVisible(rec.runId, () => new Error(`no run ${rec.runId} in ${this.stateDir}`));
    }
    const { namespace: _callerNamespace, ...recRest } = rec;
    const record: EscalationRecord = {
      ...recRest,
      ...(this.namespace !== DEFAULT_NAMESPACE ? { namespace: this.namespace } : {}),
      at: new Date().toISOString(),
      escalatedBy,
    };
    const dir = this.escalationsDir();
    fs.mkdirSync(dir, { recursive: true });
    const name = `${rec.kind}-${rec.runId ? prefixFor(rec.runId) : "anon"}-${Date.now()}.json`;
    const p = path.join(dir, name);
    const tmp = p + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2));
    fs.renameSync(tmp, p);
    fs.appendFileSync(path.join(dir, "escalations.log"), JSON.stringify(record) + "\n");
    return p;
  }

  /** Cache key for a built driver bundle (BRA-94). A bundle is a
   * deterministic function of the frozen workflow closure + the
   * input baked into the driver + the engine + the bundler + the
   * driver template (BRA-93 item 9), so the key is the sha256 of
   * exactly those parts:
   *   - frozenHash: from the driver's import specifier — the driver
   *     imports the frozen entry path (stateDir/frozen/<hash>/...),
   *     so the hash IS the closure content (BRA-71 content
   *     addressing). A changed workflow gets a different hash and
   *     misses; a stale bundle after a workflow change is
   *     impossible.
   *   - input: the JSON text of the entry(...) call in the driver.
   *     The driver bakes the validated input in, so the same
   *     closure with a different input is a different bundle and
   *     must miss — a frozenHash-only key would silently run the
   *     first input. A 0-arg entry bakes entry() — the input part
   *     is empty. The entry call is a single line (JSON.stringify
   *     escapes newlines), so a line-anchored greedy match takes
   *     the whole JSON text even when it contains ");" in a string.
   *   - engineVersion (dquickts pin + durablets.c hash), Bun.version
   *     (the bundler), DRIVER_TEMPLATE_VERSION.
   * Returns null for a driver that is not a host-generated frozen
   * driver (a live-path driver, or a hand-written one): those are
   * never cached — a live path names no content, so caching it
   * could serve a bundle built from a file edited since. The safe
   * fallback is to build every time, as before. */
  private bundleCacheKey(driverPath: string): string | null {
    let text: string;
    try {
      text = fs.readFileSync(driverPath, "utf8");
    } catch {
      return null;
    }
    const importM = text.match(/^import entry from "([^"]+)";$/m);
    const hashM = importM?.[1].match(/\/frozen\/([0-9a-f]{64})\//);
    if (!hashM) return null;
    const entryM = text.match(/^entry\((.*)\);$/m);
    if (!entryM) return null;
    const h = crypto.createHash("sha256");
    h.update("bra94-v1\0");
    h.update(hashM[1]);
    h.update("\0");
    h.update(entryM[1]);
    h.update("\0");
    // BRA-132: the bundle cache key KEEPS the full engine version,
    // deliberately — it is not narrowed to the format identity.
    // The key's job is "same key = same engine, exactly", and a
    // rebuild costs ~5 ms once per engine change; strictness costs
    // nothing and keeps the invariant trivially auditable. (A
    // format-only identity here would also be correct — the bundle
    // is built from the frozen closure + driver template, neither
    // of which depends on durablets.c logic — but the saving is
    // one ~5 ms rebuild per logic-only engine change, and the
    // strict key is the safer invariant to reason about.)
    h.update(this.engineVersion());
    h.update("\0");
    h.update(Bun.version);
    h.update("\0");
    h.update(String(DRIVER_TEMPLATE_VERSION));
    return h.digest("hex");
  }

  /** Disk cache for built driver bundles (BRA-94):
   * stateDir/bundles/<key>/ holds bundle.js + bundle.js.map.
   * Content-addressed (the key is the bundle's inputs), so there
   * is no invalidation: a changed input or closure changes the key
   * and misses. Entries are never deleted by the cache itself —
   * one small bundle per distinct (closure, input) — and a crash
   * mid-publish cannot leave a partial entry (publish is an atomic
   * directory rename). The cache is on disk, not in memory, on
   * purpose: CLI invocations are separate processes (submit, then
   * queue run), so an in-memory cache would never hit across the
   * production path. */
  private bundleCacheDir(key: string): string {
    return path.join(this.stateDir, "bundles", key);
  }

  /** Look up a cached bundle: the bundle file must be present, else
   * null (a missing entry is a miss, rebuilt, never served). The
   * source map is optional in the record, like pinBundle — a build
   * without one still pins the bundle — so lookup does not require
   * it; when present it is published atomically with the bundle. */
  private lookupBundleCache(key: string): string | null {
    const bundlePath = path.join(this.bundleCacheDir(key), "bundle.js");
    if (fs.existsSync(bundlePath)) return bundlePath;
    return null;
  }

  /** Publish a freshly built bundle + its source map into the cache
   * (BRA-94): copy both into a unique tmp dir and rename it into
   * place, so a crash never leaves a partial entry. If another
   * process published the same key first, discard the tmp copy and
   * use the winner — the content is identical (same key means same
   * inputs). A rename that loses the race the same way falls back
   * to the winner too. Returns the cached bundle path. */
  private publishBundleCache(key: string, bundlePath: string): string {
    const dest = this.bundleCacheDir(key);
    const hit = this.lookupBundleCache(key);
    if (hit) return hit;
    const tmp = path.join(this.stateDir, "bundles", `.tmp-${key.slice(0, 12)}-${process.pid}`);
    fs.mkdirSync(tmp, { recursive: true });
    fs.copyFileSync(bundlePath, path.join(tmp, "bundle.js"));
    const mapSrc = `${bundlePath}.map`;
    if (fs.existsSync(mapSrc)) fs.copyFileSync(mapSrc, path.join(tmp, "bundle.js.map"));
    try {
      fs.renameSync(tmp, dest);
    } catch {
      // Lost a publish race: another process renamed first. Use the
      // winner when it is complete; otherwise the failure is real.
      fs.rmSync(tmp, { recursive: true, force: true });
      const winner = this.lookupBundleCache(key);
      if (winner) return winner;
      throw new Error(`failed to publish bundle cache entry ${key}`);
    }
    return path.join(dest, "bundle.js");
  }

  /** Bundle a driver + the workflow + the agentts module into one
   * self-contained script with Bun.build; the C host never resolves
   * imports. Refuses loudly when the bundle still contains export
   * or import syntax after the build — a bundle the C host would
   * eval as a module (which cannot suspend) is a broken run, not a
   * run to ship. */
  async bundle(entryPath: string, outName: string): Promise<string> {
    // BRA-94: a bundle is a deterministic function of its inputs,
    // so a second run of the same frozen workflow + input reuses
    // the cached build instead of paying Bun.build again. The
    // cache returns the cached bundle path; a driver with no key
    // (live path or hand-written) builds every time, as before.
    const key = this.bundleCacheKey(entryPath);
    if (key) {
      const hit = this.lookupBundleCache(key);
      if (hit) return hit;
    }
    const outPath = path.join(this.workdir, outName);
    const result = await Bun.build({
      entrypoints: [entryPath],
      outdir: this.workdir,
      target: "bun",
      naming: outName,
      // BRA-73: emit the source map — trap sites are bundle
      // coordinates, and the map (which embeds the sources) is what
      // translates them back to the workflow source. The map is
      // pinned with the run next to the bundle (see pinBundle).
      sourcemap: "external",
    });
    if (!result.success) {
      for (const log of result.logs) console.log(String(log));
      throw new Error("Bun.build failed");
    }
    if (!fs.existsSync(outPath)) throw new Error("no bundle output");
    const text = fs.readFileSync(outPath, "utf8");
    if (bundleHasModuleSyntax(text, outPath)) {
      throw new Error(
        `bundle ${outPath} still contains export/import syntax after Bun.build — refusing to run a bundle the C host would eval as a module`,
      );
    }
    // BRA-94: publish the fresh build into the cache for the next
    // run with the same key. The workdir copy stays this run's
    // execution artifact (unchanged behavior); the cached copy is
    // what later runs reuse.
    if (key) this.publishBundleCache(key, outPath);
    return outPath;
  }

  startRunFrom(entryPath: string, runId: string): number {
    const p = prefixFor(runId);
    this.clean(p);
    this.journals.delete(runId);
    // A re-run starts a fresh journal (the old file is the previous
    // run's record, not this one's). A fork-from-trap run is the
    // exception: its journal was seeded before enqueue with the
    // source's recorded answers (fork-seed + forkSeed
    // trap-dispatched events) and the seed IS the replay record —
    // deleting it would re-dispatch history. The queue entry's
    // forkedFrom is the marker; a fork re-driven after a crash
    // replays from the same seed (appended trap events from the
    // crashed attempt stay as forensics).
    const isFork = this.latestQueueEntry(this.readQueue(), runId)?.forkedFrom !== undefined;
    // Slice 6: a durability-recovery restart keeps the
    // flushed journal for the same reason a fork keeps its
    // seed — recorded trap answers replay from it.
    const keepJournal = isFork || this.keepJournalOnStart.delete(runId);
    if (!keepJournal && fs.existsSync(this.journalPath(runId))) fs.rmSync(this.journalPath(runId));
    if (!keepJournal) {
      // Buffered async lines belong to the wiped attempt —
      // dropping them keeps a later flush from resurrecting
      // the previous attempt's tail into the fresh journal.
      for (const id of [...this.journalBuffers.keys()]) {
        if (id === runId || id.startsWith(runId + "/")) this.journalBuffers.delete(id);
      }
    }
    // BRA-90: a re-run with the same runId starts a fresh chain —
    // drop any checkpoint the previous run left behind.
    this.discardCheckpoint(runId);
    const env = { AGENTTS_RUN_ID: runId };
    // BRA-90: the first slice writes a base (no manifest yet, so
    // chainEnvFor returns base with no base path). The chain env is
    // merged into the slice env only — entry.env stays the plain
    // run id, and every later slice recomputes its env fresh.
    const sliceEnv = { ...env, ...this.chainEnvFor(runId) };
    // G1 (BRA-74): a first slice has no blob yet (storeBlob only runs on suspension), so a
    // C-host crash here is retried as a fresh run — no trap was dispatched, the journal was just
    // wiped, and the re-run is idempotent. Bounded: 3 attempts, then the crash fails loudly.
    // A genuine workflow failure (lifecycle "failed" in the journal) or a completion is never
    // retried — see classifySliceCrash.
    let rc = -1;
    for (let attempt = 1; attempt <= 3; attempt++) {
      rc = this.runHost(
        ["run", entryPath, path.join(this.workdir, p + ".snap")],
        path.join(this.workdir, p + ".out"),
        path.join(this.workdir, p + ".log"),
        sliceEnv,
      );
      if (rc === 0 || rc === 2 || rc === 3) break;
      const outcome = this.classifySliceCrash(runId);
      if (outcome === "completed") {
        rc = 0;
        break;
      }
      if (outcome === "failed") {
        rc = 1;
        break;
      }
      this.journalEvent(runId, {
        event: "host-crash",
        runId,
        slice: "run",
        rc,
        ...(this.lastHostSignal ? { signal: this.lastHostSignal } : {}),
        attempt,
        reason: "C-host first slice ended with no lifecycle event — retrying the run from scratch (no trap dispatched yet)",
      });
      if (attempt === 3) {
        throw new Error(
          `C host crashed starting ${runId} 3 times — the first slice fails deterministically, not transiently; see the host-crash journal events`,
        );
      }
    }
    const entry: RunEntry = {
      runId,
      status: rc === 0 ? "done" : rc === 2 || rc === 3 ? "suspended" : "running",
      snap: path.join(this.workdir, p + ".snap"),
      out: path.join(this.workdir, p + ".out"),
      log: path.join(this.workdir, p + ".log"),
      env,
      rc,
      kind: null,
      ordinal: null,
      fork: null,
      parentForkId: null,
      branch: null,
      workflowPath: this.workflowPaths.get(runId) ?? entryPath,
      // BRA-71: pin the frozen copy + engine version with the run, so
      // a fresh process resuming it finds both without the queue.
      ...(this.frozenCopies.has(runId)
        ? { frozenHash: this.frozenCopies.get(runId)!.hash, frozenPath: this.frozenCopies.get(runId)!.entryPath }
        : {}),
      // BRA-89: pin the trap code with the run, same way — a fresh
      // process resuming it finds the pin without the queue.
      ...(this.trapPins.has(runId) ? { trapPin: this.trapPins.get(runId)! } : {}),
      engineVersion: this.engineVersion(),
    };
    this.registry.set(runId, entry);
    // BRA-211: stamp the launching session and the owner from the
    // queue entry, so a fresh process resuming this run finds them
    // on the run entry without the queue. (A terminal-first-slice
    // run deletes the entry below; its attribution lives on the
    // queue entry.)
    const launchEntry = this.latestQueueEntry(this.readQueue(), runId);
    if (launchEntry?.launchedBy) entry.launchedBy = launchEntry.launchedBy;
    if (launchEntry?.owner) entry.owner = launchEntry.owner;
    // Slice 20: stamp the namespace (queue entry's, else this
    // Host's for a stepwise startRun with no queue entry).
    const runNs = launchEntry ? namespaceOf(launchEntry) : this.namespace;
    if (runNs !== DEFAULT_NAMESPACE) entry.namespace = runNs;
    this.refresh(entry);
    if (rc === 2 || rc === 3) this.storeBlob(runId, entry.snap);
    else {
      this.registry.delete(runId);
      this.finished.set(runId, rc);
      // BRA-90: terminal on the first slice — no checkpoint to keep.
      this.discardCheckpoint(runId);
    }
    this.saveRunEntry(runId);
    return rc;
  }

  /** Start a workflow: gate + extract + validate the input, generate
   * the driver, bundle it, then spawn the C host. The run suspends
   * at its first trap/combinator (exit 2/3) or completes (exit 0).
   * Stepwise engine control for runQueue and for the cancellation
   * tests (which need a suspended run to cancel) — NOT a run path.
   * The run path is submit → runQueue → result; this never drives a
   * run to completion on its own. */
  async startRun(workflowPath: string, runId: string, input?: unknown): Promise<number> {
    // BRA-71 G9: drive from the frozen copy — prefer the one already
    // recorded for this run (submit froze it; the admit path enqueued
    // without submitting, so the queue entry carries it), else freeze
    // now (direct startRun callers, e.g. stepwise tests). A re-drive
    // after registry loss executes the submitted source, never the
    // live file.
    const frozen = this.frozenFor(runId) ?? this.freezeWorkflow(workflowPath);
    this.frozenCopies.set(runId, frozen);
    this.stampQueueEntry(runId, {
      frozenHash: frozen.hash,
      frozenPath: frozen.entryPath,
      engineVersion: this.engineVersion(),
    });
    this.prepareRun(frozen.entryPath, runId);
    // BRA-89: pin the trap code (see submit — same order: after
    // extraction, which the pin reads). Prefer the pin already
    // recorded for this run (submit pinned it; the admit path's
    // queue entry carries it) — recomputing here would pin code
    // edited between submit and first drive, which is exactly the
    // hole the pin closes. Only compute when no pin exists yet
    // (direct startRun callers, e.g. stepwise tests). this.adapter
    // is the per-entry adapter runQueue swapped in, so a
    // --workers-config override on it is pinned as submitted. The
    // stamp below persists a fresh pin on the queue entry;
    // startRunFrom persists it on the run entry.
    const existingPin = this.trapPinFor(runId);
    const trapPin = existingPin ?? this.computeTrapPin(runId, this.adapter);
    this.trapPins.set(runId, trapPin);
    if (!existingPin) this.stampQueueEntry(runId, { trapPin });
    this.validateAndStoreInput(runId, input);
    const driverPath = this.driverFor(runId);
    const bundle = await this.bundle(driverPath, `bundle-${prefixFor(runId)}.js`);
    // BRA-73: pin the bundle + its source map with the run, durably
    // under runs/ next to the driver + run entry (the workdir copy
    // is the execution artifact; this copy is the record). Trap
    // sites are bundle coordinates — without these files the
    // coordinates are uninterpretable, and the map (with embedded
    // sources) is what translates them back to the workflow source.
    this.pinBundle(runId, bundle);
    return this.startRunFrom(bundle, runId);
  }

  /**
   * BRA-73: copy a built bundle + its source map into runs/ as the
   * run's pinned record and remember the paths for the
   * lifecycle-started enrichment (see enrichRunStart). The map is
   * optional in the record (a build without one still pins the
   * bundle) but Bun.build with sourcemap "external" always emits
   * it — a missing map is a loud gap for the test, not a silent one.
   */
  private pinBundle(runId: string, bundlePath: string): { bundlePath: string; bundleMapPath: string | null } {
    const p = prefixFor(runId);
    const dest = path.join(this.stateDir, "runs", `${p}.bundle.js`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(bundlePath, dest);
    const mapSrc = `${bundlePath}.map`;
    let bundleMapPath: string | null = null;
    if (fs.existsSync(mapSrc)) {
      bundleMapPath = `${dest}.map`;
      fs.copyFileSync(mapSrc, bundleMapPath);
    }
    const pin = { bundlePath: dest, bundleMapPath };
    this.bundlePins.set(runId, pin);
    return pin;
  }

  /** Fire one in-workflow timer's wake event exactly once
   * (slice 14). The journal marker (`timer-fired`, keyed by
   * trapId) is written BEFORE the notify: a driver killed
   * after the wait but before the trap result is journaled
   * re-dispatches the trap on restart, sees the marker, and
   * does not fire a second time — the run wakes once, the
   * automation on timer-fired starts once. The notify
   * carries the trapId so two timers in one run are two
   * distinct events (automation dedup keys on it), not one
   * swallowed by the other. Returns true when this call
   * fired it. */
  private fireTimerOnce(
    runId: string,
    trapId: string,
    detail: { type: "sleep" | "cron"; ms?: number; at?: string; deadline: string },
  ): boolean {
    if (this.journal(runId).some((e) => e.event === "timer-fired" && e.trapId === trapId)) {
      return false;
    }
    this.journalEvent(runId, {
      event: "timer-fired",
      runId,
      trapId,
      type: detail.type,
      ...(detail.ms !== undefined ? { ms: detail.ms } : {}),
      ...(detail.at !== undefined ? { at: detail.at } : {}),
      deadline: detail.deadline,
    });
    this.notifyEvent("timer-fired", { runId, trapId, detail });
    return true;
  }

  /** The timer a run is suspended in (slice 14), from the
   * journal alone — cross-shift, so a fresh process after a
   * kill reports the pending wake and whether it is already
   * overdue. A sleep/cron trap with no trap-result/error
   * yet; the deadline is the recorded sleep-deadline when
   * present, else trap wallTs + ms (sleep) or the arg's
   * absolute target (cron). Latest such trap wins. */
  pendingTimer(runId: string): RunQuery["pendingTimer"] {
    const events = this.journal(runId);
    const settled = new Set<string>();
    for (const e of events) {
      if ((e.event === "trap-result" || e.event === "trap-error") && typeof e.trapId === "string") {
        settled.add(e.trapId);
      }
    }
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.event !== "trap" || (e.type !== "sleep" && e.type !== "cron")) continue;
      if (typeof e.trapId !== "string" || settled.has(e.trapId)) continue;
      let deadlineMs: number | null = null;
      if (e.type === "cron") {
        const t = typeof e.arg?.at === "string" ? Date.parse(e.arg.at) : NaN;
        if (Number.isFinite(t)) deadlineMs = t;
      } else {
        const recorded = [...events].reverse().find(
          (d) => d.event === "sleep-deadline" && d.trapId === e.trapId && typeof d.deadlineMs === "number",
        );
        if (recorded) deadlineMs = recorded.deadlineMs as number;
        else if (typeof e.arg?.ms === "number" && typeof e.wallTs === "string") {
          const wall = Date.parse(e.wallTs);
          if (Number.isFinite(wall)) deadlineMs = wall + e.arg.ms;
        }
      }
      if (deadlineMs === null) return null;
      return {
        trapId: e.trapId,
        type: e.type,
        deadline: new Date(deadlineMs).toISOString(),
        overdue: deadlineMs <= Date.now(),
      };
    }
    return null;
  }

  // ------------------------------------------------------------ dispatch
  /**
   * Resolve one trap's answer. sleep / cron / clock are HOST-owned
   * (the clock is host state, virtual or real — see clockMsFor); the
   * other four types go to the Layer 3 adapter. The adapter never
   * sees a sleep/cron/clock trap.
   */
  /** TrapContext for one adapter dispatch (slice 15): carries
   * the journal path a streaming trap's runner appends
   * trap-progress events to live, plus a synchronous progress
   * emitter for in-process adapters. The emitter validates and
   * caps exactly like the runner (line cap named truncated,
   * seq = next in the run's progress stream). */
  private trapContext(
    runId: string,
    trapId: string,
    ordinal: number,
    type: string,
    env?: Record<string, string>,
    timeouts?: TrapTimeouts | null,
  ): TrapContext {
    return {
      runId,
      namespace: this.namespace,
      // Namespace-auth: an adapter that talks to the worker
      // server presents this as a header; it never enters a
      // job body or journal (see TrapContext).
      ...(this.namespaceToken ? { namespaceToken: this.namespaceToken } : {}),
      trapId,
      ordinal,
      ...(env ? { env } : {}),
      ...(timeouts ? { timeouts } : {}),
      journalPath: this.journalPath(runId),
      progress: (stream, line, data) => {
        if (stream !== "stdout" && stream !== "stderr" && stream !== "progress") {
          throw new Error(
            `progress refused: stream ${JSON.stringify(stream)} for trap ${trapId} is not stdout|stderr|progress — nothing journaled`,
          );
        }
        const seq = readProgress(this.journalPath(runId), runId).lastSeq + 1;
        const base = {
          event: "trap-progress",
          runId,
          trapId,
          ordinal,
          type,
          seq,
          stream,
        };
        if (data !== undefined) {
          const serialized = JSON.stringify(toJsonValue(data, "progress data")) ?? "null";
          if (serialized.length <= MAX_PROGRESS_LINE_CHARS) {
            this.journalEvent(runId, { ...base, data: JSON.parse(serialized) });
            return;
          }
          this.journalEvent(runId, {
            ...base,
            line: serialized.slice(0, MAX_PROGRESS_LINE_CHARS),
            truncated: true,
            lineChars: serialized.length,
          });
          return;
        }
        const text = String(line);
        this.journalEvent(runId, {
          ...base,
          line: text.slice(0, MAX_PROGRESS_LINE_CHARS),
          ...(text.length > MAX_PROGRESS_LINE_CHARS
            ? { truncated: true, lineChars: text.length }
            : {}),
        });
      },
    };
  }

  /** Re-read a run's journal from disk into the cache (slice
   * 15): a streaming trap's runner appends trap-progress
   * events to the journal file while the driver is blocked in
   * the adapter, so the in-memory list is stale the moment the
   * adapter returns. Refresh before anything else reads the
   * journal — trap-dispatched, cost usage, repair — so the
   * progress events are part of the record in-process too,
   * not only for fresh readers. */
  private refreshJournal(runId: string): void {
    const jf = this.journalPath(runId);
    if (!fs.existsSync(jf)) return;
    this.journals.set(runId, this.parseJournalLines(jf, runId));
  }

  /** Progress summary for query (slice 15): read from the
   * journal FILE, not the cache — a streaming trap in another
   * (blocked) driver process has already appended its events
   * there, and query must see them live, cross-process. */
  progressSummary(runId: string): RunQuery["progress"] {
    const read = readProgress(this.journalPath(runId), runId);
    const dropped = read.events.reduce(
      (n, e) => n + (e.event === "trap-progress-dropped" ? e.dropped : 0),
      0,
    );
    return {
      count: read.events.filter((e) => e.event === "trap-progress").length,
      lastSeq: read.lastSeq,
      dropped,
      last: read.events.length ? read.events[read.events.length - 1] : null,
    };
  }

  /** One subscribe read (slice 15): the run's progress events
   * after `after`, straight from the journal file, plus the
   * run's terminal status when it has settled (queue status,
   * or journal lifecycle when no queue entry — the same
   * derivation queryRun uses). Unknown run refused named.
   * Drives nothing, writes nothing. */
  subscribeRead(
    runId: string,
    after = 0,
  ): { read: ProgressRead; status: string; terminal: boolean } {
    // Slice 20: another namespace's progress never streams.
    this.assertRunVisible(runId, () => new HostRefusalError(
      `subscribe refused: no run ${runId} in ${this.stateDir} — submit it first, then subscribe`,
    ));
    const queueEntry = this.latestQueueEntry(this.readQueue(), runId);
    if (!queueEntry && !this.registry.has(runId)) {
      // No queue entry and no registry record: only a journal
      // with a terminal lifecycle is a known (settled) run.
      // A journal file alone — forged, torn, or left by a
      // collected run — must refuse named, never hang the
      // subscriber waiting for a terminal that cannot come.
      this.refreshJournal(runId);
      const events = this.journal(runId);
      const settled = events.some(
        (e) =>
          (e.event === "lifecycle" &&
            (e.lifecycle === "completed" || e.lifecycle === "failed")) ||
          e.event === "run-cancelled",
      );
      if (!settled) {
        throw new HostRefusalError(
          `subscribe refused: no run ${runId} in ${this.stateDir} — submit it first, then subscribe`,
        );
      }
    }
    const read = readProgress(this.journalPath(runId), runId, after);
    let status = queueEntry?.status as string | undefined;
    if (!status || !["done", "failed", "cancelled"].includes(status)) {
      // The queue entry can lag the journal (driver killed
      // after the lifecycle event, before the queue flip) —
      // a terminal lifecycle in the journal settles it.
      // Refresh first: a subscribe loop reuses one Host while
      // another process appends to the journal file.
      this.refreshJournal(runId);
      const events = this.journal(runId);
      if (events.some((e) => e.event === "lifecycle" && e.lifecycle === "completed")) status = "done";
      else if (events.some((e) => e.event === "lifecycle" && e.lifecycle === "failed")) status = "failed";
      else if (events.some((e) => e.event === "run-cancelled")) status = "cancelled";
      else status = status ?? "running";
    }
    return { read, status, terminal: ["done", "failed", "cancelled"].includes(status) };
  }

  /** Journal one trap-timeout taxonomy event (trap-timeouts
   * slice): kind + action + bound/observed + plain detail.
   * Settled = the catchable TrapTimeout throw was delivered;
   * parked = heartbeat miss held for inbox resume. */
  private journalTrapTimeout(
    runId: string,
    trapId: string,
    type: string,
    ordinal: number,
    kind: TrapTimeoutKind,
    action: "settled" | "parked",
    boundMs: number,
    observedMs: number,
    detail: string,
  ): void {
    this.journalEvent(runId, {
      event: "trap-timeout",
      runId,
      trapId,
      type,
      ordinal,
      kind,
      action,
      boundMs,
      observedMs: Math.round(observedMs),
      detail,
    });
  }

  /** The standing heartbeat park for a run, or null: the
   * queue entry's record when present, else journal-derived
   * (a synchronous child / branch has no queue entry — its
   * latest trap-timeout parked event with no later
   * trap-timeout-resumed / trap result for that trap is the
   * park). Cross-shift: a fresh process derives the same. */
  private heartbeatParkFor(runId: string): HeartbeatPark | null {
    const entry = this.latestQueueEntry(this.readQueue(), runId);
    if (entry?.heartbeatPark && entry.status === "held") return entry.heartbeatPark;
    const pending = this.pendingHeartbeatPark.get(runId);
    if (pending) return pending;
    let park: HeartbeatPark | null = null;
    for (const e of this.journal(runId)) {
      if (e.event === "trap-timeout" && e.kind === "heartbeat" && e.action === "parked") {
        park = {
          trapId: e.trapId,
          type: e.type,
          ordinal: e.ordinal ?? 0,
          heartbeatMs: e.boundMs,
          gapMs: e.observedMs,
          lastSignalAt: typeof e.lastSignalAt === "string" ? e.lastSignalAt : null,
          parkedAt: typeof e.wallTs === "string" ? e.wallTs : new Date(0).toISOString(),
          detail: typeof e.detail === "string" ? e.detail : "heartbeat timeout — parked held",
        };
      } else if (
        park &&
        ((e.event === "trap-timeout-resumed" && e.trapId === park.trapId) ||
          ((e.event === "trap-result" || e.event === "trap-error") && e.trapId === park.trapId))
      ) {
        park = null;
      }
    }
    return park;
  }

  /** Park a run held on a heartbeat miss: journal the
   * taxonomy event, write the durable queue record when the
   * run has an entry, and arm the in-process stop. The
   * attempt's answer is discarded by the caller — the trap
   * stays suspended at its snapshot, resumable. */
  private parkHeartbeat(runId: string, park: HeartbeatPark): void {
    this.journalEvent(runId, {
      event: "trap-timeout",
      runId,
      trapId: park.trapId,
      type: park.type,
      ordinal: park.ordinal,
      kind: "heartbeat",
      action: "parked",
      boundMs: park.heartbeatMs,
      observedMs: Math.round(park.gapMs),
      lastSignalAt: park.lastSignalAt,
      detail: park.detail,
    });
    this.pendingHeartbeatPark.set(runId, park);
    this.updateQueueEntry(runId, (e) => {
      e.heartbeatPark = park;
    });
  }

  /** The agent-trap resolver context (PM 2026-12-23b). */
  private agentTrapHost(): AgentTrapHost {
    return {
      stateDir: this.stateDir,
      namespace: this.namespace,
      journal: (runId) => this.journal(runId),
      journalEvent: (runId, event) => this.journalEvent(runId, event),
      takeGateAnswer: (runId) => this.takeGateAnswer(runId),
      runChild: (parentRunId, trapId, arg) => this.resolveRunTrap(parentRunId, trapId, arg),
      dependencyRunState: (runId) => this.dependencyRunState(runId),
      nowMs: (runId) => this.nowMs(runId),
    };
  }

  private resolveAnswer(
    type: string,
    arg: any,
    runId: string,
    trapId: string,
    ordinal: number,
    site?: SiteEntry,
  ): TrapAnswer | typeof HOLD {
    // Per-trap timeouts (trap-timeouts slice): hostile bounds
    // refuse named before anything dispatches — a direct
    // trap() call bypasses the agentts.ts wrapper check, so
    // the host checks again at the choke point. The refusal
    // is a catchable throw; driveStepOnce normally catches
    // it earlier (before the trap-dispatch journal event),
    // this is the backstop for any other dispatch path.
    const timeoutCheck = validateTrapTimeouts(type, arg, trapId, runId);
    if (!timeoutCheck.ok) {
      return { throw: { name: "TrapTimeoutRefusal", message: timeoutCheck.message } };
    }
    const timeouts = timeoutCheck.timeouts;
    // Streaming trap output (slice 15): `stream` is opt-in on
    // exec/job only. A non-boolean stream, or stream: true on
    // a trap type with no output to stream, refuses named
    // before anything dispatches — never coerced, never
    // silently batch (a direct trap() call bypasses the
    // agentts.ts wrapper check, so the host checks again).
    if (arg?.stream !== undefined && typeof arg.stream !== "boolean") {
      throw new Error(
        `${type} trap ${trapId} for run ${runId} carries stream ${JSON.stringify(arg.stream) ?? String(arg.stream)} — stream must be a boolean (stream: true opts into live trap-progress events), nothing dispatched`,
      );
    }
    if (arg?.stream === true && type !== "exec" && type !== "job") {
      throw new Error(
        `${type} trap ${trapId} for run ${runId} asked stream: true — only exec and job traps stream output; nothing dispatched`,
      );
    }
    // Secrets + environments (slice 18): env-only injection
    // into an exec child is the only secret path. A job trap
    // (an agent worker), gate, decide, run, or host-owned
    // trap naming an environment or secrets refuses named —
    // a secret handed to an agent or journaled as a trap arg
    // is a leak, not an injection.
    if (type !== "exec" && (arg?.environment !== undefined || arg?.secrets !== undefined)) {
      return {
        throw: {
          name: "EnvironmentRefusal",
          message: `${type} trap ${trapId} for run ${runId} carries environment/secrets — secrets inject env-only into an exec child, never into a ${type} trap; nothing dispatched`,
        },
      };
    }
    // Continue-as-new (slice 19): once this run has
    // continued, its history is closed — any later trap
    // dispatch refuses named instead of doing work in a
    // run whose successor already started. Saga and fanout
    // markers are exempt (bookkeeping for a saga/fanout the
    // CAN returned through), and the CAN trap itself is
    // exempt by trapId (crash re-dispatch reuses the one
    // successor). Recorded answers never reach
    // resolveAnswer, so replayed pre-CAN history is
    // unaffected.
    if (type !== "saga" && type !== "fanout") {
      const continued = this.journal(runId).find(
        (e) => e.event === "continued-as-new" && e.trapId !== trapId,
      );
      if (continued) {
        return {
          throw: {
            name: "ContinueAsNewRefusal",
            message: `${type} trap ${trapId} for run ${runId} dispatched after continueAsNew already started successor ${continued.successorRunId} (generation ${continued.generation}) — this run has continued; return the continueAsNew result immediately instead of trapping again; nothing dispatched`,
          },
        };
      }
    }
    switch (type) {
      case "lifecycle": {
        // Versioning patch + continue-as-new + search
        // attributes (slice 19): host-owned like saga —
        // the adapter never sees it, so every adapter
        // (mock included) decides/journals identically.
        return this.resolveLifecycleTrap(runId, trapId, arg);
      }
      case "sleep": {
        // Durable timer (slice 14): a garbage duration refuses
        // named as a catchable throw at the call site — never
        // silently coerced to 0 (a sleep that does not sleep)
        // or waited out (a negative/huge wait). The cap is
        // the schedule horizon: past 366d is a typo, and the
        // blocking real-mode wait makes it unusable anyway.
        const ms = arg?.ms;
        if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0 || ms > 366 * 24 * 60 * 60 * 1000) {
          return {
            throw: {
              name: "TimerRefusal",
              message: `sleep trap ${trapId}: ms must be a finite number between 0 and ${366 * 24 * 60 * 60 * 1000} (366d), got ${JSON.stringify(ms) ?? String(ms)} — timer not started`,
            },
          };
        }
        if (this.clockMode === "real") {
          // Real time: actually wait, then advance the clock.
          // G3/G11 (BRA-75, BRA-74): wait only the REMAINING time. The
          // trap's suspension wallTs (journaled) is the sleep's
          // start, so a re-dispatched sleep resumes from where the
          // crashed attempt left off instead of re-waiting the full
          // duration. A first dispatch waits the full ms. A
          // deadline that passed while the driver was dead
          // wakes immediately on restart — the timer is
          // durable, the wait is not restarted.
          const target = this.sleepTargetMs(runId, trapId, ms);
          // G11 (BRA-74): record the deadline durably BEFORE the wait starts, so a restart
          // mid-sleep resumes from the recorded deadline even if the trap event's wallTs is ever
          // unavailable. Recorded once per trap (re-dispatches reuse it — see sleepTargetMs);
          // the deadline is identical either way (same trap wallTs + ms).
          if (!this.journal(runId).some((e) => e.event === "sleep-deadline" && e.trapId === trapId)) {
            this.journalEvent(runId, {
              event: "sleep-deadline",
              runId,
              trapId,
              ms,
              deadlineMs: target,
              deadline: new Date(target).toISOString(),
            });
          }
          const remaining = target - Date.now();
          if (remaining > 0) this.waitReal(remaining);
          this.advanceClockTo(target, runId, "sleep");
          // The drive was blocked on this timer and has
          // resumed — the wake event, exactly once across
          // kills (fireTimerOnce journals the marker first).
          if (ms > 0) {
            this.fireTimerOnce(runId, trapId, {
              type: "sleep",
              ms,
              deadline: new Date(target).toISOString(),
            });
          }
        } else {
          // Virtual time: the clock jumps by the duration instantly.
          // No real waiting, ever.
          this.advanceClock(ms, runId, "sleep");
        }
        return { value: { sleptMs: ms } };
      }
      case "cron": {
        // Durable one-shot wake (slice 14): a garbage target
        // refuses named as a catchable throw — never silently
        // "scheduled" for a date that does not exist. A
        // target already past (authored past, or passed
        // while the driver was dead) wakes immediately,
        // exactly once.
        const at = arg?.at;
        const t = typeof at === "string" ? Date.parse(at) : NaN;
        if (!Number.isFinite(t)) {
          return {
            throw: {
              name: "TimerRefusal",
              message: `cron trap ${trapId}: at must be an ISO instant, got ${JSON.stringify(at) ?? String(at)} — timer not started`,
            },
          };
        }
        if (this.clockMode === "real") {
          const wait = t - Date.now();
          if (wait > 0) this.waitReal(wait);
          // The run's clock is wall time in real mode.
          const fromMs = this.clockMsFor(runId);
          this.clocks.set(runId, Math.max(fromMs, t));
          this.journalEvent(runId, {
            event: "clock-advance",
            runId,
            from: new Date(fromMs).toISOString(),
            to: new Date(Math.max(fromMs, t)).toISOString(),
            reason: "cron",
          });
          this.fireTimerOnce(runId, trapId, {
            type: "cron",
            at,
            deadline: new Date(t).toISOString(),
          });
        } else {
          // Virtual time: the clock jumps to the target datetime.
          // A target already past fires immediately, clock unchanged.
          this.advanceClockTo(t, runId, "cron");
        }
        return { value: { scheduled: at } };
      }
      case "clock":
        return { value: { now: this.nowISO(runId), nowMs: this.clockMsFor(runId) } };
      case "run": {
        // BRA-105: a child run, host-owned like sleep/cron — the
        // adapter never sees a run trap. The child's result is the
        // trap result; a held child (gate) holds the parent.
        return this.resolveRunTrap(runId, trapId, arg);
      }
      case "artifact": {
        // Typed outputs by name (slice 16): host-owned like
        // sleep/run — the adapter never sees an artifact trap,
        // so every adapter (mock included) passes real values
        // through the one store. Validation is two-sided:
        // put checks the value against the producer's
        // extracted type (site.inputSchema), get checks the
        // stored value against the consumer's (site.
        // outputSchema) — a mismatch throws catchable
        // ArtifactTypeMismatch naming both types, and a
        // missing/corrupt/pruned artifact throws catchable
        // ArtifactRefusal. Nothing is written on a refusal.
        return this.resolveArtifactTrap(runId, trapId, arg, site);
      }
      case "saga": {
        // Saga compensation hooks (slice 17): host-owned
        // marker trap like artifact — the adapter never sees
        // it, so every adapter (mock included) journals the
        // same saga-* transitions. The compensation bodies
        // themselves are workflow code; their traps dispatch
        // normally. A malformed marker refuses named
        // SagaRefusal, nothing journaled as a transition.
        return this.resolveSagaTrap(runId, trapId, arg);
      }
      case "fanout": {
        // Dynamic fanout (next-slices slice 7): host-owned
        // marker trap like saga — the adapter never sees it,
        // so every adapter (mock included) journals the same
        // fanout-* transitions. The branches themselves are
        // workflow code / child runs; their traps dispatch
        // normally. A malformed marker refuses named
        // FanoutRefusal, nothing journaled as a transition.
        return this.resolveFanoutTrap(runId, trapId, arg);
      }
      case "toolCall": {
        // Agent tool-call trap (PM 2026-12-23b slice 1):
        // host-owned like fanout — the adapter never sees it,
        // the registered tool runs host-side, attempts and
        // cache hits journal (src/agent-traps.ts).
        return resolveToolCallTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "handoff": {
        // Multi-agent handoff trap (PM 2026-12-23b slice 2):
        // host-owned; the child drive is the run trap, the
        // packet/return channel journals in agent-traps.ts.
        return resolveHandoffTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "evalHarness": {
        // Eval harness trap (PM 2026-12-23b slice 3):
        // host-owned deterministic rubric scoring; below
        // threshold parks held (HOLD + eval-parked journal).
        return resolveEvalTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "pinVersions": {
        // Prompt/version pinning (PM 2026-12-23b slice 4):
        // host-owned pin + drift refusal at resume.
        return resolvePinTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "structuredOutput": {
        // Structured output trap (PM 2026-12-23b slice 5):
        // host-owned schema validation + bounded repair;
        // exhausted parks held (structured-parked journal).
        return resolveStructuredTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "compactContext": {
        // Context compaction trap (PM 2026-12-23b slice 6).
        return resolveCompactTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "retrieveContext": {
        return resolveRetrieveContextTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "sandboxExec": {
        // Agent sandbox exec (PM 2026-12-23b slice 7).
        return resolveSandboxTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "modelCall": {
        // Model-call trap (PM 2026-12-23c slice 1):
        // host-owned like toolCall — the registered provider
        // command runs host-side, attempts/usage/cache hits
        // journal (src/agent-traps.ts).
        return resolveModelCallTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "guardrail": {
        // Guardrail trap (PM 2026-12-23c slice 2):
        // host-owned policy check — block/redact named rules
        // journal hash + rule only (src/agent-traps.ts).
        return resolveGuardrailTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "groundedAnswer": {
        // Grounded-answer trap (PM 2026-12-23c slice 3):
        // host-owned citation check — uncited claims park
        // held named, override/fail via inbox
        // (src/agent-traps.ts).
        return resolveGroundedAnswerTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "approvalEscalation": {
        // Approval-escalation trap (PM 2026-12-23c slice 4):
        // host-owned timed approval — parks held, escalates
        // along the chain, expires named (src/agent-traps.ts).
        return resolveApprovalEscalationTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "traceSpan": {
        // Trace-span trap (PM 2026-12-23c slice 5): host-owned
        // durable named spans — journal-derived tree
        // (src/agent-traps.ts).
        return resolveTraceSpanTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "feedback": {
        // Feedback trap (PM 2026-12-23c slice 6): host-owned
        // human rating/comment — parks held, feedback give
        // validates + queues, feedback list queries the
        // journal (src/agent-traps.ts).
        return resolveFeedbackTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "agentPlan": {
        // Plan trap (PM 2026-12-23c slice 7): host-owned
        // durable agent plan — journal-derived step states
        // (src/agent-traps.ts).
        return resolveAgentPlanTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "retrieve": {
        // Retrieval trap (PM 2026-12-23d slice 1): host-owned
        // durable retrieval via operator-registered retriever
        // cmd per namespace (src/agent-traps.ts).
        return resolveRetrieveTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "memoryRecall": {
        // Memory-recall trap (PM 2026-12-23d slice 2): host-owned
        // namespace-scoped remember/recall, provenance journaled
        // (src/agent-traps.ts).
        return resolveMemoryRecallTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "budgetAlert": {
        // Budget-alert trap (PM 2026-12-23d slice 3): host-owned
        // warn alerts journaled, hard cap parks named until an
        // operator raise (src/agent-traps.ts).
        return resolveBudgetAlertTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "checkpoint": {
        // Checkpoint trap (PM 2026-12-23d slice 4): host-owned
        // named durable state checkpoint, restore/fork
        // (src/agent-traps.ts).
        return resolveCheckpointTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "delegate": {
        // Delegation trap (PM 2026-12-23d slice 5): host-owned
        // subtask to operator-registered agent role, timeout
        // named (src/agent-traps.ts).
        return resolveDelegateTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "observe": {
        // Observation trap (PM 2026-12-23d slice 6): host-owned
        // structured metric/event, queryable in timeline
        // (src/agent-traps.ts).
        return resolveObserveTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "retryPolicy": {
        // Retry-policy trap (PM 2026-12-23d slice 7): host-owned
        // declarative backoff/jitter budget journaled per attempt
        // (src/agent-traps.ts).
        return resolveRetryPolicyTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "circuitBreaker": {
        // Circuit-breaker trap (PM 2026-12-23e slice 1):
        // host-owned per-key closed/open/half-open breaker,
        // threshold + cooldown journaled (src/agent-traps.ts).
        return resolveCircuitBreakerTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "fallbackChain": {
        // Fallback-chain trap (PM 2026-12-23e slice 2):
        // host-owned ordered named fallbacks, each failure
        // journaled, first success wins (src/agent-traps.ts).
        return resolveFallbackChainTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "consensusVote": {
        // Consensus-vote trap (PM 2026-12-23e slice 3):
        // host-owned N named voters + quorum, votes
        // journaled, tie/no-quorum parks (src/agent-traps.ts).
        return resolveConsensusVoteTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "reflection": {
        // Reflection trap (PM 2026-12-23e slice 4):
        // host-owned bounded self-critique rounds
        // journaled, stop on accept/max-rounds named
        // (src/agent-traps.ts).
        return resolveReflectionTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "fileWatch": {
        // File-watch trap (PM 2026-12-23e slice 5):
        // host-owned bounded wait for a named file
        // change/hash, timeout named, no busy-spin
        // (src/agent-traps.ts).
        return resolveFileWatchTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "dependencyWait": {
        // Dependency-wait trap (PM 2026-12-23e slice 6):
        // host-owned bounded wait on named run/artifact
        // states, satisfied/failed/timeout named
        // (src/agent-traps.ts).
        return resolveDependencyWaitTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "lineage": {
        // Lineage trap (PM 2026-12-23e slice 7):
        // host-owned input->output provenance edges,
        // queryable, cycle refused named
        // (src/agent-traps.ts).
        return resolveLineageTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "lease": {
        // Lease trap (PM 2026-12-23f slice 1):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveLeaseTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "barrier": {
        // Barrier trap (PM 2026-12-23f slice 2):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveBarrierTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "priorityQueue": {
        // PriorityQueue trap (PM 2026-12-23f slice 3):
        // host-owned, journaled (src/agent-traps.ts).
        return resolvePriorityQueueTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "sampling": {
        // Sampling trap (PM 2026-12-23f slice 4):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveSamplingTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "diff": {
        // Diff trap (PM 2026-12-23f slice 5):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveDiffTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "assertion": {
        // Assertion trap (PM 2026-12-23f slice 6):
        // host-owned invariant, failure parks named
        // (src/agent-traps.ts).
        return resolveAssertionTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "routing": {
        // Routing trap (PM 2026-12-23f slice 7):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveRoutingTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "deduplication": {
        // Deduplication trap (PM 2026-12-23g slice 1):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveDeduplicationTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "batching": {
        // Batching trap (PM 2026-12-23g slice 2):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveBatchingTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "aggregation": {
        // Aggregation trap (PM 2026-12-23g slice 3):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveAggregationTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "ranking": {
        // Ranking trap (PM 2026-12-23g slice 4):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveRankingTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "joinPairs": {
        // Join trap (PM 2026-12-23g slice 5):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveJoinTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "windowCounter": {
        // WindowCounter trap (PM 2026-12-23g slice 6):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveWindowCounterTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "semaphore": {
        // Semaphore trap (PM 2026-12-23g slice 7):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveSemaphoreTrap(this.agentTrapHost(), runId, trapId, arg);
      }

      case "cache": {
        // Cache trap (PM 2026-12-23h slice 1):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveCacheTrap(this.agentTrapHost(), runId, trapId, arg);
      }

      case "paginate": {
        // Pagination trap (PM 2026-12-23h slice 2):
        // host-owned, journaled (src/agent-traps.ts).
        return resolvePaginationTrap(this.agentTrapHost(), runId, trapId, arg);
      }

      case "debounce": {
        // Debounce trap (PM 2026-12-23h slice 3):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveDebounceTrap(this.agentTrapHost(), runId, trapId, arg);
      }

      case "fencing": {
        // Fencing trap (PM 2026-12-23h slice 4):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveFencingTrap(this.agentTrapHost(), runId, trapId, arg);
      }

      case "outbox": {
        // Outbox trap (PM 2026-12-23h slice 5):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveOutboxTrap(this.agentTrapHost(), runId, trapId, arg);
      }

      case "featureFlag": {
        // Feature-flag trap (PM 2026-12-23h slice 6):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveFeatureFlagTrap(this.agentTrapHost(), runId, trapId, arg);
      }

      case "schemaMigration": {
        // Schema-migration trap (PM 2026-12-23h slice 7):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveSchemaMigrationTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "quota": {
        // Quota trap (PM 2026-12-23i slice 1):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveQuotaTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "snapshotDiff": {
        // Snapshot-diff trap (PM 2026-12-23i slice 2):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveSnapshotDiffTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "vectorClock": {
        // Vector-clock trap (PM 2026-12-23i slice 3):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveVectorClockTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "leaderElection": {
        // Leader-election trap (PM 2026-12-23i slice 4):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveLeaderElectionTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "merkleProof": {
        // Merkle-proof trap (PM 2026-12-23i slice 5):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveMerkleProofTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "blackboard": {
        // Blackboard trap (PM 2026-12-23i slice 6):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveBlackboardTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "driftDetection": {
        // Drift-detection trap (PM 2026-12-23i slice 7):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveDriftDetectionTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "bloomFilter": {
        // Bloom-filter trap (PM 2026-12-23j slice 1):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveBloomFilterTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "hyperLogLog": {
        // HyperLogLog trap (PM 2026-12-23j slice 2):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveHyperLogLogTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "escrow": {
        // Escrow trap (PM 2026-12-23j slice 3):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveEscrowTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "auction": {
        // Auction trap (PM 2026-12-23j slice 4):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveAuctionTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "invite": {
        // Invite trap (PM 2026-12-23j slice 5):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveInviteTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "streak": {
        // Streak trap (PM 2026-12-23j slice 6):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveStreakTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "calibration": {
        // Calibration trap (PM 2026-12-23j slice 7):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveCalibrationTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "countMinSketch": {
        // Count-min-sketch trap (PM 2026-12-23k slice 1):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveCountMinSketchTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "reservoir": {
        // Reservoir trap (PM 2026-12-23k slice 2):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveReservoirTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "gossip": {
        // Gossip trap (PM 2026-12-23k slice 3):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveGossipTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "antiEntropy": {
        // Anti-entropy trap (PM 2026-12-23k slice 4):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveAntiEntropyTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "twoPhaseCommit": {
        // Two-phase-commit trap (PM 2026-12-23k slice 5):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveTwoPhaseCommitTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "logReplication": {
        // Log-replication trap (PM 2026-12-23k slice 6):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveLogReplicationTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "crdtCounter": {
        // CRDT-counter trap (PM 2026-12-23k slice 7):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveCrdtCounterTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "bulkhead": {
        // Bulkhead trap (PM 2026-12-23l slice 1):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveBulkheadTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "tokenBucket": {
        // Token-bucket trap (PM 2026-12-23l slice 2):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveTokenBucketTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "consistentHash": {
        // Consistent-hash trap (PM 2026-12-23l slice 3):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveConsistentHashTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "quorumRead": {
        // Quorum-read trap (PM 2026-12-23l slice 4):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveQuorumReadTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "shardMap": {
        // Shard-map trap (PM 2026-12-23l slice 5):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveShardMapTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "minHash": {
        // MinHash trap (PM 2026-12-23l slice 6):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveMinHashTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "tDigest": {
        // T-digest trap (PM 2026-12-23l slice 7):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveTDigestTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "ucbBandit": {
        // UCB-bandit trap (PM 2026-12-23m slice 1):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveUcbBanditTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "beamSearch": {
        // Beam-search trap (PM 2026-12-23m slice 2):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveBeamSearchTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "unionFind": {
        // Union-find trap (PM 2026-12-23m slice 3):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveUnionFindTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "invertedIndex": {
        // Inverted-index trap (PM 2026-12-23m slice 4):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveInvertedIndexTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "watermark": {
        // Watermark trap (PM 2026-12-23m slice 5):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveWatermarkTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "mvcc": {
        // MVCC trap (PM 2026-12-23m slice 6):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveMvccTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "orSet": {
        // OR-set trap (PM 2026-12-23m slice 7):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveOrSetTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "capabilityAttenuation": {
        // Capability-attenuation trap (PM 2026-12-23n slice 1):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveCapabilityAttenuationTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "hashChainAudit": {
        // Hash-chain audit trap (PM 2026-12-23n slice 2):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveHashChainAuditTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "policyDecision": {
        // Policy-decision trap (PM 2026-12-23n slice 3):
        // host-owned, journaled (src/agent-traps.ts).
        return resolvePolicyDecisionTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "edfScheduler": {
        // EDF-scheduler trap (PM 2026-12-23n slice 4):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveEdfSchedulerTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "weightedFairQueue": {
        // Weighted-fair-queue trap (PM 2026-12-23n slice 5):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveWeightedFairQueueTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "aStarPlanner": {
        // A-star planner trap (PM 2026-12-23n slice 6):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveAStarPlannerTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "topologicalPlan": {
        // Topological-plan trap (PM 2026-12-23n slice 7):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveTopologicalPlanTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "knapsack": {
        // Knapsack trap (PM 2026-12-23o slice 1):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveKnapsackTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "stableMatching": {
        // StableMatching trap (PM 2026-12-23o slice 2):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveStableMatchingTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "ahoCorasick": {
        // AhoCorasick trap (PM 2026-12-23o slice 3):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveAhoCorasickTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "trie": {
        // Trie trap (PM 2026-12-23o slice 4):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveTrieTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "viterbi": {
        // Viterbi trap (PM 2026-12-23o slice 5):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveViterbiTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "pageRank": {
        // PageRank trap (PM 2026-12-23o slice 6):
        // host-owned, journaled (src/agent-traps.ts).
        return resolvePageRankTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "singleflight": {
        // Singleflight trap (PM 2026-12-23o slice 7):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveSingleflightTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "editDistance": {
        // Edit-distance trap (PM 2026-12-23p slice 1):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveEditDistanceTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "intervalScheduling": {
        // Interval-scheduling trap (PM 2026-12-23p slice 2):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveIntervalSchedulingTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "huffman": {
        // Huffman trap (PM 2026-12-23p slice 3):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveHuffmanTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "kruskal": {
        // Kruskal trap (PM 2026-12-23p slice 4):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveKruskalTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "kMeans": {
        // K-means trap (PM 2026-12-23p slice 5):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveKMeansTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "naiveBayes": {
        // Naive-Bayes trap (PM 2026-12-23p slice 6):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveNaiveBayesTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "kalmanFilter": {
        // Kalman-filter trap (PM 2026-12-23p slice 7):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveKalmanFilterTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "dijkstra": {
        // Dijkstra trap (PM 2026-12-23q slice 1):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveDijkstraTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "fenwickTree": {
        // Fenwick-tree trap (PM 2026-12-23q slice 2):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveFenwickTreeTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "kmp": {
        // KMP trap (PM 2026-12-23q slice 3):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveKmpTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "lcs": {
        // LCS trap (PM 2026-12-23q slice 4):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveLcsTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "convexHull": {
        // Convex-hull trap (PM 2026-12-23q slice 5):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveConvexHullTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "matrixChain": {
        // Matrix-chain trap (PM 2026-12-23q slice 6):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveMatrixChainTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "bipartiteMatching": {
        // Bipartite-matching trap (PM 2026-12-23q slice 7):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveBipartiteMatchingTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "bellmanFord": {
        // Bellman-Ford trap (PM 2026-12-23r slice 1):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveBellmanFordTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "segmentTree": {
        // Segment-tree trap (PM 2026-12-23r slice 2):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveSegmentTreeTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "rabinKarp": {
        // Rabin-Karp trap (PM 2026-12-23r slice 3):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveRabinKarpTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "suffixArray": {
        // Suffix-array trap (PM 2026-12-23r slice 4):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveSuffixArrayTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "tarjanScc": {
        // Tarjan-SCC trap (PM 2026-12-23r slice 5):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveTarjanSccTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "maxFlow": {
        // Max-flow trap (PM 2026-12-23r slice 6):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveMaxFlowTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "assignment": {
        // Assignment trap (PM 2026-12-23r slice 7):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveAssignmentTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "floydWarshall": {
        // FloydWarshall trap (PM 2026-12-23s slice 1):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveFloydWarshallTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "welford": {
        // Welford trap (PM 2026-12-23s slice 2):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveWelfordTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "linearRegression": {
        // LinearRegression trap (PM 2026-12-23s slice 3):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveLinearRegressionTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "decisionTree": {
        // DecisionTree trap (PM 2026-12-23s slice 4):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveDecisionTreeTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "minCostFlow": {
        // MinCostFlow trap (PM 2026-12-23s slice 5):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveMinCostFlowTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "longestIncreasingSubsequence": {
        // LongestIncreasingSubsequence trap (PM 2026-12-23s slice 6):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveLongestIncreasingSubsequenceTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "closestPair": {
        // ClosestPair trap (PM 2026-12-23s slice 7):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveClosestPairTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "travelingSalesman": {
        // TravelingSalesman trap (PM 2026-12-23t slice 1):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveTravelingSalesmanTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "kNearestNeighbors": {
        // KNearestNeighbors trap (PM 2026-12-23t slice 2):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveKNearestNeighborsTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "dbscan": {
        // Dbscan trap (PM 2026-12-23t slice 3):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveDbscanTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "exponentialSmoothing": {
        // ExponentialSmoothing trap (PM 2026-12-23t slice 4):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveExponentialSmoothingTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "markovChain": {
        // MarkovChain trap (PM 2026-12-23t slice 5):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveMarkovChainTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "gradientDescent": {
        // GradientDescent trap (PM 2026-12-23t slice 6):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveGradientDescentTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "graphColoring": {
        // GraphColoring trap (PM 2026-12-23t slice 7):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveGraphColoringTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "perceptron": {
        // Perceptron trap (PM 2026-12-23u slice 1):
        // host-owned, journaled (src/agent-traps.ts).
        return resolvePerceptronTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "logisticRegression": {
        // LogisticRegression trap (PM 2026-12-23u slice 2):
        // host-owned, journaled (src/agent-traps.ts).
        return resolveLogisticRegressionTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "principalComponent": {
        // PrincipalComponent trap (PM 2026-12-23u slice 3):
        // host-owned, journaled (src/agent-traps.ts).
        return resolvePrincipalComponentTrap(this.agentTrapHost(), runId, trapId, arg);
      }
      case "gate": {
        // A delivered answer (host queue) wins over the adapter: the
        // direct adapter holds every gate, so without this the run
        // could never resume after deliverGate.
        const delivered = this.takeGateAnswer(runId);
        if (delivered.found) return { value: delivered.value };
        // Slice 6: the queued answer was already consumed by
        // a driver that died before its trap-dispatched
        // record flushed (async tail loss) — the journaled
        // gate-answered / signal-delivered record for this
        // trap is the durable copy; re-deliver it rather
        // than re-asking the human.
        for (const e of [...this.journal(runId)].reverse()) {
          if (e.trapId !== trapId) continue;
          if (e.event === "gate-answered" && e.answer !== undefined) {
            return { value: e.answer };
          }
          if (e.event === "signal-delivered" && typeof e.answer === "string") {
            return { value: { answer: e.answer } };
          }
        }
        // Named signal gate: ALWAYS holds. No adapter auto-answers
        // it (--gates auto included) — only a validated
        // Host.signalRun delivery with the exact name resumes it,
        // and that delivery arrives through the host queue above.
        // A malformed name (a direct trap() call bypassing gate()'s
        // check) fails loudly instead of holding forever under a
        // name no signal verb could ever match.
        if (arg?.signal !== undefined) {
          if (typeof arg.signal !== "string" || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(arg.signal)) {
            throw new Error(
              `gate trap ${trapId} for run ${runId} carries an invalid signal name ${JSON.stringify(arg.signal)} — a signal name must match /^[A-Za-z][A-Za-z0-9_-]*$/`,
            );
          }
          return HOLD;
        }
        return this.adapter.answer(type, arg, this.trapContext(runId, trapId, ordinal, type, undefined, timeouts));
      }
      default: {
        // BRA-211 + BRA-50: resolve a targeted job trap before the
        // adapter sees it (see resolveJobTarget) — the host is the
        // only layer that knows the run's owner (and the only
        // layer that resolves a name through the registry), and
        // the resolved session rides the trap arg as
        // `targetSession` so the enqueueing adapter can stamp it
        // on the Job record.
        const jobArg = type === "job" ? this.resolveJobTarget(runId, trapId, arg) : arg;
        // Secrets + environments (slice 18): resolve the
        // child env host-side for every adapter spawn (exec
        // and job) — declared secret host variables stripped,
        // this exec's secrets injected after the protected
        // gate. A refusal/HOLD returns before the adapter
        // sees the trap; the secret value rides TrapContext
        // only, never the arg.
        const envResolution = this.resolveTrapEnv(type, arg, runId, trapId);
        if (envResolution === HOLD) return HOLD;
        if (envResolution.kind === "refuse") return envResolution.answer;
        try {
          const answer = this.adapter.answer(
            type,
            jobArg,
            this.trapContext(runId, trapId, ordinal, type, envResolution.env, timeouts),
          );
          // Mask injected values out of the answer before it
          // is journaled or resumed into the workflow (an
          // exec that prints its secret gets "***" back).
          if (answer !== HOLD && envResolution.values.length) {
            if ("value" in answer) answer.value = maskSecrets(answer.value, envResolution.values);
            if ("throw" in answer) answer.throw = maskSecrets(answer.throw, envResolution.values);
          }
          return answer;
        } finally {
          // Slice 15: a streaming trap's runner appended
          // trap-progress events to the journal file while
          // this driver was blocked — refresh the cache so
          // every later journal read in this process (cost,
          // trap-dispatched, repair, query) sees them. Runs
          // on throw/HOLD too: partial progress from a failed
          // or held trap is still the record.
          if (jobArg?.stream === true) this.refreshJournal(runId);
        }
      }
    }
  }

  // ------------------------------------- secrets + environments
  //
  // Slice 18 (see src/environments.ts): named targets with
  // secret references, env-only injection into exec children,
  // host-enforced gate on protected targets.

  /** List defined environments (names, protected flag, secret
   * name -> host var name references — never values). */
  listEnvironments(): EnvironmentRecord[] {
    // Slice 20: only this namespace's targets.
    return environmentsIn(readEnvironments(this.stateDir), this.namespace);
  }

  /** Define or replace one environment. Values are never
   * accepted: `secrets` maps injected name -> host env var
   * NAME. Refusals named, nothing written. */
  addEnvironment(
    name: string,
    opts: { protected?: boolean; secrets?: Record<string, string> } = {},
  ): EnvironmentRecord {
    return this.withQueueLock(() => {
      const validName = validateEnvironmentName(name);
      if (opts.protected !== undefined && typeof opts.protected !== "boolean") {
        throw new EnvironmentRefusal(
          `environment "${validName}" refused: protected must be a boolean — nothing written`,
        );
      }
      const secrets = validateSecretMap(opts.secrets ?? {});
      const store = readEnvironments(this.stateDir);
      const existing = environmentIn(store, this.namespace, validName);
      if (!existing && environmentsIn(store, this.namespace).length >= MAX_ENVIRONMENTS) {
        throw new EnvironmentRefusal(
          `environment "${validName}" refused: ${MAX_ENVIRONMENTS} environments already defined in namespace ${JSON.stringify(this.namespace)} — remove one first; nothing written`,
        );
      }
      const now = new Date().toISOString();
      const record: EnvironmentRecord = {
        name: validName,
        ...(this.namespace !== DEFAULT_NAMESPACE ? { namespace: this.namespace } : {}),
        protected: opts.protected === true,
        secrets,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      };
      store.environments[environmentKey(this.namespace, validName)] = record;
      writeEnvironments(this.stateDir, store);
      return record;
    });
  }

  /** Remove one environment. Unknown name refused named. */
  removeEnvironment(name: string): EnvironmentRecord {
    return this.withQueueLock(() => {
      const validName = validateEnvironmentName(name);
      const store = readEnvironments(this.stateDir);
      const existing = environmentIn(store, this.namespace, validName);
      if (!existing) {
        throw new EnvironmentRefusal(
          `environment "${validName}" refused: no such environment in ${this.stateDir} (defined: ${environmentsIn(store, this.namespace).map((r) => r.name).join(", ") || "none"}) — nothing written`,
        );
      }
      delete store.environments[environmentKey(this.namespace, validName)];
      writeEnvironments(this.stateDir, store);
      return existing;
    });
  }

  /** Has this run's protected-environment gate been approved
   * (journal-derived, so approval survives kills/restarts)? */
  private environmentApproved(runId: string, environment: string): boolean {
    return this.journal(runId).some(
      (e) => e.event === "environment-approved" && e.environment === environment,
    );
  }

  /** Was THIS trap's protected-environment gate denied? The
   * denial refuses this exec; a later exec naming the target
   * gates again. */
  private environmentDenied(runId: string, trapId: string): boolean {
    return this.journal(runId).some(
      (e) => e.event === "environment-denied" && e.trapId === trapId,
    );
  }

  /** Resolve the child env for one adapter trap (exec/job/
   * decide). Returns {env, values} to dispatch with, a
   * catchable EnvironmentRefusal throw, or HOLD when a
   * protected target's gate has not been answered. Secret
   * values are read from the host env only after approval
   * and registered for journal masking before dispatch. */
  private resolveTrapEnv(
    type: string,
    arg: any,
    runId: string,
    trapId: string,
  ):
    | { kind: "env"; env: Record<string, string>; values: string[] }
    | { kind: "refuse"; answer: TrapAnswer }
    | typeof HOLD {
    const refuse = (message: string): { kind: "refuse"; answer: TrapAnswer } => ({
      kind: "refuse",
      answer: { throw: { name: "EnvironmentRefusal", message } },
    });
    let store;
    try {
      store = readEnvironments(this.stateDir);
    } catch (e) {
      // Fail closed: with a corrupt store the host cannot
      // know what to strip or gate, so no child spawns.
      return refuse(e instanceof Error ? e.message : String(e));
    }
    if (type !== "exec" || (arg?.environment === undefined && arg?.secrets === undefined)) {
      return { kind: "env", env: childEnv(store, {}), values: [] };
    }
    // Hostile shape checks (direct trap() bypasses exec()).
    const secretsArg = arg?.secrets;
    if (
      secretsArg !== undefined &&
      (!Array.isArray(secretsArg) ||
        secretsArg.length > MAX_SECRETS_PER_EXEC ||
        secretsArg.some((s: any) => typeof s !== "string" || !/^[A-Z_][A-Z0-9_]*$/.test(s)))
    ) {
      return refuse(
        `exec trap ${trapId} for run ${runId} carries secrets ${JSON.stringify(secretsArg) ?? String(secretsArg)} — secrets must be an array of at most ${MAX_SECRETS_PER_EXEC} env var names matching /^[A-Z_][A-Z0-9_]*$/ (names only, never values); nothing dispatched`,
      );
    }
    const secretNames: string[] = secretsArg ?? [];
    if (new Set(secretNames).size !== secretNames.length) {
      return refuse(
        `exec trap ${trapId} for run ${runId} lists a secret twice ([${secretNames.join(", ")}]) — name each secret once; nothing dispatched`,
      );
    }
    if (secretNames.length && arg?.environment === undefined) {
      return refuse(
        `exec trap ${trapId} for run ${runId} asks secrets [${secretNames.join(", ")}] with no environment — secrets are declared per target (agentts env add <name> --secret ${secretNames[0]}=<HOST_VAR>); nothing dispatched`,
      );
    }
    let environment: string;
    try {
      environment = validateEnvironmentName(arg?.environment);
    } catch (e) {
      return refuse(e instanceof Error ? e.message : String(e));
    }
    if (arg?.cache === true) {
      return refuse(
        `exec trap ${trapId} for run ${runId} combines cache: true with environment "${environment}" — a cached result would bypass the gate and could serve/store secret-derived output; nothing dispatched`,
      );
    }
    if (arg?.stream === true && secretNames.length) {
      return refuse(
        `exec trap ${trapId} for run ${runId} combines stream: true with secrets [${secretNames.join(", ")}] — streamed progress is journaled live and cannot be masked before it lands; nothing dispatched`,
      );
    }
    // Slice 20: the target must be defined in the RUN's
    // namespace (== this Host's, since only its runs drive
    // here). A same-named target in another project is
    // invisible — its secret references and protected gate
    // are not this run's to use or bypass — and the refusal
    // lists only this namespace's targets.
    const record = environmentIn(store, this.namespace, environment);
    if (!record) {
      return refuse(
        `exec trap ${trapId} for run ${runId} names environment "${environment}", which is not defined in ${this.stateDir} (defined: ${environmentsIn(store, this.namespace).map((r) => r.name).join(", ") || "none"}) — define it with: agentts env add ${environment}${secretNames.length ? ` --secret ${secretNames[0]}=<HOST_VAR>` : ""}; nothing dispatched`,
      );
    }
    for (const name of secretNames) {
      if (!(name in record.secrets)) {
        return refuse(
          `exec trap ${trapId} for run ${runId} asks secret ${name} from environment "${environment}", which declares [${Object.keys(record.secrets).join(", ") || "none"}] — declare it with: agentts env add ${environment} --secret ${name}=<HOST_VAR>; nothing dispatched`,
        );
      }
    }
    if (record.protected && !this.environmentApproved(runId, environment)) {
      if (this.environmentDenied(runId, trapId)) {
        return refuse(
          `exec trap ${trapId} for run ${runId} was denied at the protected environment "${environment}" gate — the command did not run and no secret was read; a later exec naming "${environment}" gates again`,
        );
      }
      // Host-enforced gate: hold like a human gate. The
      // value is not read until approval lands.
      return HOLD;
    }
    const injected: Record<string, string> = {};
    const values: string[] = [];
    for (const name of secretNames) {
      const hostVar = record.secrets[name];
      const value = process.env[hostVar];
      if (value === undefined || value === "") {
        return refuse(
          `exec trap ${trapId} for run ${runId} needs secret ${name} from environment "${environment}", whose host variable ${hostVar} is ${value === undefined ? "unset" : "empty"} in the driver process env — set ${hostVar} for the queue-run process; nothing dispatched`,
        );
      }
      injected[name] = value;
      values.push(value);
    }
    if (values.length) {
      const registered = this.runSecrets.get(runId) ?? new Set<string>();
      for (const v of values) registered.add(v);
      this.runSecrets.set(runId, registered);
    }
    this.journalEvent(runId, {
      event: "environment-use",
      runId,
      trapId,
      environment,
      protected: record.protected,
      secrets: secretNames,
    });
    return { kind: "env", env: childEnv(store, injected), values };
  }

  /** One artifact trap (slice 16) — see the resolveAnswer
   * case. `site` is the extracted contract for
   * artifact-put:<name> / artifact-get:<name>; a direct
   * trap("artifact", ...) whose arg names a different
   * artifact than its site key refuses named (the contract
   * extracted is not the artifact touched). */
  private resolveArtifactTrap(
    runId: string,
    trapId: string,
    arg: any,
    site?: SiteEntry,
  ): TrapAnswer {
    const refuse = (name: string, message: string): TrapAnswer => ({
      throw: { name, message },
    });
    const op = arg?.op;
    if (op !== "put" && op !== "get") {
      return refuse(
        "ArtifactRefusal",
        `artifact trap ${trapId} for run ${runId} carries op ${JSON.stringify(op) ?? String(op)} — op must be "put" or "get" (use putArtifact/getArtifact); nothing written or read`,
      );
    }
    let name: string;
    try {
      name = validateArtifactName(arg?.name);
    } catch (e) {
      return refuse("ArtifactRefusal", e instanceof Error ? e.message : String(e));
    }
    const expectedKey = `artifact-${op}:${name}`;
    if (!site || site.key !== expectedKey) {
      return refuse(
        "ArtifactRefusal",
        `artifact trap ${trapId} for run ${runId} touches "${name}" (${op}) but its extracted contract is ${site ? site.key : "none"} — the artifact name must be a string literal at the call site so the typed contract matches the artifact passed; nothing written or read`,
      );
    }
    for (const k of Object.keys(arg ?? {})) {
      const allowed = op === "put" ? ["op", "name", "value"] : ["op", "name", "version"];
      if (!allowed.includes(k)) {
        return refuse(
          "ArtifactRefusal",
          `artifact ${op} "${name}" trap ${trapId} carries unknown field "${k}" — allowed fields are ${allowed.join(", ")}; nothing written or read`,
        );
      }
    }
    if (op === "put") {
      if (!("value" in arg)) {
        return refuse(
          "ArtifactRefusal",
          `artifact put "${name}" trap ${trapId} carries no value — putArtifact({ name, value }) needs the typed value; nothing written`,
        );
      }
      let value: unknown;
      try {
        value = toJsonValue(arg.value, `artifact "${name}" value`);
      } catch (e) {
        return refuse(
          "ArtifactRefusal",
          `artifact put "${name}" refused: value is not JSON-clean (${e instanceof Error ? e.message : String(e)}) — nothing written`,
        );
      }
      const issues = site.inputSchema ? this.validator.validate(value, site.inputSchema) : [];
      if (issues.length) {
        return refuse(
          "ArtifactTypeMismatch",
          `artifact put "${name}" refused: value does not satisfy the producer type ${site.inputType ?? "?"} — ${formatSchemaIssues(issues)}; nothing written`,
        );
      }
      try {
        const ref = this.withQueueLock(() =>
          storePutArtifact(this.stateDir, name, value, {
            typeName: site.inputType,
            schemaHash: site.inputSchema
              ? crypto.createHash("sha256").update(canonicalArtifactJson(site.inputSchema)).digest("hex")
              : null,
            producerRunId: runId,
            producerTrapId: trapId,
          }, this.namespace),
        );
        this.journalEvent(runId, {
          event: "artifact-put",
          runId,
          trapId,
          name,
          version: ref.version,
          hash: ref.hash,
          typeName: ref.typeName,
          ...(ref.idempotent ? { idempotent: true } : {}),
        });
        const { idempotent: _idempotent, ...artifactRef } = ref;
        return { value: artifactRef };
      } catch (e) {
        if (e instanceof ArtifactRefusal) return refuse("ArtifactRefusal", e.message);
        throw e;
      }
    }
    // get
    try {
      const { version } = getArtifactVersion(this.stateDir, name, arg.version, this.namespace);
      const issues = this.validator.validate(version.value, site.outputSchema);
      if (issues.length) {
        return refuse(
          "ArtifactTypeMismatch",
          `artifact get "${name}" version ${version.version} refused: stored value (put as ${version.typeName ?? "untyped JSON"} by ${version.producerRunId ?? "the CLI"}) does not satisfy the consumer type ${site.outputType} — ${formatSchemaIssues(issues)}; nothing delivered`,
        );
      }
      this.journalEvent(runId, {
        event: "artifact-get",
        runId,
        trapId,
        name,
        version: version.version,
        hash: version.hash,
        typeName: site.outputType,
        producerTypeName: version.typeName,
        producerRunId: version.producerRunId,
      });
      return { value: toJsonValue(version.value, `artifact "${name}" value`) };
    } catch (e) {
      if (e instanceof ArtifactRefusal) return refuse("ArtifactRefusal", e.message);
      throw e;
    }
  }

  /** One saga marker trap (slice 17) — see the resolveAnswer
   * case. Validates the marker shape exactly (a direct
   * trap("saga", ...) bypassing saga() gets the same named
   * refusals), journals saga-<op>, returns the marker ack. */
  private resolveSagaTrap(runId: string, trapId: string, arg: any): TrapAnswer {
    const refuse = (message: string): TrapAnswer => ({
      throw: { name: "SagaRefusal", message },
    });
    const ops = [
      "begin", "step", "hook", "compensate",
      "compensated", "compensation-failed", "done", "failed",
    ];
    const op = arg?.op;
    if (typeof op !== "string" || !ops.includes(op)) {
      return refuse(
        `saga trap ${trapId} for run ${runId} carries op ${JSON.stringify(op) ?? String(op)} — op must be one of ${ops.join("|")} (use saga() from the agentts module); no transition journaled`,
      );
    }
    const nameRe = /^[A-Za-z][A-Za-z0-9_-]*$/;
    if (typeof arg?.saga !== "string" || arg.saga.length > 128 || !nameRe.test(arg.saga)) {
      return refuse(
        `saga trap ${trapId} for run ${runId} carries saga name ${JSON.stringify(arg?.saga) ?? String(arg?.saga)} — a saga name must match ${nameRe} and be at most 128 chars; no transition journaled`,
      );
    }
    const needsStep = ["step", "hook", "compensate", "compensated", "compensation-failed"].includes(op);
    if (needsStep && (typeof arg?.step !== "string" || arg.step.length > 128 || !nameRe.test(arg.step))) {
      return refuse(
        `saga "${arg.saga}" ${op} trap ${trapId} carries step ${JSON.stringify(arg?.step) ?? String(arg?.step)} — ${op} needs a step/hook name matching ${nameRe}; no transition journaled`,
      );
    }
    if (!needsStep && arg?.step !== undefined) {
      return refuse(
        `saga "${arg.saga}" ${op} trap ${trapId} carries step ${JSON.stringify(arg.step)} — ${op} names no step; no transition journaled`,
      );
    }
    if (arg?.detail !== undefined && (typeof arg.detail !== "string" || arg.detail.length > 500)) {
      return refuse(
        `saga "${arg.saga}" ${op} trap ${trapId} carries a detail that is not a string of at most 500 chars; no transition journaled`,
      );
    }
    for (const k of Object.keys(arg ?? {})) {
      if (!["op", "saga", "step", "detail"].includes(k)) {
        return refuse(
          `saga "${arg.saga}" ${op} trap ${trapId} carries unknown field "${k}" — allowed fields are op, saga, step, detail; no transition journaled`,
        );
      }
    }
    this.journalEvent(runId, {
      event: `saga-${op}`,
      runId,
      trapId,
      saga: arg.saga,
      ...(needsStep ? { step: arg.step } : {}),
      ...(arg.detail !== undefined ? { detail: arg.detail } : {}),
    });
    return {
      value: {
        ok: true,
        op,
        saga: arg.saga,
        ...(needsStep ? { step: arg.step } : {}),
      },
    };
  }


  /** One fanout marker trap (next-slices slice 7) — see the
   * resolveAnswer case. Validates the marker shape exactly (a
   * direct trap("fanout", ...) bypassing fanout() gets the
   * same named refusals), journals fanout-<op>, returns the
   * marker ack. The branch work itself is never dispatched
   * here — markers are provenance, not execution. */
  private resolveFanoutTrap(runId: string, trapId: string, arg: any): TrapAnswer {
    const refuse = (message: string): TrapAnswer => ({
      throw: { name: "FanoutRefusal", message },
    });
    const ops = ["begin", "branch-ok", "branch-failed", "done", "failed"];
    const op = arg?.op;
    if (typeof op !== "string" || !ops.includes(op)) {
      return refuse(
        `fanout trap ${trapId} for run ${runId} carries op ${JSON.stringify(op) ?? String(op)} — op must be one of ${ops.join("|")} (use fanout() from the agentts module); no transition journaled, nothing spawned`,
      );
    }
    const nameRe = /^[A-Za-z][A-Za-z0-9_-]*$/;
    if (typeof arg?.fanout !== "string" || arg.fanout.length > 128 || !nameRe.test(arg.fanout)) {
      return refuse(
        `fanout trap ${trapId} for run ${runId} carries fanout name ${JSON.stringify(arg?.fanout) ?? String(arg?.fanout)} — a fanout name must match ${nameRe} and be at most 128 chars; no transition journaled, nothing spawned`,
      );
    }
    const allowed: Record<string, string[]> = {
      begin: ["op", "fanout", "count", "policy", "maxParallel", "branchIds"],
      "branch-ok": ["op", "fanout", "branchId", "index"],
      "branch-failed": ["op", "fanout", "branchId", "index", "detail"],
      done: ["op", "fanout", "succeeded", "failed"],
      failed: ["op", "fanout", "detail"],
    };
    for (const k of Object.keys(arg ?? {})) {
      if (!allowed[op].includes(k)) {
        return refuse(
          `fanout "${arg.fanout}" ${op} trap ${trapId} carries unknown field "${k}" — allowed fields are ${allowed[op].join(", ")}; no transition journaled, nothing spawned`,
        );
      }
    }
    const idRe = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
    const isCount = (v: unknown, max: number): boolean =>
      typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;
    if (op === "begin") {
      if (!isCount(arg.count, 256)) {
        return refuse(
          `fanout "${arg.fanout}" begin trap ${trapId} carries count ${JSON.stringify(arg.count) ?? String(arg.count)} — count must be an integer in [0, 256] (the branch cap); no transition journaled, nothing spawned`,
        );
      }
      if (arg.policy !== "fail-fast" && arg.policy !== "collect-errors") {
        return refuse(
          `fanout "${arg.fanout}" begin trap ${trapId} carries policy ${JSON.stringify(arg.policy) ?? String(arg.policy)} — policy must be "fail-fast" or "collect-errors" ("continue" normalizes to collect-errors in fanout()); no transition journaled, nothing spawned`,
        );
      }
      if (
        arg.maxParallel !== undefined &&
        (typeof arg.maxParallel !== "number" || !Number.isInteger(arg.maxParallel) || arg.maxParallel < 1)
      ) {
        return refuse(
          `fanout "${arg.fanout}" begin trap ${trapId} carries maxParallel ${JSON.stringify(arg.maxParallel)} — maxParallel must be an integer >= 1; no transition journaled, nothing spawned`,
        );
      }
      if (!Array.isArray(arg.branchIds) || arg.branchIds.length !== arg.count) {
        return refuse(
          `fanout "${arg.fanout}" begin trap ${trapId} carries branchIds ${JSON.stringify(arg.branchIds) ?? String(arg.branchIds)} — branchIds must be an array of exactly count (${arg.count}) branch ids; no transition journaled, nothing spawned`,
        );
      }
      const seen = new Set<string>();
      for (const id of arg.branchIds) {
        if (typeof id !== "string" || id.length > 128 || !idRe.test(id)) {
          return refuse(
            `fanout "${arg.fanout}" begin trap ${trapId} carries branch id ${JSON.stringify(id) ?? String(id)} — a branch id must match ${idRe} and be at most 128 chars; no transition journaled, nothing spawned`,
          );
        }
        if (seen.has(id)) {
          return refuse(
            `fanout "${arg.fanout}" begin trap ${trapId} repeats branch id ${JSON.stringify(id)} — branch ids are unique within a fanout; no transition journaled, nothing spawned`,
          );
        }
        seen.add(id);
      }
    }
    if (op === "branch-ok" || op === "branch-failed") {
      if (typeof arg.branchId !== "string" || arg.branchId.length > 128 || !idRe.test(arg.branchId)) {
        return refuse(
          `fanout "${arg.fanout}" ${op} trap ${trapId} carries branchId ${JSON.stringify(arg.branchId) ?? String(arg.branchId)} — a branch id must match ${idRe} and be at most 128 chars; no transition journaled`,
        );
      }
      if (!isCount(arg.index, 255)) {
        return refuse(
          `fanout "${arg.fanout}" ${op} trap ${trapId} carries index ${JSON.stringify(arg.index) ?? String(arg.index)} — index must be an integer in [0, 255]; no transition journaled`,
        );
      }
    }
    if (op === "done") {
      if (!isCount(arg.succeeded, 256) || !isCount(arg.failed, 256) || arg.succeeded + arg.failed > 256) {
        return refuse(
          `fanout "${arg.fanout}" done trap ${trapId} carries succeeded ${JSON.stringify(arg.succeeded) ?? String(arg.succeeded)} / failed ${JSON.stringify(arg.failed) ?? String(arg.failed)} — both must be integers in [0, 256] summing to at most 256; no transition journaled`,
        );
      }
    }
    if (arg.detail !== undefined && (typeof arg.detail !== "string" || arg.detail.length > 500)) {
      return refuse(
        `fanout "${arg.fanout}" ${op} trap ${trapId} carries a detail that is not a string of at most 500 chars; no transition journaled`,
      );
    }
    this.journalEvent(runId, {
      event: `fanout-${op}`,
      runId,
      trapId,
      fanout: arg.fanout,
      ...(op === "begin"
        ? {
            count: arg.count,
            policy: arg.policy,
            ...(arg.maxParallel !== undefined ? { maxParallel: arg.maxParallel } : {}),
            branchIds: arg.branchIds,
          }
        : {}),
      ...(op === "branch-ok" || op === "branch-failed"
        ? { branchId: arg.branchId, index: arg.index }
        : {}),
      ...(op === "done" ? { succeeded: arg.succeeded, failed: arg.failed } : {}),
      ...(arg.detail !== undefined ? { detail: arg.detail } : {}),
    });
    return {
      value: {
        ok: true,
        op,
        fanout: arg.fanout,
        ...(op === "branch-ok" || op === "branch-failed" ? { branchId: arg.branchId } : {}),
      },
    };
  }

  // ------------------------------------- run lifecycle (slice 19)
  //
  // Versioning patch + continue-as-new + search attributes
  // (slice 19) + run state (next-slices slice 5): one
  // host-owned "lifecycle" trap, every adapter. The author
  // contract is in agentts.ts; validation shapes are in
  // run-lifecycle.ts / run-state.ts. State: version-marker +
  // search-attributes-updated + continued-as-new + state-set
  // / state-edited journal events, searchAttributes +
  // continuedFrom on the queue entry. Nothing here is
  // adapter-answered.

  /** A run's current search attributes: the queue entry is
   * authoritative when one exists (upsert updates it under
   * the queue lock before journaling, so the journal is
   * never ahead of it); a run with no queue entry (sync
   * child) derives from its journal upsert events. */
  searchAttributesFor(runId: string): SearchAttributes {
    const entry = this.latestQueueEntry(this.readQueue(), runId);
    if (entry) return { ...(entry.searchAttributes ?? {}) };
    let attrs: SearchAttributes = {};
    for (const e of this.journal(runId)) {
      if (e.event === "search-attributes-updated" && e.attributes && typeof e.attributes === "object") {
        attrs = { ...(e.attributes as SearchAttributes) };
      }
    }
    return attrs;
  }

  /** One lifecycle trap (slice 19) — see the resolveAnswer
   * case. A malformed op/arg refuses named (VersionRefusal /
   * SearchAttributeRefusal / ContinueAsNewRefusal) as a
   * catchable throw; nothing is journaled or enqueued on a
   * refusal. */
  private resolveLifecycleTrap(runId: string, trapId: string, arg: any): TrapAnswer {
    const refuse = (name: string, message: string): TrapAnswer => ({
      throw: { name, message },
    });
    const ops = ["patched", "getVersion", "deprecatePatch", "continueAsNew", "upsertSearchAttributes", "getRunState", "setRunState", "bindRunState", "storePut", "storeGet", "storeDelete", "storeList", "storeSearch"];
    const op = arg?.op;
    if (typeof op !== "string" || !ops.includes(op)) {
      return refuse(
        "VersionRefusal",
        `lifecycle trap ${trapId} for run ${runId} carries op ${JSON.stringify(op) ?? String(op)} — op must be one of ${ops.join("|")} (use patched/getVersion/deprecatePatch/continueAsNew/upsertSearchAttributes/getRunState/setRunState/bindRunState/storePut/storeGet/storeDelete/storeList/storeSearch from the agentts module); nothing journaled or enqueued`,
      );
    }
    const allowed: Record<string, string[]> = {
      patched: ["op", "changeId"],
      getVersion: ["op", "changeId", "minSupported", "maxSupported"],
      deprecatePatch: ["op", "changeId"],
      continueAsNew: ["op", "input", "workflow", "searchAttributes", "runState"],
      upsertSearchAttributes: ["op", "searchAttributes"],
      getRunState: ["op"],
      setRunState: ["op", "state"],
      bindRunState: ["op", "state"],
      storePut: ["op", "key", "value", "tags"],
      storeGet: ["op", "key"],
      storeDelete: ["op", "key"],
      storeList: ["op", "query", "tag", "prefix", "limit"],
      storeSearch: ["op", "query", "tag", "prefix", "limit"],
    };
    for (const k of Object.keys(arg ?? {})) {
      if (!allowed[op].includes(k)) {
        return refuse(
          op === "continueAsNew"
            ? "ContinueAsNewRefusal"
            : op === "upsertSearchAttributes"
              ? "SearchAttributeRefusal"
              : op === "getRunState" || op === "setRunState" || op === "bindRunState"
                ? "StateEditRefusal"
                : op.startsWith("store")
                  ? "StoreRefusal"
                  : "VersionRefusal",
          `lifecycle ${op} trap ${trapId} for run ${runId} carries unknown field "${k}" — allowed fields are ${allowed[op].join(", ")}; nothing journaled or enqueued`,
        );
      }
    }
    try {
      if (op === "upsertSearchAttributes") {
        return { value: this.upsertSearchAttributesTrap(runId, trapId, arg.searchAttributes) };
      }
      if (op === "getRunState") {
        return { value: { op, state: this.runStateFor(runId) } };
      }
      if (op === "setRunState" || op === "bindRunState") {
        return {
          value: this.setRunStateTrap(runId, trapId, arg.state, op === "bindRunState"),
        };
      }
      if (op.startsWith("store")) {
        return { value: this.resolveStoreTrap(runId, trapId, op, arg) };
      }
      if (op === "continueAsNew") {
        return { value: this.startContinueAsNew(runId, trapId, arg) };
      }
      return { value: this.resolveVersionTrap(runId, trapId, op as "patched" | "getVersion" | "deprecatePatch", arg) };
    } catch (e) {
      if (
        e instanceof VersionRefusal ||
        e instanceof SearchAttributeRefusal ||
        e instanceof ContinueAsNewRefusal ||
        e instanceof StateEditRefusal ||
        e instanceof StoreRefusal
      ) {
        return refuse(e.name, e.message);
      }
      throw e;
    }
  }

  /** The patch decision (slice 19). Recorded marker wins;
   * fork/replay lineage inherits the source marker, or
   * takes the old branch when the source history predates
   * the patch; a fresh run (incl. a continue-as-new
   * successor) takes the new branch. The decision is
   * journaled once as a version-marker. */
  private resolveVersionTrap(
    runId: string,
    trapId: string,
    op: "patched" | "getVersion" | "deprecatePatch",
    arg: any,
  ): Record<string, unknown> {
    const what = `lifecycle ${op} trap ${trapId} for run ${runId}`;
    const changeId = validateChangeId(arg?.changeId, what);
    const bounds =
      op === "getVersion"
        ? validateVersionBounds(changeId, arg?.minSupported, arg?.maxSupported, what)
        : { minSupported: -1, maxSupported: 1 };
    const recorded = this.journal(runId).find(
      (e) => e.event === "version-marker" && e.changeId === changeId,
    );
    if (recorded && typeof recorded.version === "number") {
      const version = recorded.version;
      if (op === "deprecatePatch") {
        if (version < 0) {
          throw new VersionRefusal(
            `${what}: cannot deprecatePatch("${changeId}") — this run's history carries the recorded old-branch marker (version ${version}); old lineage is still live, keep the patched() branch until it settles; no branch taken`,
          );
        }
        if (recorded.deprecated !== true) {
          this.journalEvent(runId, {
            event: "version-marker",
            runId,
            trapId,
            changeId,
            version,
            branch: "deprecated",
            deprecated: true,
          });
        }
        return { op, changeId, version, patched: true, deprecated: true };
      }
      if (version < bounds.minSupported || version > bounds.maxSupported) {
        throw new VersionRefusal(
          `${what}: recorded version ${version} for "${changeId}" is outside the supported bounds [${bounds.minSupported}, ${bounds.maxSupported}] — support for this run's branch was dropped; restore the bound or continue-as-new onto current code; no branch taken`,
        );
      }
      return { op, changeId, version, patched: version >= 0 };
    }
    // No marker in this run: lineage decides old vs new.
    const entry = this.latestQueueEntry(this.readQueue(), runId);
    const sourceRunId = entry?.forkedFrom?.runId ?? entry?.replayOf?.runId;
    let version: number;
    let branch: string;
    if (sourceRunId) {
      const sourceMarker = this.journal(sourceRunId).find(
        (e) => e.event === "version-marker" && e.changeId === changeId,
      );
      if (sourceMarker && typeof sourceMarker.version === "number") {
        version = sourceMarker.version;
        branch = "recorded";
        if (op === "deprecatePatch" && version < 0) {
          throw new VersionRefusal(
            `${what}: cannot deprecatePatch("${changeId}") — source run ${sourceRunId} carries the recorded old-branch marker (version ${version}); old lineage is still live; no branch taken`,
          );
        }
        if (op !== "deprecatePatch" && (version < bounds.minSupported || version > bounds.maxSupported)) {
          throw new VersionRefusal(
            `${what}: recorded version ${version} for "${changeId}" in source run ${sourceRunId} is outside the supported bounds [${bounds.minSupported}, ${bounds.maxSupported}]; no branch taken`,
          );
        }
      } else if (op === "deprecatePatch") {
        // Author asserts pre-patch lineage is done: the new
        // code is unconditional from here.
        version = 1;
        branch = "deprecated";
      } else {
        // Pre-patch history: the source never recorded this
        // decision, so replaying it under patched code
        // takes the old branch and reproduces its sequence.
        version = -1;
        branch = "old";
        if (version < bounds.minSupported) {
          throw new VersionRefusal(
            `${what}: "${changeId}" lineage from ${sourceRunId} predates the patch (version -1) but minSupported is ${bounds.minSupported} — old-branch support was dropped while old lineage is still live; no branch taken`,
          );
        }
      }
    } else {
      version = bounds.maxSupported;
      branch = op === "deprecatePatch" ? "deprecated" : "new";
    }
    this.journalEvent(runId, {
      event: "version-marker",
      runId,
      trapId,
      changeId,
      version,
      branch,
      ...(op === "deprecatePatch" ? { deprecated: true } : {}),
      ...(sourceRunId ? { sourceRunId } : {}),
    });
    return {
      op,
      changeId,
      version,
      patched: version >= 0,
      ...(op === "deprecatePatch" ? { deprecated: true } : {}),
    };
  }

  /** In-workflow search attribute upsert (slice 19): queue
   * entry updated under the queue lock first (search sees
   * it cross-process at once), journal audit event second,
   * full map returned. A refusal writes neither. */
  private upsertSearchAttributesTrap(
    runId: string,
    trapId: string,
    rawUpsert: unknown,
  ): Record<string, unknown> {
    const what = `lifecycle upsertSearchAttributes trap ${trapId} for run ${runId}`;
    const upsert = validateSearchAttributeUpsert(rawUpsert, what);
    const next = applySearchAttributeUpsert(this.searchAttributesFor(runId), upsert, what);
    const entry = this.latestQueueEntry(this.readQueue(), runId);
    if (entry) {
      this.updateQueueEntry(runId, (e) => {
        if (Object.keys(next).length) e.searchAttributes = next;
        else delete e.searchAttributes;
      });
    }
    this.journalEvent(runId, {
      event: "search-attributes-updated",
      runId,
      trapId,
      attributes: next,
      set: Object.keys(upsert.set),
      deleted: upsert.deleteKeys,
    });
    return { op: "upsertSearchAttributes", searchAttributes: next };
  }

  // ------------------------------------- run state (next-slices slice 5)
  //
  // The workflow publishes a working document with
  // setRunState() — or bindRunState(), which also binds
  // snapshot locals the edit refreshes in place on resume
  // (agentts.ts registry + wrapper-trap refresh; the host
  // journals the binding and names it on show/edit/query).
  // While the run is HELD an agent/human edits it
  // (editRunState) and the resumed workflow observes the
  // edit. The document is
  // journal-derived — the last state-set/state-edited event
  // carries it whole — so there is no extra store, and an
  // edit survives process death / driver SIGKILL exactly
  // like the gate it waits at.

  /** State events read FRESH from the journal file, never
   * the in-memory cache: the edit lands from another process
   * while a long-lived driver Host may hold a cached journal,
   * and the resumed getRunState() must observe it (the same
   * reason gate answers live in a file store read fresh).
   * Corrupt lines are skipped here — journal() quarantines
   * and reports them; state derivation must not double-warn. */
  private runStateEvents(runId: string): any[] {
    const jf = this.journalPath(runId);
    if (!fs.existsSync(jf)) return [];
    const events: any[] = [];
    for (const line of fs.readFileSync(jf, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (e && (e.event === "state-set" || e.event === "state-edited")) events.push(e);
      } catch {
        /* corrupt line: quarantined by journal() loads */
      }
    }
    return events;
  }

  /** A run's current state document ({} when never set):
   * the last state-set/state-edited journal event, read
   * fresh from disk (see runStateEvents). */
  runStateFor(runId: string): RunState {
    const events = this.runStateEvents(runId);
    for (let i = events.length - 1; i >= 0; i--) {
      const state = events[i].state;
      if (state && typeof state === "object" && !Array.isArray(state)) {
        return JSON.parse(JSON.stringify(state)) as RunState;
      }
    }
    // Continue-as-new carry (next-slices 2026-12-23 slice
    // 5): no state event of its own yet — a successor reads
    // the document its predecessor carried onto its queue
    // entry. Its first state-set/state-edited supersedes.
    const carried = this.latestQueueEntry(this.readQueue(), runId)?.carriedRunState;
    if (carried && typeof carried === "object" && !Array.isArray(carried)) {
      return JSON.parse(JSON.stringify(carried)) as RunState;
    }
    return {};
  }

  /** The held-state edit history, oldest first (query /
   * state show): who, which keys, when. Values stay in the
   * journal diff — surfaces name keys, not payloads. */
  private stateEditsFor(runId: string): RunStateInfo["edits"] {
    return this.runStateEvents(runId)
      .filter((e) => e.event === "state-edited")
      .map((e) => ({
        editedBy: typeof e.editedBy === "string" ? e.editedBy : null,
        keys: e.diff && typeof e.diff === "object" ? Object.keys(e.diff).sort() : [],
        wallTs: typeof e.wallTs === "string" ? e.wallTs : null,
      }));
  }

  /** Did this run bind snapshot locals (bindRunState)?
   * Journal-derived (run-state.ts boundLocalsFromStateEvents),
   * read fresh like the document itself. */
  private boundLocalsFor(runId: string): boolean {
    return boundLocalsFromStateEvents(this.runStateEvents(runId));
  }

  /** In-workflow setRunState / bindRunState: validate the
   * whole document, journal state-set with the diff from the
   * previous document (boundLocals: true when binding, so
   * show/query/timeline and the state-edited event name the
   * binding), return it. A refusal journals nothing — a
   * refused bind registers no locals in-workflow either (the
   * throw lands before the registry push in agentts.ts). */
  private setRunStateTrap(
    runId: string,
    trapId: string,
    rawState: unknown,
    boundLocals = false,
  ): Record<string, unknown> {
    const op = boundLocals ? "bindRunState" : "setRunState";
    const what = `lifecycle ${op} trap ${trapId} for run ${runId}`;
    const state = validateRunState(rawState, what);
    const diff = diffRunState(this.runStateFor(runId), state);
    this.journalEvent(runId, {
      event: "state-set",
      runId,
      trapId,
      ...(boundLocals ? { boundLocals: true } : {}),
      diff,
      state,
    });
    return { op, state };
  }

  // --------------------------------- cross-thread store (slice 6)
  //
  // Queryable long-term memory across runs (memory-store.ts):
  // storePut/storeGet/storeDelete/storeList/storeSearch ride
  // the host-owned lifecycle trap, scoped to this Host's
  // namespace — the namespace the run was submitted/driven in,
  // exactly like artifacts. Mutations run under the queue
  // lock so concurrent CLI puts and driver puts serialize
  // their read-modify-write; the store file itself is written
  // atomically. Put/delete journal store-put/store-delete
  // with key + revision + tags (never the value — the trap
  // arg already carries it, and query/timeline name keys).

  private resolveStoreTrap(
    runId: string,
    trapId: string,
    op: string,
    arg: any,
  ): Record<string, unknown> {
    if (op === "storePut") {
      if (!("value" in arg)) {
        throw new StoreRefusal(
          `store put refused: trap ${trapId} for run ${runId} carries no value — storePut({ key, value, tags? }) needs the value; nothing written`,
        );
      }
      const entry = this.withQueueLock(() =>
        putStoreEntry(
          this.stateDir,
          arg.key,
          arg.value,
          { tags: arg.tags, putByRunId: runId, putTrapId: trapId },
          this.namespace,
        ),
      );
      const { idempotent, ...stored } = entry;
      if (!idempotent) {
        this.journalEvent(runId, {
          event: "store-put",
          runId,
          trapId,
          key: stored.key,
          revision: stored.revision,
          tags: stored.tags,
          hash: stored.hash,
        });
      }
      return { op, entry: toJsonValue(stored, "store entry") };
    }
    if (op === "storeGet") {
      const entry = getStoreEntry(this.stateDir, arg.key, this.namespace);
      return { op, entry: entry ? toJsonValue(entry, "store entry") : null };
    }
    if (op === "storeDelete") {
      const deleted = this.withQueueLock(() =>
        deleteStoreEntry(this.stateDir, arg.key, this.namespace),
      );
      this.journalEvent(runId, {
        event: "store-delete",
        runId,
        trapId,
        key: deleted.key,
        revision: deleted.revision,
        tags: deleted.tags,
      });
      return { op, entry: toJsonValue(deleted, "store entry") };
    }
    const opts: StoreSearchOptions = {
      ...(arg.query !== undefined ? { query: arg.query } : {}),
      ...(arg.tag !== undefined ? { tag: arg.tag } : {}),
      ...(arg.prefix !== undefined ? { prefix: arg.prefix } : {}),
      ...(arg.limit !== undefined ? { limit: arg.limit } : {}),
    };
    const result =
      op === "storeSearch"
        ? searchStoreEntries(this.stateDir, opts, this.namespace)
        : listStoreEntries(this.stateDir, opts, this.namespace);
    return {
      op,
      entries: toJsonValue(result.entries, "store entries"),
      total: result.total,
    };
  }

  /** CLI store verbs (next-slices slice 6): the same memory
   * workflows reach with storePut/storeGet/..., scoped to
   * this Host's namespace. CLI puts carry putByRunId null.
   * Mutations hold the queue lock (see resolveStoreTrap). */
  storePut(key: string, value: unknown, tags?: string[]): StoreEntry {
    const entry = this.withQueueLock(() =>
      putStoreEntry(this.stateDir, key, value, { tags }, this.namespace),
    );
    const { idempotent: _idempotent, ...stored } = entry;
    return stored;
  }

  storeGet(key: string): StoreEntry | null {
    return getStoreEntry(this.stateDir, key, this.namespace);
  }

  storeDelete(key: string): StoreEntry {
    return this.withQueueLock(() =>
      deleteStoreEntry(this.stateDir, key, this.namespace),
    );
  }

  storeList(opts: StoreSearchOptions = {}): { entries: StoreEntry[]; total: number } {
    return listStoreEntries(this.stateDir, opts, this.namespace);
  }

  storeSearch(opts: StoreSearchOptions): { entries: StoreEntry[]; total: number } {
    return searchStoreEntries(this.stateDir, opts, this.namespace);
  }

  /** Is this run editable right now, and what status words
   * refuse it when not? Editable = held: the latest queue
   * entry is held with no cancellation requested, or a
   * queue-less child suspended at a gate with no answer
   * already delivered (its parent holds transitively, but
   * the child's own state is the child's). Everything else
   * — queued (incl. answer delivered, awaiting drive),
   * running, done, failed, cancelled — refuses named with
   * its status: editing state a live or settled workflow
   * will never re-read would journal a decision nobody
   * observes. */
  private runStateEditability(
    runId: string,
    entry: QueueEntry | undefined,
  ): { editable: boolean; status: string; why: string } {
    if (entry) {
      if (entry.status === "held" && entry.cancelRequested) {
        return {
          editable: false,
          status: "held",
          why: "cancellation is already requested for it",
        };
      }
      return {
        editable: entry.status === "held",
        status: entry.status,
        why:
          entry.status === "queued"
            ? "it is queued to drive (a delivered answer is already waiting, or it has not parked yet)"
            : `it is ${entry.status}, not held`,
      };
    }
    const events = this.journal(runId);
    if (events.some((e) => e.event === "lifecycle" && e.lifecycle === "completed")) {
      return { editable: false, status: "done", why: "it is done, not held" };
    }
    if (events.some((e) => e.event === "lifecycle" && e.lifecycle === "failed")) {
      return { editable: false, status: "failed", why: "it is failed, not held" };
    }
    if (this.isGateSuspended(runId)) {
      if (this.readGateAnswers(runId).length > 0) {
        return {
          editable: false,
          status: "queued",
          why: "its gate answer is already delivered and waiting for the drive",
        };
      }
      return { editable: true, status: "held", why: "" };
    }
    return { editable: false, status: "running", why: "it is running, not held" };
  }

  /** Show a run's state + editability (`agentts state
   * <runId>`). Another namespace's run answers exactly like
   * an unknown runId — no state, status, or existence
   * leaks across the boundary. */
  runStateInfo(runId: string): RunStateInfo {
    const entry = this.latestQueueEntry(this.readQueue(), runId);
    if (
      this.runNamespace(runId) !== this.namespace ||
      (!entry && !this.registry.has(runId) && this.journal(runId).length === 0)
    ) {
      throw new StateEditRefusal(
        `state refused: no run ${runId} in ${this.stateDir} — nothing shown`,
      );
    }
    const { editable, status } = this.runStateEditability(runId, entry);
    return {
      runId,
      namespace: this.namespace,
      status,
      editable,
      state: this.runStateFor(runId),
      boundLocals: this.boundLocalsFor(runId),
      edits: this.stateEditsFor(runId),
    };
  }

  /**
   * Edit a HELD run's state before resume (`agentts state
   * edit <runId> '<patch-json>' [--by NAME]`, next-slices
   * slice 5). A patch value sets the key, null deletes it.
   * The whole check-then-journal runs under the enqueue
   * lock, so a concurrent deliver-gate/inbox-resume flip to
   * queued cannot interleave: either the edit lands while
   * held (and the resumed workflow observes it) or the run
   * is already queued and the edit refuses named.
   *
   * Refusals (StateEditRefusal, nothing journaled/applied):
   * unknown or cross-namespace run (same words), run not
   * held (status named), malformed patch / secret-named key
   * / oversize result, and a patch that changes nothing.
   * On success a `state-edited` journal event carries the
   * diff (before/after per changed key) and the full
   * document after the edit; the run stays held and resumes
   * through its normal verb. Does NOT drive or answer the
   * gate — editing state and deciding the gate are separate
   * acts, and either may happen without the other.
   */
  editRunState(
    runId: string,
    rawPatch: unknown,
    opts: { editedBy?: string } = {},
  ): StateEditResult {
    if (
      opts.editedBy !== undefined &&
      (typeof opts.editedBy !== "string" || !opts.editedBy || opts.editedBy.length > 128)
    ) {
      throw new StateEditRefusal(
        `state edit refused: --by must be a non-empty name of at most 128 chars (got ${JSON.stringify(opts.editedBy)}) — nothing journaled or applied`,
      );
    }
    return this.withQueueLock(() => {
      const entry = this.latestQueueEntry(this.readQueue(), runId);
      if (
        this.runNamespace(runId) !== this.namespace ||
        (!entry && !this.registry.has(runId) && this.journal(runId).length === 0)
      ) {
        throw new StateEditRefusal(
          `state edit refused: no run ${runId} in ${this.stateDir} — nothing journaled or applied`,
        );
      }
      const { editable, why } = this.runStateEditability(runId, entry);
      if (!editable) {
        throw new StateEditRefusal(
          `state edit refused: run ${runId} is not held — ${why}; only a held (parked) run's state can be edited before resume; nothing journaled or applied`,
        );
      }
      const what = `state edit for run ${runId}`;
      const patch = validateRunStatePatch(rawPatch, what);
      const { after, diff } = applyRunStatePatch(this.runStateFor(runId), patch, what);
      const boundLocals = this.boundLocalsFor(runId);
      this.journalEvent(runId, {
        event: "state-edited",
        runId,
        ...(opts.editedBy ? { editedBy: opts.editedBy } : {}),
        ...(boundLocals ? { boundLocals: true } : {}),
        diff,
        state: after,
      });
      const keys = Object.keys(diff).sort();
      return {
        runId,
        status: "held" as const,
        diff,
        state: after,
        boundLocals,
        detail:
          `edited held state of ${runId} (${keys.join(", ")}) — diff journaled as state-edited; ` +
          `the run stays held, resume it through its normal verb and ` +
          (boundLocals
            ? `the bound snapshot locals refresh in place on resume (getRunState() observes the edit too)`
            : `getRunState() observes the edit`),
      };
    });
  }

  /** Continue-as-new (slice 19; state carry next-slices
   * 2026-12-23 slice 5): enqueue the successor exactly
   * once under its deterministic runId with the carried
   * run-state document on its queue entry, journal the
   * link (carried keys named), return the handle. Every failure before the
   * enqueue refuses named ContinueAsNewRefusal with no
   * successor started, so the author can catch and finish
   * another way. */
  private startContinueAsNew(
    runId: string,
    trapId: string,
    arg: any,
  ): Record<string, unknown> {
    const what = `lifecycle continueAsNew trap ${trapId} for run ${runId}`;
    const parent = this.latestQueueEntry(this.readQueue(), runId);
    const generation = (parent?.continuedFrom?.generation ?? 0) + 1;
    if (generation > MAX_CONTINUE_GENERATIONS) {
      throw new ContinueAsNewRefusal(
        `${what}: continue-as-new generation cap ${MAX_CONTINUE_GENERATIONS} reached — this lineage has continued ${generation - 1} times; finish the run instead of continuing forever; no successor started`,
      );
    }
    const successorRunId = `${runId}-can-${generation}`;
    const existing = this.latestQueueEntry(this.readQueue(), successorRunId);
    if (existing) {
      const prov = existing.continuedFrom;
      if (!prov || prov.runId !== runId || prov.trapId !== trapId) {
        throw new ContinueAsNewRefusal(
          `${what}: successor runId ${successorRunId} already exists and is not this run's continuation (status ${existing.status}) — refusing to adopt it; no successor started`,
        );
      }
      // Crash/re-dispatch: the one successor already
      // exists; journal the link if the crash took it.
      if (!this.journal(runId).some((e) => e.event === "continued-as-new" && e.trapId === trapId)) {
        this.journalEvent(runId, {
          event: "continued-as-new",
          runId,
          trapId,
          successorRunId,
          generation,
          workflow: existing.workflowPath,
          carriedStateKeys: Object.keys(existing.carriedRunState ?? {}).sort(),
        });
      }
      return { op: "continueAsNew", successorRunId, generation, workflow: existing.workflowPath };
    }
    const parentWorkflowPath =
      parent?.workflowPath ??
      this.workflowPaths.get(runId) ??
      this.registry.get(runId)?.workflowPath;
    if (!parentWorkflowPath) {
      throw new ContinueAsNewRefusal(
        `${what}: no workflow path recorded for this run — a continue-as-new parent must be a submitted run; no successor started`,
      );
    }
    let successorWorkflowPath: string;
    if (arg.workflow !== undefined) {
      if (typeof arg.workflow !== "string" || !arg.workflow) {
        throw new ContinueAsNewRefusal(
          `${what}: workflow must be a non-empty string literal path (got ${JSON.stringify(arg.workflow) ?? String(arg.workflow)}); no successor started`,
        );
      }
      successorWorkflowPath = path.resolve(path.dirname(parentWorkflowPath), arg.workflow);
    } else {
      // Same workflow, re-frozen as it stands now: edits
      // since submit are picked up by the successor.
      successorWorkflowPath = path.resolve(parentWorkflowPath);
    }
    if (!fs.existsSync(successorWorkflowPath) || !fs.statSync(successorWorkflowPath).isFile()) {
      throw new ContinueAsNewRefusal(
        `${what}: successor workflow ${successorWorkflowPath} does not exist — the successor file must exist when continueAsNew runs; no successor started`,
      );
    }
    let merged: SearchAttributes;
    try {
      const override =
        arg.searchAttributes !== undefined
          ? validateSearchAttributeUpsert(arg.searchAttributes, what)
          : { set: {}, deleteKeys: [] };
      merged = applySearchAttributeUpsert(this.searchAttributesFor(runId), override, what);
    } catch (e) {
      if (e instanceof SearchAttributeRefusal) {
        throw new ContinueAsNewRefusal(e.message);
      }
      throw e;
    }
    // State carried across the rollover (next-slices
    // 2026-12-23 slice 5): the spec's runState replaces the
    // document, absent carries this run's current document
    // (held-state edits included — runStateFor reads fresh).
    // A garbage replacement refuses named before anything is
    // enqueued. The document rides the successor's queue
    // entry (atomic with the enqueue); keys only are
    // journaled on the link event, never values.
    let carriedRunState: RunState;
    if (arg.runState !== undefined) {
      try {
        carriedRunState = validateRunState(arg.runState, what);
      } catch (e) {
        if (e instanceof StateEditRefusal) {
          throw new ContinueAsNewRefusal(`${e.message}; no successor started`);
        }
        throw e;
      }
    } else {
      carriedRunState = this.runStateFor(runId);
    }
    const carriedStateKeys = Object.keys(carriedRunState).sort();
    const attribution = this.runAttribution(runId);
    let submitted: { status: string };
    try {
      submitted = this.submit(successorWorkflowPath, {
        runId: successorRunId,
        input: arg.input,
        adapter: parent?.adapter ?? this.adapter.name,
        ...(attribution?.launchedBy ? { launchedBy: attribution.launchedBy } : {}),
        ...(attribution?.owner ? { owner: attribution.owner } : {}),
        ...(parent?.keep ? { keep: true } : {}),
        ...(typeof parent?.priority === "number" ? { priority: parent.priority } : {}),
        ...(parent?.costBudget ? { costBudget: parent.costBudget } : {}),
        // Group inherited WITHOUT cancel-in-progress: the
        // successor must never supersede its own parent.
        ...(parent?.concurrencyGroup ? { concurrencyGroup: parent.concurrencyGroup } : {}),
        ...(Object.keys(merged).length ? { searchAttributes: merged } : {}),
        // Slice 6: the successor inherits the durability
        // tradeoff — it is the same logical run rolled over.
        ...(parent?.durability ? { durability: parent.durability } : {}),
        continuedFrom: { runId, trapId, generation },
        ...(carriedStateKeys.length ? { carriedRunState } : {}),
      });
    } catch (e) {
      throw new ContinueAsNewRefusal(
        `${what}: successor ${successorRunId} (${successorWorkflowPath}) could not start: ${e instanceof Error ? e.message : String(e)} — no successor enqueued`,
      );
    }
    void submitted;
    this.journalEvent(runId, {
      event: "continued-as-new",
      runId,
      trapId,
      successorRunId,
      generation,
      workflow: successorWorkflowPath,
      carriedStateKeys,
    });
    return { op: "continueAsNew", successorRunId, generation, workflow: successorWorkflowPath };
  }

  /** Visibility query over runs (slice 19 attributes +
   * next-slices 2026-12-23 slice 4 indexed fields) —
   * `agentts search --attr k=v [--status S] [--workflow W]
   * [--min-cost N] [--max-cost N] [--older-than D]
   * [--younger-than D]`. Derived entirely from durable
   * records (latest queue entry per runId, enqueue order;
   * recorded cost from the run journal), so a fresh process
   * over runs a killed driver left returns the same matches.
   * Drives and writes nothing; namespace-scoped (slice 20:
   * search never crosses the boundary). Predicates and field
   * bounds AND together; a keyword-list attribute matches on
   * containment. A malformed/conflicting query refuses named
   * (VisibilityQueryRefusal) before anything is searched.
   * costTokens is the recorded token cost, or null when no
   * trap reported/declared one — unknown is never 0, and any
   * cost bound excludes unknown-cost runs. ageMs is now minus
   * the recorded enqueuedAt, or null when that does not parse
   * (any age bound excludes it). An empty match set is an
   * explicit empty array, not an error. */
  searchRuns(
    predicates: SearchPredicate[],
    opts: VisibilityQuery = {},
  ): Array<{
    runId: string;
    namespace: string;
    status: string;
    workflow: string;
    searchAttributes: SearchAttributes;
    enqueuedAt: string;
    ageMs: number | null;
    costTokens: number | null;
    continuedFrom: ContinuedFromProvenance | null;
  }> {
    const query = validateVisibilityQuery(opts, "search");
    const nowMs = query.nowMs ?? Date.now();
    const latestByRun = new Map<string, QueueEntry>();
    for (const e of this.readQueue()) latestByRun.set(e.runId, e);
    const out = [...latestByRun.values()]
      // Slice 20: search never crosses the boundary.
      .filter((e) => this.inNamespace(e))
      .filter((e) => matchesSearchAttributes(e.searchAttributes, predicates))
      .map((e) => {
        const enqueuedMs = Date.parse(e.enqueuedAt);
        const usage = this.runCostUsage(e.runId);
        return {
          runId: e.runId,
          namespace: namespaceOf(e),
          status: e.status,
          workflow: e.workflowPath,
          searchAttributes: { ...(e.searchAttributes ?? {}) },
          enqueuedAt: e.enqueuedAt,
          ageMs: Number.isFinite(enqueuedMs) ? nowMs - enqueuedMs : null,
          costTokens:
            usage.tokensReportedTraps + usage.tokensDeclaredTraps > 0
              ? usage.tokens
              : null,
          continuedFrom: e.continuedFrom ?? null,
        };
      })
      .filter((r) =>
        matchesVisibilityQuery(
          {
            status: r.status,
            workflowPath: r.workflow,
            costTokens: r.costTokens,
            ageMs: r.ageMs,
          },
          query,
        ),
      );
    return query.limit !== undefined ? out.slice(0, query.limit) : out;
  }

  /** CLI artifact verbs (slice 16): list every artifact's
   * latest ref (corrupt files named, never hidden), read one
   * by name (latest or pinned version, with provenance), and
   * put untyped JSON by name (producer typeName null — a
   * workflow get still enforces its extracted type). */
  listArtifacts(): ReturnType<typeof listArtifacts> {
    return listArtifacts(this.stateDir, this.namespace);
  }

  getArtifact(name: string, version?: number): {
    name: string;
    version: number;
    hash: string;
    typeName: string | null;
    producerRunId: string | null;
    putAt: string;
    value: unknown;
  } {
    const { version: v } = getArtifactVersion(this.stateDir, name, version, this.namespace);
    return {
      name,
      version: v.version,
      hash: v.hash,
      typeName: v.typeName,
      producerRunId: v.producerRunId,
      putAt: v.putAt,
      value: v.value,
    };
  }

  putArtifact(name: string, value: unknown): ArtifactRef {
    const clean = toJsonValue(value, `artifact "${name}" value`);
    const ref = this.withQueueLock(() =>
      storePutArtifact(this.stateDir, name, clean, {}, this.namespace),
    );
    const { idempotent: _idempotent, ...artifactRef } = ref;
    return artifactRef;
  }

  /**
   * BRA-211 + BRA-50: resolve a job trap's dispatch target. The
   * host is the only layer that knows the run's owner (the
   * registry entry, stamped at start, or the queue entry via
   * runAttribution), so resolution lives here, in the job-trap
   * path, before the adapter enqueues — never in the adapter,
   * never on the server as a decision. The one exception to
   * "never on the server": a NAME resolves through the server's
   * registry (GET /names/:name) because the registry is
   * server-owned state — the host still makes the decision (the
   * lookup, the refusal, the journal event) at enqueue; the
   * server only serves the record. The lookup is synchronous
   * (httpGetSync, spawnSync curl — the same sync mechanism
   * MuseAdapter.answer() already uses) because resolveAnswer
   * runs inside the sync drive loop and cannot await.
   *
   * - No `target` and no `targetName` on the arg: untargeted,
   *   today's behavior — the arg passes through unchanged, no
   *   event, no tag.
   * - `target: "owner"`: the pseudo-name resolves to the run's
   *   `owner` field — the session that executes and drives the run,
   *   NOT `launchedBy` (owner and launcher are different fields;
   *   the Director launches with owner set to the lead). The
   *   resolution is re-derived from the run on EVERY dispatch
   *   (nothing is cached on the run, and no value is ever adopted
   *   from a stale record), journaled as `job-owner-resolved`
   *   (runId, trapId, the resolved session), and carried on the
   *   trap arg as `targetSession` so the enqueueing adapter stamps
   *   it on the Job record — the owner tag on the shared queue,
   *   which BRA-160's enforcement reads. A run with no `owner`
   *   recorded refuses loudly: an owner-targeted job from it has
   *   nowhere to go, and there is NO fallback to `launchedBy` (a
   *   fallback would let the Director own by accident).
   * - `targetName: <name>` (BRA-50, Design 1): the name resolves
   *   through the registry to the session that currently holds
   *   the agent, journaled as `job-name-resolved` (runId, trapId,
   *   targetName, targetSession) and carried on the trap arg as
   *   `targetSession`. After resolution the job is an ordinary
   *   owner-tagged job — every downstream rule applies unchanged.
   *   An unknown name — or a closed name — is refused loudly at
   *   enqueue and enqueues nothing; a dark name still resolves
   *   to its last-seen session (the job waits tagged to it, not
   *   silently re-routed — the dead-owner trigger covers it, and
   *   GET /names/:name is where the silence is named). A
   *   malformed targetName, or `target` and `targetName`
   *   together, are refused loudly — one dispatch target per job.
   * - Any other `target` value: refused loudly — a named agent
   *   is `targetName`, never a `target` value.
   *
   * The direct adapter runs the job in-process and ignores the tag,
   * and the mock adapter canned-answers it — in both cases the
   * resolution is still recorded in the journal; there is no
   * dispatch choice to enforce there, and no second enforcement
   * path is built. This issue records the tag; BRA-160 enforces it.
   */
  private resolveJobTarget(runId: string, trapId: string, arg: any): any {
    const target = arg?.target;
    const targetName = arg?.targetName;
    if (targetName !== undefined && targetName !== null) {
      if (typeof targetName !== "string" || targetName === "") {
        throw new Error(
          `job trap ${trapId} for run ${runId} has a malformed targetName — it must be a non-empty name string`,
        );
      }
      if (target !== undefined && target !== null) {
        throw new Error(
          `job trap ${trapId} for run ${runId} names both target "${target}" and targetName "${targetName}" — one dispatch target per job`,
        );
      }
      const session = this.resolveNamedAgentSession(runId, trapId, targetName);
      this.journalEvent(runId, {
        event: "job-name-resolved",
        runId,
        trapId,
        targetName,
        targetSession: session,
      });
      return { ...arg, targetSession: session };
    }
    if (target === undefined || target === null) return arg;
    if (target !== "owner") {
      throw new Error(
        `job trap ${trapId} for run ${runId} targets "${target}" — only "owner" is a target (a named agent is targetName, BRA-50 — never a target value)`,
      );
    }
    const owner = this.runAttribution(runId)?.owner;
    if (!owner) {
      throw new Error(
        `job trap ${trapId} for run ${runId} targets "owner" but the run has no owner recorded — submit with --owner <session> (the Director launches with owner set to the lead); there is no fallback to launchedBy, so a run with no owner cannot use owner-targeting`,
      );
    }
    this.journalEvent(runId, {
      event: "job-owner-resolved",
      runId,
      trapId,
      target: "owner",
      targetSession: owner,
    });
    return { ...arg, targetSession: owner };
  }

  /**
   * BRA-50: resolve one registry name to its current session.
   * The host reads the server's name registry (GET /names/:name)
   * and returns the session the name resolves to right now. An
   * unknown name (404) or a closed name (404, named as closed)
   * is refused loudly — the run fails at the job trap and
   * enqueues nothing. A transport failure throws loudly too
   * (httpGetSync names the server); there is no fallback
   * session — a name that cannot be read cannot be routed.
   */
  private resolveNamedAgentSession(runId: string, trapId: string, name: string): string {
    const url = `${workerServerUrl()}/names/${encodeURIComponent(name)}?namespace=${encodeURIComponent(this.namespace)}`;
    let res;
    try {
      res = httpGetSync(url);
    } catch (e) {
      throw new Error(
        `job trap ${trapId} for run ${runId} names agent "${name}" but the name registry could not be read (${e instanceof Error ? e.message : String(e)})`,
      );
    }
    if (res.status === 200) {
      const session = (res.body as any)?.name?.ownerSession;
      if (typeof session !== "string" || session === "") {
        throw new Error(
          `job trap ${trapId} for run ${runId} names agent "${name}" but the registry returned no session`,
        );
      }
      return session;
    }
    const detail = (res.body as any)?.error ?? `HTTP ${res.status}`;
    throw new Error(`job trap ${trapId} for run ${runId} names agent "${name}" — ${detail}`);
  }

  // ------------------------------------------------- run/call (BRA-105)
  //
  // Form B sub-workflows (BRA-52 Q2): a parent workflow calls a
  // sub-workflow by file path, and the sub-workflow's result IS the
  // trap result. The five mechanics, as implemented:
  //
  // (1) Trap mechanics — a NEW trap type, "run". The parent suspends
  //     on it (ordinary rc-2 trap suspension) and rides the existing
  //     trap machinery end to end: extractor site (key
  //     `run:<workflow-literal>`), dispatch validation against the
  //     extracted Output schema, deliverResult/deliverThrow resume.
  //     No C core change: trap() is generic over the type string.
  //     The host owns the trap (this case), like sleep/cron — the
  //     adapter never sees it.
  // (2) Where the child executes — same process, same host instance,
  //     driven inline inside the parent's dispatch (the fork-branch
  //     pattern: runOneBranch drives a branch to completion the same
  //     way). Own runId `<trapId>/child`, deterministic from the trap
  //     execution, so a re-dispatch reuses it and never double-
  //     executes the child — the G3 analogue for run traps. Own
  //     journal, own frozen closure, own checkpoint chain: the child
  //     does NOT extend the parent's BRA-90 chain (different
  //     workflow, different heap — a branch shares the parent's
  //     keyframe, a child run starts its own). Parentage is recorded
  //     twice: the parent journal's "run-child" event (durable) and
  //     the child registry entry's parentRunId/parentTrapId (live).
  //     Cancellation propagates down via cancelTree, which walks the
  //     parent's run-child events deepest-first (BRA-40).
  // (3) Freeze — the child's closure is pinned like any run (own
  //     freezeWorkflow at child start), AND the child file is part
  //     of the parent's frozen closure (collectClosureFiles), so the
  //     child source is pinned at parent submit: an edit after
  //     submit cannot change what executes. The child path resolves
  //     against the parent's FROZEN entry directory at dispatch.
  //     The extractor fails loudly at first run when the literal
  //     names a missing file.
  // (4) Return-value channel — the child's result (validated against
  //     the child's entry Output schema by result()) becomes the trap
  //     result, then validated again against the parent's run-site
  //     Output schema by dispatchTrap: two validations, both loud.
  //     (No dispatch-time schema comparison between the two: there
  //     is no deep-equal helper in the tree, and the two validations
  //     already fail loudly on mismatch — after the child ran, which
  //     wastes work but is loud and correct.) A child failure throws
  //     at the call site with the child's error name and message
  //     preserved (catchable by the parent, BRA-40); a child
  //     cancelled with the parent throws CancellationError. A child
  //     held at a gate holds the parent at the run trap (HOLD); a
  //     later drive re-dispatches (same child runId) and resumes the
  //     child from its blob. A host-level failure driving the child
  //     (DriveCapError, missing schema) propagates as a host error
  //     and fails the parent loudly — it is not catchable, same as
  //     the parent's own drive cap.
  // (5) Signature — run<Input, Output>({ workflow, input }): the
  //     workflow path MUST be a string literal (same rule as job's
  //     spec literal); relative paths resolve against the parent
  //     workflow's directory, absolute paths as-is.
  //
  // Why inline instead of a queued child run: the child rides the
  // parent's drive (submit → runQueue → result works end to end
  // with no new queue plumbing), and re-dispatch/resume fall out of
  // the existing G3 + blob machinery. A queued child would need
  // parent linkage on queue entries, a delivery step, and
  // cross-process registry handling for no benefit at this scale.

  /**
   * Resolve a "run" trap: run the child workflow to a settled
   * outcome and return its result as the trap answer. Returns HOLD
   * when the child is still suspended (held at a gate) — the parent
   * stays suspended at the run trap and a later drive re-dispatches.
   */
  private resolveRunTrap(
    parentRunId: string,
    trapId: string,
    arg: any,
  ): TrapAnswer | typeof HOLD {
    const workflow = arg?.workflow;
    if (typeof workflow !== "string" || !workflow) {
      throw new Error(
        `run trap ${trapId}: arg.workflow must be a non-empty string (got ${JSON.stringify(workflow)}) — write run<...>({ workflow: "./child.ts", input: ... })`,
      );
    }
    // Slice 7: a ref: literal calls a published workflow by
    // pinned ref instead of by path. Resolution reads the
    // registry the parent run recorded (shared across
    // repos), else this Host's registry; the snapshot bytes
    // are verified before anything starts. Unpinned /
    // unknown / corrupt refs and declared-input mismatches
    // throw catchably at the call site, named, with no
    // child started — the parent decides, like a child
    // failure.
    let refRecord: WorkflowRefRecord | null = null;
    let refRegistryDir: string | undefined;
    let childAbs: string;
    if (isWorkflowRefLiteral(workflow)) {
      const parentEntry = this.latestQueueEntry(this.readQueue(), parentRunId);
      refRegistryDir = this.workflowRegistryDirFor(parentEntry?.workflowRegistryDir);
      let resolved;
      try {
        resolved = resolveWorkflowRef(
          refRegistryDir,
          this.namespace,
          workflow.slice("ref:".length),
          `run trap ${trapId}`,
        );
      } catch (e) {
        if (e instanceof WorkflowRefRefusal) {
          return { throw: { name: "WorkflowRefRefusal", message: e.message } };
        }
        throw e;
      }
      refRecord = resolved.record;
      childAbs = resolved.entryPath;
      if (refRecord.inputSchema != null) {
        let cleanInput: unknown;
        try {
          cleanInput = arg.input === undefined ? undefined : toJsonValue(arg.input, "input");
        } catch (e) {
          return {
            throw: {
              name: "WorkflowRefRefusal",
              message: `workflow ref ${refRecord.ref} refused: input is not JSON-clean (${e instanceof Error ? e.message : String(e)}) — no child started`,
            },
          };
        }
        const issues = this.validator.validate(cleanInput, refRecord.inputSchema);
        if (issues.length) {
          return {
            throw: {
              name: "WorkflowRefRefusal",
              message: `workflow ref ${refRecord.ref} refused: input does not match the declared input schema for ${refRecord.ref}: ${formatSchemaIssues(issues)} — no child started`,
            },
          };
        }
      }
    } else {
      const parentFrozen = this.frozenFor(parentRunId);
      if (!parentFrozen) {
        throw new Error(
          `run trap ${trapId}: no frozen copy for parent run ${parentRunId} — a run/call parent must be submitted (frozen) before it can start a child`,
        );
      }
      childAbs = path.resolve(path.dirname(parentFrozen.entryPath), workflow);
      if (!fs.existsSync(childAbs)) {
        throw new Error(
          `run trap ${trapId}: child workflow ${JSON.stringify(workflow)} not found in the parent's frozen closure (resolved ${childAbs}) — the child file must exist when the parent run is submitted; it is pinned with the parent's frozen closure (BRA-71)`,
        );
      }
    }
    // Slice 7: a ref child's result must satisfy the
    // declared output schema before it crosses back into
    // the parent — a mismatch throws catchably, named,
    // never delivered as an in-contract value.
    const refOutputThrow = (output: unknown): { name: string; message: string } | null => {
      if (!refRecord || refRecord.outputSchema == null) return null;
      const issues = this.validator.validate(output, refRecord.outputSchema);
      if (!issues.length) return null;
      return {
        name: "WorkflowRefRefusal",
        message: `workflow ref ${refRecord.ref} output mismatch: result does not match the declared output schema for ${refRecord.ref}: ${formatSchemaIssues(issues)}`,
      };
    };
    const childRunId = `${trapId}/child`;
    // Slice 13: a parentClosePolicy in the spec detaches the
    // child as its own queued run under that policy; the trap
    // returns a ChildHandle at once and the parent may close
    // while the child is live (applyParentClosePolicy honors the
    // policy then). A garbage policy is refused named here too —
    // a direct trap() call bypasses agentts.ts run()'s check.
    const policy = validateParentClosePolicy(arg?.parentClosePolicy, trapId);
    if (policy !== undefined) {
      return {
        value: this.startDetachedChild(parentRunId, trapId, workflow, childAbs, childRunId, arg.input, policy, refRecord, refRegistryDir),
      };
    }
    // Re-freeze is content-addressed and idempotent: a re-dispatch
    // in a fresh process restores the child's frozen closure and
    // extraction (frozenCopies), so the child can be resumed from
    // its blob without ever re-running from scratch.
    const frozen = this.freezeWorkflow(childAbs);
    this.frozenCopies.set(childRunId, frozen);
    const outcome = this.childOutcome(childRunId);
    if (outcome) {
      if (outcome.state === "done") {
        const bad = refOutputThrow(outcome.output);
        return bad ? { throw: bad } : { value: outcome.output };
      }
      return { throw: this.childThrow(childRunId, workflow, outcome.error) };
    }
    const started =
      this.registry.get(childRunId) !== undefined ||
      this.finished.get(childRunId) !== undefined ||
      this.journal(childRunId).length > 0;
    if (!started) {
      this.journalEvent(parentRunId, {
        event: "run-child",
        runId: parentRunId,
        trapId,
        childRunId,
        workflow,
        childPath: childAbs,
        ...(refRecord ? { workflowRef: refRecord.ref, workflowRefHash: refRecord.hash } : {}),
      });
      this.startChildRun(childAbs, childRunId, parentRunId, trapId, arg.input);
    }
    const rc = this.driveToCompletion(childRunId);
    const after = this.childOutcome(childRunId);
    if (after) {
      if (after.state === "done") {
        const bad = refOutputThrow(after.output);
        return bad ? { throw: bad } : { value: after.output };
      }
      return { throw: this.childThrow(childRunId, workflow, after.error) };
    }
    // Still suspended — the child is held (a gate). Hold the parent
    // at the run trap; a later drive re-dispatches (same child
    // runId) and resumes the child from its blob.
    if (rc !== 2 && rc !== 3) {
      throw new Error(
        `run trap ${trapId}: child run ${childRunId} stopped with rc ${rc} but has no recorded outcome — see the child journal`,
      );
    }
    return HOLD;
  }

  /**
   * Start a DETACHED child run (slice 13): enqueue the child as
   * its own queued run under a parent-close policy and return
   * the ChildHandle immediately — the parent continues and may
   * close while the child is live. The child goes through the
   * ordinary submit path (freeze from the parent's frozen
   * closure copy, input validation against the child's entry
   * contract, trap pin, budget check), inherits the parent's
   * launchedBy/owner/adapter (the tree is owned by the same
   * sessions, like a synchronous child), and carries its
   * provenance on its queue entry — the durable record
   * applyParentClosePolicy reads at parent close, in whatever
   * process that happens.
   *
   * Exactly-once: the child runId is the deterministic
   * `<trapId>/child`, so a parent re-dispatch (crash between
   * enqueue and trap-result journal, resume, replay of the
   * dispatch) finds the existing queue entry and returns its
   * handle instead of starting a second child. An existing
   * entry that is NOT this parent's detached child (runId
   * collision with a hand-submitted run, or a different policy)
   * is refused named — never silently adopted.
   */
  private startDetachedChild(
    parentRunId: string,
    trapId: string,
    workflow: string,
    childAbs: string,
    childRunId: string,
    input: unknown,
    policy: ParentClosePolicy,
    refRecord: WorkflowRefRecord | null = null,
    refRegistryDir?: string,
  ): { childRunId: string; workflow: string; parentClosePolicy: ParentClosePolicy; status: string } {
    const existing = this.latestQueueEntry(this.readQueue(), childRunId);
    if (existing) {
      const prov = existing.child;
      if (!prov || prov.parentRunId !== parentRunId || prov.parentTrapId !== trapId) {
        throw new Error(
          `run trap ${trapId}: detached child runId ${childRunId} already exists and is not this parent's child (status ${existing.status}) — refusing to adopt it; nothing started`,
        );
      }
      if (prov.parentClosePolicy !== policy) {
        throw new Error(
          `run trap ${trapId}: detached child ${childRunId} was already started with parentClosePolicy "${prov.parentClosePolicy}", not "${policy}" — the policy is fixed at start; nothing started`,
        );
      }
      return { childRunId, workflow, parentClosePolicy: policy, status: existing.status };
    }
    // Depth cap: the parent's own child depth + 1. A top-level
    // parent is depth 0. Checked before submit — a refused
    // spawn starts nothing.
    const parentEntry = this.latestQueueEntry(this.readQueue(), parentRunId);
    const depth = (parentEntry?.child?.depth ?? 0) + 1;
    if (depth > MAX_CHILD_DEPTH) {
      throw new Error(
        `run trap ${trapId}: detached child depth cap ${MAX_CHILD_DEPTH} reached (parent ${parentRunId} is depth ${depth - 1}) — nothing started; a workflow is spawning itself`,
      );
    }
    const attribution = this.runAttribution(parentRunId);
    const submitted = this.submit(childAbs, {
      runId: childRunId,
      input,
      adapter: parentEntry?.adapter ?? this.adapter.name,
      ...(attribution?.launchedBy ? { launchedBy: attribution.launchedBy } : {}),
      ...(attribution?.owner ? { owner: attribution.owner } : {}),
      // Slice 6: a detached child inherits the parent's
      // durability tradeoff (sync children inherit through
      // the root journal mode).
      ...(parentEntry?.durability ? { durability: parentEntry.durability } : {}),
      child: {
        parentRunId,
        parentTrapId: trapId,
        workflow,
        parentClosePolicy: policy,
        depth,
      },
      // Slice 7: a detached ref child carries the ref
      // provenance (declared schemas settle-checked on its
      // own queue entry) + the shared registry it resolved
      // from, so its own ref: children resolve the same way.
      ...(refRecord
        ? {
            workflowRef: {
              ref: refRecord.ref,
              name: refRecord.name,
              version: refRecord.version,
              hash: refRecord.hash,
              inputSchema: refRecord.inputSchema,
              outputSchema: refRecord.outputSchema,
            },
          }
        : {}),
      ...(refRegistryDir &&
      refRegistryDir !== path.join(this.stateDir, "workflow-refs")
        ? { workflowRegistryDir: refRegistryDir }
        : {}),
    });
    // A distinct event name on purpose: "run-child" is the
    // synchronous-child record cancelTree / hasHeldChildRun /
    // heldChildGate walk — a detached child must NOT be
    // tree-cancelled or hold its parent. The queue provenance
    // above is the source of truth; this is the parent-journal
    // record.
    this.journalEvent(parentRunId, {
      event: "run-child-detached",
      runId: parentRunId,
      trapId,
      childRunId,
      workflow,
      childPath: childAbs,
      parentClosePolicy: policy,
      depth,
    });
    return { childRunId, workflow, parentClosePolicy: policy, status: submitted.status };
  }

  /**
   * Apply the parent-close policy to every detached child of a
   * parent that just closed (slice 13). Called at every parent
   * terminal transition: runQueue's done/failed/cancelled flip,
   * cancelWorkflowRun, a concurrency-group supersede, and the
   * runQueue reconcile pass (a parent that closed in a process
   * that died before applying — the policy is still honored,
   * cross-shift). Exactly-once per child: the action and the
   * parentClosed marker land in the same queue write under the
   * queue lock, so a second application (or a racing process)
   * finds the marker and does nothing.
   *
   * Per policy, for a still-live child:
   *   terminate — flip to cancelled hard (BRA-211 flag), named
   *     reason, park records dropped, run-cancelled journal +
   *     event; the child never drives again and no cleanup
   *     runs. Its own detached children then get THEIR policies
   *     applied (the child has now closed too), recursively.
   *   request-cancel — record cancelRequested; delivery into
   *     the workflow happens at the child's next queue drive
   *     (deliverCancelRequest), catchable for cleanup. A child
   *     that never started (queued, no registry entry) has
   *     nothing to clean up and is cancelled outright, named.
   *   abandon — untouched; it drives to its own outcome.
   * A child already terminal is recorded already-terminal —
   * a settled report is never rewritten.
   * Returns one named outcome per child acted on.
   */
  applyParentClosePolicy(
    parentRunId: string,
    parentStatus: string,
  ): { childRunId: string; policy: ParentClosePolicy; action: string }[] {
    type Planned = {
      entry: QueueEntry;
      policy: ParentClosePolicy;
      action: "terminated" | "cancel-requested" | "abandoned" | "already-terminal";
      previousStatus: string;
      reason: string;
    };
    const planned: Planned[] = this.withQueueLock(() => {
      const q = this.readQueue();
      const out: Planned[] = [];
      const seen = new Set<string>();
      // Latest entry per runId only (defect 25): scan backwards,
      // first sighting of a runId is its live/latest entry.
      for (let i = q.length - 1; i >= 0; i--) {
        const e = q[i];
        if (seen.has(e.runId)) continue;
        seen.add(e.runId);
        const prov = e.child;
        if (!prov || prov.parentRunId !== parentRunId || prov.parentClosed) continue;
        const policy = prov.parentClosePolicy;
        const previousStatus = e.status;
        let action: Planned["action"];
        let reason: string;
        if (e.status === "done" || e.status === "failed" || e.status === "cancelled") {
          action = "already-terminal";
          reason = `parent ${parentRunId} closed (${parentStatus}); child already ${e.status} — policy "${policy}" needed no action`;
        } else if (policy === "abandon") {
          action = "abandoned";
          reason = `parent ${parentRunId} closed (${parentStatus}); child abandoned per parentClosePolicy — it drives to its own outcome`;
        } else if (policy === "terminate") {
          action = "terminated";
          reason = `parent ${parentRunId} closed (${parentStatus}); child terminated per parentClosePolicy "terminate"`;
          e.status = "cancelled";
          e.cancelReason = reason;
          delete e.costPark;
          delete e.budgetHold;
          delete e.heartbeatPark;
          delete e.cancelRequested;
        } else {
          // request-cancel
          reason = `parent ${parentRunId} closed (${parentStatus}); cancellation requested per parentClosePolicy "request-cancel"`;
          const started = this.registry.get(e.runId);
          if (e.status === "queued" && (!started || (started.rc !== 2 && started.rc !== 3))) {
            // Never started: no workflow code has run, nothing
            // to clean up — cancel outright, named as such.
            action = "terminated";
            reason += " — child never started, cancelled outright (nothing to clean up)";
            e.status = "cancelled";
            e.cancelReason = reason;
            delete e.costPark;
            delete e.budgetHold;
            delete e.heartbeatPark;
          } else {
            action = "cancel-requested";
            e.cancelRequested = {
              reason,
              trigger: "parent-close-request-cancel",
              requestedBy: parentRunId,
              at: new Date().toISOString(),
            };
          }
        }
        prov.parentClosed = { parentStatus, action, at: new Date().toISOString() };
        out.push({ entry: e, policy, action, previousStatus, reason });
      }
      if (out.length) this.writeQueue(q);
      return out.reverse();
    });
    // Journals + events after the queue write (the flag/marker
    // is the contract; the journal is the named record), then
    // recursion for children this application closed.
    for (const p of planned) {
      this.journalEvent(parentRunId, {
        event: "parent-close-policy",
        runId: parentRunId,
        childRunId: p.entry.runId,
        parentClosePolicy: p.policy,
        action: p.action,
        parentStatus,
        childPreviousStatus: p.previousStatus,
        reason: p.reason,
      });
      if (p.action === "terminated") {
        this.journalEvent(p.entry.runId, {
          event: "run-cancelled",
          runId: p.entry.runId,
          reason: p.reason,
          trigger: p.policy === "terminate" ? "parent-close-terminate" : "parent-close-request-cancel",
          parentRunId,
          previousStatus: p.previousStatus,
          ...(p.entry.launchedBy ? { launchedBy: p.entry.launchedBy } : {}),
          ...(p.entry.owner ? { owner: p.entry.owner } : {}),
        });
        this.notifyEvent("run-cancelled", {
          runId: p.entry.runId,
          detail: { reason: p.reason, trigger: "parent-close", parentRunId },
        });
      } else if (p.action === "cancel-requested") {
        this.journalEvent(p.entry.runId, {
          event: "cancel-requested",
          runId: p.entry.runId,
          reason: p.reason,
          trigger: "parent-close-request-cancel",
          parentRunId,
          previousStatus: p.previousStatus,
        });
      }
    }
    for (const p of planned) {
      if (p.action === "terminated") {
        // The child has closed too — its detached children get
        // their policies now, not at some later reconcile.
        this.applyParentClosePolicy(p.entry.runId, "cancelled");
      }
    }
    return planned.map((p) => ({ childRunId: p.entry.runId, policy: p.policy, action: p.action }));
  }

  /**
   * Reconcile parent-close policies (slice 13): any detached
   * child whose parent is terminal but whose policy was never
   * applied (the closing process died between the parent's
   * terminal flip and the application, or the parent was
   * cancelled by a path that predates the record) gets it
   * applied now. runQueue calls this before driving, so the
   * policy is honored cross-shift with no polling daemon.
   * Idempotent — parentClosed markers make re-runs no-ops.
   */
  reconcileParentClosePolicies(): { childRunId: string; policy: ParentClosePolicy; action: string }[] {
    const q = this.readQueue();
    const latest = new Map<string, QueueEntry>();
    for (const e of q) latest.set(e.runId, e);
    const parents = new Map<string, string>();
    for (const e of latest.values()) {
      if (!e.child || e.child.parentClosed) continue;
      if (!this.inNamespace(e)) continue; // slice 20
      const parent = latest.get(e.child.parentRunId);
      if (parent && (parent.status === "done" || parent.status === "failed" || parent.status === "cancelled")) {
        parents.set(parent.runId, parent.status);
      }
    }
    const out: { childRunId: string; policy: ParentClosePolicy; action: string }[] = [];
    for (const [parentRunId, status] of parents) {
      out.push(...this.applyParentClosePolicy(parentRunId, status));
    }
    return out;
  }

  /**
   * Deliver a pending cooperative cancellation request into a
   * run (slice 13): the CancellationError lands at the run's
   * suspended trap via cancelTree — catchable, so cleanup code
   * (and its traps, driven to completion here) runs; a child
   * that catches and returns finishes DONE, one that lets it
   * propagate ends CANCELLED (not failed — it was asked to
   * stop), one whose cleanup holds at a gate stays HELD with
   * the request cleared (delivered once; answering the gate
   * resumes the cleanup). A run with no suspended slice is
   * cancelled outright. Terminal outcomes journal, notify,
   * ledger, and apply the run's own children's parent-close
   * policies, exactly like a runQueue terminal flip.
   */
  private async deliverCancelRequest(entry: QueueEntry): Promise<void> {
    const runId = entry.runId;
    const request = entry.cancelRequested;
    if (!request) return;
    const prevAdapter = this.adapter;
    let finalStatus: "done" | "cancelled" | "held" | "failed";
    let finalError: string | undefined;
    try {
      this.adapter = await this.adapterForEntry(entry);
      const suspended = this.registry.get(runId);
      if (!suspended || (suspended.rc !== 2 && suspended.rc !== 3)) {
        finalStatus = "cancelled";
        finalError = request.reason;
      } else {
        this.ensureExtraction(runId);
        // A gate answer queued before the request must not be
        // consumed by a cleanup gate later — cancellation wins
        // over the pending answer, and the stale answer is
        // dropped named, never delivered to the wrong trap.
        const stale = this.readGateAnswers(runId);
        if (stale.length) {
          this.writeGateAnswers(runId, []);
          this.journalEvent(runId, {
            event: "cancel-requested",
            runId,
            reason: `dropped ${stale.length} queued gate answer(s) — cancellation delivery supersedes them`,
            trigger: request.trigger,
          });
        }
        this.pendingGate.delete(runId);
        // Delivery shape matters: a trap-suspended run gets the
        // CancellationError as a THROW at its suspended trap
        // (deliverThrow), not the C host's sticky cancel — so
        // cleanup code after the catch can still trap (exec /
        // job / gate), Temporal's disconnected-context cleanup.
        // The sticky cancelTree path would refuse every later
        // trap with the same CancellationError and make cleanup
        // impossible. A combinator-suspended run (rc 3) has no
        // single trap to throw at: cancelTree delivers into the
        // branches, sticky — cleanup there is non-trap code.
        let rc: number;
        if (suspended.rc === 2 && suspended.kind === "trap") {
          rc = this.deliverThrow(runId, {
            name: "CancellationError",
            message: request.reason,
          });
          this.journalEvent(runId, {
            event: "cancel-delivered",
            runId,
            reason: request.reason,
            trigger: request.trigger,
            delivery: "throw-at-trap",
          });
        } else {
          const cancelled = this.cancelTree(runId, request.reason, request.trigger);
          this.journalEvent(runId, {
            event: "cancel-delivered",
            runId,
            reason: request.reason,
            trigger: request.trigger,
            delivery: "cancel-tree",
            cancelled,
          });
          rc = this.registry.get(runId)?.rc ?? 1;
        }
        if (rc === 2 || rc === 3) {
          // Cleanup suspended at a trap: drive it — cleanup
          // traps dispatch normally until done/held.
          rc = this.driveToCompletion(runId);
        }
        if (this.pendingGate.has(runId) || this.pendingCostPark.has(runId) || this.pendingHeartbeatPark.has(runId) || this.hasHeldChildRun(runId)) {
          finalStatus = "held";
        } else if (rc === 0) {
          finalStatus = "done";
        } else {
          finalStatus = "cancelled";
          finalError = request.reason;
        }
      }
    } catch (e) {
      finalStatus = "failed";
      finalError = e instanceof Error ? e.message : String(e);
    } finally {
      this.adapter = prevAdapter;
    }
    this.updateQueueEntry(runId, (e) => {
      delete e.cancelRequested;
      if (e.status !== "cancelled" || finalStatus === "cancelled") {
        e.status = finalStatus;
      }
      if (finalStatus === "cancelled") e.cancelReason = finalError ?? request.reason;
      if (finalStatus === "failed" && finalError !== undefined) e.error = finalError;
      if (finalStatus === "done" || finalStatus === "cancelled") {
        delete e.costPark;
        delete e.budgetHold;
        delete e.heartbeatPark;
      }
    });
    if (finalStatus === "done") {
      this.notifyEvent("workflow-completed", { runId });
    } else if (finalStatus === "failed") {
      this.notifyEvent("workflow-failed", { runId, detail: { error: finalError ?? null } });
    } else if (finalStatus === "cancelled") {
      this.journalEvent(runId, {
        event: "run-cancelled",
        runId,
        reason: finalError ?? request.reason,
        trigger: request.trigger,
        ...(entry.child ? { parentRunId: entry.child.parentRunId } : {}),
      });
      this.notifyEvent("run-cancelled", {
        runId,
        detail: { reason: finalError ?? request.reason, trigger: request.trigger },
      });
    }
    if (finalStatus === "done" || finalStatus === "failed") {
      recordRunLedger(this.stateDir, {
        runId,
        workflow: entry.workflowPath,
        status: finalStatus,
        adapter: entry.adapter,
        ...(finalError ? { error: finalError } : {}),
      });
    }
    if (finalStatus !== "held") {
      this.applyParentClosePolicy(runId, finalStatus);
    }
  }

  /**
   * Start a child run: freeze + prepare + validate the input +
   * bundle + start the first slice. The sync twin of startRun
   * (which is async only because Bun.build has no sync form — see
   * bundleSync): dispatch is synchronous, so the child bundle is
   * built by shelling out to the same Bun binary with the same
   * flags. The child has no queue entry — it is driven inline by
   * the parent's dispatch, like a fork branch. The caller drives it
   * to completion (driveToCompletion).
   */
  private startChildRun(
    childAbs: string,
    childRunId: string,
    parentRunId: string,
    trapId: string,
    input: unknown,
  ): void {
    const frozen = this.freezeWorkflow(childAbs);
    this.frozenCopies.set(childRunId, frozen);
    this.prepareRun(frozen.entryPath, childRunId);
    const trapPin = this.computeTrapPin(childRunId, this.adapter);
    this.trapPins.set(childRunId, trapPin);
    this.validateAndStoreInput(childRunId, input);
    const driverPath = this.driverFor(childRunId);
    const bundlePath = this.bundleSync(driverPath, `bundle-${prefixFor(childRunId)}.js`);
    this.pinBundle(childRunId, bundlePath);
    // The child inherits the parent's namespace (slice 20);
    // record it before the first slice so the journal start
    // stamp names it (see runNamespaceHints).
    const parentEntryForNs = this.registry.get(parentRunId);
    this.runNamespaceHints.set(
      childRunId,
      parentEntryForNs ? namespaceOf(parentEntryForNs) : this.namespace,
    );
    this.startRunFrom(bundlePath, childRunId);
    const entry = this.registry.get(childRunId);
    if (entry) {
      entry.parentRunId = parentRunId;
      entry.parentTrapId = trapId;
      // BRA-211: a run/call child inherits the launching session
      // and the owner of its parent — the child is part of the
      // parent's tree, so the launching session and the owning
      // session own the whole tree and can cancel it.
      const parentEntry = this.registry.get(parentRunId);
      if (parentEntry?.launchedBy) entry.launchedBy = parentEntry.launchedBy;
      if (parentEntry?.owner) entry.owner = parentEntry.owner;
      // Slice 20: a sync child stays in its parent's namespace.
      const childNs = parentEntry ? namespaceOf(parentEntry) : this.namespace;
      if (childNs !== DEFAULT_NAMESPACE) entry.namespace = childNs;
      else delete entry.namespace;
      this.saveRunEntry(childRunId);
    }
  }

  /**
   * Synchronous bundle build for child runs (dispatch is
   * synchronous and Bun.build has no sync form — Bun.buildSync does
   * not exist). Shells out to the same Bun binary that runs this
   * host, with the same semantics as bundle() (entrypoints, outdir,
   * target bun, naming, sourcemap external), and applies the same
   * output checks. CLI notes: the flag is --entry-naming (the API's
   * `naming` has no CLI twin — --naming is silently ignored and
   * its value parsed as an entry point), and the value flags take
   * `--flag=value` form. One fresh Bun process per child-run start
   * — the cost is paid once per run call, not per trap.
   */
  private bundleSync(entryPath: string, outName: string): string {
    // BRA-94: same cache as bundle() — a child run of the same
    // frozen workflow + input reuses the cached build instead of
    // spawning a fresh Bun process per child-run start. A driver
    // with no key (live path or hand-written) builds every time.
    const key = this.bundleCacheKey(entryPath);
    if (key) {
      const hit = this.lookupBundleCache(key);
      if (hit) return hit;
    }
    const outPath = path.join(this.workdir, outName);
    const r = spawnSync(
      process.execPath,
      ["build", entryPath, `--outdir=${this.workdir}`, "--target=bun", `--entry-naming=${outName}`, "--sourcemap=external"],
      { encoding: "utf8" },
    );
    if (r.status !== 0) {
      throw new Error(`bun build failed for child-run bundle ${outName}: ${(r.stderr ?? "").trim() || "(no stderr)"}`);
    }
    if (!fs.existsSync(outPath)) throw new Error("no bundle output");
    const text = fs.readFileSync(outPath, "utf8");
    if (bundleHasModuleSyntax(text, outPath)) {
      throw new Error(
        `bundle ${outPath} still contains export/import syntax after Bun.build — refusing to run a bundle the C host would eval as a module`,
      );
    }
    // BRA-94: publish the fresh build into the cache (see bundle()).
    if (key) this.publishBundleCache(key, outPath);
    return outPath;
  }

  /** A child run's settled outcome, from the durable record (the
   * finished map in-process, else the journal): done with its
   * validated output, failed with its error string, or null when
   * the child has not settled. The journal path is what makes a
   * re-dispatch in a FRESH process see a child that settled in a
   * previous one (the finished map is in-memory only, and a
   * completed child's run entry file may be gone). */
  private childOutcome(
    childRunId: string,
  ): { state: "done"; output: unknown } | { state: "failed"; error: string } | null {
    const fin = this.finished.get(childRunId);
    if (fin === 0) {
      const r = this.result(childRunId);
      if (r.status === "done" && !r.error) return { state: "done", output: r.output };
      return { state: "failed", error: r.error ?? `child run ${childRunId} completed but its result could not be read` };
    }
    if (fin !== undefined) {
      return { state: "failed", error: this.childFailureMessage(childRunId, `run ${childRunId} exited ${fin}`) };
    }
    const events = this.journal(childRunId);
    if (!events.length) return null;
    const failed = [...events].reverse().find((e) => e.event === "lifecycle" && e.lifecycle === "failed");
    if (failed) {
      const err = (failed as any).error;
      return { state: "failed", error: typeof err === "string" && err ? err : `run ${childRunId} failed` };
    }
    if (events.some((e) => e.event === "lifecycle" && e.lifecycle === "completed")) {
      const r = this.result(childRunId);
      if (r.status === "done" && !r.error) return { state: "done", output: r.output };
      return { state: "failed", error: r.error ?? `child run ${childRunId} completed but its result could not be read` };
    }
    return null;
  }

  /** The child's failure message: the "Name: message" string the C
   * host wrote on the child's failed lifecycle event, else the
   * fallback. */
  private childFailureMessage(childRunId: string, fallback: string): string {
    const events = this.journal(childRunId);
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.event === "lifecycle" && e.lifecycle === "failed" && typeof (e as any).error === "string" && (e as any).error) {
        return (e as any).error;
      }
    }
    return fallback;
  }

  /**
   * The throw payload for a failed child: the child's error name
   * and message PRESERVED (BRA-40: child errors surface at the call
   * site, catchable by the parent — a child that threw
   * CancellationError surfaces as CancellationError, not as a
   * wrapped ChildRunFailed). The message carries the child runId
   * and workflow path for context; a child error with no "Name:
   * message" shape becomes ChildRunFailed.
   */
  private childThrow(childRunId: string, workflow: string, error: string): { name: string; message: string } {
    const m = error.match(/^([A-Za-z_$][A-Za-z0-9_$]*): ([\s\S]*)$/);
    const name = m ? m[1] : "ChildRunFailed";
    const message = m ? m[2] : error;
    return { name, message: `child run ${childRunId} (${workflow}) failed: ${message}` };
  }

  private validationErrorRecord(
    trapId: string,
    phase: "json-clean" | "output",
    attempt: number,
    detail: string,
  ): { name: string; message: string } {
    const stage =
      phase === "json-clean"
        ? "result is not JSON-clean"
        : "output validation failed";
    return {
      name: "ValidationError",
      message: `${stage} for ${trapId} (attempt ${attempt}): ${detail}`,
    };
  }

  private journalValidation(
    runId: string,
    trapId: string,
    phase: "json-clean" | "output",
    attempt: number,
    issues: (JsonIssue | SchemaIssue)[],
    context?: string,
  ): void {
    this.journalEvent(runId, {
      event: "validation-error",
      runId,
      trapId,
      phase,
      attempt,
      ...(context ? { context } : {}),
      errors: issues,
    });
  }

  // ------------------------------------------ trap result cache (exec-dedup)
  //
  // Cross-run trap result cache, exec traps first: an exec spec
  // with `cache: true` (opt-in, default off — see ExecSpec) is
  // answered from <stateDir>/trap-cache/<key>.json when a prior
  // run (any process over this state dir) already executed the
  // identical exec and stored its validated exitCode-0 result.
  // The cache lives in the Host, not the adapters: dispatchTrap is
  // the one choke point every trap crosses, so the hit/miss/store
  // rules and the journal naming exist exactly once, for every
  // adapter. The key is sha256 over the JSON key material
  // {v:1, type:"exec", adapter, cmd, args, cwd} — args normalized
  // (absent == []), cwd resolved absolute (absent == null). The
  // author asserting `cache: true` asserts cmd+args+cwd determine
  // the result: the environment and the adapter's default cwd are
  // deliberately NOT in the key (documented residual — a command
  // depending on either must not opt in).
  //
  // Failure posture: the cache is an optimization, never a new
  // failure mode. A corrupt, unreadable, or mismatched entry is a
  // MISS (the exec runs for real and the store overwrites the bad
  // entry); a failed store is dropped silently. Nothing here
  // throws into dispatch.

  /** The cache key material for one exec arg, or null when the
   * trap is not a well-formed cache-opted-in exec (not exec,
   * `cache` not exactly true, cmd not a non-empty string, args
   * present but not all strings, cwd present but not a string).
   * A malformed spec dispatches exactly as it did before the
   * cache existed — the adapter's own refusal names it. */
  private trapCacheKeyMaterial(
    type: string,
    arg: any,
  ): { v: 1; type: "exec"; adapter: string; cmd: string; args: string[]; cwd: string | null } | null {
    if (type !== "exec" || arg === null || typeof arg !== "object" || Array.isArray(arg)) return null;
    if (arg.cache !== true) return null;
    // Slice 18: an environment/secret exec never serves from
    // or stores to the cache — resolveTrapEnv refuses the
    // combination named; the cache must not answer first.
    if (arg.environment !== undefined || arg.secrets !== undefined) return null;
    if (typeof arg.cmd !== "string" || arg.cmd === "") return null;
    if (arg.args !== undefined && (!Array.isArray(arg.args) || !arg.args.every((a: any) => typeof a === "string"))) return null;
    if (arg.cwd !== undefined && typeof arg.cwd !== "string") return null;
    return {
      v: 1,
      type: "exec",
      adapter: this.adapter.name,
      cmd: arg.cmd,
      args: arg.args ?? [],
      cwd: typeof arg.cwd === "string" ? path.resolve(arg.cwd) : null,
    };
  }

  private trapCacheKey(material: NonNullable<ReturnType<Host["trapCacheKeyMaterial"]>>): string {
    return crypto.createHash("sha256").update(JSON.stringify(material)).digest("hex");
  }

  private trapCachePath(key: string): string {
    return path.join(this.stateDir, "trap-cache", `${key}.json`);
  }

  /** Look up one cache entry. Returns the stored ExecResult value
   * on a verified hit, null on any miss — absent, unreadable,
   * unparseable, or an entry whose recorded key material does not
   * match this dispatch exactly (a hand-edited or torn entry is
   * never trusted). The stored value must be an exitCode-0
   * ExecResult shape; anything else is a miss. Never throws. */
  private trapCacheLookup(
    material: NonNullable<ReturnType<Host["trapCacheKeyMaterial"]>>,
    key: string,
  ): { stdout: string; stderr?: string; exitCode: 0 } | null {
    try {
      const raw = fs.readFileSync(this.trapCachePath(key), "utf8");
      const entry = JSON.parse(raw);
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return null;
      if (entry.v !== 1 || entry.key !== key || entry.type !== "exec") return null;
      if (entry.adapter !== material.adapter || entry.cmd !== material.cmd) return null;
      if (JSON.stringify(entry.args) !== JSON.stringify(material.args)) return null;
      if ((entry.cwd ?? null) !== material.cwd) return null;
      const value = entry.value;
      if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
      if (typeof value.stdout !== "string" || value.exitCode !== 0) return null;
      if (value.stderr !== undefined && typeof value.stderr !== "string") return null;
      return value;
    } catch {
      return null;
    }
  }

  /** Store one validated exec result under its key (tmp + rename
   * via atomicWriteFile, so a crash mid-store leaves the old entry
   * or none, never a torn one; a corrupt prior entry is
   * overwritten). Best-effort: a store failure never fails the
   * dispatch that produced a good result. */
  private trapCacheStore(
    material: NonNullable<ReturnType<Host["trapCacheKeyMaterial"]>>,
    key: string,
    value: unknown,
  ): void {
    try {
      fs.mkdirSync(path.join(this.stateDir, "trap-cache"), { recursive: true });
      atomicWriteFile(
        this.trapCachePath(key),
        JSON.stringify({ ...material, key, value, storedAt: new Date().toISOString() }, null, 1) + "\n",
      );
    } catch {
      /* best-effort — the result still delivers */
    }
  }

  /**
   * Dispatch a trap: resolve the canned answer, then enforce the
   * boundary BEFORE resuming:
   *   1. JSON-clean check first (can this even cross?) — the
   *      module's toJsonValue, Date the one sanctioned conversion,
   *      to ISO string.
   *   2. Schema validation against the cached output schema for the
   *      trap's site key (AJV-compiled). The site key comes from the
   *      runtime (type, arg) — the arg is verbatim, so the key is
   *      job:<spec|op> or the bare type; the plugin tries the
   *      specific key, then the bare type key.
   * Either failure is RETRYABLE: the precise error goes to the repair
   * handler with the failed answer attached (same trapId — the trap
   * is re-answered, not re-dispatched); the handler may return a
   * repaired value, which is checked again, up to maxRepairAttempts.
   * Exhausted (or no handler): throw at the call site — resume with
   * throw, so the workflow's ordinary try/catch sees a real Error
   * named ValidationError — with the precise error journaled.
   * A trap whose key has no cached schema never silently skips
   * validation: that is a loud plugin error (host bug), not a throw.
   *
   * Dispatch provenance (BRA-73, item 4): the adapter's answer may
   * carry host-side-only provenance — `worker` (the pool worker id
   * that produced the answer) and `tokens` (see TrapAnswer). Only
   * `value`/`throw` cross into the engine, so this loop carries the
   * provenance through on every return it rebuilds: the validated
   * value, and the ValidationError throws for answers that fail the
   * boundary or the schema (the worker that produced the invalid
   * answer is still the provenance — the host repaired or rejected
   * the shape, it did not do the work). Before this fix the loop
   * returned bare `{ value: cleaned }`, silently dropping the worker
   * the pool adapter had named — trap-result.worker was always
   * undefined for pool jobs even though the adapter returned the id.
   */
  private dispatchTrap(
    runId: string,
    trapId: string,
    type: string,
    arg: any,
    ordinal = 0,
  ): TrapAnswer | typeof HOLD {
    // Replay-of-state-edit: honor the source's recorded
    // held-state edits before this fresh dispatch, so the
    // replayed workflow observes the edited document at the
    // recorded point (see applyReplayStateEdits). Recorded
    // answers delivered on resume never reach dispatchTrap —
    // the marker journaled here is what carries the edit
    // across the resume/restart boundary exactly once.
    this.applyReplayStateEdits(runId, ordinal);
    // BRA-73: strip the wrapper-attached call-site transport key
    // before anything consumes the arg — siteKeyFor, the adapter,
    // and the repair handler all see exactly the spec the author
    // passed. (The site itself was already promoted to the trap
    // event's top-level `site` at ingest; the dispatch path only
    // needs the clean arg.)
    arg = splitTrapSite(arg).arg;
    const extraction = this.extractions.get(runId);
    const key = siteKeyFor(type, arg);
    const site: SiteEntry | undefined =
      extraction?.sites[key] ?? extraction?.sites[type];
    if (!site) {
      throw new Error(
        `no extracted schema for trap ${trapId} (key ${key}) — ` +
          `the workflow was not extracted, or the trap was never seen at extraction; a trap with no extractable type must fail loudly at first run, never run unvalidated`,
      );
    }

    // BRA-89: refuse to answer from trap code that changed since
    // submit — before the adapter (or any worker process) sees
    // the trap. job/decide/exec only: sleep/cron/clock are
    // host-owned and a gate answer comes from a human.
    if (type === "job" || type === "decide" || type === "exec" || type === "run") {
      this.assertTrapPin(runId, trapId);
    }

    // Trap result cache (exec-dedup): after the pin check (a hit
    // is still an answer from this run's pinned trap code era —
    // changed trap code refuses before any cached answer is
    // served), before resolveAnswer. A hit becomes the answer and
    // falls through the SAME JSON-clean + schema validation below
    // as an adapter answer — the cache never bypasses the
    // boundary. A miss (including corrupt/mismatched entry)
    // dispatches normally; the store happens at validation
    // success below.
    const cacheMaterial = this.trapCacheKeyMaterial(type, arg);
    const cacheKey = cacheMaterial ? this.trapCacheKey(cacheMaterial) : null;
    const cachedValue =
      cacheMaterial && cacheKey ? this.trapCacheLookup(cacheMaterial, cacheKey) : null;
    let answer: TrapAnswer | typeof HOLD =
      cachedValue !== null
        ? { value: cachedValue, cacheHit: true, cacheKey: cacheKey! }
        : this.resolveAnswer(type, arg, runId, trapId, ordinal, site);
    if (answer === HOLD) {
      if (type === "evalHarness" || type === "structuredOutput" || type === "groundedAnswer" || type === "approvalEscalation" || type === "feedback" || type === "budgetAlert" || type === "assertion") {
        // Agent-trap park (eval below threshold / structured
        // output exhausted / grounded answer uncited): the
        // resolver journaled the park record (eval-parked /
        // structured-parked / grounded-answer-parked with
        // question+options); pendingGate marks the run held
        // so runQueue/inbox treat it as a parked decision.
        this.pendingGate.add(runId);
      }
      if (type === "gate") {
        this.pendingGate.add(runId);
        this.journalEvent(runId, {
          event: "gate-held",
          runId,
          trapId,
          question: arg?.question ?? null,
          // Named signal gate: the held event names the signal an
          // agent must deliver (query reads the trap arg; this is
          // the timeline-visible copy).
          ...(typeof arg?.signal === "string" ? { signal: arg.signal } : {}),
        });
      }
      if (type === "exec" && typeof arg?.environment === "string") {
        // Slice 18: a protected-environment exec held at the
        // host gate. Journal gate-held (question/options/
        // environment/secret NAMES) so pendingGateTrap,
        // query, and the inbox derive the pending decision
        // cross-process; deduped per trap so a re-drive
        // without an answer does not stack held events.
        this.pendingGate.add(runId);
        const already = this.journal(runId).some(
          (e) => e.event === "gate-held" && e.trapId === trapId && e.environment === arg.environment,
        );
        if (!already) {
          this.journalEvent(runId, {
            event: "gate-held",
            runId,
            trapId,
            question: `Approve run ${runId} to use protected environment "${arg.environment}"${Array.isArray(arg.secrets) && arg.secrets.length ? ` with secrets [${arg.secrets.join(", ")}] injected env-only` : ""}?`,
            options: ["yes", "no"],
            environment: arg.environment,
            secrets: Array.isArray(arg.secrets) ? arg.secrets : [],
          });
        }
      }
      // A non-gate HOLD is a run trap whose child is held (BRA-105):
      // the parent suspends WITHOUT a pending gate of its own — the
      // child's gate is the pending one, and runQueue sees it via
      // hasHeldChildRun. Recording a gate-held event here (or
      // pendingGate for the parent) would claim a gate that does not
      // exist and let deliverGate "answer" the parent's runId while
      // the child stays held.
      return HOLD;
    }
    // BRA-73 (item 4): the adapter's dispatch provenance — see the
    // method comment. Captured once, carried through every return
    // below that rebuilds the answer. BRA-119: `auto` rides the
    // same path — a repaired auto-answer is still an auto-answer,
    // and the journal must not lose the marking to a repair.
    const provenance: { worker?: string; tokens?: number; auto?: boolean; canned?: boolean; cacheHit?: boolean; cacheKey?: string; heartbeatMissed?: { gapMs: number; lastSignalAt: string | null } } = {
      ...(typeof (answer as any).worker === "string" ? { worker: (answer as any).worker as string } : {}),
      ...(typeof (answer as any).tokens === "number" ? { tokens: (answer as any).tokens as number } : {}),
      ...(answer as any).auto === true ? { auto: true as const } : {},
      // BRA-120: `canned` rides the same path — a repaired canned
      // answer is still a canned answer, and the journal must not
      // lose the marking to a repair.
      ...(answer as any).canned === true ? { canned: true as const } : {},
      // Trap cache: cacheHit/cacheKey ride the same path — a
      // repaired cache-hit answer is still named as one, and the
      // journal must not lose the marking to a repair.
      ...(answer as any).cacheHit === true ? { cacheHit: true as const } : {},
      ...(typeof (answer as any).cacheKey === "string"
        ? { cacheKey: (answer as any).cacheKey as string }
        : {}),
      // Trap timeouts: heartbeatMissed rides the same path —
      // driveStepOnce parks on it, so validation/repair must
      // not drop the silence record.
      ...((answer as any).heartbeatMissed &&
      typeof (answer as any).heartbeatMissed.gapMs === "number"
        ? { heartbeatMissed: (answer as any).heartbeatMissed }
        : {}),
    };
    // Trap timeouts: a heartbeat-missed attempt's partial
    // answer is discarded by driveStepOnce (the run parks) —
    // validating/repairing it would journal noise about a
    // shape nobody will ever receive.
    if (provenance.heartbeatMissed) return answer;
    if ("throw" in answer) {
      // A throw payload crosses the same resume path as a value: it
      // must be JSON-clean too (JSON.stringify would silently mangle
      // it). If it is not, deliver a ValidationError describing the
      // bad payload instead — the original throw cannot cross.
      try {
        answer = { throw: toJsonValue(answer.throw, "throw"), ...provenance };
      } catch (e) {
        if (e instanceof JsonBoundaryError) {
          const issues = [boundaryIssue(e)];
          this.journalValidation(runId, trapId, "json-clean", 0, issues, "throw-payload");
          return {
            throw: this.validationErrorRecord(trapId, "json-clean", 0, formatIssues(issues)),
            ...provenance,
          };
        }
        throw e;
      }
      return answer;
    }

    let attempt = 0;
    let current: unknown = answer.value;
    for (;;) {
      let cleaned: unknown;
      try {
        cleaned = toJsonValue(current, "result");
      } catch (e) {
        if (!(e instanceof JsonBoundaryError)) throw e;
        const issues = [boundaryIssue(e)];
        this.journalValidation(runId, trapId, "json-clean", attempt, issues);
        if (attempt >= this.maxRepairAttempts) {
          return { throw: this.validationErrorRecord(trapId, "json-clean", attempt, formatIssues(issues)), ...provenance };
        }
        const repaired = this.tryRepair(type, arg, runId, trapId, site, attempt, "json-clean", issues, current);
        if (!repaired) {
          return { throw: this.validationErrorRecord(trapId, "json-clean", attempt, formatIssues(issues)), ...provenance };
        }
        if ("throw" in repaired) return repaired;
        current = repaired.value;
        attempt++;
        continue;
      }
      const schemaIssues = this.validator.validate(cleaned, site.outputSchema);
      if (!schemaIssues.length) {
        // Trap cache store: ONLY a first-attempt (attempt 0 —
        // never a repaired value), non-canned, exitCode-0 result
        // of a cache-opted-in exec is stored. A cache hit is not
        // re-stored (it is already the entry). A nonzero exit is
        // a real result the workflow sees, but it is never cached
        // — the next identical exec re-runs, so a transient
        // failure cannot pin itself into the cache.
        if (
          attempt === 0 &&
          cacheMaterial &&
          cacheKey &&
          provenance.canned !== true &&
          provenance.cacheHit !== true &&
          cleaned !== null &&
          typeof cleaned === "object" &&
          (cleaned as any).exitCode === 0
        ) {
          this.trapCacheStore(cacheMaterial, cacheKey, cleaned);
        }
        return { value: cleaned, ...provenance };
      }
      this.journalValidation(runId, trapId, "output", attempt, schemaIssues);
      if (attempt >= this.maxRepairAttempts) {
        return { throw: this.validationErrorRecord(trapId, "output", attempt, formatSchemaIssues(schemaIssues)), ...provenance };
      }
      const repaired = this.tryRepair(type, arg, runId, trapId, site, attempt, "output", schemaIssues, current);
      if (!repaired) {
        return { throw: this.validationErrorRecord(trapId, "output", attempt, formatSchemaIssues(schemaIssues)), ...provenance };
      }
      if ("throw" in repaired) return repaired;
      current = repaired.value;
      attempt++;
    }
  }

  private tryRepair(
    type: string,
    arg: any,
    runId: string,
    trapId: string,
    site: SiteEntry,
    attempt: number,
    phase: "json-clean" | "output",
    issues: (JsonIssue | SchemaIssue)[],
    previousAnswer: unknown,
  ): TrapAnswer | undefined {
    const handler = this.repairHandlers.get(type) ?? this.defaultRepair;
    if (!handler) return undefined;
    return handler({
      type,
      arg,
      trapId,
      runId,
      trapSite: site.key,
      attempt,
      phase,
      issues,
      previousAnswer,
    });
  }

  // ------------------------------------------------------------- drive
  /**
   * The pending trap, read from the JOURNAL — never from the C-host
   * log file. The journal is the source of truth: it is fsynced at
   * every suspension boundary (BRA-99), so it survives host loss.
   * The log is append-only WITHOUT fsync (runHost), so a host loss
   * can drop the latest slice's append while the journal keeps it —
   * and the log's last trap event is then the PREVIOUS trap. Reading
   * the pending trap from the log made the G3 check deliver the
   * previous trap's recorded answer to the pending trap (the
   * chunk-runner resume misattribution: bra159's 281 recorded under
   * bra175, which never ran). The journal's last trap event is
   * always the trap the snapshot is suspended at — the same source
   * refresh() already derives entry.ordinal from. Verbatim copy in
   * plugins/mock/src/mock-plugin.ts — keep the two in sync, per the
   * BRA-88 verbatim-copy rule.
   */
  private lastTrap(runId: string): any | null {
    const traps = this.journal(runId).filter((e) => e.event === "trap");
    return traps.length ? traps[traps.length - 1] : null;
  }

  /**
   * G3 (BRA-75): the journal check before re-dispatch. Returns the
   * already-recorded answer for a trapId, or null when the trap was
   * never dispatched to a result. A trapId names one trap execution
   * (runId/trap-N, Q9), so a result for it can only be this
   * execution's — there is no cross-trap confusion.
   *
   * Two sources, in preference order:
   *   1. `trap-dispatched` — the host recorded the resolved answer
   *      at dispatch time, before resuming. This is the primary
   *      source: it exists exactly when a dispatch completed but
   *      the resume did not (the G3 window).
   *   2. `trap-result` / `trap-error` — the C host emitted the
   *      result on resume. This covers dispatches from before this
   *      fix (no trap-dispatched event) and the crash-after-resume
   *      case, where the resume happened but the run is still
   *      suspended at this trap. The C host carries the result
   *      value on trap-result (and the error on trap-error).
   */
  private recordedTrapResult(
    runId: string,
    trapId: string,
  ): { answer: TrapAnswer; adapter?: string; wallMs?: number; forkSeed?: boolean } | null {
    const events = this.journal(runId);
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.trapId !== trapId) continue;
      if (e.event === "trap-dispatched" && e.result !== undefined) {
        return {
          answer: e.result as TrapAnswer,
          ...(typeof e.adapter === "string" ? { adapter: e.adapter } : {}),
          ...(typeof e.wallMs === "number" ? { wallMs: e.wallMs } : {}),
          // Fork-from-trap seed: the answer is replayed history, not
          // this run's dispatch — driveStepOnce runs the divergence
          // guard + clock reconstruction for seeded answers only.
          ...(e.forkSeed === true ? { forkSeed: true } : {}),
        };
      }
    }
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.trapId !== trapId) continue;
      if (e.event === "trap-result" && e.result !== undefined) {
        // BRA-86: the event carries the dispatch worker (attached at
        // ingest, BRA-57); the rebuilt answer must carry it too, or
        // the recovery path loses profiler attribution for the trap.
        // BRA-114: same for tokens (attached at ingest from
        // pendingTrapMeta, host.ts:2741) — the caller reads
        // recorded.answer.tokens into pendingTrapMeta.
        // BRA-119: same for auto (attached at ingest from
        // pendingTrapMeta) — a re-dispatched auto-answer stays
        // marked, or the journal would lose the marking to a crash.
        // BRA-120: same for canned — a re-dispatched canned exec
        // stays marked.
        return {
          answer: {
            value: e.result,
            ...(typeof e.worker === "string" ? { worker: e.worker } : {}),
            ...(typeof e.tokens === "number" ? { tokens: e.tokens } : {}),
            ...(e.auto === true ? { auto: true as const } : {}),
            ...(e.canned === true ? { canned: true as const } : {}),
            // Trap cache: same for cacheHit/cacheKey — a
            // re-delivered cache-hit answer stays named as one.
            ...(e.cacheHit === true ? { cacheHit: true as const } : {}),
            ...(typeof e.cacheKey === "string" ? { cacheKey: e.cacheKey } : {}),
          },
          ...(typeof e.adapter === "string" ? { adapter: e.adapter } : {}),
          ...(typeof e.wallMs === "number" ? { wallMs: e.wallMs } : {}),
        };
      }
      if (e.event === "trap-error" && e.error !== undefined) {
        return {
          answer: {
            throw: e.error,
            ...(typeof e.worker === "string" ? { worker: e.worker } : {}),
            ...(typeof e.tokens === "number" ? { tokens: e.tokens } : {}),
          },
          ...(typeof e.adapter === "string" ? { adapter: e.adapter } : {}),
          ...(typeof e.wallMs === "number" ? { wallMs: e.wallMs } : {}),
        };
      }
    }
    return null;
  }

  /**
   * G3/G11 (BRA-75, BRA-74): the wall time when a sleep trap completes — the deadline, not
   * just the wait. Sources, in preference order:
   *   1. A `sleep-deadline` event recorded at the first dispatch (resolveAnswer journals it
   *      before the wait starts, so it is durable even if the trap event ever loses its wallTs
   *      or is quarantined). The deadline is the fact; the trap wallTs is how it was derived.
   *   2. The trap event's suspension wallTs (journaled at ingest, BRA-75) plus the duration.
   *   3. Now + ms (no trap event or no wallTs — the full wait, the old behavior).
   * A first dispatch waits the full duration (elapsed ~0); a re-dispatched sleep waits only
   * what is left. The latest sleep-deadline event wins — re-dispatches reuse the same deadline
   * (resolveAnswer records it once), so duplicates would carry the same value.
   */
  private sleepTargetMs(runId: string, trapId: string, ms: number): number {
    const events = this.journal(runId);
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.event === "sleep-deadline" && e.trapId === trapId && typeof e.deadlineMs === "number") {
        return e.deadlineMs;
      }
    }
    const trap = events.find((e) => e.event === "trap" && e.trapId === trapId);
    const wallTs = typeof trap?.wallTs === "string" ? Date.parse(trap.wallTs) : NaN;
    if (Number.isNaN(wallTs)) return Date.now() + ms;
    return wallTs + ms;
  }

  /**
   * G1 (BRA-74): classify a C-host slice that did not return a normal code (0 done, 2 suspended
   * at a trap, 3 suspended at a combinator). The journal is the source of truth, not the exit
   * code: a genuine workflow failure writes lifecycle "failed" first, and a completed run writes
   * lifecycle "completed" (the C host writes the result file immediately BEFORE the lifecycle
   * event — see classifyStrandedEntry). A slice that ends with neither event died before it
   * could record what happened: the C host was killed (SIGKILL) or segfaulted mid-slice.
   * Returns "crashed" only then; "failed"/"completed" are the run's real outcome.
   */
  private classifySliceCrash(runId: string): "crashed" | "failed" | "completed" {
    const events = this.journal(runId);
    if (events.some((e) => e.event === "lifecycle" && e.lifecycle === "completed")) return "completed";
    if (events.some((e) => e.event === "lifecycle" && e.lifecycle === "failed")) return "failed";
    return "crashed";
  }

  /**
   * G1 (BRA-74): resume a run whose last C-host slice crashed, from its last intact blob.
   * The blob on disk is the snapshot at the last suspension (storeBlob runs after every rc 2/3
   * slice), so re-driving from it re-executes exactly the crashed slice — and the BRA-75
   * journal check re-delivers an already-dispatched trap answer instead of dispatching it
   * again. The suspension point is the last trap/fork event in the journal: a trap with a
   * recorded answer is still the re-drive point (driveStepOnce re-delivers it via
   * recordedTrapResult), and a fork with no later trap/lifecycle is still pending. Returns false
   * when there is no intact blob or no suspension point to resume from (the caller fails the run
   * loudly). Throws when the same suspension point has already crashed 3 times — a
   * deterministically crashing slice, not a transient kill — and when the engine changed under
   * the run (G10, via assertEngineVersion, like every other resume). The budget is counted from
   * the durable journal (host-crash-resumed events for this suspension point), so it survives a
   * restart.
   */
  private resumeFromCrash(runId: string): boolean {
    const entry = this.registry.get(runId);
    if (!entry) return false;
    if (!fs.existsSync(this.blobPath(runId))) return false;
    const events = this.journal(runId);
    let rc: 2 | 3 | null = null;
    let point: { trapId?: string; forkId?: string } = {};
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.event === "trap") {
        rc = 2;
        point = { trapId: e.trapId };
        break;
      }
      if (e.event === "fork") {
        rc = 3;
        point = { forkId: e.forkId };
        break;
      }
    }
    if (rc === null) return false;
    const prior = events.filter(
      (e) =>
        e.event === "host-crash-resumed" &&
        (point.trapId ? e.trapId === point.trapId : e.forkId === point.forkId),
    ).length;
    if (prior >= 3) {
      throw new Error(
        `C host crashed resuming ${runId} at ${point.trapId ?? point.forkId} ${prior} times — the slice fails deterministically, not transiently; refusing to resume again (last blob intact at ${this.blobPath(runId)})`,
      );
    }
    const q = this.latestQueueEntry(this.readQueue(), runId);
    this.assertEngineVersion(runId, entry, (q ?? {}) as QueueEntry);
    this.loadBlob(runId, entry.snap);
    entry.rc = rc;
    this.refresh(entry);
    this.saveRunEntry(runId);
    this.journalEvent(runId, {
      event: "host-crash-resumed",
      runId,
      ...(point.trapId ? { trapId: point.trapId } : { forkId: point.forkId }),
      attempt: prior + 1,
      reason: "C-host slice crashed with no lifecycle event — resuming from the last intact blob",
    });
    return true;
  }

  /**
   * G1 (BRA-74): the shared tail for a C-host slice that did not return a normal code (0/2/3).
   * Classifies the outcome from the journal (see classifySliceCrash) and either returns the
   * genuine outcome (0 completed / 1 failed), resumes from the last blob (returning the suspended
   * code 2/3 so the drive loop re-drives the slice), or throws loudly when the run cannot be
   * resumed (no blob, no suspension point, crash budget exhausted). Callers are the resume
   * slices (deliverResult/deliverThrow); the join slices retry inside runJoinSlice instead, so
   * a join crash never re-runs the branches.
   */
  private handleSliceCrash(runId: string, entry: RunEntry, rc: number, slice: "resume" | "join"): number {
    const outcome = this.classifySliceCrash(runId);
    if (outcome === "completed") {
      // The C host died between writing lifecycle "completed" and exiting — the run finished.
      this.finished.set(runId, 0);
      return 0;
    }
    if (outcome === "failed") {
      entry.rc = 1;
      this.refresh(entry);
      this.saveRunEntry(runId);
      return 1;
    }
    // Crashed: no lifecycle event — the C host died mid-slice.
    this.journalEvent(runId, {
      event: "host-crash",
      runId,
      slice,
      rc,
      ...(this.lastHostSignal ? { signal: this.lastHostSignal } : {}),
      reason: "C-host slice ended with no lifecycle event — the process died mid-slice (killed or segfaulted), not a workflow failure",
    });
    if (this.resumeFromCrash(runId)) {
      // resumeFromCrash reset entry.rc to the suspended code (2 trap / 3 fork) and restored the
      // blob; return it so the drive loop re-drives the slice from the blob.
      return this.registry.get(runId)?.rc ?? 2;
    }
    throw new Error(
      `C host crashed mid-slice on ${runId} and the run cannot be resumed (no intact snapshot blob or no suspension point in the journal) — see the host-crash journal event; restore the blob or start a fresh run`,
    );
  }

  private lastFork(runId: string): any | null {
    const forks = this.journal(runId).filter((e) => e.event === "fork");
    return forks.length ? forks[forks.length - 1] : null;
  }
  private forksOf(runId: string): any[] {
    return this.journal(runId).filter((e) => e.event === "fork");
  }

  /**
   * BRA-214: verify the C host binary was built from the source this
   * host is driving against, before the first file-backed trap
   * result is delivered. The binary reports its build-time source
   * hash (`durablets version`); it must equal engineSourceHash().
   * A mismatch — including "unknown" (built without the Makefile
   * flag) and a `version` subcommand that fails (a binary predating
   * the hash, e.g. the checked-in Nov 18 build) — throws a loud,
   * named error: the run fails with the mismatch named, never as a
   * pass, and the stale binary never receives an `agentts-file:`
   * marker it would parse as JSON and crash on (the Nov 20 failure:
   * SyntaxError: unexpected token: 'agentts', three retries, then
   * failure). Checked once per Host and only on the file-backed
   * path — small results travel inline and never needed the marker,
   * so they keep working on an old binary.
   */
  private assertEngineSourceHash(): void {
    if (this.verifiedEngineSourceHash) return;
    const expected = engineSourceHash();
    let reported: string | null = null;
    try {
      const r = spawnSync(this.hostPath, ["version"], { encoding: "utf8", maxBuffer: 1024 * 1024 });
      if (r.status === 0) {
        reported = (JSON.parse(r.stdout) as { sourceHash?: unknown }).sourceHash as string ?? null;
      }
    } catch {
      reported = null;
    }
    if (typeof reported !== "string" || reported !== expected) {
      throw new Error(
        `BRA-214 engine source-hash mismatch: the C host binary at ${this.hostPath} reports sourceHash ${JSON.stringify(reported)} but the source it is driving against hashes to ${expected} — rebuild it with make -C <core> durablets (DQUICKTS=$HOME/workspace/dquickts-build-minimal) or set $DURABLETS_HOST to a current build; a binary built from different source cannot deliver a file-backed trap result`,
      );
    }
    this.verifiedEngineSourceHash = true;
  }

  /**
   * BRA-171: argv-safe form of a trap-result JSON string for the C
   * host's `resume` command. Small results go inline, exactly as
   * before. A result at or above RESULT_ARG_INLINE_MAX_BYTES is
   * written to a scratch file under slices/ (one file per delivery,
   * random suffix — deliveries for one run are sequential, but a
   * crash mid-delivery must never collide with the retry's file)
   * and argv[3] becomes `agentts-file:<path>`, which the C host
   * reads. The caller MUST invoke the returned cleanup after the
   * spawn — it unlinks the file when one was written (a no-op for
   * the inline form), so a delivered result never litters the state
   * dir. (Verbatim copy in plugins/mock/src/mock-plugin.ts — the
   * mock host drives runs through the same C host; keep the two in
   * sync, per the BRA-88 verbatim-copy rule.)
   */
  private resultArg(runId: string, json: string): { arg: string; cleanup: () => void } {
    const bytes = Buffer.byteLength(json, "utf8");
    if (bytes < RESULT_ARG_INLINE_MAX_BYTES) {
      return { arg: json, cleanup: () => {} };
    }
    // BRA-214: a result over the file-backed bound fails loudly
    // with the limit named — before the file is written or the
    // resume is spawned, so the C host never sees it and never
    // crashes on it. Return a summary or a file reference instead
    // of bulk output through the trap.
    if (bytes > RESULT_FILE_MAX_BYTES) {
      throw new Error(
        `BRA-214 trap result of ${bytes} bytes exceeds the file-backed result bound of ${RESULT_FILE_MAX_BYTES} bytes — return a summary or a file reference instead of bulk output through the trap`,
      );
    }
    // BRA-214: the file-backed path needs a binary that understands
    // the `agentts-file:` marker (BRA-171) — verify it once, before
    // the first such delivery, so a stale binary fails loudly here
    // instead of crashing on resume with a confusing SyntaxError.
    this.assertEngineSourceHash();
    const filePath = path.join(this.workdir, `${prefixFor(runId)}.trap-result-${crypto.randomUUID()}.json`);
    fs.writeFileSync(filePath, json, "utf8");
    return {
      arg: `${RESULT_ARG_FILE_PREFIX}${filePath}`,
      cleanup: () => {
        try {
          fs.unlinkSync(filePath);
        } catch {
          /* already gone — the resume consumed it or the run crashed */
        }
      },
    };
  }

  private deliverResult(runId: string, result: any): number {
    const entry = this.registry.get(runId)!;
    this.loadBlob(runId, entry.snap);
    const { arg, cleanup } = this.resultArg(runId, JSON.stringify(result));
    let rc: number;
    try {
      rc = this.runHost(
        ["resume", entry.snap, arg],
        entry.out,
        entry.log,
        { ...entry.env, ...this.chainEnvFor(runId) },
      );
    } finally {
      cleanup();
    }
    if (rc === 0 || rc === 2 || rc === 3) {
      entry.rc = rc;
      this.refresh(entry);
      if (rc === 2 || rc === 3) this.storeBlob(runId, entry.snap);
      this.saveRunEntry(runId);
      return rc;
    }
    // G1 (BRA-74): the resume slice did not return a normal code — classify it from the journal
    // (genuine failure/completion vs C-host crash) and resume from the blob when it crashed.
    return this.handleSliceCrash(runId, entry, rc, "resume");
  }

  private deliverThrow(runId: string, err: any): number {
    const entry = this.registry.get(runId)!;
    this.loadBlob(runId, entry.snap);
    const { arg, cleanup } = this.resultArg(runId, JSON.stringify(err));
    let rc: number;
    try {
      rc = this.runHost(
        ["resume", entry.snap, "throw:" + arg],
        entry.out,
        entry.log,
        { ...entry.env, ...this.chainEnvFor(runId) },
      );
    } finally {
      cleanup();
    }
    if (rc === 0 || rc === 2 || rc === 3) {
      entry.rc = rc;
      this.refresh(entry);
      if (rc === 2 || rc === 3) this.storeBlob(runId, entry.snap);
      this.saveRunEntry(runId);
      return rc;
    }
    // G1 (BRA-74): same as deliverResult — a crashed resume slice resumes from the blob.
    return this.handleSliceCrash(runId, entry, rc, "resume");
  }

  private recordCancel(child: string, forkId: string, branch: number, trigger: string, extra: any = {}): void {
    this.journalEvent(child, {
      event: "cancel",
      runId: child,
      parentForkId: forkId,
      branch,
      trigger,
      ...extra,
    });
  }

  private startBranch(
    child: string,
    snap: string,
    index: number,
    env: Record<string, string>,
    forkId: string,
    parentRunId: string,
  ): number {
    const cprefix = prefixFor(child);
    const csnap = path.join(this.workdir, cprefix + ".snap");
    this.clean(cprefix);
    this.journals.delete(child);
    // BRA-90: a re-run reuses the child runId — drop any checkpoint
    // the previous run's branch left behind, and read the parent's
    // manifest (the fork-point checkpoint this branch extends).
    this.discardCheckpoint(child);
    const parentManifest = this.readManifest(parentRunId);
    fs.copyFileSync(snap, csnap);
    fs.writeFileSync(path.join(this.workdir, cprefix + ".out"), "");
    fs.writeFileSync(path.join(this.workdir, cprefix + ".log"), "");
    const cenv = { ...env, AGENTTS_RUN_ID: child, AGENTTS_PARENT_FORK: forkId };
    // BRA-90: the branch slice resumes the PARENT's checkpoint
    // (csnap is a copy of the parent's live snap), so it carries
    // the chain env for the parent's manifest — the base path when
    // the fork-point checkpoint is a delta. The chain env is merged
    // into the slice env only; cenv stays the plain child env.
    const branchSliceEnv = { ...cenv, ...this.chainEnvFor(parentRunId) };
    // The branch inherits the parent's namespace (slice 20);
    // record it before the first slice so the journal start
    // stamp names it (see runNamespaceHints).
    const branchParentForNs = this.registry.get(parentRunId);
    this.runNamespaceHints.set(
      child,
      branchParentForNs ? namespaceOf(branchParentForNs) : this.namespace,
    );
    // G1 (BRA-74): same as startRunFrom — a branch's first slice has no blob yet, so a C-host
    // crash here is retried as a fresh branch start (no trap dispatched yet). Bounded: 3 attempts.
    let rc = -1;
    for (let attempt = 1; attempt <= 3; attempt++) {
      rc = this.runHost(
        ["branch", csnap, String(index)],
        path.join(this.workdir, cprefix + ".out"),
        path.join(this.workdir, cprefix + ".log"),
        branchSliceEnv,
      );
      if (rc === 0 || rc === 2 || rc === 3) break;
      const outcome = this.classifySliceCrash(child);
      if (outcome === "completed") {
        rc = 0;
        break;
      }
      if (outcome === "failed") {
        rc = 1;
        break;
      }
      this.journalEvent(child, {
        event: "host-crash",
        runId: child,
        slice: "branch",
        rc,
        ...(this.lastHostSignal ? { signal: this.lastHostSignal } : {}),
        attempt,
        reason: "C-host branch start ended with no lifecycle event — retrying the branch from scratch (no trap dispatched yet)",
      });
      if (attempt === 3) {
        throw new Error(
          `C host crashed starting branch ${child} 3 times — the first slice fails deterministically, not transiently; see the host-crash journal events`,
        );
      }
    }
    const entry: RunEntry = {
      runId: child,
      status: rc === 0 ? "done" : rc === 2 || rc === 3 ? "suspended" : "running",
      snap: csnap,
      out: path.join(this.workdir, cprefix + ".out"),
      log: path.join(this.workdir, cprefix + ".log"),
      env: cenv,
      rc,
      kind: null,
      ordinal: null,
      fork: null,
      parentForkId: forkId,
      branch: index,
      workflowPath: this.workflowPaths.get(parentRunId) ?? this.registry.get(parentRunId)?.workflowPath,
    };
    this.registry.set(child, entry);
    // BRA-211: a fork branch inherits the launching session and the
    // owner of its parent run, like a run/call child (see
    // startChildRun).
    const branchParent = this.registry.get(parentRunId);
    if (branchParent?.launchedBy) entry.launchedBy = branchParent.launchedBy;
    if (branchParent?.owner) entry.owner = branchParent.owner;
    // Slice 20: a fork branch stays in its parent's namespace.
    const branchNs = branchParent ? namespaceOf(branchParent) : this.namespace;
    if (branchNs !== DEFAULT_NAMESPACE) entry.namespace = branchNs;
    // Slice 7: a fork branch runs the parent's frozen closure —
    // inherit the frozen copy so a run() trap inside the branch
    // (a dynamic-fanout child branch) resolves its child file
    // against the parent's frozen entry, cross-shift included.
    const parentFrozen = this.frozenFor(parentRunId);
    if (parentFrozen) {
      entry.frozenHash = parentFrozen.hash;
      entry.frozenPath = parentFrozen.entryPath;
      this.frozenCopies.set(child, parentFrozen);
    }
    this.refresh(entry);
    const parentExtraction = this.extractions.get(parentRunId);
    if (parentExtraction) this.extractions.set(child, parentExtraction);
    // BRA-90: the child's first checkpoint extends the parent's
    // chain at the fork point (prev = parent's manifest) — the
    // branch shares the parent's keyframe, never copies it.
    if (rc === 2 || rc === 3) this.storeBlob(child, csnap, parentManifest);
    else {
      this.registry.delete(child);
      this.finished.set(child, rc);
      this.discardCheckpoint(child);
    }
    this.saveRunEntry(child);
    return rc;
  }

  private branchOutcome(outPath: string, index: number): any | null {
    if (!fs.existsSync(outPath)) return null;
    const prefix = `branch ${index} outcome: `;
    for (const line of fs.readFileSync(outPath, "utf8").split("\n")) {
      if (line.startsWith(prefix)) {
        try {
          return JSON.parse(line.slice(prefix.length));
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  private runOneBranch(
    children: string[],
    i: number,
    snap: string,
    env: Record<string, string>,
    forkId: string,
    parentRunId: string,
  ): { outcome: any; outcomePath: string } {
    const child = children[i];
    this.startBranch(child, snap, i, env, forkId, parentRunId);
    const rc = this.driveToCompletion(child);
    return this.finishBranch(child, i, rc);
  }

  /** The shared branch tail: a non-zero branch rc is a loud
   * named error (heartbeat park named as such); rc 0 reads the
   * branch outcome the C host wrote and persists it as the
   * join's outcome file. Used by the sequential driver and by
   * the concurrent driver after its workers report. */
  private finishBranch(
    child: string,
    i: number,
    rc: number,
  ): { outcome: any; outcomePath: string } {
    const cprefix = prefixFor(child);
    if (rc !== 0) {
      const hb = this.heartbeatParkFor(child);
      throw new Error(
        hb
          ? `branch ${child} parked held on a heartbeat timeout at ${hb.trapId} (${hb.detail}) — branches cannot park for inbox resume; widen heartbeatMs or emit progress signals`
          : `branch ${child} exited ${rc}`,
      );
    }
    const outcome = this.branchOutcome(path.join(this.workdir, cprefix + ".out"), i);
    if (outcome === null) throw new Error(`no outcome for ${child}`);
    const outcomePath = path.join(this.workdir, cprefix + ".outcome.json");
    fs.writeFileSync(outcomePath, JSON.stringify(toJsonValue(outcome, "branch outcome")));
    return { outcome, outcomePath };
  }

  /**
   * Drive ONE fork branch to completion — the branch-worker's
   * entry (src/branch-worker.ts). The worker's Host is a fresh
   * process over the same stateDir; the parent run's registry
   * entry (namespace, frozen closure, workflow path) loads from
   * disk, so startBranch inherits exactly what the sequential
   * in-process driver would. Returns the branch rc; the caller
   * flushes durability and reports it to the parent.
   */
  driveForkBranch(spec: BranchWorkerSpec): number {
    this.startBranch(spec.child, spec.snap, spec.index, spec.env, spec.forkId, spec.parentRunId);
    return this.driveToCompletion(spec.child);
  }

  /** Worker cap for one fork (see MAX_BRANCH_WORKERS). An
   * invalid $AGENTTS_BRANCH_WORKERS refuses named BEFORE any
   * branch spawns — a typo'd cap silently ignored would be a
   * resource bound not honored. */
  private branchWorkerCap(): number {
    const raw = process.env.AGENTTS_BRANCH_WORKERS;
    if (raw === undefined) return MAX_BRANCH_WORKERS;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 64) {
      throw new Error(
        `branch workers refused: AGENTTS_BRANCH_WORKERS=${JSON.stringify(raw)} — the concurrent branch cap must be an integer in [1, 64] (1 = sequential in-process driver); no branch spawned`,
      );
    }
    return n;
  }

  /**
   * May this fork's collect branches drive concurrently in
   * branch-worker processes? Only when a fresh worker process
   * can faithfully rebuild this Host's driving state:
   *  - width > 1 and the worker cap allows > 1;
   *  - nesting depth within MAX_BRANCH_WORKER_DEPTH;
   *  - the adapter is reconstructible by name and stateless
   *    across processes (direct: real exec/workers-config;
   *    muse: job state lives in the worker server). A canned
   *    adapter (mock) carries queued answers/handlers in this
   *    process only — its branches stay sequential, which is
   *    also what keeps mock/virtual-clock runs deterministic;
   *  - no in-process repair handlers (a worker cannot see them).
   *    Likewise a direct adapter's in-process registerWorker
   *    calls beyond the Host workers-config are not carried
   *    into workers (named residual: register via
   *    --workers-config, which is carried).
   * Fail-fast / any / race forks never reach here: their
   * semantics are input-order first-failure with siblings
   * cancelled before they start, which concurrency would
   * break — they stay sequential by design (named residual).
   */
  private concurrentBranchWidth(children: string[]): number {
    if (children.length < 2) return 1;
    const depth = Number(process.env.AGENTTS_BRANCH_DEPTH ?? 0);
    if (!Number.isInteger(depth) || depth < 0 || depth > MAX_BRANCH_WORKER_DEPTH) return 1;
    if (this.adapter.name !== "direct" && this.adapter.name !== "muse") return 1;
    if (isCannedAdapter(this.adapter)) return 1;
    if (this.repairHandlers.size > 0 || this.defaultRepair) return 1;
    return Math.min(children.length, this.branchWorkerCap());
  }

  /** Is a branch-worker pid still running? A zombie counts as
   * dead: the parent drive loop is synchronous, so exited
   * workers are not reaped until it yields — /proc state is
   * the liveness truth on Linux, kill(pid, 0) the fallback. */
  private static pidRunning(pid: number): boolean {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const state = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0];
      return state !== "Z" && state !== "X";
    } catch {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    }
  }

  /**
   * Bounded concurrent collect driver (fanout-parallel slice):
   * drive every branch of a collect-errors fork in its own
   * branch-worker process, at most `width` at a time (width =
   * fork width bounded by the worker cap; fanout/matrix waves
   * make the fork width the author's maxParallel). Results are
   * collected in INPUT order regardless of completion order —
   * the join record is byte-identical in shape to the
   * sequential driver's. A worker-level failure (branch rc != 0
   * is handled by finishBranch; a thrown host error or a worker
   * that died without reporting) stops new spawns, lets
   * in-flight branches settle, then throws the first failure
   * in input order, named — never a silent partial join.
   *
   * The parent blocks polling result files (the drive loop is
   * synchronous; there is no event loop to await on). Workers
   * are children of this process, so a SIGKILL of the driver
   * group takes them with it, and the restart replays each
   * branch from its journal — exactly once per branch, the
   * same fork-journal guarantee as the sequential driver.
   */
  private runBranchesConcurrent(
    children: string[],
    snap: string,
    env: Record<string, string>,
    forkId: string,
    parentRunId: string,
    width: number,
  ): { outcome: any; outcomePath: string }[] {
    const depth = Number(process.env.AGENTTS_BRANCH_DEPTH ?? 0);
    const workerScript = path.join(path.dirname(new URL(import.meta.url).pathname), "branch-worker.ts");
    interface InFlight {
      index: number;
      pid: number;
      resultPath: string;
      specPath: string;
      logPath: string;
    }
    const inFlight = new Map<number, InFlight>();
    const rcs = new Map<number, number>();
    const errors = new Map<number, Error>();
    let next = 0;
    const spawnBranch = (i: number): void => {
      const child = children[i];
      const cprefix = prefixFor(child);
      const resultPath = path.join(this.workdir, `${cprefix}.branch-result.json`);
      const specPath = path.join(this.workdir, `${cprefix}.branch-spec.json`);
      const logPath = path.join(this.workdir, `${cprefix}.branch-worker.log`);
      for (const p of [resultPath, specPath, logPath]) {
        try { fs.rmSync(p); } catch { /* absent is fine */ }
      }
      const spec: BranchWorkerSpec = {
        stateDir: this.stateDir,
        namespace: this.namespace,
        adapterName: this.adapter.name,
        clock: this.clockMode,
        initialTimeMs: this.initialClockMs,
        workersConfig: this.workersConfig,
        maxRepairAttempts: this.maxRepairAttempts,
        maxDecisionsPerSec: this.maxDecisionsPerSec,
        ...(this.workflowRegistryDirOverride
          ? { workflowRegistryDir: this.workflowRegistryDirOverride }
          : {}),
        hostPath: this.hostPath,
        child,
        index: i,
        snap,
        env,
        forkId,
        parentRunId,
        resultPath,
      };
      fs.writeFileSync(specPath, JSON.stringify(spec));
      const logFd = fs.openSync(logPath, "w");
      let pid: number;
      try {
        const proc = spawn(process.execPath, [workerScript, specPath], {
          env: { ...process.env, AGENTTS_BRANCH_DEPTH: String(depth + 1) },
          stdio: ["ignore", logFd, logFd],
        });
        pid = proc.pid ?? -1;
        proc.unref();
      } finally {
        fs.closeSync(logFd);
      }
      if (pid <= 0) {
        errors.set(i, new Error(`branch ${child} worker failed to spawn`));
        return;
      }
      inFlight.set(i, { index: i, pid, resultPath, specPath, logPath });
    };
    while (next < children.length || inFlight.size > 0) {
      while (errors.size === 0 && next < children.length && inFlight.size < width) {
        spawnBranch(next);
        next++;
      }
      if (inFlight.size === 0) break;
      let progressed = false;
      for (const w of [...inFlight.values()]) {
        let reported: { rc?: unknown; error?: { name?: unknown; message?: unknown } } | null = null;
        try {
          reported = JSON.parse(fs.readFileSync(w.resultPath, "utf8"));
        } catch {
          reported = null;
        }
        if (reported && typeof reported.rc === "number") {
          rcs.set(w.index, reported.rc);
          inFlight.delete(w.index);
          progressed = true;
        } else if (reported && reported.error) {
          const err = new Error(
            `branch ${children[w.index]} worker failed: ${String(reported.error.message ?? reported.error)}`,
          );
          if (typeof reported.error.name === "string" && reported.error.name) {
            err.name = reported.error.name;
          }
          errors.set(w.index, err);
          inFlight.delete(w.index);
          progressed = true;
        } else if (!Host.pidRunning(w.pid)) {
          // Died without reporting (SIGKILL/OOM/segfault): the
          // branch journal is the recovery record on restart;
          // here it is a loud named failure, never a hang.
          let tail = "";
          try {
            tail = fs.readFileSync(w.logPath, "utf8").trim().slice(-500);
          } catch { /* no log */ }
          errors.set(
            w.index,
            new Error(
              `branch ${children[w.index]} worker (pid ${w.pid}) died without reporting a result — the branch journal is intact for restart replay${tail ? `; worker log tail: ${tail}` : ""}`,
            ),
          );
          inFlight.delete(w.index);
          progressed = true;
        }
      }
      if (!progressed) Bun.sleepSync(5);
    }
    // Workers wrote the branch subtrees; this process's caches
    // for them are stale (journals loaded before the fork,
    // registry entries from a prior drive). Drop the subtree
    // caches so later reads in this process see disk truth.
    for (const child of children) {
      for (const id of [...this.journals.keys()]) {
        if (id === child || id.startsWith(child + "/")) this.journals.delete(id);
      }
      for (const id of [...this.registry.keys()]) {
        if (id === child || id.startsWith(child + "/")) this.registry.delete(id);
      }
      if (rcs.get(children.indexOf(child)) === 0) this.finished.set(child, 0);
    }
    if (errors.size > 0) {
      const first = Math.min(...errors.keys());
      throw errors.get(first);
    }
    const results: { outcome: any; outcomePath: string }[] = [];
    for (let i = 0; i < children.length; i++) {
      results.push(this.finishBranch(children[i], i, rcs.get(i) ?? 1));
    }
    return results;
  }

  private snapUntouched(snap: string, before: string): boolean {
    if (shaFile(snap) !== before) {
      throw new Error(`${snap} changed while children ran (parent snapshot not untouched)`);
    }
    return true;
  }

  /**
   * G1 (BRA-74): run one join slice — the C host combining branch outcomes into the parent —
   * with a bounded retry when the C host crashes mid-slice. The branch outcomes are already on
   * disk (durable record files, written before the first attempt), so re-running the join slice
   * is a pure re-combine: it never re-runs a branch. (Re-entering doAllJoin/doAnyJoin/doRaceJoin
   * would re-run the branches — a double-execution risk — which is why the retry lives here, at
   * the slice, and not in driveStepOnce's rc===3 branch.) The blob is restored before each
   * attempt (loadBlob), so a crash mid-join restarts the combine from the parent's last
   * suspension, not from a half-written snapshot. A genuine workflow failure (lifecycle
   * "failed") or completion returns its code as-is. After 3 crashed attempts the slice throws
   * loudly — the run fails with the message, it does not loop.
   */
  private runJoinSlice(
    snap: string,
    outPath: string,
    logPath: string,
    env: Record<string, string>,
    args: string[],
    runId: string,
  ): number {
    for (let attempt = 1; attempt <= 3; attempt++) {
      this.loadBlob(runId, snap);
      const rc = this.runHost(args, outPath, logPath, env);
      if (rc === 0 || rc === 2 || rc === 3) return rc;
      const outcome = this.classifySliceCrash(runId);
      if (outcome === "completed") return 0;
      if (outcome === "failed") return 1;
      this.journalEvent(runId, {
        event: "host-crash",
        runId,
        slice: "join",
        rc,
        ...(this.lastHostSignal ? { signal: this.lastHostSignal } : {}),
        attempt,
        reason: "C-host join slice ended with no lifecycle event — retrying the combine from the blob (branch outcomes already on disk, branches not re-run)",
      });
      if (attempt === 3) {
        throw new Error(
          `C host crashed joining ${runId} 3 times — the join slice fails deterministically, not transiently; see the host-crash journal events`,
        );
      }
    }
    return 1; // unreachable — the loop returns or throws
  }

  private doAllJoin(
    snap: string,
    outPath: string,
    logPath: string,
    env: Record<string, string>,
    fork: any,
  ): number {
    const prefix = prefixFor(fork.runId);
    const forkId = fork.forkId;
    const children: string[] = fork.childRuns;
    const failFast = !!fork.failFast;
    const before = shaFile(snap);
    const outcomes: string[] = [];
    const completed: any[] = [];
    let failedBranch: number | null = null;
    let failedError: any = null;
    const cancelled: number[] = [];
    // Collect-errors forks drive branches concurrently in
    // branch-worker processes up to the fork width (the
    // fanout/matrix maxParallel wave) bounded by the worker
    // cap — see runBranchesConcurrent. Fail-fast stays
    // sequential: its contract is first failure in input
    // order with later siblings cancelled before they start.
    const width = failFast ? 1 : this.concurrentBranchWidth(children);
    if (width > 1) {
      for (const r of this.runBranchesConcurrent(children, snap, env, forkId, fork.runId, width)) {
        completed.push(r.outcome);
        outcomes.push(r.outcomePath);
      }
    }
    for (let i = 0; width <= 1 && i < children.length; i++) {
      const r = this.runOneBranch(children, i, snap, env, forkId, fork.runId);
      completed.push(r.outcome);
      outcomes.push(r.outcomePath);
      if (failFast && !r.outcome.ok) {
        failedBranch = i;
        failedError = r.outcome.error;
        for (let j = i + 1; j < children.length; j++) {
          cancelled.push(j);
          this.recordCancel(children[j], forkId, j, "sibling failed with fail-fast on", {
            failedBranch,
            error: failedError,
          });
        }
        break;
      }
    }
    this.snapUntouched(snap, before);
    if (failFast && failedBranch !== null) {
      const record = {
        failedBranch,
        error: failedError,
        cancelled,
        completed: completed.slice(0, -1),
      };
      const recordPath = path.join(this.workdir, prefix + ".join-throw.json");
      fs.writeFileSync(recordPath, JSON.stringify(toJsonValue(record, "join record")));
      return this.runJoinSlice(snap, outPath, logPath, env, ["join-throw", snap, recordPath], fork.runId);
    }
    if (failFast) {
      const valueFiles: string[] = [];
      for (let k = 0; k < completed.length; k++) {
        const vpath = path.join(this.workdir, `${prefix}.join-value-${k}.json`);
        fs.writeFileSync(vpath, JSON.stringify(toJsonValue(completed[k].value, "join value")));
        valueFiles.push(vpath);
      }
      return this.runJoinSlice(snap, outPath, logPath, env, ["join", snap, ...valueFiles], fork.runId);
    }
    return this.runJoinSlice(snap, outPath, logPath, env, ["join", snap, ...outcomes], fork.runId);
  }

  private doAnyJoin(
    snap: string,
    outPath: string,
    logPath: string,
    env: Record<string, string>,
    fork: any,
  ): number {
    const forkId = fork.forkId;
    const children: string[] = fork.childRuns;
    const before = shaFile(snap);
    const errors: any[] = [];
    const completed: any[] = [];
    for (let i = 0; i < children.length; i++) {
      const r = this.runOneBranch(children, i, snap, env, forkId, fork.runId);
      if (r.outcome.ok) {
        const cancelled: number[] = [];
        for (let j = i + 1; j < children.length; j++) {
          cancelled.push(j);
          this.recordCancel(children[j], forkId, j, "loser in any", { winner: i });
        }
        this.snapUntouched(snap, before);
        const record = { value: r.outcome.value, winner: i, cancelled, completed };
        const recordPath = path.join(this.workdir, prefixFor(forkId) + ".join-value.json");
        fs.writeFileSync(recordPath, JSON.stringify(toJsonValue(record, "join record")));
        return this.runJoinSlice(snap, outPath, logPath, env, ["join-value", snap, recordPath], fork.runId);
      }
      errors.push(r.outcome.error);
      completed.push(r.outcome);
    }
    this.snapUntouched(snap, before);
    const record = { errors, completed, cancelled: [] };
    const recordPath = path.join(this.workdir, prefixFor(forkId) + ".join-aggregate.json");
    fs.writeFileSync(recordPath, JSON.stringify(toJsonValue(record, "join record")));
    return this.runJoinSlice(snap, outPath, logPath, env, ["join-aggregate", snap, recordPath], fork.runId);
  }

  private doRaceJoin(
    snap: string,
    outPath: string,
    logPath: string,
    env: Record<string, string>,
    fork: any,
  ): number {
    const forkId = fork.forkId;
    const children: string[] = fork.childRuns;
    const before = shaFile(snap);
    const r = this.runOneBranch(children, 0, snap, env, forkId, fork.runId);
    const cancelled: number[] = [];
    for (let j = 1; j < children.length; j++) {
      cancelled.push(j);
      this.recordCancel(children[j], forkId, j, "loser in race", { winner: 0 });
    }
    this.snapUntouched(snap, before);
    if (r.outcome.ok) {
      const record = { value: r.outcome.value, winner: 0, cancelled, completed: [] };
      const recordPath = path.join(this.workdir, prefixFor(forkId) + ".join-value.json");
      fs.writeFileSync(recordPath, JSON.stringify(toJsonValue(record, "join record")));
      return this.runJoinSlice(snap, outPath, logPath, env, ["join-value", snap, recordPath], fork.runId);
    }
    const record = { failedBranch: 0, error: r.outcome.error, cancelled, completed: [] };
    const recordPath = path.join(this.workdir, prefixFor(forkId) + ".join-throw.json");
    fs.writeFileSync(recordPath, JSON.stringify(toJsonValue(record, "join record")));
    return this.runJoinSlice(snap, outPath, logPath, env, ["join-throw", snap, recordPath], fork.runId);
  }

  /**
   * Drive one step: answer one pending trap, or join one pending
   * fork. Returns the run's exit code afterwards (0 done, 1 error,
   * 2 suspended at a trap — including a held gate, see isGatePending
   * — 3 suspended at a combinator). Stepwise control is what the
   * cancel-vs-complete race tests use: deliver one result, then
   * cancel the next trap.
   */
  driveStep(runId: string, opts: { allowUnresolved?: boolean } = {}): number {
    const rc = this.driveStepOnce(runId, opts);
    if (rc === 0 || rc === 1) {
      this.finished.set(runId, rc);
      // BRA-90: terminal completion — the checkpoint will never be
      // resumed, so drop it (unpins the keyframe). A run that fails
      // with a throw keeps its checkpoint (see discardCheckpoint).
      this.discardCheckpoint(runId);
    }
    return rc;
  }

  private driveStepOnce(runId: string, opts: { allowUnresolved?: boolean } = {}): number {
    this.ensureExtraction(runId);
    const entry = this.registry.get(runId);
    if (!entry) {
      const f = this.finished.get(runId);
      if (f !== undefined) return f;
      throw new Error(`no run entry for ${runId}`);
    }
    let rc = entry.rc!;
    if (rc === 2) {
      const trapEv = this.lastTrap(runId);
      if (!trapEv) throw new Error(`no trap event in journal for ${runId}`);
      // G3 (BRA-75): check the journal BEFORE re-dispatching. A
      // prior dispatch may have completed and its answer recorded,
      // with the host crashing before the resume — re-dispatching
      // would execute the trap a second time (a job enqueued twice,
      // an exec re-run, a sleep re-waited in full). If the journal
      // holds a result for this trapId, deliver it instead.
      const recorded = this.recordedTrapResult(runId, trapEv.trapId);
      if (recorded) {
        // Fork-from-trap replay: a seeded answer is delivered only
        // when the replayed trap is the trap the seed recorded
        // (type + arg hash from the fork-seed expect list). A
        // mismatch means replay diverged from the source history
        // (nondeterministic workflow code, a tampered seed) —
        // delivering the recorded answer to a different trap would
        // silently falsify the branch, so the run fails named and
        // nothing is dispatched for this trap. The per-run clock is
        // also reconstructed from replayed sleep/cron/clock traps:
        // resolveAnswer never runs for a seeded answer, so without
        // this a clock trap past the boundary would read the
        // initial time instead of the source's boundary time.
        if (recorded.forkSeed) {
          this.assertForkReplay(runId, trapEv);
          this.reconstructForkClock(runId, trapEv, recorded.answer);
        }
        this.pendingTrapMeta.set(trapEv.trapId, {
          adapter: recorded.adapter ?? this.adapter.name,
          ...(typeof (recorded.answer as any).worker === "string"
            ? { worker: (recorded.answer as any).worker as string }
            : {}),
          wallMs: recorded.wallMs ?? 0,
          ...(typeof (recorded.answer as any).tokens === "number"
            ? { tokens: (recorded.answer as any).tokens as number }
            : {}),
          // BRA-119: the recorded answer carries auto (from the
          // trap-dispatched result or a rebuilt trap-result) — keep
          // it, so the trap-result event on resume stays marked.
          // BRA-120: same for canned.
          ...((recorded.answer as any).auto === true ? { auto: true as const } : {}),
          ...((recorded.answer as any).canned === true ? { canned: true as const } : {}),
          // Trap cache: same for cacheHit/cacheKey.
          ...((recorded.answer as any).cacheHit === true ? { cacheHit: true as const } : {}),
          ...(typeof (recorded.answer as any).cacheKey === "string"
            ? { cacheKey: (recorded.answer as any).cacheKey as string }
            : {}),
        });
        if ("throw" in recorded.answer) rc = this.deliverThrow(runId, recorded.answer.throw);
        else rc = this.deliverResult(runId, recorded.answer.value);
        return rc;
      }
      // Run-level cost budget (backlog slice 4): refuse this
      // dispatch named when it would cross the run's cap, and park
      // held at the trap (rc 2, snapshot intact) instead of
      // spending. Runs only on a fresh dispatch — a recorded
      // answer above is already paid for and always delivers. A
      // malformed declared tokensEst fails loudly here (never
      // silently counted as zero — that would be an evasion), cap
      // or no cap, like the gate signal-name check.
      {
        const arg = trapEv.arg ?? {};
        if (
          (trapEv.type === "job" || trapEv.type === "decide") &&
          arg.tokensEst !== undefined &&
          !(typeof arg.tokensEst === "number" && Number.isFinite(arg.tokensEst) && arg.tokensEst >= 0)
        ) {
          throw new Error(
            `${trapEv.type} trap ${trapEv.trapId} for run ${runId} declares invalid tokensEst ${JSON.stringify(arg.tokensEst)} — tokensEst must be a finite number >= 0; dispatch refused`,
          );
        }
        const budget = this.latestQueueEntry(this.readQueue(), runId)?.costBudget;
        const park = budget ? this.costParkFor(runId, budget, trapEv) : null;
        if (park) {
          this.pendingCostPark.set(runId, park);
          // Journal + queue record, deduped: a re-drive that parks
          // at the same trap with the same numbers (release
          // re-check already refreshed the record) does not spam
          // the journal with identical parks.
          const existing = this.latestQueueEntry(this.readQueue(), runId)?.costPark;
          if (!existing || existing.trapId !== park.trapId || existing.detail !== park.detail) {
            this.journalEvent(runId, {
              event: "cost-budget-parked",
              runId,
              trapId: park.trapId,
              type: park.type,
              reason: park.reason,
              detail: park.detail,
              budget: park.budget,
              usage: park.usage,
              nextTokensEst: park.nextTokensEst,
            });
            this.updateQueueEntry(runId, (e) => {
              e.costPark = park;
            });
          }
          return 2;
        }
        this.pendingCostPark.delete(runId);
      }
      // Per-trap timeouts (trap-timeouts slice): validate +
      // schedule-to-start BEFORE the trap-dispatch record —
      // a refused bound or a queueing that already overran
      // its bound settles named with the work never started
      // (no trap-dispatch, no adapter call, no side effect).
      // The settle still journals trap-dispatched below (the
      // G3 recorded answer), so a crash before resume
      // re-delivers the same named throw, never re-decides.
      const timeoutCheck = validateTrapTimeouts(trapEv.type, trapEv.arg, trapEv.trapId, runId);
      const timeouts: TrapTimeouts | null = timeoutCheck.ok ? timeoutCheck.timeouts : null;
      let presetAns: TrapAnswer | null = null;
      if (!timeoutCheck.ok) {
        this.journalEvent(runId, {
          event: "trap-timeout-refused",
          runId,
          trapId: trapEv.trapId,
          type: trapEv.type,
          ordinal: trapEv.ordinal ?? 0,
          detail: timeoutCheck.message,
        });
        presetAns = { throw: { name: "TrapTimeoutRefusal", message: timeoutCheck.message } };
      } else if (timeouts?.scheduleToStartMs !== undefined) {
        // Queued = trap suspension, or the heartbeat-park
        // resume that re-queued this trap for a fresh attempt
        // (a resumed event after the last dispatch). A plain
        // re-dispatch (crash recovery, gate answer) is the
        // same attempt continuing — its start was already
        // judged, so no schedule check re-fires.
        const events = this.journal(runId);
        let lastDispatchIdx = -1;
        let queuedAtMs: number | null = null;
        for (let i = 0; i < events.length; i++) {
          const e = events[i];
          if (e.trapId !== trapEv.trapId) continue;
          if (e.event === "trap-dispatch") lastDispatchIdx = i;
          if (e.event === "trap-timeout-resumed" && i > lastDispatchIdx) {
            queuedAtMs = typeof e.wallTs === "string" ? Date.parse(e.wallTs) : null;
          }
        }
        if (queuedAtMs === null && lastDispatchIdx === -1) {
          queuedAtMs = typeof trapEv.wallTs === "string" ? Date.parse(trapEv.wallTs) : null;
        }
        if (queuedAtMs !== null && Number.isFinite(queuedAtMs)) {
          const queuedMs = Date.now() - queuedAtMs;
          if (queuedMs > timeouts.scheduleToStartMs) {
            const thrown = trapTimeoutThrow(
              "schedule-to-start", timeouts.scheduleToStartMs, queuedMs,
              trapEv.type, trapEv.trapId, runId,
            );
            this.journalTrapTimeout(
              runId, trapEv.trapId, trapEv.type, trapEv.ordinal ?? 0,
              "schedule-to-start", "settled", timeouts.scheduleToStartMs, queuedMs,
              `${trapTimeoutPlain("schedule-to-start")}: ${thrown.message}`,
            );
            presetAns = { throw: thrown };
          }
        }
      }
      // A fresh attempt supersedes any earlier heartbeat park
      // in this process; a new miss re-arms it below.
      this.pendingHeartbeatPark.delete(runId);
      // G3: record the dispatch start. A crash after this point
      // leaves a trap-dispatch with no trap-dispatched — the
      // recovery check can tell a re-dispatch from a first dispatch
      // (and the profiler gets the dispatch timestamp BRA-73 asked
      // for). A second trap-dispatch for one trapId IS the visible
      // record of a re-dispatch — no separate event is needed.
      const priorDispatch = this.journal(runId).some(
        (e) => e.event === "trap-dispatch" && e.trapId === trapEv.trapId,
      );
      if (!presetAns) {
        this.journalEvent(runId, {
          event: "trap-dispatch",
          runId,
          trapId: trapEv.trapId,
          type: trapEv.type,
          ordinal: trapEv.ordinal ?? 0,
          ...(priorDispatch ? { redispatched: true } : {}),
          ...(timeouts ? { timeouts } : {}),
        });
      }
      // BRA-49: the in-engine decide path still goes through the
      // dispatch quota — a configured decision rate waits for its
      // slot (bounded: the window is 1s). Default unlimited: no wait.
      if (trapEv.type === "decide") {
        const waitMs = this.decideQuotas.waitMsForDecision(Date.now());
        if (waitMs > 0) Bun.sleepSync(waitMs);
        this.decideQuotas.noteDecision(Date.now());
      }
      // BRA-49 cost actual: time the trap dispatch in-process and
      // append it to the cost log. The same measurement is journaled
      // on the trap-result event (BRA-57: the journal now carries
      // wallTs + per-trap wallMs — the cost log stays the scheduler's
      // input, the journal is the profiler's). The site is
      // the extraction key: `job:<spec>` for job traps, the trap
      // type otherwise — the same namespace the pool server uses.
      // A gate trap answered from the host queue was answered by the
      // host (a human), not the adapter — record "host" as its
      // adapter, so the journal never misattributes it.
      const fromHostGateQueue =
        trapEv.type === "gate" && this.readGateAnswers(runId).length > 0;
      const startedAt = Date.now();
      let ans = presetAns ??
        this.dispatchTrap(runId, trapEv.trapId, trapEv.type, trapEv.arg, trapEv.ordinal ?? 0);
      const settledAt = Date.now();
      const wallMs = settledAt - startedAt;
      if (ans !== HOLD && timeouts && !presetAns) {
        // Start-to-close + heartbeat judgement (trap-timeouts
        // slice). Adapters that spawn kill at the bounds
        // live; this host measurement is the backstop no
        // adapter can overrun silently, and the only judge
        // for in-process answers. Whichever deadline lapsed
        // first names the outcome: heartbeat parks held
        // (resumable), start-to-close settles named.
        const missed = (ans as any).heartbeatMissed as
          | { gapMs: number; lastSignalAt: string | null }
          | undefined;
        let hb: { gapMs: number; lastSignalAt: string | null; deadlineMs: number } | null = null;
        if (missed) {
          hb = { ...missed, deadlineMs: settledAt };
        } else if (timeouts.heartbeatMs !== undefined) {
          this.refreshJournal(runId);
          const signals = this.journal(runId)
            .filter((e) => e.event === "trap-progress" && e.trapId === trapEv.trapId)
            .map((e) => (typeof e.wallTs === "string" ? Date.parse(e.wallTs) : NaN));
          const { gapMs, gapStartMs } = heartbeatGap(startedAt, signals, settledAt);
          if (gapMs > timeouts.heartbeatMs) {
            hb = {
              gapMs,
              lastSignalAt: gapStartMs === null ? null : new Date(gapStartMs).toISOString(),
              deadlineMs: (gapStartMs ?? startedAt) + timeouts.heartbeatMs,
            };
          }
        }
        const scBound = timeouts.startToCloseMs;
        const alreadyTimeoutThrow =
          "throw" in ans && (ans.throw as any)?.name === "TrapTimeout";
        const scLapsed = scBound !== undefined && wallMs > scBound && !alreadyTimeoutThrow;
        const scDeadlineMs = scBound !== undefined ? startedAt + scBound : Number.POSITIVE_INFINITY;
        if (hb && (!scLapsed || hb.deadlineMs < scDeadlineMs)) {
          const boundMs = timeouts.heartbeatMs ?? Math.round(hb.gapMs);
          const detail =
            `${trapTimeoutPlain("heartbeat")}: ${trapEv.type} trap ${trapEv.trapId} for run ${runId} ` +
            `went ${Math.round(hb.gapMs)}ms without a heartbeat signal, over its ${boundMs}ms heartbeat bound — ` +
            `parked held (not failed), attempt answer discarded; resume with: agentts inbox resume ${runId}`;
          this.parkHeartbeat(runId, {
            trapId: trapEv.trapId,
            type: trapEv.type,
            ordinal: trapEv.ordinal ?? 0,
            heartbeatMs: boundMs,
            gapMs: Math.round(hb.gapMs),
            lastSignalAt: hb.lastSignalAt,
            parkedAt: new Date(settledAt).toISOString(),
            detail,
          });
          return 2;
        }
        if (scLapsed) {
          const thrown = trapTimeoutThrow(
            "start-to-close", scBound!, wallMs, trapEv.type, trapEv.trapId, runId,
          );
          this.journalTrapTimeout(
            runId, trapEv.trapId, trapEv.type, trapEv.ordinal ?? 0,
            "start-to-close", "settled", scBound!, wallMs,
            `${trapTimeoutPlain("start-to-close")}: ${thrown.message}`,
          );
          ans = {
            throw: thrown,
            ...(typeof (ans as any).worker === "string" ? { worker: (ans as any).worker } : {}),
            ...(typeof (ans as any).tokens === "number" ? { tokens: (ans as any).tokens } : {}),
          };
        } else if (alreadyTimeoutThrow) {
          // Adapter killed at the bound live and named it;
          // journal the taxonomy event host-side (once).
          const t = (ans as any).throw;
          if (t.kind === "start-to-close" || t.kind === "schedule-to-start") {
            this.journalTrapTimeout(
              runId, trapEv.trapId, trapEv.type, trapEv.ordinal ?? 0,
              t.kind, "settled",
              typeof t.boundMs === "number" ? t.boundMs : (scBound ?? wallMs),
              typeof t.observedMs === "number" ? t.observedMs : wallMs,
              `${trapTimeoutPlain(t.kind)}: ${typeof t.message === "string" ? t.message : "timeout"}`,
            );
          }
        }
      }
      appendTrapActual(path.join(this.stateDir, "cost-actuals.jsonl"), {
        site: siteKeyFor(trapEv.type, trapEv.arg),
        ms: wallMs,
        runId,
        trapId: trapEv.trapId,
      });
      if (ans === HOLD) return 2;
      this.pendingGate.delete(runId);
      // G3: record the dispatch RESULT before resuming. The answer
      // is the final validated (possibly repaired) one — exactly
      // what deliverResult/deliverThrow will deliver. A crash
      // between here and the resume leaves the answer in the
      // journal; recovery delivers it instead of re-dispatching.
      // (The C host will journal the same result again as
      // trap-result on a successful resume — the duplication is the
      // price of having the result before the resume, and the
      // journal already carries full results.)
      // BRA-119: an auto-answered gate is marked AND logged loudly.
      // A gate the mock adapter answered "yes" by itself had no
      // human behind it — the journal event carries `auto: true`
      // (and the answer carries it in `result`, via the TrapAnswer
      // provenance), and the log line names the run and the trap so
      // an operator reading the run output can see the checkpoint
      // did not hold. A delivered (human) answer never carries it.
      const autoAnswered = trapEv.type === "gate" && (ans as any).auto === true;
      if (autoAnswered) {
        console.error(
          `GATE AUTO-ANSWERED: run ${runId} trap ${trapEv.trapId} answered "yes" with no human input ` +
            `(--gates auto is the default; pass --gates hold on BOTH run/submit and queue run for a real human checkpoint)`,
        );
      }
      // BRA-120: a canned exec answer is marked, not logged again —
      // the mock adapter already logged CANNED EXEC naming the
      // command. The journal event carries `canned: true` (and the
      // answer carries it in `result`, via the TrapAnswer
      // provenance) so a journal reader sees the exec was simulated.
      const cannedExec = trapEv.type === "exec" && (ans as any).canned === true;
      // Trap cache: a hit is named on the journal events, like
      // canned — cacheHit + the cacheKey naming the entry on disk
      // (the answer carries both in `result` too, via provenance).
      const cacheHitExec = trapEv.type === "exec" && (ans as any).cacheHit === true;
      this.journalEvent(runId, {
        event: "trap-dispatched",
        runId,
        trapId: trapEv.trapId,
        type: trapEv.type,
        ordinal: trapEv.ordinal ?? 0,
        result: ans,
        adapter: fromHostGateQueue ? "host" : this.adapter.name,
        wallMs,
        // Declared token estimate (backlog slice 4): recorded so
        // runCostUsage can charge the trap in any process when the
        // answer reported no actuals.
        ...(typeof trapEv.arg?.tokensEst === "number" ? { tokensEst: trapEv.arg.tokensEst } : {}),
        ...(autoAnswered ? { auto: true as const } : {}),
        ...(cannedExec ? { canned: true as const } : {}),
        ...(cacheHitExec ? { cacheHit: true as const } : {}),
        ...(cacheHitExec && typeof (ans as any).cacheKey === "string"
          ? { cacheKey: (ans as any).cacheKey as string }
          : {}),
        ...(timeouts ? { timeouts } : {}),
      });
      // TEST HOOK (BRA-75): crash after dispatch, before resume —
      // simulates a host SIGKILL in the G3 window (dispatch done,
      // resume not yet delivered). Env-gated, off by default; the
      // fault-injection test (tests/test-bra75.ts) sets it for the
      // drive child only. Exit 137 = 128 + SIGKILL.
      if (process.env.AGENTTS_CRASH_AFTER_DISPATCH === "1") process.exit(137);
      // BRA-57: record dispatch provenance for the trap-result /
      // trap-error event the C host emits on resume (attached in
      // ingestLog). The wall time is measured here, around the whole
      // dispatch including repairs.
      this.pendingTrapMeta.set(trapEv.trapId, {
        adapter: fromHostGateQueue ? "host" : this.adapter.name,
        ...(typeof (ans as any).worker === "string" ? { worker: (ans as any).worker as string } : {}),
        wallMs,
        ...(typeof (ans as any).tokens === "number" ? { tokens: (ans as any).tokens as number } : {}),
        // BRA-119: carry the auto marking to the trap-result event
        // (attached at ingest, like worker/tokens) so the journal
        // reader sees the answer was auto without digging into
        // trap-dispatched.
        ...(autoAnswered ? { auto: true as const } : {}),
        // BRA-120: same for canned — the trap-result event carries
        // the marking so a journal reader sees the exec was
        // simulated from the result event alone.
        ...(cannedExec ? { canned: true as const } : {}),
        // Trap cache: same for cacheHit/cacheKey — the trap-result
        // event names the hit so a journal reader sees the exec
        // was not re-run, from the result event alone.
        ...(cacheHitExec ? { cacheHit: true as const } : {}),
        ...(cacheHitExec && typeof (ans as any).cacheKey === "string"
          ? { cacheKey: (ans as any).cacheKey as string }
          : {}),
      });
      if ("throw" in ans) rc = this.deliverThrow(runId, ans.throw);
      else rc = this.deliverResult(runId, ans.value);
      return rc;
    }
    if (rc === 3) {
      const fork = this.lastFork(runId);
      if (!fork) throw new Error(`no fork event in journal for ${runId}`);
      if (!fork.childRuns.length) {
        if (opts.allowUnresolved) return 3;
        throw new Error(`fork ${fork.forkId} has no children and the drive is not bounded`);
      }
      // BRA-90: the join slice resumes the parent's checkpoint
      // (loadBlob inside runJoinSlice), so it carries the chain env
      // for the parent's manifest.
      const env = { AGENTTS_RUN_ID: runId, ...this.chainEnvFor(runId) };
      if (fork.kind === "all") rc = this.doAllJoin(entry.snap, entry.out, entry.log, env, fork);
      else if (fork.kind === "any") rc = this.doAnyJoin(entry.snap, entry.out, entry.log, env, fork);
      else if (fork.kind === "race") rc = this.doRaceJoin(entry.snap, entry.out, entry.log, env, fork);
      else throw new Error(`unknown fork kind ${fork.kind}`);
      const e2 = this.registry.get(runId);
      if (e2) {
        e2.rc = rc;
        this.refresh(e2);
        if (rc === 2 || rc === 3) this.storeBlob(runId, entry.snap);
        this.saveRunEntry(runId);
      }
      return rc;
    }
    return rc;
  }

  /**
   * Drive one run to completion (private — the run path is submit →
   * runQueue → result; this is the engine primitive runQueue and
   * the join machinery use, not a run mode). Returns the final exit
   * code: 0 done, 1 error, 2 suspended at a held gate (see
   * isGatePending), 3 still suspended at a 0-branch fork when
   * allowUnresolved. Throws on plugin errors (branch failure,
   * snapshot touched, missing schema).
   */
  private driveToCompletion(runId: string, opts: { allowUnresolved?: boolean } = {}): number {
    const entry = this.registry.get(runId);
    if (!entry) {
      const f = this.finished.get(runId);
      if (f !== undefined) return f;
      throw new Error(`no run entry for ${runId}`);
    }
    let rc = entry.rc!;
    let rounds = 0;
    while (rc === 2 || rc === 3) {
      // BRA-211 check-then-act: before EACH advance, re-read the
      // run's cancelled flag from the live queue. A cancel landing
      // mid-drive (from another process — the CLI `agentts cancel`
      // flips the entry while this drive is between steps) stops
      // the drive at the next step boundary: the run stays suspended
      // with its blob intact (rc 2), and runQueue's final flip
      // preserves "cancelled" over the drive's outcome, so nothing
      // is driven after the cancel and no completion/failure is
      // reported. The run's state is the source of truth — this
      // drive's snapshot never overrides it. The check comes before
      // the cap below, so a cancelled run stops quietly instead of
      // throwing a drive-cap error. A run with no queue entry (a
      // child, driven as part of its parent's step) has no flag to
      // check — see isRunCancelled.
      if (this.isRunCancelled(runId)) return 2;
      rounds++;
      if (rounds > MAX_DRIVE_ROUNDS) {
        // G12 (BRA-76): the cap is a loud, named error — not a
        // silent stop. The journal records it (the queue entry's
        // error alone would leave `status` showing "suspended" with
        // no reason — see the pre-fix 60-sleep run, whose journal
        // ended at the trap-50 suspension with no mention of the
        // cap). The run is left suspended at a trap with its blob
        // intact; runQueue marks the entry failed with this message.
        this.journalEvent(runId, {
          event: "drive-cap",
          runId,
          cap: MAX_DRIVE_ROUNDS,
          rounds,
          reason: `run needed more than ${MAX_DRIVE_ROUNDS} suspensions in one uninterrupted drive — split the workflow into fewer than ${MAX_DRIVE_ROUNDS} traps per drive`,
        });
        throw new DriveCapError(
          `run ${runId} exceeded the drive cap of ${MAX_DRIVE_ROUNDS} rounds (hit round ${rounds}) — split the workflow into fewer than ${MAX_DRIVE_ROUNDS} traps per drive, or start a fresh run; the run is suspended at a trap with its snapshot blob intact at ${this.blobPath(runId)}`,
        );
      }
      rc = this.driveStep(runId, opts);
      // A held gate stops the drive here (rc stays 2): the run is
      // suspended until the test delivers an answer. Without this
      // the loop would re-dispatch the same held gate forever. The
      // same holds for a run trap whose CHILD is held (BRA-105): the
      // re-dispatch would drive the same held child forever, so the
      // loop stops when the run is held directly or transitively.
      if (this.pendingGate.has(runId) || this.pendingCostPark.has(runId) || this.pendingHeartbeatPark.has(runId) || this.hasHeldChildRun(runId)) return 2;
      if (opts.allowUnresolved && rc === 3) {
        const fork = this.lastFork(runId);
        if (fork && !fork.childRuns.length) return 3;
      }
    }
    return rc;
  }

  /**
   * Start every branch of a fork-suspended run WITHOUT driving them
   * (each child suspends at its first trap/combinator or completes).
   * The parent stays suspended and its snapshot is untouched. This is
   * the hook cancellation tests use: start the tree, then cancel it
   * deepest-first. Normal driving (driveToCompletion()) starts branches and joins
   * them in one step; this exposes the start step separately.
   */
  startForkBranches(runId: string): string[] {
    const entry = this.registry.get(runId);
    if (!entry || entry.rc !== 3 || !entry.fork) {
      throw new Error(`run ${runId} is not suspended at a combinator`);
    }
    const fork = entry.fork;
    const children: string[] = fork.childRuns;
    for (let i = 0; i < children.length; i++) {
      this.startBranch(children[i], entry.snap, i, entry.env, fork.forkId, runId);
    }
    return children;
  }

  /** Is a run suspended at a gate trap? Derived from the journal (the
   * source of truth), not the in-memory pendingGate set — a fresh
   * Host over the same stateDir must be able to deliver a gate answer
   * to a run another process suspended. */
  isGateSuspended(runId: string): boolean {
    return this.pendingGateTrap(runId) !== null;
  }

  /** The unresolved gate trap a run is suspended at, or null.
   * Journal-derived (see isGateSuspended): the last trap event with
   * no trap-result/trap-error after it, when it is a gate. The trap
   * arg carries the question/options and, for a named signal gate,
   * the signal name — signalRun/queryRun read it from here, never
   * from in-memory state a fresh process would not have. */
  private pendingGateTrap(runId: string): any | null {
    const entry = this.registry.get(runId);
    if (!entry || entry.rc !== 2) return null;
    // A terminal queue entry has no pending gate (slice 8): a
    // held run cancelled — manually or superseded by a
    // concurrency-group cancel-in-progress — still has the
    // unresolved gate trap in its journal, but answering it
    // would queue a stale answer that a later re-submit of the
    // same runId could consume. signalRun/deliverGate/query all
    // read pending-ness from here, so the guard lives here.
    const queued = this.latestQueueEntry(this.readQueue(), runId);
    if (queued && (queued.status === "done" || queued.status === "failed" || queued.status === "cancelled")) {
      return null;
    }
    let lastTrap: any = null;
    let resolvedAfter = false;
    let envGate: any = null;
    let agentPark: any = null;
    for (const e of this.journal(runId)) {
      if (e.event === "trap") {
        lastTrap = e;
        resolvedAfter = false;
        envGate = null;
        agentPark = null;
      } else if (e.event === "trap-result" || e.event === "trap-error") {
        resolvedAfter = true;
      } else if (
        e.event === "gate-held" &&
        typeof e.environment === "string" &&
        lastTrap !== null &&
        e.trapId === lastTrap.trapId
      ) {
        // Slice 18: protected-environment hold on an exec
        // trap. Approved/denied events after it settle the
        // gate (the exec then dispatches or refuses), so
        // only an unsettled hold is pending.
        envGate = e;
      } else if (
        (e.event === "environment-approved" || e.event === "environment-denied") &&
        envGate !== null &&
        e.trapId === envGate.trapId
      ) {
        envGate = null;
      } else if (
        (e.event === "eval-parked" || e.event === "structured-parked" || e.event === "grounded-answer-parked" ||
          e.event === "approval-parked" || e.event === "approval-escalated" ||
          e.event === "feedback-parked" || e.event === "budget-parked" ||
          e.event === "assertion-parked") &&
        lastTrap !== null &&
        e.trapId === lastTrap.trapId
      ) {
        // Agent-trap park (PM 2026-12-23b slices 3/5, 23c
        // slice 3): an eval below threshold / structured
        // output exhausted / grounded answer uncited parks
        // like a gate; the park event carries the
        // question/options deliverGate/inbox read. A settled
        // event (overridden/accepted/failed) clears it.
        agentPark = e;
      } else if (
        (e.event === "eval-overridden" || e.event === "eval-failed" ||
          e.event === "structured-accepted" || e.event === "structured-failed" ||
          e.event === "grounded-answer-overridden" || e.event === "grounded-answer-failed" ||
          e.event === "approval-approved" || e.event === "approval-rejected" ||
          e.event === "approval-expired" || e.event === "feedback-recorded" || e.event === "budget-raised" ||
          e.event === "assertion-overridden" || e.event === "assertion-failed") &&
        agentPark !== null &&
        e.trapId === agentPark.trapId
      ) {
        agentPark = null;
      }
    }
    if (lastTrap === null || resolvedAfter) return null;
    if (lastTrap.type === "gate") return lastTrap;
    if ((lastTrap.type === "evalHarness" || lastTrap.type === "structuredOutput" || lastTrap.type === "groundedAnswer" || lastTrap.type === "approvalEscalation" || lastTrap.type === "feedback" || lastTrap.type === "budgetAlert" || lastTrap.type === "assertion") && agentPark !== null) {
      return {
        ...lastTrap,
        arg: {
          ...(lastTrap.arg ?? {}),
          question: agentPark.question ?? null,
          options: agentPark.options ?? [],
        },
      };
    }
    if (lastTrap.type === "exec" && envGate !== null) {
      // Enrich a copy with the gate's question/options/
      // environment so deliverGate/query/inbox read one
      // shape; the journal trap event itself is untouched.
      return {
        ...lastTrap,
        arg: {
          ...(lastTrap.arg ?? {}),
          question: envGate.question ?? null,
          options: envGate.options ?? ["yes", "no"],
          environment: envGate.environment,
          secrets: envGate.secrets ?? [],
        },
      };
    }
    return null;
  }

  /** The pending named signal for a run, or null when the run is
   * not suspended at a named signal gate (unnamed gate, other trap,
   * terminal, unknown). */
  pendingSignal(runId: string): PendingSignal | null {
    const trap = this.pendingGateTrap(runId);
    const name = trap?.arg?.signal;
    if (!trap || typeof name !== "string" || !name) return null;
    // Delivered = a validated answer is queued on disk, OR the
    // journal already records a signal-delivered for THIS trap
    // (after its trap event — an earlier same-name signal trap in
    // the same run does not count). The journal half closes the
    // window where a drive has consumed the queued answer but the
    // trap-result has not landed yet: a duplicate signal there
    // would otherwise queue behind it and answer the NEXT gate.
    const events = this.journal(runId);
    let trapIdx = -1;
    for (let i = events.length - 1; i >= 0; i--) {
      if (events[i].event === "trap" && events[i].trapId === trap.trapId) { trapIdx = i; break; }
    }
    const journaled = events.slice(trapIdx + 1).some(
      (e) => e.event === "signal-delivered" && e.trapId === trap.trapId,
    );
    return {
      name,
      question: typeof trap.arg.question === "string" ? trap.arg.question : null,
      options: Array.isArray(trap.arg.options) ? trap.arg.options.filter((o: unknown) => typeof o === "string") : null,
      trapId: trap.trapId,
      delivered: journaled || this.readGateAnswers(runId).length > 0,
    };
  }

  /**
   * BRA-105: does this run have a run/call descendant held at a
   * gate? A child held at a gate holds its parent transitively —
   * the parent's drive ends rc 2 (suspended at the run trap) with
   * no gate pending under the PARENT's own runId, so runQueue
   * would mark it "failed" ("run exited 2") and never re-drive it.
   * Recursive: a grandchild's gate holds the child (no queue
   * entry of its own) and the parent above it. The tree is finite
   * and acyclic (child runIds derive from trapIds), so the
   * recursion terminates.
   */
  private hasHeldChildRun(runId: string): boolean {
    for (const e of this.journal(runId)) {
      if (e.event === "run-child" && typeof e.childRunId === "string") {
        const child = e.childRunId;
        if (
          this.pendingGate.has(child) ||
          this.isGateSuspended(child) ||
          this.pendingHeartbeatPark.has(child) ||
          this.heartbeatParkFor(child) !== null ||
          this.hasHeldChildRun(child)
        ) {
          return true;
        }
      }
    }
    return false;
  }

  /** Deliver a held gate's answer, then re-queue the run so `queue
   * run` drives it. Does NOT drive — the run path is submit →
   * runQueue → result, and deliver-gate is not a second drive mode.
   * The answer is persisted (queueGateAnswer writes it to disk), so
   * the driving process — possibly a different one — can read it. */
  deliverGate(runId: string, answer: unknown): void {
    // Slice 20: another namespace's gate cannot be answered
    // from here — same refusal as no gate pending.
    if (this.runNamespace(runId) !== this.namespace) {
      throw new Error(`no gate pending for ${runId}`);
    }
    if (!this.pendingGate.has(runId) && !this.isGateSuspended(runId)) {
      throw new Error(`no gate pending for ${runId}`);
    }
    // A named signal gate is answered only by signalRun with the
    // exact name + a validated payload — a plain deliver-gate here
    // would bypass the name/options check the workflow declared.
    const pending = this.pendingSignal(runId);
    if (pending) {
      throw new HostRefusalError(
        `deliver-gate refused: run ${runId} is waiting for signal "${pending.name}" — answer it with: agentts signal ${runId} ${pending.name} '{"answer":"..."}' --state-dir ${this.stateDir}`,
      );
    }
    // Agent-trap park (eval/structured/grounded): the answer must be
    // one of the park options exactly — a wrong answer queues
    // nothing (the resolver also refuses a queued garbage
    // answer named, for direct queue writes).
    const agentTrap = this.pendingGateTrap(runId);
    if (agentTrap && (agentTrap.type === "evalHarness" || agentTrap.type === "structuredOutput" || agentTrap.type === "groundedAnswer" || agentTrap.type === "approvalEscalation")) {
      const value =
        typeof answer === "string"
          ? answer
          : answer !== null && typeof answer === "object" && !Array.isArray(answer)
            ? (answer as any).answer
            : undefined;
      const options: string[] = Array.isArray(agentTrap.arg?.options) ? agentTrap.arg.options : [];
      if (typeof value !== "string" || !options.includes(value)) {
        throw new HostRefusalError(
          `deliver-gate refused: run ${runId} is parked at a ${agentTrap.type} trap — answer exactly {"answer":${options.map((o) => JSON.stringify(o)).join(" | ")}} (got ${JSON.stringify(answer)}); nothing queued`,
        );
      }
      this.deliverGateAnswer(runId, { answer: value });
      return;
    }
    // Slice 18: a protected-environment hold is answered
    // yes/no only. The decision is journaled
    // (environment-approved covers the run; environment-
    // denied refuses that exec) and NO gate answer is
    // queued — the pending trap is an exec, and a queued
    // answer would leak into the next real gate.
    const envTrap = this.pendingGateTrap(runId);
    if (envTrap?.type === "exec" && typeof envTrap.arg?.environment === "string") {
      const value =
        typeof answer === "string"
          ? answer
          : answer !== null && typeof answer === "object" && !Array.isArray(answer)
            ? (answer as any).answer
            : undefined;
      if (value !== "yes" && value !== "no") {
        throw new HostRefusalError(
          `deliver-gate refused: run ${runId} is held at the protected environment "${envTrap.arg.environment}" gate — answer exactly {"answer":"yes"} to approve or {"answer":"no"} to deny (got ${JSON.stringify(answer)}); nothing queued`,
        );
      }
      this.journalEvent(runId, {
        event: value === "yes" ? "environment-approved" : "environment-denied",
        runId,
        trapId: envTrap.trapId,
        environment: envTrap.arg.environment,
        secrets: envTrap.arg.secrets ?? [],
      });
      this.deliverGateAnswer(runId, answer, false);
      return;
    }
    this.deliverGateAnswer(runId, answer);
  }

  /** Human feedback (PM 2026-12-23c slice 6): validate a
   * rating/comment against the parked feedback trap's
   * declared scale and queue it — a wrong rating refuses
   * named before anything queues, the run stays held. */
  deliverFeedback(runId: string, input: { rating: unknown; comment?: unknown; by?: unknown }): { rating: number; comment: string; by: string } {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`feedback refused: no feedback pending for ${runId} — nothing queued`);
    }
    const pending = this.pendingGateTrap(runId);
    if (!pending || pending.type !== "feedback") {
      throw new HostRefusalError(
        `feedback refused: run ${runId} is not parked at a feedback trap — nothing queued`,
      );
    }
    const minRating = Number.isInteger(pending.arg?.minRating) ? pending.arg.minRating : 1;
    const maxRating = Number.isInteger(pending.arg?.maxRating) ? pending.arg.maxRating : 5;
    let answer: { rating: number; comment: string; by: string };
    try {
      answer = validateFeedbackAnswer(input, minRating, maxRating);
    } catch (e) {
      throw new HostRefusalError(
        `feedback refused: ${e instanceof Error ? e.message : String(e)} — nothing queued, run ${runId} stays held`,
      );
    }
    this.deliverGateAnswer(runId, { answer: "feedback", ...answer });
    return answer;
  }

  /** Queryable feedback (PM 2026-12-23c slice 6): pending +
   * recorded feedback for a run, from its journal. */
  listFeedback(runId: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`feedback refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`feedback refused: no run ${runId} — nothing to list`);
    }
    const recordedTraps = new Set(
      events.filter((e) => e.event === "feedback-recorded").map((e) => e.trapId),
    );
    const out: any[] = [];
    for (const e of events) {
      if (e.event === "feedback-parked" && !recordedTraps.has(e.trapId)) {
        out.push({
          status: "pending", feedbackId: e.feedbackId, runId,
          outputHash: e.outputHash, outputChars: e.outputChars,
          minRating: e.minRating, maxRating: e.maxRating,
          question: e.question ?? null,
        });
      } else if (e.event === "feedback-recorded") {
        out.push({
          status: "recorded", feedbackId: e.feedbackId, runId,
          rating: e.rating, comment: e.comment ?? "", by: e.by ?? "operator",
          outputHash: e.outputHash, outputChars: e.outputChars,
          minRating: e.minRating, maxRating: e.maxRating,
        });
      }
    }
    return out;
  }

  /** Budget raise (PM 2026-12-23d slice 3): validate an
   * operator cap raise against the parked budget trap's
   * spend/caps and queue it — a raise that does not clear
   * refuses named before anything queues, run stays held. */
  deliverBudgetRaise(runId: string, input: { raiseUsd?: unknown; raiseTokens?: unknown; by?: unknown }): { raiseUsd: number | null; raiseTokens: number | null; by: string } {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`budget-alert refused: no budget park pending for ${runId} — nothing queued`);
    }
    const pending = this.pendingGateTrap(runId);
    if (!pending || pending.type !== "budgetAlert") {
      throw new HostRefusalError(
        `budget-alert refused: run ${runId} is not parked at a budget-alert trap — nothing queued`,
      );
    }
    const parked = [...this.journal(runId)].reverse()
      .find((e) => e.event === "budget-parked" && e.trapId === pending.trapId);
    if (!parked) {
      throw new HostRefusalError(
        `budget-alert refused: run ${runId} has no budget-parked journal event — nothing queued`,
      );
    }
    let answer: { raiseUsd: number | null; raiseTokens: number | null; by: string };
    try {
      answer = validateBudgetRaiseAnswer(input, parked);
    } catch (e) {
      throw new HostRefusalError(
        `budget-alert refused: ${e instanceof Error ? e.message : String(e)} — nothing queued, run ${runId} stays held`,
      );
    }
    this.deliverGateAnswer(runId, { answer: "budget-raise", ...answer });
    return answer;
  }

  /** Queryable budget alerts (PM 2026-12-23d slice 3):
   * alerts + parks + raises for a run, from its journal. */
  listBudgetAlerts(runId: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`budget-alert refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`budget-alert refused: no run ${runId} — nothing to list`);
    }
    const raisedTraps = new Set(
      events.filter((e) => e.event === "budget-raised").map((e) => e.trapId),
    );
    const out: any[] = [];
    for (const e of events) {
      if (e.event === "budget-alert") {
        out.push({
          status: "alert", name: e.name, kind: e.kind, runId,
          costUsd: e.costUsd, tokens: e.tokens,
          capUsd: e.capUsd ?? null, capTokens: e.capTokens ?? null,
        });
      } else if (e.event === "budget-parked" && !raisedTraps.has(e.trapId)) {
        out.push({
          status: "parked", name: e.name, runId,
          costUsd: e.costUsd, tokens: e.tokens,
          capUsd: e.capUsd ?? null, capTokens: e.capTokens ?? null,
          question: e.question ?? null,
        });
      } else if (e.event === "budget-raised") {
        out.push({
          status: "raised", name: e.name, runId, by: e.by ?? "operator",
          costUsd: e.costUsd, tokens: e.tokens,
          capUsd: e.capUsd ?? null, capTokens: e.capTokens ?? null,
        });
      }
    }
    return out;
  }

  /** Queryable observations (PM 2026-12-23d slice 6):
   * recorded metric/event observations for a run, from
   * its journal, optionally filtered by name. */
  listObservations(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`observe refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`observe refused: no run ${runId} — nothing to list`);
    }
    return events
      .filter((e) => e.event === "observation-recorded" &&
        (name === undefined || e.name === name))
      .map((e) => ({
        observationId: e.observationId, runId, name: e.name, kind: e.kind,
        value: e.value ?? null, unit: e.unit ?? null,
        message: e.message ?? null, attributes: e.attributes ?? {},
      }));
  }

  /** Queryable retry attempts (PM 2026-12-23d slice 7):
   * journaled retry attempts + exhaustions for a run. */
  listRetries(runId: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`retry refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`retry refused: no run ${runId} — nothing to list`);
    }
    const out: any[] = [];
    for (const e of events) {
      if (e.event === "retry-attempt") {
        out.push({
          status: "attempt", name: e.name, runId,
          attempt: e.attempt, maxAttempts: e.maxAttempts,
          outcome: e.outcome, retry: e.retry, delayMs: e.delayMs,
          reason: e.reason, error: e.error ?? null,
        });
      } else if (e.event === "retry-exhausted") {
        out.push({
          status: "exhausted", name: e.name, runId,
          attempt: e.attempt, maxAttempts: e.maxAttempts, reason: e.reason,
        });
      }
    }
    return out;
  }

  /** Queryable circuit-breaker decisions (PM 2026-12-23e
   * slice 1): journaled calls + transitions + refusals
   * for a run, optionally filtered by key. */
  listCircuits(runId: string, key?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`circuit refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`circuit refused: no run ${runId} — nothing to list`);
    }
    const out: any[] = [];
    for (const e of events) {
      if (key !== undefined && e.key !== key) continue;
      if (e.event === "circuit-call") {
        out.push({
          status: "call", key: e.key, runId, outcome: e.outcome,
          stateBefore: e.stateBefore, stateAfter: e.stateAfter,
          allowed: e.allowed, failures: e.failures,
          failureThreshold: e.failureThreshold, cooldownMs: e.cooldownMs,
          reason: e.reason, error: e.error ?? null,
        });
      } else if (e.event === "circuit-opened" || e.event === "circuit-half-open" ||
          e.event === "circuit-closed" || e.event === "circuit-refused") {
        out.push({
          status: e.event.replace("circuit-", ""), key: e.key, runId,
          failures: e.failures ?? null,
          failureThreshold: e.failureThreshold ?? null,
          cooldownMs: e.cooldownMs ?? null,
          retryAfterMs: e.retryAfterMs ?? null, reason: e.reason ?? null,
        });
      }
    }
    return out;
  }

  /** Queryable fallback-chain attempts (PM 2026-12-23e
   * slice 2): journaled attempts + wins + exhaustions for
   * a run, optionally filtered by name. */
  listFallbacks(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`fallback refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`fallback refused: no run ${runId} — nothing to list`);
    }
    const out: any[] = [];
    for (const e of events) {
      if (name !== undefined && e.name !== name) continue;
      if (e.event === "fallback-attempt") {
        out.push({
          status: "attempt", name: e.name, runId, candidate: e.candidate,
          index: e.index, total: e.total, attempts: e.attempts,
          outcome: e.outcome, won: e.won, exhausted: e.exhausted,
          next: e.next ?? null, reason: e.reason, error: e.error ?? null,
        });
      } else if (e.event === "fallback-won") {
        out.push({
          status: "won", name: e.name, runId, candidate: e.candidate,
          index: e.index, attempts: e.attempts,
        });
      } else if (e.event === "fallback-exhausted") {
        out.push({
          status: "exhausted", name: e.name, runId, candidate: e.candidate,
          attempts: e.attempts, total: e.total,
        });
      }
    }
    return out;
  }


  /** Queryable consensus votes (PM 2026-12-23e slice 3):
   * journaled votes + decisions + parks for a run,
   * optionally filtered by name. */
  listConsensus(runId: string, name?: string): any[] {
    if (this.runNamespace(runId) !== this.namespace) {
      throw new HostRefusalError(`consensus refused: no run ${runId} in namespace "${this.namespace}"`);
    }
    const events = this.journal(runId);
    if (!events.length && !this.latestQueueEntry(this.readQueue(), runId)) {
      throw new HostRefusalError(`consensus refused: no run ${runId} — nothing to list`);
    }
    const out: any[] = [];
    for (const e of events) {
      if (name !== undefined && e.name !== name) continue;
      if (e.event === "consensus-vote") {
        out.push({
          status: "vote", name: e.name, runId, voter: e.voter,
          vote: e.vote, quorum: e.quorum, cast: e.cast,
          approvals: e.approvals, rejections: e.rejections,
          remaining: e.remaining, decided: e.decided,
          passed: e.passed, parked: e.parked, reason: e.reason,
          voteReason: e.voteReason ?? null,
        });
      } else if (e.event === "consensus-decided") {
        out.push({
          status: "decided", name: e.name, runId, quorum: e.quorum,
          approvals: e.approvals, rejections: e.rejections, cast: e.cast,
        });
      } else if (e.event === "consensus-parked") {
        out.push({
          status: "parked", name: e.name, runId, quorum: e.quorum,
          approvals: e.approvals, rejections: e.rejections,
          cast: e.cast, reason: e.reason,
        });
      }
    }
    return out;
  }

  /** Queue a gate answer + re-queue the run (and any held parent).
   * The shared tail of deliverGate and signalRun; callers validate
   * first. Does NOT drive. */
  private deliverGateAnswer(runId: string, answer: unknown, queueAnswer = true): void {
    if (queueAnswer) {
      this.queueGateAnswer(runId, answer);
      // Slice 6: an async run's gate answer is acked to the
      // operator here, so it is journaled (buffered in this
      // process, flushed on its clean exit) before the drive
      // consumes the queued copy — if the driver is then
      // killed before the trap-dispatched record flushes,
      // recovery re-delivers THIS answer instead of
      // re-asking the human (gate dispatch fallback).
      if (this.durabilityModeFor(runId) === "async") {
        const pending = this.pendingGateTrap(runId);
        this.journalEvent(runId, {
          event: "gate-answered",
          runId,
          ...(pending?.trapId ? { trapId: pending.trapId } : {}),
          answer,
        });
      }
    }
    this.pendingGate.delete(runId);
    // BRA-82: a read-modify-write — hold the enqueue lock across
    // it so a concurrent submit cannot interleave and lose either
    // the re-queue flip or the new entry.
    this.withQueueLock(() => {
      const q = this.readQueue();
      // Defect 25 (fix round): the most recent entry — a
      // [cancelled, held] pair is reachable (a re-queued entry
      // driven to a gate), and first-match would return the
      // cancelled entry, so the re-queue would never fire.
      const entry = this.latestQueueEntry(q, runId);
      if (entry && entry.status === "held") {
        entry.status = "queued";
        this.writeQueue(q);
      }
      // BRA-105: a gate held by a run/call CHILD holds its parent
      // transitively (runQueue marks the parent "held" via
      // hasHeldChildRun). Waking the child alone would leave the
      // parent held forever — re-queue the parent too, so the next
      // queue drive resumes the child through the parent's
      // re-dispatch. Walk up the parentage chain (a grandchild's
      // gate holds the child, which has no queue entry, and the
      // parent above it) until a held queue entry is found.
      let up = this.registry.get(runId)?.parentRunId;
      while (up) {
        const parentEntry = this.latestQueueEntry(q, up);
        if (parentEntry && parentEntry.status === "held") {
          parentEntry.status = "queued";
          this.writeQueue(q);
          break;
        }
        up = this.registry.get(up)?.parentRunId;
      }
    });
    // The run can be driven again — wake the tick agent so it
    // drives the queue instead of waiting out its tick timeout.
    this.notifyEvent("gate-answered", { runId });
  }

  /**
   * Deliver a named signal to a suspended run (signals + queries
   * slice) — the agent nudge: `agentts signal <runId> <name>
   * '{"answer":"..."}'`. The workflow declared the checkpoint with
   * gate({ signal: "<name>", question, options? }); the run holds
   * there (no adapter auto-answers it) until this delivers.
   *
   * Validated BEFORE anything is queued, every refusal named
   * (HostRefusalError, nothing written):
   *   - malformed signal name;
   *   - unknown run (no queue entry, no registry entry, no journal);
   *   - run not waiting for a signal (terminal/queued/other trap —
   *     the status is named; an unnamed gate names deliver-gate);
   *   - wrong name — the pending name is named;
   *   - duplicate — a validated answer is already queued awaiting
   *     the drive (queueing a second would answer the NEXT gate);
   *   - payload not exactly {answer: <non-empty string>}, or the
   *     answer is not one of the declared options.
   * The whole check-then-queue runs under the enqueue lock, so two
   * concurrent signal processes cannot both pass the duplicate
   * check. On success the answer is persisted (gate-answers file),
   * the run re-queued, a `signal-delivered` journal event recorded,
   * and the tick agent woken (gate-answered) — a fresh process
   * after a restart delivers exactly the same way, since the
   * pending signal is journal-derived. Does NOT drive: the next
   * `queue run` resumes the run with the answer.
   */
  signalRun(runId: string, name: string, payload: unknown): { runId: string; signal: string; trapId: string; status: "queued" } {
    if (typeof name !== "string" || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) {
      throw new HostRefusalError(
        `signal refused: ${JSON.stringify(name)} is not a valid signal name (must match /^[A-Za-z][A-Za-z0-9_-]*$/) — nothing queued`,
      );
    }
    return this.withQueueLock(() => {
      const queueEntry = this.latestQueueEntry(this.readQueue(), runId);
      if (
        this.runNamespace(runId) !== this.namespace ||
        (!queueEntry && !this.registry.has(runId) && this.journal(runId).length === 0)
      ) {
        throw new HostRefusalError(`signal refused: no run ${runId} in ${this.stateDir} — nothing queued`);
      }
      const pending = this.pendingSignal(runId);
      if (!pending) {
        if (this.pendingGateTrap(runId)) {
          throw new HostRefusalError(
            `signal "${name}" refused: run ${runId} is held at an unnamed gate — answer it with deliver-gate, not signal; nothing queued`,
          );
        }
        const status = queueEntry?.status ?? "unknown";
        throw new HostRefusalError(
          `signal "${name}" refused: run ${runId} is not waiting for a signal (status ${status}) — nothing queued`,
        );
      }
      if (pending.name !== name) {
        throw new HostRefusalError(
          `signal refused: run ${runId} is waiting for signal "${pending.name}", not "${name}" — nothing queued`,
        );
      }
      if (pending.delivered) {
        throw new HostRefusalError(
          `signal "${name}" refused: a validated answer for run ${runId} is already delivered and awaiting the queue drive — duplicate refused, nothing queued`,
        );
      }
      if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
        throw new HostRefusalError(
          `signal "${name}" refused: payload must be a JSON object {"answer":"..."} (got ${JSON.stringify(payload) ?? String(payload)}) — nothing queued`,
        );
      }
      const keys = Object.keys(payload as Record<string, unknown>);
      const answer = (payload as Record<string, unknown>).answer;
      if (keys.length !== 1 || keys[0] !== "answer" || typeof answer !== "string" || !answer) {
        throw new HostRefusalError(
          `signal "${name}" refused: payload must be exactly {"answer": <non-empty string>} (got ${JSON.stringify(payload)}) — nothing queued`,
        );
      }
      if (pending.options && pending.options.length > 0 && !pending.options.includes(answer)) {
        throw new HostRefusalError(
          `signal "${name}" refused: answer ${JSON.stringify(answer)} is not one of the declared options ${JSON.stringify(pending.options)} for run ${runId} — nothing queued`,
        );
      }
      this.deliverGateAnswer(runId, { answer });
      this.journalEvent(runId, {
        event: "signal-delivered",
        runId,
        trapId: pending.trapId,
        signal: name,
        answer,
      });
      // Workflow-from-chat (slice 7): approving a gated first run
      // records the hash's approval, so later submissions of the
      // same instruction compile the approved (ungated) variant.
      // Written after the answer is queued; a write failure fails
      // closed (the next submission is gated again) and is named
      // on stderr + journal, never silent. "reject" records
      // nothing — the run fails named at the gate and the next
      // submission is gated again.
      const chat = queueEntry?.chatWorkflow;
      if (chat?.gated && name === CHAT_APPROVE_SIGNAL && answer === "approve") {
        // Slice 20: approval is per-namespace — approving in
        // one project never ungates another's first run.
        const approvalPath = this.namespace === DEFAULT_NAMESPACE
          ? path.join(this.stateDir, "chat-workflows", `${chat.hash}.approval.json`)
          : path.join(this.stateDir, "chat-workflows", this.namespace, `${chat.hash}.approval.json`);
        try {
          fs.mkdirSync(path.dirname(approvalPath), { recursive: true });
          atomicWriteFile(
            approvalPath,
            `${JSON.stringify(
              { hash: chat.hash, title: chat.title, runId, approvedAt: new Date().toISOString() },
              null,
              2,
            )}\n`,
          );
          this.journalEvent(runId, {
            event: "chat-workflow-approved",
            runId,
            hash: chat.hash,
          });
        } catch (e) {
          console.error(
            `chat-workflow approval for ${chat.hash.slice(0, 12)} could not be recorded (${e instanceof Error ? e.message : String(e)}) — the next submission will be gated again`,
          );
        }
      }
      return { runId, signal: name, trapId: pending.trapId, status: "queued" as const };
    });
  }

  /** Every fanout-* event of a run, including the branch-ok /
   * branch-failed markers journaled inside fork branch runs
   * (next-slices slice 7): begin/done/failed land in the
   * parent's journal, per-branch outcomes in the branch
   * journals — query aggregates the whole tree so one record
   * names the fanout and each branch's outcome. Fork
   * descendants are walked recursively (nested fanouts);
   * events dedupe by trapId and order by wallTs, then op rank
   * (begin < branch < done/failed), then branch index. */
  private fanoutEventsFor(runId: string): any[] {
    const out: any[] = [];
    const seenRuns = new Set<string>();
    const seenTraps = new Set<string>();
    const walk = (id: string): void => {
      if (seenRuns.has(id)) return;
      seenRuns.add(id);
      for (const e of this.journal(id)) {
        if (typeof e.event === "string" && e.event.startsWith("fanout-")) {
          const key = typeof e.trapId === "string" ? e.trapId : null;
          if (key && seenTraps.has(key)) continue;
          if (key) seenTraps.add(key);
          out.push(e);
        }
        if (e.event === "fork" && Array.isArray(e.childRuns)) {
          for (const child of e.childRuns) {
            if (typeof child === "string") walk(child);
          }
        }
      }
    };
    walk(runId);
    const rank = (e: any): number =>
      e.event === "fanout-begin" ? 0 : e.event === "fanout-done" || e.event === "fanout-failed" ? 2 : 1;
    return out
      .map((e, i) => ({ e, i }))
      .sort((a, b) => {
        const ta = typeof a.e.wallTs === "string" ? a.e.wallTs : "";
        const tb = typeof b.e.wallTs === "string" ? b.e.wallTs : "";
        if (ta !== tb) return ta < tb ? -1 : 1;
        const ra = rank(a.e);
        const rb = rank(b.e);
        if (ra !== rb) return ra - rb;
        const ia = typeof a.e.index === "number" ? a.e.index : -1;
        const ib = typeof b.e.index === "number" ? b.e.index : -1;
        if (ia !== ib) return ia - ib;
        return a.i - b.i;
      })
      .map(({ e }) => e);
  }

  /**
   * Read a run's state mid-flight (signals + queries slice) —
   * `agentts query <runId> [name]`. Journal + queue derived, drives
   * nothing, writes nothing. With a name, the query is for that
   * signal specifically: a run not waiting for that exact name is
   * refused, named (the pending name, or the run's status). An
   * unknown run is refused named. Without a name, any known run
   * answers — held, queued, or terminal — with pendingSignal null
   * when no named signal is pending.
   */
  queryRun(runId: string, name?: string): RunQuery {
    if (name !== undefined && !/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) {
      throw new HostRefusalError(
        `query refused: ${JSON.stringify(name)} is not a valid signal name (must match /^[A-Za-z][A-Za-z0-9_-]*$/)`,
      );
    }
    const queueEntry = this.latestQueueEntry(this.readQueue(), runId);
    const events = this.journal(runId);
    if (
      this.runNamespace(runId) !== this.namespace ||
      (!queueEntry && !this.registry.has(runId) && events.length === 0)
    ) {
      throw new HostRefusalError(`query refused: no run ${runId} in ${this.stateDir}`);
    }
    const pending = this.pendingSignal(runId);
    if (name !== undefined && pending?.name !== name) {
      throw new HostRefusalError(
        pending
          ? `query refused: run ${runId} is waiting for signal "${pending.name}", not "${name}"`
          : `query refused: run ${runId} is not waiting for signal "${name}" (status ${queueEntry?.status ?? "unknown"})`,
      );
    }
    let status = queueEntry?.status as string | undefined;
    if (!status) {
      if (events.some((e) => e.event === "lifecycle" && e.lifecycle === "completed")) status = "done";
      else if (events.some((e) => e.event === "lifecycle" && e.lifecycle === "failed")) status = "failed";
      else if (pending || this.pendingGateTrap(runId)) status = "held";
      else status = "running";
    }
    const traps = events.filter((e) => e.event === "trap");
    const last = traps.length ? traps[traps.length - 1] : null;
    // Slice 13: detached children of this run, from the queue
    // record (latest entry per child runId, enqueue order).
    const queueNow = this.readQueue();
    const latestByRun = new Map<string, QueueEntry>();
    for (const e of queueNow) latestByRun.set(e.runId, e);
    const children = [...latestByRun.values()]
      .filter((e) => e.child?.parentRunId === runId)
      .map((e) => ({
        runId: e.runId,
        workflow: e.child!.workflow,
        parentClosePolicy: e.child!.parentClosePolicy,
        status: e.status,
        parentCloseAction: e.child!.parentClosed?.action ?? null,
      }));
    return {
      runId,
      namespace: this.namespace,
      status,
      workflow: queueEntry?.workflowPath ?? null,
      pendingSignal: pending,
      trapsResolved: events.filter((e) => e.event === "trap-result" || e.event === "trap-error").length,
      lastTrap: last ? { trapId: last.trapId, type: last.type } : null,
      costBudget: queueEntry?.costBudget ?? null,
      usage: this.runCostUsage(runId),
      costPark: queueEntry?.costPark ?? null,
      heartbeatPark: this.heartbeatParkFor(runId),
      trapTimeouts: events
        .filter((e) => e.event === "trap-timeout")
        .map((e) => ({
          trapId: e.trapId,
          type: e.type,
          kind: e.kind,
          action: e.action,
          boundMs: e.boundMs,
          observedMs: e.observedMs,
          detail: typeof e.detail === "string" ? e.detail : "",
        })),
      concurrencyGroup: queueEntry?.concurrencyGroup ?? null,
      pool: queueEntry?.pool ?? null,
      poolWait: queueEntry?.poolWait ?? null,
      poolAdmittedAt: queueEntry?.poolAdmittedAt ?? null,
      webhook: queueEntry?.webhook ?? null,
      deadline: queueEntry?.deadline ?? null,
      deadlineAlert: queueEntry?.deadlineAlert ?? null,
      forecast: queueEntry?.deadline ? this.forecastForEntry(queueEntry) : null,
      cancelInProgress: queueEntry?.cancelInProgress === true,
      supersededBy: queueEntry?.supersededBy ?? null,
      supersededRunIds: queueEntry?.supersededRunIds ?? [],
      idempotencyKey: queueEntry?.idempotencyKey ?? null,
      automation: queueEntry?.automation ?? null,
      asset: queueEntry?.asset ?? null,
      child: queueEntry?.child ?? null,
      children,
      cancelRequested: queueEntry?.cancelRequested ?? null,
      schedule: queueEntry?.schedule ?? null,
      pendingTimer: this.pendingTimer(runId),
      progress: this.progressSummary(runId),
      sagas: events
        .filter((e) => typeof e.event === "string" && e.event.startsWith("saga-"))
        .map((e) => ({
          op: e.event.slice("saga-".length),
          saga: e.saga,
          step: e.step ?? null,
          detail: e.detail ?? null,
          trapId: e.trapId,
        })),
      environments: events
        .filter(
          (e) =>
            e.event === "environment-use" ||
            e.event === "environment-approved" ||
            e.event === "environment-denied" ||
            (e.event === "gate-held" && typeof e.environment === "string"),
        )
        .map((e) => ({
          op:
            e.event === "gate-held"
              ? "gate-held"
              : e.event.slice("environment-".length),
          environment: e.environment,
          secrets: Array.isArray(e.secrets) ? e.secrets : [],
          trapId: e.trapId,
        })),
      artifacts: events
        .filter((e) => e.event === "artifact-put" || e.event === "artifact-get")
        .map((e) => ({
          op: e.event === "artifact-put" ? ("put" as const) : ("get" as const),
          name: e.name,
          version: e.version,
          hash: e.hash,
          typeName: e.typeName ?? null,
          trapId: e.trapId,
        })),
      searchAttributes: this.searchAttributesFor(runId),
      versions: events
        .filter((e) => e.event === "version-marker")
        .map((e) => ({
          changeId: e.changeId,
          version: e.version,
          branch: e.branch ?? "recorded",
          deprecated: e.deprecated === true,
          trapId: e.trapId,
        })),
      continuedAsNew: (() => {
        const e = events.find((x) => x.event === "continued-as-new");
        return e
          ? {
              successorRunId: e.successorRunId,
              generation: e.generation,
              carriedStateKeys: Array.isArray(e.carriedStateKeys)
                ? e.carriedStateKeys.filter((k: unknown) => typeof k === "string")
                : [],
            }
          : null;
      })(),
      continuedFrom: queueEntry?.continuedFrom ?? null,
      workflowRef: queueEntry?.workflowRef ?? null,
      durability: {
        mode: queueEntry?.durability ?? this.durabilityModeFor(runId),
        detail: durabilityDetail(queueEntry?.durability ?? this.durabilityModeFor(runId)),
        bufferedEvents: this.durabilityBufferedEvents(runId),
        recoveries: events.filter((e) => e.event === "durability-recovery").length,
      },
      runState: this.runStateFor(runId),
      boundLocals: this.boundLocalsFor(runId),
      stateEdits: this.stateEditsFor(runId),
      store: events
        .filter((e) => e.event === "store-put" || e.event === "store-delete")
        .map((e) => ({
          op: e.event === "store-put" ? ("put" as const) : ("delete" as const),
          key: e.key,
          revision: e.revision,
          tags: Array.isArray(e.tags) ? e.tags : [],
          trapId: e.trapId,
        })),
      fanouts: this.fanoutEventsFor(runId)
        .map((e) => ({
          op: e.event.slice("fanout-".length),
          fanout: e.fanout,
          count: typeof e.count === "number" ? e.count : null,
          policy: typeof e.policy === "string" ? e.policy : null,
          maxParallel: typeof e.maxParallel === "number" ? e.maxParallel : null,
          branchIds: Array.isArray(e.branchIds) ? e.branchIds : null,
          branchId: typeof e.branchId === "string" ? e.branchId : null,
          index: typeof e.index === "number" ? e.index : null,
          succeeded: typeof e.succeeded === "number" ? e.succeeded : null,
          failed: typeof e.failed === "number" ? e.failed : null,
          detail: typeof e.detail === "string" ? e.detail : null,
          trapId: e.trapId,
        })),
    };
  }

  // ------------------------------------- parked-decision inbox
  //
  // Suspended human/decide gates (and the other held decisions:
  // named signals, cost-budget parks, token-budget holds, a child
  // gate holding its parent) as ONE agent-triaged queue:
  // `agentts inbox` lists every held run oldest-first with age +
  // question/options/detail + the exact resume verb, so an agent
  // triages decisions without scanning queue list + query per run.
  // `agentts inbox resume <runId> [answer-json] [--max-tokens N]`
  // dispatches to the existing validated path for the park kind
  // (signalRun / deliverGate with answer+options validation /
  // setRunCostBudget / releaseBudgetHold / the held child), and
  // `agentts inbox cancel <runId>` cancels a parked run only.
  // Everything is queue+journal derived — no new state file — so
  // the inbox is identical in a fresh process after a restart.

  /** The descendant run actually suspended at a gate under this
   * run (BRA-105), deepest first, or null. */
  private heldChildGate(runId: string): { childRunId: string; trap: any } | null {
    for (const e of this.journal(runId)) {
      if (e.event === "run-child" && typeof e.childRunId === "string") {
        const child = e.childRunId;
        const deeper = this.heldChildGate(child);
        if (deeper) return deeper;
        const trap = this.pendingGateTrap(child);
        if (trap) return { childRunId: child, trap };
      }
    }
    return null;
  }

  /** When a gate trap parked: its gate-held journal wallTs, else
   * the trap event's wallTs, else null. */
  private gateParkedAt(runId: string, trap: any): string | null {
    let trapAt: string | null = typeof trap?.wallTs === "string" ? trap.wallTs : null;
    for (const e of this.journal(runId)) {
      if (e.event === "gate-held" && e.trapId === trap?.trapId && typeof e.wallTs === "string") {
        trapAt = e.wallTs;
      }
    }
    return trapAt;
  }

  /** A synchronous descendant's heartbeat park holding this
   * run, or null (the child has no queue entry; its journal
   * park record is the record, this run is the held one). */
  private childHeartbeatPark(runId: string): { childRunId: string; park: HeartbeatPark } | null {
    for (const e of this.journal(runId)) {
      if (e.event === "run-child" && typeof e.childRunId === "string") {
        const park = this.heartbeatParkFor(e.childRunId);
        if (park) return { childRunId: e.childRunId, park };
        const deeper = this.childHeartbeatPark(e.childRunId);
        if (deeper) return deeper;
      }
    }
    return null;
  }

  /** Classify one held queue entry into its inbox item. */
  private parkedDecisionFor(entry: QueueEntry, nowMs: number): ParkedDecision {
    const base = {
      runId: entry.runId,
      namespace: namespaceOf(entry),
      status: "held" as const,
      workflow: entry.workflowPath,
      taskId: entry.taskId ?? null,
      launchedBy: entry.launchedBy ?? null,
      owner: entry.owner ?? null,
      priority: entry.priority ?? null,
      enqueuedAt: entry.enqueuedAt,
      question: null as string | null,
      options: null as string[] | null,
      signal: null as string | null,
      trapId: null as string | null,
      childRunId: null as string | null,
    };
    const finish = (
      kind: ParkedDecision["kind"],
      parkedAt: string,
      detail: string,
      resumeHint: string,
      extra: Partial<ParkedDecision> = {},
    ): ParkedDecision => {
      const parkedMs = Date.parse(parkedAt);
      return {
        ...base, ...extra, kind, parkedAt, detail, resumeHint,
        ageMs: Number.isFinite(parkedMs) ? Math.max(0, nowMs - parkedMs) : 0,
      };
    };
    // Slice 20: resume hints name the namespace too, so the
    // printed verb works as-is from any ambient namespace.
    const sd = this.namespace === DEFAULT_NAMESPACE
      ? `--state-dir ${this.stateDir}`
      : `--namespace ${this.namespace} --state-dir ${this.stateDir}`;
    if (entry.costPark) {
      return finish("cost-budget", entry.costPark.parkedAt, entry.costPark.detail,
        `agentts inbox resume ${entry.runId} --max-tokens N ${sd}`,
        { trapId: entry.costPark.trapId });
    }
    if (entry.budgetHold) {
      return finish("token-budget", entry.budgetHold.heldAt, entry.budgetHold.detail,
        `agentts inbox resume ${entry.runId} ${sd}`);
    }
    const hbPark = this.heartbeatParkFor(entry.runId) ?? this.childHeartbeatPark(entry.runId)?.park ?? null;
    if (hbPark) {
      const child = this.childHeartbeatPark(entry.runId);
      return finish("heartbeat-timeout", hbPark.parkedAt,
        child && !entry.heartbeatPark
          ? `held by child run ${child.childRunId}: ${hbPark.detail}`
          : hbPark.detail,
        `agentts inbox resume ${entry.runId} ${sd}`,
        { trapId: hbPark.trapId, ...(child && !entry.heartbeatPark ? { childRunId: child.childRunId } : {}) });
    }
    const pending = this.pendingSignal(entry.runId);
    if (pending) {
      const trap = this.pendingGateTrap(entry.runId);
      return finish("signal", this.gateParkedAt(entry.runId, trap) ?? entry.enqueuedAt,
        `waiting for signal "${pending.name}"${pending.question ? `: ${pending.question}` : ""}`,
        `agentts inbox resume ${entry.runId} '{"answer":"..."}' ${sd}`,
        { question: pending.question, options: pending.options, signal: pending.name, trapId: pending.trapId });
    }
    const trap = this.pendingGateTrap(entry.runId);
    if (trap) {
      const question = typeof trap.arg?.question === "string" ? trap.arg.question : null;
      return finish("gate", this.gateParkedAt(entry.runId, trap) ?? entry.enqueuedAt,
        `held at a human gate${question ? `: ${question}` : ""}`,
        `agentts inbox resume ${entry.runId} '{"answer":"..."}' ${sd}`,
        {
          question,
          options: Array.isArray(trap.arg?.options)
            ? trap.arg.options.filter((o: unknown) => typeof o === "string") : null,
          trapId: trap.trapId,
        });
    }
    const child = this.heldChildGate(entry.runId);
    if (child) {
      const question = typeof child.trap.arg?.question === "string" ? child.trap.arg.question : null;
      const signal = typeof child.trap.arg?.signal === "string" ? child.trap.arg.signal : null;
      return finish("held-child",
        this.gateParkedAt(child.childRunId, child.trap) ?? entry.enqueuedAt,
        `held by child run ${child.childRunId} at a ${signal ? `signal "${signal}"` : "human"} gate${question ? `: ${question}` : ""}`,
        `agentts inbox resume ${entry.runId} '{"answer":"..."}' ${sd}`,
        {
          question, signal, trapId: child.trap.trapId, childRunId: child.childRunId,
          options: Array.isArray(child.trap.arg?.options)
            ? child.trap.arg.options.filter((o: unknown) => typeof o === "string") : null,
        });
    }
    return finish("held", entry.enqueuedAt,
      "held with no recognized decision record — inspect with agentts status/query, or cancel it from the inbox",
      `agentts status ${entry.runId} ${sd}`);
  }

  /** Every parked decision in this state dir, oldest first (the
   * triage order: longest-waiting decision on top). Only the
   * LATEST entry per runId counts, and only while it is held —
   * queued/running/terminal runs are not decisions. */
  parkedInbox(nowMs: number = Date.now()): ParkedDecision[] {
    const latest = new Map<string, QueueEntry>();
    for (const e of this.readQueue()) latest.set(e.runId, e);
    return [...latest.values()]
      // Slice 20: the inbox holds only this namespace's
      // parked decisions.
      .filter((e) => this.inNamespace(e))
      .filter((e) => e.status === "held")
      .map((e) => this.parkedDecisionFor(e, nowMs))
      .sort((a, b) => b.ageMs - a.ageMs || a.runId.localeCompare(b.runId));
  }

  /** Validate a gate/signal answer for inbox resume: exactly
   * {"answer": <non-empty string>}, one of the declared options
   * when the gate declared them. Refusals are named and queue
   * nothing (the same bar signalRun sets; deliver-gate alone is
   * looser, the inbox is the triage path and validates). */
  private validateInboxAnswer(runId: string, answer: unknown, options: string[] | null): string {
    if (answer === undefined) {
      throw new HostRefusalError(
        `inbox resume refused: run ${runId} is parked at a gate — pass an answer: agentts inbox resume ${runId} '{"answer":"..."}' --state-dir ${this.stateDir} — nothing queued`,
      );
    }
    if (answer === null || typeof answer !== "object" || Array.isArray(answer)) {
      throw new HostRefusalError(
        `inbox resume refused: answer for run ${runId} must be a JSON object {"answer":"..."} (got ${JSON.stringify(answer) ?? String(answer)}) — nothing queued`,
      );
    }
    const keys = Object.keys(answer as Record<string, unknown>);
    const value = (answer as Record<string, unknown>).answer;
    if (keys.length !== 1 || keys[0] !== "answer" || typeof value !== "string" || !value) {
      throw new HostRefusalError(
        `inbox resume refused: answer for run ${runId} must be exactly {"answer": <non-empty string>} (got ${JSON.stringify(answer)}) — nothing queued`,
      );
    }
    if (options && options.length > 0 && !options.includes(value)) {
      throw new HostRefusalError(
        `inbox resume refused: answer ${JSON.stringify(value)} is not one of the declared options ${JSON.stringify(options)} for run ${runId} — nothing queued`,
      );
    }
    return value;
  }

  /**
   * Resume one parked decision from the inbox, dispatching on the
   * park kind to its existing validated path. Does NOT drive —
   * the next `queue run` resumes the run. Every refusal is named
   * (HostRefusalError) with nothing queued/changed: unknown run,
   * not parked (queued/running/terminal named), answer/caps that
   * do not match the park kind, off-options answer, duplicate
   * signal (signalRun), a token-budget hold that still does not
   * fit (releaseBudgetHold). A cost-cap raise that still does not
   * fit is applied and reported status "held", not refused.
   */
  resumeParked(
    runId: string,
    answer?: unknown,
    opts: { maxTokens?: number; maxWallMs?: number } = {},
  ): ParkedResume {
    const entry = this.latestQueueEntry(this.readQueue(), runId);
    if (
      this.runNamespace(runId) !== this.namespace ||
      (!entry && !this.registry.has(runId) && this.journal(runId).length === 0)
    ) {
      throw new HostRefusalError(`inbox resume refused: no run ${runId} in ${this.stateDir} — nothing queued`);
    }
    if (!entry || entry.status !== "held") {
      // A child run at a gate has no queue entry of its own; its
      // parent is the inbox item, but resuming the child directly
      // is the same decision — allow it through the gate path.
      const trap = !entry ? this.pendingGateTrap(runId) : null;
      if (!trap) {
        throw new HostRefusalError(
          `inbox resume refused: run ${runId} is not parked (status ${entry?.status ?? "unknown"}) — only a held run in the inbox can resume; nothing queued`,
        );
      }
    }
    const item = entry
      ? this.parkedDecisionFor(entry, Date.now())
      : null;
    const kind = item?.kind ?? (this.pendingSignal(runId) ? "signal" : "gate");
    const hasCaps = opts.maxTokens !== undefined || opts.maxWallMs !== undefined;
    if (hasCaps && kind !== "cost-budget") {
      throw new HostRefusalError(
        `inbox resume refused: run ${runId} is parked as ${kind}, not cost-budget — --max-tokens/--max-wall-ms do not apply; nothing changed`,
      );
    }
    if (answer !== undefined && (kind === "cost-budget" || kind === "token-budget" || kind === "heartbeat-timeout")) {
      throw new HostRefusalError(
        `inbox resume refused: run ${runId} is parked as ${kind} and takes no answer — ${item!.resumeHint}; nothing changed`,
      );
    }
    switch (kind) {
      case "cost-budget": {
        if (!hasCaps) {
          throw new HostRefusalError(
            `inbox resume refused: run ${runId} is cost-parked — raise the cap: ${item!.resumeHint} — nothing changed`,
          );
        }
        const updated = this.setRunCostBudget(runId, opts);
        return {
          runId, kind,
          status: updated.costPark ? "held" : "queued",
          detail: updated.costPark ? updated.costPark.detail : `cap raised, run ${runId} re-queued`,
        };
      }
      case "token-budget": {
        this.releaseBudgetHold(runId);
        return { runId, kind, status: "queued", detail: `token-budget hold released, run ${runId} re-queued` };
      }
      case "heartbeat-timeout": {
        // Clear the park (own entry and/or the child's
        // journal record) and re-queue: the next drive
        // re-dispatches the trap as a fresh attempt — a new
        // schedule-to-start queueing from this resume, a new
        // heartbeat window. The resumed event is what makes
        // both true cross-process.
        const child = this.childHeartbeatPark(runId);
        const park = this.heartbeatParkFor(runId) ?? child?.park;
        const parkRunId = this.heartbeatParkFor(runId) ? runId : child!.childRunId;
        this.journalEvent(parkRunId, {
          event: "trap-timeout-resumed",
          runId: parkRunId,
          trapId: park!.trapId,
          type: park!.type,
          ordinal: park!.ordinal,
          kind: "heartbeat",
          detail: `heartbeat park resumed by inbox — fresh attempt on next drive`,
        });
        this.pendingHeartbeatPark.delete(parkRunId);
        this.updateQueueEntry(runId, (e) => {
          delete e.heartbeatPark;
          e.status = "queued";
        });
        return {
          runId, kind, status: "queued",
          detail: `heartbeat park resumed, run ${runId} re-queued for a fresh attempt at ${park!.trapId}`,
        };
      }
      case "signal": {
        const pending = this.pendingSignal(runId)!;
        this.validateInboxAnswer(runId, answer, pending.options);
        this.signalRun(runId, pending.name, answer);
        return { runId, kind, status: "queued", detail: `signal "${pending.name}" delivered, run ${runId} re-queued` };
      }
      case "gate": {
        this.validateInboxAnswer(runId, answer, item?.options ?? null);
        this.deliverGate(runId, answer);
        return { runId, kind, status: "queued", detail: `gate answer delivered, run ${runId} re-queued` };
      }
      case "held-child": {
        const child = this.heldChildGate(runId)!;
        const value = this.validateInboxAnswer(runId, answer, item!.options);
        if (item!.signal) this.signalRun(child.childRunId, item!.signal, { answer: value });
        else this.deliverGate(child.childRunId, { answer: value });
        return {
          runId, kind, status: "queued",
          detail: `child ${child.childRunId} gate answered, run ${runId} re-queued`,
        };
      }
      default:
        throw new HostRefusalError(
          `inbox resume refused: run ${runId} is held with no recognized decision record — inspect with agentts status ${runId} --state-dir ${this.stateDir}, or cancel it from the inbox; nothing queued`,
        );
    }
  }

  /** Cancel a parked run from the inbox. Only a held run can be
   * inbox-cancelled (a queued/running/terminal run is refused
   * named — plain `agentts cancel` is that path); attribution
   * rules are cancelWorkflowRun's, unchanged. */
  cancelParked(
    runId: string,
    opts: { reason?: string; cancelledBy?: string } = {},
  ): { runId: string; status: "cancelled"; reason: string } {
    const entry = this.latestQueueEntry(this.readQueue(), runId);
    if (!entry || !this.inNamespace(entry)) {
      throw new HostRefusalError(`inbox cancel refused: no run ${runId} in ${this.stateDir} — nothing changed`);
    }
    if (entry.status !== "held") {
      throw new HostRefusalError(
        `inbox cancel refused: run ${runId} is not parked (status ${entry.status}) — only a held run in the inbox can be inbox-cancelled; nothing changed`,
      );
    }
    return this.cancelWorkflowRun(runId, opts);
  }

  // ------------------------------------------------- fork-from-trap
  //
  // Branch a run at a trap boundary: `agentts fork <runId>
  // --at-trap N [--as ID]`. The use case is the losing judge-fix /
  // what-if path — the source run's history up to trap N is fixed,
  // and the fork explores a different answer from trap N on without
  // re-executing (or re-paying for) the prefix.
  //
  // Mechanism: journal replay, not snapshot copy. Only the latest
  // checkpoint is retained, so there is no snapshot at trap N to
  // copy; instead the fork's journal is SEEDED before enqueue with
  // the source's recorded answers for traps before N, rewritten
  // under the new runId (root journal + every completed
  // pre-boundary combinator branch journal, recursively). The fork
  // then starts from scratch like any queued run — startRunFrom
  // preserves the seeded journal (queue entry forkedFrom) — and
  // driveStepOnce's recorded-answer check (BRA-75 G3) delivers each
  // seeded answer instead of dispatching, until trap N dispatches
  // fresh. Trap ids are deterministic ordinals (runId/trap-N), so
  // replay needs no mapping table beyond the runId prefix.
  //
  // Guards, all named refusals with nothing enqueued and no seed
  // written: unknown source, missing source journal, boundary out
  // of range, a pre-boundary trap with no recorded answer, a
  // pre-boundary combinator fork that has not joined (the boundary
  // would cross an incomplete fork — branch outcomes are not yet
  // recorded history), duplicate fork id (queue entry or journal
  // file already present). At replay time the fork-seed expect list
  // ({ordinal, type, argHash} per seeded trap) is checked before
  // each seeded delivery: a diverged replay fails named
  // (fork-divergence) instead of delivering history's answer to a
  // different trap. The per-run clock is reconstructed from
  // replayed sleep/cron/clock traps, since resolveAnswer never runs
  // for a seeded answer.
  //
  // The fork copies the source queue entry's workflow, adapter,
  // input, frozen copy, engine version, trap-code pin, priority,
  // launchedBy and owner — the same submitted source and code pins,
  // so replay is against identical code. taskId and keep are NOT
  // copied: the fork is a new run, not the same task record, and
  // the GC keep mark is a per-run human decision. The token-budget
  // check runs fresh at enqueue, like any submit.

  /** Seeded sleep/cron/clock trapIds whose clock reconstruction has
   * already run in this Host — a same-process re-drive from scratch
   * must not advance the clock twice for one replayed trap. A fresh
   * Host starts with a fresh clock and an empty set, so cross-shift
   * replay reconstructs exactly once there too. */
  private forkClockReplayed = new Set<string>();

  /**
   * Fork `srcRunId` at trap ordinal `trapOrdinal` (0-based root
   * trap ordinal; traps before it replay from recorded answers,
   * trap `trapOrdinal` itself dispatches fresh). `trapOrdinal` may
   * equal the source's trap count (replay everything recorded; the
   * next trap — or completion — is fresh). Default fork id is
   * `<src>-fork-at-<N>`; `opts.as` names it explicitly. The whole
   * validate → seed → enqueue sequence runs under the enqueue lock,
   * seeds are written atomically BEFORE the queue entry exists (a
   * driver can never see a fork entry without its seed), and a
   * failed enqueue removes the seeds. Does NOT drive: the next
   * `queue run` replays and continues the fork.
   */
  forkRunAtTrap(
    srcRunId: string,
    trapOrdinal: number,
    opts: { as?: string } = {},
  ): ForkRunResult {
    if (!Number.isInteger(trapOrdinal) || trapOrdinal < 0) {
      throw new HostRefusalError(
        `fork refused: --at-trap must be a non-negative integer trap ordinal (got ${JSON.stringify(trapOrdinal)}) — nothing enqueued`,
      );
    }
    if (opts.as !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(opts.as)) {
      throw new HostRefusalError(
        `fork refused: --as ${JSON.stringify(opts.as)} is not a valid run id (letters, digits, ".", "_", "-", starting alphanumeric; no "/") — nothing enqueued`,
      );
    }
    return this.withQueueLock(() => {
      const q = this.readQueue();
      const src = this.latestQueueEntry(q, srcRunId);
      if (!src || !this.inNamespace(src)) {
        throw new HostRefusalError(
          `fork refused: no run ${srcRunId} in ${this.stateDir} — nothing enqueued`,
        );
      }
      const srcEvents = this.journal(srcRunId);
      if (srcEvents.length === 0) {
        throw new HostRefusalError(
          `fork refused: run ${srcRunId} has no journal in ${this.stateDir} (status ${src.status} — it never started, so there is no recorded history to branch from) — nothing enqueued`,
        );
      }
      const trapCount = srcEvents.filter((e) => e.event === "trap").length;
      if (trapOrdinal > trapCount) {
        throw new HostRefusalError(
          `fork refused: run ${srcRunId} has ${trapCount} trap(s) (ordinals 0..${trapCount - 1}); --at-trap ${trapOrdinal} is past the end — fork at 0..${trapCount} — nothing enqueued`,
        );
      }
      const newRunId = opts.as ?? `${srcRunId}-fork-at-${trapOrdinal}`;
      if (newRunId === srcRunId) {
        throw new HostRefusalError(
          `fork refused: fork id ${newRunId} is the source run itself — name the fork with --as — nothing enqueued`,
        );
      }
      if (q.some((e) => e.runId === newRunId)) {
        throw new HostRefusalError(
          `fork refused: run ${newRunId} already exists — fork ids are never reused; name this fork with --as — nothing enqueued`,
        );
      }
      if (fs.existsSync(this.journalPath(newRunId))) {
        throw new HostRefusalError(
          `fork refused: a journal already exists for ${newRunId} (${this.journalPath(newRunId)}) — refusing to overwrite recorded history; name this fork with --as — nothing enqueued`,
        );
      }
      // Collect + validate the seed journals (root + completed
      // pre-boundary branches). Every refusal inside throws before
      // anything is written.
      const seeds = new Map<string, any[]>();
      this.collectForkSeed(srcRunId, newRunId, trapOrdinal, seeds);
      for (const id of seeds.keys()) {
        if (id !== newRunId && fs.existsSync(this.journalPath(id))) {
          throw new HostRefusalError(
            `fork refused: a branch journal already exists for ${id} (${this.journalPath(id)}) — refusing to overwrite recorded history; name this fork with --as — nothing enqueued`,
          );
        }
      }
      // Write seeds atomically BEFORE enqueue: a driver that sees
      // the fork entry always sees its complete seed.
      fs.mkdirSync(path.join(this.stateDir, "journals"), { recursive: true });
      const written: string[] = [];
      try {
        for (const [id, events] of seeds) {
          atomicWriteFile(
            this.journalPath(id),
            events.map((e) => JSON.stringify(e)).join("\n") + "\n",
          );
          written.push(id);
          this.journals.delete(id);
        }
        const entry = this.enqueue(src.workflowPath, newRunId, {
          adapter: src.adapter,
          ...(typeof src.priority === "number" ? { priority: src.priority } : {}),
          ...(src.launchedBy ? { launchedBy: src.launchedBy } : {}),
          ...(src.owner ? { owner: src.owner } : {}),
          ...(src.input !== undefined ? { input: src.input } : {}),
          ...(src.frozenHash ? { frozenHash: src.frozenHash } : {}),
          ...(src.frozenPath ? { frozenPath: src.frozenPath } : {}),
          ...(src.engineVersion ? { engineVersion: src.engineVersion } : {}),
          ...(src.trapPin ? { trapPin: src.trapPin } : {}),
          // The fork inherits the source's cost cap (same run
          // intent); seeded replay traps are excluded from its
          // usage, so it is charged only for fresh dispatches.
          ...(src.costBudget ? { costBudget: src.costBudget } : {}),
          // Search attributes copy to the fork (slice 19):
          // the branch is the same logical work, findable
          // by the same predicates; upserts in the fork
          // diverge from there. A replay deliberately does
          // NOT copy them — it is an eval artifact, not the
          // work itself.
          ...(src.searchAttributes ? { searchAttributes: src.searchAttributes } : {}),
          // Slice 6: the fork inherits the source's
          // durability tradeoff (same logical work branched).
          ...(src.durability ? { durability: src.durability } : {}),
          forkedFrom: { runId: srcRunId, trapOrdinal },
        });
        this.notifyEvent("run-submitted", {
          runId: newRunId,
          detail: { workflowPath: src.workflowPath, forkedFrom: { runId: srcRunId, trapOrdinal } },
        });
        return {
          runId: newRunId,
          forkedFrom: { runId: srcRunId, trapOrdinal },
          replayedTraps: trapOrdinal,
          seededBranches: seeds.size - 1,
          status: entry.status === "held" ? ("held" as const) : ("queued" as const),
        };
      } catch (e) {
        // Enqueue refused (e.g. token budget) or a seed write
        // failed: leave no orphan seed journals behind.
        for (const id of written) {
          try {
            fs.rmSync(this.journalPath(id), { force: true });
          } catch {
            /* best-effort cleanup; the refusal is the record */
          }
          this.journals.delete(id);
        }
        throw e;
      }
    });
  }

  /**
   * Collect the seed journal for one run of the fork tree: the root
   * (boundary = trap ordinal N; traps before N seeded) or a
   * completed pre-boundary branch (boundary null; every trap
   * seeded). Appends into `seeds` keyed by the NEW runId, recursing
   * into joined combinator branches. Throws named HostRefusalError
   * on a pre-boundary trap with no recorded answer and on a
   * pre-boundary combinator fork with no join before the boundary.
   * A cancelled branch (never started; journal holds only its
   * cancel event, or no journal) is not seeded — replay recreates
   * the cancel exactly as the source drive did.
   */
  private collectForkSeed(
    srcRunId: string,
    newRunId: string,
    boundary: number | null,
    seeds: Map<string, any[]>,
  ): void {
    const events = this.journal(srcRunId);
    const traps = events.filter((e) => e.event === "trap");
    const seedTraps = boundary === null ? traps : traps.filter((e) => (e.ordinal ?? 0) < boundary);
    // Journal index of the boundary trap: combinator forks before
    // it are pre-boundary history and must have joined; forks at or
    // after it re-execute fresh in the fork and are not seeded.
    let boundaryIdx = events.length;
    if (boundary !== null && boundary < traps.length) {
      boundaryIdx = events.indexOf(traps[boundary]);
    }
    const expect: Array<{ ordinal: number; type: string; argHash: string }> = [];
    const seeded: any[] = [];
    for (const trap of seedTraps) {
      const recorded = this.recordedTrapResult(srcRunId, trap.trapId);
      if (!recorded) {
        throw new HostRefusalError(
          `fork refused: trap ${trap.trapId} (ordinal ${trap.ordinal ?? 0}, type ${trap.type}) of run ${srcRunId} has no recorded answer — history before the boundary must be settled to replay it; fork at or before ordinal ${trap.ordinal ?? 0}, or drive ${srcRunId} until that trap resolves — nothing enqueued`,
        );
      }
      const ordinal = trap.ordinal ?? 0;
      expect.push({ ordinal, type: trap.type, argHash: trapArgHash(trap.arg) });
      seeded.push({
        event: "trap-dispatched",
        runId: newRunId,
        trapId: `${newRunId}/trap-${ordinal}`,
        type: trap.type,
        ordinal,
        result: recorded.answer,
        adapter: recorded.adapter ?? "fork-seed",
        wallMs: recorded.wallMs ?? 0,
        forkSeed: true,
        ...((recorded.answer as any).auto === true ? { auto: true as const } : {}),
        ...((recorded.answer as any).canned === true ? { canned: true as const } : {}),
        ...((recorded.answer as any).cacheHit === true ? { cacheHit: true as const } : {}),
        ...(typeof (recorded.answer as any).cacheKey === "string"
          ? { cacheKey: (recorded.answer as any).cacheKey as string }
          : {}),
      });
    }
    // Version markers (slice 19): a patch decision recorded
    // before the boundary is seeded history — the fork
    // returns the recorded version instead of re-deciding
    // (and possibly switching branches mid-replay). A
    // marker at/after the boundary is not seeded; the fork
    // inherits it from the source journal at dispatch
    // (resolveVersionTrap lineage), or takes the old branch
    // when the source never recorded one.
    const seededMarkers = events
      .filter((e) => e.event === "version-marker")
      .filter((e) => {
        if (boundary === null) return true;
        const m = typeof e.trapId === "string" ? e.trapId.match(/\/trap-(\d+)$/) : null;
        return m !== null && Number(m[1]) < boundary;
      })
      .map((e) => ({
        ...e,
        runId: newRunId,
        trapId:
          typeof e.trapId === "string" && e.trapId.startsWith(srcRunId + "/")
            ? newRunId + e.trapId.slice(srcRunId.length)
            : e.trapId,
      }));
    // Run state (next-slices slice 5): the state document is
    // journal-derived, so a fork must seed it or its
    // getRunState() reads {} where the source had a document.
    // state-set events before the boundary seed like markers;
    // state-edited events (a human act while held, no trap
    // ordinal) always seed — the edit is recorded history the
    // branch inherits, and a re-executed setRunState at/after
    // the boundary journals after the seed and wins, exactly
    // as it would have in the source.
    const seededState = events
      .filter((e) => e.event === "state-set" || e.event === "state-edited")
      .filter((e) => {
        if (e.event === "state-edited" || boundary === null) return true;
        const m = typeof e.trapId === "string" ? e.trapId.match(/\/trap-(\d+)$/) : null;
        return m !== null && Number(m[1]) < boundary;
      })
      .map((e) => ({
        ...e,
        runId: newRunId,
        ...(typeof e.trapId === "string" && e.trapId.startsWith(srcRunId + "/")
          ? { trapId: newRunId + e.trapId.slice(srcRunId.length) }
          : {}),
      }));
    seeds.set(newRunId, [
      {
        event: "fork-seed",
        runId: newRunId,
        forkOf: { runId: srcRunId, trapOrdinal: boundary },
        expect,
        wallTs: new Date().toISOString(),
      },
      ...seededMarkers,
      ...seededState,
      ...seeded,
    ]);
    // Pre-boundary combinator forks: joined ones seed their branch
    // journals; an unjoined one crosses the boundary incomplete.
    for (let i = 0; i < boundaryIdx; i++) {
      const e = events[i];
      if (e.event !== "fork") continue;
      const joinIdx = events.findIndex((x) => x.event === "join" && x.forkId === e.forkId);
      if (joinIdx < 0 || joinIdx >= boundaryIdx) {
        throw new HostRefusalError(
          `fork refused: combinator fork ${e.forkId} of run ${srcRunId} has not joined before the boundary — the boundary crosses an incomplete fork and its branch outcomes are not recorded history yet; drive ${srcRunId} until the fork joins, or fork before it — nothing enqueued`,
        );
      }
      const children: string[] = Array.isArray(e.childRuns) ? e.childRuns : [];
      for (const child of children) {
        const childEvents = this.journal(child);
        const ran = childEvents.some((x) => x.event === "trap" || x.event === "lifecycle");
        if (!ran) continue; // cancelled branch: replay recreates the cancel
        const newChild = child.startsWith(srcRunId + "/")
          ? newRunId + child.slice(srcRunId.length)
          : `${newRunId}/${child}`;
        this.collectForkSeed(child, newChild, null, seeds);
      }
    }
  }

  /** Fork replay divergence guard (see fork-from-trap header):
   * the replayed trap must match the fork-seed expect entry for its
   * ordinal — same type, same arg hash — before the seeded answer
   * is delivered. A mismatch journals fork-divergence and throws
   * named; the run fails and this trap is never dispatched. */
  private assertForkReplay(runId: string, trapEv: any): void {
    const seed = this.journal(runId).find((e) => e.event === "fork-seed");
    const ordinal = trapEv.ordinal ?? 0;
    const expected = Array.isArray(seed?.expect)
      ? seed.expect.find((x: any) => x.ordinal === ordinal)
      : undefined;
    const actualHash = trapArgHash(trapEv.arg);
    if (expected && expected.type === trapEv.type && expected.argHash === actualHash) return;
    const msg =
      `fork divergence: replay of ${runId} reached trap ${trapEv.trapId} (ordinal ${ordinal}, type ${trapEv.type}, argHash ${actualHash}) ` +
      (expected
        ? `but the fork seed recorded type ${expected.type} argHash ${expected.argHash} for that ordinal — replay diverged from the source history (nondeterministic workflow code or a tampered seed); refusing to deliver the recorded answer to a different trap`
        : `but the fork seed has no expect entry for that ordinal — the seed does not cover this trap; refusing to deliver a seeded answer the fork did not record`);
    this.journalEvent(runId, {
      event: "fork-divergence",
      runId,
      trapId: trapEv.trapId,
      ordinal,
      type: trapEv.type,
      argHash: actualHash,
      ...(expected ? { expectedType: expected.type, expectedArgHash: expected.argHash } : {}),
      reason: msg,
    });
    throw new Error(msg);
  }

  /** Reconstruct the per-run clock from one replayed sleep/cron/
   * clock trap (see fork-from-trap header). No waiting in either
   * clock mode: the time already passed in the source run. */
  private reconstructForkClock(runId: string, trapEv: any, answer: TrapAnswer): void {
    if ("throw" in answer) return;
    if (this.forkClockReplayed.has(trapEv.trapId)) return;
    this.forkClockReplayed.add(trapEv.trapId);
    if (trapEv.type === "sleep") {
      const ms = typeof trapEv.arg?.ms === "number" ? trapEv.arg.ms : 0;
      if (ms > 0) this.advanceClock(ms, runId, "sleep-replay");
    } else if (trapEv.type === "cron") {
      const t = typeof trapEv.arg?.at === "string" ? Date.parse(trapEv.arg.at) : NaN;
      if (!Number.isNaN(t)) this.advanceClockTo(t, runId, "cron-replay");
    } else if (trapEv.type === "clock") {
      const nowMs = (answer as any).value?.nowMs;
      if (typeof nowMs === "number") this.advanceClockTo(nowMs, runId, "clock-replay");
    }
  }


  // ----------------------- workflow refs (next-slices slice 7)
  //
  // Reusable versioned workflows: publish under an immutable
  // pinned ref name@version, call/submit by that ref across
  // repos (workflow-refs.ts carries the contract). Publish
  // freezes + extracts the workflow exactly like a submit
  // (gate + checker included — an unpublishable workflow
  // refuses at publish, not at first call), snapshots the
  // frozen closure into the registry content-addressed, and
  // claims the tag under the registry lock. Submit-by-ref
  // resolves + verifies the snapshot bytes, then goes
  // through the ordinary submit path (freeze into the run,
  // entry input validation, trap pin) with the ref
  // provenance + declared schemas recorded on the queue
  // entry: declared input checked at submit, declared
  // output checked at settle (runQueue) and on result read.

  /** The registry dir this Host publishes/resolves against:
   * explicit arg, then Host config, then
   * $AGENTTS_WORKFLOW_REGISTRY_DIR, then
   * <stateDir>/workflow-refs. */
  workflowRegistryDirFor(explicit?: string): string {
    return workflowRegistryDir(
      this.stateDir,
      explicit ?? this.workflowRegistryDirOverride,
    );
  }

  /** Publish `workflowPath` under pinned `ref` in this
   * Host's namespace. Declared schemas (optional) become
   * the typed contract; absent, the extracted entry schema
   * is. Same ref + same source/schemas = idempotent
   * (alreadyPublished); same ref + different = refused
   * named, registry untouched. */
  publishWorkflowRef(
    ref: string,
    workflowPath: string,
    opts: {
      inputSchema?: unknown;
      outputSchema?: unknown;
      registryDir?: string;
    } = {},
  ): { record: WorkflowRefRecord; alreadyPublished: boolean; registryDir: string } {
    const what = "workflow publish";
    const parts = parseWorkflowRef(ref, what);
    const inputSchema =
      opts.inputSchema === undefined
        ? null
        : validateDeclaredSchema(opts.inputSchema, `${what} ${parts.ref} input schema`);
    const outputSchema =
      opts.outputSchema === undefined
        ? null
        : validateDeclaredSchema(opts.outputSchema, `${what} ${parts.ref} output schema`);
    const registryDir = this.workflowRegistryDirFor(opts.registryDir);
    const abs = path.resolve(workflowPath);
    if (!fs.existsSync(abs)) {
      throw new WorkflowRefRefusal(
        `${what} refused: workflow ${JSON.stringify(workflowPath)} does not exist (resolved ${abs}) — nothing published`,
      );
    }
    // Freeze + extract first: the gate/checker verdict and
    // the entry contract are part of what publish proves.
    const frozen = this.freezeWorkflow(abs);
    const { extraction } = this.prepareRun(
      frozen.entryPath,
      `__publish__${frozen.hash.slice(0, 16)}`,
    );
    if (inputSchema !== null && !extraction.entry.inputType) {
      throw new WorkflowRefRefusal(
        `${what} refused: ${parts.ref} declares an input schema but workflow ${extraction.entry.name} takes no input — drop --input-schema; nothing published`,
      );
    }
    const frozenDir = path.join(this.stateDir, "frozen", frozen.hash);
    const files = installWorkflowRefSource(registryDir, frozenDir, frozen.hash, what);
    const record: WorkflowRefRecord = {
      ref: parts.ref,
      name: parts.name,
      version: parts.version,
      namespace: this.namespace,
      hash: frozen.hash,
      entryRel: path.relative(frozenDir, frozen.entryPath),
      files,
      inputType: extraction.entry.inputType,
      outputType: extraction.entry.outputType,
      inputSchema,
      outputSchema,
      sourcePath: abs,
      publishedAt: new Date().toISOString(),
    };
    const claimed = publishWorkflowRefRecord(registryDir, record, what);
    return { ...claimed, registryDir };
  }

  /** Every ref published in this Host's namespace, sorted. */
  listWorkflowRefs(opts: { registryDir?: string } = {}): {
    records: WorkflowRefRecord[];
    registryDir: string;
  } {
    const registryDir = this.workflowRegistryDirFor(opts.registryDir);
    return { records: readWorkflowRefs(registryDir, this.namespace), registryDir };
  }

  /** One published ref (source snapshot verified), or a
   * named refusal for unpinned/unknown/corrupt. */
  showWorkflowRef(
    ref: string,
    opts: { registryDir?: string } = {},
  ): { record: WorkflowRefRecord; entryPath: string; registryDir: string } {
    const registryDir = this.workflowRegistryDirFor(opts.registryDir);
    const resolved = resolveWorkflowRef(registryDir, this.namespace, ref, "workflow show");
    return { ...resolved, registryDir };
  }

  /** Submit a run by pinned ref: resolve + verify the
   * published snapshot, then the ordinary submit path with
   * ref provenance recorded. Declared input schema checked
   * at submit (nothing enqueued on mismatch); declared
   * output schema checked at settle. */
  submitWorkflowRef(
    ref: string,
    opts: Parameters<Host["submit"]>[1] & { registryDir?: string } = {},
  ): ReturnType<Host["submit"]> & { record: WorkflowRefRecord; registryDir: string } {
    const registryDir = this.workflowRegistryDirFor(opts.registryDir);
    const { record, entryPath } = resolveWorkflowRef(
      registryDir,
      this.namespace,
      ref,
      "run --ref",
    );
    const { registryDir: _ignored, ...submitOpts } = opts;
    const submitted = this.submit(entryPath, {
      ...submitOpts,
      workflowRef: {
        ref: record.ref,
        name: record.name,
        version: record.version,
        hash: record.hash,
        inputSchema: record.inputSchema,
        outputSchema: record.outputSchema,
      },
      // Record a non-default registry so ref: children of
      // this run resolve against the same shared registry
      // in whatever process drives it. The default
      // state-dir registry is not recorded (relocation).
      ...(registryDir !== path.join(this.stateDir, "workflow-refs")
        ? { workflowRegistryDir: registryDir }
        : {}),
    });
    return { ...submitted, record, registryDir };
  }

  /** Settle-time declared-output check (slice 7): the named
   * failure when a ref run's result violates its declared
   * output schema (or the result file is unreadable), else
   * null. No declared schema = no check here (the extracted
   * entry schema already guards result()). */
  private workflowRefOutputError(entry: QueueEntry): string | null {
    const prov = entry.workflowRef;
    if (!prov || prov.outputSchema == null) return null;
    const p = this.resultPath(entry.runId);
    if (!fs.existsSync(p)) {
      return `workflow ref ${prov.ref} output mismatch: run ${entry.runId} completed but the result file is missing (${p}) — the declared output schema cannot be verified, so the run does not settle done`;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(p, "utf8"));
    } catch (e) {
      return `workflow ref ${prov.ref} output mismatch: run ${entry.runId} result file is not valid JSON (${e instanceof Error ? e.message : String(e)}) — the declared output schema cannot be verified, so the run does not settle done`;
    }
    const issues = this.validator.validate(parsed, prov.outputSchema);
    if (!issues.length) return null;
    return `workflow ref ${prov.ref} output mismatch: result does not match the declared output schema for ${prov.ref}: ${formatSchemaIssues(issues)} — the run settles failed, not done`;
  }

  // ------------------------------------------- workflow-from-chat
  //
  // Compile a structured chat instruction to a durable workflow
  // and queue its (gated) first run: `agentts from-chat
  // '<instruction-json>' [--as ID]`, drive with `queue run`,
  // approve via `agentts signal <runId> chat-approve
  // '{"answer":"approve"}'` (or inbox resume), drive again.
  //
  // The compiler (src/chat-workflow.ts) is a deterministic
  // template over exec/decide/gate/sleep steps — no LLM, no
  // arbitrary code step, every string JSON-escaped. The workflow
  // identity is the sha256 of the canonical normalized instruction
  // + compiler version; source + manifest materialize
  // content-addressed under <stateDir>/chat-workflows/<hash>.*
  // (the gated variant <hash>.ts, the approved variant
  // <hash>.approved.ts) and submit through the ordinary submit
  // path (freeze + first-run gate + extraction + trap pin), so the
  // chat-born run suspends/resumes/journals like any run.
  //
  // Gated first run: until an approval for the hash is recorded
  // (<hash>.approval.json, written by signalRun when the
  // chat-approve gate is answered "approve"), every submission
  // compiles the gated variant, which suspends at that named-
  // signal gate — always held, every adapter — before any step
  // executes. After approval, submissions compile the approved
  // variant (no opening gate). Reject records nothing.
  //
  // Hostile state fails closed, named, nothing enqueued: a
  // tampered source/manifest whose bytes no longer match the
  // deterministic regeneration, and a corrupt/mismatched approval
  // record, are refusals — never silently overwritten or trusted.

  /** Compile + materialize + queue a chat-born workflow run.
   * `instruction` is the structured chat instruction (validated
   * and normalized by the compiler); `opts.as` names the run
   * (default `chat-<hash12>-<ts>`). Does NOT drive. */
  fromChat(
    instruction: unknown,
    opts: {
      as?: string;
      launchedBy?: string;
      owner?: string;
      keep?: boolean;
      costBudget?: RunCostBudget;
    } = {},
  ): FromChatResult {
    let normalized;
    try {
      normalized = validateChatInstruction(instruction);
    } catch (e) {
      if (e instanceof ChatWorkflowRefusal) throw new HostRefusalError(e.message);
      throw e;
    }
    if (opts.as !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(opts.as)) {
      throw new HostRefusalError(
        `from-chat refused: --as ${JSON.stringify(opts.as)} is not a valid run id (letters, digits, ".", "_", "-", starting alphanumeric; no "/") — nothing compiled, nothing enqueued`,
      );
    }
    const hash = chatWorkflowHash(normalized);
    const runId = opts.as ?? `chat-${hash.slice(0, 12)}-${Date.now()}`;
    // Duplicate runId refuses BEFORE materializing anything (the
    // enqueue guard's rule, checked early so a refusal writes no
    // files): an active or settled entry owns the id.
    const existing = this.latestQueueEntry(this.readQueue(), runId);
    if (existing && existing.status !== "cancelled") {
      // Slice 20: a cross-namespace collision names no status.
      throw new HostRefusalError(
        this.inNamespace(existing)
          ? `from-chat refused: run ${runId} already exists (${existing.status}) — name the run with --as; nothing compiled, nothing enqueued`
          : `from-chat refused: run ${runId} already exists — runIds are unique across namespaces; name the run with --as; nothing compiled, nothing enqueued`,
      );
    }
    const dir = path.join(this.stateDir, "chat-workflows");
    fs.mkdirSync(dir, { recursive: true });
    // Approval record: absent = gated first run. Present must be
    // well-formed and name this hash — anything else fails closed.
    // Slice 20: approval is per-namespace (see signalRun).
    const approvalPath = this.namespace === DEFAULT_NAMESPACE
      ? path.join(dir, `${hash}.approval.json`)
      : path.join(dir, this.namespace, `${hash}.approval.json`);
    let approved = false;
    if (fs.existsSync(approvalPath)) {
      let rec: any = null;
      try {
        rec = JSON.parse(fs.readFileSync(approvalPath, "utf8"));
      } catch {
        /* refused below */
      }
      if (!rec || rec.hash !== hash || typeof rec.runId !== "string" || !rec.runId) {
        throw new HostRefusalError(
          `from-chat refused: approval record ${approvalPath} is corrupt or names a different workflow — refusing to trust it (delete it to re-gate the first run); nothing enqueued`,
        );
      }
      approved = true;
    }
    const gated = !approved;
    // The generated source imports the agentts module beside this
    // host file; the specifier is relative to the materialized
    // file so the frozen closure resolves it exactly.
    const agenttsModule = path.join(import.meta.dir, "agentts");
    let importPath = path.relative(dir, agenttsModule).split(path.sep).join("/");
    if (!importPath.startsWith(".")) importPath = `./${importPath}`;
    const gatedSource = compileChatWorkflow(normalized, { importPath, gated: true });
    const approvedSource = compileChatWorkflow(normalized, { importPath, gated: false });
    const gatedPath = path.join(dir, `${hash}.ts`);
    const approvedPath = path.join(dir, `${hash}.approved.ts`);
    const manifestPath = path.join(dir, `${hash}.json`);
    const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
    // Integrity: an existing manifest must describe THIS
    // instruction + compiler, and existing sources must be
    // byte-identical to the deterministic regeneration. A mismatch
    // is tampering (or a compiler change without a version bump) —
    // refuse named, never overwrite the content-addressed record.
    if (fs.existsSync(manifestPath)) {
      let manifest: any = null;
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      } catch {
        /* refused below */
      }
      if (
        !manifest ||
        manifest.hash !== hash ||
        manifest.compiler !== CHAT_WORKFLOW_COMPILER ||
        canonicalJson(manifest.instruction) !== canonicalJson(normalized) ||
        manifest.gatedSourceSha256 !== sha(gatedSource) ||
        manifest.approvedSourceSha256 !== sha(approvedSource)
      ) {
        throw new HostRefusalError(
          `from-chat refused: manifest ${manifestPath} does not match the instruction hashing to ${hash.slice(0, 12)} — the content-addressed record was tampered with; nothing enqueued`,
        );
      }
    }
    for (const [file, source] of [
      [gatedPath, gatedSource],
      ...(approved ? [[approvedPath, approvedSource] as const] : []),
    ] as const) {
      if (fs.existsSync(file) && fs.readFileSync(file, "utf8") !== source) {
        throw new HostRefusalError(
          `from-chat refused: ${file} no longer matches the deterministic compilation of hash ${hash.slice(0, 12)} — the content-addressed source was tampered with; nothing enqueued`,
        );
      }
    }
    // Materialize atomically; identical re-submission reuses the
    // same files byte-for-byte (content-addressed, never deleted).
    if (!fs.existsSync(gatedPath)) atomicWriteFile(gatedPath, gatedSource);
    if (approved && !fs.existsSync(approvedPath)) atomicWriteFile(approvedPath, approvedSource);
    const manifest = {
      compiler: CHAT_WORKFLOW_COMPILER,
      hash,
      title: normalized.title,
      instruction: normalized,
      gatedSourceSha256: sha(gatedSource),
      approvedSourceSha256: sha(approvedSource),
    };
    const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
    if (!fs.existsSync(manifestPath) || fs.readFileSync(manifestPath, "utf8") !== manifestJson) {
      atomicWriteFile(manifestPath, manifestJson);
    }
    const workflowPath = gated ? gatedPath : approvedPath;
    this.submit(workflowPath, {
      runId,
      launchedBy: opts.launchedBy,
      owner: opts.owner,
      keep: opts.keep,
      costBudget: opts.costBudget,
      chatWorkflow: { hash, title: normalized.title, gated },
    });
    const entry = this.latestQueueEntry(this.readQueue(), runId);
    return {
      runId,
      hash,
      title: normalized.title,
      steps: normalized.steps.length,
      gatedFirstRun: gated,
      workflowPath,
      manifestPath,
      status: entry?.status === "held" ? "held" : "queued",
    };
  }

  // ----------------------------------------------------- replay/eval
  //
  // Re-execute a recorded run against a new prompt / model / code
  // and score the diff: `agentts replay <runId> [--workflow PATH]
  // [--adapter NAME] [--as ID]`, drive with `queue run`, then
  // `agentts replay diff <runId> <replayId>`. The eval loop this
  // serves: a recorded run is the golden trap sequence; change the
  // prompt (the workflow file), the model (the adapter / workers /
  // mock answers at drive time), or the code, replay the same
  // input, and read exactly which traps changed — type, arg
  // (prompt), or answer — plus status and output, as a score.
  //
  // Mechanism: fork-at-0 without the seed. Fork branches at a
  // boundary and replays recorded answers before it; replay
  // dispatches EVERY trap fresh, so there is no seed journal —
  // the replay is an ordinary queued run carrying replayOf
  // provenance, the source's input, and either the source's frozen
  // workflow + trap pin (identical code: a deterministic replay
  // reproduces the recorded trap sequence exactly) or a newly
  // frozen workflow (freeze + prepare + input validation + trap
  // pin, the submit path, so new code is pinned as submitted and
  // an input the new entry contract refuses is a named refusal
  // with nothing enqueued, never a mid-drive surprise). The cost
  // cap, priority, launchedBy, and owner inherit like a fork's;
  // taskId and keep do not. Does NOT drive.
  //
  // Held-state edits are part of the recording, so replay
  // honors them: a state-edited event in the source tree is a
  // human decision the recorded workflow observed, and a fresh
  // re-execution that dropped it would diverge for a reason
  // that has nothing to do with the prompt/model/code under
  // eval — the diff would blame the change being evaluated.
  // At dispatch time (applyReplayStateEdits, the version-marker
  // lineage pattern) each recorded edit's patch is re-applied
  // to the replay's state document just before the replay
  // dispatches the trap the source was held at when the edit
  // landed, journaled in the replay as state-edited with a
  // replayedStateEdit marker (idempotent across restarts and
  // driver kills: the marker is the applied record). Patch
  // semantics, not document replacement: keys the new code set
  // differently before that point keep their new values except
  // where the human edit itself decides. An edit the replay
  // never reaches (new code returns/fails first) is not
  // applied and replayDiff names it honored: false with its
  // keys, so the divergence is attributed to the edit. A
  // malformed/tampered recorded edit (bad diff shape,
  // secret-named key, oversize) refuses the replay named at
  // enqueue, nothing enqueued — never silently dropped, never
  // applied unvalidated.
  //
  // The source must be settled (done or failed): scoring against a
  // partial recording would name traps "missing" that simply had
  // not happened yet. A failed source is a first-class golden —
  // replaying it against a fix is the point — and its failure is
  // part of the diff. Cancelled sources refuse: a cancel is not a
  // recorded outcome to reproduce.
  //
  // Scoring (replayDiff) is pure journal + queue derivation, no
  // new state file and no timestamps, so a fresh process over the
  // same state dir scores identically (cross-shift), and a replay
  // enqueued in one process, driven in a second, and scored in a
  // third is the normal path. Traps align by identity — branch
  // path + ordinal, root + combinator branches + child runs,
  // recursively — because trap ids are deterministic ordinals.
  // Answer comparison hashes {value} / {throw} only: adapter,
  // worker, tokens, wall time, and auto/canned/cache marks are
  // dispatch metadata, not the answer the workflow saw. The diff
  // refuses named when the replay's provenance does not name the
  // source: scoring against the wrong golden is worse than no
  // score. A replay that has not settled yet still scores — every
  // unreached trap named missing-in-replay, status named — it
  // just never reads identical.

  /** One recorded state edit with its patch, validated. The
   * patch is derived from the journaled diff's after-values
   * (null deletes), so honoring an edit replays the human's
   * decision, not the whole recorded document. */
  private recordedStateEditsForJournal(
    sourceRunId: string,
    pathLabel: string,
  ): Array<ReplayStateEditInfo & { sourceRunId: string; patch: RunStatePatch }> {
    const out: Array<ReplayStateEditInfo & { sourceRunId: string; patch: RunStatePatch }> = [];
    let trapCount = 0;
    let index = 0;
    for (const e of this.journal(sourceRunId)) {
      if (e.event === "trap") {
        trapCount++;
        continue;
      }
      if (e.event !== "state-edited") continue;
      const what = `recorded state edit #${index} in run ${sourceRunId}`;
      const refuse = (why: string): never => {
        throw new HostRefusalError(
          `replay refused: ${what} is malformed (${why}) — refusing to honor or silently drop a tampered recording; nothing enqueued`,
        );
      };
      if (!e.diff || typeof e.diff !== "object" || Array.isArray(e.diff)) {
        refuse("no diff object");
      }
      const patch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(e.diff as Record<string, unknown>)) {
        if (!v || typeof v !== "object" || Array.isArray(v) || !("after" in v)) {
          refuse(`diff entry for key ${JSON.stringify(k)} carries no after value`);
        }
        patch[k] = (v as { after: unknown }).after;
      }
      if (e.editedBy !== undefined && (typeof e.editedBy !== "string" || e.editedBy.length > 128)) {
        refuse("editedBy is not a name of at most 128 chars");
      }
      let validated: RunStatePatch;
      try {
        validated = validateRunStatePatch(patch, what);
        // The recorded document after the edit must itself be
        // a legal state document; a tampered one refuses here
        // even though honoring applies only the patch.
        validateRunState(e.state, what);
      } catch (err) {
        if (err instanceof StateEditRefusal) refuse(err.message);
        throw err;
      }
      out.push({
        path: pathLabel,
        index,
        keys: Object.keys(validated).sort(),
        editedBy: typeof e.editedBy === "string" ? e.editedBy : null,
        // The edit landed while the run was held at its last
        // journaled trap (trapCount - 1); re-applying just
        // before the replay dispatches that trap means the
        // workflow observes the edit at exactly the recorded
        // point — including when no trap follows the held one
        // (resume straight to return/failure). An edit before
        // any trap (budget hold, fork seed) applies at trap 0.
        applyBeforeTrapOrdinal: Math.max(0, trapCount - 1),
        sourceRunId,
        patch: validated,
      });
      index++;
    }
    return out;
  }

  /** Every recorded state edit in a run tree (root +
   * combinator branches + child runs, recursively, the
   * collectTrapTree traversal), validated. Throws
   * HostRefusalError named on a malformed/tampered edit. */
  private collectRecordedStateEdits(
    rootRunId: string,
  ): Array<ReplayStateEditInfo & { sourceRunId: string; patch: RunStatePatch }> {
    const out: Array<ReplayStateEditInfo & { sourceRunId: string; patch: RunStatePatch }> = [];
    const visited = new Set<string>();
    const visit = (runId: string): void => {
      if (visited.has(runId)) return;
      visited.add(runId);
      const rel =
        runId === rootRunId
          ? ""
          : runId.startsWith(rootRunId + "/")
            ? runId.slice(rootRunId.length + 1)
            : runId;
      out.push(...this.recordedStateEditsForJournal(runId, rel));
      for (const e of this.journal(runId)) {
        if (e.event === "fork" && Array.isArray(e.childRuns)) {
          for (const child of e.childRuns) if (typeof child === "string") visit(child);
        } else if (e.event === "run-child" && typeof e.childRunId === "string") {
          visit(e.childRunId);
        }
      }
    };
    visit(rootRunId);
    return out;
  }

  /** Honor the source's recorded state edits in a replay:
   * called at the dispatchTrap choke point before a fresh
   * dispatch, re-applies every recorded edit for this run's
   * journal whose apply point the replay has reached and
   * which the replay journal does not yet mark applied.
   * Journaling the applied edit (state-edited +
   * replayedStateEdit marker) before the dispatch is what
   * makes it crash-safe: a driver SIGKILLed after the apply
   * restarts, sees the marker, and never double-applies; a
   * kill before it re-applies on the next dispatch. The
   * applied diff is recomputed against the replay's current
   * document (patch semantics); a patch the new code already
   * reflects journals an empty diff with alreadyReflected —
   * honored, and named as such, never a silent skip. A patch
   * that no longer fits the state caps refuses named and
   * fails the dispatch: the eval result names the edit
   * instead of quietly dropping it. Non-replay runs return
   * immediately (one memoized queue lookup per root). */
  private applyReplayStateEdits(runId: string, ordinal: number): void {
    const rootRunId = runId.split("/")[0];
    let sourceRoot = this.replaySourceByRoot.get(rootRunId);
    if (sourceRoot === undefined) {
      const entry = this.latestQueueEntry(this.readQueue(), rootRunId);
      sourceRoot =
        entry && this.inNamespace(entry) && entry.replayOf ? entry.replayOf.runId : null;
      this.replaySourceByRoot.set(rootRunId, sourceRoot);
    }
    if (!sourceRoot) return;
    const rel = runId === rootRunId ? "" : runId.slice(rootRunId.length + 1);
    const sourceRunId = rel ? `${sourceRoot}/${rel}` : sourceRoot;
    const edits = this.recordedStateEditsForJournal(sourceRunId, rel);
    if (!edits.length) return;
    // Applied markers read FRESH from the journal file: the
    // apply may have landed from a previous driver process
    // this Host's journal cache predates.
    const applied = new Set<number>();
    for (const e of this.runStateEvents(runId)) {
      const marker = e.replayedStateEdit;
      if (marker && marker.sourceRunId === sourceRunId && typeof marker.index === "number") {
        applied.add(marker.index);
      }
    }
    for (const edit of edits) {
      if (ordinal < edit.applyBeforeTrapOrdinal || applied.has(edit.index)) continue;
      const before = this.runStateFor(runId);
      const after: RunState = { ...before };
      for (const [k, v] of Object.entries(edit.patch)) {
        if (v === null) delete after[k];
        else after[k] = v;
      }
      let validatedAfter: RunState;
      try {
        validatedAfter = validateRunState(
          after,
          `replay of recorded state edit #${edit.index} (${edit.keys.join(", ")}) from ${sourceRunId} into ${runId}`,
        );
      } catch (err) {
        if (err instanceof StateEditRefusal) {
          throw new Error(
            `replay state-edit refused: honoring recorded edit #${edit.index} (${edit.keys.join(", ")}) from ${sourceRunId} in replay ${runId} does not fit the replay's state document — ${err.message}`,
          );
        }
        throw err;
      }
      const diff = diffRunState(before, validatedAfter);
      this.journalEvent(runId, {
        event: "state-edited",
        runId,
        ...(edit.editedBy ? { editedBy: edit.editedBy } : {}),
        diff,
        state: validatedAfter,
        replayedStateEdit: {
          sourceRunId,
          sourcePath: edit.path,
          index: edit.index,
          keys: edit.keys,
          applyBeforeTrapOrdinal: edit.applyBeforeTrapOrdinal,
          ...(Object.keys(diff).length === 0 ? { alreadyReflected: true as const } : {}),
        },
      });
    }
  }

  /**
   * Enqueue a replay of the settled recorded run `srcRunId`.
   * `opts.workflowPath` re-freezes that file as the new code /
   * prompt (omit to replay the source's frozen closure);
   * `opts.adapter` dispatches through a different adapter (the
   * new model; omit for the source's adapter); `opts.as` names
   * the replay (default `<src>-replay`). Every refusal is named
   * with nothing enqueued and no journal written.
   */
  async replayRun(
    srcRunId: string,
    opts: { as?: string; workflowPath?: string; adapter?: string } = {},
  ): Promise<ReplayRunResult> {
    if (opts.as !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(opts.as)) {
      throw new HostRefusalError(
        `replay refused: --as ${JSON.stringify(opts.as)} is not a valid run id (letters, digits, ".", "_", "-", starting alphanumeric; no "/") — nothing enqueued`,
      );
    }
    if (opts.adapter !== undefined && !opts.adapter) {
      throw new HostRefusalError(`replay refused: --adapter must name an adapter — nothing enqueued`);
    }
    const q = this.readQueue();
    const src = this.latestQueueEntry(q, srcRunId);
    if (!src || !this.inNamespace(src)) {
      throw new HostRefusalError(
        `replay refused: no run ${srcRunId} in ${this.stateDir} — nothing enqueued`,
      );
    }
    if (src.status !== "done" && src.status !== "failed") {
      throw new HostRefusalError(
        `replay refused: run ${srcRunId} is ${src.status}, not settled — replay scores against a recorded outcome, so drive it to done/failed first (a cancelled run has no outcome to reproduce) — nothing enqueued`,
      );
    }
    if (this.journal(srcRunId).length === 0) {
      throw new HostRefusalError(
        `replay refused: run ${srcRunId} has no journal in ${this.stateDir} (status ${src.status}) — there is no recorded trap sequence to replay against — nothing enqueued`,
      );
    }
    const newRunId = opts.as ?? `${srcRunId}-replay`;
    if (newRunId === srcRunId) {
      throw new HostRefusalError(
        `replay refused: replay id ${newRunId} is the source run itself — name the replay with --as — nothing enqueued`,
      );
    }
    if (q.some((e) => e.runId === newRunId)) {
      throw new HostRefusalError(
        `replay refused: run ${newRunId} already exists — replay ids are never reused; name this replay with --as — nothing enqueued`,
      );
    }
    if (fs.existsSync(this.journalPath(newRunId))) {
      throw new HostRefusalError(
        `replay refused: a journal already exists for ${newRunId} (${this.journalPath(newRunId)}) — refusing to overwrite recorded history; name this replay with --as — nothing enqueued`,
      );
    }
    // Recorded held-state edits the replay will honor:
    // validated now, before anything is frozen or enqueued,
    // so a malformed/tampered edit refuses named here rather
    // than failing (or silently vanishing) at drive time.
    const recordedEdits = this.collectRecordedStateEdits(srcRunId);
    const adapterName = opts.adapter ?? src.adapter;
    // Resolve an explicitly named adapter before enqueue: an
    // unknown adapter is a named refusal here, not a drive-time
    // failure after the eval was believed queued. The instance
    // also pins the trap code for the adapter that will answer.
    let adapterObj: Adapter | null = null;
    if (opts.adapter !== undefined) {
      try {
        adapterObj =
          adapterName === this.adapter.name ? this.adapter : await Host.loadAdapter(adapterName);
      } catch (e) {
        throw new HostRefusalError(
          `replay refused: unknown adapter ${JSON.stringify(adapterName)} (${e instanceof Error ? e.message : String(e)}) — nothing enqueued`,
        );
      }
      this.applyWorkersConfig(adapterObj);
    }
    let workflowPath = src.workflowPath;
    let frozenHash = src.frozenHash;
    let frozenPath = src.frozenPath;
    let trapPin = src.trapPin;
    let engineVersion = src.engineVersion;
    let input = src.input;
    let workflowChanged = false;
    if (opts.workflowPath !== undefined) {
      workflowPath = path.resolve(opts.workflowPath);
      if (!fs.existsSync(workflowPath) || !fs.statSync(workflowPath).isFile()) {
        throw new HostRefusalError(
          `replay refused: --workflow ${opts.workflowPath} does not exist (resolved ${workflowPath}) — nothing enqueued`,
        );
      }
      try {
        const frozen = this.freezeWorkflow(workflowPath);
        this.frozenCopies.set(newRunId, frozen);
        this.prepareRun(frozen.entryPath, newRunId);
        this.validateAndStoreInput(newRunId, src.input);
        // Pin for the adapter that will answer the replay's traps:
        // the named one, else the source's (loaded fresh when this
        // Host drives a different adapter), else this Host's.
        const pinAdapter =
          adapterObj ??
          (adapterName === this.adapter.name
            ? this.adapter
            : await Host.loadAdapter(adapterName).catch(() => this.adapter));
        this.applyWorkersConfig(pinAdapter);
        trapPin = this.computeTrapPin(newRunId, pinAdapter);
        this.trapPins.set(newRunId, trapPin);
        frozenHash = frozen.hash;
        frozenPath = frozen.entryPath;
        engineVersion = this.engineVersion();
        input = this.inputs.get(newRunId);
        workflowChanged = frozen.hash !== src.frozenHash;
      } catch (e) {
        throw new HostRefusalError(
          `replay refused: new workflow ${workflowPath} cannot replay run ${srcRunId}: ${e instanceof Error ? e.message : String(e)} — nothing enqueued`,
        );
      }
    }
    const entry = this.enqueue(workflowPath, newRunId, {
      adapter: adapterName,
      ...(typeof src.priority === "number" ? { priority: src.priority } : {}),
      ...(src.launchedBy ? { launchedBy: src.launchedBy } : {}),
      ...(src.owner ? { owner: src.owner } : {}),
      ...(input !== undefined ? { input } : {}),
      ...(frozenHash ? { frozenHash } : {}),
      ...(frozenPath ? { frozenPath } : {}),
      ...(engineVersion ? { engineVersion } : {}),
      ...(trapPin ? { trapPin } : {}),
      // The replay inherits the source's cost cap (same run
      // intent); every trap dispatches fresh, so it is charged
      // for the whole sequence, and a new workflow that spends
      // past the cap parks named like any run (slice 4).
      ...(src.costBudget ? { costBudget: src.costBudget } : {}),
      // Slice 6: the replay inherits the source's durability
      // tradeoff — unlike search attributes (the work's
      // identity), the mode is an execution property of the
      // recorded run being re-executed.
      ...(src.durability ? { durability: src.durability } : {}),
      replayOf: { runId: srcRunId },
    });
    this.notifyEvent("run-submitted", {
      runId: newRunId,
      detail: { workflowPath, replayOf: { runId: srcRunId } },
    });
    return {
      runId: newRunId,
      replayOf: { runId: srcRunId },
      workflowPath,
      workflowChanged,
      adapter: adapterName,
      recordedTraps: this.collectTrapTree(srcRunId).length,
      stateEdits: recordedEdits.map((e) => ({
        path: e.path,
        index: e.index,
        keys: e.keys,
        editedBy: e.editedBy,
        applyBeforeTrapOrdinal: e.applyBeforeTrapOrdinal,
      })),
      editedKeys: [...new Set(recordedEdits.flatMap((e) => e.keys))].sort(),
      status: entry.status === "held" ? ("held" as const) : ("queued" as const),
    };
  }

  /** One run tree's recorded trap sequence: root traps plus every
   * combinator branch and child run, recursively, each keyed by
   * branch path + ordinal (see ReplayTrapDiff). Ordered by the
   * trap events' wallTs (journal order breaks ties), so the
   * sequence reads in the order the traps suspended. A branch or
   * child with no journal (cancelled before it started) simply
   * contributes no traps; the visited set guards a corrupt
   * journal naming its own ancestor. */
  private collectTrapTree(
    rootRunId: string,
  ): Array<{
    key: string;
    ordinal: number;
    type: string;
    argHash: string;
    answerHash: string | null;
    wallTs: string;
  }> {
    const out: Array<{
      key: string;
      ordinal: number;
      type: string;
      argHash: string;
      answerHash: string | null;
      wallTs: string;
    }> = [];
    const visited = new Set<string>();
    const visit = (runId: string): void => {
      if (visited.has(runId)) return;
      visited.add(runId);
      const rel =
        runId === rootRunId
          ? ""
          : runId.startsWith(rootRunId + "/")
            ? runId.slice(rootRunId.length + 1) + "/"
            : runId + "/";
      const events = this.journal(runId);
      for (const e of events) {
        if (e.event !== "trap") continue;
        const ordinal = typeof e.ordinal === "number" ? e.ordinal : 0;
        const recorded = this.recordedTrapResult(runId, e.trapId);
        let answerHash: string | null = null;
        if (recorded) {
          const a = recorded.answer as any;
          answerHash = trapArgHash("throw" in a ? { throw: a.throw } : { value: a.value });
        }
        out.push({
          key: `${rel}trap-${ordinal}`,
          ordinal,
          type: String(e.type),
          argHash: trapArgHash(e.arg),
          answerHash,
          wallTs: typeof e.wallTs === "string" ? e.wallTs : "",
        });
      }
      for (const e of events) {
        if (e.event === "fork" && Array.isArray(e.childRuns)) {
          for (const child of e.childRuns) if (typeof child === "string") visit(child);
        } else if (e.event === "run-child" && typeof e.childRunId === "string") {
          visit(e.childRunId);
        }
      }
    };
    visit(rootRunId);
    return out
      .map((t, i) => ({ t, i }))
      .sort((a, b) =>
        a.t.wallTs === b.t.wallTs ? a.i - b.i : a.t.wallTs < b.t.wallTs ? -1 : 1,
      )
      .map(({ t }) => t);
  }

  /**
   * Score `replayRunId` against the recorded `srcRunId` (see the
   * replay/eval header). Refuses named when either run is unknown
   * or the replay's provenance does not name the source. Pure
   * read: writes nothing, drives nothing.
   */
  replayDiff(srcRunId: string, replayRunId: string): ReplayDiff {
    const q = this.readQueue();
    const src = this.latestQueueEntry(q, srcRunId);
    if (!src || !this.inNamespace(src)) {
      throw new HostRefusalError(`replay diff refused: no run ${srcRunId} in ${this.stateDir}`);
    }
    const rep = this.latestQueueEntry(q, replayRunId);
    if (!rep || !this.inNamespace(rep)) {
      throw new HostRefusalError(`replay diff refused: no run ${replayRunId} in ${this.stateDir}`);
    }
    if (rep.replayOf?.runId !== srcRunId) {
      throw new HostRefusalError(
        `replay diff refused: run ${replayRunId} is not a replay of ${srcRunId}` +
          (rep.replayOf
            ? ` (its provenance names ${rep.replayOf.runId})`
            : ` (it carries no replay provenance — enqueue one with: agentts replay ${srcRunId})`) +
          ` — refusing to score against the wrong recorded run`,
      );
    }
    const srcTraps = this.collectTrapTree(srcRunId);
    const repTraps = this.collectTrapTree(replayRunId);
    const repByKey = new Map(repTraps.map((t) => [t.key, t]));
    const srcKeys = new Set(srcTraps.map((t) => t.key));
    const traps: ReplayTrapDiff[] = [];
    const side = (t: (typeof srcTraps)[number] | undefined) =>
      t ? { type: t.type, argHash: t.argHash, answerHash: t.answerHash } : null;
    for (const s of srcTraps) {
      const r = repByKey.get(s.key);
      if (!r) {
        traps.push({
          key: s.key,
          ordinal: s.ordinal,
          kind: "missing-in-replay",
          source: side(s),
          replay: null,
          detail: `${s.key} (${s.type}) recorded but never reached in the replay`,
        });
        continue;
      }
      let kind: ReplayTrapDiff["kind"];
      let detail: string;
      if (s.type !== r.type) {
        kind = "type-changed";
        detail = `${s.key} type ${s.type} -> ${r.type} (argHash ${s.argHash} -> ${r.argHash})`;
      } else if (s.argHash !== r.argHash) {
        kind = "arg-changed";
        detail = `${s.key} (${s.type}) arg changed: argHash ${s.argHash} -> ${r.argHash}`;
      } else if (s.answerHash === null) {
        kind = "unrecorded-in-source";
        detail = `${s.key} (${s.type}) has no recorded answer in the source (the recording settled without resolving it)`;
      } else if (r.answerHash === null) {
        kind = "unresolved-in-replay";
        detail = `${s.key} (${s.type}) reached in the replay but not yet resolved`;
      } else if (s.answerHash !== r.answerHash) {
        kind = "answer-changed";
        detail = `${s.key} (${s.type}) answer changed: answerHash ${s.answerHash} -> ${r.answerHash}`;
      } else {
        kind = "same";
        detail = `${s.key} (${s.type}) same: argHash ${s.argHash}, answerHash ${s.answerHash}`;
      }
      traps.push({ key: s.key, ordinal: s.ordinal, kind, source: side(s), replay: side(r), detail });
    }
    for (const r of repTraps) {
      if (srcKeys.has(r.key)) continue;
      traps.push({
        key: r.key,
        ordinal: r.ordinal,
        kind: "extra-in-replay",
        source: null,
        replay: side(r),
        detail: `${r.key} (${r.type}) dispatched in the replay but never recorded in the source`,
      });
    }
    const srcRes = this.result(srcRunId);
    const repRes = this.result(replayRunId);
    const outputHash = (res: RunResult) =>
      res.status === "done" && res.output !== undefined ? trapArgHash(res.output) : null;
    const errorHash = (res: RunResult) =>
      res.status === "failed" && res.error ? trapArgHash(res.error) : null;
    const srcOut = outputHash(srcRes);
    const repOut = outputHash(repRes);
    const srcErr = errorHash(srcRes);
    const repErr = errorHash(repRes);
    const outputKind: ReplayDiff["output"]["kind"] =
      srcOut !== null && repOut !== null
        ? srcOut === repOut
          ? "same"
          : "changed"
        : srcOut !== null
          ? "source-only"
          : repOut !== null
            ? "replay-only"
            : "none";
    const outputMatch =
      outputKind === "same" ||
      (outputKind === "none" && srcRes.status === repRes.status && srcErr === repErr);
    // Held-state edits: which recorded edits the replay
    // honored (marker in the corresponding replay journal),
    // which keys a human edited on the replay itself, and
    // whether the trees' final state documents match. Pure
    // journal derivation, like the trap scoring.
    const recordedEdits = this.collectRecordedStateEdits(srcRunId);
    const treeJournals = (rootRunId: string): Array<{ path: string; runId: string }> => {
      const out: Array<{ path: string; runId: string }> = [];
      const visited = new Set<string>();
      const visit = (runId: string): void => {
        if (visited.has(runId)) return;
        visited.add(runId);
        const rel =
          runId === rootRunId
            ? ""
            : runId.startsWith(rootRunId + "/")
              ? runId.slice(rootRunId.length + 1)
              : runId;
        out.push({ path: rel, runId });
        for (const e of this.journal(runId)) {
          if (e.event === "fork" && Array.isArray(e.childRuns)) {
            for (const child of e.childRuns) if (typeof child === "string") visit(child);
          } else if (e.event === "run-child" && typeof e.childRunId === "string") {
            visit(e.childRunId);
          }
        }
      };
      visit(rootRunId);
      return out;
    };
    const replayJournals = treeJournals(replayRunId);
    const honoredMarkers = new Set<string>();
    const manualEditedKeys = new Set<string>();
    for (const { path: rel, runId } of replayJournals) {
      for (const e of this.journal(runId)) {
        if (e.event !== "state-edited") continue;
        const marker = e.replayedStateEdit;
        if (marker && typeof marker.sourceRunId === "string" && typeof marker.index === "number") {
          honoredMarkers.add(`${rel}#${marker.index}`);
        } else if (e.diff && typeof e.diff === "object" && !Array.isArray(e.diff)) {
          for (const k of Object.keys(e.diff)) manualEditedKeys.add(k);
        }
      }
    }
    const editVerdicts = recordedEdits.map((e) => {
      const honored = honoredMarkers.has(`${e.path}#${e.index}`);
      const where = e.path ? `${e.path} ` : "";
      return {
        path: e.path,
        index: e.index,
        keys: e.keys,
        editedBy: e.editedBy,
        applyBeforeTrapOrdinal: e.applyBeforeTrapOrdinal,
        honored,
        detail: honored
          ? `${where}state edit #${e.index} (${e.keys.join(", ")}${e.editedBy ? ` by ${e.editedBy}` : ""}) honored in the replay before trap-${e.applyBeforeTrapOrdinal}`
          : `${where}state edit #${e.index} (${e.keys.join(", ")}${e.editedBy ? ` by ${e.editedBy}` : ""}) NOT honored — the replay never dispatched trap-${e.applyBeforeTrapOrdinal} in that journal, so the edited fields never reached the replayed workflow`,
      };
    });
    const editedKeys = [...new Set(recordedEdits.flatMap((e) => e.keys))].sort();
    const finalStateHash = (rootRunId: string): string | null => {
      const docs: Record<string, RunState> = {};
      for (const { path: rel, runId } of treeJournals(rootRunId)) {
        if (this.runStateEvents(runId).length) docs[rel] = this.runStateFor(runId);
      }
      return Object.keys(docs).length ? trapArgHash(docs) : null;
    };
    const sourceStateHash = finalStateHash(srcRunId);
    const replayStateHash = finalStateHash(replayRunId);
    const stateMatch = sourceStateHash === replayStateHash;
    const editsHonored = editVerdicts.every((e) => e.honored);
    const matched = traps.filter((t) => t.kind === "same").length;
    const total = Math.max(srcTraps.length, repTraps.length);
    const trapScore = total === 0 ? 1 : matched / total;
    const statusMatch = srcRes.status === repRes.status;
    const identical =
      statusMatch && outputMatch && stateMatch && traps.every((t) => t.kind === "same");
    const first = traps.find((t) => t.kind !== "same") ?? null;
    const editNote = recordedEdits.length
      ? editsHonored
        ? `; recorded state edits honored (${editedKeys.join(", ")})`
        : `; recorded state edits NOT honored (${editVerdicts.filter((e) => !e.honored).flatMap((e) => e.keys).join(", ")}) — divergence on those fields is the unhonored edit, not the code/model under eval`
      : "";
    const stateNote = stateMatch
      ? ""
      : `; final state documents differ${editedKeys.length ? ` (edited fields: ${editedKeys.join(", ")})` : ""}`;
    const summary = identical
      ? `replay ${replayRunId} identical to recorded ${srcRunId}: ${matched}/${total} traps same (score ${trapScore}), status ${srcRes.status}, output ${outputKind === "same" ? "same" : "none (same failure)"}${editNote}`
      : `replay ${replayRunId} differs from recorded ${srcRunId}: ${matched}/${total} traps same (score ${trapScore}), status ${srcRes.status} -> ${repRes.status}, output ${outputKind}` +
        (first
          ? `; first divergence ${first.detail}`
          : `; trap sequence same, status/output${stateMatch ? "" : "/state"} differ`) +
        editNote +
        stateNote;
    return {
      sourceRunId: srcRunId,
      replayRunId,
      sourceStatus: srcRes.status,
      replayStatus: repRes.status,
      statusMatch,
      sourceWorkflow: src.workflowPath,
      replayWorkflow: rep.workflowPath,
      workflowChanged:
        src.frozenHash !== undefined && rep.frozenHash !== undefined
          ? src.frozenHash !== rep.frozenHash
          : src.workflowPath !== rep.workflowPath,
      sourceAdapter: src.adapter,
      replayAdapter: rep.adapter,
      identical,
      score: {
        matchedTraps: matched,
        recordedTraps: srcTraps.length,
        replayTraps: repTraps.length,
        trapScore,
        outputMatch,
      },
      firstDivergence: first
        ? { key: first.key, kind: first.kind, detail: first.detail }
        : null,
      traps,
      output: {
        kind: outputKind,
        sourceHash: srcOut,
        replayHash: repOut,
        sourceErrorHash: srcErr,
        replayErrorHash: repErr,
      },
      stateEdits: {
        edits: editVerdicts,
        editedKeys,
        honored: editsHonored,
        replayManualEditedKeys: [...manualEditedKeys].sort(),
        sourceStateHash,
        replayStateHash,
        stateMatch,
      },
      summary,
    };
  }

  // -------------------------------------------------------- cancellation
  cancelRun(
    runId: string,
    reason: string,
    trigger: string,
    cancelled: string[] | null = null,
  ): number | null {
    const entry = this.registry.get(runId)!;
    if (entry.rc !== 2 && entry.rc !== 3) return null;
    const p = prefixFor(runId);
    const record: any = { reason, trigger };
    if (entry.kind === "trap") {
      record.what = "trap";
      record.ordinal = entry.ordinal;
    } else {
      record.what = "fork";
      record.forkId = entry.fork.forkId;
      record.cancelled = cancelled || [];
    }
    if (entry.parentForkId !== null) {
      record.parentForkId = entry.parentForkId;
      record.branch = entry.branch;
    }
    const recordPath = path.join(this.workdir, p + ".cancel.json");
    fs.writeFileSync(recordPath, JSON.stringify(toJsonValue(record, "cancel record")));
    this.loadBlob(runId, entry.snap);
    const rc = this.runHost(
      ["cancel", entry.snap, recordPath],
      entry.out,
      entry.log,
      { ...entry.env, ...this.chainEnvFor(runId) },
    );
    entry.rc = rc;
    this.refresh(entry);
    if (rc === 2 || rc === 3) this.storeBlob(runId, entry.snap);
    // BRA-131: a terminal cancel (rc 0/1) is a finished run — record
    // it like driveStep does, so result() (which checks finished
    // first) and driveStepOnce/driveToCompletion (which return the
    // recorded code) see the failure instead of a run that is still
    // in the registry. The registry entry itself stays, with rc 1:
    // crash-recovery classification reads it, and a fresh process
    // derives the failure from the entry's rc + the journal (see
    // result()).
    if (rc === 0 || rc === 1) this.finished.set(runId, rc);
    this.saveRunEntry(runId);
    return rc;
  }

  cancelTree(runId: string, reason: string, trigger: string): string[] {
    const cancelled: string[] = [];
    const entry = this.registry.get(runId);
    if (!entry || (entry.rc !== 2 && entry.rc !== 3)) return cancelled;
    const direct: string[] = [];
    for (const fork of this.forksOf(runId)) {
      for (const child of fork.childRuns || []) {
        const ce = this.registry.get(child);
        if (ce && (ce.rc === 2 || ce.rc === 3)) {
          cancelled.push(...this.cancelTree(child, reason, "parent cancelled"));
          direct.push(child);
        }
      }
    }
    // BRA-105: run/call children (BRA-40 — cancellation propagates
    // down the tree). The parent journal's "run-child" events name
    // the direct children; each child's own journal names ITS
    // children, so recursion walks the tree deepest-first. Cancelled
    // before the parent, like fork branches: the parent is only
    // cancelled after its children are.
    const runChildren = [...this.journal(runId)]
      .reverse()
      .filter((e) => e.event === "run-child" && typeof e.childRunId === "string")
      .map((e) => e.childRunId as string);
    for (const child of runChildren) {
      const ce = this.registry.get(child);
      if (ce && (ce.rc === 2 || ce.rc === 3)) {
        cancelled.push(...this.cancelTree(child, reason, "parent cancelled"));
        direct.push(child);
      }
    }
    if (direct.length > 0) {
      this.journalEvent(runId, {
        event: "run-child-cancelled",
        runId,
        children: direct,
        reason,
      });
    }
    const rc = this.cancelRun(runId, reason, trigger, direct);
    if (rc !== null) cancelled.push(runId);
    return cancelled;
  }

  /**
   * Launch attribution (BRA-211): who launched a run and who owns
   * it — the queue entry first (the submit-time record) and the
   * registry entry second (stamped at start, inherited by run/call
   * children and fork branches). Returns null when the run is
   * unknown to both.
   */
  runAttribution(runId: string): { launchedBy?: string; owner?: string } | null {
    if (this.runNamespace(runId) !== this.namespace) return null;
    const qe = this.latestQueueEntry(this.readQueue(), runId);
    if (qe)
      return {
        ...(qe.launchedBy ? { launchedBy: qe.launchedBy } : {}),
        ...(qe.owner ? { owner: qe.owner } : {}),
      };
    const entry = this.registry.get(runId);
    if (entry)
      return {
        ...(entry.launchedBy ? { launchedBy: entry.launchedBy } : {}),
        ...(entry.owner ? { owner: entry.owner } : {}),
      };
    return null;
  }

  /**
   * Reassign a run to a new owner (BRA-160) — the Director's
   * supervisor operation, called by the worker server's
   * POST /reassign-run. Updates the owner on BOTH records the host
   * reads for owner resolution, because runAttribution reads the
   * queue entry FIRST and the registry entry second: updating only
   * one would leave the next dispatch resolving the old owner from
   * the other. `launchedBy` is provenance and never changes.
   *
   * Both writes happen under the queue lock (one read-modify-write
   * for the queue entry; the registry entry is written through
   * saveRunEntry's atomic + .bak mirror protocol). Returns the old
   * owner (null when the run had none recorded) and which records
   * were updated. Throws when the run has NO record at all (no
   * queue entry and no registry entry — there is nothing to
   * reassign) or when newOwner is empty.
   *
   * Known limit, stated plainly: a live Host that already loaded
   * the run's registry entry keeps resolving the old owner from its
   * in-memory copy until it reloads (a fresh Host construction
   * re-reads from disk). Reassignment is defined for dead or
   * unresponsive owners, whose Hosts are not driving — so no live
   * drive is racing this write in the defined case. A live owner
   * being reassigned anyway would keep resolving the old owner for
   * new dispatches until its Host reloads; the server-side retag
   * still covers every already-enqueued job.
   *
   * The registry read is disk-backed, not memory-only: this Host
   * is the long-lived server, and the run's registry entry is
   * typically created on disk by a CLI drive AFTER this Host
   * started — so the entry is not in the in-memory registry. When
   * it is absent from memory, the entry is loaded from disk with
   * the same parse rule the startup load applies (rc 1/2/3 only)
   * and registered before mutating. Without this, the registry
   * update silently no-ops (registryUpdated false) for every run
   * driven after the server started, while the response still says
   * ok — the queue record would say the new owner and the
   * registry record the old one. (Found by tests/test-bra160.ts
   * W1: the registry assertion failed until this load was added.)
   */
  reassignRunOwner(
    runId: string,
    newOwner: string,
  ): { oldOwner: string | null; queueUpdated: boolean; registryUpdated: boolean } {
    if (typeof runId !== "string" || !runId) {
      throw new Error("reassign: runId must be a non-empty string");
    }
    if (typeof newOwner !== "string" || !newOwner) {
      throw new Error("reassign: newOwner must be a non-empty string");
    }
    return this.withQueueLock(() => {
      const q = this.readQueue();
      const qe = this.latestQueueEntry(q, runId);
      let entry = this.registry.get(runId);
      if (!entry) {
        const { entry: disk } = this.parseRunEntryFile(this.runEntryPath(runId));
        if (disk) {
          this.registerLoadedRunEntry(disk);
          entry = this.registry.get(runId) ?? disk;
        }
      }
      if ((!qe && !entry) || (qe && !this.inNamespace(qe)) || (!qe && entry && !this.inNamespace(entry))) {
        throw new Error(`reassign: no run ${runId} — no queue entry and no registry entry in ${this.stateDir}`);
      }
      const oldOwner = qe?.owner ?? entry?.owner ?? null;
      let queueUpdated = false;
      if (qe) {
        qe.owner = newOwner;
        this.writeQueueLocked(q);
        queueUpdated = true;
      }
      let registryUpdated = false;
      if (entry) {
        entry.owner = newOwner;
        this.saveRunEntry(runId);
        registryUpdated = true;
      }
      return { oldOwner, queueUpdated, registryUpdated };
    });
  }

  /**
   * Check-then-act (BRA-211): the driver's cancelled-flag check.
   * Re-reads the LIVE queue entry (a fresh disk read, never this
   * drive's snapshot) and reports whether the run is cancelled.
   * The run's state is the source of truth: a cancel from another
   * process (the CLI `agentts cancel`) lands on the queue entry,
   * and the driver checks it before each advance — before the first
   * slice in runQueue, and before each drive step in
   * driveToCompletion — so a cancelled run stops at the next step
   * boundary instead of driving on and having its outcome
   * discarded at the final flip. A run with no queue entry (a
   * child run, driven as part of its parent's step) has no flag to
   * check and is never stopped by this — the parent's own check
   * stops the tree at the parent's next step boundary.
   */
  private isRunCancelled(runId: string): boolean {
    return this.latestQueueEntry(this.readQueue(), runId)?.status === "cancelled";
  }

  /**
   * Cancel a workflow run by id (BRA-211) — the CLI `agentts cancel`
   * path. This is the run-level cancel: it flips the queue entry to
   * "cancelled" (under the enqueue lock, so it serializes with the
   * driver's status flips) and journals a `run-cancelled` event.
   * It does NOT drive the C host (cancelRun/cancelTree above cancel
   * an in-flight slice or a branch inside a run) and does NOT cancel
   * the run's server jobs (the CLI does that after this returns, via
   * /cancel-job): a slice already executing finishes, then the run
   * stops — the driver never drives a cancelled entry again, and a
   * cancel landing mid-drive wins over the drive's outcome (see
   * runQueue). No system event is emitted: "run-cancelled" is not a
   * SystemEventType (worker-protocol.ts owns that enum, and this
   * change does not touch it); a cancel needs no wake — the next
   * drive skips the entry, and the tick agent's periodic sweep
   * covers it.
   *
   * Check-then-act (BRA-211): this method is the ACT half — it
   * marks the flag. The CHECK half lives in the driver: runQueue
   * checks before the first slice, driveToCompletion checks before
   * each step. The flag is the contract between them; nothing else
   * stops a drive.
   *
   * Refusals (loud, nothing written): the run is unknown (no queue
   * entry — stepwise runs without one cannot be cancelled this way);
   * the run is already terminal (done/failed/cancelled); the run has
   * an owner or a launcher recorded and the caller identifies as
   * neither — cancelledBy must equal the owner or the launcher
   * (BRA-211 addendum: the driving session must be able to stop its
   * own work, and the launching session keeps its cancel), so an
   * anonymous caller cannot cancel an attributed run. A run with
   * neither recorded takes the legacy operator path: any caller may
   * cancel it. A cancelled runId may be re-submitted: the enqueue
   * duplicate check only bars queued/running/held entries, so the
   * new run starts fresh — its first slice writes a new lifecycle
   * "started" event, which starts a fresh status segment (see
   * runStatusFromJournal), so the old cancel does not stick to the
   * new run. The journal file itself is per run id and is appended
   * to, never wiped, by a re-submit.
   */
  cancelWorkflowRun(
    runId: string,
    opts: { reason?: string; cancelledBy?: string } = {},
  ): { runId: string; status: "cancelled"; reason: string } {
    const reason = opts.reason ?? "cancelled";
    const qe = this.latestQueueEntry(this.readQueue(), runId);
    // Slice 20: another namespace's run cannot be cancelled
    // from here, and the refusal confirms nothing about it
    // (not its status, not its owner/launcher).
    if (!qe || !this.inNamespace(qe)) throw new Error(`no run ${runId} in ${this.stateDir}`);
    if (qe.status === "done" || qe.status === "failed" || qe.status === "cancelled") {
      throw new Error(`run ${runId} is already ${qe.status} — cannot cancel a terminal run`);
    }
    // BRA-211 addendum: the owner OR the launcher may cancel. A
    // caller that is neither is refused, naming both recorded
    // sessions so the refusal says who may cancel.
    const mayCancel = !qe.launchedBy && !qe.owner ? true : opts.cancelledBy !== undefined && (opts.cancelledBy === qe.launchedBy || opts.cancelledBy === qe.owner);
    if (!mayCancel) {
      const who: string[] = [];
      if (qe.launchedBy) who.push(`launched by ${qe.launchedBy}`);
      if (qe.owner) who.push(`owned by ${qe.owner}`);
      const hint = [
        ...(qe.launchedBy ? [`--launched-by ${qe.launchedBy}`] : []),
        ...(qe.owner ? [`--owner ${qe.owner}`] : []),
      ].join(" or ");
      throw new Error(
        opts.cancelledBy
          ? `run ${runId} was ${who.join(" and ")} — ${opts.cancelledBy} may not cancel it`
          : `run ${runId} was ${who.join(" and ")} — pass ${hint} to cancel it`,
      );
    }
    this.updateQueueEntry(runId, (e) => {
      e.status = "cancelled";
      e.cancelReason = reason;
    });
    this.journalEvent(runId, {
      event: "run-cancelled",
      runId,
      reason,
      trigger: "cli-cancel",
      ...(opts.cancelledBy ? { cancelledBy: opts.cancelledBy } : {}),
      ...(qe.launchedBy ? { launchedBy: qe.launchedBy } : {}),
      ...(qe.owner ? { owner: qe.owner } : {}),
    });
    // Slice 11: cancellation is a lifecycle event — automation
    // rules on run-cancelled fire from here, no polling.
    this.notifyEvent("run-cancelled", {
      runId,
      detail: { reason, trigger: "cli-cancel" },
    });
    // Slice 13: the cancelled parent has closed — honor its
    // detached children's parent-close policies now.
    this.applyParentClosePolicy(runId, "cancelled");
    // Slice 6: cancel is terminal — flush the async buffer
    // so the cancel record (and everything this process
    // journaled for the run) is on disk before the ack.
    this.flushDurability(runId);
    return { runId, status: "cancelled", reason };
  }
}
