#!/usr/bin/env bun
/**
 * AgentTS host CLI (BRA-44, v0).
 *
 *   agentts run <workflow> [--run-id ID] [--input-file FILE | --input JSON] [--wait]
 *           [--adapter mock|direct] [--clock virtual|real] [--state-dir DIR]
 *           [--task TASK] [--gates auto|hold] [--workers-config workers.json]
 *           [--mock-answers answers.json]
 *   agentts run - [--input-file FILE | --input JSON] [--wait] [...]
 *           (BRA-112: "-" reads the workflow source from stdin and
 *           materializes it, content-addressed, to
 *           .agentts-scratch/inline/<sha256[0:16]>.ts under the cwd;
 *           the frozen copy is the durable record and nothing is
 *           ever deleted. Relative imports resolve against
 *           .agentts-scratch/inline/ — prefix ../../ to reach the
 *           repo tree, e.g. ../../workflows/library/judge-fix-loop from
 *           apps/agentts. Empty stdin is a loud error.)
 *   agentts result <runId> [--state-dir DIR]
 *   agentts check <workflow> [--state-dir DIR] [--json]
 *           (first-run gate + extraction + M2 checker, no run:
 *           exit 0 when the workflow would start, 1 with structured
 *           diagnostics when it would be refused)
 *   agentts check --layering [dirs...] [--json]
 *           (the layering boundary over a source tree: core + host
 *           never import Muse-specific things; default dirs
 *           src + plugins under the cwd)
 *   agentts deliver-gate <runId> <answer-json> [--state-dir DIR]
 *   agentts signal <runId> <name> <answer-json> [--state-dir DIR]
 *           (deliver a named signal to a run suspended at
 *           gate({signal:"<name>",...}): name + payload validated
 *           — exactly {"answer":"..."}, one of the declared
 *           options when set — wrong name / duplicate / bad
 *           payload refused named, nothing queued; then queue run)
 *   agentts state <runId> [--state-dir DIR]
 *           (show a run's published state document +
 *           editability + edit history as JSON; exit 2 while
 *           held/editable, 0 otherwise)
 *   agentts state edit <runId> '<patch-json>' [--by NAME]
 *           [--state-dir DIR]
 *           (state-edit at gate, next-slices slice 5: edit a
 *           HELD run's state before resume — patch value sets
 *           a key, null deletes it; diff journaled as
 *           state-edited before/after, run stays held
 *           (exit 2), resumed getRunState() and bound
 *           snapshot locals (bindRunState) observe the edit
 *           in place; non-held / malformed / secret-named /
 *           no-op / cross-namespace patches refused named,
 *           nothing journaled)
 *   agentts query <runId> [name] [--state-dir DIR]
 *           (read a run's state mid-flight as JSON: status,
 *           workflow, pendingSignal {name,question,options,
 *           trapId,delivered}; with a name, refused named when
 *           the run is not waiting for that exact signal)
 *   agentts subscribe <runId> [--after SEQ] [--timeout-ms N]
 *           [--poll-ms N] [--state-dir DIR]
 *           (streaming trap output, slice 15: tail a run's
 *           trap-progress events as JSONL — live while a
 *           stream:true exec/job trap runs, replayed from the
 *           journal after it settles, resumed with --after
 *           <last seq seen> across processes with no loss or
 *           duplication; ends with a subscribe-terminal event
 *           naming the run's status, exit 0. --timeout-ms
 *           bounds the wait: a subscribe-timeout event naming
 *           lastSeq, exit 2, resume with --after lastSeq.
 *           Unknown run / garbage flags refused named)
 *   agentts artifact list [--json] [--state-dir DIR]
 *   agentts artifact get <name> [--version N] [--state-dir DIR]
 *   agentts artifact put <name> <value-json> [--state-dir DIR]
 *           (typed outputs by name, slice 16: workflows
 *           putArtifact<T>/getArtifact<T> pass typed values by
 *           name through <state-dir>/artifacts/, validated
 *           against the producer type at put and the consumer
 *           type at get, versioned + hash-chained, surviving
 *           restarts; the CLI lists/reads them and can put
 *           untyped JSON a workflow get still type-checks.
 *           Missing/corrupt/pruned/garbage refused named)
 *   agentts store put <key> <value-json> [--tag T ...]
 *   agentts store get|delete <key> [--state-dir DIR]
 *   agentts store list [--prefix P] [--tag T] [--limit N] [--json]
 *   agentts store search <text...> [--tag T] [--prefix P] [--json]
 *           (cross-thread store, next-slices slice 6:
 *           queryable long-term memory across runs —
 *           workflows storePut/storeGet/storeDelete/
 *           storeList/storeSearch over
 *           <state-dir>/store/<namespace>.json, latest put
 *           wins with revision + provenance, text/tag/prefix
 *           search, namespace-scoped. Bad key / oversize /
 *           secret-named / corrupt refused named)
 *   agentts run <workflow> --max-tokens N --max-wall-ms N [...]
 *           (run-level cost budget: per-run token/time cap; a
 *           dispatch that would cross it is refused named and the
 *           run parks held with its usage — see agentts budget)
 *   agentts run <workflow> --concurrency-group G
 *           [--cancel-in-progress] [...]
 *           (concurrency groups, GitHub Actions semantics: runs
 *           sharing group G are one lane; with
 *           --cancel-in-progress the submit atomically cancels
 *           every older queued/running/held run in G — named on
 *           stdout, in the victim's cancelReason/supersededBy,
 *           and in its journal — while without it the new run
 *           queues behind them; --cancel-in-progress without a
 *           group, or a garbage group, refused named, nothing
 *           submitted or cancelled)
 *   agentts run <workflow> --idempotency-key K [...]
 *           (idempotent submit: the same key with the same
 *           request returns the existing run — named as an
 *           idempotent duplicate with its status — instead of
 *           enqueueing a second run, in any status; the same
 *           key with a different workflow/input/options, or a
 *           garbage key, refused named, nothing submitted; a
 *           fresh attempt needs a fresh key)
 *   agentts run <workflow> --search-attr key=value
 *           [--search-attr attempt:=2] [...]
 *           (search attributes, slice 19: typed key-values
 *           indexing the run — key=value is a string,
 *           key:=<json> a typed number/boolean/list;
 *           workflows upsertSearchAttributes({k:v}) / null
 *           deletes; a continue-as-new successor inherits
 *           them; garbage refused named, nothing submitted)
 *   agentts search [--attr key=value] [--attr attempt:=2]
 *           [--status queued|running|held|done|failed|cancelled]
 *           [--workflow PATH|BASENAME] [--min-cost N]
 *           [--max-cost N] [--older-than 1h] [--younger-than 30s]
 *           [--limit N] [--json] [--state-dir DIR]
 *           (visibility query: find runs by search attributes
 *           AND indexed fields — status, workflow, recorded
 *           token cost, age from enqueuedAt; predicates exact
 *           match, keyword lists match on containment; a run
 *           with no recorded cost is unknown-cost, excluded by
 *           any cost bound, never 0; namespace-scoped; no
 *           filters lists every run; garbage/conflicting
 *           flags refused named, nothing searched; no matches
 *           is an explicit empty result)
 *           (versioning + continue-as-new live in workflows:
 *           patched(changeId)/getVersion(id,min,max) take
 *           the new branch on a fresh run and the old
 *           branch replaying/forking pre-patch history,
 *           recorded as a journal version-marker;
 *           return continueAsNew({input}) ends the run and
 *           starts its successor with fresh bounded history
 *           on current code, carrying the run-state document
 *           (spec.runState replaces/clears it); status reports
 *           the old run continued-as-new pointing at the
 *           successor; query lists markers/attributes/the
 *           continuation link + carried state keys)
 *   agentts pool add <name> --limit N [--rate N --per 30s|15m|1h|1d]
 *           [--workflow PATH] [--state-dir DIR]
 *           (concurrency pools + rate limits: at most N active
 *           (running+held) runs in the pool, at most --rate
 *           first starts per --per window; --workflow binds
 *           the pool to a workflow type so its submits join
 *           automatically; excess runs queue FIFO named
 *           poolWait, a start past the rate cap is refused
 *           named and stays queued; agentts run --pool NAME
 *           joins explicitly)
 *   agentts pool list [--json] [--state-dir DIR]
 *   agentts pool remove|enable|disable <name> [--state-dir DIR]
 *   agentts webhook add <name> --run <workflow>
 *           [--event-type T] [--require field:type,...]
 *           [--input JSON | --input-file FILE]
 *           [--secret-env HOST_VAR] [--adapter NAME]
 *           [--owner SESSION] [--keep] [--state-dir DIR]
 *           (webhook event triggers: an external delivery —
 *           CLI deliver or worker-server POST /webhook/<name>
 *           — validates the payload (JSON object, event type,
 *           required typed fields, HMAC-SHA256 signature over
 *           the raw bytes keyed by the named host env var,
 *           value never stored) and starts the workflow
 *           exactly once per event id; duplicate delivery
 *           returns the existing run named, same id with a
 *           different payload conflicts named, bad payload
 *           refused named nothing started; default input is
 *           the payload, --input templates carry {{webhook}}
 *           {{eventId}} {{eventType}} {{payload.<path>}})
 *   agentts webhook list [--json] [--state-dir DIR]
 *   agentts webhook deliver <name> '<payload-json>'
 *           [--payload-file FILE] [--event-id ID]
 *           [--signature HEX] [--state-dir DIR]
 *   agentts webhook remove|enable|disable <name> [--state-dir DIR]
 *   agentts run <workflow> --deadline <ISO>|--deadline-in 30m
 *           [--warn-before 5m] [...]
 *   agentts deadline <runId> [--deadline <ISO>|--deadline-in 30m]
 *           [--warn-before 5m] [--clear] [--state-dir DIR]
 *   agentts forecast [<runId>] [--json] [--state-dir DIR]
 *   agentts forecast check [--json] [--state-dir DIR]
 *           (deadline-forecast alerts: ETA from profiler
 *           rates — median duration + trap rate of the
 *           workflow's completed runs, unknown named when
 *           there is no history; at-risk / forecast-miss /
 *           overdue alerts fire once per escalation pre-miss
 *           via journal + deadline-forecast event (automation
 *           rules can chain on it) + entry record; checks run
 *           before queue drives and on forecast check, exit 2
 *           while any live run is at risk)
 *   agentts budget <runId> [--max-tokens N] [--max-wall-ms N]
 *           [--state-dir DIR]
 *           (show a run's cost cap + journal-derived usage as
 *           JSON; with caps, set/raise them — a cost-parked run
 *           re-queues only when the pending trap now fits, else
 *           stays parked with the refreshed numbers, exit 2)
 *   agentts inbox [--json] [--state-dir DIR]
 *           (parked-decision inbox: every held run waiting on a
 *           decision — human gate, named signal, cost-budget park,
 *           token-budget hold, child gate — oldest first with age,
 *           question/options/detail and the exact resume verb;
 *           exit 2 while decisions are parked, 0 when empty)
 *   agentts inbox resume <runId> [answer-json]
 *           [--max-tokens N] [--max-wall-ms N] [--state-dir DIR]
 *           (resume one parked decision through its validated
 *           path: gate/signal answer {"answer":"..."} checked
 *           against the declared options, cost park needs a cap
 *           raise — still-over exits 2 still parked; then queue run)
 *   agentts inbox cancel <runId> [--reason R]
 *           [--launched-by SESSION | --owner SESSION] [--state-dir DIR]
 *           (cancel a parked run only; non-parked refused named)
 *   agentts fork <runId> --at-trap N [--as ID] [--state-dir DIR]
 *           (fork-from-trap: branch a run at trap ordinal N — the
 *           new run replays the source's recorded answers for
 *           traps before N from a seeded journal and dispatches
 *           fresh from trap N on; default id <runId>-fork-at-N;
 *           unknown run / out-of-range N / duplicate id / unsettled
 *           history refused named, nothing enqueued; then queue run)
 *   agentts replay <runId> [--workflow PATH] [--adapter NAME]
 *           [--as ID] [--state-dir DIR]
 *           (replay/eval: re-execute a settled recorded run from
 *           trap 0 with fresh dispatches and the same input —
 *           --workflow re-freezes new prompt/code, --adapter is
 *           the new model, omitted both replay the recorded frozen
 *           code through the source adapter; default id
 *           <runId>-replay; unknown/unsettled source, duplicate id,
 *           missing workflow, input the new workflow refuses, and
 *           unknown adapter refused named, nothing enqueued; then
 *           queue run, with --mock-answers / --workers-config /
 *           --gates as the drive-time model under eval)
 *   agentts replay diff <runId> <replayId> [--state-dir DIR]
 *           (score a replay against its recorded source as JSON:
 *           per-trap same/type-changed/arg-changed/answer-changed/
 *           missing/extra named with hashes, first divergence,
 *           trap score, status + output verdict; exit 0 identical,
 *           2 differs, 1 refusal — a replay whose provenance does
 *           not name the source is refused, never scored)
 *   agentts from-chat '<instruction-json>' [--as ID]
 *           [--instruction-file FILE] [--state-dir DIR]
 *           (workflow-from-chat: a structured chat instruction
 *           {"title","steps":[{exec|decide|gate|sleep}...]} compiles
 *           deterministically — no LLM — to a content-addressed
 *           workflow under <state-dir>/chat-workflows/<hash>.ts +
 *           manifest and queues a run; the first run of a hash is
 *           gated: it suspends at the chat-approve signal gate
 *           before any step until `agentts signal <runId>
 *           chat-approve '{"answer":"approve"}'` (reject fails it
 *           named, nothing executed); after approval the same
 *           instruction runs ungated; invalid instructions,
 *           duplicate ids, and tampered content-addressed records
 *           refused named, nothing enqueued; then queue run)
 *   agentts automation add <name> --on <event> --run <workflow>
 *           [--input JSON | --input-file FILE]
 *           [--match-run-id ID] [--match-workflow PATH]
 *           [--adapter NAME] [--keep] [--state-dir DIR]
 *           (event-bus automations, slice 11: a lifecycle event
 *           starts the rule's workflow synchronously in the
 *           process that emits it — no polling. Events:
 *           run-submitted, workflow-completed (alias done),
 *           workflow-failed, gate-held, gate-answered,
 *           cost-budget-parked, timer-fired, run-cancelled, deadline-forecast.
 *           Input strings may carry {{runId}} {{event}}
 *           {{workflow}} {{status}}. Triggered runs get a
 *           deterministic runId (duplicate event delivery starts
 *           nothing twice), inherit owner + adapter, and are
 *           driven in the same queue-run pass; chains depth-cap
 *           at 8. Rules persist in <state-dir>/automations.json
 *           and fire cross-process; a rule never retro-fires for
 *           an event that already happened)
 *   agentts automation list [--json] [--state-dir DIR]
 *   agentts automation remove|enable|disable <name> [--state-dir DIR]
 *   agentts asset add <name> --watch <data-file> --run <workflow>
 *           [--every 30s|15m|1h|1d] [--input JSON | --input-file FILE]
 *           [--adapter NAME] [--owner SESSION] [--keep]
 *           [--state-dir DIR]
 *           (asset-triggered runs + backfill, slice 12: the
 *           watched file's content hash is the trigger — a data
 *           change starts the workflow exactly once, detected
 *           cross-shift from the persisted baseline in
 *           <state-dir>/assets.json by `asset check` or by the
 *           check queue run performs before driving, so the
 *           triggered run drives in the same pass. --every cuts
 *           time into epoch-aligned partition intervals;
 *           intervals that complete unchecked are missed and
 *           the next check backfills them one run per interval,
 *           named. Input strings may carry {{asset}}
 *           {{watchPath}} {{hash}} {{previousHash}} {{kind}}
 *           {{intervalStart}} {{intervalEnd}})
 *   agentts asset list [--json] [--state-dir DIR]
 *   agentts asset check [<name>] [--json] [--state-dir DIR]
 *           (hash every enabled asset: change starts its run
 *           once, missed intervals backfill named, unchanged
 *           starts nothing; failures named, baseline/coverage
 *           not advanced past them, exit 1; then queue run)
 *   agentts asset backfill <name> --from ISO --to ISO
 *           [--json] [--state-dir DIR]
 *           (materialize every partition interval in [from,to),
 *           one deterministic run per interval; already-
 *           materialized intervals skipped named, re-running
 *           starts nothing twice; unaligned/over-cap ranges
 *           refused named before anything starts)
 *   agentts asset remove|enable|disable <name> [--state-dir DIR]
  agentts schedule add <name> --run <workflow> (--at <ISO>|--in 30s|15m|1h|1d|--every 30s|15m|1h|1d) [--input JSON|--input-file FILE] [--adapter NAME] [--owner SESSION] [--keep] [--state-dir DIR] (durable timers + schedules: persisted deadline starts the workflow exactly once on the first check at/after it — schedule check or the check queue run does before driving — after kills/downtime, no daemon; one-shot completes, --every epoch-aligned slots missed-fire oldest-first named; input {{schedule}}/{{kind}}/{{scheduledFor}}/{{firedAt}}/{{seq}}/{{missed}} substituted; refusals named, nothing written)
  agentts schedule list [--json] [--state-dir DIR]
  agentts schedule check [<name>] [--json] [--state-dir DIR] (due slots fire once, missed named, not-due starts nothing; failures named exit 1; then queue run)
  agentts schedule remove|enable|disable <name> [--state-dir DIR]
 *   agentts schedule add <name> --run <workflow>
 *           (--at <ISO> | --in 30s|15m|1h|1d | --every 30s|15m|1h|1d)
 *           [--input JSON | --input-file FILE]
 *           [--adapter NAME] [--owner SESSION] [--keep]
 *           [--state-dir DIR]
 *           (durable timers + schedules, slice 14: the deadline
 *           persists in <state-dir>/schedules.json and starts
 *           the workflow exactly once on the first check
 *           at/after it — `schedule check` or the check queue
 *           run performs before driving, so the triggered run
 *           drives in the same pass — however long no process
 *           was running; no polling daemon. --at/--in is a
 *           one-shot timer (complete after firing, never
 *           again); --every fires on epoch-aligned slots and
 *           missed slots fire oldest-first, named missed.
 *           Input strings may carry {{schedule}} {{kind}}
 *           {{scheduledFor}} {{firedAt}} {{seq}} {{missed}}.
 *           In-workflow sleep/cron timers are durable the same
 *           way: a driver killed mid-sleep wakes on restart
 *           from the recorded deadline, timer-fired once)
 *   agentts schedule list [--json] [--state-dir DIR]
 *   agentts schedule check [<name>] [--json] [--state-dir DIR]
 *           (fire every due slot once, missed slots named,
 *           not-due starts nothing; failures named, nextFireAt
 *           not advanced past them, exit 1; then queue run)
 *   agentts schedule remove|enable|disable <name> [--state-dir DIR]
  (child workflows: run({workflow,input,parentClosePolicy:"terminate"|"request-cancel"|"abandon"}) in a workflow starts a detached child as its own queued run returning a ChildHandle; at parent close terminate hard-cancels it named, request-cancel delivers a catchable CancellationError at its next drive for cleanup, abandon leaves it independent; query <runId> lists children + policy + parent-close action)
  agentts deliver-result <runId> [--state-dir DIR]
           (record a terminal run's delivery in the outbox — the
           tick agent's delivery path; exit 1 when the run is not
           terminal yet)
  agentts deliveries [--state-dir DIR] [--json]
           (list the delivery outbox)
  agentts escalate '<json>' [--state-dir DIR]
           (write an escalation record: {"kind":"gate-held"|
           "stuck-running"|"other","runId"?,"reason","detail"?})
  agentts watchdog [--state-dir DIR] [--stale-minutes N] [--json]
           (tick-agent health check: exit 0 healthy / nothing
           pending, 2 tick agent dead AND pending work — restart
           it, 1 error)
 *   agentts status <runId> [--state-dir DIR] (plain-words summary: what ran, what failed, why, next step)
 *           (plain-words summary from the run's records: what
 *           ran, what failed, why, next step; missing/corrupt/
 *           partial records named, never crashed on)
 *   agentts timeline <runId> [--state-dir DIR]
 *           (slice 21: the run timeline UI demoted to this
 *           plain-words CLI verb only — each step in recorded
 *           order with its duration, every retry/failure named,
 *           earlier attempts labelled history; same records,
 *           namespace scoping, and exit codes as status;
 *           `profile` stays the detailed profiler view)
 *   agentts queue list [--state-dir DIR]
 *   agentts queue run [--state-dir DIR]
 *   agentts queue repair [--force] [--state-dir DIR]
  agentts queue keep <runId> [--unkeep] [--state-dir DIR]  (human-mark: kept runs are never GC-collected; --unkeep clears)
 *           (repair stranded "running" entries without driving;
 *            --force breaks a held lock — human-only, never the
 *            tick agent)
 *   agentts sync-task <taskId> <runId> [--state-dir DIR]
 *           [--backend linear|local]
 *   agentts admit [--state-dir DIR] [--backend linear|local]
 *           [--wip N] [--map FILE] [--workflow PATH] [--dry-run]
 *   agentts cost-model [--state-dir DIR]
 *   agentts profile <runId> [--state-dir DIR] [--format text|html]
 *           [--journal FILE] [--out FILE]
 *   agentts worker serve [--port N] [--state-dir DIR]
 *           [--lease-ms N] [--max-attempts N]
 *           [--affinity-hold-ms N] [--affinity-ttl-ms N]
 *           [--max-pool-size N] [--max-cpu-slots N]
 *           [--max-decisions-per-sec N] [--max-tokens-per-hour N]
 *           [--dispatch-aging-ms N]
 *   agentts worker status [--namespace NAME] [--server URL]
 *   agentts worker cancel <jobId> [--reason R] [--namespace NAME] [--server URL]
 *   agentts worker get-job --worker-id W [--namespace NAME] [--server URL]
 *   agentts worker complete-job --job-id J --worker-id W
 *           (--result JSON | --result-file F | --error MSG)
 *           [--files-dir D] [--server URL]
 *   agentts version
 *   agentts snapshot convert --state-dir DIR --run-id ID
 *           --dquickts TREE --new-sig-snap SNAP [--durablets-c PATH]
 *           (BRA-134: convert a suspended run's snapshot from one
 *           dquickts engine build to another by strip-and-recompile,
 *           then rewrite the state dir under the new engine version +
 *           format identity so the run resumes under the new engine
 *           with the same result. --dquickts is the target engine
 *           tree (its VENDORED_FROM pin + quickjs-opcode.h +
 *           libquickjs.a); --new-sig-snap is a snapshot written by the
 *           new engine (its build signature + class table); the new
 *           engine version and format identity are computed from the
 *           target tree + durablets.c, never taken on faith.
 *           --durablets-c overrides the durablets.c the version and
 *           identity are computed from, for an upgrade that also
 *           changes it. A snapshot already at the target version is
 *           reported as already-converted, not rewritten. A converter
 *           refusal exits 2 with CONVERT REFUSED: on stderr and no
 *           output written and no state touched.)
 *
 * Exit codes: 0 done, 2 held at a gate (run again after delivering
 * an answer) or converter refusal (snapshot convert), 1 error / refusal. State defaults to ./.agentts-state
 * (or $AGENTTS_STATE_DIR). The journal under stateDir/journals is the
 * source of truth; blobs under stateDir/blobs let a later process
 * resume a held gate.
 *
 * --workers-config / --mock-answers (BRA-56 fix): the proper fix for
 * registering workers for new job specs without a per-workflow
 * plugin. --workers-config is JSON { spec: workerScriptPath } and
 * registers each spec on the direct adapter (paths resolve against
 * the cwd); the muse worker loop reads the same file format.
 * --mock-answers is JSON { spec: cannedValue } and answers those
 * specs on the mock adapter. Both fail loudly on a missing file or
 * bad JSON, never silently.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { Host, HostRefusalError, AutomationRefusal, AssetRefusal, NamespaceRefusal, PoolRefusal, ScheduleRefusal, WebhookRefusal, DeadlineRefusal, StateEditRefusal, WorkflowRefRefusal, defaultAdapterName, durabilityDetail, flushNotifications, loadWorkersConfig, validateConcurrencyGroup, validateDurabilityMode, validateIdempotencyKey, type Asset, type AssetOutcome, type DurabilityMode, type Schedule, type ScheduleOutcome, type AutomationRule, type Pool, type Forecast, type RepairReport, type Webhook } from "./host";
import { MockAdapter } from "../plugins/mock/src/mock-adapter";
import { DirectAdapter } from "../plugins/direct/src/direct-adapter";
import {
  LinearTaskBackend,
  LocalTaskBackend,
  runStatusFromJournal,
  syncRunToTask,
} from "./task-backend";
import { compilerVersion, CHECKER_VERSION, GateError } from "./gate";
import {
  ConvertRefusalError,
  convertStateDir,
  makeConvertWorkDir,
} from "./snapshot-convert";
import { checkWorkflowFile, checkLayeringFiles, CheckerError, type CheckerDiagnostic } from "./checker";
import { ExtractionError } from "./extract";
import { decideLocal } from "./decision-model";
import {
  RUN_STATUSES,
  SearchAttributeRefusal,
  VisibilityQueryRefusal,
  parseAgeBoundFlag,
  parseCostBoundFlag,
  parseSearchAttributeFlag,
  validateSearchAttributes,
  validateVisibilityQuery,
  type SearchAttributes,
  type SearchPredicate,
  type VisibilityQuery,
} from "./run-lifecycle";
import { loadActualsFile } from "./cost-model";
import { admitTasks, type InFlightLink } from "./admittance";
import { workerServerUrl } from "./worker-protocol";
import { httpAsync } from "./worker-http";
import { serverConfigFromArgs, WorkerServer } from "./agentts-worker";
import { checkWatchdog, DEFAULT_WATCHDOG_STALE_MINUTES } from "./watchdog";
import { namespaceExists, readNamespaces, requireNamespaceAuth, validateNamespaceName } from "./namespaces";
import { addProvider, addTool, clearPinRegistry, listStoredContexts, readPinRegistry, readProviders, readStoredContext, readTools, removeProvider, removeTool, setPinRegistry, addRetriever, readRetrievers, removeRetriever, readMemories, listCheckpoints, addRole, readRoles, removeRole } from "./agent-traps";
import { parsePoolWindow, validatePoolName } from "./pools";
import { parseWebhookRequire } from "./webhooks";
import { parseDeadlineDuration, validateRunDeadline, type RunDeadline } from "./deadlines";
import { summarizeRun, type RunSummaryInput } from "./run-summary";
import { renderRunTimeline } from "./run-timeline";
import {
  loadJournalTree,
  loadJournalTreeFromFile,
  profileTree,
  renderTreeHtml,
  renderTreeText,
} from "./profiler";

function usage(): never {
  console.error(`usage:
  agentts run <workflow> [--run-id ID] [--input-file FILE | --input JSON] [--wait] [--adapter mock|direct] [--clock virtual|real] [--state-dir DIR] [--task TASK] [--gates auto|hold] [--workers-config workers.json] [--mock-answers answers.json] [--launched-by SESSION] [--owner SESSION] [--keep]
  agentts run - [--input-file FILE | --input JSON] [--wait] [...] (BRA-112: "-" reads the workflow source from stdin; materialized content-addressed to .agentts-scratch/inline/<hash>.ts under the cwd; relative imports resolve against .agentts-scratch/inline/)
  (--adapter default: direct on the production state dir ~/workspace/agentts-state, mock elsewhere)
  (--launched-by default: $AGENTTS_LAUNCHED_BY; --owner default: $AGENTTS_OWNER. BRA-211: launchedBy is provenance — the session that submitted the run; owner is the session that executes and drives it. Only a job-looping session (a lead) can be an owner; the engine records the owner as given and does not validate lead-ness. The Director launches with owner set to the lead and never owns. Either field absent = legacy, nothing recorded. The owner OR the launcher may cancel the run; 'agentts runs --owner' lists the runs a lead drives, '--launched-by' the runs a session submitted. BRA-178: --keep marks the run kept past GC — a kept run is never collected, at any age; default false.)
  agentts runs [--owner SESSION] [--launched-by SESSION] [--limit N] [--json]
  agentts cancel <runId> [--reason R] [--launched-by SESSION | --owner SESSION] [--server URL]
  (--gates default auto: the mock adapter answers gates "yes" at once and logs GATE AUTO-ANSWERED; a real human checkpoint needs --gates hold on BOTH run/submit and queue run — run and queue run build separate Hosts (BRA-119). The direct and muse adapters always hold.)
  agentts result <runId> [--state-dir DIR]
  agentts check <workflow> [--state-dir DIR] [--json]
  agentts check --layering [dirs...] [--json]
  agentts deliver-gate <runId> <answer-json> [--state-dir DIR]
  agentts signal <runId> <name> <answer-json> [--state-dir DIR] (named signal gate: validated name + {"answer":"..."} payload, wrong name/duplicate refused named; then queue run)
  agentts query <runId> [name] [--state-dir DIR] (run state as JSON incl. pendingSignal; a named query is refused named when not waiting for that signal)
  agentts subscribe <runId> [--after SEQ] [--timeout-ms N] [--poll-ms N] [--state-dir DIR] (streaming trap output: tail trap-progress events as JSONL live/replay, --after SEQ resumes with no loss/duplication, subscribe-terminal at settle exit 0, --timeout-ms exit 2 with lastSeq to resume from)
  agentts artifact list [--json] [--state-dir DIR] (typed outputs by name: every artifact's latest version/hash/producer type; corrupt files named)
  agentts artifact get <name> [--version N] [--state-dir DIR] (read one artifact + provenance as JSON; missing/corrupt/pruned refused named)
  agentts artifact put <name> <value-json> [--state-dir DIR] (put untyped JSON by name; a workflow getArtifact<T> still enforces T)
  agentts store put <key> <value-json> [--tag T ...] [--state-dir DIR] (cross-thread store, next-slices slice 6: queryable long-term memory across runs — workflows storePut/storeGet/storeDelete/storeList/storeSearch, namespace-scoped, latest put wins with revision + provenance; bad key/oversize/secret-named/corrupt refused named, nothing written)
  agentts store get <key> [--state-dir DIR] (one entry + provenance as JSON; missing — incl. another namespace's key — refused named)
  agentts store delete <key> [--state-dir DIR] (delete one entry; missing refused named)
  agentts store list [--prefix P] [--tag T] [--limit N] [--json] [--state-dir DIR]
  agentts store search <text...> [--tag T] [--prefix P] [--limit N] [--json] [--state-dir DIR] (all text terms must match key/tags/value, case-insensitive)
  (saga compensation hooks: saga(name, (s) => { s.step({name, do, compensate}); s.onCompensate(name, fn); ... }) in a workflow — any throw rolls back every registered compensation in reverse order, then rethrows the original; a failing compensation never stops the rest and surfaces as SagaError; query <runId> lists saga transitions)
  agentts env add <name> [--protected] [--secret INJECTED=HOST_VAR ...] [--state-dir DIR] (secrets + environments, slice 18: define a target; secrets map injected name -> host env var NAME, values never accepted/stored; exec({environment:"<name>",secrets:["INJECTED"]}) injects env-only into the exec child, masked in journal/result; a protected target holds at a host gate on first use per run until deliver-gate/inbox answers yes/no)
  agentts env list [--json] [--state-dir DIR] (defined environments: protected flag + secret references, never values)
  agentts env remove <name> [--state-dir DIR] (remove a target; unknown refused named)
  agentts namespace add <name> [--description TEXT] [--token-env VAR | --token TOKEN] [--state-dir DIR] (namespaces, slice 20: per-project isolation over one state dir — create a project boundary; "default" always exists and holds pre-slice-20 work. --token-env/--token registers it WITH an auth token: only a salted hash is stored, never the plaintext; --token-env is preferred, --token is visible in ps/shell history)
  agentts namespace set-token <name> (--token-env VAR | --token TOKEN) [--state-dir DIR] (set/rotate a namespace token; rotating requires the current token via --namespace-token/$AGENTTS_NAMESPACE_TOKEN; no clear-token verb — dropping auth is a registry hand-edit)
  agentts namespace list [--json] [--state-dir DIR] (tokenRequired named per namespace; hashes never shown)
  agentts namespace remove <name> [--state-dir DIR] (refused named while the namespace still holds runs/rules/schedules/assets/environments/artifacts; a token namespace also requires its token)
  agentts tool add <name> --cmd CMD [--arg A ...] [--namespace NAME] [--state-dir DIR] (tool-call trap, PM 2026-12-23b slice 1: register what a tool IS in this namespace — workflows toolCall({tool, input, retry?, cache?, timeoutMs?}) run it host-side with input JSON on stdin, stdout JSON is the output, attempts/cache-hit journaled; tool list/remove manage the registry, corrupt registry fails closed)
  agentts tool list [--json] [--namespace NAME] [--state-dir DIR]
  agentts tool remove <name> [--namespace NAME] [--state-dir DIR]
  agentts pin set --prompt name@version [--prompt-hash HEX] --model name@version [--namespace NAME] [--state-dir DIR] (version pinning, PM 2026-12-23b slice 4: operator pin registry per namespace — workflow pinVersions() traps refuse named VersionDriftRefusal when the presented prompt/model differs from the registry or an earlier pin in the run, incl. drift while held)
  agentts pin list [--json] [--namespace NAME] [--state-dir DIR]
  agentts pin clear [--namespace NAME] [--state-dir DIR]
  agentts context get <originalHash> [--json] [--namespace NAME] [--state-dir DIR] (context compaction, PM 2026-12-23b slice 6: retrieve the exact original messages a compactContext trap stored content-addressed; context list names stored originals)
  agentts context list [--json] [--namespace NAME] [--state-dir DIR]
  agentts provider add <name> --cmd CMD [--arg A ...] [--namespace NAME] [--state-dir DIR] (model-call trap, PM 2026-12-23c slice 1: register what a model provider IS in this namespace — workflows modelCall({provider, model, prompt, system?, temperature?, maxTokens?, retry?, cache?, timeoutMs?}) run it host-side with {model, prompt, system?, temperature?, maxTokens?} JSON on stdin, stdout JSON {text, usage?{inputTokens, outputTokens}} is the result, attempts/usage/cache-hit journaled; provider list/remove manage the registry, corrupt registry fails closed)
  agentts provider list [--json] [--namespace NAME] [--state-dir DIR]
  agentts provider remove <name> [--namespace NAME] [--state-dir DIR]
  agentts retriever add <name> --cmd CMD [--arg A ...] [--namespace NAME] [--state-dir DIR] (retrieval trap, PM 2026-12-23d slice 1: register what a document retriever IS in this namespace — workflows retrieve({retriever, query, topK?, minScore?, cache?, timeoutMs?}) run it host-side with {query, topK, minScore?} JSON on stdin, stdout JSON {hits: [{id, score, text, title?, source?}]} is the result, hits journaled with source ids + scores, cache hits named; retriever list/remove manage the registry, corrupt registry fails closed)
  agentts retriever list [--json] [--namespace NAME] [--state-dir DIR]
  agentts retriever remove <name> [--namespace NAME] [--state-dir DIR]
  agentts memory list [--json] [--namespace NAME] [--state-dir DIR] (memory-recall trap, PM 2026-12-23d slice 2: list this namespace's remembered memories with provenance — memoryId/key/tags/source run; workflows memoryRecall({op:"remember", key?, text, tags?}) store and memoryRecall({op:"recall", query, topK?, minScore?}) recall prior runs' memories ranked by token overlap, provenance journaled, no cross-namespace leak)
  agentts memory list [--json] [--namespace NAME] [--state-dir DIR] (memory-recall trap, PM 2026-12-23d slice 2: list this namespace's remembered memories with provenance — memoryId/key/tags/source run; workflows memoryRecall({op:"remember", key?, text, tags?}) store and memoryRecall({op:"recall", query, topK?, minScore?}) recall prior runs' memories ranked by token overlap, provenance journaled, no cross-namespace leak)
  agentts budget-alert give <runId> --raise-usd N | --raise-tokens N [--by NAME] [--namespace NAME] [--state-dir DIR] (budget-alert trap, PM 2026-12-23d slice 3: raise the hard cap of a run parked at budgetAlert({name?, costUsd?, tokens?, warnUsd?, capUsd?, warnTokens?, capTokens?}) — warn thresholds journal budget-alert once, hard cap parks held budget-parked, raise validated against parked spend before anything queues, then queue run resumes it budget-raised)
  agentts budget-alert list <runId> [--json] [--namespace NAME] [--state-dir DIR] (alerts + parks + raises for a run, from its journal)
  agentts budget-alert list <runId> [--json] [--namespace NAME] [--state-dir DIR] (alerts + parks + raises for a run, from its journal)
  agentts checkpoint list [--json] [--namespace NAME] [--state-dir DIR] (checkpoint trap, PM 2026-12-23d slice 4: list this namespace's named state checkpoints with provenance — name/state hash/source run/forked-from; workflows checkpoint({op:"save", name, state}) store, checkpoint({op:"restore", name}) restore exact, checkpoint({op:"fork", name, as}) fork)
  agentts checkpoint list [--json] [--namespace NAME] [--state-dir DIR] (checkpoint trap, PM 2026-12-23d slice 4: list this namespace's named state checkpoints with provenance — name/state hash/source run/forked-from; workflows checkpoint({op:"save", name, state}) store, checkpoint({op:"restore", name}) restore exact, checkpoint({op:"fork", name, as}) fork)
  agentts role add <name> --cmd CMD [--arg A ...] [--namespace NAME] [--state-dir DIR] (delegation trap, PM 2026-12-23d slice 5: register what an agent role IS in this namespace — workflows delegate({role, task, context?, timeoutMs?}) run it host-side with {task, context?} JSON on stdin, stdout JSON {result} is the subtask result, begin/return journaled with hashes, timeout named DelegationTimeout; role list/remove manage the registry, corrupt registry fails closed)
  agentts role list [--json] [--namespace NAME] [--state-dir DIR]
  agentts role remove <name> [--namespace NAME] [--state-dir DIR]
  agentts role remove <name> [--namespace NAME] [--state-dir DIR]
  agentts observe list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (observation trap, PM 2026-12-23d slice 6: list a run's recorded metric/event observations from its journal — workflows observe({name, kind:"metric", value, unit?, attributes?}) / observe({name, kind:"event", message, attributes?}) record structured observations queryable here and in the timeline)
  agentts observe list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (observation trap, PM 2026-12-23d slice 6: list a run's recorded metric/event observations from its journal — workflows observe({name, kind:"metric", value, unit?, attributes?}) / observe({name, kind:"event", message, attributes?}) record structured observations queryable here and in the timeline)
  agentts retry list <runId> [--json] [--namespace NAME] [--state-dir DIR] (retry-policy trap, PM 2026-12-23d slice 7: list a run's journaled retry attempts + exhaustions — workflows retryPolicy({name?, attempt, maxAttempts, baseBackoffMs?, jitterMs?, maxTotalDelayMs?, outcome, error?}) declare bounded retry with backoff/jitter budget journaled per attempt, attempts bounded named max-attempts/delay-budget)
  agentts circuit list <runId> [--key KEY] [--json] [--namespace NAME] [--state-dir DIR] (circuit-breaker trap, PM 2026-12-23e slice 1: list a run's journaled circuit calls/transitions/refusals — workflows circuitBreaker({key?, failureThreshold, cooldownMs, outcome:"check"|"failed"|"succeeded", error?}) keep a durable per-key closed/open/half-open breaker, open refuses named CircuitOpen until cooldown, probe success closes)
  agentts fallback list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (fallback-chain trap, PM 2026-12-23e slice 2: list a run's journaled fallback attempts/wins/exhaustions — workflows fallbackChain({name?, chain, candidate, outcome:"failed"|"succeeded", error?}) attempt ordered named fallbacks durably, each failure journaled, first success wins, exhaustion named)
  agentts consensus list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (consensus-vote trap, PM 2026-12-23e slice 3: list a run's journaled consensus votes/decisions/parks — workflows consensusVote({name?, voters, quorum, voter, vote:"approve"|"reject", reason?}) cast N named voters against a quorum threshold, votes journaled, quorum passes, tie/no-quorum parks named)
  agentts reflection list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (reflection trap, PM 2026-12-23e slice 4: list a run's journaled reflection rounds/accepts/exhaustions — workflows reflection({name?, maxRounds, round, verdict:"accept"|"revise", critique?, score?}) run bounded self-critique rounds journaled, stop on accept/max-rounds named)
  agentts file-watch list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (file-watch trap, PM 2026-12-23e slice 5: list a run's journaled file-watch starts/changes/timeouts — workflows fileWatch({name?, path, timeoutMs, pollMs?, expectedHash?, baselineHash?}) wait for a named file change/hash within a bound, timeout named, no busy-spin)
  agentts dependency-wait list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (dependency-wait trap, PM 2026-12-23e slice 6: list a run's journaled dependency-wait starts/satisfied/failed/timeouts — workflows dependencyWait({name?, dependencies, timeoutMs, pollMs?}) wait on named run/artifact states, satisfied/failed/timeout named)
  agentts lineage list <runId> [--name NAME] [--node NODE] [--json] [--namespace NAME] [--state-dir DIR] (lineage trap, PM 2026-12-23e slice 7: list a run's journaled lineage provenance edges, or with --node query that node's ancestors/descendants — workflows lineage({name?, inputs, output, query?}) record input->output provenance edges queryable, cycle refused named)
  agentts lease list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (lease trap, PM 2026-12-23f slice 1: list a run's journaled lease acquires/renews/releases — workflows lease({name?, holder, action, ttlMs?}) durable named lease with expiry, holder conflict refused named, expired lease reclaimable)
  agentts barrier list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (barrier trap, PM 2026-12-23f slice 2: list a run's journaled barrier arrivals/releases/timeouts — workflows barrier({name?, parties, party, quorum?, timeoutMs?}) named parties arrive durably, release only at quorum/all, timeout named, duplicate arrival idempotent)
  agentts priority-queue list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (priority-queue trap, PM 2026-12-23f slice 3: list a run's journaled queue enqueues/dequeues/acks/nacks — workflows priorityQueue({name?, op, item?, priority?, payload?, deliveryId?, maxDeliveries?}) durable enqueue with priority, dequeue highest-first FIFO within priority, ack/nack redelivery bounded)
  agentts sampling list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (sampling trap, PM 2026-12-23f slice 4: list a run's journaled deterministic samples — workflows sampling({name?, seed, items, count}) deterministic seeded sampling journaled, same seed+items same sample across replay)
  agentts diff list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (diff trap, PM 2026-12-23f slice 5: list a run's journaled structured diffs — workflows diff({name?, before, after, maxChanges?}) structured diff of two JSON values journaled, oversized refused named)
  agentts assertion list|override|fail <runId> [--name NAME] [--by NAME] [--reason TEXT] [--json] [--namespace NAME] [--state-dir DIR] (assertion trap, PM 2026-12-23f slice 6: list a run's journaled assertions / override or fail a parked assertion — workflows assertion({name?, condition, message?, detail?}) invariant assertion journaled, failure parks named, override resumes, fail settles, pass continues)
  agentts routing list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (routing trap, PM 2026-12-23f slice 7: list a run's journaled routing decisions — workflows routing({name?, input, rules, defaultTarget?}) deterministic rule-based routing of named input to named target journaled, no-match named)
  agentts deduplication list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (deduplication trap, PM 2026-12-23g slice 1: list a run's journaled deduplication decisions — workflows deduplication({name?, item, window?}) durable named seen-set, first occurrence passes, duplicates suppressed named, bounded window evicts oldest)
  agentts batching list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (batching trap, PM 2026-12-23g slice 2: list a run's journaled batch adds/flushes — workflows batching({name?, op:"add"|"flush"|"status", item?, size?, maxAgeMs?}) durable named batch accumulate until size/time threshold, flush journaled exactly once, partial flush named)
  agentts aggregation list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (aggregation trap, PM 2026-12-23g slice 3: list a run's journaled aggregations — workflows aggregation({name?, items}) deterministic sum/count/min/max/avg over named numeric items journaled, empty/non-numeric refused named)
  agentts ranking list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (ranking trap, PM 2026-12-23g slice 4: list a run's journaled rankings — workflows ranking({name?, items, limit?, order?}) deterministic score ranking with stable tie-break journaled, oversized/bad scores refused named)
  agentts join list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (join trap, PM 2026-12-23g slice 5: list a run's journaled join arrivals/pairs/closes — workflows joinPairs({name?, side:"left"|"right"|"close"|"status", key?, item?}) durable named left/right arrivals, emit joined pairs on key match exactly once, unmatched named at close)
  agentts window-counter list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (window-counter trap, PM 2026-12-23g slice 6: list a run's journaled window-counter hits/refusals — workflows windowCounter({name?, op?, limit, windowMs, mode?, amount?}) durable named sliding/fixed window counts with expiry, over-limit named)
  agentts semaphore list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (semaphore trap, PM 2026-12-23g slice 7: list a run's journaled semaphore acquires/releases — workflows semaphore({name?, holder, action:"acquire"|"release"|"status", permits?}) durable named permits acquire/release, over-acquire refused named, release by non-holder refused)
  agentts cache list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (cache trap, PM 2026-12-23h slice 1: list a run's journaled cache sets/hits/expiries — workflows cache({name?, key, op:"set"|"get"|"invalidate"|"status", value?, ttlMs?, version?}) durable named entries with TTL/version, stale/expired named, invalidate exact)
  agentts pagination list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (pagination trap, PM 2026-12-23h slice 2: list a run's journaled pagination opens/pages — workflows paginate({name?, op:"open"|"next"|"status", items?, pageSize?, cursor?}) durable named cursor over ordered items, page exactly once, cursor tamper/gap refused named)
  agentts debounce list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (debounce trap, PM 2026-12-23h slice 3: list a run's journaled debounce pushes/flushes — workflows debounce({name?, op:"push"|"flush"|"status", value?, quietMs?, maxWaitMs?, force?}) durable named burst coalescing with quiet/max-wait bounds, flush journaled exactly once)
  agentts fencing list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (fencing trap, PM 2026-12-23h slice 4: list a run's journaled fencing acquires/writes — workflows fencing({name?, holder, op:"acquire"|"write"|"release"|"status", token?, value?}) monotonic fencing tokens for named resource, stale holder writes refused named)
  agentts outbox list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (outbox trap, PM 2026-12-23h slice 5: list a run's journaled outbox publishes/acks — workflows outbox({name?, op:"publish"|"ack"|"pending"|"status", id?, payload?}) durable named outbox publish/ack, unacked redelivered, acked never republished)
  agentts feature-flag list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (feature-flag trap, PM 2026-12-23h slice 6: list a run's journaled feature-flag defines/checks — workflows featureFlag({name?, op:"define"|"check"|"status", flag?, rolloutPercent?, subject?}) namespace-scoped flags, deterministic rollout bucketing, unknown flag refused named)
  agentts schema-migration list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (schema-migration trap, PM 2026-12-23h slice 7: list a run's journaled schema migrations — workflows schemaMigration({name?, op:"migrate"|"status", state?, fromVersion?, toVersion?, steps?}) versioned state migration chain, missing/backward step refused named, migrated state journaled)
  agentts quota list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (quota trap, PM 2026-12-23i slice 1: list a run's journaled quota records — workflows quota({name?, op, limit?, amount?}) durable named quota define/consume/refund, over-quota refused named)
  agentts snapshot-diff list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (snapshot-diff trap, PM 2026-12-23i slice 2: list a run's journaled snapshot-diff records — workflows snapshotDiff({name?, op, snapshot?, state?, against?}) durable named state snapshots, added/removed/changed diff exact, unknown snapshot refused named)
  agentts vector-clock list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (vector-clock trap, PM 2026-12-23i slice 3: list a run's journaled vector-clock records — workflows vectorClock({name?, op, node?, clock?, other?}) durable named causal clock tick/merge/compare, concurrent vs happens-before exact)
  agentts leader-election list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (leader-election trap, PM 2026-12-23i slice 4: list a run's journaled leader-election records — workflows leaderElection({name?, op, candidate?, term?, votes?, quorum?}) term/quorum election, stale term and split-brain refused named, leader heartbeat)
  agentts merkle-proof list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (merkle-proof trap, PM 2026-12-23i slice 5: list a run's journaled merkle-proof records — workflows merkleProof({name?, op, leaves?, leaf?, index?, proof?}) commit leaves to a root, inclusion proof prove/verify exact, tamper refused named)
  agentts blackboard list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (blackboard trap, PM 2026-12-23i slice 6: list a run's journaled blackboard records — workflows blackboard({name?, op, id?, topic?, payload?, by?, result?}) multi-agent named board post/claim/resolve exactly once, double-claim refused named)
  agentts drift-detection list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (drift-detection trap, PM 2026-12-23i slice 7: list a run's journaled drift-detection records — workflows driftDetection({name?, op, samples?, threshold?}) baseline distribution vs check samples, drift/stable named at threshold)
  agentts bloom-filter list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (bloom-filter trap, PM 2026-12-23j slice 1: list a run's journaled bloom-filter records — workflows bloomFilter({name?, op, item?}) durable named membership checks)
  agentts hyperloglog list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (hyperloglog trap, PM 2026-12-23j slice 2: list a run's journaled hyperloglog records — workflows hyperLogLog({name?, op, item?}) durable named cardinality estimation)
  agentts escrow list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (escrow trap, PM 2026-12-23j slice 3: list a run's journaled escrow records — workflows escrow({name?, op, amount?, by?, to?}) durable named escrow settlement)
  agentts auction list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (auction trap, PM 2026-12-23j slice 4: list a run's journaled auction records — workflows auction({name?, op, item?, reserve?, bidder?, amount?}) durable named auctions)
  agentts invite list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (invite trap, PM 2026-12-23j slice 5: list a run's journaled invite records — workflows invite({name?, op, code?, by?, maxUses?}) durable named invite redemption)
  agentts streak list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (streak trap, PM 2026-12-23j slice 6: list a run's journaled streak records — workflows streak({name?, op, outcome?, threshold?}) durable named failure streaks)
  agentts calibration list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (calibration trap, PM 2026-12-23j slice 7: list a run's journaled calibration records — workflows calibration({name?, op, probability?, outcome?}) durable named forecast calibration)
  agentts count-min-sketch list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (count-min-sketch trap, PM 2026-12-23k slice 1: list a run's journaled count-min-sketch records — workflows countMinSketch({name?, op, item?, count?}) durable named frequency sketch)
  agentts reservoir list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (reservoir trap, PM 2026-12-23k slice 2: list a run's journaled reservoir records — workflows reservoir({name?, op, item?, size?, seed?}) durable named reservoir sampling)
  agentts gossip list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (gossip trap, PM 2026-12-23k slice 3: list a run's journaled gossip records — workflows gossip({name?, op, peer?, version?, value?}) durable named peer state merge)
  agentts anti-entropy list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (anti-entropy trap, PM 2026-12-23k slice 4: list a run's journaled anti-entropy records — workflows antiEntropy({name?, op, key?, version?, peer?}) durable named digest compare and repair)
  agentts two-phase-commit list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (two-phase-commit trap, PM 2026-12-23k slice 5: list a run's journaled two-phase-commit records — workflows twoPhaseCommit({name?, op, participant?, vote?}) durable named two-phase commit decision)
  agentts log-replication list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (log-replication trap, PM 2026-12-23k slice 6: list a run's journaled log-replication records — workflows logReplication({name?, op, entry?, follower?, index?}) durable named log append and replication)
  agentts crdt-counter list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (crdt-counter trap, PM 2026-12-23k slice 7: list a run's journaled crdt-counter records — workflows crdtCounter({name?, op, replica?, amount?, counts?}) durable named per-replica counter merge)
  agentts bulkhead list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (bulkhead trap, PM 2026-12-23l slice 1: list a run's journaled bulkhead records — workflows bulkhead({name?, pool?, capacity?}) durable named isolation pools, pool-full refusal named, pools independent)
  agentts token-bucket list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (token-bucket trap, PM 2026-12-23l slice 2: list a run's journaled token-bucket records — workflows tokenBucket({name?, capacity?, rate?, tokens?, ticks?}) durable named refill/consume, over-consume refused named, time exact)
  agentts consistent-hash list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (consistent-hash trap, PM 2026-12-23l slice 3: list a run's journaled consistent-hash records — workflows consistentHash({name?, node?, key?, weight?}) durable named ring add/remove/lookup, remap minimal exact)
  agentts quorum-read list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (quorum-read trap, PM 2026-12-23l slice 4: list a run's journaled quorum-read records — workflows quorumRead({name?, replica?, version?, data?, quorum?, minVersion?}) durable named replica versions, quorum wins, stale quorum refused named)
  agentts shard-map list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (shard-map trap, PM 2026-12-23l slice 5: list a run's journaled shard-map records — workflows shardMap({name?, shard?, node?, nodes?}) durable named shard assignment/rebalance, move plan exact, unassigned refused named)
  agentts minhash list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (minhash trap, PM 2026-12-23l slice 6: list a run's journaled minhash records — workflows minHash({name?, item?, signature?}) durable named signature merge, similarity estimate bounded named)
  agentts t-digest list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (t-digest trap, PM 2026-12-23l slice 7: list a run's journaled t-digest records — workflows tDigest({name?, sample?, centroids?, permille?}) durable named quantile sketch add/merge/quantile, error bounded named)
  agentts ucb-bandit list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (ucb-bandit trap, PM 2026-12-23m slice 1: list a run's journaled ucb-bandit records — workflows ucbBandit({name?, op, arm?, rewardMilli?}) durable named arms pull/reward/choose, UCB1 score exact milli, unpulled arm first, unknown arm refused named)
  agentts beam-search list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (beam-search trap, PM 2026-12-23m slice 2: list a run's journaled beam-search records — workflows beamSearch({name?, op, state?, score?, width?}) durable named beam expand/prune, width bounded exact, duplicate state keeps best score)
  agentts union-find list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (union-find trap, PM 2026-12-23m slice 3: list a run's journaled union-find records — workflows unionFind({name?, op, element?, other?}) durable named disjoint sets union/find, union by rank and path compression exact, unknown element refused named)
  agentts inverted-index list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (inverted-index trap, PM 2026-12-23m slice 4: list a run's journaled inverted-index records — workflows invertedIndex({name?, op, doc?, terms?}) durable named postings add/search, AND-intersection exact, unknown term empty exact)
  agentts watermark list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (watermark trap, PM 2026-12-23m slice 5: list a run's journaled watermark records — workflows watermark({name?, op, eventTime?, lateness?}) durable named stream watermark observe/advance, monotonic exact, late event refused named)
  agentts mvcc list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (mvcc trap, PM 2026-12-23m slice 6: list a run's journaled mvcc records — workflows mvcc({name?, op, tx?, key?, data?}) durable named versions begin/write/read/commit, snapshot isolation exact, write-write conflict refused named)
  agentts or-set list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (or-set trap, PM 2026-12-23m slice 7: list a run's journaled or-set records — workflows orSet({name?, op, element?, replica?, entries?}) durable named observed-remove set add/remove/merge, concurrent add wins exact, remove of unseen refused named)
  agentts capability-attenuation list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (capability-attenuation trap, PM 2026-12-23n slice 1: list a run's journaled capability-attenuation records — workflows capabilityAttenuation({name?, op, cap?, parent?, rights?, expiry?, depth?, right?, now?}) durable named grant/attenuate/check/revoke, child rights a strict subset with expiry/depth bounds, widening or expired use refused named)
  agentts hash-chain-audit list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (hash-chain-audit trap, PM 2026-12-23n slice 2: list a run's journaled hash-chain-audit records — workflows hashChainAudit({name?, op, payload?, entries?}) durable named append/verify/status, each record binds previous hash plus payload hash, tamper/gap/fork refused named)
  agentts policy-decision list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (policy-decision trap, PM 2026-12-23n slice 3: list a run's journaled policy-decision records — workflows policyDecision({name?, op, rule?, effect?, action?, attr?, value?, obligations?, attrs?}) durable named rule add/evaluate/status, deny-overrides with obligations exact, unknown attribute/action refused named)
  agentts edf-scheduler list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (edf-scheduler trap, PM 2026-12-23n slice 4: list a run's journaled edf-scheduler records — workflows edfScheduler({name?, op, job?, deadline?, duration?, now?}) durable named submit/complete/next/status, earliest-deadline-first with admission feasibility exact, infeasible/duplicate refused named)
  agentts weighted-fair-queue list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (weighted-fair-queue trap, PM 2026-12-23n slice 5: list a run's journaled weighted-fair-queue records — workflows weightedFairQueue({name?, op, queue?, weight?, item?, size?}) durable named enqueue/dequeue/status, virtual-finish ordering exact across weights, empty/unknown queue refused named)
  agentts a-star-planner list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (a-star-planner trap, PM 2026-12-23n slice 6: list a run's journaled a-star-planner records — workflows aStarPlanner({name?, op, edges?, heuristic?, start?, goal?}) durable named plan/status over bounded graph edges plus admissible heuristic values, optimal path/cost exact, unreachable/inadmissible refused named)
  agentts topological-plan list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (topological-plan trap, PM 2026-12-23n slice 7: list a run's journaled topological-plan records — workflows topologicalPlan({name?, op, from?, to?, node?}) durable named add-edge/plan/status, deterministic dependency order exact, cycle/self-edge/unknown refused named with cycle members)
  agentts knapsack list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (knapsack trap, PM 2026-12-23o slice 1: list a run's journaled knapsack records — workflows knapsack({name?, op, item?, weight?, value?, capacity?}) durable named add-item/select/status, exact 0/1 knapsack max-value subset under a hard capacity, duplicate/non-positive/over-bound refused named)
  agentts stable-matching list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (stable-matching trap, PM 2026-12-23o slice 2: list a run's journaled stable-matching records — workflows stableMatching({name?, op, agent?, receiver?, prefs?}) durable named propose/rank/match/status, Gale-Shapley agent-to-task assignment exact with no blocking pair, incomplete/duplicate preference lists refused named)
  agentts aho-corasick list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (aho-corasick trap, PM 2026-12-23o slice 3: list a run's journaled aho-corasick records — workflows ahoCorasick({name?, op, pattern?, text?}) durable named add-pattern/scan/status, multi-pattern guardrail scan reports every match with offsets exact including overlaps, duplicate/empty pattern refused named)
  agentts trie list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (trie trap, PM 2026-12-23o slice 4: list a run's journaled trie records — workflows trie({name?, op, term?, prefix?, limit?}) durable named insert/complete/status, prefix completion over tool/command vocabulary exact in lexicographic order with bounded limit, empty prefix/term refused named)
  agentts viterbi list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (viterbi trap, PM 2026-12-23o slice 5: list a run's journaled viterbi records — workflows viterbi({name?, op, states?, symbols?, observations?, startScores?, transitionScores?, emissionScores?}) durable named decode/status over bounded states/observations with milli log-scores, most-likely state path exact, unknown observation/ragged rows refused named)
  agentts pagerank list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (pagerank trap, PM 2026-12-23o slice 6: list a run's journaled pagerank records — workflows pageRank({name?, op, from?, to?, node?, dampingMilli?}) durable named add-edge/rank/status, damped iteration to exact milli ranks over a bounded graph, self-edge/unknown node refused named)
  agentts singleflight list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (singleflight trap, PM 2026-12-23o slice 7: list a run's journaled singleflight records — workflows singleflight({name?, op, call?, caller?, result?}) durable named begin/complete/status, concurrent identical calls coalesce to one leader with waiters named exact, duplicate leader/complete-without-begin refused named)
  agentts edit-distance list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (edit-distance trap, PM 2026-12-23p slice 1: list a run's journaled edit-distance records — workflows editDistance({name?, op, term?, query?, limit?}) durable named add-term/nearest/status, Levenshtein nearest vocabulary terms exact so a mistyped tool/command name is corrected not guessed, duplicate term/nearest-empty refused named)
  agentts interval-scheduling list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (interval-scheduling trap, PM 2026-12-23p slice 2: list a run's journaled interval-scheduling records — workflows intervalScheduling({name?, op, task?, start?, end?}) durable named add-interval/select/status, greedy-by-finish maximum set of non-overlapping tasks exact so the most work packs into a window, duplicate task/start-not-before-end refused named)
  agentts huffman list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (huffman trap, PM 2026-12-23p slice 3: list a run's journaled huffman records — workflows huffman({name?, op, symbol?, freq?}) durable named add-symbol/build/status, optimal prefix codes over a bounded symbol/frequency table exact with deterministic tie-break, duplicate symbol/build-under-two refused named)
  agentts kruskal list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (kruskal trap, PM 2026-12-23p slice 4: list a run's journaled kruskal records — workflows kruskal({name?, op, from?, to?, weight?, node?}) durable named add-edge/span/status, minimum spanning tree over a bounded weighted graph exact so every node connects at least total cost, self-edge/duplicate/disconnected refused named)
  agentts k-means list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (k-means trap, PM 2026-12-23p slice 5: list a run's journaled k-means records — workflows kMeans({name?, op, point?, x?, y?, k?, iterations?}) durable named add-point/cluster/status, deterministic Lloyd clustering over bounded milli-coordinate points exact so observations group reproducibly, duplicate point/k-over-count refused named)
  agentts naive-bayes list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (naive-bayes trap, PM 2026-12-23p slice 6: list a run's journaled naive-bayes records — workflows naiveBayes({name?, op, label?, features?}) durable named train/classify/status, Laplace-smoothed milli log-scores over labeled feature examples exact so intent classifies from labeled history, duplicate example/classify-untrained refused named)
  agentts kalman-filter list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (kalman-filter trap, PM 2026-12-23p slice 7: list a run's journaled kalman-filter records — workflows kalmanFilter({name?, op, estimate?, covariance?, measurement?, processNoise?, measurementNoise?}) durable named configure/update/status, scalar milli estimate/covariance tracking exact so a noisy metric is smoothed not chased, reconfigure/update-before-configure refused named)
  agentts dijkstra list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (dijkstra trap, PM 2026-12-23q slice 1: list a run's journaled dijkstra records — workflows dijkstra({name?, op, from?, to?, weight?, source?, target?}) durable named add-edge/route/status, shortest directed path over a bounded weighted graph exact so every hop routes at least total cost, self-edge/duplicate/unknown/unreachable refused named)
  agentts fenwick-tree list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (fenwick-tree trap, PM 2026-12-23q slice 2: list a run's journaled fenwick-tree records — workflows fenwickTree({name?, op, size?, index?, delta?}) durable named configure/add/prefix/status, bounded point updates and prefix sums exact so running counters stay queryable without rescanning history, reconfigure/add-before-configure/index-out-of-range refused named)
  agentts kmp list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (kmp trap, PM 2026-12-23q slice 3: list a run's journaled kmp records — workflows kmp({name?, op, pattern?, text?}) durable named configure/scan/status, Knuth-Morris-Pratt scan reports every pattern offset exact including overlaps so every occurrence is found in one pass, reconfigure/scan-before-configure/bad-charset refused named)
  agentts lcs list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (lcs trap, PM 2026-12-23q slice 4: list a run's journaled lcs records — workflows lcs({name?, op, first?, second?}) durable named configure/compute/status, longest common subsequence of two bounded strings exact with deterministic tie-break so two sequences diff by their shared spine, reconfigure/compute-before-configure/bad-charset refused named)
  agentts convex-hull list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (convex-hull trap, PM 2026-12-23q slice 5: list a run's journaled convex-hull records — workflows convexHull({name?, op, point?, x?, y?}) durable named add-point/hull/status, monotone-chain hull over bounded integer points exact so a point cloud is bounded by its extreme set, duplicate point/coordinates/hull-under-three refused named)
  agentts matrix-chain list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (matrix-chain trap, PM 2026-12-23q slice 6: list a run's journaled matrix-chain records — workflows matrixChain({name?, op, matrix?, rows?, cols?}) durable named add-matrix/optimize/status, optimal parenthesization cost over a bounded compatible chain exact so a transform chain runs at least total work, duplicate/incompatible/optimize-under-two refused named)
  agentts bipartite-matching list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (bipartite-matching trap, PM 2026-12-23q slice 7: list a run's journaled bipartite-matching records — workflows bipartiteMatching({name?, op, left?, right?}) durable named add-edge/match/status, maximum bipartite matching exact so workers assign to tasks one-to-one at maximum coverage, duplicate edge/match-over-empty refused named)
  agentts bellman-ford list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (bellman-ford trap, PM 2026-12-23r slice 1: list a run's journaled bellman-ford records — workflows bellmanFord({name?, op, from?, to?, weight?}) durable named add-edge/route/status, shortest directed path with negative edges exact so hops that pay back still route at least total cost, negative-cycle/self-edge/duplicate/unknown/unreachable refused named)
  agentts segment-tree list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (segment-tree trap, PM 2026-12-23r slice 2: list a run's journaled segment-tree records — workflows segmentTree({name?, op, size?, index?, value?, lo?, hi?}) durable named configure/update/range/status, bounded point updates and range sum/min/max exact so any window aggregate answers in log time instead of rescanning history, reconfigure/update-or-range-before-configure/out-of-bounds refused named)
  agentts rabin-karp list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (rabin-karp trap, PM 2026-12-23r slice 3: list a run's journaled rabin-karp records — workflows rabinKarp({name?, op, pattern?, text?}) durable named configure/scan/status, rolling-hash scan reports every pattern offset exact including overlaps with hash collisions verified not reported so every occurrence is found with a rolling window, reconfigure/scan-before-configure/bad-charset refused named)
  agentts suffix-array list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (suffix-array trap, PM 2026-12-23r slice 4: list a run's journaled suffix-array records — workflows suffixArray({name?, op, text?, pattern?}) durable named configure/search/status, suffix array and LCP exact for a bounded string with substring occurrence offsets exact so a corpus is indexed once and every substring hit is found, reconfigure/search-before-configure/bad-charset refused named)
  agentts tarjan-scc list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (tarjan-scc trap, PM 2026-12-23r slice 5: list a run's journaled tarjan-scc records — workflows tarjanScc({name?, op, from?, to?}) durable named add-edge/components/status, strongly connected components exact in deterministic order so mutually-reachable clusters in a dependency graph are found instead of guessed, self-edge/duplicate/components-over-empty refused named)
  agentts max-flow list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (max-flow trap, PM 2026-12-23r slice 6: list a run's journaled max-flow records — workflows maxFlow({name?, op, from?, to?, capacity?, source?, sink?}) durable named add-edge/flow/status, maximum source-sink flow exact deterministic (Edmonds-Karp) with min-cut capacity equal to flow so a pipeline saturates at its true bottleneck, self-edge/duplicate/unknown/same-source-sink refused named)
  agentts assignment list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (assignment trap, PM 2026-12-23r slice 7: list a run's journaled assignment records — workflows assignment({name?, op, worker?, task?, cost?}) durable named add-cost/assign/status, minimum-cost perfect assignment exact deterministic (bounded exact DP over subsets) so workers assign to tasks at least total cost instead of greedy, duplicate-cell/assign-over-empty/incomplete-matrix refused named)
  agentts floyd-warshall list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (floyd-warshall trap, PM 2026-12-23s slice 1: list a run's journaled floyd-warshall records — workflows floydWarshall({name?, op, from?, to?, weight?}) durable named add-edge/all-pairs/status, all-pairs shortest paths + next-hop exact deterministic so an agent plans multi-hop routing from any start instead of re-running single-source searches, negative cycle / self-edge / duplicate / unknown refused named)
  agentts welford list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (welford trap, PM 2026-12-23s slice 2: list a run's journaled welford records — workflows welford({name?, op, value?}) durable named observe/stats/status, online count/mean/variance exact deterministic so an agent tracks metric drift in O(1) memory instead of storing every sample, non-finite / stats-over-empty refused named)
  agentts linear-regression list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (linear-regression trap, PM 2026-12-23s slice 3: list a run's journaled linear-regression records — workflows linearRegression({name?, op, x?, y?}) durable named add-point/fit/predict/status, least-squares slope/intercept/R² exact deterministic so an agent forecasts trend/cost from observations instead of eyeballing, degenerate x-variance / predict-before-fit / duplicate point refused named)
  agentts decision-tree list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (decision-tree trap, PM 2026-12-23s slice 4: list a run's journaled decision-tree records — workflows decisionTree({name?, op, features?, label?}) durable named add-example/train/classify/status, ID3 entropy split exact deterministic bounded depth so an agent learns an interpretable routing/classification rule from labelled cases, inconsistent labels / classify-before-train / unknown feature value refused named)
  agentts min-cost-flow list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (min-cost-flow trap, PM 2026-12-23s slice 5: list a run's journaled min-cost-flow records — workflows minCostFlow({name?, op, from?, to?, capacity?, cost?, source?, sink?, amount?}) durable named add-edge/flow/status, minimum-cost flow of requested amount exact deterministic (successive shortest augmenting path) so an agent saturates a pipeline at least total cost, infeasible amount / self-edge / duplicate / unknown / same-source-sink refused named)
  agentts longest-increasing-subsequence list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (longest-increasing-subsequence trap, PM 2026-12-23s slice 6: list a run's journaled longest-increasing-subsequence records — workflows longestIncreasingSubsequence({name?, op, values?}) durable named configure/lis/status, LIS length + one exact deterministic subsequence (patience/tails with reconstruction) so an agent finds the longest improving run in a metric sequence, reconfigure / before-configure / empty refused named)
  agentts closest-pair list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (closest-pair trap, PM 2026-12-23s slice 7: list a run's journaled closest-pair records — workflows closestPair({name?, op, id?, x?, y?}) durable named add-point/closest/status, closest pair exact deterministic bounded points so an agent finds nearest duplicates/collisions in embedding/coordinate sets, duplicate point / closest-over-<2 refused named)
  agentts traveling-salesman list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (traveling-salesman trap, PM 2026-12-23t slice 1: list a run's journaled traveling-salesman records — workflows travelingSalesman({name?, op, cities?, distances?}) durable named configure/tour/status, exact optimal tour (bounded permutation search, lexicographic tie-break) so an agent routes visits at provably least total distance instead of greedy nearest-neighbour, reconfigure / tour-before-configure / asymmetric distances / duplicate city refused named)
  agentts k-nearest-neighbors list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (k-nearest-neighbors trap, PM 2026-12-23t slice 2: list a run's journaled k-nearest-neighbors records — workflows kNearestNeighbors({name?, op, id?, label?, x?, y?, k?}) durable named add-example/classify/status, exact k-NN vote with deterministic neighbour order so an agent classifies a case from labelled precedents instead of guessing, duplicate id / classify-over-empty / k-exceeds-examples refused named)
  agentts dbscan list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (dbscan trap, PM 2026-12-23t slice 3: list a run's journaled dbscan records — workflows dbscan({name?, op, id?, x?, y?, eps?, minPts?}) durable named add-point/cluster/status, density clustering exact deterministic bounded points so an agent finds dense groups and noise in coordinate/embedding sets instead of eyeballing, duplicate point / cluster-over-empty / bad eps/minPts refused named)
  agentts exponential-smoothing list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (exponential-smoothing trap, PM 2026-12-23t slice 4: list a run's journaled exponential-smoothing records — workflows exponentialSmoothing({name?, op, value?, alpha?, horizon?}) durable named observe/forecast/status, single exponential smoothing level+flat forecast exact deterministic so an agent forecasts a metric next values with recency weighting instead of a flat average, forecast-over-empty / bad alpha/horizon refused named)
  agentts markov-chain list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (markov-chain trap, PM 2026-12-23t slice 5: list a run's journaled markov-chain records — workflows markovChain({name?, op, from?, to?, count?, state?, steps?}) durable named add-transition/predict/status, n-step state distribution exact deterministic so an agent predicts where a stateful process lands instead of assuming it stays put, duplicate transition / unknown state / predict-over-empty refused named)
  agentts gradient-descent list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (gradient-descent trap, PM 2026-12-23t slice 6: list a run's journaled gradient-descent records — workflows gradientDescent({name?, op, a?, b?, c?, x0?, lr?, steps?}) durable named configure/minimize/status, bounded gradient descent on a convex quadratic exact deterministic so an agent tunes a parameter to its optimum instead of trial-and-error, unstable learning rate / non-convex / minimize-before-configure / reconfigure refused named)
  agentts graph-coloring list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (graph-coloring trap, PM 2026-12-23t slice 7: list a run's journaled graph-coloring records — workflows graphColoring({name?, op, from?, to?}) durable named add-edge/color/status, exact chromatic number + coloring (bounded backtracking) so an agent assigns conflict-free slots/channels with provably fewest resources, self-edge / duplicate edge / color-over-empty refused named)
  agentts perceptron list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (perceptron trap, PM 2026-12-23u slice 1: list a run's journaled perceptron records — workflows perceptron({name?, op, id?, label?, x?, y?, epochs?}) durable named add-example/train/classify/status, exact deterministic perceptron (bounded epochs, fixed order) so an agent learns a linear separator from labelled cases, inconsistent/non-separable within epoch bound / classify-before-train / duplicate id refused named)
  agentts logistic-regression list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (logistic-regression trap, PM 2026-12-23u slice 2: list a run's journaled logistic-regression records — workflows logisticRegression({name?, op, id?, label?, x?, y?, lr?, epochs?}) durable named add-example/train/predict/status, bounded deterministic gradient descent on log-loss so an agent gets calibrated probabilities instead of hard guesses, predict-before-train / duplicate id / bad learning-rate/epochs refused named)
  agentts principal-component list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (principal-component trap, PM 2026-12-23u slice 3: list a run's journaled principal-component records — workflows principalComponent({name?, op, id?, x?, y?}) durable named add-point/compute/status, exact covariance + power-iteration first component (deterministic sign convention) so an agent reduces embedding dimensions along max variance, compute-over-<2 / duplicate point / zero-variance refused named)
  agentts dynamic-time-warping list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (dynamic-time-warping trap, PM 2026-12-23u slice 4: list a run's journaled dynamic-time-warping records — workflows dynamicTimeWarping({name?, op, a?, b?}) durable named configure/distance/status, exact DTW distance + alignment cost so an agent compares time series with phase shifts instead of naive point-wise distance, reconfigure / distance-before-configure / empty series refused named)
  agentts monte-carlo list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (monte-carlo trap, PM 2026-12-23u slice 5: list a run's journaled monte-carlo records — workflows monteCarlo({name?, op, seed?, samples?}) durable named configure/estimate/status, seeded deterministic Monte Carlo estimate with exact reproducible value so an agent estimates intractable quantities reproducibly, reconfigure / estimate-before-configure / bad sample count refused named)
  agentts simulated-annealing list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (simulated-annealing trap, PM 2026-12-23u slice 6: list a run's journaled simulated-annealing records — workflows simulatedAnnealing({name?, op, seed?, start?, t0?, t1?, steps?}) durable named configure/optimize/status, seeded deterministic annealing on a bounded discrete objective so an agent escapes local optima reproducibly, reconfigure / optimize-before-configure / bad temperature schedule refused named)
  agentts prim-mst list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (prim-mst trap, PM 2026-12-23u slice 7: list a run's journaled prim-mst records — workflows primMst({name?, op, from?, to?, weight?}) durable named add-edge/tree/status, exact minimum spanning tree (Prim, deterministic tie-break) so an agent connects all nodes at least total cost, self-edge / duplicate edge / disconnected graph refused named)
  agentts random-forest list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (random-forest trap, PM 2026-12-23v slice 1: list a run's journaled random-forest records — workflows randomForest({name?, op, id?, label?, x?, y?, seed?, trees?}) durable named add-example/train/classify/status, seeded deterministic bootstrap ensemble of bounded decision stumps so an agent gets robust classification with vote share, classify-before-train / duplicate id / bad tree count refused named)
  agentts support-vector list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (support-vector trap, PM 2026-12-23v slice 2: list a run's journaled support-vector records — workflows supportVector({name?, op, id?, label?, x?, y?, epochs?}) durable named add-example/train/classify/status, bounded deterministic margin classifier (fixed-order subgradient, exact scaled weights) so an agent separates cases with maximum-margin robustness, classify-before-train / duplicate id / non-separable refused named)
  agentts adaboost list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (adaboost trap, PM 2026-12-23v slice 3: list a run's journaled adaboost records — workflows adaboost({name?, op, id?, label?, x?, y?, rounds?}) durable named add-example/train/classify/status, deterministic weighted-stump boosting with exact alphas/weights so an agent turns weak heuristics into a strong classifier, classify-before-train / duplicate id / perfect-or-random stump refused named)
  agentts hidden-markov list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (hidden-markov trap, PM 2026-12-23v slice 4: list a run's journaled hidden-markov records — workflows hiddenMarkov({name?, op, states?, symbols?, start?, trans?, emit?, sequence?}) durable named configure/decode/status, exact Viterbi decode over bounded states/observations so an agent infers the likeliest hidden regime sequence from noisy signals, reconfigure / decode-before-configure / unknown observation refused named)
  agentts q-learning list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (q-learning trap, PM 2026-12-23v slice 5: list a run's journaled q-learning records — workflows qLearning({name?, op, states?, actions?, alpha?, gamma?, state?, action?, reward?, nextState?}) durable named configure/update/policy/status, bounded deterministic tabular Q-learning with exact scaled Q values so an agent learns which action pays in each state, update-before-configure / unknown state-action / bad alpha-gamma refused named)
  agentts thompson-sampling list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (thompson-sampling trap, PM 2026-12-23v slice 6: list a run's journaled thompson-sampling records — workflows thompsonSampling({name?, op, arm?, outcome?, seed?}) durable named add-arm/record/sample/status, seeded deterministic Beta-posterior sampling so an agent balances explore/exploit with reproducible choices, sample-before-arms / duplicate arm / unknown arm refused named)
  agentts fourier-transform list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (fourier-transform trap, PM 2026-12-23v slice 7: list a run's journaled fourier-transform records — workflows fourierTransform({name?, op, series?}) durable named configure/transform/status, exact bounded DFT magnitude/phase (scaled integers) so an agent finds dominant periodicities in a metric series, reconfigure / transform-before-configure / empty series refused named)
  agentts genetic-algorithm list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (genetic-algorithm trap, PM 2026-12-23w slice 1: list a run's journaled genetic-algorithm records — workflows geneticAlgorithm({name?, op, seed?, population?, generations?, weights?}) durable named configure/evolve/status, seeded deterministic evolution (elite + top-half crossover/mutation, exact fitness) over a bounded weighted-bit objective so an agent searches a combinatorial config space reproducibly instead of random trial, reconfigure / evolve-before-configure / bad population-generations-weights refused named)
  agentts alpha-beta-search list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (alpha-beta-search trap, PM 2026-12-23w slice 2: list a run's journaled alpha-beta-search records — workflows alphaBetaSearch({name?, op, depth?, values?}) durable named configure/search/status, exact minimax with alpha-beta pruning over a bounded binary game tree (value, best first move, leaves visited) so an agent plans against an adversary without expanding pruned branches, reconfigure / search-before-configure / leaves-not-2^depth refused named)
  agentts autocorrelation list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (autocorrelation trap, PM 2026-12-23w slice 3: list a run's journaled autocorrelation records — workflows autocorrelation({name?, op, series?, maxLag?}) durable named configure/compute/status, exact normalized autocorrelation per lag (scaled integers) + dominant lag so an agent finds the true repeat period of a metric series, reconfigure / compute-before-configure / constant-series / bad max-lag refused named)
  agentts ridge-regression list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (ridge-regression trap, PM 2026-12-23w slice 4: list a run's journaled ridge-regression records — workflows ridgeRegression({name?, op, id?, x?, y?, lambda?}) durable named add-example/train/predict/status, closed-form L2-regularized linear fit (exact scaled slope/intercept) so an agent gets a stable predictor from few noisy points instead of an overfit line, predict-before-train / duplicate id / singular-or-bad-lambda refused named)
  agentts set-cover list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (set-cover trap, PM 2026-12-23w slice 5: list a run's journaled set-cover records — workflows setCover({name?, op, id?, elements?, universe?}) durable named add-set/cover/status, exact minimum set cover (bounded subsets, lex tie-break) so an agent picks the fewest tools/capabilities covering a requirement set, cover-over-empty / duplicate set / uncoverable refused named)
  agentts articulation-points list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (articulation-points trap, PM 2026-12-23w slice 6: list a run's journaled articulation-points records — workflows articulationPoints({name?, op, from?, to?}) durable named add-edge/compute/status, exact DFS lowlink articulation points so an agent finds single points of failure in a dependency graph before relying on it, self-edge / duplicate edge / compute-over-empty refused named)
  agentts roc-auc list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (roc-auc trap, PM 2026-12-23w slice 7: list a run's journaled roc-auc records — workflows rocAuc({name?, op, id?, label?, score?}) durable named add-example/compute/status, exact Mann-Whitney ROC AUC (ties half, scaled integer) so an agent judges classifier ranking quality instead of raw accuracy, compute-over-empty / single-class / duplicate id / bad label-score refused named)
  agentts cross-validation list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (cross-validation trap, PM 2026-12-23x slice 1: list a run's journaled cross-validation records — workflows crossValidation({name?, op, id?, value?, folds?}) durable named add-example/evaluate/status, exact deterministic k-fold mean squared error (scaled integer, fold = index mod k, train-mean predictor) so an agent estimates generalization honestly instead of trusting training fit, evaluate-over-empty / duplicate id / bad folds refused named)
  agentts confusion-matrix list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (confusion-matrix trap, PM 2026-12-23x slice 2: list a run's journaled confusion-matrix records — workflows confusionMatrix({name?, op, id?, actual?, predicted?}) durable named add-example/compute/status, exact TP/FP/TN/FN + precision/recall/F1 (scaled integers) so an agent sees which error class dominates instead of one accuracy number, compute-over-empty / duplicate id / bad label refused named)
  agentts boyer-moore-majority list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (boyer-moore-majority trap, PM 2026-12-23x slice 3: list a run's journaled boyer-moore-majority records — workflows boyerMooreMajority({name?, op, votes?}) durable named configure/compute/status, exact majority vote (candidate + verification count, strict > n/2) so an agent finds consensus among many sampled answers in O(1) memory, reconfigure / compute-before-configure / empty votes refused named)
  agentts max-subarray list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (max-subarray trap, PM 2026-12-23x slice 4: list a run's journaled max-subarray records — workflows maxSubarray({name?, op, series?}) durable named configure/compute/status, exact Kadane maximum subarray (sum + start/end indices, earliest tie-break) so an agent finds the best contiguous window in a metric series, reconfigure / compute-before-configure / empty series refused named)
  agentts manacher-palindrome list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (manacher-palindrome trap, PM 2026-12-23x slice 5: list a run's journaled manacher-palindrome records — workflows manacherPalindrome({name?, op, text?}) durable named configure/compute/status, exact longest palindromic substring (Manacher radii, earliest tie-break) so an agent finds mirrored structure in text/sequences in linear time, reconfigure / compute-before-configure / empty text refused named)
  agentts range-minimum-query list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (range-minimum-query trap, PM 2026-12-23x slice 6: list a run's journaled range-minimum-query records — workflows rangeMinimumQuery({name?, op, series?, lo?, hi?}) durable named configure/query/status, exact sparse-table RMQ (value + earliest index) so an agent answers many window-minimum queries over a metric series in O(1), reconfigure / query-before-configure / bad range refused named)
  agentts linear-programming list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (linear-programming trap, PM 2026-12-23x slice 7: list a run's journaled linear-programming records — workflows linearProgramming({name?, op, cx?, cy?, constraints?}) durable named configure/solve/status, exact bounded 2-variable LP optimum over constraint vertices (scaled integers, infeasible/unbounded refused named) so an agent allocates two scarce resources optimally instead of guessing, reconfigure / solve-before-configure / bad constraint refused named)
  agentts binary-heap list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (binary-heap trap, PM 2026-12-23y slice 1: list a run's journaled binary-heap records — workflows binaryHeap({name?, op, values?}) durable named configure/extract/status, exact min-heap extraction order (value + earliest-index tie-break, heap invariant journaled) so an agent drains a priority frontier deterministically instead of re-sorting, reconfigure / extract-before-configure / empty heap refused named)
  agentts skip-list list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (skip-list trap, PM 2026-12-23y slice 2: list a run's journaled skip-list records — workflows skipList({name?, op, keys?, key?}) durable named configure/search/status, exact deterministic-level skip-list search (found value or named absent, levels derived from key hash) so an agent gets ordered lookup with predictable structure instead of linear scans, reconfigure / search-before-configure / duplicate key refused named)
  agentts treap list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (treap trap, PM 2026-12-23y slice 3: list a run's journaled treap records — workflows treap({name?, op, keys?, key?}) durable named configure/search/status, exact deterministic-priority treap (BST order + heap priority, inorder exact) so an agent keeps an ordered set balanced without a database, reconfigure / search-before-configure / duplicate key refused named)
  agentts binary-lifting-lca list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (binary-lifting-lca trap, PM 2026-12-23y slice 4: list a run's journaled binary-lifting-lca records — workflows binaryLiftingLca({name?, op, parents?, a?, b?}) durable named configure/query/status, exact lowest-common-ancestor via binary lifting (depth + ancestor table) so an agent answers hierarchy/lineage questions in log time instead of walking parents, reconfigure / query-before-configure / unknown node refused named)
  agentts eulerian-path list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (eulerian-path trap, PM 2026-12-23y slice 5: list a run's journaled eulerian-path records — workflows eulerianPath({name?, op, edges?}) durable named configure/compute/status, exact Eulerian trail (Hierholzer, deterministic edge order, disconnected/odd-degree refused named) so an agent routes one pass over every edge instead of backtracking blindly, reconfigure / compute-before-configure / no-trail refused named)
  agentts bridges list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (bridges trap, PM 2026-12-23y slice 6: list a run's journaled bridges records — workflows bridges({name?, op, edges?}) durable named configure/compute/status, exact bridge edges via DFS lowlink (sorted edge list) so an agent finds single points of failure in a dependency graph before cutting them, reconfigure / compute-before-configure / self-loop refused named)
  agentts chinese-remainder list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (chinese-remainder trap, PM 2026-12-23y slice 7: list a run's journaled chinese-remainder records — workflows chineseRemainder({name?, op, residues?, moduli?}) durable named configure/solve/status, exact CRT solution (smallest non-negative x + combined modulus, non-coprime moduli refused named) so an agent reconciles periodic schedules/congruences instead of brute force, reconfigure / solve-before-configure / bad modulus refused named)
  agentts miller-rabin list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (miller-rabin trap, PM 2026-12-23z slice 1: list a run's journaled miller-rabin records — workflows millerRabin({name?, op, candidates?}) durable named configure/compute/status, exact deterministic primality verdicts for configured candidates (strong pseudoprimes 561/2047 caught composite, primes named) so an agent validates prime parameters instead of trusting probable-prime guesses, reconfigure / compute-before-configure / bad candidate refused named)
  agentts extended-euclid list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (extended-euclid trap, PM 2026-12-23z slice 2: list a run's journaled extended-euclid records — workflows extendedEuclid({name?, op, a?, b?}) durable named configure/solve/status, exact gcd + Bezout coefficients (a*x+b*y=gcd identity journaled) so an agent gets modular arithmetic foundations exact, reconfigure / solve-before-configure / zero input refused named)
  agentts modular-inverse list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (modular-inverse trap, PM 2026-12-23z slice 3: list a run's journaled modular-inverse records — workflows modularInverse({name?, op, a?, modulus?}) durable named configure/solve/status, exact inverse of a mod m when coprime (a*inv mod m = 1 journaled), non-coprime refused named, reconfigure / solve-before-configure refused named)
  agentts sieve list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (sieve trap, PM 2026-12-23z slice 4: list a run's journaled sieve records — workflows sieve({name?, op, limit?}) durable named configure/compute/status, exact prime list/count/sum up to configured limit (Sieve of Eratosthenes) so an agent enumerates primes deterministically, reconfigure / compute-before-configure / bad limit refused named)
  agentts z-algorithm list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (z-algorithm trap, PM 2026-12-23z slice 5: list a run's journaled z-algorithm records — workflows zAlgorithm({name?, op, text?}) durable named configure/compute/status, exact Z-array for configured text so an agent finds pattern occurrences in linear time, reconfigure / compute-before-configure / empty text refused named)
  agentts avl-tree list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (avl-tree trap, PM 2026-12-23z slice 6: list a run's journaled avl-tree records — workflows avlTree({name?, op, keys?, key?}) durable named configure/search/status, exact balanced BST from inserted keys (rotations, inorder + root/height journaled, search hit/miss exact) so an agent keeps ordered lookup balanced, reconfigure / search-before-configure / duplicate key refused named)
  agentts cuckoo-hashing list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (cuckoo-hashing trap, PM 2026-12-23z slice 7: list a run's journaled cuckoo-hashing records — workflows cuckooHashing({name?, op, keys?, size?, key?}) durable named configure/search/status, exact two-table cuckoo placement with bounded eviction chain (placement journaled, search hit/miss exact, cycle/overflow refused named) so an agent gets worst-case O(1) lookup, reconfigure / search-before-configure / duplicate key refused named)
  agentts shamir-secret-sharing list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (shamir-secret-sharing trap, PM 2026-12-24a slice 1: list a run's journaled shamir-secret-sharing records — workflows shamirSecretSharing({name?, op, secret?, threshold?, count?, coefficients?, shares?, values?}) durable named configure/recover/status, exact threshold recovery over a prime field (shares journaled, any k of n recover the secret exactly, k-1 / duplicate / tampered share refused named) so an agent splits credentials without a single point of compromise, reconfigure / recover-before-configure refused named)
  agentts hamming-code list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (hamming-code trap, PM 2026-12-24a slice 2: list a run's journaled hamming-code records — workflows hammingCode({name?, op, data?, received?}) durable named configure/decode/status, exact Hamming(7,4) encode + single-bit error correction (codeword/syndrome journaled, corrected data exact, double-error/bad codeword refused named) so an agent transmits state over noisy channels recoverably, reconfigure / decode-before-configure refused named)
  agentts crc32 list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (crc32 trap, PM 2026-12-24a slice 3: list a run's journaled crc32 records — workflows crc32({name?, op, payload?}) durable named configure/verify/status, exact CRC-32 (IEEE) checksum of configured payload (known test vector pinned, "123456789" -> 0xCBF43926), mismatch/empty payload refused named, so an agent verifies artifact integrity deterministically, reconfigure / verify-before-configure refused named)
  agentts burrows-wheeler list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (burrows-wheeler trap, PM 2026-12-24a slice 4: list a run's journaled burrows-wheeler records — workflows burrowsWheeler({name?, op, text?}) durable named configure/invert/status, exact BWT + inverse round-trip for configured text (transform + primary index journaled, inverse reconstructs original exactly, empty/oversize text refused named) so an agent compresses/indexes logs reversibly, reconfigure / invert-before-configure refused named)
  agentts alias-method list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (alias-method trap, PM 2026-12-24a slice 5: list a run's journaled alias-method records — workflows aliasMethod({name?, op, weights?, seed?, count?}) durable named configure/draw/status, exact Vose alias table for configured weights (probability/alias tables journaled, seeded draws exact and distribution-faithful, zero/negative weight refused named) so an agent samples weighted choices in O(1) reproducibly, reconfigure / draw-before-configure refused named)
  agentts space-saving list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (space-saving trap, PM 2026-12-24a slice 6: list a run's journaled space-saving records — workflows spaceSaving({name?, op, events?, counters?, k?}) durable named configure/query/status, exact SpaceSaving heavy-hitters over a configured stream with bounded counters (top-k + error bounds journaled, true heavy hitters retained, bad k/stream refused named) so an agent finds dominant events in unbounded streams with bounded memory, reconfigure / query-before-configure refused named)
  agentts rendezvous-hashing list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (rendezvous-hashing trap, PM 2026-12-24a slice 7: list a run's journaled rendezvous-hashing records — workflows rendezvousHashing({name?, op, nodes?, keys?, without?}) durable named configure/assign/status, exact highest-random-weight node selection for configured keys/nodes (assignments journaled, removing a node remaps only its keys, duplicate node/empty set refused named) so an agent shards work with minimal reshuffle, reconfigure / assign-before-configure refused named)
  agentts reed-solomon list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (reed-solomon trap, PM 2026-12-24b slice 1: list a run's journaled reed-solomon records — workflows reedSolomon({name?, op, data?, parity?, shards?}) durable named configure/recover/status, exact erasure recovery over GF(256) (data+parity shards journaled, any k of n shards recover payload exactly, too-few/corrupt/duplicate shard refused named) so an agent survives shard loss without full replication, reconfigure / recover-before-configure refused named)
  agentts arithmetic-coding list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (arithmetic-coding trap, PM 2026-12-24b slice 2: list a run's journaled arithmetic-coding records — workflows arithmeticCoding({name?, op, text?, probs?, code?, chars?}) durable named configure/decode/status, exact arithmetic coding of configured text under configured symbol probabilities (interval/code journaled, decode reconstructs exactly, bad probabilities/empty text refused named) so an agent compresses journal payloads near entropy, reconfigure / decode-before-configure refused named)
  agentts b-tree list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (b-tree trap, PM 2026-12-24b slice 3: list a run's journaled b-tree records — workflows bTree({name?, op, degree?, keys?, probe?, lo?, hi?}) durable named configure/query/status, exact B-tree (min degree pinned) insert/search/range over configured keys (tree shape journaled, range results exact sorted, duplicate/missing/bad degree refused named) so an agent indexes durable records with bounded fanout, reconfigure / query-before-configure refused named)
  agentts red-black-tree list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (red-black-tree trap, PM 2026-12-24b slice 4: list a run's journaled red-black-tree records — workflows redBlackTree({name?, op, keys?, probe?, lo?, hi?}) durable named configure/query/status, exact red-black insert with rotations/recoloring (root/colors/black-height journaled, inorder exact, duplicate/missing refused named) so an agent keeps ordered state balanced under churn, reconfigure / query-before-configure refused named)
  agentts pairing-heap list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (pairing-heap trap, PM 2026-12-24b slice 5: list a run's journaled pairing-heap records — workflows pairingHeap({name?, op, entries?, decreases?, takes?}) durable named configure/extract/status, exact pairing-heap meld/insert/extract-min sequence (extraction order journaled, decrease-key exact, extract-empty/duplicate refused named) so an agent schedules by priority with cheap melds, reconfigure / extract-before-configure refused named)
  agentts suffix-automaton list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (suffix-automaton trap, PM 2026-12-24b slice 6: list a run's journaled suffix-automaton records — workflows suffixAutomaton({name?, op, text?, pattern?}) durable named configure/query/status, exact SAM built from configured text (state/transition counts journaled, substring + occurrence queries exact, empty text/pattern refused named) so an agent answers substring questions over logs in linear time, reconfigure / query-before-configure refused named)
  agentts wavelet-tree list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (wavelet-tree trap, PM 2026-12-24b slice 7: list a run's journaled wavelet-tree records — workflows waveletTree({name?, op, values?, lo?, hi?, k?, target?}) durable named configure/query/status, exact wavelet tree over configured sequence (levels journaled, kth-in-range + count-in-range exact, bad range/k refused named) so an agent answers order statistics over event streams fast, reconfigure / query-before-configure refused named)
  agentts fibonacci-heap list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (fibonacci-heap trap, PM 2026-12-24c slice 1: list a run's journaled fibonacci-heap records — workflows fibonacciHeap({name?, op, entries?, decreases?, takes?}) durable named configure/extract/status, exact Fibonacci heap over configured entries (roots/root journaled, decrease-key + extract-min sequence exact, duplicate/bad decrease/extract-too-many refused named) so an agent reprioritizes queued work with cheap decrease-key, reconfigure / extract-before-configure refused named)
  agentts splay-tree list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (splay-tree trap, PM 2026-12-24c slice 2: list a run's journaled splay-tree records — workflows splayTree({name?, op, keys?, target?}) durable named configure/query/status, exact splay tree over configured keys (root/preorder/inorder journaled, access splays target to root exact, duplicate/missing refused named) so an agent keeps hot keys at the root of ordered state, reconfigure / query-before-configure refused named)
  agentts kd-tree list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (kd-tree trap, PM 2026-12-24c slice 3: list a run's journaled kd-tree records — workflows kdTree({name?, op, points?, x?, y?}) durable named configure/query/status, exact kd-tree over configured points (root/preorder journaled, nearest-neighbor + visited count exact, duplicate/bad point refused named) so an agent finds the nearest site/tool/resource in space fast, reconfigure / query-before-configure refused named)
  agentts byte-pair-encoding list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (byte-pair-encoding trap, PM 2026-12-24c slice 4: list a run's journaled byte-pair-encoding records — workflows bytePairEncoding({name?, op, text?, merges?, word?}) durable named configure/encode/status, exact BPE merges learned from configured text (merges/vocab journaled, encode exact tokens, empty text/bad merges/unknown char refused named) so an agent budgets tokens with the real tokenizer merges, reconfigure / encode-before-configure refused named)
  agentts fm-index list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (fm-index trap, PM 2026-12-24c slice 5: list a run's journaled fm-index records — workflows fmIndex({name?, op, text?, pattern?}) durable named configure/query/status, exact FM-index over configured text (BWT/suffix-array/C-table journaled, backward-search interval + occurrence positions exact, empty text/pattern refused named) so an agent counts and locates log patterns without scanning, reconfigure / query-before-configure refused named)
  agentts geohash list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (geohash trap, PM 2026-12-24c slice 6: list a run's journaled geohash records — workflows geohash({name?, op, lat?, lon?, precision?, direction?}) durable named configure/query/status, exact geohash cell for configured lat/lon/precision (hash/bounds/center journaled, neighbor cell exact, out-of-range lat/lon/precision/bad direction refused named) so an agent buckets locations into shared prefix cells, reconfigure / query-before-configure refused named)
  agentts lamport-clock list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (lamport-clock trap, PM 2026-12-24c slice 7: list a run's journaled lamport-clock records — workflows lamportClock({name?, op, nodes?, events?}) durable named configure/query/status, exact Lamport clocks over configured nodes/events (per-node clocks + event history journaled, receive-without-send/unknown node refused named) so an agent orders distributed events causally without wall clocks, reconfigure / query-before-configure refused named)
  agentts interval-tree list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (interval-tree trap, PM 2026-12-24d slice 1: list a run's journaled interval-tree records — workflows intervalTree({name?, op, intervals?, point?}) durable named configure/query/status, exact interval tree over configured intervals (root/preorder max-end journaled, point query hits + visited exact, duplicate/bad interval/bad point refused named) so an agent finds overlapping reservations/windows without scanning every interval, reconfigure / query-before-configure refused named)
  agentts radix-tree list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (radix-tree trap, PM 2026-12-24d slice 2: list a run's journaled radix-tree records — workflows radixTree({name?, op, keys?, prefix?}) durable named configure/query/status, exact compressed radix tree over configured keys (edges journaled, prefix matches exact, duplicate/bad key/unknown prefix refused named) so an agent routes by key prefix with compressed edges, reconfigure / query-before-configure refused named)
  agentts cartesian-tree list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (cartesian-tree trap, PM 2026-12-24d slice 3: list a run's journaled cartesian-tree records — workflows cartesianTree({name?, op, values?, target?}) durable named configure/query/status, exact min-heap cartesian tree over configured values (root/preorder/inorder journaled, target path/depth exact, duplicate/bad values/unknown target refused named) so an agent gets RMQ structure from a series in one pass, reconfigure / query-before-configure refused named)
  agentts binomial-heap list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (binomial-heap trap, PM 2026-12-24d slice 4: list a run's journaled binomial-heap records — workflows binomialHeap({name?, op, entries?, takes?}) durable named configure/query/status, exact binomial heap over configured entries (sorted/roots/orders journaled, extract-min sequence + remaining forest exact, duplicate/bad entry/takes-too-many refused named) so an agent merges priority queues by linking equal-order trees, reconfigure / query-before-configure refused named)
  agentts quotient-filter list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (quotient-filter trap, PM 2026-12-24d slice 5: list a run's journaled quotient-filter records — workflows quotientFilter({name?, op, items?, probe?}) durable named configure/query/status, exact quotient filter over configured items (quotient:remainder slots journaled, probe present/absent exact, duplicate/bad item/probe refused named) so an agent tests set membership in bounded slots before expensive lookups, reconfigure / query-before-configure refused named)
  agentts rope list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (rope trap, PM 2026-12-24d slice 6: list a run's journaled rope records — workflows rope({name?, op, chunks?, start?, end?}) durable named configure/query/status, exact balanced rope over configured chunks (lengths/root weight journaled, range substring + leaves touched exact, bad chunk/bad range refused named) so an agent edits long documents by chunk without copying the whole text, reconfigure / query-before-configure refused named)
  agentts delta-encoding list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (delta-encoding trap, PM 2026-12-24d slice 7: list a run's journaled delta-encoding records — workflows deltaEncoding({name?, op, values?, index?}) durable named configure/query/status, exact delta + zigzag-varint encoding of configured values (deltas/bytes journaled, prefix reconstruction exact, bad values/bad index refused named) so an agent stores metric series compactly and rebuilds any prefix, reconfigure / query-before-configure refused named)
  agentts run-length-encoding list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (run-length-encoding trap, PM 2026-12-24e slice 1: list a run's journaled run-length-encoding records — workflows runLengthEncoding({name?, op, text?, index?}) durable named configure/query/status, exact run-length encoding of configured text (runs/encoded journaled, run span exact, bad text/bad index refused named) so an agent compresses repetitive logs and locates any run, reconfigure / query-before-configure refused named)
  agentts lzw-compression list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (lzw-compression trap, PM 2026-12-24e slice 2: list a run's journaled lzw-compression records — workflows lzwCompression({name?, op, text?, index?}) durable named configure/query/status, exact LZW compression of configured text (codes/dictionary journaled, code entry exact, bad text/bad index refused named) so an agent compresses repeated substrings into dictionary codes, reconfigure / query-before-configure refused named)
  agentts b-plus-tree list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (b-plus-tree trap, PM 2026-12-24e slice 3: list a run's journaled b-plus-tree records — workflows bPlusTree({name?, op, keys?, probe?}) durable named configure/query/status, exact B+ tree leaves over configured keys (leaves/separators journaled, probe leaf/position exact, duplicate/bad keys/bad probe refused named) so an agent routes key lookups through separators to one leaf, reconfigure / query-before-configure refused named)
  agentts ternary-search-tree list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (ternary-search-tree trap, PM 2026-12-24e slice 4: list a run's journaled ternary-search-tree records — workflows ternarySearchTree({name?, op, words?, word?}) durable named configure/query/status, exact ternary search tree over configured words (nodes journaled, word path/steps exact, duplicate/bad word refused named) so an agent searches a word set with shared prefixes in few comparisons, reconfigure / query-before-configure refused named)
  agentts robin-hood-hashing list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (robin-hood-hashing trap, PM 2026-12-24e slice 5: list a run's journaled robin-hood-hashing records — workflows robinHoodHashing({name?, op, keys?, capacity?, probe?}) durable named configure/query/status, exact robin-hood hash table over configured keys (slots/distances journaled, probe slot/probes exact, duplicate/bad keys/bad capacity/bad probe refused named) so an agent keeps hash lookups short by stealing from the rich, reconfigure / query-before-configure refused named)
  agentts linear-probing list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (linear-probing trap, PM 2026-12-24e slice 6: list a run's journaled linear-probing records — workflows linearProbing({name?, op, keys?, capacity?, probe?}) durable named configure/query/status, exact linear-probing hash table over configured keys (table/insert probes journaled, probe slot/probes exact, duplicate/bad keys/bad capacity/bad probe refused named) so an agent measures clustering before choosing a table size, reconfigure / query-before-configure refused named)
  agentts persistent-array list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (persistent-array trap, PM 2026-12-24e slice 7: list a run's journaled persistent-array records — workflows persistentArray({name?, op, values?, updates?, version?, index?}) durable named configure/query/status, exact persistent array versions over configured values+updates (snapshots/copies journaled, version/index value exact, bad values/bad updates/bad version/bad index refused named) so an agent reads any historical version without copying the whole array, reconfigure / query-before-configure refused named)
  agentts counting-bloom-filter list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (counting-bloom-filter trap, PM 2026-12-24f slice 1: list a run's journaled counting-bloom-filter records — workflows countingBloomFilter({name?, op, items?, size?, hashes?, item?}) durable named configure/query/status, exact counting bloom filter over configured items (counters journaled, item count estimate exact, bad items/bad size/bad hashes/bad item refused named) so an agent tracks how often tools/files recur before spending a lookup, reconfigure / query-before-configure refused named)
  agentts hilbert-curve list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (hilbert-curve trap, PM 2026-12-24f slice 2: list a run's journaled hilbert-curve records — workflows hilbertCurve({name?, op, order?, x?, y?}) durable named configure/query/status, exact Hilbert curve over configured order (cells/path journaled, point distance exact, bad order/bad x/bad y refused named) so an agent buckets 2D sites into locality-preserving 1D keys, reconfigure / query-before-configure refused named)
  agentts quad-tree list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (quad-tree trap, PM 2026-12-24f slice 3: list a run's journaled quad-tree records — workflows quadTree({name?, op, points?, capacity?, x?, y?}) durable named configure/query/status, exact quad-tree leaves over configured points (leaves journaled, point leaf/count exact, duplicate/bad points/bad capacity/bad point refused named) so an agent finds which spatial cell holds nearby sites/tools, reconfigure / query-before-configure refused named)
  agentts piece-table list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (piece-table trap, PM 2026-12-24f slice 4: list a run's journaled piece-table records — workflows pieceTable({name?, op, original?, edits?, start?, end?}) durable named configure/query/status, exact piece table over configured original+edits (pieces/document journaled, range substring/pieces touched exact, bad original/bad edits/bad range refused named) so an agent edits long documents without copying the whole text per edit, reconfigure / query-before-configure refused named)
  agentts elias-fano-encoding list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (elias-fano-encoding trap, PM 2026-12-24f slice 5: list a run's journaled elias-fano-encoding records — workflows eliasFanoEncoding({name?, op, values?, index?}) durable named configure/query/status, exact Elias-Fano encoding of configured sorted values (high/low bits journaled, index value exact, bad values/bad index refused named) so an agent stores sorted id/posting lists compactly and reads any entry, reconfigure / query-before-configure refused named)
  agentts front-coding list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (front-coding trap, PM 2026-12-24f slice 6: list a run's journaled front-coding records — workflows frontCoding({name?, op, words?, blockSize?, index?}) durable named configure/query/status, exact front coding of configured sorted words (encoded entries journaled, index word/shared prefix exact, bad words/bad block size/bad index refused named) so an agent compresses sorted vocabularies/dictionaries by shared prefixes, reconfigure / query-before-configure refused named)
  agentts jump-consistent-hash list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (jump-consistent-hash trap, PM 2026-12-24f slice 7: list a run's journaled jump-consistent-hash records — workflows jumpConsistentHash({name?, op, buckets?, keys?, probe?}) durable named configure/query/status, exact jump consistent hash over configured buckets+keys (assignments journaled, probe bucket exact, duplicate/bad keys/bad buckets/bad probe refused named) so an agent shards work with minimal remapping when buckets grow, reconfigure / query-before-configure refused named)
  agentts simhash list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (simhash trap, PM 2026-12-24g slice 1: list a run's journaled simhash records — workflows simhash({name?, op, documents?, probe?}) durable named configure/query/status, exact simhash fingerprints over configured documents (fingerprints journaled, probe fingerprint/nearest/hamming exact, duplicate/bad documents/bad probe refused named) so an agent detects near-duplicate context/docs before spending tokens, reconfigure / query-before-configure refused named)
  agentts bm25 list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (bm25 trap, PM 2026-12-24g slice 2: list a run's journaled bm25 records — workflows bm25({name?, op, documents?, terms?}) durable named configure/query/status, exact BM25 ranking over configured documents+query terms (scores journaled, ranked ids/scores exact, duplicate/bad documents/bad query refused named) so an agent retrieves the most relevant docs first, reconfigure / query-before-configure refused named)
  agentts misra-gries list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (misra-gries trap, PM 2026-12-24g slice 3: list a run's journaled misra-gries records — workflows misraGries({name?, op, capacity?, events?, probe?}) durable named configure/query/status, exact Misra-Gries heavy hitters over configured stream+counters (counters journaled, candidate counts exact, bad stream/bad capacity/bad probe refused named) so an agent finds dominant tools/errors in a long stream with bounded memory, reconfigure / query-before-configure refused named)
  agentts count-sketch list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (count-sketch trap, PM 2026-12-24g slice 4: list a run's journaled count-sketch records — workflows countSketch({name?, op, width?, depth?, events?, item?}) durable named configure/query/status, exact count sketch over configured stream (signed counters journaled, item estimate exact, bad stream/bad width/bad depth/bad item refused named) so an agent estimates signed frequencies under collisions, reconfigure / query-before-configure refused named)
  agentts multiplicative-weights list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (multiplicative-weights trap, PM 2026-12-24g slice 5: list a run's journaled multiplicative-weights records — workflows multiplicativeWeights({name?, op, experts?, losses?, rate?, probe?}) durable named configure/query/status, exact multiplicative-weights expert allocation over configured experts+losses (weights journaled, normalized allocation exact, duplicate/bad experts/bad losses/bad rate refused named) so an agent shifts work toward experts/models that keep winning, reconfigure / query-before-configure refused named)
  agentts successive-halving list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (successive-halving trap, PM 2026-12-24g slice 6: list a run's journaled successive-halving records — workflows successiveHalving({name?, op, arms?, scores?, budget?, probe?}) durable named configure/query/status, exact successive-halving elimination over configured arms+scores+budget (rounds journaled, survivor/winner exact, duplicate/bad arms/bad scores/bad budget refused named) so an agent spends eval budget on promising candidates and drops losers early, reconfigure / query-before-configure refused named)
  agentts gumbel-topk list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (gumbel-topk trap, PM 2026-12-24g slice 7: list a run's journaled gumbel-topk records — workflows gumbelTopk({name?, op, items?, weights?, seed?, k?}) durable named configure/query/status, exact Gumbel-top-k sampling without replacement over configured items+weights+seed (perturbed scores journaled, sampled order exact, duplicate/bad items/bad weights/bad k/bad seed refused named) so an agent draws diverse candidate sets reproducibly, reconfigure / query-before-configure refused named)
  agentts epsilon-greedy list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (epsilon-greedy trap, PM 2026-12-24h slice 1: list a run's journaled epsilon-greedy records — workflows epsilonGreedy({name?, op, arms?, rewards?, pulls?, epsilon?, seed?, step?}) durable named configure/query/status, exact epsilon-greedy arm selection over configured arms+rewards+epsilon+seed (pulls/estimates journaled, chosen arm exact, duplicate/bad arms/bad rewards/bad epsilon/bad seed refused named) so an agent balances exploring new tools/models vs exploiting the best-known one, reconfigure / query-before-configure refused named)
  agentts nucleus-sampling list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (nucleus-sampling trap, PM 2026-12-24h slice 2: list a run's journaled nucleus-sampling records — workflows nucleusSampling({name?, op, tokens?, logits?, topP?, probe?}) durable named configure/query/status, exact top-p nucleus over configured token logits+topP (sorted probabilities journaled, nucleus set/cutoff exact, duplicate/bad tokens/bad logits/bad topP refused named) so an agent bounds generation candidate sets reproducibly, reconfigure / query-before-configure refused named)
  agentts attention list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (attention trap, PM 2026-12-24h slice 3: list a run's journaled attention records — workflows attention({name?, op, q?, keys?, values?, probe?}) durable named configure/query/status, exact scaled dot-product attention over configured query/keys/values (weights journaled, output vector exact, dimension mismatch/bad vectors refused named) so an agent weights context pieces by relevance reproducibly, reconfigure / query-before-configure refused named)
  agentts particle-filter list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (particle-filter trap, PM 2026-12-24h slice 4: list a run's journaled particle-filter records — workflows particleFilter({name?, op, particles?, observations?, seed?, probe?}) durable named configure/query/status, exact particle filter over configured particles+observations+seed (weights/resample journaled, estimate exact, bad particles/bad observations/bad seed refused named) so an agent tracks a hidden state from noisy tool observations, reconfigure / query-before-configure refused named)
  agentts pid-controller list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (pid-controller trap, PM 2026-12-24h slice 5: list a run's journaled pid-controller records — workflows pidController({name?, op, gains?, setpoint?, measurements?, probe?}) durable named configure/query/status, exact PID control over configured gains+setpoint+measurements (integral/derivative journaled, control outputs exact, bad gains/bad setpoint/bad measurements refused named) so an agent steers a metric to target without oscillation, reconfigure / query-before-configure refused named)
  agentts xor-filter list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (xor-filter trap, PM 2026-12-24h slice 6: list a run's journaled xor-filter records — workflows xorFilter({name?, op, keys?, probe?}) durable named configure/query/status, exact xor filter over configured keys (fingerprint array journaled, membership exact for members, duplicate/bad keys/bad probe refused named) so an agent tests set membership in bounded memory before expensive lookups, reconfigure / query-before-configure refused named)
  agentts smith-waterman list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (smith-waterman trap, PM 2026-12-24h slice 7: list a run's journaled smith-waterman records — workflows smithWaterman({name?, op, seqA?, seqB?, scores?, probe?}) durable named configure/query/status, exact Smith-Waterman local alignment over configured sequences+scores (DP optimum journaled, best local score/alignment exact, bad sequences/bad scores refused named) so an agent finds the best-matching fragment between two texts/logs, reconfigure / query-before-configure refused named)
  agentts tf-idf list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (tf-idf trap, PM 2026-12-24i slice 1: list a run's journaled tf-idf records — workflows tfIdf({name?, op, docs?, terms?, probe?}) durable named configure/query/status, exact TF-IDF over configured docs+query (term weights journaled, ranked docs exact, duplicate/bad docs/bad query refused named) so an agent ranks context/docs by relevance reproducibly, reconfigure / query-before-configure refused named)
  agentts cosine-similarity list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (cosine-similarity trap, PM 2026-12-24i slice 2: list a run's journaled cosine-similarity records — workflows cosineSimilarity({name?, op, vectors?, queryVec?, probe?}) durable named configure/query/status, exact cosine similarities over configured vectors+query (norms/scores journaled, ranking exact, dimension mismatch/zero/bad vectors refused named) so an agent finds nearest context/examples reproducibly, reconfigure / query-before-configure refused named)
  agentts gaussian-elimination list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (gaussian-elimination trap, PM 2026-12-24i slice 3: list a run's journaled gaussian-elimination records — workflows gaussianElimination({name?, op, matrix?, rhs?, probe?}) durable named configure/query/status, exact linear-system solve over configured matrix+rhs (pivots/solution journaled, singular/bad matrix/bad rhs refused named) so an agent solves allocation/constraint equations reproducibly, reconfigure / query-before-configure refused named)
  agentts needleman-wunsch list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (needleman-wunsch trap, PM 2026-12-24i slice 4: list a run's journaled needleman-wunsch records — workflows needlemanWunsch({name?, op, seqA?, seqB?, scores?, probe?}) durable named configure/query/status, exact global alignment over configured sequences+scores (DP optimum journaled, alignment exact, bad sequences/scores refused named) so an agent compares full texts/logs reproducibly, reconfigure / query-before-configure refused named)
  agentts hierarchical-clustering list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (hierarchical-clustering trap, PM 2026-12-24i slice 5: list a run's journaled hierarchical-clustering records — workflows hierarchicalClustering({name?, op, points?, linkage?, clusterCount?, probe?}) durable named configure/query/status, exact agglomerative clustering over configured points+linkage+cluster count (merges journaled, clusters exact, duplicate/bad points/bad linkage/count refused named) so an agent groups similar tasks/errors reproducibly, reconfigure / query-before-configure refused named)
  agentts apriori list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (apriori trap, PM 2026-12-24i slice 6: list a run's journaled apriori records — workflows apriori({name?, op, transactions?, minSupport?, minConfidence?, probe?}) durable named configure/query/status, exact frequent itemsets/rules over configured transactions+support+confidence (itemsets journaled, rules exact, duplicate/bad transactions/bad thresholds refused named) so an agent mines co-occurring tools/errors reproducibly, reconfigure / query-before-configure refused named)
  agentts isolation-forest list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (isolation-forest trap, PM 2026-12-24i slice 7: list a run's journaled isolation-forest records — workflows isolationForest({name?, op, points?, trees?, seed?, probe?}) durable named configure/query/status, exact deterministic isolation scoring over configured points+trees+seed (path lengths journaled, anomaly ranking exact, duplicate/bad points/bad trees/seed refused named) so an agent flags anomalous runs reproducibly, reconfigure / query-before-configure refused named)
  agentts power-iteration list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (power-iteration trap, PM 2026-12-24j slice 1: list a run's journaled power-iteration records — workflows powerIteration({name?, op, matrix?, iterations?, probe?}) durable named configure/query/status, exact dominant eigenvector/eigenvalue over configured matrix+iterations (vector journaled, eigenvalue exact, bad/zero matrix/bad iterations refused named) so an agent ranks influence/importance reproducibly, reconfigure / query-before-configure refused named)
  agentts conjugate-gradient list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (conjugate-gradient trap, PM 2026-12-24j slice 2: list a run's journaled conjugate-gradient records — workflows conjugateGradient({name?, op, matrix?, rhs?, probe?}) durable named configure/query/status, exact SPD linear solve over configured matrix+rhs (solution/residual journaled, solution exact, bad/non-symmetric/non-positive-definite matrix/bad rhs refused named) so an agent solves allocation/constraint systems reproducibly, reconfigure / query-before-configure refused named)
  agentts cholesky-decomposition list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (cholesky-decomposition trap, PM 2026-12-24j slice 3: list a run's journaled cholesky-decomposition records — workflows choleskyDecomposition({name?, op, matrix?, probe?}) durable named configure/query/status, exact SPD Cholesky factor over configured matrix (lower factor journaled, factor exact, bad/non-symmetric/non-positive-definite matrix refused named) so an agent factors covariance/similarity matrices reproducibly, reconfigure / query-before-configure refused named)
  agentts karatsuba-multiplication list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (karatsuba-multiplication trap, PM 2026-12-24j slice 4: list a run's journaled karatsuba-multiplication records — workflows karatsubaMultiplication({name?, op, left?, right?, probe?}) durable named configure/query/status, exact big-integer product over configured left+right digit strings (product/leaf-multiplications journaled, product exact beyond float53, bad/leading-zero operands refused named) so an agent does exact billing/count arithmetic reproducibly, reconfigure / query-before-configure refused named)
  agentts strassen-multiplication list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (strassen-multiplication trap, PM 2026-12-24j slice 5: list a run's journaled strassen-multiplication records — workflows strassenMultiplication({name?, op, left?, right?, probe?}) durable named configure/query/status, exact Strassen matrix product over configured left+right power-of-two matrices (product/seven products journaled, product exact, bad/mismatched/non-power-of-two matrices refused named) so an agent multiplies score matrices reproducibly, reconfigure / query-before-configure refused named)
  agentts gauss-seidel list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (gauss-seidel trap, PM 2026-12-24j slice 6: list a run's journaled gauss-seidel records — workflows gaussSeidel({name?, op, matrix?, rhs?, iterations?, probe?}) durable named configure/query/status, exact fixed-sweep Gauss-Seidel solve over configured matrix+rhs+iterations (solution/residual journaled, solution exact, bad matrix/zero diagonal/bad rhs/bad iterations refused named) so an agent refines estimates deterministically, reconfigure / query-before-configure refused named)
  agentts lasso-regression list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (lasso-regression trap, PM 2026-12-24j slice 7: list a run's journaled lasso-regression records — workflows lassoRegression({name?, op, samples?, targets?, lambda?, iterations?, probe?}) durable named configure/query/status, exact L1 coordinate-descent fit over configured samples+targets+lambda+iterations (sparse coefficients journaled, coefficients exact, bad samples/targets/lambda/iterations refused named) so an agent selects which signals matter reproducibly, reconfigure / query-before-configure refused named)
  agentts qr-decomposition list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (qr-decomposition trap, PM 2026-12-24k slice 1: list a run's journaled qr-decomposition records — workflows qrDecomposition({name?, op, matrix?, probe?}) durable named configure/query/status, exact Gram-Schmidt QR decomposition over configured matrix (orthonormal Q journaled, Q entries exact, bad/dependent matrix refused named) so an agent orthogonalizes signal/context vectors reproducibly, reconfigure / query-before-configure refused named)
  agentts gradient-boosting list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (gradient-boosting trap, PM 2026-12-24k slice 2: list a run's journaled gradient-boosting records — workflows gradientBoosting({name?, op, samples?, targets?, rounds?, learningRate?, probe?}) durable named configure/query/status, exact residual stump boosting over configured samples+targets+rounds+learningRate (predictions journaled, predictions exact, bad samples/targets/rounds/learningRate refused named) so an agent fits error corrections reproducibly, reconfigure / query-before-configure refused named)
  agentts adam-optimizer list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (adam-optimizer trap, PM 2026-12-24k slice 3: list a run's journaled adam-optimizer records — workflows adamOptimizer({name?, op, initial?, target?, learningRate?, iterations?, probe?}) durable named configure/query/status, exact Adam descent over configured initial+target+learningRate+iterations (parameters journaled, parameters exact, bad initial/target/learningRate/iterations refused named) so an agent tunes parameters deterministically with journaled loss, reconfigure / query-before-configure refused named)
  agentts mutual-information list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (mutual-information trap, PM 2026-12-24k slice 4: list a run's journaled mutual-information records — workflows mutualInformation({name?, op, joint?, probe?}) durable named configure/query/status, exact mutual information over configured joint distribution (entropies journaled, mutual information exact, bad joint refused named) so an agent measures signal dependence reproducibly, reconfigure / query-before-configure refused named)
  agentts pollard-rho list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (pollard-rho trap, PM 2026-12-24k slice 5: list a run's journaled pollard-rho records — workflows pollardRho({name?, op, number?, probe?}) durable named configure/query/status, exact Pollard-rho factorization over configured composite number (factors journaled, factors exact, bad/prime number refused named) so an agent factors counts/keys reproducibly, reconfigure / query-before-configure refused named)
  agentts delaunay-triangulation list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (delaunay-triangulation trap, PM 2026-12-24k slice 6: list a run's journaled delaunay-triangulation records — workflows delaunayTriangulation({name?, op, points?, probe?}) durable named configure/query/status, exact Bowyer-Watson Delaunay triangulation over configured points (triangles journaled, triangle areas exact, duplicate/collinear/bad points refused named) so an agent meshes spatial layouts reproducibly, reconfigure / query-before-configure refused named)
  agentts baby-step-giant-step list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (baby-step-giant-step trap, PM 2026-12-24k slice 7: list a run's journaled baby-step-giant-step records — workflows babyStepGiantStep({name?, op, base?, target?, modulus?, probe?}) durable named configure/query/status, exact baby-step giant-step discrete logarithm over configured base+target+modulus (exponent journaled, exponent exact, bad base/target/modulus refused named) so an agent recovers exponents reproducibly, reconfigure / query-before-configure refused named)
  agentts dpll-sat-solver list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (dpll-sat-solver trap, PM 2026-12-24l slice 1: list a run's journaled dpll-sat-solver records — workflows dpllSatSolver({name?, op, clauses?, probe?}) durable named configure/query/status, exact DPLL satisfiability over configured clauses (assignment journaled, assignment exact, bad/unsatisfiable clauses refused named) so an agent checks plan/logic consistency exactly with a journaled assignment, reconfigure / query-before-configure refused named)
  agentts newton-raphson list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (newton-raphson trap, PM 2026-12-24l slice 2: list a run's journaled newton-raphson records — workflows newtonRaphson({name?, op, coefficients?, initial?, iterations?, probe?}) durable named configure/query/status, exact Newton-Raphson root over configured coefficients+initial+iterations (root journaled, root exact, bad coefficients/initial/iterations refused named) so an agent solves nonlinear equations reproducibly with journaled residual, reconfigure / query-before-configure refused named)
  agentts shapley-value list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (shapley-value trap, PM 2026-12-24l slice 3: list a run's journaled shapley-value records — workflows shapleyValue({name?, op, weights?, probe?}) durable named configure/query/status, exact Shapley values over configured weights for the quadratic cooperative game (player values journaled, values exact, bad weights refused named) so an agent attributes credit fairly among cooperating agents/tools, reconfigure / query-before-configure refused named)
  agentts critical-path-method list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (critical-path-method trap, PM 2026-12-24l slice 4: list a run's journaled critical-path-method records — workflows criticalPathMethod({name?, op, durations?, dependencies?, probe?}) durable named configure/query/status, exact critical-path earliest finishes over configured durations+dependencies (finishes journaled, finishes exact, bad durations/dependencies refused named) so an agent finds the schedule bottleneck chain in a task graph, reconfigure / query-before-configure refused named)
  agentts bin-packing list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (bin-packing trap, PM 2026-12-24l slice 5: list a run's journaled bin-packing records — workflows binPacking({name?, op, items?, capacity?, probe?}) durable named configure/query/status, exact first-fit-decreasing bin packing over configured items+capacity (bins journaled, bins exact, bad items/capacity refused named) so an agent packs tasks/context chunks into workers reproducibly, reconfigure / query-before-configure refused named)
  agentts conformal-prediction list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (conformal-prediction trap, PM 2026-12-24l slice 6: list a run's journaled conformal-prediction records — workflows conformalPrediction({name?, op, calibrationScores?, alpha?, prediction?, probe?}) durable named configure/query/status, exact split-conformal interval over configured calibrationScores+alpha+prediction (interval journaled, interval exact, bad calibrationScores/alpha/prediction refused named) so an agent reports prediction intervals with finite-sample coverage, reconfigure / query-before-configure refused named)
  agentts reciprocal-rank-fusion list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (reciprocal-rank-fusion trap, PM 2026-12-24l slice 7: list a run's journaled reciprocal-rank-fusion records — workflows reciprocalRankFusion({name?, op, rankings?, constant?, probe?}) durable named configure/query/status, exact reciprocal rank fusion over configured rankings+constant (document scores journaled, scores exact, bad rankings/constant refused named) so an agent merges ranked retrieval/tool results reproducibly, reconfigure / query-before-configure refused named)
  agentts isotonic-regression list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (isotonic-regression trap, PM 2026-12-24m slice 1: list a run's journaled isotonic-regression records — workflows isotonicRegression({name?, op, values?, weights?, probe?}) durable named configure/query/status, exact pool-adjacent-violators isotonic fit over configured values+weights (fitted values journaled, fitted values exact, bad values/weights refused named) so an agent calibrates monotone scores reproducibly, reconfigure / query-before-configure refused named)
  agentts nash-equilibrium list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (nash-equilibrium trap, PM 2026-12-24m slice 2: list a run's journaled nash-equilibrium records — workflows nashEquilibrium({name?, op, rowPayoffs?, colPayoffs?, probe?}) durable named configure/query/status, exact mixed-strategy Nash equilibrium over configured rowPayoffs+colPayoffs (strategies/payoffs journaled, equilibrium exact, bad rowPayoffs/colPayoffs and no interior equilibrium refused named) so an agent resolves competing-agent incentives exactly, reconfigure / query-before-configure refused named)
  agentts kaplan-meier list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (kaplan-meier trap, PM 2026-12-24m slice 3: list a run's journaled kaplan-meier records — workflows kaplanMeier({name?, op, durations?, events?, probe?}) durable named configure/query/status, exact Kaplan-Meier survival estimate over configured durations+events (survival steps journaled, survival exact, bad durations/events refused named) so an agent estimates time-to-failure with censoring handled exactly, reconfigure / query-before-configure refused named)
  agentts cubic-spline list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (cubic-spline trap, PM 2026-12-24m slice 4: list a run's journaled cubic-spline records — workflows cubicSpline({name?, op, xs?, ys?, points?, probe?}) durable named configure/query/status, exact natural cubic spline interpolation over configured xs+ys+points (interpolated values journaled, values exact, bad xs/ys/points refused named) so an agent interpolates smooth curves reproducibly, reconfigure / query-before-configure refused named)
  agentts halton-sequence list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (halton-sequence trap, PM 2026-12-24m slice 5: list a run's journaled halton-sequence records — workflows haltonSequence({name?, op, bases?, count?, probe?}) durable named configure/query/status, exact Halton low-discrepancy points over configured bases+count (points journaled, points exact, bad bases/count refused named) so an agent explores parameter space evenly and reproducibly, reconfigure / query-before-configure refused named)
  agentts differential-evolution list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (differential-evolution trap, PM 2026-12-24m slice 6: list a run's journaled differential-evolution records — workflows differentialEvolution({name?, op, bounds?, coefficients?, seed?, probe?}) durable named configure/query/status, exact seeded differential-evolution optimization over configured bounds+coefficients+seed (best/objective journaled, best exact, bad bounds/coefficients/seed refused named) so an agent searches continuous spaces reproducibly, reconfigure / query-before-configure refused named)
  agentts cusum-changepoint list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (cusum-changepoint trap, PM 2026-12-24m slice 7: list a run's journaled cusum-changepoint records — workflows cusumChangepoint({name?, op, series?, target?, drift?, threshold?, probe?}) durable named configure/query/status, exact CUSUM changepoint detection over configured series+target+drift+threshold (alarm journaled, alarm exact, bad series/target/drift/threshold refused named) so an agent detects regime shifts in metrics exactly, reconfigure / query-before-configure refused named)
  agentts cohens-kappa list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (cohens-kappa trap, PM 2026-12-24n slice 1: list a run's journaled cohens-kappa records — workflows cohensKappa({name?, op, raterA?, raterB?, categories?, probe?}) durable named configure/query/status, exact Cohen's kappa inter-rater agreement over configured raterA+raterB+categories (kappa journaled, kappa exact, bad raterA/raterB/categories refused named) so an agent measures judge agreement beyond chance exactly, reconfigure / query-before-configure refused named)
  agentts benjamini-hochberg list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (benjamini-hochberg trap, PM 2026-12-24n slice 2: list a run's journaled benjamini-hochberg records — workflows benjaminiHochberg({name?, op, pValues?, alpha?, probe?}) durable named configure/query/status, exact Benjamini-Hochberg false-discovery q-values over configured pValues+alpha (q-values journaled, q-values exact, bad pValues/alpha refused named) so an agent controls false discoveries across many eval comparisons exactly, reconfigure / query-before-configure refused named)
  agentts betweenness-centrality list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (betweenness-centrality trap, PM 2026-12-24n slice 3: list a run's journaled betweenness-centrality records — workflows betweennessCentrality({name?, op, adjacency?, directed?, probe?}) durable named configure/query/status, exact Brandes betweenness centrality over configured adjacency+directed (centralities journaled, centralities exact, bad adjacency/directed refused named) so an agent finds bottleneck nodes in a dependency or agent graph exactly, reconfigure / query-before-configure refused named)
  agentts gaussian-mixture list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (gaussian-mixture trap, PM 2026-12-24n slice 4: list a run's journaled gaussian-mixture records — workflows gaussianMixture({name?, op, values?, means?, iterations?, probe?}) durable named configure/query/status, exact 1-D Gaussian-mixture EM over configured values+means+iterations (component means/weights/variances journaled, components exact, bad values/means/iterations refused named) so an agent soft-clusters scores or latencies reproducibly, reconfigure / query-before-configure refused named)
  agentts kendall-tau list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (kendall-tau trap, PM 2026-12-24n slice 5: list a run's journaled kendall-tau records — workflows kendallTau({name?, op, xs?, ys?, probe?}) durable named configure/query/status, exact Kendall tau-b rank correlation over configured xs+ys (tau/concordant/discordant journaled, tau exact, bad xs/ys refused named) so an agent compares judge or retrieval rankings exactly with ties handled, reconfigure / query-before-configure refused named)
  agentts local-outlier-factor list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (local-outlier-factor trap, PM 2026-12-24n slice 6: list a run's journaled local-outlier-factor records — workflows localOutlierFactor({name?, op, points?, neighbors?, probe?}) durable named configure/query/status, exact local outlier factor over configured points+neighbors (per-point factors journaled, factors exact, bad points/neighbors refused named) so an agent flags anomalous runs or embeddings relative to local density exactly, reconfigure / query-before-configure refused named)
  agentts tabu-search list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (tabu-search trap, PM 2026-12-24n slice 7: list a run's journaled tabu-search records — workflows tabuSearch({name?, op, weights?, initial?, tenure?, iterations?, probe?}) durable named configure/query/status, exact tabu-search max-cut over configured weights+initial+tenure+iterations (best partition/cut journaled, cut exact, bad weights/initial/tenure/iterations refused named) so an agent partitions work or graphs reproducibly escaping local optima, reconfigure / query-before-configure refused named)
  agentts spearman-correlation list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (spearman-correlation trap, PM 2026-12-24o slice 1: list a run's journaled spearman-correlation records — workflows spearmanCorrelation({name?, op, xs?, ys?, probe?}) durable named configure/query/status, exact Spearman rank correlation over configured xs+ys (rho/pairs/tied journaled, rho exact, bad xs/ys refused named) so an agent compares judge or retrieval rankings monotonically exactly, reconfigure / query-before-configure refused named)
  agentts wilcoxon-signed-rank list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (wilcoxon-signed-rank trap, PM 2026-12-24o slice 2: list a run's journaled wilcoxon-signed-rank records — workflows wilcoxonSignedRank({name?, op, before?, after?, probe?}) durable named configure/query/status, exact Wilcoxon signed-rank test over configured before+after (wplus/wminus/w journaled, w exact, bad before/after refused named) so an agent tests paired eval improvements exactly without normality assumptions, reconfigure / query-before-configure refused named)
  agentts chi-squared-test list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (chi-squared-test trap, PM 2026-12-24o slice 3: list a run's journaled chi-squared-test records — workflows chiSquaredTest({name?, op, observed?, expected?, probe?}) durable named configure/query/status, exact chi-squared goodness-of-fit over configured observed+expected (chi2/df/maxcell journaled, chi2 exact, bad observed/expected refused named) so an agent tests whether outcome or category counts match a claimed distribution exactly, reconfigure / query-before-configure refused named)
  agentts particle-swarm list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (particle-swarm trap, PM 2026-12-24o slice 4: list a run's journaled particle-swarm records — workflows particleSwarm({name?, op, bounds?, coefficients?, seed?, particles?, iterations?, probe?}) durable named configure/query/status, exact seeded particle-swarm optimization of the sphere objective over configured bounds+coefficients+seed+particles+iterations (best/position/evaluations journaled, best exact, bad bounds/coefficients/seed/particles/iterations refused named) so an agent searches continuous spaces reproducibly with a journaled best, reconfigure / query-before-configure refused named)
  agentts nelder-mead list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (nelder-mead trap, PM 2026-12-24o slice 5: list a run's journaled nelder-mead records — workflows nelderMead({name?, op, start?, step?, coefficients?, iterations?, probe?}) durable named configure/query/status, exact Nelder-Mead simplex minimization of the Rosenbrock objective over configured start+step+coefficients+iterations (best/point/evaluations journaled, best exact, bad start/step/coefficients/iterations refused named) so an agent optimizes derivative-free objectives reproducibly with a journaled best, reconfigure / query-before-configure refused named)
  agentts spectral-clustering list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (spectral-clustering trap, PM 2026-12-24o slice 6: list a run's journaled spectral-clustering records — workflows spectralClustering({name?, op, adjacency?, probe?}) durable named configure/query/status, exact spectral clustering (normalized Laplacian, Fiedler sign split) over configured adjacency (cut/labels/fiedler journaled, cut exact, bad adjacency refused named) so an agent partitions dependency or agent graphs by connectivity exactly, reconfigure / query-before-configure refused named)
  agentts mean-shift list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (mean-shift trap, PM 2026-12-24o slice 7: list a run's journaled mean-shift records — workflows meanShift({name?, op, points?, bandwidth?, iterations?, probe?}) durable named configure/query/status, exact Gaussian mean-shift clustering over configured points+bandwidth+iterations (clusters/centers/largest journaled, clusters exact, bad points/bandwidth/iterations refused named) so an agent finds density modes in scores or embeddings reproducibly with journaled centers, reconfigure / query-before-configure refused named)
  agentts affinity-propagation list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (affinity-propagation trap, PM 2026-12-24p slice 1: list a run's journaled affinity-propagation records — workflows affinityPropagation({name?, op, points?, preference?, damping?, iterations?, probe?}) durable named configure/query/status, exact affinity-propagation message passing over configured points+preference+damping+iterations (clusters/exemplars/largest journaled, clusters exact, bad points/preference/damping/iterations refused named) so an agent clusters scores or embeddings around real exemplar points without fixing k in advance, reproducibly with journaled exemplars, reconfigure / query-before-configure refused named)
  agentts gaussian-process list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (gaussian-process trap, PM 2026-12-24p slice 2: list a run's journaled gaussian-process records — workflows gaussianProcess({name?, op, xs?, ys?, targets?, lengthScale?, noise?, probe?}) durable named configure/query/status, exact Gaussian-process regression (RBF kernel, Cholesky solve) over configured xs+ys+targets+lengthScale+noise (mean/variance/targets journaled, mean exact, bad xs/ys/targets/lengthScale/noise refused named) so an agent predicts metric values at new inputs with calibrated uncertainty, reproducibly with journaled means and variances, reconfigure / query-before-configure refused named)
  agentts birch-clustering list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (birch-clustering trap, PM 2026-12-24p slice 3: list a run's journaled birch-clustering records — workflows birchClustering({name?, op, points?, threshold?, probe?}) durable named configure/query/status, exact BIRCH CF-tree clustering over configured points+threshold (clusters/centroids/largest journaled, clusters exact, bad points/threshold refused named) so an agent summarises a stream of scores or embeddings into clustering features in one pass, reproducibly with journaled centroids, reconfigure / query-before-configure refused named)
  agentts hdbscan list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (hdbscan trap, PM 2026-12-24p slice 4: list a run's journaled hdbscan records — workflows hdbscan({name?, op, points?, minClusterSize?, minSamples?, probe?}) durable named configure/query/status, exact HDBSCAN (mutual reachability, MST, condensed tree, stability selection) over configured points+minClusterSize+minSamples (clusters/labels/noise journaled, clusters exact, bad points/minClusterSize/minSamples refused named) so an agent finds variable-density clusters in scores or embeddings and labels noise points, reproducibly with journaled labels, reconfigure / query-before-configure refused named)
  agentts local-linear-embedding list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (local-linear-embedding trap, PM 2026-12-24p slice 5: list a run's journaled local-linear-embedding records — workflows localLinearEmbedding({name?, op, points?, neighbors?, dimensions?, probe?}) durable named configure/query/status, exact locally linear embedding over configured points+neighbors+dimensions (dimensions/embedding/eigenvalues journaled, dimensions exact, bad points/neighbors/dimensions refused named) so an agent reduces embedding dimensionality while preserving local geometry, reproducibly with journaled coordinates, reconfigure / query-before-configure refused named)
  agentts k-medoids list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (k-medoids trap, PM 2026-12-24p slice 6: list a run's journaled k-medoids records — workflows kMedoids({name?, op, points?, clusters?, iterations?, probe?}) durable named configure/query/status, exact k-medoids (PAM alternate) over configured points+clusters+iterations (clusters/medoids/cost journaled, clusters exact, bad points/clusters/iterations refused named) so an agent clusters scores or embeddings around real representative points robustly, reproducibly with journaled medoids and cost, reconfigure / query-before-configure refused named)
  agentts fuzzy-c-means list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (fuzzy-c-means trap, PM 2026-12-24p slice 7: list a run's journaled fuzzy-c-means records — workflows fuzzyCMeans({name?, op, points?, clusters?, fuzzifier?, iterations?, probe?}) durable named configure/query/status, exact fuzzy c-means over configured points+clusters+fuzzifier+iterations (clusters/centers/objective journaled, clusters exact, bad points/clusters/fuzzifier/iterations refused named) so an agent soft-clusters scores or embeddings with graded membership, reproducibly with journaled centers and objective, reconfigure / query-before-configure refused named)
  agentts optics-clustering list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (optics-clustering trap, PM 2026-12-24q slice 1: list a run's journaled optics-clustering records — workflows opticsClustering({name?, op, points?, epsilon?, minPoints?, probe?}) durable named configure/query/status, exact OPTICS density ordering with epsilon extraction over configured points+epsilon+minPoints (clusters/labels/noise journaled, clusters exact, bad points/epsilon/minPoints refused named) so an agent finds density clusters in scores or embeddings and labels noise points without fixing k in advance, reproducibly with journaled labels, reconfigure / query-before-configure refused named)
  agentts kernel-pca list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (kernel-pca trap, PM 2026-12-24q slice 2: list a run's journaled kernel-pca records — workflows kernelPca({name?, op, points?, gamma?, dimensions?, probe?}) durable named configure/query/status, exact kernel PCA (centered RBF kernel, Jacobi eigendecomposition) over configured points+gamma+dimensions (dimensions/eigenvalues/projection journaled, dimensions exact, bad points/gamma/dimensions refused named) so an agent reduces nonlinear embedding structure to a few coordinates, reproducibly with journaled eigenvalues and projection, reconfigure / query-before-configure refused named)
  agentts non-negative-matrix-factorization list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (non-negative-matrix-factorization trap, PM 2026-12-24q slice 3: list a run's journaled non-negative-matrix-factorization records — workflows nonNegativeMatrixFactorization({name?, op, matrix?, rank?, iterations?, probe?}) durable named configure/query/status, exact non-negative matrix factorization (Lee-Seung multiplicative updates) over configured matrix+rank+iterations (rank/error/factors journaled, rank exact, bad matrix/rank/iterations refused named) so an agent factors count or score matrices into interpretable non-negative parts, reproducibly with journaled factors and reconstruction error, reconfigure / query-before-configure refused named)
  agentts latent-dirichlet-allocation list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (latent-dirichlet-allocation trap, PM 2026-12-24q slice 4: list a run's journaled latent-dirichlet-allocation records — workflows latentDirichletAllocation({name?, op, documents?, topics?, alpha?, beta?, iterations?, seed?, probe?}) durable named configure/query/status, exact latent Dirichlet allocation (collapsed Gibbs sampling, seeded) over configured documents+topics+alpha+beta+iterations+seed (topics/perplexity/counts journaled, topics exact, bad documents/topics/alpha/beta/iterations/seed refused named) so an agent discovers topics in document or outcome counts reproducibly from a seed, with journaled perplexity and per-document topic counts, reconfigure / query-before-configure refused named)
  agentts isomap list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (isomap trap, PM 2026-12-24q slice 5: list a run's journaled isomap records — workflows isomap({name?, op, points?, neighbors?, dimensions?, probe?}) durable named configure/query/status, exact Isomap (kNN graph, Floyd geodesics, classical MDS) over configured points+neighbors+dimensions (dimensions/eigenvalues/embedding journaled, dimensions exact, bad points/neighbors/dimensions refused named) so an agent unfolds manifold embedding structure by geodesic distance, reproducibly with journaled eigenvalues and embedding, reconfigure / query-before-configure refused named)
  agentts diffusion-map list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (diffusion-map trap, PM 2026-12-24q slice 6: list a run's journaled diffusion-map records — workflows diffusionMap({name?, op, points?, bandwidth?, dimensions?, steps?, probe?}) durable named configure/query/status, exact diffusion map (normalized Gaussian kernel eigendecomposition) over configured points+bandwidth+dimensions+steps (dimensions/eigenvalues/embedding journaled, dimensions exact, bad points/bandwidth/dimensions/steps refused named) so an agent embeds scores or embeddings by diffusion geometry, reproducibly with journaled eigenvalues and embedding, reconfigure / query-before-configure refused named)
  agentts truncated-svd list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (truncated-svd trap, PM 2026-12-24q slice 7: list a run's journaled truncated-svd records — workflows truncatedSvd({name?, op, matrix?, rank?, probe?}) durable named configure/query/status, exact truncated SVD (Gram eigendecomposition) over configured matrix+rank (rank/singular/error journaled, rank exact, bad matrix/rank refused named) so an agent compresses score or embedding matrices to a low-rank approximation, reproducibly with journaled singular values and reconstruction error, reconfigure / query-before-configure refused named)
  agentts t-sne list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (t-sne trap, PM 2026-12-24r slice 1: list a run's journaled t-sne records — workflows tSne({name?, op, points?, perplexity?, iterations?, seed?, probe?}) durable named configure/query/status, exact t-SNE (perplexity-calibrated affinities, deterministic seeded init, gradient descent) over configured points+perplexity+iterations+seed (perplexity/kl/embedding journaled, perplexity exact, bad points/perplexity/iterations/seed refused named) so an agent embeds score or embedding clusters in 2D, reproducibly from a seed, with journaled KL divergence and embedding, reconfigure / query-before-configure refused named)
  agentts umap list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (umap trap, PM 2026-12-24r slice 2: list a run's journaled umap records — workflows umap({name?, op, points?, neighbors?, epochs?, seed?, probe?}) durable named configure/query/status, exact UMAP-style fuzzy simplicial set + deterministic seeded gradient embedding over configured points+neighbors+epochs+seed (neighbors/loss/embedding journaled, neighbors exact, bad points/neighbors/epochs/seed refused named) so an agent embeds manifold structure preserving local neighborhoods, reproducibly from a seed, with journaled cross-entropy loss and embedding, reconfigure / query-before-configure refused named)
  agentts self-organizing-map list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (self-organizing-map trap, PM 2026-12-24r slice 3: list a run's journaled self-organizing-map records — workflows selfOrganizingMap({name?, op, points?, gridWidth?, gridHeight?, iterations?, seed?, probe?}) durable named configure/query/status, exact Kohonen self-organizing map training over configured points+gridWidth+gridHeight+iterations+seed (units/error/weights journaled, units exact, bad points/gridWidth/gridHeight/iterations/seed refused named) so an agent maps scores or embeddings onto a topology-preserving grid, reproducibly from a seed, with journaled quantization error and unit weights, reconfigure / query-before-configure refused named)
  agentts independent-component-analysis list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (independent-component-analysis trap, PM 2026-12-24r slice 4: list a run's journaled independent-component-analysis records — workflows independentComponentAnalysis({name?, op, matrix?, components?, iterations?, probe?}) durable named configure/query/status, exact FastICA (whitening, tanh contrast, symmetric decorrelation) over configured matrix+components+iterations (components/contrast/sources journaled, components exact, bad matrix/components/iterations refused named) so an agent separates mixed signal sources into independent components, reproducibly with journaled contrast and source signals, reconfigure / query-before-configure refused named)
  agentts linear-discriminant-analysis list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (linear-discriminant-analysis trap, PM 2026-12-24r slice 5: list a run's journaled linear-discriminant-analysis records — workflows linearDiscriminantAnalysis({name?, op, points?, labels?, dimensions?, probe?}) durable named configure/query/status, exact Fisher linear discriminant analysis (within/between scatter, generalized eigendecomposition) over configured points+labels+dimensions (dimensions/eigenvalues/projection journaled, dimensions exact, bad points/labels/dimensions refused named) so an agent projects labeled outcomes onto maximally separating axes, reproducibly with journaled eigenvalues and projection, reconfigure / query-before-configure refused named)
  agentts elastic-net list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (elastic-net trap, PM 2026-12-24r slice 6: list a run's journaled elastic-net records — workflows elasticNet({name?, op, matrix?, targets?, lambda?, alpha?, iterations?, probe?}) durable named configure/query/status, exact elastic-net coordinate descent over configured matrix+targets+lambda+alpha+iterations (lambda/weights/error journaled, lambda exact, bad matrix/targets/lambda/alpha/iterations refused named) so an agent fits sparse-stable regression weights, reproducibly with journaled weights and root-mean-square error, reconfigure / query-before-configure refused named)
  agentts cox-proportional-hazards list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (cox-proportional-hazards trap, PM 2026-12-24r slice 7: list a run's journaled cox-proportional-hazards records — workflows coxProportionalHazards({name?, op, times?, events?, covariates?, iterations?, probe?}) durable named configure/query/status, exact Cox proportional-hazards partial-likelihood Newton fit over configured times+events+covariates+iterations (subjects/coefficients/hazard/loglik journaled, subjects exact, bad times/events/covariates/iterations refused named) so an agent estimates hazard ratios for time-to-failure outcomes, reproducibly with journaled coefficients, hazard ratios and log partial likelihood, reconfigure / query-before-configure refused named)
  agentts metropolis-hastings list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (metropolis-hastings trap, PM 2026-12-24s slice 1: list a run's journaled metropolis-hastings records — workflows metropolisHastings({name?, op, means?, sds?, weights?, proposal?, iterations?, seed?, probe?}) durable named configure/query/status, exact Metropolis-Hastings MCMC (Gaussian-mixture target, seeded random-walk proposals, burn-in) over configured means+sds+weights+proposal+iterations+seed (draws/accepted/mean/sd journaled, draws exact, bad means/sds/weights/proposal/iterations/seed refused named) so an agent estimates posterior expectations from a mixture target, reproducibly with journaled accepted rate, posterior mean and standard deviation, reconfigure / query-before-configure refused named)
  agentts multidimensional-scaling list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (multidimensional-scaling trap, PM 2026-12-24s slice 2: list a run's journaled multidimensional-scaling records — workflows multidimensionalScaling({name?, op, points?, dimensions?, probe?}) durable named configure/query/status, exact classical multidimensional scaling (double-centered distances, Jacobi eigendecomposition) over configured points+dimensions (dimensions/eigenvalues/stress/embedding journaled, dimensions exact, bad points/dimensions refused named) so an agent embeds dissimilarity structure in low dimensions, reproducibly with journaled eigenvalues, stress and embedding coordinates, reconfigure / query-before-configure refused named)
  agentts quantile-regression list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (quantile-regression trap, PM 2026-12-24s slice 3: list a run's journaled quantile-regression records — workflows quantileRegression({name?, op, matrix?, targets?, tau?, iterations?, probe?}) durable named configure/query/status, exact quantile regression (pinball loss, iteratively reweighted least squares) over configured matrix+targets+tau+iterations (tau/weights/loss journaled, tau exact, bad matrix/targets/tau/iterations refused named) so an agent fits conditional-quantile weights robust to outliers, reproducibly with journaled weights and mean pinball loss, reconfigure / query-before-configure refused named)
  agentts monte-carlo-tree-search list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (monte-carlo-tree-search trap, PM 2026-12-24s slice 4: list a run's journaled monte-carlo-tree-search records — workflows monteCarloTreeSearch({name?, op, children?, values?, exploration?, iterations?, seed?, probe?}) durable named configure/query/status, exact UCT Monte Carlo tree search (seeded rollouts) over configured children+values+exploration+iterations+seed (iterations/best/visits/values journaled, iterations exact, bad children/values/exploration/iterations/seed refused named) so an agent picks the best planning move from a game tree, reproducibly with journaled best move, root-child visits and mean values, reconfigure / query-before-configure refused named)
  agentts bayesian-optimization list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (bayesian-optimization trap, PM 2026-12-24s slice 5: list a run's journaled bayesian-optimization records — workflows bayesianOptimization({name?, op, candidates?, values?, observed?, lengthscale?, iterations?, probe?}) durable named configure/query/status, exact Bayesian optimization (GP posterior, expected-improvement acquisition) over configured candidates+values+observed+lengthscale+iterations (iterations/best/bestvalue/chosen journaled, iterations exact, bad candidates/values/observed/lengthscale/iterations refused named) so an agent chooses the next expensive evaluation, reproducibly with journaled best candidate, best value and chosen sequence, reconfigure / query-before-configure refused named)
  agentts kolmogorov-smirnov list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (kolmogorov-smirnov trap, PM 2026-12-24s slice 6: list a run's journaled kolmogorov-smirnov records — workflows kolmogorovSmirnov({name?, op, sampleA?, sampleB?, probe?}) durable named configure/query/status, exact two-sample Kolmogorov-Smirnov test (ECDF statistic, asymptotic p-value) over configured sampleA+sampleB (sizes/statistic/pvalue/critical journaled, sizes exact, bad sampleA/sampleB refused named) so an agent tests whether two outcome distributions differ, reproducibly with journaled statistic, p-value and critical value, reconfigure / query-before-configure refused named)
  agentts word2vec list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (word2vec trap, PM 2026-12-24s slice 7: list a run's journaled word2vec records — workflows word2vec({name?, op, corpus?, window?, dimensions?, negatives?, iterations?, seed?, probe?}) durable named configure/query/status, exact word2vec skip-gram negative sampling (seeded SGD) over configured corpus+window+dimensions+negatives+iterations+seed (vocabulary/loss/norm/similarity journaled, vocabulary exact, bad corpus/window/dimensions/negatives/iterations/seed refused named) so an agent learns token embeddings from a corpus, reproducibly with journaled mean loss, embedding norm and nearest-neighbor similarity, reconfigure / query-before-configure refused named)
  agentts fisher-exact list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (fisher-exact trap, PM 2026-12-24t slice 1: list a run's journaled fisher-exact records — workflows fisherExact({name?, op, a?, b?, c?, d?, probe?}) durable named configure/query/status, exact Fisher exact test (hypergeometric recurrence, two-sided p-value, odds and risk ratios) over configured a+b+c+d (total/oddsratio/pvalue/riskratio journaled, total exact, bad a/b/c/d refused named) so an agent tests whether a 2x2 outcome table shows association, reproducibly with journaled odds ratio, p-value and risk ratio, reconfigure / query-before-configure refused named)
  agentts one-way-anova list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (one-way-anova trap, PM 2026-12-24t slice 2: list a run's journaled one-way-anova records — workflows oneWayAnova({name?, op, groups?, alpha?, probe?}) durable named configure/query/status, exact one-way ANOVA (F statistic, incomplete-beta p-value, eta-squared) over configured groups+alpha (groups/f/pvalue/eta/significant journaled, groups exact, bad groups/alpha refused named) so an agent tests whether group outcome means differ, reproducibly with journaled F statistic, p-value and eta-squared, reconfigure / query-before-configure refused named)
  agentts quadratic-discriminant-analysis list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (quadratic-discriminant-analysis trap, PM 2026-12-24t slice 3: list a run's journaled quadratic-discriminant-analysis records — workflows quadraticDiscriminantAnalysis({name?, op, points?, labels?, target?, regularization?, probe?}) durable named configure/query/status, exact quadratic discriminant analysis (per-class Gaussian covariance, log-determinant and Mahalanobis scores) over configured points+labels+target+regularization (classes/predicted/margin/score journaled, classes exact, bad points/labels/target/regularization refused named) so an agent classifies a target with class-specific covariance, reproducibly with journaled predicted label, margin and score, reconfigure / query-before-configure refused named)
  agentts matrix-completion list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (matrix-completion trap, PM 2026-12-24t slice 4: list a run's journaled matrix-completion records — workflows matrixCompletion({name?, op, ratings?, rank?, lambda?, iterations?, seed?, probe?}) durable named configure/query/status, exact matrix completion (seeded factor init, ridge-regularized alternating least squares) over configured ratings+rank+lambda+iterations+seed (observed/rmse/mean/norm journaled, observed exact, bad ratings/rank/lambda/iterations/seed refused named) so an agent fills missing rating or score entries, reproducibly with journaled reconstruction RMSE, missing-entry mean and factor norm, reconfigure / query-before-configure refused named)
  agentts label-propagation list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (label-propagation trap, PM 2026-12-24t slice 5: list a run's journaled label-propagation records — workflows labelPropagation({name?, op, adjacency?, labels?, alpha?, iterations?, probe?}) durable named configure/query/status, exact graph label propagation (row-normalized adjacency, clamped soft labels) over configured adjacency+labels+alpha+iterations (nodes/labeled/confidence/entropy/predictions journaled, nodes exact, bad adjacency/labels/alpha/iterations refused named) so an agent spreads known labels over a dependency graph, reproducibly with journaled confidence, entropy and predicted labels, reconfigure / query-before-configure refused named)
  agentts cma-es list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (cma-es trap, PM 2026-12-24t slice 6: list a run's journaled cma-es records — workflows cmaEs({name?, op, weights?, mean?, sigma?, population?, iterations?, seed?, probe?}) durable named configure/query/status, exact sep-CMA-ES (diagonal covariance, weighted recombination, evolution paths, seeded) over configured weights+mean+sigma+population+iterations+seed (dimensions/best/objective/sigma journaled, dimensions exact, bad weights/mean/sigma/population/iterations/seed refused named) so an agent optimizes a weighted quadratic objective, reproducibly from a seed with journaled best objective, mean objective and step size, reconfigure / query-before-configure refused named)
  agentts smote list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (smote trap, PM 2026-12-24t slice 7: list a run's journaled smote records — workflows smote({name?, op, points?, labels?, neighbors?, count?, seed?, probe?}) durable named configure/query/status, exact SMOTE oversampling (seeded minority kNN interpolation) over configured points+labels+neighbors+count+seed (minority/synthetic/distance/balance journaled, minority exact, bad points/labels/neighbors/count/seed refused named) so an agent balances imbalanced outcome classes, reproducibly from a seed with journaled synthetic count, mean interpolation distance and class balance, reconfigure / query-before-configure refused named)
  agentts student-t-test list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (student-t-test trap, PM 2026-12-24u slice 1: list a run's journaled student-t-test records — workflows studentTTest({name?, op, first?, second?, alpha?, probe?}) durable named configure/query/status, exact pooled two-sample Student t-test (t statistic, degrees of freedom, mean difference, incomplete-beta p-value) over configured first+second+alpha (observations/statistic/degrees/difference/pvalue/significant journaled, observations exact, bad first/second/alpha refused named) so an agent tests whether two strategy outcome means differ, reproducibly with journaled statistic and p-value, reconfigure / query-before-configure refused named)
  agentts kruskal-wallis list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (kruskal-wallis trap, PM 2026-12-24u slice 2: list a run's journaled kruskal-wallis records — workflows kruskalWallis({name?, op, groups?, alpha?, probe?}) durable named configure/query/status, exact Kruskal-Wallis H test (average ranks, tie correction, chi-square p-value) over configured groups+alpha (observations/statistic/degrees/pvalue/correction/significant journaled, observations exact, bad groups/alpha refused named) so an agent compares 3+ outcome groups without assuming normality, reproducibly with journaled statistic and p-value, reconfigure / query-before-configure refused named)
  agentts friedman-test list <runId> [--name NAME] [--json] [--namespace NAME] [--state-dir DIR] (friedman-test trap, PM 2026-12-24u slice 3: list a run's journaled friedman-test records — workflows friedmanTest({name?, op, blocks?, alpha?, probe?}) durable named configure/query/status, exact Friedman test (within-block ranks, tie correction, chi-square p-value) over configured blocks+alpha (blocks/statistic/degrees/pvalue/significant journaled, blocks exact, bad blocks/alpha refused named) so an agent compares treatments across matched blocks, reproducibly with journaled statistic and p-value, reconfigure / query-before-configure refused named)
  agentts feedback give <runId> --rating N [--comment C] [--by NAME] [--namespace NAME] [--state-dir DIR] (feedback trap, PM 2026-12-23c slice 6: answer a run parked at feedback({output, prompt?, minRating?, maxRating?}) — rating validated against the declared scale before anything queues, wrong rating refused named run stays held, then queue run resumes it with the rating/comment journaled against the output hash)
  agentts feedback list <runId> [--json] [--namespace NAME] [--state-dir DIR] (pending + recorded feedback for a run, from its journal)
  (--namespace NAME on any verb — or $AGENTTS_NAMESPACE — operates inside that namespace: runs/artifacts/store/environments/rules/schedules/assets/inbox/search are scoped to it, queue run drives only its runs, and another namespace's runId answers exactly like an unknown runId — no cross-see, no cross-cancel. Children/forks/replays/continue-as-new/triggered runs inherit the namespace; concurrency groups + idempotency keys are per-namespace; runIds stay globally unique. A namespace registered with a token additionally requires --namespace-token TOKEN or $AGENTTS_NAMESPACE_TOKEN on every verb operating in it — missing/wrong refused named; a tokenless namespace needs none, exactly as before)
  agentts inbox [--json] [--state-dir DIR] (parked-decision inbox: held runs waiting on a decision, oldest first with age + context + resume verb; exit 2 while parked, 0 empty)
  agentts inbox resume <runId> [answer-json] [--max-tokens N] [--max-wall-ms N] [--state-dir DIR] (resume one parked decision via its validated path — gate/signal answer, cost-cap raise, token-budget release, heartbeat-timeout park re-queued for a fresh attempt; then queue run)
  agentts inbox cancel <runId> [--reason R] [--launched-by SESSION | --owner SESSION] [--state-dir DIR] (cancel a parked run only)
  agentts state <runId> [--state-dir DIR] (show the run's published state document + editability + edit history as JSON; exit 2 while held/editable)
  agentts state edit <runId> '<patch-json>' [--by NAME] [--state-dir DIR] (state-edit at gate: edit a HELD run's state before resume — value sets a key, null deletes; diff journaled before/after, run stays held exit 2, resumed getRunState() and bound snapshot locals (bindRunState) observe it in place; non-held/malformed/secret-named/no-op/cross-namespace refused named, nothing journaled; workflows publish with setRunState/getRunState/bindRunState)
  agentts fork <runId> --at-trap N [--as ID] [--state-dir DIR] (fork-from-trap: branch at trap ordinal N, replaying recorded answers before N and dispatching fresh from N; default id <runId>-fork-at-N; refusals named, nothing enqueued; then queue run)
  agentts replay <runId> [--workflow PATH] [--adapter NAME] [--as ID] [--state-dir DIR] (replay/eval: re-execute a settled recorded run from trap 0, same input, fresh dispatches — --workflow new prompt/code, --adapter new model, omitted both = recorded code + source adapter; default id <runId>-replay; refusals named, nothing enqueued; then queue run)
  agentts replay diff <runId> <replayId> [--state-dir DIR] (score a replay vs its recorded source: per-trap diff named, first divergence, trap score, status/output; exit 0 identical, 2 differs, 1 refusal)
  agentts from-chat '<instruction-json>' [--as ID] [--instruction-file FILE] [--launched-by SESSION] [--owner SESSION] [--keep] [--max-tokens N] [--max-wall-ms N] [--state-dir DIR] (workflow-from-chat: structured instruction {"title","steps":[exec|decide|gate|sleep]} compiles deterministically to a content-addressed workflow + gated first run suspending at chat-approve before any step; approve via signal/inbox, then queue run; refusals named, nothing enqueued)
  agentts run <workflow> --max-tokens N --max-wall-ms N [...] (run-level cost budget: per-run cap; crossing dispatch refused named, run parks held with usage)
  agentts run <workflow> --concurrency-group G [--cancel-in-progress] [...] (concurrency groups: with --cancel-in-progress the submit atomically cancels every older queued/running/held run in group G, named; without it the run queues behind them; cancel-in-progress without a group refused named)
  agentts run <workflow> --idempotency-key K [...] (idempotent submit: same key + same request returns the existing run named as a duplicate, nothing enqueued, in any status; same key + different request or a garbage key refused named)
  agentts run <workflow> --search-attr key=value [--search-attr attempt:=2] [...] (search attributes, slice 19: typed key-values indexing the run — key=value string, key:=<json> typed; upsertSearchAttributes in-workflow, inherited by continue-as-new successors; garbage refused named)
  agentts search [--attr key=value] [--attr attempt:=2] [--status S] [--workflow W] [--min-cost N] [--max-cost N] [--older-than 1h] [--younger-than 30s] [--limit N] [--json] [--state-dir DIR] (visibility query over runs: search attributes AND indexed status/workflow/recorded-token-cost/age, predicates exact match, lists contain, unknown cost excluded by cost bounds never 0, namespace-scoped, empty result explicit; versioning patched()/getVersion() + continueAsNew({input}) in workflows — query lists markers/attributes/continuation)
  agentts automation add <name> --on <event> --run <workflow> [--input JSON|--input-file FILE] [--match-run-id ID] [--match-workflow PATH] [--adapter NAME] [--keep] [--state-dir DIR] (event-bus automations: a lifecycle event — run-submitted|workflow-completed (done)|workflow-failed|gate-held|gate-answered|cost-budget-parked|timer-fired|run-cancelled — starts the rule workflow synchronously, no polling; input {{runId}}/{{event}}/{{workflow}}/{{status}} substituted; deterministic triggered runId, chains depth-capped; refusals named, nothing written)
  agentts automation list [--json] [--state-dir DIR]
  agentts automation remove|enable|disable <name> [--state-dir DIR]
  agentts asset add <name> --watch <data-file> --run <workflow> [--every 30s|15m|1h|1d] [--input JSON|--input-file FILE] [--adapter NAME] [--owner SESSION] [--keep] [--state-dir DIR] (asset-triggered runs + backfill: a content-hash change on the watched file starts the workflow exactly once — detected cross-shift by asset check or the check queue run does before driving; --every partitions time into epoch-aligned intervals and missed intervals backfill one named run each; input {{asset}}/{{watchPath}}/{{hash}}/{{previousHash}}/{{kind}}/{{intervalStart}}/{{intervalEnd}} substituted; refusals named, nothing written)
  agentts asset list [--json] [--state-dir DIR]
  agentts asset check [<name>] [--json] [--state-dir DIR] (change starts once, missed intervals backfill named, unchanged starts nothing; failures named exit 1; then queue run)
  agentts asset backfill <name> --from ISO --to ISO [--json] [--state-dir DIR] (one deterministic run per partition interval in [from,to); already-materialized skipped named; unaligned/over-cap refused named, nothing started)
  agentts asset remove|enable|disable <name> [--state-dir DIR]
  agentts pool add <name> --limit N [--rate N --per 30s|15m|1h|1d] [--workflow PATH] [--state-dir DIR] (concurrency pools + rate limits: at most N active running+held runs, at most --rate first starts per --per window; --workflow binds a workflow type whose submits join automatically; excess queues FIFO named poolWait, rate-capped start refused named and stays queued)
  agentts pool list [--json] [--state-dir DIR]
  agentts pool remove|enable|disable <name> [--state-dir DIR] (remove refused while live runs reference it; disable pauses new starts, queued runs wait named)
  agentts run <workflow> --pool NAME [...] (join a concurrency pool explicitly; a type-bound pool joins automatically without the flag)
  agentts webhook add <name> --run <workflow> [--event-type T] [--require field:type,...] [--input JSON|--input-file FILE] [--secret-env HOST_VAR] [--adapter NAME] [--owner SESSION] [--keep] [--state-dir DIR] (webhook triggers: external delivery validates payload + optional HMAC signature and starts the workflow exactly once per event id; duplicate named, conflict/bad payload refused named)
  agentts webhook list [--json] [--state-dir DIR]
  agentts webhook deliver <name> '<payload-json>' [--payload-file FILE] [--event-id ID] [--signature HEX] [--state-dir DIR] (deliver one external event; then queue run)
  agentts webhook remove|enable|disable <name> [--state-dir DIR]
  agentts run <workflow> --deadline <ISO>|--deadline-in 30m [--warn-before 5m] [...] (deadline-forecast: ETA from profiler rates, at-risk/forecast-miss alert fires pre-miss)
  agentts run <workflow> --durability sync|async [...] (durability modes: sync is the default — journal written as it happens, flushed at every suspension/end, a driver kill loses no recorded step; async batches journal records in driver memory, flushed at the batch bound/end/clean driver exit — clean exit loses nothing, a driver kill may lose the unflushed tail and recovery restarts from the input reusing recorded answers, named in the journal; children/forks/replays/continue-as-new inherit the mode; unknown mode or the flag on any other verb refused named)
  agentts workflow publish <name@version> <workflow.ts> [--input-schema JSON|--input-schema-file FILE] [--output-schema JSON|--output-schema-file FILE] [--registry-dir DIR] [--state-dir DIR] (reusable versioned workflows, next-slices 2026-12-23 slice 7: publish under an immutable pinned ref — source snapshot content-addressed in the registry, declared schemas become the typed contract, re-publish same content idempotent, different content refused named; bare name/@latest unpinned refused named)
  agentts workflow list [--json] [--registry-dir DIR] [--state-dir DIR] (published refs in this namespace)
  agentts workflow show <name@version> [--registry-dir DIR] [--state-dir DIR] (one published ref + contract as JSON; unpinned/unknown/corrupt refused named)
  agentts run --ref <name@version> [--registry-dir DIR] [...] (submit by pinned ref, across repos via a shared --registry-dir; declared input schema checked at submit nothing enqueued on mismatch, declared output schema checked at settle named failure; in-workflow run({workflow:"ref:name@version"}) calls the same way; --registry-dir alone on run records the shared registry for ref: children)
  agentts deadline <runId> [--deadline <ISO>|--deadline-in 30m] [--warn-before 5m] [--clear] [--state-dir DIR] (show/set/clear a live run's deadline)
  agentts forecast [<runId>] [--json] [--state-dir DIR] (ETA vs deadline from profiler rates; unknown named with no history)
  agentts forecast check [--json] [--state-dir DIR] (fire due deadline alerts; exit 2 while any live run is at risk)
  agentts budget <runId> [--max-tokens N] [--max-wall-ms N] [--state-dir DIR] (show/set/raise a run's cost cap + usage as JSON; parked run re-queues only when it fits, else exit 2 still parked)
  agentts deliver-result <runId> [--state-dir DIR]
  agentts deliveries [--state-dir DIR] [--json]
  agentts escalate '<json>' [--state-dir DIR]
  agentts watchdog [--state-dir DIR] [--stale-minutes N] [--json]
  agentts status <runId> [--state-dir DIR]
  agentts timeline <runId> [--state-dir DIR] (plain-words timeline: steps/durations/retries/failures in recorded order; slice 21, CLI only — no timeline UI)
  agentts queue list [--state-dir DIR]
  agentts queue run [--state-dir DIR]
  agentts queue repair [--force] [--state-dir DIR]
  agentts sync-task <taskId> <runId> [--state-dir DIR] [--backend linear|local]
  agentts admit [--state-dir DIR] [--backend linear|local] [--wip N] [--map FILE] [--workflow PATH] [--dry-run]
  agentts cost-model [--state-dir DIR]
  agentts profile <runId> [--state-dir DIR] [--format text|html] [--journal FILE] [--out FILE]
  agentts worker serve [--port N] [--state-dir DIR] [--lease-ms N] [--max-attempts N] [--affinity-hold-ms N] [--affinity-ttl-ms N] [--max-pool-size N] [--max-cpu-slots N] [--max-decisions-per-sec N] [--max-tokens-per-hour N] [--dispatch-aging-ms N] [--workers-config FILE]
  (BRA-111: --workers-config / AGENTTS_WORKERS_CONFIG on the server registers worker scripts on the driver Host's DirectAdapters, so runs submitted with --adapter direct + a workers-config keep their workers through the queue drive; a missing/bad file fails the drive loudly with 500.)
  agentts worker status [--namespace NAME] [--server URL]
  agentts worker cancel <jobId> [--reason R] [--namespace NAME] [--server URL]
  agentts worker get-job --worker-id W [--namespace NAME] [--server URL]
  agentts worker complete-job --job-id J --worker-id W (--result JSON | --result-file F | --error MSG) [--files-dir D] [--server URL]
  agentts version
  agentts snapshot convert --state-dir DIR --run-id ID --dquickts TREE --new-sig-snap SNAP [--durablets-c PATH]
  (BRA-134: convert a suspended run's snapshot to a new dquickts engine build and rewrite the state dir under the new engine version + format identity; exit 2 with CONVERT REFUSED: on a converter refusal, no output and no state touched; an already-converted snapshot is reported, not rewritten)`);
  process.exit(1);
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
}
function has(args: string[], name: string): boolean {
  return args.includes(name);
}

function stateDir(args: string[]): string {
  return flag(args, "--state-dir") ?? process.env.AGENTTS_STATE_DIR ?? path.join(process.cwd(), ".agentts-state");
}

/** The caller's namespace (backlog slice 20): --namespace
 * wins, $AGENTTS_NAMESPACE is the ambient form a project's
 * lead session sets once, absent = the default namespace.
 * Flag discipline: given twice or without a value refuses
 * named before any Host exists — a silently-picked first
 * value could submit into the wrong project. The name
 * itself (syntax + registered) is validated by the Host
 * constructor, fail-closed. */
function namespaceArg(args: string[]): string | undefined {
  const count = args.filter((a) => a === "--namespace").length;
  if (count > 1) {
    console.error(`namespace refused: --namespace given ${count} times — give it once; nothing done`);
    process.exit(1);
  }
  if (count === 1) {
    const value = flag(args, "--namespace");
    if (value === undefined || value.startsWith("--")) {
      console.error(`namespace refused: --namespace needs a namespace name value — nothing done`);
      process.exit(1);
    }
    return value;
  }
  return process.env.AGENTTS_NAMESPACE ?? undefined;
}

/** The caller's namespace token (namespace-auth slice):
 * --namespace-token wins, $AGENTTS_NAMESPACE_TOKEN is the
 * ambient form (preferred — argv is visible in ps).
 * Flag discipline matches --namespace: given twice or
 * without a value refuses named, and the refusal never
 * echoes a presented value. Whether a token is REQUIRED
 * (and whether it matches) is the Host/server's check —
 * a tokenless namespace ignores a presented token. */
function namespaceTokenArg(args: string[]): string | undefined {
  const count = args.filter((a) => a === "--namespace-token").length;
  if (count > 1) {
    console.error(`namespace auth refused: --namespace-token given ${count} times — give it once; nothing done`);
    process.exit(1);
  }
  if (count === 1) {
    const value = flag(args, "--namespace-token");
    if (value === undefined || value.startsWith("--")) {
      console.error(`namespace auth refused: --namespace-token needs a token value — nothing done`);
      process.exit(1);
    }
    return value;
  }
  return process.env.AGENTTS_NAMESPACE_TOKEN ?? undefined;
}

/** Header form of the presented token for worker-server
 * calls from the CLI (namespace-auth slice). */
function namespaceTokenHeaders(args: string[]): Record<string, string> | undefined {
  const token = namespaceTokenArg(args);
  return token ? { "x-agentts-namespace-token": token } : undefined;
}

/** Read a JSON config file (workers config / mock answers). A
 * missing file or bad JSON exits loudly — a config that silently
 * did not load would make jobs fail for the wrong reason. */
function readJsonConfig(file: string, what: string): Record<string, unknown> {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    console.error(`${what}: cannot read ${file}`);
    process.exit(1);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw!);
  } catch (e) {
    console.error(`${what}: ${file} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    console.error(`${what}: ${file} must be a JSON object { spec: ... }`);
    process.exit(1);
  }
  return parsed as Record<string, unknown>;
}

/** Every Host this CLI process built (slice 6): main's
 * finally flushes their async journal buffers, so a clean
 * CLI exit — submit, cancel, state edit, gate answer, queue
 * run — never strands a buffered record in a dead process. */
const cliHosts = new Set<Host>();

async function makeHost(args: string[]): Promise<Host> {
  // Production default (Brandon, Nov 16, 2026 — smoke-test finding 1):
  // runs submitted to the production state dir execute for real (the
  // direct adapter) by default. The mock adapter's canned exec results
  // silently fake success, so a production submit that forgets
  // --adapter must not fake it. Tests and scratch state dirs keep the
  // mock default. An explicit --adapter always wins over this default.
  // The default adapter is one rule, shared with the worker server's
  // driver endpoints (defaultAdapterName, src/host.ts) — direct on
  // the production state dir, mock elsewhere.
  const adapterName =
    flag(args, "--adapter") ?? defaultAdapterName(stateDir(args));
  const clock = (flag(args, "--clock") ?? "virtual") as "virtual" | "real";
  if (clock !== "virtual" && clock !== "real") {
    console.error(`unknown clock mode "${clock}" (virtual|real)`);
    process.exit(1);
  }
  const gates = (flag(args, "--gates") ?? "auto") as "auto" | "hold";
  // The muse adapter auto-starts its queue server in this state dir
  // when none is running; resolve it before the adapter is built so
  // the server and the host share one state dir by construction.
  if (!process.env.AGENTTS_STATE_DIR) process.env.AGENTTS_STATE_DIR = stateDir(args);
  let adapter;
  if (adapterName === "mock") adapter = new MockAdapter({ gates });
  else if (adapterName === "direct") adapter = new DirectAdapter();
  else adapter = await Host.loadAdapter(adapterName);
  // BRA-56 fix: a CLI/env way to register workers for new job specs.
  // --workers-config { spec: scriptPath } on the direct adapter;
  // --mock-answers { spec: value } as canned job answers on the mock
  // adapter. A missing file or bad JSON is a loud error, never a
  // silent skip — an unregistered spec must still fail loudly.
  // BRA-111: the config is parsed once (loadWorkersConfig, shared
  // with the worker server's driver host) and carried on the Host,
  // which applies it to its own adapter AND to every fresh
  // DirectAdapter it loads for a queued entry — so a run submitted
  // with --adapter direct + a workers-config keeps its workers no
  // matter which process drives it.
  const workersConfigPath = flag(args, "--workers-config") ?? process.env.AGENTTS_WORKERS_CONFIG;
  let workersConfig: Record<string, string> | undefined;
  if (workersConfigPath) {
    if (!(adapter instanceof DirectAdapter)) {
      console.error(`--workers-config applies to the direct adapter, not "${adapterName}"`);
      process.exit(1);
    }
    try {
      workersConfig = loadWorkersConfig(workersConfigPath);
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(1);
    }
  }
  const mockAnswersPath = flag(args, "--mock-answers") ?? process.env.AGENTTS_MOCK_ANSWERS;
  if (mockAnswersPath) {
    if (!(adapter instanceof MockAdapter)) {
      console.error(`--mock-answers applies to the mock adapter, not "${adapterName}"`);
      process.exit(1);
    }
    const answers = readJsonConfig(mockAnswersPath, "mock answers");
    adapter.setCanned("job", (_type, arg) => {
      const spec = arg?.spec;
      if (typeof spec === "string" && spec in answers) return { value: answers[spec] };
      return undefined;
    });
  }
  // BRA-54: the mock adapter's canned decide {choice:"a"} cannot
  // answer revise/keep/converged questions, so the CLI mock path
  // could not drive decide-heavy workflows (the JudgeFixLoop
  // workflow looped 6 times unconverged, mean stuck at 0.55). Wire
  // the local decision model in by default — a queued or setCanned
  // answer still wins, since the adapter consults those first.
  if (adapter instanceof MockAdapter) {
    adapter.setCanned("decide", (_type, arg) => ({ value: decideLocal(arg.question, arg.options) }));
  }
  const host = new Host({ stateDir: stateDir(args), adapter, clock, workersConfig, namespace: namespaceArg(args), namespaceToken: namespaceTokenArg(args) });
  cliHosts.add(host);
  return host;
}

/** BRA-112: materialize a stdin workflow source under the cwd so its
 * relative imports resolve from a real file path. Content-addressed
 * (.agentts-scratch/inline/<sha256[0:16]>.ts): an identical re-submit
 * reuses the same file, and nothing is ever deleted — the file
 * persists in scratch (ephemeral by convention) and the frozen copy
 * is the durable, auditable record. The file lives under the cwd
 * (NOT the state dir) because the file's directory is the
 * import-resolution base. Note the base is the materialized file's
 * directory, .agentts-scratch/inline/ — not the cwd root — so a
 * one-shot reaching the repo tree writes ../../workflows/... . */
function materializeInlineWorkflow(source: string): string {
  const hash = createHash("sha256").update(source).digest("hex").slice(0, 16);
  const dir = path.resolve(".agentts-scratch", "inline");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${hash}.ts`);
  if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== source) {
    fs.writeFileSync(file, source);
  }
  return file;
}

/** Submit a workflow + input: gate + extract + validate the input,
 * enqueue, print the runId immediately. --wait is a blocking fetch
 * on that SAME path (submit, then `queue run`, then result) — NOT a
 * separate in-process drive mode. There is no in-process drive mode
 * anymore. Input comes from --input-file (a JSON file) or --input
 * (inline JSON); giving both is refused. */
async function cmdRun(args: string[]): Promise<number> {
  // Slice 7: --ref <name@version> submits a published
  // workflow by pinned ref (no workflow path positional);
  // --registry-dir names the shared registry (with --ref,
  // or alone to record it for ref: children). Flag
  // discipline matches the other submit flags: duplicated
  // or missing-value refused named, nothing submitted. The
  // ref itself (pinned? published?) is the host's verdict.
  let workflowRef: string | undefined;
  let registryDir: string | undefined;
  for (const flagName of ["--ref", "--registry-dir"] as const) {
    const count = args.filter((a) => a === flagName).length;
    if (count > 1) {
      console.error(`workflow ref refused: ${flagName} given ${count} times — give it once; nothing submitted`);
      return 1;
    }
    const value = flag(args, flagName);
    if (count === 1 && (value === undefined || value.startsWith("--"))) {
      console.error(`workflow ref refused: ${flagName} needs a value — nothing submitted`);
      return 1;
    }
    if (flagName === "--ref") workflowRef = value;
    else registryDir = value;
  }
  let workflow = args[0];
  if (workflowRef !== undefined) {
    if (workflow !== undefined && !workflow.startsWith("--")) {
      console.error(
        `workflow ref refused: --ref ${JSON.stringify(workflowRef)} and workflow path ${JSON.stringify(workflow)} conflict — submit by pinned ref or by path, not both; nothing submitted`,
      );
      return 1;
    }
    workflow = "";
  }
  if (!workflow && workflowRef === undefined) usage();
  // BRA-112: "-" reads the workflow source from stdin (Unix
  // convention). A TTY with no piped input is a loud error, not a
  // silent block waiting for EOF; empty stdin is a loud error too.
  const explicitRunId = flag(args, "--run-id");
  let runId = explicitRunId;
  if (workflow === "-") {
    if (process.stdin.isTTY) {
      console.error(`agentts run - reads the workflow from stdin: pipe the source in (heredoc or here-string), do not run it on a terminal`);
      return 1;
    }
    const source = await Bun.stdin.text();
    if (!source.trim()) {
      console.error(`agentts run -: no workflow source on stdin (empty input)`);
      return 1;
    }
    try {
      workflow = materializeInlineWorkflow(source);
    } catch (e) {
      console.error(`agentts run -: could not materialize the stdin workflow: ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
    runId ??= `run-inline-${Date.now()}`;
  }
  runId ??=
    workflowRef !== undefined
      ? `run-${workflowRef.split("@")[0].replace(/[^A-Za-z0-9_-]+/g, "-")}-${Date.now()}`
      : `run-${path.basename(workflow, ".ts")}-${Date.now()}`;
  const taskId = flag(args, "--task");
  // BRA-211: the launching session (provenance) and the owning
  // session (the one that executes and drives the run). Flags win,
  // $AGENTTS_LAUNCHED_BY / $AGENTTS_OWNER are the fallbacks (a lead's
  // long-lived worker sets them once); absent = legacy, nothing
  // recorded. The engine records the owner as given and does not
  // validate lead-ness — the launcher names a lead as owner.
  const launchedBy = flag(args, "--launched-by") ?? process.env.AGENTTS_LAUNCHED_BY ?? undefined;
  const owner = flag(args, "--owner") ?? process.env.AGENTTS_OWNER ?? undefined;
  // BRA-178: --keep marks the run kept past GC — a kept run is
  // never collected, at any age. Default false (absent = not kept).
  const keep = has(args, "--keep");
  // Run-level cost budget (backlog slice 4): --max-tokens /
  // --max-wall-ms, positive integers. A garbage cap is refused
  // named here, before submit — never silently dropped.
  const costBudget: { maxTokens?: number; maxWallMs?: number } = {};
  for (const [flagName, key] of [["--max-tokens", "maxTokens"], ["--max-wall-ms", "maxWallMs"]] as const) {
    const raw = flag(args, flagName);
    if (raw === undefined) continue;
    if (!/^\d+$/.test(raw) || Number(raw) <= 0) {
      console.error(`cost-budget refused: ${flagName} must be a positive integer (got ${JSON.stringify(raw)}) — nothing submitted`);
      return 1;
    }
    costBudget[key] = Number(raw);
  }
  // Concurrency groups (backlog slice 8): --concurrency-group G
  // [--cancel-in-progress]. Validated here, before submit, so a
  // garbage group (or cancel-in-progress with no group) is
  // refused named with nothing submitted and nothing cancelled.
  // A missing value must not swallow the next flag as the group
  // name, and a duplicated flag must not silently pick the first.
  const groupFlags = args.filter((a) => a === "--concurrency-group").length;
  if (groupFlags > 1) {
    console.error(`concurrency-group refused: --concurrency-group given ${groupFlags} times — give it once; nothing submitted`);
    return 1;
  }
  const concurrencyGroupRaw = flag(args, "--concurrency-group");
  if (groupFlags === 1 && (concurrencyGroupRaw === undefined || concurrencyGroupRaw.startsWith("--"))) {
    console.error(`concurrency-group refused: --concurrency-group needs a group name value — nothing submitted`);
    return 1;
  }
  const cancelInProgress = has(args, "--cancel-in-progress");
  let concurrencyGroup: string | undefined;
  try {
    concurrencyGroup = validateConcurrencyGroup(concurrencyGroupRaw, cancelInProgress);
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  // Idempotency key (backlog slice 9): --idempotency-key K.
  // Validated here, before submit, so a garbage key is refused
  // named with nothing submitted. Same flag discipline as the
  // concurrency group: a missing value must not swallow the
  // next flag as the key, and a duplicated flag must not
  // silently pick the first.
  const keyFlags = args.filter((a) => a === "--idempotency-key").length;
  if (keyFlags > 1) {
    console.error(`idempotency-key refused: --idempotency-key given ${keyFlags} times — give it once; nothing submitted`);
    return 1;
  }
  const idempotencyKeyRaw = flag(args, "--idempotency-key");
  if (keyFlags === 1 && (idempotencyKeyRaw === undefined || idempotencyKeyRaw.startsWith("--"))) {
    console.error(`idempotency-key refused: --idempotency-key needs a key value — nothing submitted`);
    return 1;
  }
  let idempotencyKey: string | undefined;
  try {
    idempotencyKey = validateIdempotencyKey(idempotencyKeyRaw);
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  // Concurrency pool (next-slices slice 1): --pool NAME.
  // Same flag discipline as the concurrency group: dup /
  // missing value refused named before submit.
  const poolFlags = args.filter((a) => a === "--pool").length;
  if (poolFlags > 1) {
    console.error(`pool refused: --pool given ${poolFlags} times — give it once; nothing submitted`);
    return 1;
  }
  const poolRaw = flag(args, "--pool");
  if (poolFlags === 1 && (poolRaw === undefined || poolRaw.startsWith("--"))) {
    console.error(`pool refused: --pool needs a pool name value — nothing submitted`);
    return 1;
  }
  let pool: string | undefined;
  try {
    pool = poolRaw === undefined ? undefined : validatePoolName(poolRaw);
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  // Deadline (next-slices slice 3): --deadline ISO |
  // --deadline-in DUR [--warn-before DUR]. Flag discipline
  // matches the pool: dup/missing refused named pre-submit.
  let deadline: RunDeadline | undefined;
  {
    const spec: Record<string, string | undefined> = {};
    for (const name of ["--deadline", "--deadline-in", "--warn-before"]) {
      const count = args.filter((a) => a === name).length;
      if (count > 1) {
        console.error(`deadline refused: ${name} given ${count} times — give it once; nothing submitted`);
        return 1;
      }
      const value = flag(args, name);
      if (count === 1 && (value === undefined || value.startsWith("--"))) {
        console.error(`deadline refused: ${name} needs a value — nothing submitted`);
        return 1;
      }
      spec[name] = value;
    }
    if (spec["--deadline"] !== undefined || spec["--deadline-in"] !== undefined ||
      spec["--warn-before"] !== undefined) {
      try {
        deadline = validateRunDeadline({
          at: spec["--deadline"],
          inMs: spec["--deadline-in"] !== undefined
            ? parseDeadlineDuration("--deadline-in", spec["--deadline-in"])
            : undefined,
          warnBeforeMs: spec["--warn-before"] !== undefined
            ? parseDeadlineDuration("--warn-before", spec["--warn-before"])
            : undefined,
        });
      } catch (e) {
        console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
        return 1;
      }
    }
  }
  // Durability mode (next-slices 2026-12-23 slice 6):
  // --durability sync|async, named at submit. Same flag
  // discipline as the pool: dup/missing/garbage refused
  // named before submit, nothing enqueued.
  const durabilityFlags = args.filter((a) => a === "--durability").length;
  if (durabilityFlags > 1) {
    console.error(`durability refused: --durability given ${durabilityFlags} times — give it once; nothing submitted`);
    return 1;
  }
  const durabilityRaw = flag(args, "--durability");
  if (durabilityFlags === 1 && (durabilityRaw === undefined || durabilityRaw.startsWith("--"))) {
    console.error(`durability refused: --durability needs a mode value (sync or async) — nothing submitted`);
    return 1;
  }
  let durability: DurabilityMode | undefined;
  try {
    durability = validateDurabilityMode(durabilityRaw);
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  // Search attributes (slice 19): --search-attr key=value
  // (string) / key:=<json> (typed), repeatable. A missing
  // value, a duplicate key, or a garbage pair is refused
  // named before submit — never silently dropped or
  // last-one-wins.
  let searchAttributes: SearchAttributes | undefined;
  {
    const attrs: SearchAttributes = {};
    for (let i = 0; i < args.length; i++) {
      if (args[i] !== "--search-attr") continue;
      const raw = args[i + 1];
      if (raw === undefined || raw.startsWith("--")) {
        console.error(`search-attr refused: --search-attr needs a key=value or key:=<json> value — nothing submitted`);
        return 1;
      }
      try {
        const { key, value } = parseSearchAttributeFlag(raw, "search-attr");
        if (key in attrs) {
          console.error(`search-attr refused: key ${JSON.stringify(key)} given twice — name each attribute once; nothing submitted`);
          return 1;
        }
        attrs[key] = value;
      } catch (e) {
        console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
        return 1;
      }
      i++;
    }
    if (Object.keys(attrs).length) {
      try {
        searchAttributes = validateSearchAttributes(attrs, "search-attr");
      } catch (e) {
        console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
        return 1;
      }
    }
  }
  const host = await makeHost(args);
  const inputFile = flag(args, "--input-file");
  const inputInline = flag(args, "--input");
  let input: unknown;
  if (inputFile && inputInline) {
    console.error(`--input and --input-file conflict: give exactly one input source`);
    return 1;
  }
  if (inputFile) {
    try {
      input = JSON.parse(fs.readFileSync(inputFile, "utf8"));
    } catch (e) {
      console.error(`--input-file ${inputFile} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
  }
  if (inputInline) {
    try {
      input = JSON.parse(inputInline);
    } catch (e) {
      console.error(`--input is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
  }
  try {
    // Slice 9: with a key and no explicit --run-id, let the
    // host auto-generate — a duplicate then returns the
    // existing run's id instead of conflicting with a fresh
    // CLI-generated one. An explicit --run-id that differs
    // from the keyed run is a named conflict in enqueue.
    const submitOpts = { runId: idempotencyKey && !explicitRunId ? undefined : runId, input, taskId, launchedBy, owner, keep: keep ? true : undefined, ...(Object.keys(costBudget).length ? { costBudget } : {}), ...(concurrencyGroup ? { concurrencyGroup } : {}), ...(cancelInProgress ? { cancelInProgress: true } : {}), ...(idempotencyKey ? { idempotencyKey } : {}), ...(searchAttributes ? { searchAttributes } : {}), ...(pool ? { pool } : {}), ...(deadline ? { deadline } : {}), ...(durability ? { durability } : {}) };
    const { runId: submitted, supersededRunIds, idempotentDuplicate, status: submittedStatus, pool: submittedPool } =
      workflowRef !== undefined
        ? host.submitWorkflowRef(workflowRef, { ...submitOpts, registryDir })
        : host.submit(workflow, {
            ...submitOpts,
            ...(registryDir !== undefined ? { workflowRegistryDir: registryDir } : {}),
          });
    // Slice 9: a duplicate is named, never silent — the caller
    // learns it got the existing run, and in what status.
    const duplicateLine = idempotentDuplicate
      ? `idempotent duplicate: key ${JSON.stringify(idempotencyKey)} already submitted as run ${submitted} (status ${submittedStatus}) — existing run returned, nothing enqueued`
      : null;
    if (!has(args, "--wait")) {
      console.log(`RUN ${submitted}`);
      if (duplicateLine) console.log(duplicateLine);
      if (host.namespace !== "default") console.log(`namespace: ${host.namespace}`);
      if (launchedBy) console.log(`launched by: ${launchedBy}`);
      if (owner) console.log(`owner: ${owner}`);
      if (keep) console.log(`kept: true`);
      if (Object.keys(costBudget).length) console.log(`cost budget: ${JSON.stringify(costBudget)}`);
      if (concurrencyGroup) console.log(`concurrency group: ${concurrencyGroup}${cancelInProgress ? " (cancel-in-progress)" : ""}`);
      if (idempotencyKey && !idempotentDuplicate) console.log(`idempotency key: ${idempotencyKey}`);
      if (searchAttributes) console.log(`search attributes: ${JSON.stringify(searchAttributes)}`);
      if (submittedPool) console.log(`pool: ${submittedPool}`);
      if (deadline) console.log(`deadline: ${deadline.at} (warn ${deadline.warnBeforeMs}ms before)`);
      if (durability) console.log(`durability: ${durabilityDetail(durability)}`);
      if (workflowRef !== undefined) console.log(`workflow ref: ${workflowRef} (pinned)`);
      // Slice 8: superseded runs are named, never silent.
      for (const old of supersededRunIds) {
        console.log(`superseded: ${old} cancelled (concurrency group ${JSON.stringify(concurrencyGroup)}, cancel-in-progress)`);
      }
      return 0;
    }
    if (duplicateLine) console.log(duplicateLine);
    if (submittedPool) console.log(`pool: ${submittedPool}`);
    if (deadline) console.log(`deadline: ${deadline.at} (warn ${deadline.warnBeforeMs}ms before)`);
    if (durability) console.log(`durability: ${durabilityDetail(durability)}`);
    if (workflowRef !== undefined) console.log(`workflow ref: ${workflowRef} (pinned)`);
    if (concurrencyGroup) console.log(`concurrency group: ${concurrencyGroup}${cancelInProgress ? " (cancel-in-progress)" : ""}`);
    for (const old of supersededRunIds) {
      console.log(`superseded: ${old} cancelled (concurrency group ${JSON.stringify(concurrencyGroup)}, cancel-in-progress)`);
    }
    // --wait: submit, then drive the queue, then fetch the result —
    // the same path `queue run` + `result` take, not a second mode.
    const q = await host.runQueue();
    const entry = [...q].reverse().find((e) => e.runId === submitted);
    if (entry && entry.status === "queued" && entry.poolWait) {
      console.log(`POOL QUEUED ${submitted} — ${entry.poolWait.detail}`);
      return 2;
    }
    if (entry && entry.status === "held") {
      // BRA-169: a budget-held run is not gate-held — a deliver-gate
      // answer would not release it. Name the hold and the ways
      // out; the CLI release verb is a follow-up.
      if (entry.costPark) {
        console.log(entry.costPark.detail);
        return 2;
      }
      if (entry.budgetHold) {
        console.log(`BUDGET HELD ${submitted} — ${entry.budgetHold.detail}`);
        console.log(`  held for a budget decision: raise the budget, or wait for token reporting, then release (CLI release verb is a follow-up)`);
        return 2;
      }
      console.log(`GATE PENDING ${submitted} — deliver an answer with:`);
      console.log(`  agentts deliver-gate ${submitted} '{"answer":"yes"}' --state-dir ${host.stateDir}`);
      return 2;
    }
    return printResult(host, submitted);
  } catch (e) {
    if (e instanceof HostRefusalError || e instanceof PoolRefusal || e instanceof DeadlineRefusal || e instanceof WorkflowRefRefusal) {
      console.error(`REFUSED: ${e.message}`);
      return 1;
    }
    throw e;
  }
}

/** Print a run's result (or its status). Exit 0 done, 2 held,
 * 1 failed, 0 pending/running with the status printed. */
function printResult(host: Host, runId: string): number {
  const res = host.result(runId);
  if (res.status === "done") {
    console.log(JSON.stringify(res.output, null, 2));
    return 0;
  }
  if (res.status === "failed") {
    console.error(`run ${runId} failed: ${res.error ?? "unknown error"}`);
    return 1;
  }
  if (res.status === "held") {
    // BRA-169: host.result attaches the hold detail as `error`
    // only for budget holds — gate holds carry none. A budget-held
    // run must not be pointed at deliver-gate.
    if (res.error && res.error.startsWith("COST BUDGET PARKED")) {
      console.log(res.error);
      return 2;
    }
    if (res.error && res.error.startsWith("heartbeat timeout")) {
      console.log(`HEARTBEAT PARKED ${runId} — ${res.error}`);
      console.log(`  held for a resume decision: agentts inbox resume ${runId} --state-dir ${host.stateDir}, then agentts queue run --state-dir ${host.stateDir}`);
      return 2;
    }
    if (res.error) {
      console.log(`BUDGET HELD ${runId} — ${res.error}`);
      console.log(`  held for a budget decision: raise the budget, or wait for token reporting, then release (CLI release verb is a follow-up)`);
      return 2;
    }
    console.log(`GATE PENDING ${runId} — deliver an answer with:`);
    console.log(`  agentts deliver-gate ${runId} '{"answer":"yes"}' --state-dir ${host.stateDir}`);
    return 2;
  }
  // BRA-211: a cancelled run is a settled outcome, not a failure —
  // report it and exit 0, like pending/running.
  if (res.status === "cancelled") {
    console.log(`run ${runId}: cancelled${res.error ? ` (${res.error})` : ""}`);
    return 0;
  }
  console.log(`run ${runId}: ${res.status}`);
  return 0;
}

async function cmdResult(args: string[]): Promise<number> {
  const runId = args[0];
  if (!runId) usage();
  const host = await makeHost(args);
  return printResult(host, runId);
}

async function cmdDeliverResult(args: string[]): Promise<number> {
  const runId = args[0];
  if (!runId) usage();
  const host = await makeHost(args);
  try {
    const record = host.recordDelivery(runId);
    console.log(JSON.stringify(record, null, 2));
    return 0;
  } catch (e) {
    console.error(`deliver-result: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

async function cmdDeliveries(args: string[]): Promise<number> {
  const host = await makeHost(args);
  const records = host.listDeliveries();
  if (has(args, "--json")) {
    console.log(JSON.stringify(records, null, 2));
    return 0;
  }
  if (!records.length) {
    console.log(`no deliveries in ${host.stateDir}`);
    return 0;
  }
  for (const r of records) {
    const what =
      r.status === "done"
        ? JSON.stringify(r.output)
        : `FAILED: ${r.error ?? "unknown error"}`;
    console.log(
      `${r.status} ${r.runId} delivered ${r.deliveredAt} by ${r.deliveredBy}${r.needsAttention ? " NEEDS ATTENTION" : ""} — ${String(what).slice(0, 300)}`,
    );
  }
  return 0;
}

async function cmdEscalate(args: string[]): Promise<number> {
  const raw = args[0];
  if (!raw) usage();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.error(`escalate: not valid JSON: ${raw}`);
    return 1;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    console.error(`escalate: expected a JSON object {"kind","runId"?,"reason","detail"?}`);
    return 1;
  }
  const rec = parsed as { kind?: unknown; runId?: unknown; reason?: unknown; detail?: unknown };
  if (typeof rec.kind !== "string" || typeof rec.reason !== "string" || !rec.reason) {
    console.error(`escalate: requires a kind and a non-empty reason`);
    return 1;
  }
  const host = await makeHost(args);
  try {
    const p = host.writeEscalation({
      kind: rec.kind as "gate-held" | "stuck-running" | "other",
      ...(typeof rec.runId === "string" ? { runId: rec.runId } : {}),
      reason: rec.reason,
      ...(rec.detail !== undefined ? { detail: rec.detail } : {}),
    });
    console.log(`escalation written: ${p}`);
    return 0;
  } catch (e) {
    console.error(`escalate: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** The watchdog check (BRA-65): tick-agent liveness + pending work.
 * Exit 0 healthy (tick agent alive), 2 tick agent dead (restart it
 * — defect 13: regardless of pending work; a dead tick agent with
 * an empty queue used to exit 0 and sit unrestarted for days),
 * 1 error. The check itself never drives the queue or flips state
 * — it reports, and the runtime cron that runs it restarts the tick
 * agent when the report says to. */
async function cmdWatchdog(args: string[]): Promise<number> {
  const dir = stateDir(args);
  const staleArg = flag(args, "--stale-minutes");
  const staleMinutes =
    staleArg !== undefined ? Number(staleArg) : DEFAULT_WATCHDOG_STALE_MINUTES;
  if (!Number.isFinite(staleMinutes) || staleMinutes <= 0) {
    console.error(`--stale-minutes must be a positive number (got "${staleArg}")`);
    return 1;
  }
  // Slice 20: pending work is the caller's namespace only.
  // The name is validated against the registry without
  // constructing a Host (the watchdog must stay light): a
  // typo'd namespace refuses named instead of reporting an
  // empty, healthy-looking silo.
  let ns: string;
  try {
    ns = validateNamespaceName(namespaceArg(args) ?? "default");
    if (!namespaceExists(readNamespaces(dir), ns)) {
      console.error(`namespace refused: no namespace ${JSON.stringify(ns)} in ${dir} — create it first: agentts namespace add ${ns} --state-dir ${dir}; nothing checked`);
      return 1;
    }
    // Namespace-auth: the watchdog reads a namespace's
    // pending work without constructing a Host, so it
    // authenticates here — a token namespace's pending
    // list is not readable tokenless.
    requireNamespaceAuth(dir, ns, namespaceTokenArg(args));
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  const report = checkWatchdog(dir, staleMinutes, ns);
  if (has(args, "--json")) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(report.summary);
    const p = report.pending;
    if (p.queuedRuns.length) console.log(`  queued: ${p.queuedRuns.join(", ")}`);
    if (p.heldRuns.length) console.log(`  held: ${p.heldRuns.join(", ")}`);
    if (p.undeliveredResults.length) console.log(`  undelivered results: ${p.undeliveredResults.join(", ")}`);
    if (p.stuckRunning.length) console.log(`  stuck running (report, never auto-flip): ${p.stuckRunning.join(", ")}`);
    for (const e of p.escalations) {
      console.log(`  escalation ${e.kind}${e.runId ? ` ${e.runId}` : ""}: ${e.reason}`);
    }
  }
  return report.needsRestart ? 2 : 0;
}

async function cmdDeliverGate(args: string[]): Promise<number> {
  const runId = args[0];
  const answerJson = args[1];
  if (!runId || !answerJson) usage();
  let answer: unknown;
  try {
    answer = JSON.parse(answerJson);
  } catch {
    console.error(`answer is not valid JSON: ${answerJson}`);
    return 1;
  }
  const host = await makeHost(args);
  if (!host.registryHas(runId)) {
    console.error(`no suspended run ${runId} in ${host.stateDir}`);
    return 1;
  }
  host.deliverGate(runId, answer);
  console.log(`gate answer delivered for ${runId} — drive it with:`);
  console.log(`  agentts queue run --state-dir ${host.stateDir}`);
  return 0;
}

/** Deliver a named signal (signals + queries slice): the agent
 * nudge for a run suspended at gate({signal:"<name>",...}).
 * Host.signalRun validates name + payload and refuses named
 * (HostRefusalError -> REFUSED, exit 1, nothing queued). Prints
 * the delivery as JSON for the calling agent. */
async function cmdSignal(args: string[]): Promise<number> {
  const [runId, name, answerJson] = args;
  if (!runId || !name || !answerJson) usage();
  let answer: unknown;
  try {
    answer = JSON.parse(answerJson);
  } catch {
    console.error(`signal answer is not valid JSON: ${answerJson}`);
    return 1;
  }
  const host = await makeHost(args);
  const delivered = host.signalRun(runId, name, answer);
  console.log(JSON.stringify({ ...delivered, next: `agentts queue run --state-dir ${host.stateDir}` }));
  return 0;
}

/** Query a run's state mid-flight (signals + queries slice):
 * status + pending named signal as JSON. An optional name scopes
 * the query to that signal — refused named when the run is not
 * waiting for it. */
async function cmdQuery(args: string[]): Promise<number> {
  const runId = args[0];
  if (!runId) usage();
  const name = args[1] && !args[1].startsWith("--") ? args[1] : undefined;
  const host = await makeHost(args);
  console.log(JSON.stringify(host.queryRun(runId, name), null, 2));
  return 0;
}

/** Visibility query over runs (slice 19 attributes +
 * next-slices 2026-12-23 slice 4 indexed fields): --attr
 * predicates AND with --status / --workflow / --min-cost /
 * --max-cost (recorded tokens; unknown cost excluded, never
 * 0) / --older-than / --younger-than (age from the recorded
 * enqueuedAt); --limit caps; --json for agents; namespace-
 * scoped. Flag discipline matches the other slices:
 * duplicated single-value flags, missing/garbage/conflicting
 * values, and unknown flags refused named, nothing searched.
 * No matches is an explicit empty result, exit 0. */
async function cmdSearch(args: string[]): Promise<number> {
  const refuse = (msg: string): number => {
    console.error(`search refused: ${msg} — nothing searched`);
    return 1;
  };
  const predicates: SearchPredicate[] = [];
  const query: VisibilityQuery = {};
  let json = false;
  const single = (
    flag: string,
    field: keyof VisibilityQuery,
    parse: (raw: string) => string | number,
    i: number,
  ): number | null => {
    if (query[field] !== undefined) {
      return refuse(`${flag} given twice — one ${flag.slice(2)}`);
    }
    const raw = args[i + 1];
    if (raw === undefined || raw.startsWith("--")) {
      return refuse(`${flag} needs a value`);
    }
    try {
      (query as Record<string, unknown>)[field] = parse(raw);
    } catch (e) {
      if (e instanceof VisibilityQueryRefusal) return refuse(e.message);
      throw e;
    }
    return null;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--attr") {
      const raw = args[i + 1];
      if (raw === undefined || raw.startsWith("--")) {
        return refuse(`--attr needs a key=value or key:=<json> value`);
      }
      try {
        predicates.push(parseSearchAttributeFlag(raw, "search"));
      } catch (e) {
        if (e instanceof SearchAttributeRefusal) return refuse(e.message);
        throw e;
      }
      i++;
    } else if (a === "--status") {
      const bad = single(a, "status", (raw) => {
        if (!(RUN_STATUSES as readonly string[]).includes(raw)) {
          throw new VisibilityQueryRefusal(
            `--status must be one of ${RUN_STATUSES.join("|")} (got ${JSON.stringify(raw)})`,
          );
        }
        return raw;
      }, i);
      if (bad !== null) return bad;
      i++;
    } else if (a === "--workflow") {
      const bad = single(a, "workflow", (raw) => raw, i);
      if (bad !== null) return bad;
      i++;
    } else if (a === "--min-cost" || a === "--max-cost") {
      const bad = single(
        a,
        a === "--min-cost" ? "minCostTokens" : "maxCostTokens",
        (raw) => parseCostBoundFlag(a, raw, "search"),
        i,
      );
      if (bad !== null) return bad;
      i++;
    } else if (a === "--older-than" || a === "--younger-than") {
      const bad = single(
        a,
        a === "--older-than" ? "olderThanMs" : "youngerThanMs",
        (raw) => parseAgeBoundFlag(a, raw, "search"),
        i,
      );
      if (bad !== null) return bad;
      i++;
    } else if (a === "--limit") {
      const bad = single(a, "limit", (raw) => {
        if (!/^\d+$/.test(raw) || Number(raw) <= 0) {
          throw new VisibilityQueryRefusal(
            `--limit must be a positive integer (got ${JSON.stringify(raw)})`,
          );
        }
        return Number(raw);
      }, i);
      if (bad !== null) return bad;
      i++;
    } else if (a === "--json") {
      json = true;
    } else if (a === "--state-dir" || a === "--adapter" || a === "--namespace" || a === "--namespace-token") {
      if (args[i + 1] === undefined) return refuse(`${a} needs a value`);
      i++;
    } else {
      return refuse(`unknown argument ${JSON.stringify(a)} — use --attr/--status/--workflow/--min-cost/--max-cost/--older-than/--younger-than/--limit/--json/--namespace/--state-dir`);
    }
  }
  let validated: VisibilityQuery;
  try {
    validated = validateVisibilityQuery(query, "search");
  } catch (e) {
    if (e instanceof VisibilityQueryRefusal) return refuse(e.message);
    throw e;
  }
  const host = await makeHost(args);
  const runs = host.searchRuns(predicates, validated);
  if (json) {
    console.log(JSON.stringify({ runs }, null, 2));
    return 0;
  }
  if (!runs.length) {
    console.log(`no runs match in ${host.stateDir}`);
    return 0;
  }
  for (const r of runs) {
    const workflowBase = r.workflow.split("/").pop() ?? r.workflow;
    console.log(
      `${r.status} ${r.runId} workflow=${workflowBase} cost=${r.costTokens === null ? "unknown" : `${r.costTokens} tokens`} age=${r.ageMs === null ? "unknown" : `${r.ageMs}ms`} ${JSON.stringify(r.searchAttributes)}${r.continuedFrom ? ` continued-from ${r.continuedFrom.runId} generation ${r.continuedFrom.generation}` : ""}`,
    );
  }
  return 0;
}

/** Streaming trap output subscribe (slice 15): tail the run's
 * trap-progress journal events as JSONL. Live while the trap
 * runs (the runner appends to the journal file; this process
 * polls it — no daemon, no socket), replay after terminal,
 * resume with --after <seq>. Flag discipline matches the
 * other slices: duplicated flags and missing/garbage values
 * refused named, nothing streamed. */
async function cmdSubscribe(args: string[]): Promise<number> {
  const runId = args[0];
  if (!runId || runId.startsWith("--")) {
    console.error(`subscribe refused: needs a runId — agentts subscribe <runId> [--after SEQ] [--timeout-ms N] [--state-dir DIR]`);
    return 1;
  }
  const rest = args.slice(1);
  const numFlag = (name: string, min: number): number | undefined | null => {
    const idxs = rest.map((a, i) => (a === name ? i : -1)).filter((i) => i >= 0);
    if (idxs.length > 1) {
      console.error(`subscribe refused: ${name} given ${idxs.length} times — one value, nothing streamed`);
      return null;
    }
    if (idxs.length === 0) return undefined;
    const v = rest[idxs[0] + 1];
    if (v === undefined || v.startsWith("--") || !/^\d+$/.test(v) || Number(v) < min) {
      console.error(
        `subscribe refused: ${name} needs an integer >= ${min}, got ${JSON.stringify(v ?? "")} — nothing streamed`,
      );
      return null;
    }
    return Number(v);
  };
  const after = numFlag("--after", 0);
  const timeoutMs = numFlag("--timeout-ms", 1);
  const pollMs = numFlag("--poll-ms", 10);
  if (after === null || timeoutMs === null || pollMs === null) return 1;
  const known = new Set(["--after", "--timeout-ms", "--poll-ms", "--state-dir", "--adapter", "--namespace", "--namespace-token"]);
  for (let i = 0; i < rest.length; i++) {
    if (rest[i].startsWith("--") && !known.has(rest[i])) {
      console.error(`subscribe refused: unknown flag ${JSON.stringify(rest[i])} — use --after/--timeout-ms/--poll-ms/--state-dir, nothing streamed`);
      return 1;
    }
    if (known.has(rest[i])) i++; // skip its value
  }
  const host = await makeHost(args);
  let cursor = after ?? 0;
  let problemsEmitted = 0;
  const deadline = timeoutMs === undefined ? null : Date.now() + timeoutMs;
  for (;;) {
    const { read, status, terminal } = host.subscribeRead(runId, cursor);
    for (const ev of read.events) {
      console.log(JSON.stringify(ev));
      cursor = ev.seq;
    }
    // Corrupt-line problems are re-derived on every read;
    // emit each once per subscribe session.
    for (const problem of read.problems.slice(problemsEmitted)) {
      console.log(JSON.stringify(problem));
    }
    problemsEmitted = Math.max(problemsEmitted, read.problems.length);
    if (terminal) {
      // One last drain: progress appends precede the terminal
      // flip, but a writer racing the flip must not lose its
      // final events to the terminal line.
      const last = host.subscribeRead(runId, cursor);
      for (const ev of last.read.events) {
        console.log(JSON.stringify(ev));
        cursor = ev.seq;
      }
      if (last.read.partial) {
        console.log(JSON.stringify({
          event: "subscribe-corrupt",
          runId,
          detail: "journal ends in a partial line (torn write) — not emitted as progress; the stream above is complete to lastSeq",
        }));
      }
      console.log(JSON.stringify({
        event: "subscribe-terminal",
        runId,
        status,
        progressCount: last.read.total,
        lastSeq: last.read.lastSeq,
      }));
      return 0;
    }
    if (deadline !== null && Date.now() >= deadline) {
      console.log(JSON.stringify({
        event: "subscribe-timeout",
        runId,
        status,
        lastSeq: cursor,
        detail: `no terminal state within ${timeoutMs}ms — resume with agentts subscribe ${runId} --after ${cursor}`,
      }));
      return 2;
    }
    await Bun.sleep(pollMs ?? 100);
  }
}


/** Typed outputs by name (slice 16): list/get/put over the
 * host artifact store. Flag discipline matches the other
 * slices: duplicated flags, missing/garbage values, and
 * unknown flags/subcommands refused named, nothing written. */
async function cmdArtifact(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`artifact refused: ${msg} — nothing written or read`);
    return 1;
  };
  if (sub !== "list" && sub !== "get" && sub !== "put") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list|get|put`);
  }
  const known = new Set(["--json", "--version", "--state-dir", "--adapter", "--namespace", "--namespace-token"]);
  const seen = new Map<string, number>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --json/--version/--state-dir`);
      seen.set(a, (seen.get(a) ?? 0) + 1);
      if (seen.get(a)! > 1) return refuse(`${a} given ${seen.get(a)} times — give it once`);
      if (a !== "--json") {
        if (rest[i + 1] === undefined || rest[i + 1].startsWith("--")) return refuse(`${a} needs a value`);
        i++;
      }
    } else {
      positional.push(a);
    }
  }
  const host = await makeHost(args);
  try {
    if (sub === "list") {
      if (positional.length) return refuse(`list takes no name (got ${JSON.stringify(positional[0])})`);
      const { artifacts, corrupt } = host.listArtifacts();
      if (seen.has("--json")) {
        console.log(JSON.stringify({ artifacts, corrupt }, null, 2));
      } else {
        if (!artifacts.length && !corrupt.length) console.log(`no artifacts in ${host.stateDir}`);
        for (const a of artifacts) {
          console.log(
            `${a.name} v${a.version} hash=${a.hash.slice(0, 12)} type=${a.typeName ?? "untyped"} producer=${a.producerRunId ?? "cli"} versions=${a.versions}${a.prunedThrough ? ` prunedThrough=${a.prunedThrough}` : ""} putAt=${a.putAt}`,
          );
        }
        for (const c of corrupt) console.log(`CORRUPT ${c.file}: ${c.detail}`);
      }
      return corrupt.length ? 1 : 0;
    }
    if (sub === "get") {
      if (positional.length !== 1) return refuse(`get needs exactly one artifact name`);
      let version: number | undefined;
      const vi = rest.indexOf("--version");
      if (vi >= 0) {
        const raw = rest[vi + 1];
        if (!/^\d+$/.test(raw) || Number(raw) < 1) {
          return refuse(`--version needs an integer >= 1, got ${JSON.stringify(raw)}`);
        }
        version = Number(raw);
      }
      console.log(JSON.stringify(host.getArtifact(positional[0], version), null, 2));
      return 0;
    }
    // put
    if (positional.length !== 2) return refuse(`put needs a name and a value-json`);
    let value: unknown;
    try {
      value = JSON.parse(positional[1]);
    } catch {
      return refuse(`value is not valid JSON: ${positional[1].slice(0, 120)}`);
    }
    console.log(JSON.stringify(host.putArtifact(positional[0], value), null, 2));
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Reusable versioned workflows (next-slices 2026-12-23
 * slice 7): publish/list/show pinned name@version refs.
 * Flag discipline matches store: duplicated flags,
 * missing values, unknown flags/subcommands refused named,
 * nothing written. */
async function cmdWorkflow(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`workflow refused: ${msg} — nothing published or read`);
    return 1;
  };
  if (sub !== "publish" && sub !== "list" && sub !== "show") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use publish|list|show`);
  }
  const known = new Set([
    "--json", "--input-schema", "--input-schema-file",
    "--output-schema", "--output-schema-file",
    "--registry-dir", "--state-dir", "--adapter", "--namespace", "--namespace-token",
  ]);
  const seen = new Map<string, number>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --input-schema/--output-schema/--registry-dir/--state-dir/--json`);
      seen.set(a, (seen.get(a) ?? 0) + 1);
      if (seen.get(a)! > 1) return refuse(`${a} given ${seen.get(a)} times — give it once`);
      if (a !== "--json") {
        if (rest[i + 1] === undefined || rest[i + 1].startsWith("--")) return refuse(`${a} needs a value`);
        i++;
      }
    } else {
      positional.push(a);
    }
  }
  const flagValue = (name: string): string | undefined => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const registryDir = flagValue("--registry-dir");
  const host = await makeHost(args);
  try {
    if (sub === "list") {
      if (positional.length) return refuse(`list takes no positional argument (got ${JSON.stringify(positional[0])})`);
      const { records, registryDir: dir } = host.listWorkflowRefs({ registryDir });
      if (seen.has("--json")) {
        console.log(JSON.stringify({ registryDir: dir, namespace: host.namespace, refs: records }, null, 2));
      } else if (!records.length) {
        console.log(`no published workflow refs in namespace ${JSON.stringify(host.namespace)} (registry ${dir})`);
      } else {
        for (const r of records) {
          console.log(
            `${r.ref} hash=${r.hash.slice(0, 12)} input=${r.inputType ?? "(none)"}${r.inputSchema ? "+declared-schema" : ""} output=${r.outputType}${r.outputSchema ? "+declared-schema" : ""} publishedAt=${r.publishedAt}`,
          );
        }
      }
      return 0;
    }
    if (sub === "show") {
      if (positional.length !== 1) return refuse(`show needs exactly one pinned ref (name@version)`);
      const { record, entryPath, registryDir: dir } = host.showWorkflowRef(positional[0], { registryDir });
      console.log(JSON.stringify({ ...record, entryPath, registryDir: dir }, null, 2));
      return 0;
    }
    // publish
    if (positional.length !== 2) {
      return refuse(`publish needs a pinned ref and a workflow file (agentts workflow publish <name@version> <workflow.ts>)`);
    }
    const schemaFrom = (inlineFlag: string, fileFlag: string): unknown => {
      const inline = flagValue(inlineFlag);
      const file = flagValue(fileFlag);
      if (inline !== undefined && file !== undefined) {
        throw new WorkflowRefRefusal(
          `workflow publish refused: ${inlineFlag} and ${fileFlag} conflict — give exactly one schema source; nothing published`,
        );
      }
      if (inline !== undefined) {
        try {
          return JSON.parse(inline);
        } catch (e) {
          throw new WorkflowRefRefusal(
            `workflow publish refused: ${inlineFlag} is not valid JSON (${e instanceof Error ? e.message : String(e)}); nothing published`,
          );
        }
      }
      if (file !== undefined) {
        try {
          return JSON.parse(fs.readFileSync(file, "utf8"));
        } catch (e) {
          throw new WorkflowRefRefusal(
            `workflow publish refused: ${fileFlag} ${file} is not readable JSON (${e instanceof Error ? e.message : String(e)}); nothing published`,
          );
        }
      }
      return undefined;
    };
    const { record, alreadyPublished, registryDir: dir } = host.publishWorkflowRef(
      positional[0],
      positional[1],
      {
        inputSchema: schemaFrom("--input-schema", "--input-schema-file"),
        outputSchema: schemaFrom("--output-schema", "--output-schema-file"),
        registryDir,
      },
    );
    console.log(
      alreadyPublished
        ? `already published: ${record.ref} (hash ${record.hash.slice(0, 12)}, namespace ${record.namespace}, registry ${dir}) — identical source + schemas, registry unchanged`
        : `published: ${record.ref} (hash ${record.hash.slice(0, 12)}, namespace ${record.namespace}, registry ${dir})`,
    );
    console.log(
      `contract: input ${record.inputType ?? "(none)"}${record.inputSchema ? " + declared input schema" : ""}, output ${record.outputType}${record.outputSchema ? " + declared output schema" : ""}`,
    );
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Cross-thread store (next-slices slice 6): put/get/delete/
 * list/search over the host memory store — the same entries
 * workflows reach with storePut/storeGet/storeSearch, scoped
 * to the selected namespace. Flag discipline matches
 * artifact: duplicated flags (except repeatable --tag on
 * put), missing/garbage values, and unknown flags/subcommands
 * refused named, nothing written. */
async function cmdStore(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`store refused: ${msg} — nothing written or read`);
    return 1;
  };
  if (sub !== "put" && sub !== "get" && sub !== "delete" && sub !== "list" && sub !== "search") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use put|get|delete|list|search`);
  }
  const known = new Set(["--json", "--tag", "--prefix", "--limit", "--state-dir", "--adapter", "--namespace", "--namespace-token"]);
  const seen = new Map<string, number>();
  const tags: string[] = [];
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --json/--tag/--prefix/--limit/--state-dir`);
      seen.set(a, (seen.get(a) ?? 0) + 1);
      if (seen.get(a)! > 1 && !(a === "--tag" && sub === "put")) {
        return refuse(`${a} given ${seen.get(a)} times — give it once`);
      }
      if (a !== "--json") {
        if (rest[i + 1] === undefined || rest[i + 1].startsWith("--")) return refuse(`${a} needs a value`);
        if (a === "--tag") tags.push(rest[i + 1]);
        i++;
      }
    } else {
      positional.push(a);
    }
  }
  const flagValue = (name: string): string | undefined => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  let limit: number | undefined;
  const rawLimit = flagValue("--limit");
  if (rawLimit !== undefined) {
    if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 200) {
      return refuse(`--limit needs an integer in [1, 200], got ${JSON.stringify(rawLimit)}`);
    }
    limit = Number(rawLimit);
  }
  const host = await makeHost(args);
  try {
    if (sub === "put") {
      if (positional.length !== 2) return refuse(`put needs a key and a value-json`);
      let value: unknown;
      try {
        value = JSON.parse(positional[1]);
      } catch {
        return refuse(`value is not valid JSON: ${positional[1].slice(0, 120)}`);
      }
      console.log(JSON.stringify(host.storePut(positional[0], value, tags.length ? tags : undefined), null, 2));
      return 0;
    }
    if (sub === "get") {
      if (positional.length !== 1) return refuse(`get needs exactly one key`);
      const entry = host.storeGet(positional[0]);
      if (!entry) {
        return refuse(`no entry ${JSON.stringify(positional[0])} in namespace ${JSON.stringify(host.namespace)}`);
      }
      console.log(JSON.stringify(entry, null, 2));
      return 0;
    }
    if (sub === "delete") {
      if (positional.length !== 1) return refuse(`delete needs exactly one key`);
      console.log(JSON.stringify(host.storeDelete(positional[0]), null, 2));
      return 0;
    }
    // list | search
    if (sub === "list" && positional.length) {
      return refuse(`list takes no query (got ${JSON.stringify(positional[0])}) — use search for text`);
    }
    const opts = {
      ...(sub === "search" && positional.length ? { query: positional.join(" ") } : {}),
      ...(tags.length ? { tag: tags[0] } : {}),
      ...(flagValue("--prefix") !== undefined ? { prefix: flagValue("--prefix") } : {}),
      ...(limit !== undefined ? { limit } : {}),
    };
    const { entries, total } = sub === "search" ? host.storeSearch(opts) : host.storeList(opts);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ entries, total }, null, 2));
    } else {
      if (!entries.length) console.log(`no store entries in namespace ${JSON.stringify(host.namespace)}`);
      for (const e of entries) {
        console.log(
          `${e.key} rev=${e.revision} tags=${e.tags.join(",") || "-"} putBy=${e.putByRunId ?? "cli"} updatedAt=${e.updatedAt} value=${JSON.stringify(e.value).slice(0, 120)}`,
        );
      }
      if (total > entries.length) console.log(`... ${total - entries.length} more (total ${total}; raise --limit)`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Secrets + environments (slice 18): add/list/remove named
 * targets over <stateDir>/environments.json. --secret takes
 * INJECTED=HOST_VAR name pairs only — a literal value is not
 * an env var name and refuses named, so no value is ever
 * accepted or stored. Flag discipline matches artifact:
 * duplicated flags, missing/garbage values, and unknown
 * flags/subcommands refused named, nothing written. */
async function cmdEnv(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`env refused: ${msg} — nothing written`);
    return 1;
  };
  if (sub !== "add" && sub !== "list" && sub !== "remove") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use add|list|remove`);
  }
  const known = new Set(["--protected", "--secret", "--json", "--state-dir", "--adapter", "--namespace", "--namespace-token"]);
  const seen = new Map<string, number>();
  const positional: string[] = [];
  const secretPairs: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --protected/--secret/--json/--state-dir`);
      seen.set(a, (seen.get(a) ?? 0) + 1);
      if (a !== "--secret" && seen.get(a)! > 1) return refuse(`${a} given ${seen.get(a)} times — give it once`);
      if (a === "--secret" || a === "--state-dir" || a === "--adapter" || a === "--namespace" || a === "--namespace-token") {
        if (rest[i + 1] === undefined || rest[i + 1].startsWith("--")) return refuse(`${a} needs a value`);
        if (a === "--secret") secretPairs.push(rest[i + 1]);
        i++;
      }
    } else {
      positional.push(a);
    }
  }
  if (sub === "list" && (seen.has("--protected") || secretPairs.length)) {
    return refuse(`list takes no --protected/--secret`);
  }
  if (sub === "remove" && (seen.has("--protected") || secretPairs.length || seen.has("--json"))) {
    return refuse(`remove takes only a name and --state-dir`);
  }
  const host = await makeHost(args);
  try {
    if (sub === "list") {
      if (positional.length) return refuse(`list takes no name (got ${JSON.stringify(positional[0])})`);
      const environments = host.listEnvironments();
      if (seen.has("--json")) {
        console.log(JSON.stringify({ environments }, null, 2));
      } else if (!environments.length) {
        console.log(`no environments in ${host.stateDir}`);
      } else {
        for (const e of environments) {
          const refs = Object.entries(e.secrets).map(([k, v]) => `${k}=${v}`).join(" ");
          console.log(`${e.name}${e.protected ? " protected" : ""}${refs ? ` secrets: ${refs}` : " secrets: none"}`);
        }
      }
      return 0;
    }
    if (positional.length !== 1) return refuse(`${sub} needs exactly one environment name`);
    if (sub === "remove") {
      const removed = host.removeEnvironment(positional[0]);
      console.log(JSON.stringify({ removed: removed.name }, null, 2));
      return 0;
    }
    const secrets: Record<string, string> = {};
    for (const pair of secretPairs) {
      const eq = pair.indexOf("=");
      if (eq <= 0 || eq !== pair.lastIndexOf("=")) {
        return refuse(`--secret needs INJECTED=HOST_VAR (env var names only, never a value), got ${JSON.stringify(pair)}`);
      }
      const injected = pair.slice(0, eq);
      if (injected in secrets) return refuse(`--secret ${injected} given twice — name each secret once`);
      secrets[injected] = pair.slice(eq + 1);
    }
    const record = host.addEnvironment(positional[0], {
      protected: seen.has("--protected"),
      secrets,
    });
    console.log(JSON.stringify(record, null, 2));
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}



/** Tool registry (PM 2026-12-23b slice 1): operator-registered
 * tools per namespace for the toolCall trap. add/list/remove;
 * flag discipline matches namespace (unknown/duplicated flags
 * refused named, nothing written). --arg repeats by design. */
async function cmdTool(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`tool refused: ${msg} — nothing written`);
    return 1;
  };
  if (sub !== "add" && sub !== "list" && sub !== "remove") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use add|list|remove`);
  }
  const known = new Set(["--cmd", "--arg", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Map<string, number>();
  const positional: string[] = [];
  const toolArgs: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --cmd/--arg/--json/--namespace/--state-dir`);
      seen.set(a, (seen.get(a) ?? 0) + 1);
      if (a !== "--arg" && a !== "--json" && seen.get(a)! > 1) return refuse(`${a} given ${seen.get(a)} times — give it once`);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        if (a === "--arg") toolArgs.push(rest[i + 1]);
        i++;
      }
    } else positional.push(a);
  }
  if (sub === "list" && (seen.has("--cmd") || seen.has("--arg"))) return refuse(`list takes no --cmd/--arg`);
  if (sub === "remove" && (seen.has("--cmd") || seen.has("--arg") || seen.has("--json"))) return refuse(`remove takes only a name, --namespace, and --state-dir`);
  if (sub === "add" && !seen.has("--cmd")) return refuse(`add needs --cmd CMD (the command the host runs; input JSON arrives on stdin, stdout JSON is the output)`);
  if (sub !== "add" && seen.has("--json") && sub !== "list") return refuse(`--json is list-only`);
  try {
    const host = await makeHost(args);
    const ns = (host as any).namespace as string;
    if (sub === "list") {
      if (positional.length) return refuse(`list takes no name (got ${JSON.stringify(positional[0])})`);
      const tools = Object.values(readTools(host.stateDir, ns)).sort((a, b) => a.name.localeCompare(b.name));
      if (seen.has("--json")) console.log(JSON.stringify({ namespace: ns, tools }, null, 2));
      else if (!tools.length) console.log(`no tools registered in namespace "${ns}"`);
      else for (const t of tools) console.log(`${t.name} — ${t.cmd}${t.args.length ? " " + t.args.join(" ") : ""} (registered ${t.createdAt})`);
      return 0;
    }
    if (positional.length !== 1) return refuse(`${sub} needs exactly one tool name`);
    if (sub === "remove") {
      const removed = removeTool(host.stateDir, ns, positional[0]);
      console.log(JSON.stringify({ removed: removed.name, namespace: ns }, null, 2));
      return 0;
    }
    const record = addTool(host.stateDir, ns, positional[0], flag(args, "--cmd")!, toolArgs);
    console.log(JSON.stringify({ ...record, namespace: ns }, null, 2));
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Provider registry (PM 2026-12-23c slice 1): operator-
 * registered model providers per namespace for the modelCall
 * trap. add/list/remove; flag discipline matches tool
 * (unknown/duplicated flags refused named, nothing written).
 * --arg repeats by design. */
async function cmdProvider(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`provider refused: ${msg} — nothing written`);
    return 1;
  };
  if (sub !== "add" && sub !== "list" && sub !== "remove") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use add|list|remove`);
  }
  const known = new Set(["--cmd", "--arg", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Map<string, number>();
  const positional: string[] = [];
  const providerArgs: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --cmd/--arg/--json/--namespace/--state-dir`);
      seen.set(a, (seen.get(a) ?? 0) + 1);
      if (a !== "--arg" && a !== "--json" && seen.get(a)! > 1) return refuse(`${a} given ${seen.get(a)} times — give it once`);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        if (a === "--arg") providerArgs.push(rest[i + 1]);
        i++;
      }
    } else positional.push(a);
  }
  if (sub === "list" && (seen.has("--cmd") || seen.has("--arg"))) return refuse(`list takes no --cmd/--arg`);
  if (sub === "remove" && (seen.has("--cmd") || seen.has("--arg") || seen.has("--json"))) return refuse(`remove takes only a name, --namespace, and --state-dir`);
  if (sub === "add" && !seen.has("--cmd")) return refuse(`add needs --cmd CMD (the command the host runs; request JSON arrives on stdin, stdout JSON {text, usage?} is the result)`);
  if (sub !== "add" && seen.has("--json") && sub !== "list") return refuse(`--json is list-only`);
  try {
    const host = await makeHost(args);
    const ns = (host as any).namespace as string;
    if (sub === "list") {
      if (positional.length) return refuse(`list takes no name (got ${JSON.stringify(positional[0])})`);
      const providers = Object.values(readProviders(host.stateDir, ns)).sort((a, b) => a.name.localeCompare(b.name));
      if (seen.has("--json")) console.log(JSON.stringify({ namespace: ns, providers }, null, 2));
      else if (!providers.length) console.log(`no providers registered in namespace "${ns}"`);
      else for (const t of providers) console.log(`${t.name} — ${t.cmd}${t.args.length ? " " + t.args.join(" ") : ""} (registered ${t.createdAt})`);
      return 0;
    }
    if (positional.length !== 1) return refuse(`${sub} needs exactly one provider name`);
    if (sub === "remove") {
      const removed = removeProvider(host.stateDir, ns, positional[0]);
      console.log(JSON.stringify({ removed: removed.name, namespace: ns }, null, 2));
      return 0;
    }
    const record = addProvider(host.stateDir, ns, positional[0], flag(args, "--cmd")!, providerArgs);
    console.log(JSON.stringify({ ...record, namespace: ns }, null, 2));
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}



/** Retriever registry (PM 2026-12-23d slice 1): operator-
 * registered document retrievers per namespace for the
 * retrieve trap. add/list/remove; flag discipline matches
 * provider (unknown/duplicated flags refused named,
 * nothing written). --arg repeats by design. */
async function cmdRetriever(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`retriever refused: ${msg} — nothing written`);
    return 1;
  };
  if (sub !== "add" && sub !== "list" && sub !== "remove") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use add|list|remove`);
  }
  const known = new Set(["--cmd", "--arg", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Map<string, number>();
  const positional: string[] = [];
  const retrieverArgs: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --cmd/--arg/--json/--namespace/--state-dir`);
      seen.set(a, (seen.get(a) ?? 0) + 1);
      if (a !== "--arg" && a !== "--json" && seen.get(a)! > 1) return refuse(`${a} given ${seen.get(a)} times — give it once`);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        if (a === "--arg") retrieverArgs.push(rest[i + 1]);
        i++;
      }
    } else positional.push(a);
  }
  if (sub === "list" && (seen.has("--cmd") || seen.has("--arg"))) return refuse(`list takes no --cmd/--arg`);
  if (sub === "remove" && (seen.has("--cmd") || seen.has("--arg") || seen.has("--json"))) return refuse(`remove takes only a name, --namespace, and --state-dir`);
  if (sub === "add" && !seen.has("--cmd")) return refuse(`add needs --cmd CMD (the command the host runs; request JSON arrives on stdin, stdout JSON {hits} is the result)`);
  try {
    const host = await makeHost(args);
    const ns = (host as any).namespace as string;
    if (sub === "list") {
      if (positional.length) return refuse(`list takes no name (got ${JSON.stringify(positional[0])})`);
      const retrievers = Object.values(readRetrievers(host.stateDir, ns)).sort((a, b) => a.name.localeCompare(b.name));
      if (seen.has("--json")) console.log(JSON.stringify({ namespace: ns, retrievers }, null, 2));
      else if (!retrievers.length) console.log(`no retrievers registered in namespace "${ns}"`);
      else for (const t of retrievers) console.log(`${t.name} — ${t.cmd}${t.args.length ? " " + t.args.join(" ") : ""} (registered ${t.createdAt})`);
      return 0;
    }
    if (positional.length !== 1) return refuse(`${sub} needs exactly one retriever name`);
    if (sub === "remove") {
      const removed = removeRetriever(host.stateDir, ns, positional[0]);
      console.log(JSON.stringify({ removed: removed.name, namespace: ns }, null, 2));
      return 0;
    }
    const record = addRetriever(host.stateDir, ns, positional[0], flag(args, "--cmd")!, retrieverArgs);
    console.log(JSON.stringify({ ...record, namespace: ns }, null, 2));
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}



/** Memory list (PM 2026-12-23d slice 2): this namespace's
 * remembered memories with provenance. Flag discipline
 * matches retriever (unknown/duplicated flags refused
 * named). Memory text lists only with --json. */
async function cmdMemory(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`memory refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else return refuse(`list takes no name (got ${JSON.stringify(a)})`);
  }
  try {
    const host = await makeHost(args);
    const ns = (host as any).namespace as string;
    const memories = readMemories(host.stateDir, ns);
    if (seen.has("--json")) {
      console.log(JSON.stringify({
        namespace: ns,
        memories: memories.map((m) => ({
          memoryId: m.memoryId, key: m.key, text: m.text, tags: m.tags,
          runId: m.runId, createdAt: m.createdAt,
        })),
      }, null, 2));
    } else if (!memories.length) {
      console.log(`no memories remembered in namespace "${ns}"`);
    } else {
      for (const m of memories) {
        console.log(`${m.memoryId}${m.key ? ` "${m.key}"` : ""} — ${m.text.length} chars, from run ${m.runId}${m.tags.length ? `, tags: ${m.tags.join(", ")}` : ""} (${m.createdAt})`);
      }
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}



/** Budget-alert verbs (PM 2026-12-23d slice 3): give an
 * operator cap raise to a run parked at budgetAlert(),
 * list alerts/parks/raises from the run journal. Flag
 * discipline matches feedback (unknown/duplicated flags
 * refused named, nothing queued). */
async function cmdBudgetAlert(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`budget-alert refused: ${msg} — nothing queued`);
    return 1;
  };
  if (sub !== "give" && sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use give|list`);
  }
  const known = new Set(["--raise-usd", "--raise-tokens", "--by", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --raise-usd/--raise-tokens/--by/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`${sub} needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    if (sub === "list") {
      if (seen.has("--raise-usd") || seen.has("--raise-tokens") || seen.has("--by")) {
        return refuse(`list takes no --raise-usd/--raise-tokens/--by`);
      }
      const alerts = host.listBudgetAlerts(runId);
      if (seen.has("--json")) console.log(JSON.stringify({ runId, alerts }, null, 2));
      else if (!alerts.length) console.log(`no budget alerts for run ${runId}`);
      else for (const a of alerts) {
        console.log(a.status === "alert"
          ? `budget "${a.name}" warning (${a.kind}) — spent $${a.costUsd} / ${a.tokens} tokens, cap $${a.capUsd ?? "—"} / ${a.capTokens ?? "—"} tokens`
          : a.status === "parked"
            ? `budget "${a.name}" parked at hard cap — spent $${a.costUsd} / ${a.tokens} tokens, cap $${a.capUsd ?? "—"} / ${a.capTokens ?? "—"} tokens`
            : `budget "${a.name}" cap raised by ${a.by} — spent $${a.costUsd} / ${a.tokens} tokens, cap $${a.capUsd ?? "—"} / ${a.capTokens ?? "—"} tokens`);
      }
      return 0;
    }
    if (seen.has("--json")) return refuse(`--json is list-only`);
    if (!seen.has("--raise-usd") && !seen.has("--raise-tokens")) {
      return refuse(`give needs --raise-usd N and/or --raise-tokens N`);
    }
    const num = (raw: string): unknown => {
      const n = Number(raw);
      return Number.isFinite(n) && raw.trim() !== "" ? n : raw;
    };
    const answer = host.deliverBudgetRaise(runId, {
      ...(seen.has("--raise-usd") ? { raiseUsd: num(flag(args, "--raise-usd")!) } : {}),
      ...(seen.has("--raise-tokens") ? { raiseTokens: num(flag(args, "--raise-tokens")!) } : {}),
      ...(seen.has("--by") ? { by: flag(args, "--by")! } : {}),
    });
    console.log(JSON.stringify({
      runId, ...answer,
      next: `agentts queue run --state-dir ${host.stateDir}`,
    }, null, 2));
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}



/** Checkpoint list (PM 2026-12-23d slice 4): this
 * namespace's named state checkpoints with provenance.
 * Flag discipline matches memory. State lists only with
 * --json. */
async function cmdCheckpoint(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`checkpoint refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else return refuse(`list takes no name (got ${JSON.stringify(a)})`);
  }
  try {
    const host = await makeHost(args);
    const ns = (host as any).namespace as string;
    const checkpoints = listCheckpoints(host.stateDir, ns);
    if (seen.has("--json")) {
      console.log(JSON.stringify({
        namespace: ns,
        checkpoints: checkpoints.map((c) => ({
          name: c.name, state: c.state, stateHash: c.stateHash,
          savedByRunId: c.runId, createdAt: c.createdAt, forkedFrom: c.forkedFrom,
        })),
      }, null, 2));
    } else if (!checkpoints.length) {
      console.log(`no checkpoints saved in namespace "${ns}"`);
    } else {
      for (const c of checkpoints) {
        console.log(`${c.name} — sha256 ${c.stateHash.slice(0, 12)}…, saved by run ${c.runId}${c.forkedFrom ? `, forked from "${c.forkedFrom}"` : ""} (${c.createdAt})`);
      }
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Role registry (PM 2026-12-23d slice 5): operator-
 * registered agent roles per namespace for the
 * delegate trap. add/list/remove; flag discipline matches
 * provider (unknown/duplicated flags refused named,
 * nothing written). --arg repeats by design. */
async function cmdRole(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`role refused: ${msg} — nothing written`);
    return 1;
  };
  if (sub !== "add" && sub !== "list" && sub !== "remove") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use add|list|remove`);
  }
  const known = new Set(["--cmd", "--arg", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Map<string, number>();
  const positional: string[] = [];
  const roleArgs: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --cmd/--arg/--json/--namespace/--state-dir`);
      seen.set(a, (seen.get(a) ?? 0) + 1);
      if (a !== "--arg" && a !== "--json" && seen.get(a)! > 1) return refuse(`${a} given ${seen.get(a)} times — give it once`);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        if (a === "--arg") roleArgs.push(rest[i + 1]);
        i++;
      }
    } else positional.push(a);
  }
  if (sub === "list" && (seen.has("--cmd") || seen.has("--arg"))) return refuse(`list takes no --cmd/--arg`);
  if (sub === "remove" && (seen.has("--cmd") || seen.has("--arg") || seen.has("--json"))) return refuse(`remove takes only a name, --namespace, and --state-dir`);
  if (sub === "add" && !seen.has("--cmd")) return refuse(`add needs --cmd CMD (the command the host runs; request JSON arrives on stdin, stdout JSON {result} is the result)`);
  try {
    const host = await makeHost(args);
    const ns = (host as any).namespace as string;
    if (sub === "list") {
      if (positional.length) return refuse(`list takes no name (got ${JSON.stringify(positional[0])})`);
      const roles = Object.values(readRoles(host.stateDir, ns)).sort((a, b) => a.name.localeCompare(b.name));
      if (seen.has("--json")) console.log(JSON.stringify({ namespace: ns, roles }, null, 2));
      else if (!roles.length) console.log(`no roles registered in namespace "${ns}"`);
      else for (const t of roles) console.log(`${t.name} — ${t.cmd}${t.args.length ? " " + t.args.join(" ") : ""} (registered ${t.createdAt})`);
      return 0;
    }
    if (positional.length !== 1) return refuse(`${sub} needs exactly one role name`);
    if (sub === "remove") {
      const removed = removeRole(host.stateDir, ns, positional[0]);
      console.log(JSON.stringify({ removed: removed.name, namespace: ns }, null, 2));
      return 0;
    }
    const record = addRole(host.stateDir, ns, positional[0], flag(args, "--cmd")!, roleArgs);
    console.log(JSON.stringify({ ...record, namespace: ns }, null, 2));
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}



/** Observation list (PM 2026-12-23d slice 6): a run's
 * recorded metric/event observations from its journal.
 * Flag discipline matches feedback (unknown/duplicated
 * flags refused named). */
async function cmdObserve(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`observe refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const observations = host.listObservations(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, observations }, null, 2));
    } else if (!observations.length) {
      console.log(`no observations for run ${runId}`);
    } else {
      for (const o of observations) {
        console.log(o.kind === "metric"
          ? `${o.observationId} metric "${o.name}" = ${o.value}${o.unit ? ` ${o.unit}` : ""}`
          : `${o.observationId} event "${o.name}" — ${o.message}`);
      }
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}



/** Retry list (PM 2026-12-23d slice 7): a run's journaled
 * retry attempts + exhaustions. Flag discipline matches
 * observe (unknown/duplicated flags refused named). */
async function cmdRetry(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`retry refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const retries = host.listRetries(runId);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, retries }, null, 2));
    } else if (!retries.length) {
      console.log(`no retry attempts for run ${runId}`);
    } else {
      for (const r of retries) {
        console.log(r.status === "exhausted"
          ? `retry "${r.name}" exhausted at attempt ${r.attempt}/${r.maxAttempts} (${r.reason})`
          : `retry "${r.name}" attempt ${r.attempt}/${r.maxAttempts} ${r.outcome}${r.retry ? ` — retrying after ${r.delayMs}ms` : ` (${r.reason})`}`);
      }
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Circuit list (PM 2026-12-23e slice 1): a run's
 * journaled circuit-breaker calls/transitions/refusals.
 * Flag discipline matches observe (unknown/duplicated
 * flags refused named). */
async function cmdCircuit(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`circuit refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--key", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --key/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const circuits = host.listCircuits(
      runId, seen.has("--key") ? flag(args, "--key")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, circuits }, null, 2));
    } else if (!circuits.length) {
      console.log(`no circuit-breaker decisions for run ${runId}`);
    } else {
      for (const c of circuits) {
        console.log(c.status === "call"
          ? `circuit "${c.key}" ${c.outcome} — ${c.stateBefore} -> ${c.stateAfter}, failures ${c.failures}/${c.failureThreshold} (${c.reason})`
          : `circuit "${c.key}" ${c.status}${c.reason ? ` (${c.reason})` : ""}${c.retryAfterMs ? ` — retry after ${c.retryAfterMs}ms` : ""}`);
      }
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Fallback list (PM 2026-12-23e slice 2): a run's
 * journaled fallback-chain attempts/wins/exhaustions.
 * Flag discipline matches circuit (unknown/duplicated
 * flags refused named). */
async function cmdFallback(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`fallback refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const fallbacks = host.listFallbacks(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, fallbacks }, null, 2));
    } else if (!fallbacks.length) {
      console.log(`no fallback-chain attempts for run ${runId}`);
    } else {
      for (const f of fallbacks) {
        console.log(f.status === "won"
          ? `fallback "${f.name}" won by "${f.candidate}" after ${f.attempts} attempt(s)`
          : f.status === "exhausted"
            ? `fallback "${f.name}" exhausted after ${f.attempts} attempt(s)`
            : `fallback "${f.name}" candidate "${f.candidate}" ${f.outcome}${f.next ? ` — next fallback "${f.next}"` : ` (${f.reason})`}`);
      }
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}



/** Consensus list (PM 2026-12-23e slice 3): a run's
 * journaled consensus votes/decisions/parks. Flag
 * discipline matches fallback (unknown/duplicated flags
 * refused named). */
async function cmdConsensus(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`consensus refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const votes = host.listConsensus(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, votes }, null, 2));
    } else if (!votes.length) {
      console.log(`no consensus votes for run ${runId}`);
    } else {
      for (const v of votes) {
        console.log(v.status === "decided"
          ? `consensus "${v.name}" passed — quorum ${v.quorum} reached (${v.approvals} approve, ${v.rejections} reject)`
          : v.status === "parked"
            ? `consensus "${v.name}" parked (${v.reason}) — quorum ${v.quorum} unreachable (${v.approvals} approve, ${v.rejections} reject)`
            : `consensus "${v.name}" voter "${v.voter}" voted ${v.vote} (${v.approvals} approve, ${v.rejections} reject, quorum ${v.quorum})`);
      }
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Reflection list (PM 2026-12-23e slice 4): a run's
 * journaled reflection rounds/accepts/exhaustions. Flag
 * discipline matches consensus (unknown/duplicated flags
 * refused named). */
async function cmdReflection(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`reflection refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const rounds = host.listReflection(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, rounds }, null, 2));
    } else if (!rounds.length) {
      console.log(`no reflection rounds for run ${runId}`);
    } else {
      for (const r of rounds) {
        console.log(r.status === "accepted"
          ? `reflection "${r.name}" accepted on round ${r.round} of ${r.maxRounds} — stopped (accepted)`
          : r.status === "exhausted"
            ? `reflection "${r.name}" stopped at max rounds (${r.round} of ${r.maxRounds}, max-rounds) without acceptance`
            : `reflection "${r.name}" round ${r.round} of ${r.maxRounds}: ${r.verdict}${r.score !== null ? ` (score ${r.score})` : ""}${r.stopped ? ` — stopped (${r.reason})` : ` — ${r.remaining} rounds left`}`);
      }
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** File-watch list (PM 2026-12-23e slice 5): a run's
 * journaled file-watch starts/changes/timeouts. Flag
 * discipline matches reflection. */
async function cmdFileWatch(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`file-watch refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const watches = host.listFileWatch(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, watches }, null, 2));
    } else if (!watches.length) {
      console.log(`no file watches for run ${runId}`);
    } else {
      for (const w of watches) {
        console.log(w.status === "started"
          ? `file watch "${w.name}" waiting on ${w.path} (bound ${w.timeoutMs}ms)`
          : w.status === "changed"
            ? `file watch "${w.name}" ${w.reason}: ${w.path} after ${w.waitedMs}ms (${w.polls} polls)`
            : `file watch "${w.name}" timed out after ${w.timeoutMs}ms waiting on ${w.path} (timeout)`);
      }
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Dependency-wait list (PM 2026-12-23e slice 6): a
 * run's journaled dependency-wait starts and
 * satisfied/failed/timeout terminals. Flag discipline
 * matches file-watch. */
async function cmdDependencyWait(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`dependency-wait refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const waits = host.listDependencyWait(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, waits }, null, 2));
    } else if (!waits.length) {
      console.log(`no dependency waits for run ${runId}`);
    } else {
      for (const w of waits) {
        const deps = (w.dependencies ?? [])
          .map((d: any) => `${d.kind} "${d.id}"${d.desired ? ` (${d.desired})` : ""}`)
          .join(", ");
        console.log(w.status === "started"
          ? `dependency wait "${w.name}" waiting on ${deps} (bound ${w.timeoutMs}ms)`
          : w.status === "satisfied"
            ? `dependency wait "${w.name}" satisfied: ${deps} after ${w.waitedMs}ms (${w.polls} polls)`
            : w.status === "failed"
              ? `dependency wait "${w.name}" failed: ${deps} after ${w.waitedMs}ms (failed)`
              : `dependency wait "${w.name}" timed out after ${w.timeoutMs}ms waiting on ${deps} (timeout)`);
      }
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Lineage list (PM 2026-12-23e slice 7): a run's
 * journaled lineage-recorded provenance edges, or
 * with --node the node's ancestors/descendants in
 * the recorded graph. Flag discipline matches
 * dependency-wait. */
async function cmdLineage(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`lineage refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--node", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--node/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listLineage(
      runId,
      seen.has("--name") ? flag(args, "--name")! : undefined,
      seen.has("--node") ? flag(args, "--node")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, lineage: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no lineage for run ${runId}`);
    } else {
      for (const e of entries) {
        if (e.status === "query") {
          console.log(
            `lineage "${e.name}" node "${e.node}": ancestors [${(e.ancestors ?? []).join(", ")}], ` +
            `descendants [${(e.descendants ?? []).join(", ")}] (${e.edgeCount} edges, ${e.nodeCount} nodes)`);
        } else {
          const rec = (e.recorded ?? [])
            .map((x: any) => `"${x.from}" -> "${x.to}"`).join(", ");
          console.log(
            `lineage "${e.name}" recorded ${rec || "no new edges"} ` +
            `(${e.edgeCount} edges, ${e.nodeCount} nodes; ancestors of "${e.query}": [${(e.ancestors ?? []).join(", ")}])`);
        }
      }
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Lease list (PM 2026-12-23f slice 1): a run's
 * journaled lease records. Flag discipline matches
 * lineage. */
async function cmdLease(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`lease refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listLease(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, lease: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no lease for run ${runId}`);
    } else {
      for (const e of entries) console.log(`lease "${e.name}" ${e.status} holder=${e.holder ?? "none"} expires=${e.expiresAtMs ?? "none"}${e.reclaimedFrom ? ` reclaimed from "${e.reclaimedFrom}"` : ""}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Barrier list (PM 2026-12-23f slice 2): a run's
 * journaled barrier records. Flag discipline matches
 * lineage. */
async function cmdBarrier(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`barrier refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBarrier(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, barrier: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no barrier for run ${runId}`);
    } else {
      for (const e of entries) console.log(`barrier "${e.name}" ${e.status} party=${e.party ?? "none"} arrived=[${(e.arrived ?? []).join(",")}] quorum=${e.quorum}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** PriorityQueue list (PM 2026-12-23f slice 3): a run's
 * journaled priority-queue records. Flag discipline matches
 * lineage. */
async function cmdPriorityQueue(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`priority-queue refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listPriorityQueue(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, priorityQueue: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no priority-queue for run ${runId}`);
    } else {
      for (const e of entries) console.log(`priority-queue "${e.name}" ${e.status} item=${e.item ?? "none"} pending=[${(e.pending ?? []).join(",")}] inflight=[${(e.inflight ?? []).join(",")}] dead=[${(e.dead ?? []).join(",")}]`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Sampling list (PM 2026-12-23f slice 4): a run's
 * journaled sampling records. Flag discipline matches
 * lineage. */
async function cmdSampling(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`sampling refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSampling(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, sampling: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no sampling for run ${runId}`);
    } else {
      for (const e of entries) console.log(`sampling "${e.name}" seed=${e.seed} count=${e.count} sample=[${(e.sample ?? []).join(",")}] algorithm=${e.algorithm}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Diff list (PM 2026-12-23f slice 5): a run's
 * journaled diff records. Flag discipline matches
 * lineage. */
async function cmdDiff(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`diff refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listDiff(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, diff: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no diff for run ${runId}`);
    } else {
      for (const e of entries) console.log(`diff "${e.name}" ${e.total} changes (+${e.added} -${e.removed} ~${e.changed})${e.identical ? " identical" : ""}: ${(e.changes ?? []).map((c: any) => `${c.kind} ${c.path}`).join(", ")}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Assertion verbs (PM 2026-12-23f slice 6): list a
 * run's journaled assertions, override/fail a parked
 * assertion. Flag discipline matches feedback. */
async function cmdAssertion(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`assertion refused: ${msg} — nothing queued`);
    return 1;
  };
  if (sub !== "list" && sub !== "override" && sub !== "fail") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list|override|fail`);
  }
  const known = new Set(["--name", "--by", "--reason", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--by/--reason/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`${sub} needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    if (sub === "list") {
      if (seen.has("--by") || seen.has("--reason")) {
        return refuse(`list takes no --by/--reason`);
      }
      const entries = host.listAssertion(
        runId, seen.has("--name") ? flag(args, "--name")! : undefined);
      if (seen.has("--json")) {
        console.log(JSON.stringify({ runId, assertion: entries }, null, 2));
      } else if (!entries.length) {
        console.log(`no assertion for run ${runId}`);
      } else {
        for (const e of entries) {
          console.log(
            `assertion "${e.name}" ${e.status}: ${e.message ?? ""}` +
            (e.by ? ` (by ${e.by}${e.reason ? `: ${e.reason}` : ""})` : ""));
        }
      }
      return 0;
    }
    if (seen.has("--json") || seen.has("--name")) {
      return refuse(`${sub} takes no --json/--name`);
    }
    const answer = host.deliverAssertion(runId, {
      decision: sub,
      ...(seen.has("--by") ? { by: flag(args, "--by")! } : {}),
      ...(seen.has("--reason") ? { reason: flag(args, "--reason")! } : {}),
    });
    console.log(JSON.stringify({
      runId, ...answer,
      next: `agentts queue run --state-dir ${host.stateDir}`,
    }, null, 2));
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Routing list (PM 2026-12-23f slice 7): a run's
 * journaled routing records. Flag discipline matches
 * lineage. */
async function cmdRouting(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`routing refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listRouting(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, routing: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no routing for run ${runId}`);
    } else {
      for (const e of entries) console.log(`routing "${e.name}" -> ${e.target} (${e.matchedRuleIndex >= 0 ? `rule ${e.matchedRuleIndex}` : e.reason})`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Deduplication list (PM 2026-12-23g slice 1): a run's
 * journaled deduplication records. Flag discipline matches
 * lineage. */
async function cmdDeduplication(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`deduplication refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listDeduplication(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, deduplication: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no deduplication for run ${runId}`);
    } else {
      for (const e of entries) console.log(`deduplication "${e.name}" ${e.item} ${e.duplicate ? "duplicate" : "seen"} (seen=${e.seenCount}/${e.window})`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Batching list (PM 2026-12-23g slice 2): a run's
 * journaled batching records. Flag discipline matches
 * lineage. */
async function cmdBatching(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`batching refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBatching(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, batching: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no batching for run ${runId}`);
    } else {
      for (const e of entries) console.log(`batching "${e.name}" ${e.status === "batching-flushed" ? `flushed [${(e.batch ?? []).join(",")}] (${e.flushReason}${e.partial ? ", partial" : ""})` : e.status === "batching-added" ? `added ${e.item} pending=${e.pendingCount}` : `status pending=${e.pendingCount}`}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Aggregation list (PM 2026-12-23g slice 3): a run's
 * journaled aggregation records. Flag discipline matches
 * lineage. */
async function cmdAggregation(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`aggregation refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listAggregation(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, aggregation: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no aggregation for run ${runId}`);
    } else {
      for (const e of entries) console.log(`aggregation "${e.name}" count=${e.count} sum=${e.sum} min=${e.min} max=${e.max} avg=${e.avg}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Ranking list (PM 2026-12-23g slice 4): a run's
 * journaled ranking records. Flag discipline matches
 * lineage. */
async function cmdRanking(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`ranking refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listRanking(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, ranking: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no ranking for run ${runId}`);
    } else {
      for (const e of entries) console.log(`ranking "${e.name}" ${(e.ranked ?? []).map((r: any) => `${r.rank}:${r.name}=${r.score}`).join(" ")}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Join list (PM 2026-12-23g slice 5): a run's
 * journaled join records. Flag discipline matches
 * lineage. */
async function cmdJoin(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`join refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listJoin(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, join: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no join for run ${runId}`);
    } else {
      for (const e of entries) console.log(`join "${e.name}" ${e.status === "join-joined" ? `joined ${e.key}: ${e.leftItem}+${e.rightItem}` : e.status === "join-arrived" ? `${e.side} ${e.key}=${e.item}${e.matched ? " matched" : ""}` : e.status === "join-closed" ? `closed unmatchedLeft=[${(e.unmatchedLeft ?? []).join(",")}] unmatchedRight=[${(e.unmatchedRight ?? []).join(",")}]` : `status pendingLeft=[${(e.pendingLeft ?? []).join(",")}] pendingRight=[${(e.pendingRight ?? []).join(",")}]`}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** WindowCounter list (PM 2026-12-23g slice 6): a run's
 * journaled window-counter records. Flag discipline matches
 * lineage. */
async function cmdWindowCounter(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`window-counter refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listWindowCounter(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, windowCounter: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no window-counter for run ${runId}`);
    } else {
      for (const e of entries) console.log(`window-counter "${e.name}" ${e.mode} count=${e.count}/${e.limit} ${e.allowed ? "allowed" : "over-limit"}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Semaphore list (PM 2026-12-23g slice 7): a run's
 * journaled semaphore records. Flag discipline matches
 * lineage. */
async function cmdSemaphore(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`semaphore refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSemaphore(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, semaphore: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no semaphore for run ${runId}`);
    } else {
      for (const e of entries) console.log(`semaphore "${e.name}" ${e.action} ${e.holder} holders=[${(e.holders ?? []).join(",")}] available=${e.available}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Cache list (PM 2026-12-23h slice 1): a run's
 * journaled cache records. Flag discipline matches
 * lineage. */
async function cmdCache(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`cache refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listCache(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, cache: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no cache for run ${runId}`);
    } else {
      for (const e of entries) console.log(`cache "${e.name}" ${e.key} ${e.op} ${e.entryStatus} version=${e.version}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Pagination list (PM 2026-12-23h slice 2): a run's
 * journaled pagination records. Flag discipline
 * matches lineage. */
async function cmdPagination(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`pagination refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listPagination(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, pagination: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no pagination for run ${runId}`);
    } else {
      for (const e of entries) console.log(`pagination "${e.name}" ${e.op} ${e.pageStatus} offset=${e.offset}->${e.nextOffset}/${e.total} done=${e.done}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Debounce list (PM 2026-12-23h slice 3): a run's
 * journaled debounce records. Flag discipline
 * matches lineage. */
async function cmdDebounce(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`debounce refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listDebounce(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, debounce: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no debounce for run ${runId}`);
    } else {
      for (const e of entries) console.log(`debounce "${e.name}" ${e.op} ${e.burstStatus} pending=${e.pending} burst=${e.burst}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Fencing list (PM 2026-12-23h slice 4): a run's
 * journaled fencing records. Flag discipline
 * matches lineage. */
async function cmdFencing(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`fencing refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listFencing(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, fencing: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no fencing for run ${runId}`);
    } else {
      for (const e of entries) console.log(`fencing "${e.name}" ${e.op} ${e.holder} ${e.fenceStatus} token=${e.token}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Outbox list (PM 2026-12-23h slice 5): a run's
 * journaled outbox records. Flag discipline matches
 * lineage. */
async function cmdOutbox(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`outbox refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listOutbox(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, outbox: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no outbox for run ${runId}`);
    } else {
      for (const e of entries) console.log(`outbox "${e.name}" ${e.op} ${e.id} ${e.messageStatus} pending=${e.pending}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Feature-flag list (PM 2026-12-23h slice 6): a
 * run's journaled feature-flag records. Flag
 * discipline matches lineage. */
async function cmdFeatureFlag(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`feature-flag refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listFeatureFlag(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, featureFlag: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no feature-flag for run ${runId}`);
    } else {
      for (const e of entries) console.log(`feature-flag "${e.name}" ${e.op} ${e.flag} ${e.flagStatus} bucket=${e.bucket} enabled=${e.enabled}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Schema-migration list (PM 2026-12-23h slice 7):
 * a run's journaled schema-migration records. Flag
 * discipline matches lineage. */
async function cmdSchemaMigration(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`schema-migration refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSchemaMigration(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, schemaMigration: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no schema-migration for run ${runId}`);
    } else {
      for (const e of entries) console.log(`schema-migration "${e.name}" ${e.op} ${e.migrationStatus} ${e.fromVersion}->${e.toVersion} current=${e.currentVersion}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Quota list (PM 2026-12-23i slice 1):
 * a run's journaled quota records. Flag
 * discipline matches lineage. */
async function cmdQuota(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`quota refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listQuota(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, quota: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no quota for run ${runId}`);
    } else {
      for (const e of entries) console.log(`quota "${e.name}" ${e.op} ${e.quotaStatus} used=${e.used}/${e.limit} remaining=${e.remaining}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Snapshot-diff list (PM 2026-12-23i slice 2):
 * a run's journaled snapshot-diff records. Flag
 * discipline matches lineage. */
async function cmdSnapshotDiff(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`snapshot-diff refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSnapshotDiff(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, snapshotDiff: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no snapshot-diff for run ${runId}`);
    } else {
      for (const e of entries) console.log(`snapshot-diff "${e.name}" ${e.op} ${e.snapshotDiffStatus} snapshot=${e.snapshot} against=${e.against}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Vector-clock list (PM 2026-12-23i slice 3):
 * a run's journaled vector-clock records. Flag
 * discipline matches lineage. */
async function cmdVectorClock(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`vector-clock refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listVectorClock(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, vectorClock: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no vector-clock for run ${runId}`);
    } else {
      for (const e of entries) console.log(`vector-clock "${e.name}" ${e.op} ${e.vectorClockStatus} node=${e.node} relation=${e.relation} ticks=${e.ticks}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Leader-election list (PM 2026-12-23i slice 4):
 * a run's journaled leader-election records. Flag
 * discipline matches lineage. */
async function cmdLeaderElection(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`leader-election refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listLeaderElection(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, leaderElection: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no leader-election for run ${runId}`);
    } else {
      for (const e of entries) console.log(`leader-election "${e.name}" ${e.op} ${e.leaderElectionStatus} leader=${e.leader} term=${e.term} heartbeats=${e.heartbeats}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Merkle-proof list (PM 2026-12-23i slice 5):
 * a run's journaled merkle-proof records. Flag
 * discipline matches lineage. */
async function cmdMerkleProof(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`merkle-proof refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listMerkleProof(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, merkleProof: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no merkle-proof for run ${runId}`);
    } else {
      for (const e of entries) console.log(`merkle-proof "${e.name}" ${e.op} ${e.merkleProofStatus} leaves=${e.leaves} valid=${e.valid} root=${String(e.root).slice(0, 12)}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Blackboard list (PM 2026-12-23i slice 6):
 * a run's journaled blackboard records. Flag
 * discipline matches lineage. */
async function cmdBlackboard(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`blackboard refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBlackboard(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, blackboard: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no blackboard for run ${runId}`);
    } else {
      for (const e of entries) console.log(`blackboard "${e.name}" ${e.op} ${e.blackboardStatus} id=${e.id} claimedBy=${e.claimedBy} open=[${(e.open ?? []).join(",")}]`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Drift-detection list (PM 2026-12-23i slice 7):
 * a run's journaled drift-detection records. Flag
 * discipline matches lineage. */
async function cmdDriftDetection(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`drift-detection refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listDriftDetection(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, driftDetection: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no drift-detection for run ${runId}`);
    } else {
      for (const e of entries) console.log(`drift-detection "${e.name}" ${e.op} ${e.driftDetectionStatus} mean=${e.mean} shift=${e.shift} checks=${e.checks}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Bloom-filter list (PM 2026-12-23j slice 1):
 * a run's journaled bloom-filter records. Flag
 * discipline matches lineage. */
async function cmdBloomFilter(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`bloom-filter refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBloomFilter(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, bloomFilter: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no bloom-filter for run ${runId}`);
    } else {
      for (const e of entries) console.log(`bloom-filter "${e.name}" ${e.op} ${e.bloomFilterStatus} item=${e.item} items=${e.items} setBits=${e.setBits}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** HyperLogLog list (PM 2026-12-23j slice 2):
 * a run's journaled hyperloglog records. Flag
 * discipline matches lineage. */
async function cmdHyperLogLog(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`hyperloglog refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listHyperLogLog(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, hyperLogLog: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no hyperloglog for run ${runId}`);
    } else {
      for (const e of entries) console.log(`hyperloglog "${e.name}" ${e.op} ${e.hyperLogLogStatus} item=${e.item} items=${e.items} estimate=${e.estimate}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Escrow list (PM 2026-12-23j slice 3):
 * a run's journaled escrow records. Flag
 * discipline matches lineage. */
async function cmdEscrow(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`escrow refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listEscrow(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, escrow: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no escrow for run ${runId}`);
    } else {
      for (const e of entries) console.log(`escrow "${e.name}" ${e.op} ${e.escrowStatus} amount=${e.amount} by=${e.by} to=${e.to} settles=${e.settles}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Auction list (PM 2026-12-23j slice 4):
 * a run's journaled auction records. Flag
 * discipline matches lineage. */
async function cmdAuction(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`auction refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listAuction(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, auction: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no auction for run ${runId}`);
    } else {
      for (const e of entries) console.log(`auction "${e.name}" ${e.op} ${e.auctionStatus} item=${e.item} highBid=${e.highBid} highBidder=${e.highBidder} winner=${e.winner}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Invite list (PM 2026-12-23j slice 5):
 * a run's journaled invite records. Flag
 * discipline matches lineage. */
async function cmdInvite(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`invite refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listInvite(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, invite: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no invite for run ${runId}`);
    } else {
      for (const e of entries) console.log(`invite "${e.name}" ${e.op} ${e.inviteStatus} uses=${e.uses} maxUses=${e.maxUses} remaining=${e.remaining} by=${e.by}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Streak list (PM 2026-12-23j slice 6):
 * a run's journaled streak records. Flag
 * discipline matches lineage. */
async function cmdStreak(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`streak refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listStreak(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, streak: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no streak for run ${runId}`);
    } else {
      for (const e of entries) console.log(`streak "${e.name}" ${e.op} ${e.streakStatus} outcome=${e.outcome} currentFailures=${e.currentFailures} alert=${e.alert}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Calibration list (PM 2026-12-23j slice 7):
 * a run's journaled calibration records. Flag
 * discipline matches lineage. */
async function cmdCalibration(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`calibration refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listCalibration(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, calibration: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no calibration for run ${runId}`);
    } else {
      for (const e of entries) console.log(`calibration "${e.name}" ${e.op} ${e.calibrationStatus} records=${e.records} brier=${e.brier} accuracy=${e.accuracy}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Count-min-sketch list (PM 2026-12-23k slice 1):
 * a run's journaled count-min-sketch records. Flag
 * discipline matches lineage. */
async function cmdCountMinSketch(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`count-min-sketch refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listCountMinSketch(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, countMinSketch: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no count-min-sketch for run ${runId}`);
    } else {
      for (const e of entries) console.log(`count-min-sketch "${e.name}" ${e.op} ${e.countMinSketchStatus} item=${e.item} estimate=${e.estimate} total=${e.total}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Reservoir list (PM 2026-12-23k slice 2):
 * a run's journaled reservoir records. Flag
 * discipline matches lineage. */
async function cmdReservoir(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`reservoir refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listReservoir(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, reservoir: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no reservoir for run ${runId}`);
    } else {
      for (const e of entries) console.log(`reservoir "${e.name}" ${e.op} ${e.reservoirStatus} item=${e.item} seen=${e.seen} replacements=${e.replacements}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Gossip list (PM 2026-12-23k slice 3):
 * a run's journaled gossip records. Flag
 * discipline matches lineage. */
async function cmdGossip(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`gossip refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listGossip(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, gossip: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no gossip for run ${runId}`);
    } else {
      for (const e of entries) console.log(`gossip "${e.name}" ${e.op} ${e.gossipStatus} peer=${e.peer} version=${e.version} peers=${e.peers} totalVersion=${e.totalVersion}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Anti-entropy list (PM 2026-12-23k slice 4):
 * a run's journaled anti-entropy records. Flag
 * discipline matches lineage. */
async function cmdAntiEntropy(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`anti-entropy refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listAntiEntropy(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, antiEntropy: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no anti-entropy for run ${runId}`);
    } else {
      for (const e of entries) console.log(`anti-entropy "${e.name}" ${e.op} ${e.antiEntropyStatus} key=${e.key} entries=${e.entries} digest=${e.digest} divergent=${e.divergent}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Two-phase-commit list (PM 2026-12-23k slice 5):
 * a run's journaled two-phase-commit records. Flag
 * discipline matches lineage. */
async function cmdTwoPhaseCommit(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`two-phase-commit refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listTwoPhaseCommit(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, twoPhaseCommit: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no two-phase-commit for run ${runId}`);
    } else {
      for (const e of entries) console.log(`two-phase-commit "${e.name}" ${e.op} ${e.twoPhaseCommitStatus} participant=${e.participant} participants=${e.participants} yes=${e.yesVotes} no=${e.noVotes} decision=${e.decision}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Log-replication list (PM 2026-12-23k slice 6):
 * a run's journaled log-replication records. Flag
 * discipline matches lineage. */
async function cmdLogReplication(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`log-replication refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listLogReplication(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, logReplication: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no log-replication for run ${runId}`);
    } else {
      for (const e of entries) console.log(`log-replication "${e.name}" ${e.op} ${e.logReplicationStatus} entry=${e.entry} follower=${e.follower} index=${e.index} entries=${e.entries} commitIndex=${e.commitIndex}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** CRDT-counter list (PM 2026-12-23k slice 7):
 * a run's journaled crdt-counter records. Flag
 * discipline matches lineage. */
async function cmdCrdtCounter(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`crdt-counter refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listCrdtCounter(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, crdtCounter: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no crdt-counter for run ${runId}`);
    } else {
      for (const e of entries) console.log(`crdt-counter "${e.name}" ${e.op} ${e.crdtCounterStatus} replica=${e.replica} total=${e.total} replicas=${e.replicas} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Bulkhead list (PM 2026-12-23l slice 1):
 * a run's journaled bulkhead records. Flag
 * discipline matches lineage. */
async function cmdBulkhead(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`bulkhead refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBulkhead(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, bulkhead: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no bulkhead for run ${runId}`);
    } else {
      for (const e of entries) console.log(`bulkhead "${e.name}" ${e.op} ${e.bulkheadStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Token-bucket list (PM 2026-12-23l slice 2):
 * a run's journaled token-bucket records. Flag
 * discipline matches lineage. */
async function cmdTokenBucket(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`token-bucket refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listTokenBucket(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, tokenBucket: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no token-bucket for run ${runId}`);
    } else {
      for (const e of entries) console.log(`token-bucket "${e.name}" ${e.op} ${e.tokenBucketStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Consistent-hash list (PM 2026-12-23l slice 3):
 * a run's journaled consistent-hash records. Flag
 * discipline matches lineage. */
async function cmdConsistentHash(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`consistent-hash refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listConsistentHash(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, consistentHash: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no consistent-hash for run ${runId}`);
    } else {
      for (const e of entries) console.log(`consistent-hash "${e.name}" ${e.op} ${e.consistentHashStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Quorum-read list (PM 2026-12-23l slice 4):
 * a run's journaled quorum-read records. Flag
 * discipline matches lineage. */
async function cmdQuorumRead(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`quorum-read refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listQuorumRead(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, quorumRead: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no quorum-read for run ${runId}`);
    } else {
      for (const e of entries) console.log(`quorum-read "${e.name}" ${e.op} ${e.quorumReadStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Shard-map list (PM 2026-12-23l slice 5):
 * a run's journaled shard-map records. Flag
 * discipline matches lineage. */
async function cmdShardMap(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`shard-map refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listShardMap(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, shardMap: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no shard-map for run ${runId}`);
    } else {
      for (const e of entries) console.log(`shard-map "${e.name}" ${e.op} ${e.shardMapStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** MinHash list (PM 2026-12-23l slice 6):
 * a run's journaled minhash records. Flag
 * discipline matches lineage. */
async function cmdMinHash(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`minhash refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listMinHash(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, minHash: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no minhash for run ${runId}`);
    } else {
      for (const e of entries) console.log(`minhash "${e.name}" ${e.op} ${e.minHashStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** T-digest list (PM 2026-12-23l slice 7):
 * a run's journaled t-digest records. Flag
 * discipline matches lineage. */
async function cmdTDigest(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`t-digest refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listTDigest(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, tDigest: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no t-digest for run ${runId}`);
    } else {
      for (const e of entries) console.log(`t-digest "${e.name}" ${e.op} ${e.tDigestStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** UCB-bandit list (PM 2026-12-23m slice 1):
 * a run's journaled ucb-bandit records. Flag
 * discipline matches lineage. */
async function cmdUcbBandit(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`ucb-bandit refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listUcbBandit(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, ucbBandit: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no ucb-bandit for run ${runId}`);
    } else {
      for (const e of entries) console.log(`ucb-bandit "${e.name}" ${e.op} ${e.ucbBanditStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Beam-search list (PM 2026-12-23m slice 2):
 * a run's journaled beam-search records. Flag
 * discipline matches lineage. */
async function cmdBeamSearch(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`beam-search refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBeamSearch(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, beamSearch: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no beam-search for run ${runId}`);
    } else {
      for (const e of entries) console.log(`beam-search "${e.name}" ${e.op} ${e.beamSearchStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Union-find list (PM 2026-12-23m slice 3):
 * a run's journaled union-find records. Flag
 * discipline matches lineage. */
async function cmdUnionFind(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`union-find refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listUnionFind(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, unionFind: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no union-find for run ${runId}`);
    } else {
      for (const e of entries) console.log(`union-find "${e.name}" ${e.op} ${e.unionFindStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Inverted-index list (PM 2026-12-23m slice 4):
 * a run's journaled inverted-index records. Flag
 * discipline matches lineage. */
async function cmdInvertedIndex(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`inverted-index refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listInvertedIndex(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, invertedIndex: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no inverted-index for run ${runId}`);
    } else {
      for (const e of entries) console.log(`inverted-index "${e.name}" ${e.op} ${e.invertedIndexStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Watermark list (PM 2026-12-23m slice 5):
 * a run's journaled watermark records. Flag
 * discipline matches lineage. */
async function cmdWatermark(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`watermark refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listWatermark(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, watermark: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no watermark for run ${runId}`);
    } else {
      for (const e of entries) console.log(`watermark "${e.name}" ${e.op} ${e.watermarkStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** MVCC list (PM 2026-12-23m slice 6):
 * a run's journaled mvcc records. Flag
 * discipline matches lineage. */
async function cmdMvcc(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`mvcc refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listMvcc(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, mvcc: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no mvcc for run ${runId}`);
    } else {
      for (const e of entries) console.log(`mvcc "${e.name}" ${e.op} ${e.mvccStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** OR-set list (PM 2026-12-23m slice 7):
 * a run's journaled or-set records. Flag
 * discipline matches lineage. */
async function cmdOrSet(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`or-set refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listOrSet(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, orSet: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no or-set for run ${runId}`);
    } else {
      for (const e of entries) console.log(`or-set "${e.name}" ${e.op} ${e.orSetStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Capability-attenuation list (PM 2026-12-23n slice 1):
 * a run's journaled capability-attenuation records. Flag
 * discipline matches lineage. */
async function cmdCapabilityAttenuation(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`capability-attenuation refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listCapabilityAttenuation(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, capabilityAttenuation: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no capability-attenuation for run ${runId}`);
    } else {
      for (const e of entries) console.log(`capability-attenuation "${e.name}" ${e.op} ${e.capabilityAttenuationStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Hash-chain audit list (PM 2026-12-23n slice 2):
 * a run's journaled hash-chain-audit records. Flag
 * discipline matches lineage. */
async function cmdHashChainAudit(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`hash-chain-audit refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listHashChainAudit(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, hashChainAudit: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no hash-chain-audit for run ${runId}`);
    } else {
      for (const e of entries) console.log(`hash-chain-audit "${e.name}" ${e.op} ${e.hashChainAuditStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Policy-decision list (PM 2026-12-23n slice 3):
 * a run's journaled policy-decision records. Flag
 * discipline matches lineage. */
async function cmdPolicyDecision(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`policy-decision refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listPolicyDecision(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, policyDecision: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no policy-decision for run ${runId}`);
    } else {
      for (const e of entries) console.log(`policy-decision "${e.name}" ${e.op} ${e.policyDecisionStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** EDF-scheduler list (PM 2026-12-23n slice 4):
 * a run's journaled edf-scheduler records. Flag
 * discipline matches lineage. */
async function cmdEdfScheduler(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`edf-scheduler refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listEdfScheduler(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, edfScheduler: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no edf-scheduler for run ${runId}`);
    } else {
      for (const e of entries) console.log(`edf-scheduler "${e.name}" ${e.op} ${e.edfSchedulerStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Weighted-fair-queue list (PM 2026-12-23n slice 5):
 * a run's journaled weighted-fair-queue records. Flag
 * discipline matches lineage. */
async function cmdWeightedFairQueue(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`weighted-fair-queue refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listWeightedFairQueue(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, weightedFairQueue: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no weighted-fair-queue for run ${runId}`);
    } else {
      for (const e of entries) console.log(`weighted-fair-queue "${e.name}" ${e.op} ${e.weightedFairQueueStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** A-star planner list (PM 2026-12-23n slice 6):
 * a run's journaled a-star-planner records. Flag
 * discipline matches lineage. */
async function cmdAStarPlanner(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`a-star-planner refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listAStarPlanner(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, aStarPlanner: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no a-star-planner for run ${runId}`);
    } else {
      for (const e of entries) console.log(`a-star-planner "${e.name}" ${e.op} ${e.aStarPlannerStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Topological-plan list (PM 2026-12-23n slice 7):
 * a run's journaled topological-plan records. Flag
 * discipline matches lineage. */
async function cmdTopologicalPlan(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`topological-plan refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listTopologicalPlan(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, topologicalPlan: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no topological-plan for run ${runId}`);
    } else {
      for (const e of entries) console.log(`topological-plan "${e.name}" ${e.op} ${e.topologicalPlanStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Knapsack list (PM 2026-12-23o slice 1):
 * a run's journaled knapsack records. Flag
 * discipline matches lineage. */
async function cmdKnapsack(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`knapsack refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listKnapsack(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, knapsack: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no knapsack for run ${runId}`);
    } else {
      for (const e of entries) console.log(`knapsack "${e.name}" ${e.op} ${e.knapsackStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** StableMatching list (PM 2026-12-23o slice 2):
 * a run's journaled stable-matching records. Flag
 * discipline matches lineage. */
async function cmdStableMatching(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`stable-matching refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listStableMatching(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, stableMatching: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no stable-matching for run ${runId}`);
    } else {
      for (const e of entries) console.log(`stable-matching "${e.name}" ${e.op} ${e.stableMatchingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** AhoCorasick list (PM 2026-12-23o slice 3):
 * a run's journaled aho-corasick records. Flag
 * discipline matches lineage. */
async function cmdAhoCorasick(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`aho-corasick refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listAhoCorasick(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, ahoCorasick: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no aho-corasick for run ${runId}`);
    } else {
      for (const e of entries) console.log(`aho-corasick "${e.name}" ${e.op} ${e.ahoCorasickStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Trie list (PM 2026-12-23o slice 4):
 * a run's journaled trie records. Flag
 * discipline matches lineage. */
async function cmdTrie(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`trie refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listTrie(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, trie: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no trie for run ${runId}`);
    } else {
      for (const e of entries) console.log(`trie "${e.name}" ${e.op} ${e.trieStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Viterbi list (PM 2026-12-23o slice 5):
 * a run's journaled viterbi records. Flag
 * discipline matches lineage. */
async function cmdViterbi(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`viterbi refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listViterbi(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, viterbi: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no viterbi for run ${runId}`);
    } else {
      for (const e of entries) console.log(`viterbi "${e.name}" ${e.op} ${e.viterbiStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** PageRank list (PM 2026-12-23o slice 6):
 * a run's journaled pagerank records. Flag
 * discipline matches lineage. */
async function cmdPageRank(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`pagerank refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listPageRank(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, pageRank: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no pagerank for run ${runId}`);
    } else {
      for (const e of entries) console.log(`pagerank "${e.name}" ${e.op} ${e.pageRankStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Singleflight list (PM 2026-12-23o slice 7):
 * a run's journaled singleflight records. Flag
 * discipline matches lineage. */
async function cmdSingleflight(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`singleflight refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSingleflight(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, singleflight: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no singleflight for run ${runId}`);
    } else {
      for (const e of entries) console.log(`singleflight "${e.name}" ${e.op} ${e.singleflightStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Edit-distance list (PM 2026-12-23p slice 1):
 * a run's journaled edit-distance records. Flag
 * discipline matches lineage. */
async function cmdEditDistance(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`edit-distance refused: ${msg} — nothing listed`);
    return 1;
  }
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listEditDistance(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, editDistance: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no edit-distance for run ${runId}`);
    } else {
      for (const e of entries) console.log(`edit-distance "${e.name}" ${e.op} ${e.editDistanceStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Interval-scheduling list (PM 2026-12-23p slice 2):
 * a run's journaled interval-scheduling records. Flag
 * discipline matches lineage. */
async function cmdIntervalScheduling(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`interval-scheduling refused: ${msg} — nothing listed`);
    return 1;
  }
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listIntervalScheduling(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, intervalScheduling: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no interval-scheduling for run ${runId}`);
    } else {
      for (const e of entries) console.log(`interval-scheduling "${e.name}" ${e.op} ${e.intervalSchedulingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Huffman list (PM 2026-12-23p slice 3):
 * a run's journaled huffman records. Flag
 * discipline matches lineage. */
async function cmdHuffman(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`huffman refused: ${msg} — nothing listed`);
    return 1;
  }
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listHuffman(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, huffman: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no huffman for run ${runId}`);
    } else {
      for (const e of entries) console.log(`huffman "${e.name}" ${e.op} ${e.huffmanStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Kruskal list (PM 2026-12-23p slice 4):
 * a run's journaled kruskal records. Flag
 * discipline matches lineage. */
async function cmdKruskal(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`kruskal refused: ${msg} — nothing listed`);
    return 1;
  }
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listKruskal(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, kruskal: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no kruskal for run ${runId}`);
    } else {
      for (const e of entries) console.log(`kruskal "${e.name}" ${e.op} ${e.kruskalStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** K-means list (PM 2026-12-23p slice 5):
 * a run's journaled k-means records. Flag
 * discipline matches lineage. */
async function cmdKMeans(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`k-means refused: ${msg} — nothing listed`);
    return 1;
  }
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listKMeans(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, kMeans: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no k-means for run ${runId}`);
    } else {
      for (const e of entries) console.log(`k-means "${e.name}" ${e.op} ${e.kMeansStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Naive-Bayes list (PM 2026-12-23p slice 6):
 * a run's journaled naive-bayes records. Flag
 * discipline matches lineage. */
async function cmdNaiveBayes(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`naive-bayes refused: ${msg} — nothing listed`);
    return 1;
  }
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listNaiveBayes(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, naiveBayes: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no naive-bayes for run ${runId}`);
    } else {
      for (const e of entries) console.log(`naive-bayes "${e.name}" ${e.op} ${e.naiveBayesStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Kalman-filter list (PM 2026-12-23p slice 7):
 * a run's journaled kalman-filter records. Flag
 * discipline matches lineage. */
async function cmdKalmanFilter(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`kalman-filter refused: ${msg} — nothing listed`);
    return 1;
  }
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listKalmanFilter(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, kalmanFilter: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no kalman-filter for run ${runId}`);
    } else {
      for (const e of entries) console.log(`kalman-filter "${e.name}" ${e.op} ${e.kalmanFilterStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Dijkstra list (PM 2026-12-23q slice 1):
 * a run's journaled dijkstra records. Flag
 * discipline matches lineage. */
async function cmdDijkstra(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`dijkstra refused: ${msg} — nothing listed`);
    return 1;
  }
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listDijkstra(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, dijkstra: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no dijkstra for run ${runId}`);
    } else {
      for (const e of entries) console.log(`dijkstra "${e.name}" ${e.op} ${e.dijkstraStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Fenwick-tree list (PM 2026-12-23q slice 2):
 * a run's journaled fenwick-tree records. Flag
 * discipline matches lineage. */
async function cmdFenwickTree(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`fenwick-tree refused: ${msg} — nothing listed`);
    return 1;
  }
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listFenwickTree(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, fenwickTree: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no fenwick-tree for run ${runId}`);
    } else {
      for (const e of entries) console.log(`fenwick-tree "${e.name}" ${e.op} ${e.fenwickTreeStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** KMP list (PM 2026-12-23q slice 3):
 * a run's journaled kmp records. Flag
 * discipline matches lineage. */
async function cmdKmp(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`kmp refused: ${msg} — nothing listed`);
    return 1;
  }
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listKmp(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, kmp: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no kmp for run ${runId}`);
    } else {
      for (const e of entries) console.log(`kmp "${e.name}" ${e.op} ${e.kmpStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** LCS list (PM 2026-12-23q slice 4):
 * a run's journaled lcs records. Flag
 * discipline matches lineage. */
async function cmdLcs(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`lcs refused: ${msg} — nothing listed`);
    return 1;
  }
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listLcs(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, lcs: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no lcs for run ${runId}`);
    } else {
      for (const e of entries) console.log(`lcs "${e.name}" ${e.op} ${e.lcsStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Convex-hull list (PM 2026-12-23q slice 5):
 * a run's journaled convex-hull records. Flag
 * discipline matches lineage. */
async function cmdConvexHull(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`convex-hull refused: ${msg} — nothing listed`);
    return 1;
  }
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listConvexHull(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, convexHull: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no convex-hull for run ${runId}`);
    } else {
      for (const e of entries) console.log(`convex-hull "${e.name}" ${e.op} ${e.convexHullStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Matrix-chain list (PM 2026-12-23q slice 6):
 * a run's journaled matrix-chain records. Flag
 * discipline matches lineage. */
async function cmdMatrixChain(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`matrix-chain refused: ${msg} — nothing listed`);
    return 1;
  }
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listMatrixChain(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, matrixChain: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no matrix-chain for run ${runId}`);
    } else {
      for (const e of entries) console.log(`matrix-chain "${e.name}" ${e.op} ${e.matrixChainStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Bipartite-matching list (PM 2026-12-23q slice 7):
 * a run's journaled bipartite-matching records. Flag
 * discipline matches lineage. */
async function cmdBipartiteMatching(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`bipartite-matching refused: ${msg} — nothing listed`);
    return 1;
  }
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBipartiteMatching(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, bipartiteMatching: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no bipartite-matching for run ${runId}`);
    } else {
      for (const e of entries) console.log(`bipartite-matching "${e.name}" ${e.op} ${e.bipartiteMatchingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Bellman-Ford list (PM 2026-12-23r slice 1):
 * a run's journaled bellman-ford records. Flag
 * discipline matches lineage. */
async function cmdBellmanFord(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`bellman-ford refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBellmanFord(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, bellmanFord: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no bellman-ford for run ${runId}`);
    } else {
      for (const e of entries) console.log(`bellman-ford "${e.name}" ${e.op} ${e.bellmanFordStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Segment-tree list (PM 2026-12-23r slice 2):
 * a run's journaled segment-tree records. Flag
 * discipline matches lineage. */
async function cmdSegmentTree(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`segment-tree refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSegmentTree(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, segmentTree: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no segment-tree for run ${runId}`);
    } else {
      for (const e of entries) console.log(`segment-tree "${e.name}" ${e.op} ${e.segmentTreeStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Rabin-Karp list (PM 2026-12-23r slice 3):
 * a run's journaled rabin-karp records. Flag
 * discipline matches lineage. */
async function cmdRabinKarp(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`rabin-karp refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listRabinKarp(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, rabinKarp: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no rabin-karp for run ${runId}`);
    } else {
      for (const e of entries) console.log(`rabin-karp "${e.name}" ${e.op} ${e.rabinKarpStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Suffix-array list (PM 2026-12-23r slice 4):
 * a run's journaled suffix-array records. Flag
 * discipline matches lineage. */
async function cmdSuffixArray(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`suffix-array refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSuffixArray(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, suffixArray: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no suffix-array for run ${runId}`);
    } else {
      for (const e of entries) console.log(`suffix-array "${e.name}" ${e.op} ${e.suffixArrayStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Tarjan-SCC list (PM 2026-12-23r slice 5):
 * a run's journaled tarjan-scc records. Flag
 * discipline matches lineage. */
async function cmdTarjanScc(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`tarjan-scc refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listTarjanScc(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, tarjanScc: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no tarjan-scc for run ${runId}`);
    } else {
      for (const e of entries) console.log(`tarjan-scc "${e.name}" ${e.op} ${e.tarjanSccStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Max-flow list (PM 2026-12-23r slice 6):
 * a run's journaled max-flow records. Flag
 * discipline matches lineage. */
async function cmdMaxFlow(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`max-flow refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listMaxFlow(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, maxFlow: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no max-flow for run ${runId}`);
    } else {
      for (const e of entries) console.log(`max-flow "${e.name}" ${e.op} ${e.maxFlowStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Assignment list (PM 2026-12-23r slice 7):
 * a run's journaled assignment records. Flag
 * discipline matches lineage. */
async function cmdAssignment(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`assignment refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listAssignment(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, assignment: entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no assignment for run ${runId}`);
    } else {
      for (const e of entries) console.log(`assignment "${e.name}" ${e.op} ${e.assignmentStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** FloydWarshall list (PM 2026-12-23s slice 1):
 * a run's journaled floyd-warshall records. Flag
 * discipline matches lineage. */
async function cmdFloydWarshall(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`floyd-warshall refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listFloydWarshall(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "floyd-warshall": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no floyd-warshall for run ${runId}`);
    } else {
      for (const e of entries) console.log(`floyd-warshall "${e.name}" ${e.op} ${e.floydWarshallStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Welford list (PM 2026-12-23s slice 2):
 * a run's journaled welford records. Flag
 * discipline matches lineage. */
async function cmdWelford(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`welford refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listWelford(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "welford": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no welford for run ${runId}`);
    } else {
      for (const e of entries) console.log(`welford "${e.name}" ${e.op} ${e.welfordStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** LinearRegression list (PM 2026-12-23s slice 3):
 * a run's journaled linear-regression records. Flag
 * discipline matches lineage. */
async function cmdLinearRegression(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`linear-regression refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listLinearRegression(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "linear-regression": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no linear-regression for run ${runId}`);
    } else {
      for (const e of entries) console.log(`linear-regression "${e.name}" ${e.op} ${e.linearRegressionStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** DecisionTree list (PM 2026-12-23s slice 4):
 * a run's journaled decision-tree records. Flag
 * discipline matches lineage. */
async function cmdDecisionTree(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`decision-tree refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listDecisionTree(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "decision-tree": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no decision-tree for run ${runId}`);
    } else {
      for (const e of entries) console.log(`decision-tree "${e.name}" ${e.op} ${e.decisionTreeStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** MinCostFlow list (PM 2026-12-23s slice 5):
 * a run's journaled min-cost-flow records. Flag
 * discipline matches lineage. */
async function cmdMinCostFlow(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`min-cost-flow refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listMinCostFlow(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "min-cost-flow": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no min-cost-flow for run ${runId}`);
    } else {
      for (const e of entries) console.log(`min-cost-flow "${e.name}" ${e.op} ${e.minCostFlowStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** LongestIncreasingSubsequence list (PM 2026-12-23s slice 6):
 * a run's journaled longest-increasing-subsequence records. Flag
 * discipline matches lineage. */
async function cmdLongestIncreasingSubsequence(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`longest-increasing-subsequence refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listLongestIncreasingSubsequence(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "longest-increasing-subsequence": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no longest-increasing-subsequence for run ${runId}`);
    } else {
      for (const e of entries) console.log(`longest-increasing-subsequence "${e.name}" ${e.op} ${e.longestIncreasingSubsequenceStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** ClosestPair list (PM 2026-12-23s slice 7):
 * a run's journaled closest-pair records. Flag
 * discipline matches lineage. */
async function cmdClosestPair(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`closest-pair refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listClosestPair(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "closest-pair": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no closest-pair for run ${runId}`);
    } else {
      for (const e of entries) console.log(`closest-pair "${e.name}" ${e.op} ${e.closestPairStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** TravelingSalesman list (PM 2026-12-23t slice 1):
 * a run's journaled traveling-salesman records. Flag
 * discipline matches lineage. */
async function cmdTravelingSalesman(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`traveling-salesman refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listTravelingSalesman(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "traveling-salesman": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no traveling-salesman for run ${runId}`);
    } else {
      for (const e of entries) console.log(`traveling-salesman "${e.name}" ${e.op} ${e.travelingSalesmanStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** KNearestNeighbors list (PM 2026-12-23t slice 2):
 * a run's journaled k-nearest-neighbors records. Flag
 * discipline matches lineage. */
async function cmdKNearestNeighbors(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`k-nearest-neighbors refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listKNearestNeighbors(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "k-nearest-neighbors": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no k-nearest-neighbors for run ${runId}`);
    } else {
      for (const e of entries) console.log(`k-nearest-neighbors "${e.name}" ${e.op} ${e.kNearestNeighborsStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Dbscan list (PM 2026-12-23t slice 3):
 * a run's journaled dbscan records. Flag
 * discipline matches lineage. */
async function cmdDbscan(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`dbscan refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listDbscan(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "dbscan": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no dbscan for run ${runId}`);
    } else {
      for (const e of entries) console.log(`dbscan "${e.name}" ${e.op} ${e.dbscanStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** ExponentialSmoothing list (PM 2026-12-23t slice 4):
 * a run's journaled exponential-smoothing records. Flag
 * discipline matches lineage. */
async function cmdExponentialSmoothing(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`exponential-smoothing refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listExponentialSmoothing(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "exponential-smoothing": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no exponential-smoothing for run ${runId}`);
    } else {
      for (const e of entries) console.log(`exponential-smoothing "${e.name}" ${e.op} ${e.exponentialSmoothingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** MarkovChain list (PM 2026-12-23t slice 5):
 * a run's journaled markov-chain records. Flag
 * discipline matches lineage. */
async function cmdMarkovChain(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`markov-chain refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listMarkovChain(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "markov-chain": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no markov-chain for run ${runId}`);
    } else {
      for (const e of entries) console.log(`markov-chain "${e.name}" ${e.op} ${e.markovChainStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** GradientDescent list (PM 2026-12-23t slice 6):
 * a run's journaled gradient-descent records. Flag
 * discipline matches lineage. */
async function cmdGradientDescent(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`gradient-descent refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listGradientDescent(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "gradient-descent": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no gradient-descent for run ${runId}`);
    } else {
      for (const e of entries) console.log(`gradient-descent "${e.name}" ${e.op} ${e.gradientDescentStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** GraphColoring list (PM 2026-12-23t slice 7):
 * a run's journaled graph-coloring records. Flag
 * discipline matches lineage. */
async function cmdGraphColoring(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`graph-coloring refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listGraphColoring(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "graph-coloring": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no graph-coloring for run ${runId}`);
    } else {
      for (const e of entries) console.log(`graph-coloring "${e.name}" ${e.op} ${e.graphColoringStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Perceptron list (PM 2026-12-23u slice 1):
 * a run's journaled perceptron records. Flag
 * discipline matches lineage. */
async function cmdPerceptron(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`perceptron refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listPerceptron(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "perceptron": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no perceptron for run ${runId}`);
    } else {
      for (const e of entries) console.log(`perceptron "${e.name}" ${e.op} ${e.perceptronStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** LogisticRegression list (PM 2026-12-23u slice 2):
 * a run's journaled logistic-regression records. Flag
 * discipline matches lineage. */
async function cmdLogisticRegression(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`logistic-regression refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listLogisticRegression(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "logistic-regression": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no logistic-regression for run ${runId}`);
    } else {
      for (const e of entries) console.log(`logistic-regression "${e.name}" ${e.op} ${e.logisticRegressionStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** PrincipalComponent list (PM 2026-12-23u slice 3):
 * a run's journaled principal-component records. Flag
 * discipline matches lineage. */
async function cmdPrincipalComponent(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`principal-component refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listPrincipalComponent(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "principal-component": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no principal-component for run ${runId}`);
    } else {
      for (const e of entries) console.log(`principal-component "${e.name}" ${e.op} ${e.principalComponentStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** DynamicTimeWarping list (PM 2026-12-23u slice 4):
 * a run's journaled dynamic-time-warping records. Flag
 * discipline matches lineage. */
async function cmdDynamicTimeWarping(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`dynamic-time-warping refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listDynamicTimeWarping(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "dynamic-time-warping": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no dynamic-time-warping for run ${runId}`);
    } else {
      for (const e of entries) console.log(`dynamic-time-warping "${e.name}" ${e.op} ${e.dynamicTimeWarpingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** MonteCarlo list (PM 2026-12-23u slice 5):
 * a run's journaled monte-carlo records. Flag
 * discipline matches lineage. */
async function cmdMonteCarlo(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`monte-carlo refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listMonteCarlo(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "monte-carlo": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no monte-carlo for run ${runId}`);
    } else {
      for (const e of entries) console.log(`monte-carlo "${e.name}" ${e.op} ${e.monteCarloStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** SimulatedAnnealing list (PM 2026-12-23u slice 6):
 * a run's journaled simulated-annealing records. Flag
 * discipline matches lineage. */
async function cmdSimulatedAnnealing(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`simulated-annealing refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSimulatedAnnealing(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "simulated-annealing": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no simulated-annealing for run ${runId}`);
    } else {
      for (const e of entries) console.log(`simulated-annealing "${e.name}" ${e.op} ${e.simulatedAnnealingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** PrimMst list (PM 2026-12-23u slice 7):
 * a run's journaled prim-mst records. Flag
 * discipline matches lineage. */
async function cmdPrimMst(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`prim-mst refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listPrimMst(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "prim-mst": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no prim-mst for run ${runId}`);
    } else {
      for (const e of entries) console.log(`prim-mst "${e.name}" ${e.op} ${e.primMstStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** RandomForest list (PM 2026-12-23v slice 1):
 * a run's journaled random-forest records. Flag
 * discipline matches lineage. */
async function cmdRandomForest(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`random-forest refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listRandomForest(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "random-forest": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no random-forest for run ${runId}`);
    } else {
      for (const e of entries) console.log(`random-forest "${e.name}" ${e.op} ${e.randomForestStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** SupportVector list (PM 2026-12-23v slice 2):
 * a run's journaled support-vector records. Flag
 * discipline matches lineage. */
async function cmdSupportVector(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`support-vector refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSupportVector(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "support-vector": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no support-vector for run ${runId}`);
    } else {
      for (const e of entries) console.log(`support-vector "${e.name}" ${e.op} ${e.supportVectorStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Adaboost list (PM 2026-12-23v slice 3):
 * a run's journaled adaboost records. Flag
 * discipline matches lineage. */
async function cmdAdaboost(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`adaboost refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listAdaboost(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "adaboost": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no adaboost for run ${runId}`);
    } else {
      for (const e of entries) console.log(`adaboost "${e.name}" ${e.op} ${e.adaboostStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** HiddenMarkov list (PM 2026-12-23v slice 4):
 * a run's journaled hidden-markov records. Flag
 * discipline matches lineage. */
async function cmdHiddenMarkov(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`hidden-markov refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listHiddenMarkov(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "hidden-markov": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no hidden-markov for run ${runId}`);
    } else {
      for (const e of entries) console.log(`hidden-markov "${e.name}" ${e.op} ${e.hiddenMarkovStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** QLearning list (PM 2026-12-23v slice 5):
 * a run's journaled q-learning records. Flag
 * discipline matches lineage. */
async function cmdQLearning(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`q-learning refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listQLearning(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "q-learning": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no q-learning for run ${runId}`);
    } else {
      for (const e of entries) console.log(`q-learning "${e.name}" ${e.op} ${e.qLearningStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** ThompsonSampling list (PM 2026-12-23v slice 6):
 * a run's journaled thompson-sampling records. Flag
 * discipline matches lineage. */
async function cmdThompsonSampling(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`thompson-sampling refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listThompsonSampling(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "thompson-sampling": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no thompson-sampling for run ${runId}`);
    } else {
      for (const e of entries) console.log(`thompson-sampling "${e.name}" ${e.op} ${e.thompsonSamplingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** FourierTransform list (PM 2026-12-23v slice 7):
 * a run's journaled fourier-transform records. Flag
 * discipline matches lineage. */
async function cmdFourierTransform(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`fourier-transform refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listFourierTransform(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "fourier-transform": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no fourier-transform for run ${runId}`);
    } else {
      for (const e of entries) console.log(`fourier-transform "${e.name}" ${e.op} ${e.fourierTransformStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** GeneticAlgorithm list (PM 2026-12-23w slice 1):
 * a run's journaled genetic-algorithm records. Flag
 * discipline matches lineage. */
async function cmdGeneticAlgorithm(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`genetic-algorithm refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listGeneticAlgorithm(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "genetic-algorithm": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no genetic-algorithm for run ${runId}`);
    } else {
      for (const e of entries) console.log(`genetic-algorithm "${e.name}" ${e.op} ${e.geneticAlgorithmStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** AlphaBetaSearch list (PM 2026-12-23w slice 2):
 * a run's journaled alpha-beta-search records. Flag
 * discipline matches lineage. */
async function cmdAlphaBetaSearch(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`alpha-beta-search refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listAlphaBetaSearch(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "alpha-beta-search": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no alpha-beta-search for run ${runId}`);
    } else {
      for (const e of entries) console.log(`alpha-beta-search "${e.name}" ${e.op} ${e.alphaBetaSearchStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Autocorrelation list (PM 2026-12-23w slice 3):
 * a run's journaled autocorrelation records. Flag
 * discipline matches lineage. */
async function cmdAutocorrelation(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`autocorrelation refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listAutocorrelation(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "autocorrelation": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no autocorrelation for run ${runId}`);
    } else {
      for (const e of entries) console.log(`autocorrelation "${e.name}" ${e.op} ${e.autocorrelationStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** RidgeRegression list (PM 2026-12-23w slice 4):
 * a run's journaled ridge-regression records. Flag
 * discipline matches lineage. */
async function cmdRidgeRegression(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`ridge-regression refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listRidgeRegression(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "ridge-regression": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no ridge-regression for run ${runId}`);
    } else {
      for (const e of entries) console.log(`ridge-regression "${e.name}" ${e.op} ${e.ridgeRegressionStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** SetCover list (PM 2026-12-23w slice 5):
 * a run's journaled set-cover records. Flag
 * discipline matches lineage. */
async function cmdSetCover(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`set-cover refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSetCover(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "set-cover": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no set-cover for run ${runId}`);
    } else {
      for (const e of entries) console.log(`set-cover "${e.name}" ${e.op} ${e.setCoverStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** ArticulationPoints list (PM 2026-12-23w slice 6):
 * a run's journaled articulation-points records. Flag
 * discipline matches lineage. */
async function cmdArticulationPoints(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`articulation-points refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listArticulationPoints(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "articulation-points": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no articulation-points for run ${runId}`);
    } else {
      for (const e of entries) console.log(`articulation-points "${e.name}" ${e.op} ${e.articulationPointsStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** RocAuc list (PM 2026-12-23w slice 7):
 * a run's journaled roc-auc records. Flag
 * discipline matches lineage. */
async function cmdRocAuc(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`roc-auc refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listRocAuc(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "roc-auc": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no roc-auc for run ${runId}`);
    } else {
      for (const e of entries) console.log(`roc-auc "${e.name}" ${e.op} ${e.rocAucStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** CrossValidation list (PM 2026-12-23x slice 1):
 * a run's journaled cross-validation records. Flag
 * discipline matches lineage. */
async function cmdCrossValidation(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`cross-validation refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listCrossValidation(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "cross-validation": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no cross-validation for run ${runId}`);
    } else {
      for (const e of entries) console.log(`cross-validation "${e.name}" ${e.op} ${e.crossValidationStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** ConfusionMatrix list (PM 2026-12-23x slice 2):
 * a run's journaled confusion-matrix records. Flag
 * discipline matches lineage. */
async function cmdConfusionMatrix(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`confusion-matrix refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listConfusionMatrix(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "confusion-matrix": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no confusion-matrix for run ${runId}`);
    } else {
      for (const e of entries) console.log(`confusion-matrix "${e.name}" ${e.op} ${e.confusionMatrixStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** BoyerMooreMajority list (PM 2026-12-23x slice 3):
 * a run's journaled boyer-moore-majority records. Flag
 * discipline matches lineage. */
async function cmdBoyerMooreMajority(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`boyer-moore-majority refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBoyerMooreMajority(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "boyer-moore-majority": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no boyer-moore-majority for run ${runId}`);
    } else {
      for (const e of entries) console.log(`boyer-moore-majority "${e.name}" ${e.op} ${e.boyerMooreMajorityStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** MaxSubarray list (PM 2026-12-23x slice 4):
 * a run's journaled max-subarray records. Flag
 * discipline matches lineage. */
async function cmdMaxSubarray(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`max-subarray refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listMaxSubarray(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "max-subarray": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no max-subarray for run ${runId}`);
    } else {
      for (const e of entries) console.log(`max-subarray "${e.name}" ${e.op} ${e.maxSubarrayStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** ManacherPalindrome list (PM 2026-12-23x slice 5):
 * a run's journaled manacher-palindrome records. Flag
 * discipline matches lineage. */
async function cmdManacherPalindrome(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`manacher-palindrome refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listManacherPalindrome(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "manacher-palindrome": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no manacher-palindrome for run ${runId}`);
    } else {
      for (const e of entries) console.log(`manacher-palindrome "${e.name}" ${e.op} ${e.manacherPalindromeStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** RangeMinimumQuery list (PM 2026-12-23x slice 6):
 * a run's journaled range-minimum-query records. Flag
 * discipline matches lineage. */
async function cmdRangeMinimumQuery(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`range-minimum-query refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listRangeMinimumQuery(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "range-minimum-query": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no range-minimum-query for run ${runId}`);
    } else {
      for (const e of entries) console.log(`range-minimum-query "${e.name}" ${e.op} ${e.rangeMinimumQueryStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** LinearProgramming list (PM 2026-12-23x slice 7):
 * a run's journaled linear-programming records. Flag
 * discipline matches lineage. */
async function cmdLinearProgramming(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`linear-programming refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listLinearProgramming(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "linear-programming": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no linear-programming for run ${runId}`);
    } else {
      for (const e of entries) console.log(`linear-programming "${e.name}" ${e.op} ${e.linearProgrammingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** BinaryHeap list (PM 2026-12-23y slice 1):
 * a run's journaled binary-heap records. Flag
 * discipline matches lineage. */
async function cmdBinaryHeap(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`binary-heap refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBinaryHeap(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "binary-heap": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no binary-heap for run ${runId}`);
    } else {
      for (const e of entries) console.log(`binary-heap "${e.name}" ${e.op} ${e.binaryHeapStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** SkipList list (PM 2026-12-23y slice 2):
 * a run's journaled skip-list records. Flag
 * discipline matches lineage. */
async function cmdSkipList(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`skip-list refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSkipList(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "skip-list": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no skip-list for run ${runId}`);
    } else {
      for (const e of entries) console.log(`skip-list "${e.name}" ${e.op} ${e.skipListStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Treap list (PM 2026-12-23y slice 3):
 * a run's journaled treap records. Flag
 * discipline matches lineage. */
async function cmdTreap(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`treap refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listTreap(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "treap": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no treap for run ${runId}`);
    } else {
      for (const e of entries) console.log(`treap "${e.name}" ${e.op} ${e.treapStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** BinaryLiftingLca list (PM 2026-12-23y slice 4):
 * a run's journaled binary-lifting-lca records. Flag
 * discipline matches lineage. */
async function cmdBinaryLiftingLca(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`binary-lifting-lca refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBinaryLiftingLca(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "binary-lifting-lca": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no binary-lifting-lca for run ${runId}`);
    } else {
      for (const e of entries) console.log(`binary-lifting-lca "${e.name}" ${e.op} ${e.binaryLiftingLcaStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** EulerianPath list (PM 2026-12-23y slice 5):
 * a run's journaled eulerian-path records. Flag
 * discipline matches lineage. */
async function cmdEulerianPath(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`eulerian-path refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listEulerianPath(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "eulerian-path": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no eulerian-path for run ${runId}`);
    } else {
      for (const e of entries) console.log(`eulerian-path "${e.name}" ${e.op} ${e.eulerianPathStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Bridges list (PM 2026-12-23y slice 6):
 * a run's journaled bridges records. Flag
 * discipline matches lineage. */
async function cmdBridges(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`bridges refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBridges(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "bridges": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no bridges for run ${runId}`);
    } else {
      for (const e of entries) console.log(`bridges "${e.name}" ${e.op} ${e.bridgesStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** ChineseRemainder list (PM 2026-12-23y slice 7):
 * a run's journaled chinese-remainder records. Flag
 * discipline matches lineage. */
async function cmdChineseRemainder(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`chinese-remainder refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listChineseRemainder(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "chinese-remainder": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no chinese-remainder for run ${runId}`);
    } else {
      for (const e of entries) console.log(`chinese-remainder "${e.name}" ${e.op} ${e.chineseRemainderStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** MillerRabin list (PM 2026-12-23z slice 1):
 * a run's journaled miller-rabin records. Flag
 * discipline matches lineage. */
async function cmdMillerRabin(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`miller-rabin refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listMillerRabin(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "miller-rabin": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no miller-rabin for run ${runId}`);
    } else {
      for (const e of entries) console.log(`miller-rabin "${e.name}" ${e.op} ${e.millerRabinStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** ExtendedEuclid list (PM 2026-12-23z slice 2):
 * a run's journaled extended-euclid records. Flag
 * discipline matches lineage. */
async function cmdExtendedEuclid(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`extended-euclid refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listExtendedEuclid(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "extended-euclid": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no extended-euclid for run ${runId}`);
    } else {
      for (const e of entries) console.log(`extended-euclid "${e.name}" ${e.op} ${e.extendedEuclidStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** ModularInverse list (PM 2026-12-23z slice 3):
 * a run's journaled modular-inverse records. Flag
 * discipline matches lineage. */
async function cmdModularInverse(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`modular-inverse refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listModularInverse(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "modular-inverse": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no modular-inverse for run ${runId}`);
    } else {
      for (const e of entries) console.log(`modular-inverse "${e.name}" ${e.op} ${e.modularInverseStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Sieve list (PM 2026-12-23z slice 4):
 * a run's journaled sieve records. Flag
 * discipline matches lineage. */
async function cmdSieve(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`sieve refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSieve(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "sieve": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no sieve for run ${runId}`);
    } else {
      for (const e of entries) console.log(`sieve "${e.name}" ${e.op} ${e.sieveStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** ZAlgorithm list (PM 2026-12-23z slice 5):
 * a run's journaled z-algorithm records. Flag
 * discipline matches lineage. */
async function cmdZAlgorithm(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`z-algorithm refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listZAlgorithm(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "z-algorithm": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no z-algorithm for run ${runId}`);
    } else {
      for (const e of entries) console.log(`z-algorithm "${e.name}" ${e.op} ${e.zAlgorithmStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** AvlTree list (PM 2026-12-23z slice 6):
 * a run's journaled avl-tree records. Flag
 * discipline matches lineage. */
async function cmdAvlTree(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`avl-tree refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listAvlTree(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "avl-tree": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no avl-tree for run ${runId}`);
    } else {
      for (const e of entries) console.log(`avl-tree "${e.name}" ${e.op} ${e.avlTreeStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** CuckooHashing list (PM 2026-12-23z slice 7):
 * a run's journaled cuckoo-hashing records. Flag
 * discipline matches lineage. */
async function cmdCuckooHashing(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`cuckoo-hashing refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listCuckooHashing(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "cuckoo-hashing": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no cuckoo-hashing for run ${runId}`);
    } else {
      for (const e of entries) console.log(`cuckoo-hashing "${e.name}" ${e.op} ${e.cuckooHashingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** ShamirSecretSharing list (PM 2026-12-24a slice 1):
 * a run's journaled shamir-secret-sharing records. Flag
 * discipline matches lineage. */
async function cmdShamirSecretSharing(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`shamir-secret-sharing refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listShamirSecretSharing(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "shamir-secret-sharing": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no shamir-secret-sharing for run ${runId}`);
    } else {
      for (const e of entries) console.log(`shamir-secret-sharing "${e.name}" ${e.op} ${e.shamirSecretSharingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** HammingCode list (PM 2026-12-24a slice 2):
 * a run's journaled hamming-code records. Flag
 * discipline matches lineage. */
async function cmdHammingCode(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`hamming-code refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listHammingCode(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "hamming-code": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no hamming-code for run ${runId}`);
    } else {
      for (const e of entries) console.log(`hamming-code "${e.name}" ${e.op} ${e.hammingCodeStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Crc32 list (PM 2026-12-24a slice 3):
 * a run's journaled crc32 records. Flag
 * discipline matches lineage. */
async function cmdCrc32(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`crc32 refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listCrc32(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "crc32": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no crc32 for run ${runId}`);
    } else {
      for (const e of entries) console.log(`crc32 "${e.name}" ${e.op} ${e.crc32Status} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** BurrowsWheeler list (PM 2026-12-24a slice 4):
 * a run's journaled burrows-wheeler records. Flag
 * discipline matches lineage. */
async function cmdBurrowsWheeler(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`burrows-wheeler refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBurrowsWheeler(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "burrows-wheeler": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no burrows-wheeler for run ${runId}`);
    } else {
      for (const e of entries) console.log(`burrows-wheeler "${e.name}" ${e.op} ${e.burrowsWheelerStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** AliasMethod list (PM 2026-12-24a slice 5):
 * a run's journaled alias-method records. Flag
 * discipline matches lineage. */
async function cmdAliasMethod(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`alias-method refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listAliasMethod(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "alias-method": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no alias-method for run ${runId}`);
    } else {
      for (const e of entries) console.log(`alias-method "${e.name}" ${e.op} ${e.aliasMethodStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** SpaceSaving list (PM 2026-12-24a slice 6):
 * a run's journaled space-saving records. Flag
 * discipline matches lineage. */
async function cmdSpaceSaving(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`space-saving refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSpaceSaving(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "space-saving": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no space-saving for run ${runId}`);
    } else {
      for (const e of entries) console.log(`space-saving "${e.name}" ${e.op} ${e.spaceSavingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** RendezvousHashing list (PM 2026-12-24a slice 7):
 * a run's journaled rendezvous-hashing records. Flag
 * discipline matches lineage. */
async function cmdRendezvousHashing(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`rendezvous-hashing refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listRendezvousHashing(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "rendezvous-hashing": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no rendezvous-hashing for run ${runId}`);
    } else {
      for (const e of entries) console.log(`rendezvous-hashing "${e.name}" ${e.op} ${e.rendezvousHashingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** ReedSolomon list (PM 2026-12-24b slice 1):
 * a run's journaled reed-solomon records. Flag
 * discipline matches lineage. */
async function cmdReedSolomon(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`reed-solomon refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listReedSolomon(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "reed-solomon": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no reed-solomon for run ${runId}`);
    } else {
      for (const e of entries) console.log(`reed-solomon "${e.name}" ${e.op} ${e.reedSolomonStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** ArithmeticCoding list (PM 2026-12-24b slice 2):
 * a run's journaled arithmetic-coding records. Flag
 * discipline matches lineage. */
async function cmdArithmeticCoding(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`arithmetic-coding refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listArithmeticCoding(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "arithmetic-coding": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no arithmetic-coding for run ${runId}`);
    } else {
      for (const e of entries) console.log(`arithmetic-coding "${e.name}" ${e.op} ${e.arithmeticCodingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** BTree list (PM 2026-12-24b slice 3):
 * a run's journaled b-tree records. Flag
 * discipline matches lineage. */
async function cmdBTree(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`b-tree refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBTree(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "b-tree": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no b-tree for run ${runId}`);
    } else {
      for (const e of entries) console.log(`b-tree "${e.name}" ${e.op} ${e.bTreeStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** RedBlackTree list (PM 2026-12-24b slice 4):
 * a run's journaled red-black-tree records. Flag
 * discipline matches lineage. */
async function cmdRedBlackTree(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`red-black-tree refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listRedBlackTree(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "red-black-tree": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no red-black-tree for run ${runId}`);
    } else {
      for (const e of entries) console.log(`red-black-tree "${e.name}" ${e.op} ${e.redBlackTreeStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** PairingHeap list (PM 2026-12-24b slice 5):
 * a run's journaled pairing-heap records. Flag
 * discipline matches lineage. */
async function cmdPairingHeap(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`pairing-heap refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listPairingHeap(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "pairing-heap": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no pairing-heap for run ${runId}`);
    } else {
      for (const e of entries) console.log(`pairing-heap "${e.name}" ${e.op} ${e.pairingHeapStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** SuffixAutomaton list (PM 2026-12-24b slice 6):
 * a run's journaled suffix-automaton records. Flag
 * discipline matches lineage. */
async function cmdSuffixAutomaton(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`suffix-automaton refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSuffixAutomaton(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "suffix-automaton": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no suffix-automaton for run ${runId}`);
    } else {
      for (const e of entries) console.log(`suffix-automaton "${e.name}" ${e.op} ${e.suffixAutomatonStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** WaveletTree list (PM 2026-12-24b slice 7):
 * a run's journaled wavelet-tree records. Flag
 * discipline matches lineage. */
async function cmdWaveletTree(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`wavelet-tree refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listWaveletTree(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "wavelet-tree": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no wavelet-tree for run ${runId}`);
    } else {
      for (const e of entries) console.log(`wavelet-tree "${e.name}" ${e.op} ${e.waveletTreeStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** FibonacciHeap list (PM 2026-12-24c slice 1):
 * a run's journaled fibonacci-heap records. Flag
 * discipline matches lineage. */
async function cmdFibonacciHeap(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`fibonacci-heap refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listFibonacciHeap(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "fibonacci-heap": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no fibonacci-heap for run ${runId}`);
    } else {
      for (const e of entries) console.log(`fibonacci-heap "${e.name}" ${e.op} ${e.fibonacciHeapStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** SplayTree list (PM 2026-12-24c slice 2):
 * a run's journaled splay-tree records. Flag
 * discipline matches lineage. */
async function cmdSplayTree(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`splay-tree refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSplayTree(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "splay-tree": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no splay-tree for run ${runId}`);
    } else {
      for (const e of entries) console.log(`splay-tree "${e.name}" ${e.op} ${e.splayTreeStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** KdTree list (PM 2026-12-24c slice 3):
 * a run's journaled kd-tree records. Flag
 * discipline matches lineage. */
async function cmdKdTree(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`kd-tree refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listKdTree(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "kd-tree": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no kd-tree for run ${runId}`);
    } else {
      for (const e of entries) console.log(`kd-tree "${e.name}" ${e.op} ${e.kdTreeStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** BytePairEncoding list (PM 2026-12-24c slice 4):
 * a run's journaled byte-pair-encoding records. Flag
 * discipline matches lineage. */
async function cmdBytePairEncoding(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`byte-pair-encoding refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBytePairEncoding(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "byte-pair-encoding": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no byte-pair-encoding for run ${runId}`);
    } else {
      for (const e of entries) console.log(`byte-pair-encoding "${e.name}" ${e.op} ${e.bytePairEncodingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** FmIndex list (PM 2026-12-24c slice 5):
 * a run's journaled fm-index records. Flag
 * discipline matches lineage. */
async function cmdFmIndex(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`fm-index refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listFmIndex(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "fm-index": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no fm-index for run ${runId}`);
    } else {
      for (const e of entries) console.log(`fm-index "${e.name}" ${e.op} ${e.fmIndexStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Geohash list (PM 2026-12-24c slice 6):
 * a run's journaled geohash records. Flag
 * discipline matches lineage. */
async function cmdGeohash(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`geohash refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listGeohash(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "geohash": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no geohash for run ${runId}`);
    } else {
      for (const e of entries) console.log(`geohash "${e.name}" ${e.op} ${e.geohashStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Lamport-clock list (PM 2026-12-24c slice 7):
 * a run's journaled lamport-clock records. Flag
 * discipline matches lineage. */
async function cmdLamportClock(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`lamport-clock refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listLamportClock(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "lamport-clock": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no lamport-clock for run ${runId}`);
    } else {
      for (const e of entries) console.log(`lamport-clock "${e.name}" ${e.op} ${e.lamportClockStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Interval-tree list (PM 2026-12-24d slice 1):
 * a run's journaled interval-tree records. Flag
 * discipline matches lineage. */
async function cmdIntervalTree(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`interval-tree refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listIntervalTree(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "interval-tree": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no interval-tree for run ${runId}`);
    } else {
      for (const e of entries) console.log(`interval-tree "${e.name}" ${e.op} ${e.intervalTreeStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Radix-tree list (PM 2026-12-24d slice 2):
 * a run's journaled radix-tree records. Flag
 * discipline matches lineage. */
async function cmdRadixTree(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`radix-tree refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listRadixTree(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "radix-tree": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no radix-tree for run ${runId}`);
    } else {
      for (const e of entries) console.log(`radix-tree "${e.name}" ${e.op} ${e.radixTreeStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Cartesian-tree list (PM 2026-12-24d slice 3):
 * a run's journaled cartesian-tree records. Flag
 * discipline matches lineage. */
async function cmdCartesianTree(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`cartesian-tree refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listCartesianTree(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "cartesian-tree": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no cartesian-tree for run ${runId}`);
    } else {
      for (const e of entries) console.log(`cartesian-tree "${e.name}" ${e.op} ${e.cartesianTreeStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Binomial-heap list (PM 2026-12-24d slice 4):
 * a run's journaled binomial-heap records. Flag
 * discipline matches lineage. */
async function cmdBinomialHeap(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`binomial-heap refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBinomialHeap(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "binomial-heap": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no binomial-heap for run ${runId}`);
    } else {
      for (const e of entries) console.log(`binomial-heap "${e.name}" ${e.op} ${e.binomialHeapStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Quotient-filter list (PM 2026-12-24d slice 5):
 * a run's journaled quotient-filter records. Flag
 * discipline matches lineage. */
async function cmdQuotientFilter(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`quotient-filter refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listQuotientFilter(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "quotient-filter": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no quotient-filter for run ${runId}`);
    } else {
      for (const e of entries) console.log(`quotient-filter "${e.name}" ${e.op} ${e.quotientFilterStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Rope list (PM 2026-12-24d slice 6):
 * a run's journaled rope records. Flag
 * discipline matches lineage. */
async function cmdRope(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`rope refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listRope(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "rope": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no rope for run ${runId}`);
    } else {
      for (const e of entries) console.log(`rope "${e.name}" ${e.op} ${e.ropeStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Delta-encoding list (PM 2026-12-24d slice 7):
 * a run's journaled delta-encoding records. Flag
 * discipline matches lineage. */
async function cmdDeltaEncoding(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`delta-encoding refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listDeltaEncoding(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "delta-encoding": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no delta-encoding for run ${runId}`);
    } else {
      for (const e of entries) console.log(`delta-encoding "${e.name}" ${e.op} ${e.deltaEncodingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Run-length-encoding list (PM 2026-12-24e slice 1):
 * a run's journaled run-length-encoding records. Flag
 * discipline matches lineage. */
async function cmdRunLengthEncoding(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`run-length-encoding refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listRunLengthEncoding(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "run-length-encoding": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no run-length-encoding for run ${runId}`);
    } else {
      for (const e of entries) console.log(`run-length-encoding "${e.name}" ${e.op} ${e.runLengthEncodingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Lzw-compression list (PM 2026-12-24e slice 2):
 * a run's journaled lzw-compression records. Flag
 * discipline matches lineage. */
async function cmdLzwCompression(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`lzw-compression refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listLzwCompression(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "lzw-compression": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no lzw-compression for run ${runId}`);
    } else {
      for (const e of entries) console.log(`lzw-compression "${e.name}" ${e.op} ${e.lzwCompressionStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** B-plus-tree list (PM 2026-12-24e slice 3):
 * a run's journaled b-plus-tree records. Flag
 * discipline matches lineage. */
async function cmdBPlusTree(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`b-plus-tree refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBPlusTree(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "b-plus-tree": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no b-plus-tree for run ${runId}`);
    } else {
      for (const e of entries) console.log(`b-plus-tree "${e.name}" ${e.op} ${e.bPlusTreeStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Ternary-search-tree list (PM 2026-12-24e slice 4):
 * a run's journaled ternary-search-tree records. Flag
 * discipline matches lineage. */
async function cmdTernarySearchTree(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`ternary-search-tree refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listTernarySearchTree(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "ternary-search-tree": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no ternary-search-tree for run ${runId}`);
    } else {
      for (const e of entries) console.log(`ternary-search-tree "${e.name}" ${e.op} ${e.ternarySearchTreeStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Robin-hood-hashing list (PM 2026-12-24e slice 5):
 * a run's journaled robin-hood-hashing records. Flag
 * discipline matches lineage. */
async function cmdRobinHoodHashing(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`robin-hood-hashing refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listRobinHoodHashing(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "robin-hood-hashing": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no robin-hood-hashing for run ${runId}`);
    } else {
      for (const e of entries) console.log(`robin-hood-hashing "${e.name}" ${e.op} ${e.robinHoodHashingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Linear-probing list (PM 2026-12-24e slice 6):
 * a run's journaled linear-probing records. Flag
 * discipline matches lineage. */
async function cmdLinearProbing(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`linear-probing refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listLinearProbing(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "linear-probing": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no linear-probing for run ${runId}`);
    } else {
      for (const e of entries) console.log(`linear-probing "${e.name}" ${e.op} ${e.linearProbingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Persistent-array list (PM 2026-12-24e slice 7):
 * a run's journaled persistent-array records. Flag
 * discipline matches lineage. */
async function cmdPersistentArray(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`persistent-array refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listPersistentArray(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "persistent-array": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no persistent-array for run ${runId}`);
    } else {
      for (const e of entries) console.log(`persistent-array "${e.name}" ${e.op} ${e.persistentArrayStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Counting-bloom-filter list (PM 2026-12-24f slice 1):
 * a run's journaled counting-bloom-filter records. Flag
 * discipline matches lineage. */
async function cmdCountingBloomFilter(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`counting-bloom-filter refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listCountingBloomFilter(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "counting-bloom-filter": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no counting-bloom-filter for run ${runId}`);
    } else {
      for (const e of entries) console.log(`counting-bloom-filter "${e.name}" ${e.op} ${e.countingBloomFilterStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Hilbert-curve list (PM 2026-12-24f slice 2):
 * a run's journaled hilbert-curve records. Flag
 * discipline matches lineage. */
async function cmdHilbertCurve(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`hilbert-curve refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listHilbertCurve(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "hilbert-curve": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no hilbert-curve for run ${runId}`);
    } else {
      for (const e of entries) console.log(`hilbert-curve "${e.name}" ${e.op} ${e.hilbertCurveStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Quad-tree list (PM 2026-12-24f slice 3):
 * a run's journaled quad-tree records. Flag
 * discipline matches lineage. */
async function cmdQuadTree(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`quad-tree refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listQuadTree(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "quad-tree": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no quad-tree for run ${runId}`);
    } else {
      for (const e of entries) console.log(`quad-tree "${e.name}" ${e.op} ${e.quadTreeStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Piece-table list (PM 2026-12-24f slice 4):
 * a run's journaled piece-table records. Flag
 * discipline matches lineage. */
async function cmdPieceTable(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`piece-table refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listPieceTable(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "piece-table": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no piece-table for run ${runId}`);
    } else {
      for (const e of entries) console.log(`piece-table "${e.name}" ${e.op} ${e.pieceTableStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Elias-fano-encoding list (PM 2026-12-24f slice 5):
 * a run's journaled elias-fano-encoding records. Flag
 * discipline matches lineage. */
async function cmdEliasFanoEncoding(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`elias-fano-encoding refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listEliasFanoEncoding(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "elias-fano-encoding": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no elias-fano-encoding for run ${runId}`);
    } else {
      for (const e of entries) console.log(`elias-fano-encoding "${e.name}" ${e.op} ${e.eliasFanoEncodingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Front-coding list (PM 2026-12-24f slice 6):
 * a run's journaled front-coding records. Flag
 * discipline matches lineage. */
async function cmdFrontCoding(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`front-coding refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listFrontCoding(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "front-coding": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no front-coding for run ${runId}`);
    } else {
      for (const e of entries) console.log(`front-coding "${e.name}" ${e.op} ${e.frontCodingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Jump-consistent-hash list (PM 2026-12-24f slice 7):
 * a run's journaled jump-consistent-hash records. Flag
 * discipline matches lineage. */
async function cmdJumpConsistentHash(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`jump-consistent-hash refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listJumpConsistentHash(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "jump-consistent-hash": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no jump-consistent-hash for run ${runId}`);
    } else {
      for (const e of entries) console.log(`jump-consistent-hash "${e.name}" ${e.op} ${e.jumpConsistentHashStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Simhash list (PM 2026-12-24g slice 1):
 * a run's journaled simhash records. Flag
 * discipline matches lineage. */
async function cmdSimhash(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`simhash refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSimhash(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "simhash": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no simhash for run ${runId}`);
    } else {
      for (const e of entries) console.log(`simhash "${e.name}" ${e.op} ${e.simhashStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Bm25 list (PM 2026-12-24g slice 2):
 * a run's journaled bm25 records. Flag
 * discipline matches lineage. */
async function cmdBm25(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`bm25 refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBm25(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "bm25": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no bm25 for run ${runId}`);
    } else {
      for (const e of entries) console.log(`bm25 "${e.name}" ${e.op} ${e.bm25Status} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** MisraGries list (PM 2026-12-24g slice 3):
 * a run's journaled misra-gries records. Flag
 * discipline matches lineage. */
async function cmdMisraGries(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`misra-gries refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listMisraGries(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "misra-gries": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no misra-gries for run ${runId}`);
    } else {
      for (const e of entries) console.log(`misra-gries "${e.name}" ${e.op} ${e.misraGriesStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** CountSketch list (PM 2026-12-24g slice 4):
 * a run's journaled count-sketch records. Flag
 * discipline matches lineage. */
async function cmdCountSketch(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`count-sketch refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listCountSketch(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "count-sketch": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no count-sketch for run ${runId}`);
    } else {
      for (const e of entries) console.log(`count-sketch "${e.name}" ${e.op} ${e.countSketchStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** MultiplicativeWeights list (PM 2026-12-24g slice 5):
 * a run's journaled multiplicative-weights records. Flag
 * discipline matches lineage. */
async function cmdMultiplicativeWeights(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`multiplicative-weights refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listMultiplicativeWeights(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "multiplicative-weights": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no multiplicative-weights for run ${runId}`);
    } else {
      for (const e of entries) console.log(`multiplicative-weights "${e.name}" ${e.op} ${e.multiplicativeWeightsStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** SuccessiveHalving list (PM 2026-12-24g slice 6):
 * a run's journaled successive-halving records. Flag
 * discipline matches lineage. */
async function cmdSuccessiveHalving(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`successive-halving refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSuccessiveHalving(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "successive-halving": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no successive-halving for run ${runId}`);
    } else {
      for (const e of entries) console.log(`successive-halving "${e.name}" ${e.op} ${e.successiveHalvingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** GumbelTopk list (PM 2026-12-24g slice 7):
 * a run's journaled gumbel-topk records. Flag
 * discipline matches lineage. */
async function cmdGumbelTopk(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`gumbel-topk refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listGumbelTopk(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "gumbel-topk": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no gumbel-topk for run ${runId}`);
    } else {
      for (const e of entries) console.log(`gumbel-topk "${e.name}" ${e.op} ${e.gumbelTopkStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** EpsilonGreedy list (PM 2026-12-24h slice 1):
 * a run's journaled epsilon-greedy records. Flag
 * discipline matches lineage. */
async function cmdEpsilonGreedy(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`epsilon-greedy refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listEpsilonGreedy(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "epsilon-greedy": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no epsilon-greedy for run ${runId}`);
    } else {
      for (const e of entries) console.log(`epsilon-greedy "${e.name}" ${e.op} ${e.epsilonGreedyStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** NucleusSampling list (PM 2026-12-24h slice 2):
 * a run's journaled nucleus-sampling records. Flag
 * discipline matches lineage. */
async function cmdNucleusSampling(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`nucleus-sampling refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listNucleusSampling(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "nucleus-sampling": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no nucleus-sampling for run ${runId}`);
    } else {
      for (const e of entries) console.log(`nucleus-sampling "${e.name}" ${e.op} ${e.nucleusSamplingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Attention list (PM 2026-12-24h slice 3):
 * a run's journaled attention records. Flag
 * discipline matches lineage. */
async function cmdAttention(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`attention refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listAttention(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "attention": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no attention for run ${runId}`);
    } else {
      for (const e of entries) console.log(`attention "${e.name}" ${e.op} ${e.attentionStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** ParticleFilter list (PM 2026-12-24h slice 4):
 * a run's journaled particle-filter records. Flag
 * discipline matches lineage. */
async function cmdParticleFilter(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`particle-filter refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listParticleFilter(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "particle-filter": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no particle-filter for run ${runId}`);
    } else {
      for (const e of entries) console.log(`particle-filter "${e.name}" ${e.op} ${e.particleFilterStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** PidController list (PM 2026-12-24h slice 5):
 * a run's journaled pid-controller records. Flag
 * discipline matches lineage. */
async function cmdPidController(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`pid-controller refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listPidController(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "pid-controller": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no pid-controller for run ${runId}`);
    } else {
      for (const e of entries) console.log(`pid-controller "${e.name}" ${e.op} ${e.pidControllerStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** XorFilter list (PM 2026-12-24h slice 6):
 * a run's journaled xor-filter records. Flag
 * discipline matches lineage. */
async function cmdXorFilter(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`xor-filter refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listXorFilter(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "xor-filter": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no xor-filter for run ${runId}`);
    } else {
      for (const e of entries) console.log(`xor-filter "${e.name}" ${e.op} ${e.xorFilterStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** SmithWaterman list (PM 2026-12-24h slice 7):
 * a run's journaled smith-waterman records. Flag
 * discipline matches lineage. */
async function cmdSmithWaterman(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`smith-waterman refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSmithWaterman(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "smith-waterman": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no smith-waterman for run ${runId}`);
    } else {
      for (const e of entries) console.log(`smith-waterman "${e.name}" ${e.op} ${e.smithWatermanStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** TfIdf list (PM 2026-12-24i slice 1):
 * a run's journaled tf-idf records. Flag
 * discipline matches lineage. */
async function cmdTfIdf(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`tf-idf refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listTfIdf(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "tf-idf": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no tf-idf for run ${runId}`);
    } else {
      for (const e of entries) console.log(`tf-idf "${e.name}" ${e.op} ${e.tfIdfStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** CosineSimilarity list (PM 2026-12-24i slice 2):
 * a run's journaled cosine-similarity records. Flag
 * discipline matches lineage. */
async function cmdCosineSimilarity(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`cosine-similarity refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listCosineSimilarity(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "cosine-similarity": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no cosine-similarity for run ${runId}`);
    } else {
      for (const e of entries) console.log(`cosine-similarity "${e.name}" ${e.op} ${e.cosineSimilarityStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** GaussianElimination list (PM 2026-12-24i slice 3):
 * a run's journaled gaussian-elimination records. Flag
 * discipline matches lineage. */
async function cmdGaussianElimination(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`gaussian-elimination refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listGaussianElimination(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "gaussian-elimination": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no gaussian-elimination for run ${runId}`);
    } else {
      for (const e of entries) console.log(`gaussian-elimination "${e.name}" ${e.op} ${e.gaussianEliminationStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** NeedlemanWunsch list (PM 2026-12-24i slice 4):
 * a run's journaled needleman-wunsch records. Flag
 * discipline matches lineage. */
async function cmdNeedlemanWunsch(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`needleman-wunsch refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listNeedlemanWunsch(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "needleman-wunsch": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no needleman-wunsch for run ${runId}`);
    } else {
      for (const e of entries) console.log(`needleman-wunsch "${e.name}" ${e.op} ${e.needlemanWunschStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** HierarchicalClustering list (PM 2026-12-24i slice 5):
 * a run's journaled hierarchical-clustering records. Flag
 * discipline matches lineage. */
async function cmdHierarchicalClustering(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`hierarchical-clustering refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listHierarchicalClustering(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "hierarchical-clustering": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no hierarchical-clustering for run ${runId}`);
    } else {
      for (const e of entries) console.log(`hierarchical-clustering "${e.name}" ${e.op} ${e.hierarchicalClusteringStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Apriori list (PM 2026-12-24i slice 6):
 * a run's journaled apriori records. Flag
 * discipline matches lineage. */
async function cmdApriori(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`apriori refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listApriori(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "apriori": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no apriori for run ${runId}`);
    } else {
      for (const e of entries) console.log(`apriori "${e.name}" ${e.op} ${e.aprioriStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** IsolationForest list (PM 2026-12-24i slice 7):
 * a run's journaled isolation-forest records. Flag
 * discipline matches lineage. */
async function cmdIsolationForest(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`isolation-forest refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listIsolationForest(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "isolation-forest": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no isolation-forest for run ${runId}`);
    } else {
      for (const e of entries) console.log(`isolation-forest "${e.name}" ${e.op} ${e.isolationForestStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** PowerIteration list (PM 2026-12-24j slice 1):
 * a run's journaled power-iteration records. Flag
 * discipline matches lineage. */
async function cmdPowerIteration(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`power-iteration refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listPowerIteration(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "power-iteration": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no power-iteration for run ${runId}`);
    } else {
      for (const e of entries) console.log(`power-iteration "${e.name}" ${e.op} ${e.powerIterationStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** ConjugateGradient list (PM 2026-12-24j slice 2):
 * a run's journaled conjugate-gradient records. Flag
 * discipline matches lineage. */
async function cmdConjugateGradient(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`conjugate-gradient refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listConjugateGradient(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "conjugate-gradient": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no conjugate-gradient for run ${runId}`);
    } else {
      for (const e of entries) console.log(`conjugate-gradient "${e.name}" ${e.op} ${e.conjugateGradientStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** CholeskyDecomposition list (PM 2026-12-24j slice 3):
 * a run's journaled cholesky-decomposition records. Flag
 * discipline matches lineage. */
async function cmdCholeskyDecomposition(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`cholesky-decomposition refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listCholeskyDecomposition(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "cholesky-decomposition": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no cholesky-decomposition for run ${runId}`);
    } else {
      for (const e of entries) console.log(`cholesky-decomposition "${e.name}" ${e.op} ${e.choleskyDecompositionStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** KaratsubaMultiplication list (PM 2026-12-24j slice 4):
 * a run's journaled karatsuba-multiplication records. Flag
 * discipline matches lineage. */
async function cmdKaratsubaMultiplication(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`karatsuba-multiplication refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listKaratsubaMultiplication(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "karatsuba-multiplication": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no karatsuba-multiplication for run ${runId}`);
    } else {
      for (const e of entries) console.log(`karatsuba-multiplication "${e.name}" ${e.op} ${e.karatsubaMultiplicationStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** StrassenMultiplication list (PM 2026-12-24j slice 5):
 * a run's journaled strassen-multiplication records. Flag
 * discipline matches lineage. */
async function cmdStrassenMultiplication(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`strassen-multiplication refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listStrassenMultiplication(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "strassen-multiplication": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no strassen-multiplication for run ${runId}`);
    } else {
      for (const e of entries) console.log(`strassen-multiplication "${e.name}" ${e.op} ${e.strassenMultiplicationStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** GaussSeidel list (PM 2026-12-24j slice 6):
 * a run's journaled gauss-seidel records. Flag
 * discipline matches lineage. */
async function cmdGaussSeidel(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`gauss-seidel refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listGaussSeidel(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "gauss-seidel": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no gauss-seidel for run ${runId}`);
    } else {
      for (const e of entries) console.log(`gauss-seidel "${e.name}" ${e.op} ${e.gaussSeidelStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** LassoRegression list (PM 2026-12-24j slice 7):
 * a run's journaled lasso-regression records. Flag
 * discipline matches lineage. */
async function cmdLassoRegression(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`lasso-regression refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listLassoRegression(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "lasso-regression": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no lasso-regression for run ${runId}`);
    } else {
      for (const e of entries) console.log(`lasso-regression "${e.name}" ${e.op} ${e.lassoRegressionStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** QrDecomposition list (PM 2026-12-24k slice 1):
 * a run's journaled qr-decomposition records. Flag
 * discipline matches lineage. */
async function cmdQrDecomposition(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`qr-decomposition refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listQrDecomposition(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "qr-decomposition": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no qr-decomposition for run ${runId}`);
    } else {
      for (const e of entries) console.log(`qr-decomposition "${e.name}" ${e.op} ${e.qrDecompositionStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** GradientBoosting list (PM 2026-12-24k slice 2):
 * a run's journaled gradient-boosting records. Flag
 * discipline matches lineage. */
async function cmdGradientBoosting(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`gradient-boosting refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listGradientBoosting(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "gradient-boosting": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no gradient-boosting for run ${runId}`);
    } else {
      for (const e of entries) console.log(`gradient-boosting "${e.name}" ${e.op} ${e.gradientBoostingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** AdamOptimizer list (PM 2026-12-24k slice 3):
 * a run's journaled adam-optimizer records. Flag
 * discipline matches lineage. */
async function cmdAdamOptimizer(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`adam-optimizer refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listAdamOptimizer(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "adam-optimizer": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no adam-optimizer for run ${runId}`);
    } else {
      for (const e of entries) console.log(`adam-optimizer "${e.name}" ${e.op} ${e.adamOptimizerStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** MutualInformation list (PM 2026-12-24k slice 4):
 * a run's journaled mutual-information records. Flag
 * discipline matches lineage. */
async function cmdMutualInformation(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`mutual-information refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listMutualInformation(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "mutual-information": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no mutual-information for run ${runId}`);
    } else {
      for (const e of entries) console.log(`mutual-information "${e.name}" ${e.op} ${e.mutualInformationStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** PollardRho list (PM 2026-12-24k slice 5):
 * a run's journaled pollard-rho records. Flag
 * discipline matches lineage. */
async function cmdPollardRho(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`pollard-rho refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listPollardRho(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "pollard-rho": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no pollard-rho for run ${runId}`);
    } else {
      for (const e of entries) console.log(`pollard-rho "${e.name}" ${e.op} ${e.pollardRhoStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** DelaunayTriangulation list (PM 2026-12-24k slice 6):
 * a run's journaled delaunay-triangulation records. Flag
 * discipline matches lineage. */
async function cmdDelaunayTriangulation(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`delaunay-triangulation refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listDelaunayTriangulation(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "delaunay-triangulation": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no delaunay-triangulation for run ${runId}`);
    } else {
      for (const e of entries) console.log(`delaunay-triangulation "${e.name}" ${e.op} ${e.delaunayTriangulationStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** BabyStepGiantStep list (PM 2026-12-24k slice 7):
 * a run's journaled baby-step-giant-step records. Flag
 * discipline matches lineage. */
async function cmdBabyStepGiantStep(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`baby-step-giant-step refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBabyStepGiantStep(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "baby-step-giant-step": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no baby-step-giant-step for run ${runId}`);
    } else {
      for (const e of entries) console.log(`baby-step-giant-step "${e.name}" ${e.op} ${e.babyStepGiantStepStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** DpllSatSolver list (PM 2026-12-24l slice 1):
 * a run's journaled dpll-sat-solver records. Flag
 * discipline matches lineage. */
async function cmdDpllSatSolver(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`dpll-sat-solver refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listDpllSatSolver(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "dpll-sat-solver": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no dpll-sat-solver for run ${runId}`);
    } else {
      for (const e of entries) console.log(`dpll-sat-solver "${e.name}" ${e.op} ${e.dpllSatSolverStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** NewtonRaphson list (PM 2026-12-24l slice 2):
 * a run's journaled newton-raphson records. Flag
 * discipline matches lineage. */
async function cmdNewtonRaphson(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`newton-raphson refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listNewtonRaphson(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "newton-raphson": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no newton-raphson for run ${runId}`);
    } else {
      for (const e of entries) console.log(`newton-raphson "${e.name}" ${e.op} ${e.newtonRaphsonStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** ShapleyValue list (PM 2026-12-24l slice 3):
 * a run's journaled shapley-value records. Flag
 * discipline matches lineage. */
async function cmdShapleyValue(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`shapley-value refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listShapleyValue(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "shapley-value": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no shapley-value for run ${runId}`);
    } else {
      for (const e of entries) console.log(`shapley-value "${e.name}" ${e.op} ${e.shapleyValueStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** CriticalPathMethod list (PM 2026-12-24l slice 4):
 * a run's journaled critical-path-method records. Flag
 * discipline matches lineage. */
async function cmdCriticalPathMethod(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`critical-path-method refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listCriticalPathMethod(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "critical-path-method": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no critical-path-method for run ${runId}`);
    } else {
      for (const e of entries) console.log(`critical-path-method "${e.name}" ${e.op} ${e.criticalPathMethodStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** BinPacking list (PM 2026-12-24l slice 5):
 * a run's journaled bin-packing records. Flag
 * discipline matches lineage. */
async function cmdBinPacking(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`bin-packing refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBinPacking(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "bin-packing": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no bin-packing for run ${runId}`);
    } else {
      for (const e of entries) console.log(`bin-packing "${e.name}" ${e.op} ${e.binPackingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** ConformalPrediction list (PM 2026-12-24l slice 6):
 * a run's journaled conformal-prediction records. Flag
 * discipline matches lineage. */
async function cmdConformalPrediction(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`conformal-prediction refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listConformalPrediction(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "conformal-prediction": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no conformal-prediction for run ${runId}`);
    } else {
      for (const e of entries) console.log(`conformal-prediction "${e.name}" ${e.op} ${e.conformalPredictionStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** ReciprocalRankFusion list (PM 2026-12-24l slice 7):
 * a run's journaled reciprocal-rank-fusion records. Flag
 * discipline matches lineage. */
async function cmdReciprocalRankFusion(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`reciprocal-rank-fusion refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listReciprocalRankFusion(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "reciprocal-rank-fusion": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no reciprocal-rank-fusion for run ${runId}`);
    } else {
      for (const e of entries) console.log(`reciprocal-rank-fusion "${e.name}" ${e.op} ${e.reciprocalRankFusionStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** IsotonicRegression list (PM 2026-12-24m slice 1):
 * a run's journaled isotonic-regression records. Flag
 * discipline matches lineage. */
async function cmdIsotonicRegression(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`isotonic-regression refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listIsotonicRegression(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "isotonic-regression": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no isotonic-regression for run ${runId}`);
    } else {
      for (const e of entries) console.log(`isotonic-regression "${e.name}" ${e.op} ${e.isotonicRegressionStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** NashEquilibrium list (PM 2026-12-24m slice 2):
 * a run's journaled nash-equilibrium records. Flag
 * discipline matches lineage. */
async function cmdNashEquilibrium(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`nash-equilibrium refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listNashEquilibrium(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "nash-equilibrium": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no nash-equilibrium for run ${runId}`);
    } else {
      for (const e of entries) console.log(`nash-equilibrium "${e.name}" ${e.op} ${e.nashEquilibriumStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** KaplanMeier list (PM 2026-12-24m slice 3):
 * a run's journaled kaplan-meier records. Flag
 * discipline matches lineage. */
async function cmdKaplanMeier(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`kaplan-meier refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listKaplanMeier(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "kaplan-meier": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no kaplan-meier for run ${runId}`);
    } else {
      for (const e of entries) console.log(`kaplan-meier "${e.name}" ${e.op} ${e.kaplanMeierStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** CubicSpline list (PM 2026-12-24m slice 4):
 * a run's journaled cubic-spline records. Flag
 * discipline matches lineage. */
async function cmdCubicSpline(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`cubic-spline refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listCubicSpline(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "cubic-spline": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no cubic-spline for run ${runId}`);
    } else {
      for (const e of entries) console.log(`cubic-spline "${e.name}" ${e.op} ${e.cubicSplineStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** HaltonSequence list (PM 2026-12-24m slice 5):
 * a run's journaled halton-sequence records. Flag
 * discipline matches lineage. */
async function cmdHaltonSequence(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`halton-sequence refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listHaltonSequence(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "halton-sequence": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no halton-sequence for run ${runId}`);
    } else {
      for (const e of entries) console.log(`halton-sequence "${e.name}" ${e.op} ${e.haltonSequenceStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** DifferentialEvolution list (PM 2026-12-24m slice 6):
 * a run's journaled differential-evolution records. Flag
 * discipline matches lineage. */
async function cmdDifferentialEvolution(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`differential-evolution refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listDifferentialEvolution(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "differential-evolution": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no differential-evolution for run ${runId}`);
    } else {
      for (const e of entries) console.log(`differential-evolution "${e.name}" ${e.op} ${e.differentialEvolutionStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** CusumChangepoint list (PM 2026-12-24m slice 7):
 * a run's journaled cusum-changepoint records. Flag
 * discipline matches lineage. */
async function cmdCusumChangepoint(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`cusum-changepoint refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listCusumChangepoint(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "cusum-changepoint": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no cusum-changepoint for run ${runId}`);
    } else {
      for (const e of entries) console.log(`cusum-changepoint "${e.name}" ${e.op} ${e.cusumChangepointStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** CohensKappa list (PM 2026-12-24n slice 1):
 * a run's journaled cohens-kappa records. Flag
 * discipline matches lineage. */
async function cmdCohensKappa(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`cohens-kappa refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listCohensKappa(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "cohens-kappa": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no cohens-kappa for run ${runId}`);
    } else {
      for (const e of entries) console.log(`cohens-kappa "${e.name}" ${e.op} ${e.cohensKappaStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** BenjaminiHochberg list (PM 2026-12-24n slice 2):
 * a run's journaled benjamini-hochberg records. Flag
 * discipline matches lineage. */
async function cmdBenjaminiHochberg(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`benjamini-hochberg refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBenjaminiHochberg(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "benjamini-hochberg": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no benjamini-hochberg for run ${runId}`);
    } else {
      for (const e of entries) console.log(`benjamini-hochberg "${e.name}" ${e.op} ${e.benjaminiHochbergStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** BetweennessCentrality list (PM 2026-12-24n slice 3):
 * a run's journaled betweenness-centrality records. Flag
 * discipline matches lineage. */
async function cmdBetweennessCentrality(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`betweenness-centrality refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBetweennessCentrality(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "betweenness-centrality": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no betweenness-centrality for run ${runId}`);
    } else {
      for (const e of entries) console.log(`betweenness-centrality "${e.name}" ${e.op} ${e.betweennessCentralityStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** GaussianMixture list (PM 2026-12-24n slice 4):
 * a run's journaled gaussian-mixture records. Flag
 * discipline matches lineage. */
async function cmdGaussianMixture(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`gaussian-mixture refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listGaussianMixture(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "gaussian-mixture": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no gaussian-mixture for run ${runId}`);
    } else {
      for (const e of entries) console.log(`gaussian-mixture "${e.name}" ${e.op} ${e.gaussianMixtureStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** KendallTau list (PM 2026-12-24n slice 5):
 * a run's journaled kendall-tau records. Flag
 * discipline matches lineage. */
async function cmdKendallTau(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`kendall-tau refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listKendallTau(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "kendall-tau": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no kendall-tau for run ${runId}`);
    } else {
      for (const e of entries) console.log(`kendall-tau "${e.name}" ${e.op} ${e.kendallTauStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** LocalOutlierFactor list (PM 2026-12-24n slice 6):
 * a run's journaled local-outlier-factor records. Flag
 * discipline matches lineage. */
async function cmdLocalOutlierFactor(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`local-outlier-factor refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listLocalOutlierFactor(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "local-outlier-factor": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no local-outlier-factor for run ${runId}`);
    } else {
      for (const e of entries) console.log(`local-outlier-factor "${e.name}" ${e.op} ${e.localOutlierFactorStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** TabuSearch list (PM 2026-12-24n slice 7):
 * a run's journaled tabu-search records. Flag
 * discipline matches lineage. */
async function cmdTabuSearch(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`tabu-search refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listTabuSearch(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "tabu-search": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no tabu-search for run ${runId}`);
    } else {
      for (const e of entries) console.log(`tabu-search "${e.name}" ${e.op} ${e.tabuSearchStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** SpearmanCorrelation list (PM 2026-12-24o slice 1):
 * a run's journaled spearman-correlation records. Flag
 * discipline matches lineage. */
async function cmdSpearmanCorrelation(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`spearman-correlation refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSpearmanCorrelation(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "spearman-correlation": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no spearman-correlation for run ${runId}`);
    } else {
      for (const e of entries) console.log(`spearman-correlation "${e.name}" ${e.op} ${e.spearmanCorrelationStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** WilcoxonSignedRank list (PM 2026-12-24o slice 2):
 * a run's journaled wilcoxon-signed-rank records. Flag
 * discipline matches lineage. */
async function cmdWilcoxonSignedRank(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`wilcoxon-signed-rank refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listWilcoxonSignedRank(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "wilcoxon-signed-rank": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no wilcoxon-signed-rank for run ${runId}`);
    } else {
      for (const e of entries) console.log(`wilcoxon-signed-rank "${e.name}" ${e.op} ${e.wilcoxonSignedRankStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** ChiSquaredTest list (PM 2026-12-24o slice 3):
 * a run's journaled chi-squared-test records. Flag
 * discipline matches lineage. */
async function cmdChiSquaredTest(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`chi-squared-test refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listChiSquaredTest(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "chi-squared-test": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no chi-squared-test for run ${runId}`);
    } else {
      for (const e of entries) console.log(`chi-squared-test "${e.name}" ${e.op} ${e.chiSquaredTestStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** ParticleSwarm list (PM 2026-12-24o slice 4):
 * a run's journaled particle-swarm records. Flag
 * discipline matches lineage. */
async function cmdParticleSwarm(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`particle-swarm refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listParticleSwarm(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "particle-swarm": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no particle-swarm for run ${runId}`);
    } else {
      for (const e of entries) console.log(`particle-swarm "${e.name}" ${e.op} ${e.particleSwarmStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** NelderMead list (PM 2026-12-24o slice 5):
 * a run's journaled nelder-mead records. Flag
 * discipline matches lineage. */
async function cmdNelderMead(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`nelder-mead refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listNelderMead(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "nelder-mead": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no nelder-mead for run ${runId}`);
    } else {
      for (const e of entries) console.log(`nelder-mead "${e.name}" ${e.op} ${e.nelderMeadStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** SpectralClustering list (PM 2026-12-24o slice 6):
 * a run's journaled spectral-clustering records. Flag
 * discipline matches lineage. */
async function cmdSpectralClustering(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`spectral-clustering refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSpectralClustering(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "spectral-clustering": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no spectral-clustering for run ${runId}`);
    } else {
      for (const e of entries) console.log(`spectral-clustering "${e.name}" ${e.op} ${e.spectralClusteringStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** MeanShift list (PM 2026-12-24o slice 7):
 * a run's journaled mean-shift records. Flag
 * discipline matches lineage. */
async function cmdMeanShift(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`mean-shift refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listMeanShift(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "mean-shift": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no mean-shift for run ${runId}`);
    } else {
      for (const e of entries) console.log(`mean-shift "${e.name}" ${e.op} ${e.meanShiftStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** AffinityPropagation list (PM 2026-12-24p slice 1):
 * a run's journaled affinity-propagation records. Flag
 * discipline matches lineage. */
async function cmdAffinityPropagation(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`affinity-propagation refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listAffinityPropagation(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "affinity-propagation": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no affinity-propagation for run ${runId}`);
    } else {
      for (const e of entries) console.log(`affinity-propagation "${e.name}" ${e.op} ${e.affinityPropagationStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** GaussianProcess list (PM 2026-12-24p slice 2):
 * a run's journaled gaussian-process records. Flag
 * discipline matches lineage. */
async function cmdGaussianProcess(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`gaussian-process refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listGaussianProcess(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "gaussian-process": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no gaussian-process for run ${runId}`);
    } else {
      for (const e of entries) console.log(`gaussian-process "${e.name}" ${e.op} ${e.gaussianProcessStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** BirchClustering list (PM 2026-12-24p slice 3):
 * a run's journaled birch-clustering records. Flag
 * discipline matches lineage. */
async function cmdBirchClustering(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`birch-clustering refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBirchClustering(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "birch-clustering": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no birch-clustering for run ${runId}`);
    } else {
      for (const e of entries) console.log(`birch-clustering "${e.name}" ${e.op} ${e.birchClusteringStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Hdbscan list (PM 2026-12-24p slice 4):
 * a run's journaled hdbscan records. Flag
 * discipline matches lineage. */
async function cmdHdbscan(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`hdbscan refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listHdbscan(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "hdbscan": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no hdbscan for run ${runId}`);
    } else {
      for (const e of entries) console.log(`hdbscan "${e.name}" ${e.op} ${e.hdbscanStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** LocalLinearEmbedding list (PM 2026-12-24p slice 5):
 * a run's journaled local-linear-embedding records. Flag
 * discipline matches lineage. */
async function cmdLocalLinearEmbedding(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`local-linear-embedding refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listLocalLinearEmbedding(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "local-linear-embedding": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no local-linear-embedding for run ${runId}`);
    } else {
      for (const e of entries) console.log(`local-linear-embedding "${e.name}" ${e.op} ${e.localLinearEmbeddingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** KMedoids list (PM 2026-12-24p slice 6):
 * a run's journaled k-medoids records. Flag
 * discipline matches lineage. */
async function cmdKMedoids(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`k-medoids refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listKMedoids(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "k-medoids": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no k-medoids for run ${runId}`);
    } else {
      for (const e of entries) console.log(`k-medoids "${e.name}" ${e.op} ${e.kMedoidsStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** FuzzyCMeans list (PM 2026-12-24p slice 7):
 * a run's journaled fuzzy-c-means records. Flag
 * discipline matches lineage. */
async function cmdFuzzyCMeans(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`fuzzy-c-means refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listFuzzyCMeans(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "fuzzy-c-means": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no fuzzy-c-means for run ${runId}`);
    } else {
      for (const e of entries) console.log(`fuzzy-c-means "${e.name}" ${e.op} ${e.fuzzyCMeansStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** OpticsClustering list (PM 2026-12-24q slice 1):
 * a run's journaled optics-clustering records. Flag
 * discipline matches lineage. */
async function cmdOpticsClustering(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`optics-clustering refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listOpticsClustering(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "optics-clustering": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no optics-clustering for run ${runId}`);
    } else {
      for (const e of entries) console.log(`optics-clustering "${e.name}" ${e.op} ${e.opticsClusteringStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** KernelPca list (PM 2026-12-24q slice 2):
 * a run's journaled kernel-pca records. Flag
 * discipline matches lineage. */
async function cmdKernelPca(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`kernel-pca refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listKernelPca(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "kernel-pca": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no kernel-pca for run ${runId}`);
    } else {
      for (const e of entries) console.log(`kernel-pca "${e.name}" ${e.op} ${e.kernelPcaStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** NonNegativeMatrixFactorization list (PM 2026-12-24q slice 3):
 * a run's journaled non-negative-matrix-factorization records. Flag
 * discipline matches lineage. */
async function cmdNonNegativeMatrixFactorization(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`non-negative-matrix-factorization refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listNonNegativeMatrixFactorization(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "non-negative-matrix-factorization": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no non-negative-matrix-factorization for run ${runId}`);
    } else {
      for (const e of entries) console.log(`non-negative-matrix-factorization "${e.name}" ${e.op} ${e.nonNegativeMatrixFactorizationStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** LatentDirichletAllocation list (PM 2026-12-24q slice 4):
 * a run's journaled latent-dirichlet-allocation records. Flag
 * discipline matches lineage. */
async function cmdLatentDirichletAllocation(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`latent-dirichlet-allocation refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listLatentDirichletAllocation(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "latent-dirichlet-allocation": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no latent-dirichlet-allocation for run ${runId}`);
    } else {
      for (const e of entries) console.log(`latent-dirichlet-allocation "${e.name}" ${e.op} ${e.latentDirichletAllocationStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Isomap list (PM 2026-12-24q slice 5):
 * a run's journaled isomap records. Flag
 * discipline matches lineage. */
async function cmdIsomap(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`isomap refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listIsomap(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "isomap": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no isomap for run ${runId}`);
    } else {
      for (const e of entries) console.log(`isomap "${e.name}" ${e.op} ${e.isomapStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** DiffusionMap list (PM 2026-12-24q slice 6):
 * a run's journaled diffusion-map records. Flag
 * discipline matches lineage. */
async function cmdDiffusionMap(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`diffusion-map refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listDiffusionMap(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "diffusion-map": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no diffusion-map for run ${runId}`);
    } else {
      for (const e of entries) console.log(`diffusion-map "${e.name}" ${e.op} ${e.diffusionMapStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** TruncatedSvd list (PM 2026-12-24q slice 7):
 * a run's journaled truncated-svd records. Flag
 * discipline matches lineage. */
async function cmdTruncatedSvd(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`truncated-svd refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listTruncatedSvd(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "truncated-svd": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no truncated-svd for run ${runId}`);
    } else {
      for (const e of entries) console.log(`truncated-svd "${e.name}" ${e.op} ${e.truncatedSvdStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** TSne list (PM 2026-12-24r slice 1):
 * a run's journaled t-sne records. Flag
 * discipline matches lineage. */
async function cmdTSne(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`t-sne refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listTSne(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "t-sne": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no t-sne for run ${runId}`);
    } else {
      for (const e of entries) console.log(`t-sne "${e.name}" ${e.op} ${e.tSneStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Umap list (PM 2026-12-24r slice 2):
 * a run's journaled umap records. Flag
 * discipline matches lineage. */
async function cmdUmap(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`umap refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listUmap(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "umap": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no umap for run ${runId}`);
    } else {
      for (const e of entries) console.log(`umap "${e.name}" ${e.op} ${e.umapStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** SelfOrganizingMap list (PM 2026-12-24r slice 3):
 * a run's journaled self-organizing-map records. Flag
 * discipline matches lineage. */
async function cmdSelfOrganizingMap(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`self-organizing-map refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSelfOrganizingMap(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "self-organizing-map": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no self-organizing-map for run ${runId}`);
    } else {
      for (const e of entries) console.log(`self-organizing-map "${e.name}" ${e.op} ${e.selfOrganizingMapStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** IndependentComponentAnalysis list (PM 2026-12-24r slice 4):
 * a run's journaled independent-component-analysis records. Flag
 * discipline matches lineage. */
async function cmdIndependentComponentAnalysis(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`independent-component-analysis refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listIndependentComponentAnalysis(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "independent-component-analysis": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no independent-component-analysis for run ${runId}`);
    } else {
      for (const e of entries) console.log(`independent-component-analysis "${e.name}" ${e.op} ${e.independentComponentAnalysisStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** LinearDiscriminantAnalysis list (PM 2026-12-24r slice 5):
 * a run's journaled linear-discriminant-analysis records. Flag
 * discipline matches lineage. */
async function cmdLinearDiscriminantAnalysis(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`linear-discriminant-analysis refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listLinearDiscriminantAnalysis(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "linear-discriminant-analysis": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no linear-discriminant-analysis for run ${runId}`);
    } else {
      for (const e of entries) console.log(`linear-discriminant-analysis "${e.name}" ${e.op} ${e.linearDiscriminantAnalysisStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** ElasticNet list (PM 2026-12-24r slice 6):
 * a run's journaled elastic-net records. Flag
 * discipline matches lineage. */
async function cmdElasticNet(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`elastic-net refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listElasticNet(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "elastic-net": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no elastic-net for run ${runId}`);
    } else {
      for (const e of entries) console.log(`elastic-net "${e.name}" ${e.op} ${e.elasticNetStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** CoxProportionalHazards list (PM 2026-12-24r slice 7):
 * a run's journaled cox-proportional-hazards records. Flag
 * discipline matches lineage. */
async function cmdCoxProportionalHazards(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`cox-proportional-hazards refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listCoxProportionalHazards(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "cox-proportional-hazards": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no cox-proportional-hazards for run ${runId}`);
    } else {
      for (const e of entries) console.log(`cox-proportional-hazards "${e.name}" ${e.op} ${e.coxProportionalHazardsStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** MetropolisHastings list (PM 2026-12-24s slice 1):
 * a run's journaled metropolis-hastings records. Flag
 * discipline matches lineage. */
async function cmdMetropolisHastings(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`metropolis-hastings refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listMetropolisHastings(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "metropolis-hastings": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no metropolis-hastings for run ${runId}`);
    } else {
      for (const e of entries) console.log(`metropolis-hastings "${e.name}" ${e.op} ${e.metropolisHastingsStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** MultidimensionalScaling list (PM 2026-12-24s slice 2):
 * a run's journaled multidimensional-scaling records. Flag
 * discipline matches lineage. */
async function cmdMultidimensionalScaling(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`multidimensional-scaling refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listMultidimensionalScaling(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "multidimensional-scaling": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no multidimensional-scaling for run ${runId}`);
    } else {
      for (const e of entries) console.log(`multidimensional-scaling "${e.name}" ${e.op} ${e.multidimensionalScalingStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** QuantileRegression list (PM 2026-12-24s slice 3):
 * a run's journaled quantile-regression records. Flag
 * discipline matches lineage. */
async function cmdQuantileRegression(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`quantile-regression refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listQuantileRegression(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "quantile-regression": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no quantile-regression for run ${runId}`);
    } else {
      for (const e of entries) console.log(`quantile-regression "${e.name}" ${e.op} ${e.quantileRegressionStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** MonteCarloTreeSearch list (PM 2026-12-24s slice 4):
 * a run's journaled monte-carlo-tree-search records. Flag
 * discipline matches lineage. */
async function cmdMonteCarloTreeSearch(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`monte-carlo-tree-search refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listMonteCarloTreeSearch(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "monte-carlo-tree-search": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no monte-carlo-tree-search for run ${runId}`);
    } else {
      for (const e of entries) console.log(`monte-carlo-tree-search "${e.name}" ${e.op} ${e.monteCarloTreeSearchStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** BayesianOptimization list (PM 2026-12-24s slice 5):
 * a run's journaled bayesian-optimization records. Flag
 * discipline matches lineage. */
async function cmdBayesianOptimization(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`bayesian-optimization refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listBayesianOptimization(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "bayesian-optimization": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no bayesian-optimization for run ${runId}`);
    } else {
      for (const e of entries) console.log(`bayesian-optimization "${e.name}" ${e.op} ${e.bayesianOptimizationStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** KolmogorovSmirnov list (PM 2026-12-24s slice 6):
 * a run's journaled kolmogorov-smirnov records. Flag
 * discipline matches lineage. */
async function cmdKolmogorovSmirnov(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`kolmogorov-smirnov refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listKolmogorovSmirnov(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "kolmogorov-smirnov": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no kolmogorov-smirnov for run ${runId}`);
    } else {
      for (const e of entries) console.log(`kolmogorov-smirnov "${e.name}" ${e.op} ${e.kolmogorovSmirnovStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Word2vec list (PM 2026-12-24s slice 7):
 * a run's journaled word2vec records. Flag
 * discipline matches lineage. */
async function cmdWord2vec(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`word2vec refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listWord2vec(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "word2vec": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no word2vec for run ${runId}`);
    } else {
      for (const e of entries) console.log(`word2vec "${e.name}" ${e.op} ${e.word2vecStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Fisher exact list (PM 2026-12-24t slice 1):
 * a run's journaled fisher-exact records. Flag
 * discipline matches lineage. */
async function cmdFisherExact(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`fisher-exact refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listFisherExact(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "fisher-exact": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no fisher-exact for run ${runId}`);
    } else {
      for (const e of entries) console.log(`fisher-exact "${e.name}" ${e.op} ${e.fisherExactStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** One-way ANOVA list (PM 2026-12-24t slice 2):
 * a run's journaled one-way-anova records. Flag
 * discipline matches lineage. */
async function cmdOneWayAnova(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`one-way-anova refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listOneWayAnova(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "one-way-anova": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no one-way-anova for run ${runId}`);
    } else {
      for (const e of entries) console.log(`one-way-anova "${e.name}" ${e.op} ${e.oneWayAnovaStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Quadratic discriminant analysis list (PM 2026-12-24t slice 3):
 * a run's journaled quadratic-discriminant-analysis records. Flag
 * discipline matches lineage. */
async function cmdQuadraticDiscriminantAnalysis(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`quadratic-discriminant-analysis refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listQuadraticDiscriminantAnalysis(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "quadratic-discriminant-analysis": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no quadratic-discriminant-analysis for run ${runId}`);
    } else {
      for (const e of entries) console.log(`quadratic-discriminant-analysis "${e.name}" ${e.op} ${e.quadraticDiscriminantAnalysisStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Matrix completion list (PM 2026-12-24t slice 4):
 * a run's journaled matrix-completion records. Flag
 * discipline matches lineage. */
async function cmdMatrixCompletion(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`matrix-completion refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listMatrixCompletion(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "matrix-completion": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no matrix-completion for run ${runId}`);
    } else {
      for (const e of entries) console.log(`matrix-completion "${e.name}" ${e.op} ${e.matrixCompletionStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Label propagation list (PM 2026-12-24t slice 5):
 * a run's journaled label-propagation records. Flag
 * discipline matches lineage. */
async function cmdLabelPropagation(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`label-propagation refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listLabelPropagation(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "label-propagation": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no label-propagation for run ${runId}`);
    } else {
      for (const e of entries) console.log(`label-propagation "${e.name}" ${e.op} ${e.labelPropagationStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** CMA-ES list (PM 2026-12-24t slice 6):
 * a run's journaled cma-es records. Flag
 * discipline matches lineage. */
async function cmdCmaEs(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`cma-es refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listCmaEs(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "cma-es": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no cma-es for run ${runId}`);
    } else {
      for (const e of entries) console.log(`cma-es "${e.name}" ${e.op} ${e.cmaEsStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** SMOTE list (PM 2026-12-24t slice 7):
 * a run's journaled smote records. Flag
 * discipline matches lineage. */
async function cmdSmote(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`smote refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listSmote(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "smote": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no smote for run ${runId}`);
    } else {
      for (const e of entries) console.log(`smote "${e.name}" ${e.op} ${e.smoteStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Student t-test list (PM 2026-12-24u slice 1):
 * a run's journaled student-t-test records. Flag
 * discipline matches lineage. */
async function cmdStudentTTest(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`student-t-test refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listStudentTTest(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "student-t-test": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no student-t-test for run ${runId}`);
    } else {
      for (const e of entries) console.log(`student-t-test "${e.name}" ${e.op} ${e.studentTTestStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Kruskal-Wallis list (PM 2026-12-24u slice 2):
 * a run's journaled kruskal-wallis records. Flag
 * discipline matches lineage. */
async function cmdKruskalWallis(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`kruskal-wallis refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listKruskalWallis(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "kruskal-wallis": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no kruskal-wallis for run ${runId}`);
    } else {
      for (const e of entries) console.log(`kruskal-wallis "${e.name}" ${e.op} ${e.kruskalWallisStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Friedman test list (PM 2026-12-24u slice 3):
 * a run's journaled friedman-test records. Flag
 * discipline matches lineage. */
async function cmdFriedmanTest(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`friedman-test refused: ${msg} — nothing listed`);
    return 1;
  };
  if (sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use list`);
  }
  const known = new Set(["--name", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --name/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`list needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    const entries = host.listFriedmanTest(
      runId, seen.has("--name") ? flag(args, "--name")! : undefined);
    if (seen.has("--json")) {
      console.log(JSON.stringify({ runId, "friedman-test": entries }, null, 2));
    } else if (!entries.length) {
      console.log(`no friedman-test for run ${runId}`);
    } else {
      for (const e of entries) console.log(`friedman-test "${e.name}" ${e.op} ${e.friedmanTestStatus} key=${e.key} total=${e.total} count=${e.count} changed=${e.changed}`);
    }
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Feedback trap verbs (PM 2026-12-23c slice 6): give a
 * human rating/comment to a run parked at feedback(), list
 * pending + recorded feedback from the run journal. Flag
 * discipline matches provider (unknown/duplicated flags
 * refused named, nothing queued). */
async function cmdFeedback(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`feedback refused: ${msg} — nothing queued`);
    return 1;
  };
  if (sub !== "give" && sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use give|list`);
  }
  const known = new Set(["--rating", "--comment", "--by", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --rating/--comment/--by/--json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length !== 1) return refuse(`${sub} needs exactly one runId`);
  const runId = positional[0];
  try {
    const host = await makeHost(args);
    if (sub === "list") {
      if (seen.has("--rating") || seen.has("--comment") || seen.has("--by")) {
        return refuse(`list takes no --rating/--comment/--by`);
      }
      const feedback = host.listFeedback(runId);
      if (seen.has("--json")) console.log(JSON.stringify({ runId, feedback }, null, 2));
      else if (!feedback.length) console.log(`no feedback for run ${runId}`);
      else for (const f of feedback) {
        console.log(f.status === "pending"
          ? `${f.feedbackId} pending — rating ${f.minRating}-${f.maxRating} on output ${String(f.outputHash).slice(0, 12)}… (${f.outputChars} chars)`
          : `${f.feedbackId} recorded — rating ${f.rating}/${f.maxRating} by ${f.by}${f.comment ? `: ${f.comment}` : ""} (output ${String(f.outputHash).slice(0, 12)}…)`);
      }
      return 0;
    }
    if (seen.has("--json")) return refuse(`--json is list-only`);
    if (!seen.has("--rating")) return refuse(`give needs --rating N`);
    const ratingRaw = flag(args, "--rating")!;
    const rating = Number(ratingRaw);
    const answer = host.deliverFeedback(runId, {
      rating: Number.isInteger(rating) && String(rating) === ratingRaw.trim() ? rating : ratingRaw,
      ...(seen.has("--comment") ? { comment: flag(args, "--comment")! } : {}),
      ...(seen.has("--by") ? { by: flag(args, "--by")! } : {}),
    });
    console.log(JSON.stringify({
      runId, ...answer,
      next: `agentts queue run --state-dir ${host.stateDir}`,
    }, null, 2));
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Pin registry (PM 2026-12-23b slice 4): operator prompt/
 * model pins per namespace for the pinVersions trap. */
async function cmdPin(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`pin refused: ${msg} — nothing written`);
    return 1;
  };
  if (sub !== "set" && sub !== "list" && sub !== "clear") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use set|list|clear`);
  }
  const known = new Set(["--prompt", "--prompt-hash", "--model", "--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Map<string, number>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --prompt/--prompt-hash/--model/--json/--namespace/--state-dir`);
      seen.set(a, (seen.get(a) ?? 0) + 1);
      if (seen.get(a)! > 1) return refuse(`${a} given ${seen.get(a)} times — give it once`);
      if (a !== "--json") {
        if (rest[i + 1] === undefined || rest[i + 1].startsWith("--")) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  if (positional.length) return refuse(`${sub} takes no positional arguments (got ${JSON.stringify(positional[0])})`);
  if (sub === "set" && (!seen.has("--prompt") || !seen.has("--model"))) {
    return refuse(`set needs --prompt name@version and --model name@version`);
  }
  if (sub !== "set" && (seen.has("--prompt") || seen.has("--model") || seen.has("--prompt-hash"))) {
    return refuse(`${sub} takes no --prompt/--model/--prompt-hash`);
  }
  const parseSide = (raw: string): { name: string; version: string } | null => {
    const at = raw.lastIndexOf("@");
    if (at <= 0 || at === raw.length - 1) return null;
    return { name: raw.slice(0, at), version: raw.slice(at + 1) };
  };
  try {
    const host = await makeHost(args);
    const ns = (host as any).namespace as string;
    if (sub === "list") {
      const reg = readPinRegistry(host.stateDir, ns);
      if (seen.has("--json")) console.log(JSON.stringify({ namespace: ns, pin: reg }, null, 2));
      else if (!reg) console.log(`no pin registry in namespace "${ns}" (pinVersions traps journal their pin, registryChecked: false)`);
      else console.log(`${ns}: prompt ${reg.prompt.name}@${reg.prompt.version}${reg.prompt.hash ? ` sha256:${reg.prompt.hash.slice(0, 12)}…` : ""} + model ${reg.model.name}@${reg.model.version} (set ${reg.updatedAt})`);
      return 0;
    }
    if (sub === "clear") {
      const cleared = clearPinRegistry(host.stateDir, ns);
      console.log(JSON.stringify({ cleared, namespace: ns }, null, 2));
      return 0;
    }
    const prompt = parseSide(flag(args, "--prompt")!);
    const model = parseSide(flag(args, "--model")!);
    if (!prompt) return refuse(`--prompt must be name@version (got ${JSON.stringify(flag(args, "--prompt"))})`);
    if (!model) return refuse(`--model must be name@version (got ${JSON.stringify(flag(args, "--model"))})`);
    const hash = flag(args, "--prompt-hash");
    const reg = setPinRegistry(host.stateDir, ns,
      { ...prompt, ...(hash ? { hash } : {}) }, model);
    console.log(JSON.stringify({ namespace: ns, pin: reg }, null, 2));
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}


/** Stored context originals (PM 2026-12-23b slice 6). */
async function cmdContext(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`context refused: ${msg} — nothing done`);
    return 1;
  };
  if (sub !== "get" && sub !== "list") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use get|list`);
  }
  const known = new Set(["--json", "--state-dir", "--namespace", "--namespace-token", "--adapter", "--gates", "--clock"]);
  const seen = new Set<string>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --json/--namespace/--state-dir`);
      if (seen.has(a)) return refuse(`${a} given twice — give it once`);
      seen.add(a);
      if (a !== "--json") {
        if (rest[i + 1] === undefined || rest[i + 1].startsWith("--")) return refuse(`${a} needs a value`);
        i++;
      }
    } else positional.push(a);
  }
  try {
    const host = await makeHost(args);
    const ns = (host as any).namespace as string;
    if (sub === "list") {
      if (positional.length) return refuse(`list takes no hash (got ${JSON.stringify(positional[0])})`);
      const contexts = listStoredContexts(host.stateDir, ns);
      if (seen.has("--json")) {
        console.log(JSON.stringify({ namespace: ns, contexts: contexts.map((c) => ({
          originalHash: c.originalHash, name: c.name,
          messageCount: c.messages.length, storedAt: c.storedAt, runId: c.runId,
        })) }, null, 2));
      } else if (!contexts.length) console.log(`no stored context originals in namespace "${ns}"`);
      else for (const c of contexts) console.log(`${c.originalHash} — "${c.name}" ${c.messages.length} messages (stored ${c.storedAt} by ${c.runId})`);
      return 0;
    }
    if (positional.length !== 1) return refuse(`get needs exactly one originalHash`);
    const hash = positional[0];
    if (!/^[0-9a-f]{64}$/.test(hash)) {
      return refuse(`originalHash ${JSON.stringify(hash)} is not a sha256 hex digest (64 chars, no paths)`);
    }
    const stored = readStoredContext(host.stateDir, ns, hash);
    if (!stored) return refuse(`no stored original ${hash} in namespace "${ns}"`);
    if (seen.has("--json")) console.log(JSON.stringify(stored, null, 2));
    else for (const m of stored.messages) console.log(`${m.role}: ${m.content}`);
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Namespaces (backlog slice 20): per-project isolation
 * boundaries over one state dir. add/list/remove the
 * registry; every other verb takes --namespace NAME (or
 * $AGENTTS_NAMESPACE) to operate inside one. The registry
 * verbs themselves always run from the default namespace —
 * creating a project must not require already being in it.
 * Authentication (namespace-auth slice): add takes
 * --token-env VAR (preferred) or --token TOKEN to register
 * with a token (only the salted hash is stored); set-token
 * sets/rotates (rotation requires the current token via
 * --namespace-token/$AGENTTS_NAMESPACE_TOKEN); remove of a
 * token namespace requires its token; list names
 * tokenRequired and never shows a hash. Flag discipline
 * matches env/artifact: duplicated flags, missing values,
 * unknown flags/subcommands refused named, nothing
 * written — and no refusal ever echoes a token value. */
async function cmdNamespace(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const refuse = (msg: string): number => {
    console.error(`namespace refused: ${msg} — nothing written`);
    return 1;
  };
  if (sub !== "add" && sub !== "list" && sub !== "remove" && sub !== "set-token") {
    return refuse(`unknown subcommand ${JSON.stringify(sub ?? "")} — use add|list|remove|set-token`);
  }
  const known = new Set(["--description", "--json", "--state-dir", "--token", "--token-env", "--namespace-token"]);
  const seen = new Map<string, number>();
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      if (!known.has(a)) return refuse(`unknown flag ${JSON.stringify(a)} — use --description/--json/--state-dir/--token/--token-env/--namespace-token`);
      seen.set(a, (seen.get(a) ?? 0) + 1);
      if (seen.get(a)! > 1) return refuse(`${a} given ${seen.get(a)} times — give it once`);
      if (a !== "--json") {
        if (rest[i + 1] === undefined || rest[i + 1].startsWith("--")) return refuse(`${a} needs a value`);
        i++;
      }
    } else {
      positional.push(a);
    }
  }
  if (sub === "list" && (seen.has("--description") || seen.has("--token") || seen.has("--token-env"))) {
    return refuse(`list takes no --description/--token/--token-env`);
  }
  if (sub === "remove" && (seen.has("--description") || seen.has("--json") || seen.has("--token") || seen.has("--token-env"))) {
    return refuse(`remove takes only a name, --namespace-token (when the namespace has a token), and --state-dir`);
  }
  if (sub === "set-token" && (seen.has("--description") || seen.has("--json"))) {
    return refuse(`set-token takes only a name, --token-env/--token, --namespace-token (current, when rotating), and --state-dir`);
  }
  if (seen.has("--token") && seen.has("--token-env")) {
    return refuse(`give --token-env or --token, not both`);
  }
  // Resolve the token being registered, if any. --token-env
  // names the env var holding it (preferred: argv is
  // visible in ps and shell history); an unset/empty var
  // refuses named without echoing anything.
  let newToken: string | undefined;
  if (seen.has("--token-env")) {
    const varName = flag(args, "--token-env")!;
    newToken = process.env[varName];
    if (!newToken) return refuse(`--token-env ${JSON.stringify(varName)} is unset or empty in this process env`);
  } else if (seen.has("--token")) {
    newToken = flag(args, "--token");
  }
  if (sub === "set-token" && newToken === undefined) {
    return refuse(`set-token needs --token-env VAR or --token TOKEN`);
  }
  const host = new Host({ stateDir: stateDir(args) });
  try {
    if (sub === "list") {
      if (positional.length) return refuse(`list takes no name (got ${JSON.stringify(positional[0])})`);
      const namespaces = host.listNamespaces();
      if (seen.has("--json")) {
        console.log(JSON.stringify({ namespaces }, null, 2));
      } else {
        for (const n of namespaces) {
          console.log(`${n.name}${n.description ? ` — ${n.description}` : ""}${n.createdAt ? ` (created ${n.createdAt})` : " (implicit)"}${n.tokenRequired ? " (token required)" : ""}`);
        }
      }
      return 0;
    }
    if (positional.length !== 1) return refuse(`${sub} needs exactly one namespace name`);
    if (sub === "remove") {
      const removed = host.removeNamespace(positional[0], namespaceTokenArg(args));
      console.log(JSON.stringify({ removed: removed.name }, null, 2));
      return 0;
    }
    if (sub === "set-token") {
      const record = host.setNamespaceToken(positional[0], newToken!, namespaceTokenArg(args));
      console.log(JSON.stringify(record, null, 2));
      return 0;
    }
    const record = host.addNamespace(positional[0], flag(args, "--description"), newToken);
    console.log(JSON.stringify(record, null, 2));
    return 0;
  } catch (e) {
    console.error(`REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

/** Show/set/raise a run's cost cap (backlog slice 4): no cap
 * flags prints cap + usage + park as JSON (agent-visible spend);
 * with flags, Host.setRunCostBudget merges the raise and
 * re-queues a parked run only when the pending trap now fits —
 * still over prints the refreshed park and exits 2. Unknown or
 * terminal runs refuse named (HostRefusalError -> REFUSED). */
async function cmdBudget(args: string[]): Promise<number> {
  const runId = args[0];
  if (!runId || runId.startsWith("--")) usage();
  const budget: { maxTokens?: number; maxWallMs?: number } = {};
  for (const [flagName, key] of [["--max-tokens", "maxTokens"], ["--max-wall-ms", "maxWallMs"]] as const) {
    const raw = flag(args, flagName);
    if (raw === undefined) continue;
    if (!/^\d+$/.test(raw) || Number(raw) <= 0) {
      console.error(`cost-budget refused: ${flagName} must be a positive integer (got ${JSON.stringify(raw)}) — nothing changed`);
      return 1;
    }
    budget[key] = Number(raw);
  }
  const host = await makeHost(args);
  if (!Object.keys(budget).length) {
    const q = host.queryRun(runId);
    console.log(JSON.stringify({ runId, status: q.status, costBudget: q.costBudget, usage: q.usage, costPark: q.costPark }, null, 2));
    return q.costPark ? 2 : 0;
  }
  const updated = host.setRunCostBudget(runId, budget);
  console.log(JSON.stringify({ ...updated, next: `agentts queue run --state-dir ${host.stateDir}` }, null, 2));
  return updated.costPark ? 2 : 0;
}

/** Parked-decision inbox (backlog slice 5): list every held run
 * waiting on a decision, oldest first, with age + context + the
 * exact resume verb; resume one through its validated path;
 * cancel a parked run only. List exits 2 while decisions are
 * parked (the held convention), 0 when the inbox is empty.
 * Refusals are named (HostRefusalError -> REFUSED, exit 1). */
async function cmdInbox(args: string[]): Promise<number> {
  const sub = args[0] && !args[0].startsWith("--") ? args[0] : undefined;
  const host = await makeHost(args);
  if (sub === undefined || sub === "list") {
    const parked = host.parkedInbox();
    if (has(args, "--json")) {
      console.log(JSON.stringify({ count: parked.length, parked }, null, 2));
    } else if (!parked.length) {
      console.log("inbox empty — no parked decisions");
    } else {
      for (const p of parked) {
        const age = p.ageMs < 60_000 ? `${Math.floor(p.ageMs / 1000)}s`
          : p.ageMs < 3_600_000 ? `${Math.floor(p.ageMs / 60_000)}m`
          : `${(p.ageMs / 3_600_000).toFixed(1)}h`;
        console.log(`${age} ${p.kind} ${p.runId} ${p.workflow} — ${p.detail}`);
        if (p.options?.length) console.log(`  options: ${p.options.join(", ")}`);
        console.log(`  resume: ${p.resumeHint}`);
        console.log(`  edit state: agentts state edit ${p.runId} '{"key":"value"}' --state-dir ${host.stateDir}`);
        console.log(`  cancel: agentts inbox cancel ${p.runId} --state-dir ${host.stateDir}`);
      }
    }
    return parked.length ? 2 : 0;
  }
  if (sub === "resume") {
    const runId = args[1];
    if (!runId || runId.startsWith("--")) usage();
    const answerJson = args[2] && !args[2].startsWith("--") ? args[2] : undefined;
    let answer: unknown;
    if (answerJson !== undefined) {
      try {
        answer = JSON.parse(answerJson);
      } catch {
        console.error(`inbox resume refused: answer is not valid JSON: ${answerJson} — nothing queued`);
        return 1;
      }
    }
    const caps: { maxTokens?: number; maxWallMs?: number } = {};
    for (const [flagName, key] of [["--max-tokens", "maxTokens"], ["--max-wall-ms", "maxWallMs"]] as const) {
      const raw = flag(args, flagName);
      if (raw === undefined) continue;
      if (!/^\d+$/.test(raw) || Number(raw) <= 0) {
        console.error(`inbox resume refused: ${flagName} must be a positive integer (got ${JSON.stringify(raw)}) — nothing changed`);
        return 1;
      }
      caps[key] = Number(raw);
    }
    const resumed = host.resumeParked(runId, answer, caps);
    console.log(JSON.stringify({ ...resumed, next: `agentts queue run --state-dir ${host.stateDir}` }, null, 2));
    return resumed.status === "held" ? 2 : 0;
  }
  if (sub === "cancel") {
    const runId = args[1];
    if (!runId || runId.startsWith("--")) usage();
    const cancelledBy = flag(args, "--launched-by") ?? flag(args, "--owner") ??
      process.env.AGENTTS_LAUNCHED_BY ?? process.env.AGENTTS_OWNER;
    const cancelled = host.cancelParked(runId, {
      reason: flag(args, "--reason") ?? "cancelled from parked-decision inbox",
      ...(cancelledBy ? { cancelledBy } : {}),
    });
    console.log(`CANCELLED ${cancelled.runId} (${cancelled.reason})`);
    return 0;
  }
  console.error(`inbox refused: unknown subcommand ${JSON.stringify(sub)} — use: agentts inbox [list|resume <runId> [answer-json]|cancel <runId>]`);
  return 1;
}

/** Run state + state-edit at gate (next-slices slice 5):
 * `agentts state <runId>` shows the published document,
 * editability, and edit history (exit 2 while held — the
 * held convention — 0 otherwise); `agentts state edit
 * <runId> '<patch-json>' [--by NAME]` edits a held run's
 * state before resume, diff journaled, run stays held
 * (exit 2). Refusals are named (StateEditRefusal ->
 * REFUSED, exit 1, nothing journaled). Flag discipline:
 * unknown flags and extra positionals refuse named before
 * any Host exists. */
async function cmdState(args: string[]): Promise<number> {
  const allowedFlags = new Set(["--state-dir", "--namespace", "--namespace-token", "--by", "--adapter", "--gates", "--clock"]);
  for (const a of args) {
    if (a.startsWith("--") && !allowedFlags.has(a)) {
      console.error(`state refused: unknown flag ${JSON.stringify(a)} — use: agentts state <runId> | agentts state edit <runId> '<patch-json>' [--by NAME]; nothing done`);
      return 1;
    }
  }
  const positional = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && allowedFlags.has(args[i - 1])));
  const host = await makeHost(args);
  if (positional.length === 1 && positional[0] !== "edit") {
    const info = host.runStateInfo(positional[0]);
    console.log(JSON.stringify(info, null, 2));
    return info.editable ? 2 : 0;
  }
  if (positional[0] === "edit") {
    const runId = positional[1];
    const patchJson = positional[2];
    if (!runId || patchJson === undefined || positional.length > 3) {
      console.error(`state refused: use: agentts state edit <runId> '<patch-json>' [--by NAME] — nothing journaled or applied`);
      return 1;
    }
    let patch: unknown;
    try {
      patch = JSON.parse(patchJson);
    } catch {
      console.error(`state edit refused: patch is not valid JSON: ${patchJson} — nothing journaled or applied`);
      return 1;
    }
    const byCount = args.filter((a) => a === "--by").length;
    if (byCount > 1) {
      console.error(`state edit refused: --by given ${byCount} times — give it once; nothing journaled or applied`);
      return 1;
    }
    const editedBy = flag(args, "--by");
    if (byCount === 1 && (editedBy === undefined || editedBy.startsWith("--"))) {
      console.error(`state edit refused: --by needs a name value — nothing journaled or applied`);
      return 1;
    }
    const edited = host.editRunState(runId, patch, editedBy ? { editedBy } : {});
    console.log(JSON.stringify({
      ...edited,
      next: `resume the held run through its normal verb (agentts inbox resume ${runId} ... --state-dir ${host.stateDir}), then agentts queue run --state-dir ${host.stateDir}`,
    }, null, 2));
    return 2;
  }
  console.error(`state refused: use: agentts state <runId> | agentts state edit <runId> '<patch-json>' [--by NAME] — nothing done`);
  return 1;
}

/** Fork a run at a trap boundary (fork-from-trap slice): the new
 * run replays the source's recorded answers for traps before
 * --at-trap N and dispatches fresh from trap N on — the losing
 * judge-fix / what-if branch without re-executing the prefix.
 * Host.forkRunAtTrap validates and refuses named (HostRefusalError
 * -> REFUSED, exit 1, nothing enqueued). Prints the fork as JSON
 * for the calling agent; drive it with queue run. */
async function cmdFork(args: string[]): Promise<number> {
  const runId = args[0];
  const atTrapRaw = flag(args, "--at-trap");
  if (!runId || runId.startsWith("--") || atTrapRaw === undefined) usage();
  if (!/^\d+$/.test(atTrapRaw)) {
    console.error(`fork refused: --at-trap must be a non-negative integer trap ordinal (got ${JSON.stringify(atTrapRaw)}) — nothing enqueued`);
    return 1;
  }
  const as = flag(args, "--as");
  const host = await makeHost(args);
  const forked = host.forkRunAtTrap(runId, Number(atTrapRaw), as ? { as } : {});
  console.log(JSON.stringify({ ...forked, next: `agentts queue run --state-dir ${host.stateDir}` }));
  return 0;
}

/** Replay/eval (replay slice): enqueue a fresh re-execution of a
 * settled recorded run (new prompt/code via --workflow, new model
 * via --adapter, or the recorded code + source adapter), or score
 * a driven replay against its source with `replay diff`. Recorded
 * held-state edits are honored at dispatch and named in both
 * outputs (stateEdits/editedKeys). Diff exits 0 identical /
 * 2 differs (the eval gate) / 1 refusal; refusals are named
 * (HostRefusalError -> REFUSED, nothing enqueued, nothing scored
 * against the wrong golden). */
async function cmdReplay(args: string[]): Promise<number> {
  if (args[0] === "diff") {
    const srcId = args[1];
    const replayId = args[2];
    if (!srcId || srcId.startsWith("--") || !replayId || replayId.startsWith("--")) usage();
    const host = await makeHost(args);
    const diff = host.replayDiff(srcId, replayId);
    console.log(JSON.stringify(diff, null, 2));
    return diff.identical ? 0 : 2;
  }
  const runId = args[0];
  if (!runId || runId.startsWith("--")) usage();
  for (const name of ["--workflow", "--adapter", "--as"]) {
    const value = flag(args, name);
    if (has(args, name) && (value === undefined || value.startsWith("--"))) {
      console.error(`replay refused: ${name} needs a value — nothing enqueued`);
      return 1;
    }
  }
  const workflow = flag(args, "--workflow");
  const adapter = flag(args, "--adapter");
  const as = flag(args, "--as");
  const host = await makeHost(args);
  const replayed = await host.replayRun(runId, {
    ...(workflow ? { workflowPath: workflow } : {}),
    ...(adapter ? { adapter } : {}),
    ...(as ? { as } : {}),
  });
  console.log(JSON.stringify({ ...replayed, next: `agentts queue run --state-dir ${host.stateDir}` }));
  return 0;
}

/** Workflow-from-chat (backlog slice 7): compile a structured chat
 * instruction deterministically to a content-addressed workflow
 * and queue its gated first run. The instruction is the positional
 * JSON or --instruction-file; the chat layer supplies structure,
 * never code. Prints the run + hash as JSON with the exact next
 * verbs; refusals are named (HostRefusalError -> REFUSED, exit 1,
 * nothing enqueued). Does NOT drive: queue run suspends the gated
 * first run at chat-approve, signal/inbox approves, queue run
 * resumes it. */
async function cmdFromChat(args: string[]): Promise<number> {
  const instructionFile = flag(args, "--instruction-file");
  const inline = args[0] && !args[0].startsWith("--") ? args[0] : undefined;
  if ((inline === undefined) === (instructionFile === undefined)) {
    console.error(
      `from-chat refused: give exactly one instruction source — positional '<instruction-json>' or --instruction-file FILE — nothing enqueued`,
    );
    return 1;
  }
  let raw: string;
  if (instructionFile !== undefined) {
    try {
      raw = fs.readFileSync(instructionFile, "utf8");
    } catch {
      console.error(`from-chat refused: cannot read --instruction-file ${instructionFile} — nothing enqueued`);
      return 1;
    }
  } else {
    raw = inline!;
  }
  let instruction: unknown;
  try {
    instruction = JSON.parse(raw);
  } catch (e) {
    console.error(
      `from-chat refused: instruction is not valid JSON: ${e instanceof Error ? e.message : String(e)} — nothing enqueued`,
    );
    return 1;
  }
  for (const name of ["--as", "--launched-by", "--owner"]) {
    const value = flag(args, name);
    if (has(args, name) && (value === undefined || value.startsWith("--"))) {
      console.error(`from-chat refused: ${name} needs a value — nothing enqueued`);
      return 1;
    }
  }
  const costBudget: { maxTokens?: number; maxWallMs?: number } = {};
  for (const [flagName, key] of [["--max-tokens", "maxTokens"], ["--max-wall-ms", "maxWallMs"]] as const) {
    const value = flag(args, flagName);
    if (value === undefined) continue;
    if (!/^\d+$/.test(value) || Number(value) <= 0) {
      console.error(`from-chat refused: ${flagName} must be a positive integer (got ${JSON.stringify(value)}) — nothing enqueued`);
      return 1;
    }
    costBudget[key] = Number(value);
  }
  const host = await makeHost(args);
  const launchedBy = flag(args, "--launched-by") ?? process.env.AGENTTS_LAUNCHED_BY ?? undefined;
  const owner = flag(args, "--owner") ?? process.env.AGENTTS_OWNER ?? undefined;
  const created = host.fromChat(instruction, {
    ...(flag(args, "--as") ? { as: flag(args, "--as") } : {}),
    ...(launchedBy ? { launchedBy } : {}),
    ...(owner ? { owner } : {}),
    ...(has(args, "--keep") ? { keep: true } : {}),
    ...(Object.keys(costBudget).length ? { costBudget } : {}),
  });
  console.log(
    JSON.stringify(
      {
        ...created,
        next: created.gatedFirstRun
          ? `agentts queue run --state-dir ${host.stateDir} (suspends at chat-approve), then agentts signal ${created.runId} chat-approve '{"answer":"approve"}' --state-dir ${host.stateDir}, then agentts queue run --state-dir ${host.stateDir}`
          : `agentts queue run --state-dir ${host.stateDir}`,
      },
      null,
      2,
    ),
  );
  return 0;
}

/** The records status/timeline read: latest queue entry +
 * journal events + corrupt-line count, namespace-scoped
 * (slice 20: another namespace's run reads as missing — no
 * journal, no queue entry, no attribution leaks), with a
 * corrupt queue degraded to a named queueError instead of a
 * crash. Shared so the two verbs can never read different
 * records for the same run. */
async function loadRunRecords(
  args: string[],
  runId: string,
): Promise<{ input: RunSummaryInput; queueError?: string }> {
  const host = await makeHost(args);
  // Capture before the visibility check: it reads the journal
  // (namespace fallback), which quarantines corrupt lines —
  // counting after would miss them and under-report.
  const corruptBefore = host.corruption.length;
  let visible = true;
  try {
    host.assertRunInNamespace(runId);
  } catch {
    visible = false;
  }
  const events = visible ? host.journal(runId) : [];
  // An invisible (other-namespace) run reports no corrupt
  // lines either — even that would confirm it exists.
  const corruptJournalLines = visible
    ? host.corruption
        .slice(corruptBefore)
        .filter((c) => c.kind === "journal-line" && c.runId === runId).length
    : 0;
  let queueEntry: Record<string, unknown> | null = null;
  let queueError: string | undefined;
  try {
    const entries = visible ? host.visibleEntries().filter((e) => e.runId === runId) : [];
    queueEntry = (entries[entries.length - 1] as unknown as Record<string, unknown>) ?? null;
  } catch (e) {
    queueError = e instanceof Error ? e.message : String(e);
  }
  // runAttribution re-reads the queue — on a corrupt queue it would
  // throw and crash the very summary that must name the corruption.
  let attribution: { launchedBy?: string; owner?: string } | null = null;
  if (!queueError && visible) {
    try {
      attribution = host.runAttribution(runId);
    } catch {
      attribution = null;
    }
  }
  return {
    input: {
      runId,
      stateDir: host.stateDir,
      queueEntry,
      queueError,
      events,
      corruptJournalLines,
      launchedBy: attribution?.launchedBy,
      owner: attribution?.owner,
    },
    queueError,
  };
}

/** Plain-words run status (slice 6): what ran, what failed, why,
 * and the next step, read from the run's records (latest queue
 * entry + journal) — never jargon keys alone, never a raw event
 * dump. Missing/corrupt/partial records are named in the summary,
 * not crashed on and not papered over: a queued run with no
 * journal yet summarizes as queued; a run with no records at all
 * exits 1 saying so; a corrupt queue file degrades to a
 * journal-only summary with the corruption named (exit 1). */
async function cmdStatus(args: string[]): Promise<number> {
  const runId = args[0];
  if (!runId) usage();
  const { input, queueError } = await loadRunRecords(args, runId);
  const summary = summarizeRun(input);
  console.log(summary.text);
  if (summary.missing || queueError) return 1;
  return 0;
}

/** Plain-words run timeline (backlog slice 21 — the timeline
 * UI demoted to CLI only): each step in recorded order with
 * its duration, every retry and failure named, earlier
 * attempts labelled history, from the same records, with the
 * same namespace scoping and exit codes as `status` (1 when
 * no record exists or the queue file is corrupt, 0 otherwise
 * — a failed run's timeline is a successful read). Flag
 * discipline is strict: an unknown flag or a second run id
 * refuses named rather than silently reading the wrong run. */
async function cmdTimeline(args: string[]): Promise<number> {
  const known = new Set(["--state-dir", "--adapter", "--namespace", "--namespace-token"]);
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (known.has(a)) {
      const value = args[i + 1];
      if (value === undefined || value.startsWith("--")) {
        console.error(`timeline refused: ${a} needs a value — nothing read`);
        return 1;
      }
      i++;
    } else if (a.startsWith("--")) {
      console.error(
        `timeline refused: unknown argument ${JSON.stringify(a)} — use: agentts timeline <runId> [--namespace NAME] [--state-dir DIR]; nothing read`,
      );
      return 1;
    } else {
      positional.push(a);
    }
  }
  if (positional.length !== 1) {
    console.error(
      `timeline refused: exactly one run id is required (got ${positional.length}) — use: agentts timeline <runId> [--namespace NAME] [--state-dir DIR]; nothing read`,
    );
    return 1;
  }
  const runId = positional[0];
  const { input, queueError } = await loadRunRecords(args, runId);
  const timeline = renderRunTimeline(input);
  console.log(timeline.text);
  if (timeline.missing || queueError) return 1;
  return 0;
}

/** List runs in the state dir (BRA-211): newest first, default 50
 * rows — the list is bounded, so a state dir with years of runs
 * cannot blow the ~60KB exec-trap stdout cap through a caller.
 * --owner filters to the runs a session drives (the primary query
 * for a lead checking its own work); --launched-by filters to the
 * runs a session submitted (provenance). The two filters combine
 * (AND). --json prints the same rows as JSON. Status is
 * journal-derived, as `status` does it, falling back to the queue
 * entry's status when the run has no journal yet. Visibility is
 * pull-only: no push/notification path, no long-poll watch. */
async function cmdRuns(args: string[]): Promise<number> {
  const host = await makeHost(args);
  const ownerFilter = flag(args, "--owner") ?? process.env.AGENTTS_OWNER ?? undefined;
  const launchedByFilter = flag(args, "--launched-by") ?? process.env.AGENTTS_LAUNCHED_BY ?? undefined;
  const limitRaw = flag(args, "--limit");
  const limit = limitRaw === undefined ? 50 : Math.max(0, Number.parseInt(limitRaw, 10) || 0);
  const asJson = has(args, "--json");
  const entries = host
    .visibleEntries()
    .filter((e) => (!ownerFilter || e.owner === ownerFilter) && (!launchedByFilter || e.launchedBy === launchedByFilter))
    .sort((a, b) => (a.enqueuedAt < b.enqueuedAt ? 1 : a.enqueuedAt > b.enqueuedAt ? -1 : 0));
  const total = entries.length;
  const rows = entries.slice(0, limit).map((e) => {
    const events = host.journal(e.runId);
    const status = events.length ? runStatusFromJournal(events) : e.status;
    return {
      runId: e.runId,
      namespace: e.namespace ?? "default",
      status,
      launchedBy: e.launchedBy ?? null,
      owner: e.owner ?? null,
      workflow: e.workflowPath,
      enqueuedAt: e.enqueuedAt,
    };
  });
  if (asJson) {
    console.log(JSON.stringify(rows, null, 2));
    return 0;
  }
  if (!rows.length) {
    const filterDesc = [
      ...(ownerFilter ? [`owned by ${ownerFilter}`] : []),
      ...(launchedByFilter ? [`launched by ${launchedByFilter}`] : []),
    ].join(", ");
    console.log(
      total === 0
        ? filterDesc
          ? `no runs ${filterDesc} in ${host.stateDir}`
          : `no runs in ${host.stateDir}`
        : `no runs shown (limit ${limit} of ${total} run(s))`,
    );
    return 0;
  }
  for (const r of rows) {
    console.log(`${r.status} ${r.runId}${r.namespace !== "default" ? ` namespace=${r.namespace}` : ""} launchedBy=${r.launchedBy ?? "-"} owner=${r.owner ?? "-"} ${r.workflow}`);
  }
  return 0;
}

/** Cancel a workflow run (BRA-211): flip the queue entry (the Host
 * enforces the attribution rule — the owner OR the launcher may
 * cancel an attributed run; any other session is refused), then
 * cancel the run's queued/running server jobs, best-effort. The run
 * cancel itself is the authority: a worker server that cannot be
 * reached is a warning on stderr, not a failure of the cancel —
 * the run will never drive again, and a cancelled job's late
 * completion is a 409. The caller identifies as one session:
 * --launched-by wins, then --owner, then the env fallbacks — the
 * identity is one session either way, and the Host checks it
 * against owner-or-launcher. */
async function cmdCancel(args: string[]): Promise<number> {
  const runId = args[0];
  if (!runId) usage();
  const host = await makeHost(args);
  const reason = flag(args, "--reason") ?? "cancelled via CLI";
  const cancelledBy =
    flag(args, "--launched-by") ??
    flag(args, "--owner") ??
    process.env.AGENTTS_LAUNCHED_BY ??
    process.env.AGENTTS_OWNER ??
    undefined;
  try {
    host.cancelWorkflowRun(runId, { reason, cancelledBy });
  } catch (e) {
    console.error(`cancel: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  const serverUrl = (flag(args, "--server") ?? workerServerUrl()).replace(/\/$/, "");
  let jobsCancelled = 0;
  try {
    const jobsRes = await httpAsync(
      "GET",
      `${serverUrl}/jobs?namespace=${encodeURIComponent(host.namespace)}`,
      undefined,
      namespaceTokenHeaders(args),
    );
    if (jobsRes.status !== 200) throw new Error(`GET /jobs returned HTTP ${jobsRes.status}`);
    const list: any[] = Array.isArray(jobsRes.body?.jobs) ? jobsRes.body.jobs : [];
    const mine = list.filter((j) => j.runId === runId && (j.status === "queued" || j.status === "running"));
    for (const j of mine) {
      const r = await httpAsync("POST", `${serverUrl}/cancel-job`, {
        jobId: j.jobId,
        reason,
        namespace: host.namespace,
      }, namespaceTokenHeaders(args));
      if (r.status === 200) jobsCancelled += 1;
    }
  } catch (e) {
    console.error(
      `warning: worker server ${serverUrl} unreachable — the run is cancelled but its server jobs were not: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  console.log(`CANCELLED ${runId} (${jobsCancelled} job(s) cancelled)`);
  return 0;
}

/** Print a queue-repair report (BRA-72). Verbose (the `queue repair`
 * command) names the empty case too; `queue run` stays quiet when
 * nothing was stranded. */
function printRepairReport(report: RepairReport | null, verbose: boolean): void {
  if (!report) return;
  for (const a of report.actions) {
    console.log(`REPAIR ${a.runId}: running -> ${a.to} — ${a.reason}`);
  }
  if (verbose && report.actions.length === 0) {
    console.log("REPAIR: no stranded running entries");
  }
}

async function cmdQueue(args: string[]): Promise<number> {
  const sub = args[0];
  const host = await makeHost(args);
  if (sub === "list") {
    for (const e of host.visibleEntries()) {
      console.log(`${e.status} ${e.runId} ${e.workflowPath}${e.taskId ? ` task=${e.taskId}` : ""}${typeof e.priority === "number" ? ` priority=${e.priority}` : ""}${e.pool ? ` pool=${e.pool}` : ""}${e.poolWait ? ` — ${e.poolWait.detail}` : ""}`);
    }
    return 0;
  }
  if (sub === "keep") {
    const runId = args[1];
    if (!runId || runId.startsWith("--")) usage();
    const keep = !has(args, "--unkeep");
    if (!host.setRunKeep(runId, keep)) {
      console.error(`queue keep: no queue entry for run ${runId} in ${host.stateDir} — nothing marked`);
      return 1;
    }
    console.log(`${runId} kept: ${keep}`);
    return 0;
  }
  if (sub === "repair") {
    // BRA-72: repair stranded "running" entries (re-drive them after
    // verifying their state) without driving the queue. --force breaks
    // an ambiguous (or live) lock — human-only, after confirming the
    // holder is dead; never the tick agent, never automation.
    const report = host.repairQueue({ force: has(args, "--force") });
    printRepairReport(report, true);
    return 0;
  }
  if (sub === "run") {
    const q = await host.runQueue();
    // runQueue repairs stranded entries itself before driving (under
    // the lock — see host.ts); print what it repaired, never silently.
    printRepairReport(host.lastRepairReport, false);
    // BRA-175: the worker server drives the queue in a child process
    // (POST /queue/run) and reads the repair report back from this
    // file — the report is computed inside runQueue and cannot cross
    // the process boundary any other way. Written after runQueue
    // returns, next to the human-readable print above; a missing
    // file tells the server the drive never completed.
    const repairReportPath = flag(args, "--repair-report");
    if (repairReportPath) {
      fs.writeFileSync(repairReportPath, JSON.stringify(host.lastRepairReport));
    }
    for (const e of q) {
      console.log(`${e.status} ${e.runId}${e.error ? ` — ${e.error}` : ""}${e.costPark ? ` — ${e.costPark.detail}` : ""}${e.poolWait ? ` — ${e.poolWait.detail}` : ""}`);
      // A run submitted with --task syncs to the task when the queue
      // drives it to a terminal status (the run path is async, so
      // the sync cannot live in `run` anymore).
      if (e.taskId && (e.status === "done" || e.status === "failed")) {
        const backend = new LocalTaskBackend(host.stateDir);
        await backend.setTaskRun(e.taskId, e.runId);
        await syncRunToTask(backend, e.taskId, e.runId, host.journal(e.runId));
      }
    }
    return q.some((e) => e.status === "failed") ? 1 : 0;
  }
  usage();
}

async function cmdProfile(args: string[]): Promise<number> {
  const runId = args[0];
  if (!runId) usage();
  const format = flag(args, "--format") ?? "text";
  if (format !== "text" && format !== "html") {
    console.error(`unknown format "${format}" (text|html)`);
    return 1;
  }
  const journalFile = flag(args, "--journal");
  const outFile = flag(args, "--out");
  try {
    // Slice 20: profiling a run by id is namespace-scoped —
    // another project's journal never renders here. An
    // explicit --journal FILE is the operator naming a file
    // directly and stays unscoped.
    if (!journalFile) {
      const host = await makeHost(args);
      host.assertRunInNamespace(runId);
    }
    const tree = journalFile
      ? loadJournalTreeFromFile(journalFile)
      : loadJournalTree(path.join(stateDir(args), "journals"), runId);
    const profile = profileTree(tree);
    const rendered = format === "html" ? renderTreeHtml(tree, profile) : renderTreeText(tree, profile);
    if (outFile) {
      fs.writeFileSync(outFile, rendered);
      console.log(`profile written to ${outFile}`);
    } else {
      process.stdout.write(rendered);
    }
    return 0;
  } catch (e) {
    console.error(`profile failed: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}

async function cmdWorker(args: string[]): Promise<number> {
  const sub = args[0];
  const serverUrl = (flag(args, "--server") ?? workerServerUrl()).replace(/\/$/, "");
  if (sub === "serve") {
    const config = serverConfigFromArgs(args);
    const server = new WorkerServer(config);
    server.start();
    console.log(`worker queue state dir: ${path.join(config.stateDir, "worker-jobs")}`);
    console.log(`jobspec dir: ${config.jobspecDir}`);
    console.log("serving (Ctrl-C to stop)…");
    await new Promise(() => {});
    return 0;
  }
  const workerNs = namespaceArg(args) ?? "default";
  if (sub === "status") {
    const health = await httpAsync(
      "GET",
      `${serverUrl}/health?namespace=${encodeURIComponent(workerNs)}`,
      undefined,
      namespaceTokenHeaders(args),
    );
    if (health.status !== 200) {
      console.error(`worker server ${serverUrl} is not answering (HTTP ${health.status}${health.body?.error ? `: ${health.body.error}` : ""})`);
      return 1;
    }
    const jobs = await httpAsync(
      "GET",
      `${serverUrl}/jobs?namespace=${encodeURIComponent(workerNs)}`,
      undefined,
      namespaceTokenHeaders(args),
    );
    const list: any[] = Array.isArray(jobs.body?.jobs) ? jobs.body.jobs : [];
    const counts: Record<string, number> = {};
    for (const j of list) counts[j.status] = (counts[j.status] ?? 0) + 1;
    console.log(`server: ${serverUrl} (lease ${health.body.leaseMs}ms, maxAttempts ${health.body.maxAttempts}, affinityHold ${health.body.affinityHoldMs}ms)`);
    console.log(`jobs: ${list.length} (${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ") || "none"})`);
    for (const j of list) {
      console.log(`  ${j.status} ${j.jobId} spec=${j.spec} worker=${j.workerId ?? "-"} attempts=${j.attempts} run=${j.runId} trap=${j.trapId}`);
    }
    return 0;
  }
  if (sub === "cancel") {
    const jobId = args[1];
    if (!jobId) usage();
    const r = await httpAsync("POST", `${serverUrl}/cancel-job`, {
      jobId,
      reason: flag(args, "--reason") ?? "cancelled via CLI",
      namespace: workerNs,
    }, namespaceTokenHeaders(args));
    console.log(JSON.stringify(r.body));
    return r.status === 200 ? 0 : 1;
  }
  if (sub === "get-job" || sub === "complete-job") {
    // One-shot worker CLIs live in plugins/muse/ (single
    // implementation, shared with subagents); the CLI is a thin
    // wrapper that resolves the script and passes args through.
    const here = path.dirname(new URL(import.meta.url).pathname);
    const candidates = [
      path.resolve(here, "..", "plugins", "muse", `${sub}.ts`),
      path.resolve(here, "..", "..", "agentts-repo", "apps", "agentts", "plugins", "muse", `${sub}.ts`),
    ];
    const script = candidates.find((c) => fs.existsSync(c));
    if (!script) {
      console.error(`worker ${sub}: script not found (tried ${candidates.join(", ")})`);
      return 1;
    }
    const presentedToken = namespaceTokenArg(args);
    // Strip --namespace-token from the passthrough: the
    // token reaches the script via env only, never its argv.
    const rest: string[] = [];
    for (let i = 1; i < args.length; i++) {
      if (args[i] === "--namespace-token") i++;
      else rest.push(args[i]);
    }
    if (!rest.includes("--server")) rest.push("--server", serverUrl);
    const r = spawnSync("/opt/hatch-image/bin/bun", [script, ...rest], {
      encoding: "utf8",
      // Namespace-auth: the one-shot worker scripts present
      // the token from env (header), never argv.
      env: {
        ...process.env,
        ...(presentedToken ? { AGENTTS_NAMESPACE_TOKEN: presentedToken } : {}),
      },
      // BRA-174: Bun/Node spawnSync caps captured stdout at ~1MB by
      // default (maxBuffer); anything larger fails the spawn with
      // ENOBUFS. get-job prints one job record including its whole
      // input — and job inputs have no protocol-level cap (BRA-179
      // already showed 145KB inputs). 16MB is ~10x the largest known
      // payload, far below anything that would threaten memory on
      // this VM. Keep in sync with the sibling sites:
      // workflows/dogfood/briefing-worker.ts fetchText, src/host.ts
      // runHost, plugins/mock/src/mock-plugin.ts runHost,
      // plugins/muse/src/muse-adapter.ts exec + runExec,
      // plugins/direct/src/direct-adapter.ts exec, src/worker-http.ts
      // httpSync, src/task-backend.ts linearCall.
      maxBuffer: 16 * 1024 * 1024,
    });
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);
    return r.status ?? 1;
  }
  usage();
}

async function cmdSyncTask(args: string[]): Promise<number> {
  const taskId = args[0];
  const runId = args[1];
  if (!taskId || !runId) usage();
  const host = await makeHost(args);
  host.assertRunInNamespace(runId);
  const backendName = flag(args, "--backend") ?? "local";
  const backend =
    backendName === "linear" ? new LinearTaskBackend() : new LocalTaskBackend(host.stateDir);
  const status = await syncRunToTask(backend, taskId, runId, host.journal(runId));
  console.log(`task ${taskId} <- run ${runId}: ${status} (via ${backend.name})`);
  return 0;
}

/**
 * Layer-1 admittance (BRA-49): admit backlog tasks into runs.
 *
 *   agentts admit [--backend linear|local] [--wip N] [--map FILE]
 *           [--workflow PATH] [--dry-run] [--state-dir DIR]
 *
 * --map is JSON { taskId: workflowPath }; --workflow forces one
 * workflow for every admitted task; a `workflow:<name>` label on a
 * task also maps it (see admittance.ts). Admitting links the task
 * to its run (setTaskRun through the backend — a `[agentts]` comment
 * on Linear, a row in task-runs.json locally) and enqueues the run
 * in the host queue with the task's priority; `agentts queue run`
 * drives the queue in priority order. Admit never executes a run
 * itself, so it stays fast and non-blocking. --dry-run prints the
 * plan and writes nothing.
 */
async function cmdAdmit(args: string[]): Promise<number> {
  const host = await makeHost(args);
  const backendName = flag(args, "--backend") ?? "local";
  const backend =
    backendName === "linear" ? new LinearTaskBackend() : new LocalTaskBackend(host.stateDir);
  const wip = flag(args, "--wip");
  const wipLimit = wip !== undefined ? Number(wip) : undefined;
  if (wipLimit !== undefined && (!Number.isFinite(wipLimit) || wipLimit < 0)) {
    console.error(`--wip must be a non-negative number (got "${wip}")`);
    return 1;
  }
  let workflowMap: Record<string, string> = {};
  const mapFile = flag(args, "--map");
  if (mapFile) {
    try {
      const parsed = JSON.parse(fs.readFileSync(mapFile, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("must be a JSON object");
      workflowMap = parsed as Record<string, string>;
    } catch (e) {
      console.error(`--map ${mapFile}: ${e instanceof Error ? e.message : String(e)}`);
      return 1;
    }
  }
  const defaultWorkflow = flag(args, "--workflow");
  const dryRun = has(args, "--dry-run");
  const backlog = await backend.listTasks({ limit: 200 });
  // In-flight set: the local mirror (written by `run --task` and by
  // admit itself) plus the host queue — a task already queued in
  // the host is in flight even before its mirror row lands. For the
  // linear backend, issues in an active "In Progress"-ish state are
  // also in flight: the mirror is the runId record, the state is
  // the human signal, and re-admitting an in-progress issue would
  // double-run it.
  const mirror = new LocalTaskBackend(host.stateDir);
  const inFlight: InFlightLink[] = mirror.allLinks().map((l) => ({ taskId: l.taskId, runId: l.runId, status: l.status }));
  const queuedTaskIds = new Set(
    host
      .visibleEntries()
      .filter((e) => (e.status === "queued" || e.status === "running" || e.status === "held") && !!e.taskId)
      .map((e) => e.taskId as string),
  );
  for (const taskId of queuedTaskIds) {
    if (!inFlight.some((l) => l.taskId === taskId)) {
      inFlight.push({ taskId, runId: "", status: "running" });
    }
  }
  if (backendName === "linear") {
    for (const t of backlog) {
      if (/in progress|started|doing/i.test(t.status) && !inFlight.some((l) => l.taskId === t.id)) {
        inFlight.push({ taskId: t.id, runId: "", status: "running" });
      }
    }
  }
  const workflowsDir = path.resolve("workflows", "library");
  const result = admitTasks(
    backlog,
    inFlight,
    { wipLimit, workflowMap, defaultWorkflow, workflowsDir },
  );
  console.log(`backlog: ${backlog.length} task(s), in flight: ${result.inFlight}, free WIP slots: ${result.freeSlots}${dryRun ? " (dry run — nothing written)" : ""}`);
  for (const a of result.admitted) {
    console.log(`ADMIT ${a.task.id} [priority ${a.task.priority ?? "-"}] "${a.task.title}" -> ${a.workflow} (run ${a.runId})`);
  }
  for (const s of result.skipped) {
    console.log(`SKIP ${s.task.id} [priority ${s.task.priority ?? "-"}] "${s.task.title}" — ${s.reason}`);
  }
  if (dryRun) return 0;
  for (const a of result.admitted) {
    const workflowPath = path.isAbsolute(a.workflow) ? a.workflow : path.resolve(a.workflow);
    if (!fs.existsSync(workflowPath)) {
      console.error(`ADMIT FAILED ${a.task.id}: workflow not found: ${a.workflow}`);
      return 1;
    }
    await backend.setTaskRun(a.task.id, a.runId);
    host.enqueue(workflowPath, a.runId, { taskId: a.task.id, priority: a.task.priority });
    console.log(`linked + enqueued ${a.task.id} -> ${a.runId}`);
  }
  if (result.admitted.length) console.log(`run them with: agentts queue run --state-dir ${host.stateDir}`);
  return 0;
}

/** Cost-model estimates from the host trap-actuals log (BRA-49).
 * Prints one line per call site: mean / variance / p90 / n. The
 * pool server's per-spec estimates live behind GET /cost-model. */
async function cmdCostModel(args: string[]): Promise<number> {
  const dir = stateDir(args);
  const file = path.join(dir, "cost-actuals.jsonl");
  const { model, skipped } = loadActualsFile(file);
  const estimates = model.allEstimates();
  if (!estimates.length) {
    console.log(`no cost actuals in ${file}${skipped ? ` (${skipped} skipped line(s))` : ""}`);
    return 0;
  }
  console.log(`cost model: ${estimates.length} site(s) from ${file}${skipped ? ` (${skipped} skipped line(s))` : ""}`);
  for (const e of estimates) {
    console.log(
      `  ${e.site}: mean ${Math.round(e.meanMs)}ms variance ${Math.round(e.varianceMs)}ms^2 p90 ${Math.round(e.p90Ms)}ms n=${e.n}`,
    );
  }
  return 0;
}

/** Format one refusal's diagnostics for the authoring agent: the
 * same structured records the gate returns in-process (file, line,
 * column, code/rule, message, expected, actual, fix), as text or
 * JSON. The JSON form is the write/check/fix loop's machine
 * interface: an agent parses it, fixes the named file:line, and
 * resubmits — no log scraping. */
function printCheckFailure(
  workflow: string,
  diagnostics: Array<Record<string, unknown>>,
  json: boolean,
): void {
  if (json) {
    console.log(JSON.stringify({ workflow, ok: false, diagnostics }, null, 2));
    return;
  }
  for (const d of diagnostics) {
    const where = `${d.file}:${d.line}:${d.column}`;
    console.error(`${where}: error ${d.code}: ${d.message}`);
    if (d.expected !== null && d.expected !== undefined) {
      console.error(`  expected: ${d.expected}; actual: ${d.actual}`);
    }
    if (d.fix) console.error(`  fix: ${d.fix}`);
  }
}

/** Collect .ts files under dirs (recursive, skipping
 * node_modules). */
function collectTsFiles(dirs: string[]): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.isFile() && p.endsWith(".ts")) out.push(p);
    }
  };
  for (const d of dirs) walk(path.resolve(d));
  return out.sort();
}

async function cmdCheck(args: string[]): Promise<number> {
  const json = has(args, "--json");
  if (has(args, "--layering")) {
    // `agentts check --layering [dirs...]`: the CI import lint.
    const dirs = args.filter((a) => !a.startsWith("--") && a !== "--layering");
    const roots = dirs.length ? dirs : ["src", "plugins", "workflows"];
    const files = collectTsFiles(roots);
    const diagnostics = checkLayeringFiles(files);
    if (!diagnostics.length) {
      console.log(`LAYERING OK: ${files.length} file(s) under ${roots.join(", ")} — no layering violations`);
      return 0;
    }
    printCheckFailure(roots.join(","), diagnostics as unknown as Array<Record<string, unknown>>, json);
    return 1;
  }
  const workflow = args.find((a) => !a.startsWith("--"));
  if (!workflow) usage();
  const cacheDir = path.join(stateDir(args), "cache");
  try {
    const extraction = checkWorkflowFile(workflow, cacheDir);
    const sites = Object.keys(extraction.sites).length;
    console.log(
      `CHECK OK ${workflow}: ${sites} trap site(s), entry ${extraction.entry.name}(${extraction.entry.inputType ?? "no input"}): ${extraction.entry.outputType}, gate + checker passed (typescript ${compilerVersion()}, checker ${CHECKER_VERSION})`,
    );
    return 0;
  } catch (e) {
    if (e instanceof GateError) {
      printCheckFailure(
        workflow,
        e.diagnostics.map((d) => ({ ...d, code: `TS${d.code}` })),
        json,
      );
      return 1;
    }
    if (e instanceof CheckerError) {
      printCheckFailure(workflow, e.diagnostics as unknown as Array<Record<string, unknown>>, json);
      return 1;
    }
    if (e instanceof ExtractionError) {
      printCheckFailure(
        workflow,
        e.details.map((message) => ({ file: workflow, line: 1, column: 1, code: "EXTRACTION", message, expected: null, actual: null, fix: null })),
        json,
      );
      return 1;
    }
    throw e;
  }
}

async function cmdSnapshot(args: string[]): Promise<number> {
  const [sub, ...rest] = args;
  if (sub !== "convert") {
    console.error("usage: agentts snapshot convert --state-dir DIR --run-id ID --dquickts TREE --new-sig-snap SNAP [--durablets-c PATH]");
    return 1;
  }
  return cmdSnapshotConvert(rest);
}

async function cmdSnapshotConvert(args: string[]): Promise<number> {
  const stateDirArg = flag(args, "--state-dir");
  const runId = flag(args, "--run-id");
  const dquicktsDir = flag(args, "--dquickts");
  const newSigSnap = flag(args, "--new-sig-snap");
  const durabletsC = flag(args, "--durablets-c");
  const missing = [
    ["--state-dir", stateDirArg],
    ["--run-id", runId],
    ["--dquickts", dquicktsDir],
    ["--new-sig-snap", newSigSnap],
  ].filter(([, v]) => !v).map(([name]) => name);
  if (missing.length) {
    console.error(`snapshot convert: missing required ${missing.join(", ")}`);
    console.error("usage: agentts snapshot convert --state-dir DIR --run-id ID --dquickts TREE --new-sig-snap SNAP [--durablets-c PATH]");
    return 1;
  }
  const workDir = makeConvertWorkDir();
  try {
    const result = convertStateDir({
      stateDir: stateDirArg!,
      runId: runId!,
      dquicktsDir: dquicktsDir!,
      newSigSnapPath: newSigSnap!,
      durabletsCPath: durabletsC,
      workDir,
      onProgress: (line) => console.log(line),
    });
    if (result.alreadyConverted) {
      console.log(
        `ALREADY CONVERTED: ${runId} is already at ${result.newVersion}${result.recordUpdated ? " (record updated)" : ""} — snapshot not rewritten`,
      );
      return 0;
    }
    console.log(
      `CONVERT OK: ${runId} converted to ${result.newVersion} (${result.bytesLength} bytes, sig=0x${result.newSignature.toString(16)}, ${result.convertedCells} bytecode cells, ${result.framesRemapped} frames remapped, ${result.atomsAppended} atoms appended)`,
    );
    return 0;
  } catch (e) {
    if (e instanceof ConvertRefusalError) {
      console.error(`CONVERT REFUSED: ${e.message}`);
      return 2;
    }
    throw e;
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      /* scratch cleanup is best-effort */
    }
  }
}


/** Concurrency pools + rate limits (next-slices slice 1):
 * cap active runs per workflow type / named pool, queue the
 * excess FIFO named, refuse rate-capped starts named. The
 * CLI manages pools; admission lives in Host.poolAdmission
 * at drive time. Flag discipline matches automations. */
function poolFlag(args: string[], name: string): string | undefined {
  const count = args.filter((a) => a === name).length;
  if (count > 1) {
    throw new PoolRefusal(
      `pool refused: ${name} given ${count} times — give it once; nothing written`,
    );
  }
  const value = flag(args, name);
  if (count === 1 && (value === undefined || value.startsWith("--"))) {
    throw new PoolRefusal(`pool refused: ${name} needs a value — nothing written`);
  }
  return value;
}

function printPool(pool: Pool): void {
  console.log(
    `${pool.enabled ? "enabled" : "disabled"} ${pool.name}: limit=${pool.limit}` +
      `${pool.rateLimit !== undefined ? ` rate=${pool.rateLimit}/${pool.rateWindowMs}ms` : ""}` +
      `${pool.workflowPath ? ` workflow=${pool.workflowPath}` : ""}` +
      ` starts=${pool.startCount}` +
      `${pool.lastStartedRunId ? ` last=${pool.lastStartedRunId}` : ""}` +
      `${pool.lastRefusal ? ` lastRefusal=${JSON.stringify(pool.lastRefusal.detail)}` : ""}`,
  );
}

async function cmdPool(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  try {
    if (sub === "list") {
      const host = await makeHost(rest);
      const pools = host.listPools();
      if (has(rest, "--json")) {
        console.log(JSON.stringify(pools, null, 2));
        return 0;
      }
      if (!pools.length) {
        console.log(`no pools in ${host.stateDir}`);
        return 0;
      }
      for (const pool of pools) printPool(pool);
      return 0;
    }
    if (sub === "add") {
      const name = rest[0];
      if (!name || name.startsWith("--")) {
        console.error(`pool refused: add needs a pool name — nothing written`);
        return 1;
      }
      const limitRaw = poolFlag(rest, "--limit");
      if (limitRaw === undefined) {
        console.error(`pool refused: add needs --limit N — nothing written`);
        return 1;
      }
      if (!/^\d+$/.test(limitRaw)) {
        console.error(`pool refused: --limit must be a positive integer (got ${JSON.stringify(limitRaw)}) — nothing written`);
        return 1;
      }
      const rateRaw = poolFlag(rest, "--rate");
      const perRaw = poolFlag(rest, "--per");
      if ((rateRaw === undefined) !== (perRaw === undefined)) {
        console.error(`pool refused: --rate and --per go together — nothing written`);
        return 1;
      }
      if (rateRaw !== undefined && !/^\d+$/.test(rateRaw)) {
        console.error(`pool refused: --rate must be a positive integer (got ${JSON.stringify(rateRaw)}) — nothing written`);
        return 1;
      }
      const host = await makeHost(rest);
      const pool = host.addPool({
        name,
        workflowPath: poolFlag(rest, "--workflow"),
        limit: Number(limitRaw),
        ...(rateRaw !== undefined
          ? { rateLimit: Number(rateRaw), rateWindowMs: parsePoolWindow(perRaw!) }
          : {}),
      });
      console.log(
        `pool ${JSON.stringify(pool.name)}: limit ${pool.limit}` +
          `${pool.rateLimit !== undefined ? `, rate ${pool.rateLimit} start(s) per ${pool.rateWindowMs}ms` : ""}` +
          `${pool.workflowPath ? `, bound to workflow ${pool.workflowPath} (its submits join automatically)` : ""}` +
          ` — excess runs queue FIFO named (state dir ${host.stateDir})`,
      );
      return 0;
    }
    if (sub === "remove" || sub === "enable" || sub === "disable") {
      const name = rest[0];
      if (!name || name.startsWith("--")) {
        console.error(`pool refused: ${sub} needs a pool name — nothing changed`);
        return 1;
      }
      const host = await makeHost(rest);
      const pool =
        sub === "remove" ? host.removePool(name) : host.setPoolEnabled(name, sub === "enable");
      console.log(
        sub === "remove"
          ? `pool ${JSON.stringify(pool.name)} removed (limit ${pool.limit}, starts=${pool.startCount})`
          : `pool ${JSON.stringify(pool.name)} ${sub === "enable" ? "enabled" : "disabled"} (limit ${pool.limit})`,
      );
      return 0;
    }
    console.error(
      `pool refused: unknown subcommand ${JSON.stringify(sub ?? "")} — use add|list|remove|enable|disable`,
    );
    return 1;
  } catch (e) {
    if (e instanceof PoolRefusal || e instanceof HostRefusalError) {
      console.error(`REFUSED: ${e.message}`);
      return 1;
    }
    throw e;
  }
}


/** Webhook event triggers (next-slices slice 2): external
 * deliveries validate + start exactly once. The CLI manages
 * endpoints and can deliver; the worker server's
 * POST /webhook/<name> is the HTTP delivery path — both call
 * Host.deliverWebhook. Flag discipline matches automations. */
function webhookFlag(args: string[], name: string): string | undefined {
  const count = args.filter((a) => a === name).length;
  if (count > 1) {
    throw new WebhookRefusal(
      `webhook refused: ${name} given ${count} times — give it once; nothing written`,
    );
  }
  const value = flag(args, name);
  if (count === 1 && (value === undefined || value.startsWith("--"))) {
    throw new WebhookRefusal(`webhook refused: ${name} needs a value — nothing written`);
  }
  return value;
}

function printWebhook(webhook: Webhook): void {
  console.log(
    `${webhook.enabled ? "enabled" : "disabled"} ${webhook.name}: run ${webhook.workflowPath}` +
      `${webhook.eventType ? ` event-type=${webhook.eventType}` : ""}` +
      `${webhook.require ? ` require=${Object.entries(webhook.require).map(([k, v]) => `${k}:${v}`).join(",")}` : ""}` +
      `${webhook.secretEnv ? ` secret-env=${webhook.secretEnv}` : ""}` +
      `${webhook.adapter ? ` adapter=${webhook.adapter}` : ""}${webhook.keep ? " keep" : ""}` +
      ` deliveries=${webhook.fireCount}` +
      `${webhook.lastTriggeredRunId ? ` last=${webhook.lastTriggeredRunId}` : ""}` +
      `${webhook.lastError ? ` lastError=${JSON.stringify(webhook.lastError)}` : ""}`,
  );
}

async function cmdWebhook(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  try {
    if (sub === "list") {
      const host = await makeHost(rest);
      const webhooks = host.listWebhooks();
      if (has(rest, "--json")) {
        console.log(JSON.stringify(webhooks, null, 2));
        return 0;
      }
      if (!webhooks.length) {
        console.log(`no webhooks in ${host.stateDir}`);
        return 0;
      }
      for (const webhook of webhooks) printWebhook(webhook);
      return 0;
    }
    if (sub === "add") {
      const name = rest[0];
      if (!name || name.startsWith("--")) {
        console.error(`webhook refused: add needs a webhook name — nothing written`);
        return 1;
      }
      const workflowPath = webhookFlag(rest, "--run");
      if (!workflowPath) {
        console.error(`webhook refused: add needs --run <workflow> — nothing written`);
        return 1;
      }
      const inputInline = webhookFlag(rest, "--input");
      const inputFile = webhookFlag(rest, "--input-file");
      if (inputInline && inputFile) {
        console.error(`webhook refused: --input and --input-file conflict: give exactly one input source — nothing written`);
        return 1;
      }
      let input: unknown;
      if (inputInline) {
        try {
          input = JSON.parse(inputInline);
        } catch (e) {
          console.error(`webhook refused: --input is not valid JSON: ${e instanceof Error ? e.message : String(e)} — nothing written`);
          return 1;
        }
      }
      if (inputFile) {
        try {
          input = JSON.parse(fs.readFileSync(inputFile, "utf8"));
        } catch (e) {
          console.error(`webhook refused: --input-file ${inputFile} is not readable JSON: ${e instanceof Error ? e.message : String(e)} — nothing written`);
          return 1;
        }
      }
      const requireRaw = webhookFlag(rest, "--require");
      const host = await makeHost(rest);
      const webhook = host.addWebhook({
        name,
        workflowPath,
        eventType: webhookFlag(rest, "--event-type"),
        require: requireRaw !== undefined ? parseWebhookRequire(requireRaw) : undefined,
        input,
        secretEnv: webhookFlag(rest, "--secret-env"),
        adapter: webhookFlag(rest, "--adapter"),
        owner: webhookFlag(rest, "--owner"),
        keep: has(rest, "--keep"),
      });
      console.log(
        `webhook ${JSON.stringify(webhook.name)}: run ${webhook.workflowPath}` +
          `${webhook.eventType ? ` on event type ${JSON.stringify(webhook.eventType)}` : ""}` +
          `${webhook.secretEnv ? `, signature required (secret from $${webhook.secretEnv})` : ""}` +
          ` — deliver with agentts webhook deliver ${webhook.name} '<payload-json>' or POST /webhook/${webhook.name} (state dir ${host.stateDir})`,
      );
      return 0;
    }
    if (sub === "deliver") {
      const name = rest[0];
      if (!name || name.startsWith("--")) {
        console.error(`webhook refused: deliver needs a webhook name — nothing started`);
        return 1;
      }
      const payloadFile = webhookFlag(rest, "--payload-file");
      const inline = rest[1] && !rest[1].startsWith("--") ? rest[1] : undefined;
      if ((inline === undefined) === (payloadFile === undefined)) {
        console.error(`webhook refused: deliver needs exactly one payload source ('<payload-json>' or --payload-file FILE) — nothing started`);
        return 1;
      }
      let raw: string;
      if (payloadFile) {
        try {
          raw = fs.readFileSync(payloadFile, "utf8");
        } catch (e) {
          console.error(`webhook refused: --payload-file ${payloadFile} is not readable: ${e instanceof Error ? e.message : String(e)} — nothing started`);
          return 1;
        }
      } else {
        raw = inline!;
      }
      const host = await makeHost(rest);
      const result = host.deliverWebhook(name, raw, {
        eventId: webhookFlag(rest, "--event-id"),
        signature: webhookFlag(rest, "--signature"),
      });
      console.log(
        result.duplicate
          ? `webhook ${JSON.stringify(name)}: event ${JSON.stringify(result.eventId)} already delivered as run ${result.runId} (status ${result.status}) — duplicate delivery, nothing started`
          : `webhook ${JSON.stringify(name)}: event ${JSON.stringify(result.eventId)} started ${result.runId} (status ${result.status})`,
      );
      return 0;
    }
    if (sub === "remove" || sub === "enable" || sub === "disable") {
      const name = rest[0];
      if (!name || name.startsWith("--")) {
        console.error(`webhook refused: ${sub} needs a webhook name — nothing changed`);
        return 1;
      }
      const host = await makeHost(rest);
      const webhook =
        sub === "remove"
          ? host.removeWebhook(name)
          : host.setWebhookEnabled(name, sub === "enable");
      console.log(
        sub === "remove"
          ? `webhook ${JSON.stringify(webhook.name)} removed (was run ${webhook.workflowPath}, deliveries=${webhook.fireCount})`
          : `webhook ${JSON.stringify(webhook.name)} ${sub === "enable" ? "enabled" : "disabled"} (run ${webhook.workflowPath})`,
      );
      return 0;
    }
    console.error(
      `webhook refused: unknown subcommand ${JSON.stringify(sub ?? "")} — use add|list|deliver|remove|enable|disable`,
    );
    return 1;
  } catch (e) {
    if (e instanceof WebhookRefusal || e instanceof HostRefusalError) {
      console.error(`REFUSED: ${e.message}`);
      return 1;
    }
    throw e;
  }
}


/** Deadline-forecast alerts (next-slices slice 3): ETA vs
 * deadline from profiler rates, alerted pre-miss. Flag
 * discipline matches the other slices. */
function deadlineFlag(args: string[], name: string): string | undefined {
  const count = args.filter((a) => a === name).length;
  if (count > 1) {
    throw new DeadlineRefusal(
      `deadline refused: ${name} given ${count} times — give it once; nothing written`,
    );
  }
  const value = flag(args, name);
  if (count === 1 && (value === undefined || value.startsWith("--"))) {
    throw new DeadlineRefusal(`deadline refused: ${name} needs a value — nothing written`);
  }
  return value;
}

function printForecast(f: Forecast): void {
  console.log(
    `${f.level} ${f.runId} (${f.status}): deadline ${f.deadline}, ` +
      `${f.eta ? `ETA ${f.eta}` : "ETA unknown"}` +
      `${f.slackMs !== null ? `, slack ${Math.round(f.slackMs / 1000)}s` : ""}` +
      ` — ${f.basis}` +
      `${f.alert ? ` [alerted ${f.alert.level} at ${f.alert.alertedAt}]` : ""}`,
  );
}

async function cmdDeadline(args: string[]): Promise<number> {
  const runId = args[0];
  if (!runId || runId.startsWith("--")) {
    console.error(`deadline refused: deadline needs a runId — nothing written`);
    return 1;
  }
  const rest = args.slice(1);
  try {
    const host = await makeHost(rest);
    if (has(rest, "--clear")) {
      host.setRunDeadline(runId, null);
      console.log(`deadline cleared for run ${runId}`);
      return 0;
    }
    const at = deadlineFlag(rest, "--deadline");
    const inRaw = deadlineFlag(rest, "--deadline-in");
    const warnRaw = deadlineFlag(rest, "--warn-before");
    if (at === undefined && inRaw === undefined && warnRaw === undefined) {
      const f = host.forecastRun(runId);
      printForecast(f);
      return 0;
    }
    const deadline = validateRunDeadline({
      at,
      inMs: inRaw !== undefined ? parseDeadlineDuration("--deadline-in", inRaw) : undefined,
      warnBeforeMs: warnRaw !== undefined
        ? parseDeadlineDuration("--warn-before", warnRaw)
        : undefined,
    });
    host.setRunDeadline(runId, deadline);
    console.log(
      `deadline set for run ${runId}: ${deadline.at} (warn ${deadline.warnBeforeMs}ms before)`,
    );
    printForecast(host.forecastRun(runId));
    return 0;
  } catch (e) {
    if (e instanceof DeadlineRefusal || e instanceof HostRefusalError) {
      console.error(`REFUSED: ${e.message}`);
      return 1;
    }
    throw e;
  }
}

async function cmdForecast(args: string[]): Promise<number> {
  try {
    const host = await makeHost(args);
    if (args[0] === "check") {
      const outcomes = host.checkDeadlines();
      if (has(args, "--json")) {
        console.log(JSON.stringify(outcomes, null, 2));
      } else if (!outcomes.length) {
        console.log(`no live deadline-carrying runs in ${host.stateDir}`);
      } else {
        for (const o of outcomes) {
          printForecast(o.forecast);
          if (o.alerted) {
            console.log(`  ALERT ${o.forecast.level}: run ${o.forecast.runId} — agent notified (deadline-forecast event)`);
          }
        }
      }
      const atRisk = outcomes.some(
        (o) => o.forecast.level === "at-risk" || o.forecast.level === "forecast-miss" ||
          o.forecast.level === "overdue",
      );
      return atRisk ? 2 : 0;
    }
    const runId = args[0] && !args[0].startsWith("--") ? args[0] : undefined;
    const forecasts = runId ? [host.forecastRun(runId)] : host.listForecasts();
    if (has(args, "--json")) {
      console.log(JSON.stringify(runId ? forecasts[0] : forecasts, null, 2));
      return 0;
    }
    if (!forecasts.length) {
      console.log(`no deadline-carrying runs in ${host.stateDir}`);
      return 0;
    }
    for (const f of forecasts) printForecast(f);
    return 0;
  } catch (e) {
    if (e instanceof DeadlineRefusal || e instanceof HostRefusalError) {
      console.error(`REFUSED: ${e.message}`);
      return 1;
    }
    throw e;
  }
}

/** Event-bus automations (backlog slice 11): persisted rules
 * that start a workflow when a run lifecycle event fires — the
 * done event starts the next agent action, no polling. The CLI
 * only manages rules; firing happens inside Host.notifyEvent in
 * whichever process emits the event. Flag discipline matches
 * the other slices: duplicated flags and missing values that
 * would swallow the next flag are refused named, nothing
 * written. */
function automationFlag(args: string[], name: string): string | undefined {
  const count = args.filter((a) => a === name).length;
  if (count > 1) {
    throw new AutomationRefusal(
      `automation refused: ${name} given ${count} times — give it once; nothing written`,
    );
  }
  const value = flag(args, name);
  if (count === 1 && (value === undefined || value.startsWith("--"))) {
    throw new AutomationRefusal(
      `automation refused: ${name} needs a value — nothing written`,
    );
  }
  return value;
}

function printAutomationRule(rule: AutomationRule): void {
  const match = [
    rule.matchRunId ? `run=${rule.matchRunId}` : null,
    rule.matchWorkflow ? `workflow=${rule.matchWorkflow}` : null,
  ].filter(Boolean).join(" ");
  console.log(
    `${rule.enabled ? "enabled" : "disabled"} ${rule.name}: on ${rule.on}${match ? ` (${match})` : ""} run ${rule.workflowPath}` +
      `${rule.adapter ? ` adapter=${rule.adapter}` : ""}${rule.keep ? " keep" : ""}` +
      ` fires=${rule.fireCount}${rule.lastTriggeredRunId ? ` last=${rule.lastTriggeredRunId}` : ""}` +
      `${rule.lastError ? ` lastError=${JSON.stringify(rule.lastError)}` : ""}`,
  );
}

async function cmdAutomation(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  try {
    if (sub === "list") {
      const host = await makeHost(rest);
      const rules = host.listAutomations();
      if (has(rest, "--json")) {
        console.log(JSON.stringify(rules, null, 2));
        return 0;
      }
      if (!rules.length) {
        console.log(`no automation rules in ${host.stateDir}`);
        return 0;
      }
      for (const rule of rules) printAutomationRule(rule);
      return 0;
    }
    if (sub === "add") {
      const name = rest[0];
      if (!name || name.startsWith("--")) {
        console.error(`automation refused: add needs a rule name — nothing written`);
        return 1;
      }
      const on = automationFlag(rest, "--on");
      const workflowPath = automationFlag(rest, "--run");
      if (!on || !workflowPath) {
        console.error(
          `automation refused: add needs --on <event> and --run <workflow> — nothing written`,
        );
        return 1;
      }
      const inputInline = automationFlag(rest, "--input");
      const inputFile = automationFlag(rest, "--input-file");
      if (inputInline && inputFile) {
        console.error(`automation refused: --input and --input-file conflict: give exactly one input source — nothing written`);
        return 1;
      }
      let input: unknown;
      if (inputInline) {
        try {
          input = JSON.parse(inputInline);
        } catch (e) {
          console.error(`automation refused: --input is not valid JSON: ${e instanceof Error ? e.message : String(e)} — nothing written`);
          return 1;
        }
      }
      if (inputFile) {
        try {
          input = JSON.parse(fs.readFileSync(inputFile, "utf8"));
        } catch (e) {
          console.error(`automation refused: --input-file ${inputFile} is not readable JSON: ${e instanceof Error ? e.message : String(e)} — nothing written`);
          return 1;
        }
      }
      const host = await makeHost(rest);
      const rule = host.addAutomation({
        name,
        on,
        workflowPath,
        matchRunId: automationFlag(rest, "--match-run-id"),
        matchWorkflow: automationFlag(rest, "--match-workflow"),
        input,
        adapter: automationFlag(rest, "--adapter"),
        keep: has(rest, "--keep"),
      });
      console.log(
        `automation ${JSON.stringify(rule.name)}: on ${rule.on} run ${rule.workflowPath} — the event starts it, no polling (state dir ${host.stateDir})`,
      );
      return 0;
    }
    if (sub === "remove" || sub === "enable" || sub === "disable") {
      const name = rest[0];
      if (!name || name.startsWith("--")) {
        console.error(`automation refused: ${sub} needs a rule name — nothing changed`);
        return 1;
      }
      const host = await makeHost(rest);
      const rule =
        sub === "remove"
          ? host.removeAutomation(name)
          : host.setAutomationEnabled(name, sub === "enable");
      console.log(
        sub === "remove"
          ? `automation ${JSON.stringify(rule.name)} removed (was on ${rule.on} run ${rule.workflowPath}, fires=${rule.fireCount})`
          : `automation ${JSON.stringify(rule.name)} ${sub === "enable" ? "enabled" : "disabled"} (on ${rule.on} run ${rule.workflowPath})`,
      );
      return 0;
    }
    console.error(
      `automation refused: unknown subcommand ${JSON.stringify(sub ?? "")} — use add|list|remove|enable|disable`,
    );
    return 1;
  } catch (e) {
    if (e instanceof AutomationRefusal || e instanceof HostRefusalError) {
      console.error(`REFUSED: ${e.message}`);
      return 1;
    }
    throw e;
  }
}

/** Asset-triggered runs + backfill (backlog slice 12): a data
 * file's content change starts a workflow exactly once, and
 * missed partition intervals backfill named. Flag discipline
 * matches automations: duplicated flags and missing values
 * that would swallow the next flag are refused named, nothing
 * written. */
function assetFlag(args: string[], name: string): string | undefined {
  const count = args.filter((a) => a === name).length;
  if (count > 1) {
    throw new AssetRefusal(
      `asset refused: ${name} given ${count} times — give it once; nothing written`,
    );
  }
  const value = flag(args, name);
  if (count === 1 && (value === undefined || value.startsWith("--"))) {
    throw new AssetRefusal(
      `asset refused: ${name} needs a value — nothing written`,
    );
  }
  return value;
}

function printAsset(asset: Asset): void {
  console.log(
    `${asset.enabled ? "enabled" : "disabled"} ${asset.name}: watch ${asset.watchPath} run ${asset.workflowPath}` +
      `${asset.intervalMs !== undefined ? ` every=${asset.intervalMs}ms coveredThrough=${asset.coveredThrough}` : ""}` +
      `${asset.adapter ? ` adapter=${asset.adapter}` : ""}${asset.owner ? ` owner=${asset.owner}` : ""}${asset.keep ? " keep" : ""}` +
      ` hash=${asset.lastHash.slice(0, 12)} changes=${asset.changeCount} fires=${asset.fireCount}` +
      `${asset.lastTriggeredRunId ? ` last=${asset.lastTriggeredRunId}` : ""}` +
      `${asset.lastError ? ` lastError=${JSON.stringify(asset.lastError)}` : ""}`,
  );
}

function printAssetOutcomes(outcomes: AssetOutcome[], json: boolean): number {
  if (json) {
    console.log(JSON.stringify(outcomes, null, 2));
  } else {
    for (const o of outcomes) {
      console.log(`asset ${JSON.stringify(o.asset)}: ${o.detail}`);
    }
    if (!outcomes.length) console.log(`no assets to check`);
  }
  return outcomes.some((o) => o.kind === "failed") ? 1 : 0;
}

async function cmdAsset(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  try {
    if (sub === "list") {
      const host = await makeHost(rest);
      const assets = host.listAssets();
      if (has(rest, "--json")) {
        console.log(JSON.stringify(assets, null, 2));
        return 0;
      }
      if (!assets.length) {
        console.log(`no assets in ${host.stateDir}`);
        return 0;
      }
      for (const asset of assets) printAsset(asset);
      return 0;
    }
    if (sub === "add") {
      const name = rest[0];
      if (!name || name.startsWith("--")) {
        console.error(`asset refused: add needs an asset name — nothing written`);
        return 1;
      }
      const watchPath = assetFlag(rest, "--watch");
      const workflowPath = assetFlag(rest, "--run");
      if (!watchPath || !workflowPath) {
        console.error(
          `asset refused: add needs --watch <data-file> and --run <workflow> — nothing written`,
        );
        return 1;
      }
      const inputInline = assetFlag(rest, "--input");
      const inputFile = assetFlag(rest, "--input-file");
      if (inputInline && inputFile) {
        console.error(`asset refused: --input and --input-file conflict: give exactly one input source — nothing written`);
        return 1;
      }
      let input: unknown;
      if (inputInline) {
        try {
          input = JSON.parse(inputInline);
        } catch (e) {
          console.error(`asset refused: --input is not valid JSON: ${e instanceof Error ? e.message : String(e)} — nothing written`);
          return 1;
        }
      }
      if (inputFile) {
        try {
          input = JSON.parse(fs.readFileSync(inputFile, "utf8"));
        } catch (e) {
          console.error(`asset refused: --input-file ${inputFile} is not readable JSON: ${e instanceof Error ? e.message : String(e)} — nothing written`);
          return 1;
        }
      }
      const host = await makeHost(rest);
      const asset = host.addAsset({
        name,
        watchPath,
        workflowPath,
        input,
        adapter: assetFlag(rest, "--adapter"),
        owner: assetFlag(rest, "--owner"),
        keep: has(rest, "--keep"),
        every: assetFlag(rest, "--every"),
      });
      console.log(
        `asset ${JSON.stringify(asset.name)}: watch ${asset.watchPath} run ${asset.workflowPath}` +
          `${asset.intervalMs !== undefined ? ` every ${asset.intervalMs}ms (covered through ${asset.coveredThrough})` : ""}` +
          ` — baseline sha256 ${asset.lastHash.slice(0, 12)} recorded, a data change starts it exactly once (state dir ${host.stateDir})`,
      );
      return 0;
    }
    if (sub === "check") {
      const name = rest[0] && !rest[0].startsWith("--") ? rest[0] : undefined;
      const host = await makeHost(rest);
      return printAssetOutcomes(host.checkAssets(name), has(rest, "--json"));
    }
    if (sub === "backfill") {
      const name = rest[0];
      if (!name || name.startsWith("--")) {
        console.error(`asset refused: backfill needs an asset name — nothing backfilled`);
        return 1;
      }
      const from = assetFlag(rest, "--from");
      const to = assetFlag(rest, "--to");
      if (!from || !to) {
        console.error(
          `asset refused: backfill needs --from <ISO> and --to <ISO> — nothing backfilled`,
        );
        return 1;
      }
      const host = await makeHost(rest);
      return printAssetOutcomes(host.backfillAsset(name, from, to), has(rest, "--json"));
    }
    if (sub === "remove" || sub === "enable" || sub === "disable") {
      const name = rest[0];
      if (!name || name.startsWith("--")) {
        console.error(`asset refused: ${sub} needs an asset name — nothing changed`);
        return 1;
      }
      const host = await makeHost(rest);
      const asset =
        sub === "remove"
          ? host.removeAsset(name)
          : host.setAssetEnabled(name, sub === "enable");
      console.log(
        sub === "remove"
          ? `asset ${JSON.stringify(asset.name)} removed (was watch ${asset.watchPath} run ${asset.workflowPath}, fires=${asset.fireCount})`
          : `asset ${JSON.stringify(asset.name)} ${sub === "enable" ? "enabled" : "disabled"} (watch ${asset.watchPath} run ${asset.workflowPath})`,
      );
      return 0;
    }
    console.error(
      `asset refused: unknown subcommand ${JSON.stringify(sub ?? "")} — use add|list|check|backfill|remove|enable|disable`,
    );
    return 1;
  } catch (e) {
    if (e instanceof AssetRefusal || e instanceof HostRefusalError) {
      console.error(`REFUSED: ${e.message}`);
      return 1;
    }
    throw e;
  }
}

/** Durable timers + schedules (backlog slice 14): a persisted
 * deadline starts a workflow exactly once when a check finds
 * it due — cross-shift, after kills/downtime, no daemon.
 * Flag discipline matches assets: duplicated flags and
 * missing values that would swallow the next flag are
 * refused named, nothing written. */
function scheduleFlag(args: string[], name: string): string | undefined {
  const count = args.filter((a) => a === name).length;
  if (count > 1) {
    throw new ScheduleRefusal(
      `schedule refused: ${name} given ${count} times — give it once; nothing written`,
    );
  }
  const value = flag(args, name);
  if (count === 1 && (value === undefined || value.startsWith("--"))) {
    throw new ScheduleRefusal(
      `schedule refused: ${name} needs a value — nothing written`,
    );
  }
  return value;
}

function printSchedule(schedule: Schedule): void {
  console.log(
    `${schedule.enabled ? "enabled" : "disabled"} ${schedule.name}: ${schedule.kind}` +
      `${schedule.everyMs !== undefined ? ` every=${schedule.everyMs}ms` : ""} run ${schedule.workflowPath}` +
      ` next=${schedule.nextFireAt}` +
      `${schedule.adapter ? ` adapter=${schedule.adapter}` : ""}${schedule.owner ? ` owner=${schedule.owner}` : ""}${schedule.keep ? " keep" : ""}` +
      ` fires=${schedule.fireCount}` +
      `${schedule.lastTriggeredRunId ? ` last=${schedule.lastTriggeredRunId}` : ""}` +
      `${schedule.completedAt ? ` completed=${schedule.completedAt}` : ""}` +
      `${schedule.lastError ? ` lastError=${JSON.stringify(schedule.lastError)}` : ""}`,
  );
}

function printScheduleOutcomes(outcomes: ScheduleOutcome[], json: boolean): number {
  if (json) {
    console.log(JSON.stringify(outcomes, null, 2));
  } else {
    for (const o of outcomes) {
      console.log(`schedule ${JSON.stringify(o.schedule)}: ${o.detail}`);
    }
    if (!outcomes.length) console.log(`no schedules to check`);
  }
  return outcomes.some((o) => o.kind === "failed") ? 1 : 0;
}

async function cmdSchedule(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  try {
    if (sub === "list") {
      const host = await makeHost(rest);
      const schedules = host.listSchedules();
      if (has(rest, "--json")) {
        console.log(JSON.stringify(schedules, null, 2));
        return 0;
      }
      if (!schedules.length) {
        console.log(`no schedules in ${host.stateDir}`);
        return 0;
      }
      for (const schedule of schedules) printSchedule(schedule);
      return 0;
    }
    if (sub === "add") {
      const name = rest[0];
      if (!name || name.startsWith("--")) {
        console.error(`schedule refused: add needs a schedule name — nothing written`);
        return 1;
      }
      const workflowPath = scheduleFlag(rest, "--run");
      if (!workflowPath) {
        console.error(
          `schedule refused: add needs --run <workflow> and exactly one timing (--at <ISO> | --in <duration> | --every <duration>) — nothing written`,
        );
        return 1;
      }
      const inputInline = scheduleFlag(rest, "--input");
      const inputFile = scheduleFlag(rest, "--input-file");
      if (inputInline && inputFile) {
        console.error(`schedule refused: --input and --input-file conflict: give exactly one input source — nothing written`);
        return 1;
      }
      let input: unknown;
      if (inputInline) {
        try {
          input = JSON.parse(inputInline);
        } catch (e) {
          console.error(`schedule refused: --input is not valid JSON: ${e instanceof Error ? e.message : String(e)} — nothing written`);
          return 1;
        }
      }
      if (inputFile) {
        try {
          input = JSON.parse(fs.readFileSync(inputFile, "utf8"));
        } catch (e) {
          console.error(`schedule refused: --input-file ${inputFile} is not readable JSON: ${e instanceof Error ? e.message : String(e)} — nothing written`);
          return 1;
        }
      }
      const host = await makeHost(rest);
      const schedule = host.addSchedule({
        name,
        workflowPath,
        input,
        adapter: scheduleFlag(rest, "--adapter"),
        owner: scheduleFlag(rest, "--owner"),
        keep: has(rest, "--keep"),
        at: scheduleFlag(rest, "--at"),
        in: scheduleFlag(rest, "--in"),
        every: scheduleFlag(rest, "--every"),
      });
      console.log(
        `schedule ${JSON.stringify(schedule.name)}: ${schedule.kind}` +
          `${schedule.everyMs !== undefined ? ` every ${schedule.everyMs}ms` : ""} run ${schedule.workflowPath}` +
          ` — next firing ${schedule.nextFireAt}, durable in ${host.stateDir} (fires exactly once on the first check at/after it, however long this process is gone)`,
      );
      return 0;
    }
    if (sub === "check") {
      const name = rest[0] && !rest[0].startsWith("--") ? rest[0] : undefined;
      const host = await makeHost(rest);
      return printScheduleOutcomes(host.checkSchedules(name), has(rest, "--json"));
    }
    if (sub === "remove" || sub === "enable" || sub === "disable") {
      const name = rest[0];
      if (!name || name.startsWith("--")) {
        console.error(`schedule refused: ${sub} needs a schedule name — nothing changed`);
        return 1;
      }
      const host = await makeHost(rest);
      const schedule =
        sub === "remove"
          ? host.removeSchedule(name)
          : host.setScheduleEnabled(name, sub === "enable");
      console.log(
        sub === "remove"
          ? `schedule ${JSON.stringify(schedule.name)} removed (was ${schedule.kind} run ${schedule.workflowPath}, fires=${schedule.fireCount})`
          : `schedule ${JSON.stringify(schedule.name)} ${sub === "enable" ? "enabled" : "disabled"} (${schedule.kind} run ${schedule.workflowPath}, next ${schedule.nextFireAt})`,
      );
      return 0;
    }
    console.error(
      `schedule refused: unknown subcommand ${JSON.stringify(sub ?? "")} — use add|list|check|remove|enable|disable`,
    );
    return 1;
  } catch (e) {
    if (e instanceof ScheduleRefusal || e instanceof HostRefusalError) {
      console.error(`REFUSED: ${e.message}`);
      return 1;
    }
    throw e;
  }
}

async function main(): Promise<number> {
  const [cmd, ...args] = process.argv.slice(2);
  try {
    // Slice 6: --durability names a submit-time tradeoff; on
    // any other verb it is refused named rather than silently
    // ignored (a mode the operator believed they set on a
    // fork/replay/status must never vanish). Forks, replays,
    // children, and successors inherit the source mode.
    if (cmd !== "run" && args.includes("--durability")) {
      console.error(
        `durability refused: --durability is a submit flag (agentts run <workflow> --durability sync|async) — it does not apply to "${cmd ?? ""}"; forks/replays/children/continue-as-new successors inherit the source run's mode; nothing done`,
      );
      return 1;
    }
    // Slice 7: --ref / --registry-dir name a published
    // workflow / shared registry at submit or publish; on
    // any other verb they refuse named rather than being
    // silently ignored (a ref the operator believed they
    // pinned must never vanish). A run's recorded registry
    // travels on its queue entry, so queue run needs no flag.
    if (cmd !== "run" && cmd !== "workflow" && (args.includes("--ref") || args.includes("--registry-dir"))) {
      console.error(
        `workflow ref refused: --ref/--registry-dir apply to "agentts run --ref <name@version>" and "agentts workflow publish|list|show" — they do not apply to "${cmd ?? ""}"; nothing done`,
      );
      return 1;
    }
    switch (cmd) {
      case "run":
        return await cmdRun(args);
      case "workflow":
        return await cmdWorkflow(args);
      case "result":
        return await cmdResult(args);
      case "check":
        return await cmdCheck(args);
      case "deliver-gate":
        return await cmdDeliverGate(args);
      case "signal":
        return await cmdSignal(args);
      case "query":
        return await cmdQuery(args);
      case "search":
        return await cmdSearch(args);
      case "subscribe":
        return await cmdSubscribe(args);
      case "artifact":
        return await cmdArtifact(args);
      case "store":
        return await cmdStore(args);
      case "env":
        return await cmdEnv(args);
      case "namespace":
        return await cmdNamespace(args);
      case "tool":
        return await cmdTool(args);
      case "pin":
        return await cmdPin(args);
      case "context":
        return await cmdContext(args);
      case "provider":
        return await cmdProvider(args);
      case "retriever":
        return await cmdRetriever(args);
      case "memory":
        return await cmdMemory(args);
      case "budget-alert":
        return await cmdBudgetAlert(args);
      case "checkpoint":
        return await cmdCheckpoint(args);
      case "role":
        return await cmdRole(args);
      case "observe":
        return await cmdObserve(args);
      case "retry":
        return await cmdRetry(args);
      case "circuit":
        return await cmdCircuit(args);
      case "fallback":
        return await cmdFallback(args);
      case "consensus":
        return await cmdConsensus(args);
      case "reflection":
        return await cmdReflection(args);
      case "file-watch":
        return await cmdFileWatch(args);
      case "dependency-wait":
        return await cmdDependencyWait(args);
      case "lineage":
        return await cmdLineage(args);
      case "lease":
        return await cmdLease(args);
      case "barrier":
        return await cmdBarrier(args);
      case "priority-queue":
        return await cmdPriorityQueue(args);
      case "sampling":
        return await cmdSampling(args);
      case "diff":
        return await cmdDiff(args);
      case "assertion":
        return await cmdAssertion(args);
      case "routing":
        return await cmdRouting(args);
      case "deduplication":
        return await cmdDeduplication(args);
      case "batching":
        return await cmdBatching(args);
      case "aggregation":
        return await cmdAggregation(args);
      case "ranking":
        return await cmdRanking(args);
      case "join":
        return await cmdJoin(args);
      case "window-counter":
        return await cmdWindowCounter(args);
      case "semaphore":
        return await cmdSemaphore(args);
      case "cache":
        return await cmdCache(args);
      case "pagination":
        return await cmdPagination(args);
      case "debounce":
        return await cmdDebounce(args);
      case "fencing":
        return await cmdFencing(args);
      case "outbox":
        return await cmdOutbox(args);
      case "feature-flag":
        return await cmdFeatureFlag(args);
      case "schema-migration":
        return await cmdSchemaMigration(args);
      case "quota":
        return await cmdQuota(args);
      case "snapshot-diff":
        return await cmdSnapshotDiff(args);
      case "vector-clock":
        return await cmdVectorClock(args);
      case "leader-election":
        return await cmdLeaderElection(args);
      case "merkle-proof":
        return await cmdMerkleProof(args);
      case "blackboard":
        return await cmdBlackboard(args);
      case "drift-detection":
        return await cmdDriftDetection(args);
      case "bloom-filter":
        return await cmdBloomFilter(args);
      case "hyperloglog":
        return await cmdHyperLogLog(args);
      case "escrow":
        return await cmdEscrow(args);
      case "auction":
        return await cmdAuction(args);
      case "invite":
        return await cmdInvite(args);
      case "streak":
        return await cmdStreak(args);
      case "calibration":
        return await cmdCalibration(args);
      case "count-min-sketch":
        return await cmdCountMinSketch(args);
      case "reservoir":
        return await cmdReservoir(args);
      case "gossip":
        return await cmdGossip(args);
      case "anti-entropy":
        return await cmdAntiEntropy(args);
      case "two-phase-commit":
        return await cmdTwoPhaseCommit(args);
      case "log-replication":
        return await cmdLogReplication(args);
      case "crdt-counter":
        return await cmdCrdtCounter(args);
      case "bulkhead":
        return await cmdBulkhead(args);
      case "token-bucket":
        return await cmdTokenBucket(args);
      case "consistent-hash":
        return await cmdConsistentHash(args);
      case "quorum-read":
        return await cmdQuorumRead(args);
      case "shard-map":
        return await cmdShardMap(args);
      case "minhash":
        return await cmdMinHash(args);
      case "t-digest":
        return await cmdTDigest(args);
      case "ucb-bandit":
        return await cmdUcbBandit(args);
      case "beam-search":
        return await cmdBeamSearch(args);
      case "union-find":
        return await cmdUnionFind(args);
      case "inverted-index":
        return await cmdInvertedIndex(args);
      case "watermark":
        return await cmdWatermark(args);
      case "mvcc":
        return await cmdMvcc(args);
      case "or-set":
        return await cmdOrSet(args);
      case "capability-attenuation":
        return await cmdCapabilityAttenuation(args);
      case "hash-chain-audit":
        return await cmdHashChainAudit(args);
      case "policy-decision":
        return await cmdPolicyDecision(args);
      case "edf-scheduler":
        return await cmdEdfScheduler(args);
      case "weighted-fair-queue":
        return await cmdWeightedFairQueue(args);
      case "a-star-planner":
        return await cmdAStarPlanner(args);
      case "topological-plan":
        return await cmdTopologicalPlan(args);
      case "knapsack":
        return await cmdKnapsack(args);
      case "stable-matching":
        return await cmdStableMatching(args);
      case "aho-corasick":
        return await cmdAhoCorasick(args);
      case "trie":
        return await cmdTrie(args);
      case "viterbi":
        return await cmdViterbi(args);
      case "pagerank":
        return await cmdPageRank(args);
      case "singleflight":
        return await cmdSingleflight(args);
      case "edit-distance":
        return await cmdEditDistance(args);
      case "interval-scheduling":
        return await cmdIntervalScheduling(args);
      case "huffman":
        return await cmdHuffman(args);
      case "kruskal":
        return await cmdKruskal(args);
      case "k-means":
        return await cmdKMeans(args);
      case "naive-bayes":
        return await cmdNaiveBayes(args);
      case "kalman-filter":
        return await cmdKalmanFilter(args);
      case "dijkstra":
        return await cmdDijkstra(args);
      case "fenwick-tree":
        return await cmdFenwickTree(args);
      case "kmp":
        return await cmdKmp(args);
      case "lcs":
        return await cmdLcs(args);
      case "convex-hull":
        return await cmdConvexHull(args);
      case "matrix-chain":
        return await cmdMatrixChain(args);
      case "bipartite-matching":
        return await cmdBipartiteMatching(args);
      case "bellman-ford":
        return await cmdBellmanFord(args);
      case "segment-tree":
        return await cmdSegmentTree(args);
      case "rabin-karp":
        return await cmdRabinKarp(args);
      case "suffix-array":
        return await cmdSuffixArray(args);
      case "tarjan-scc":
        return await cmdTarjanScc(args);
      case "max-flow":
        return await cmdMaxFlow(args);
      case "assignment":
        return await cmdAssignment(args);
      case "floyd-warshall":
        return await cmdFloydWarshall(args);
      case "welford":
        return await cmdWelford(args);
      case "linear-regression":
        return await cmdLinearRegression(args);
      case "decision-tree":
        return await cmdDecisionTree(args);
      case "min-cost-flow":
        return await cmdMinCostFlow(args);
      case "longest-increasing-subsequence":
        return await cmdLongestIncreasingSubsequence(args);
      case "closest-pair":
        return await cmdClosestPair(args);
      case "traveling-salesman":
        return await cmdTravelingSalesman(args);
      case "k-nearest-neighbors":
        return await cmdKNearestNeighbors(args);
      case "dbscan":
        return await cmdDbscan(args);
      case "exponential-smoothing":
        return await cmdExponentialSmoothing(args);
      case "markov-chain":
        return await cmdMarkovChain(args);
      case "gradient-descent":
        return await cmdGradientDescent(args);
      case "graph-coloring":
        return await cmdGraphColoring(args);
      case "perceptron":
        return await cmdPerceptron(args);
      case "logistic-regression":
        return await cmdLogisticRegression(args);
      case "principal-component":
        return await cmdPrincipalComponent(args);
      case "dynamic-time-warping":
        return await cmdDynamicTimeWarping(args);
      case "monte-carlo":
        return await cmdMonteCarlo(args);
      case "simulated-annealing":
        return await cmdSimulatedAnnealing(args);
      case "prim-mst":
        return await cmdPrimMst(args);
      case "random-forest":
        return await cmdRandomForest(args);
      case "support-vector":
        return await cmdSupportVector(args);
      case "adaboost":
        return await cmdAdaboost(args);
      case "hidden-markov":
        return await cmdHiddenMarkov(args);
      case "q-learning":
        return await cmdQLearning(args);
      case "thompson-sampling":
        return await cmdThompsonSampling(args);
      case "fourier-transform":
        return await cmdFourierTransform(args);
      case "genetic-algorithm":
        return await cmdGeneticAlgorithm(args);
      case "alpha-beta-search":
        return await cmdAlphaBetaSearch(args);
      case "autocorrelation":
        return await cmdAutocorrelation(args);
      case "ridge-regression":
        return await cmdRidgeRegression(args);
      case "set-cover":
        return await cmdSetCover(args);
      case "articulation-points":
        return await cmdArticulationPoints(args);
      case "roc-auc":
        return await cmdRocAuc(args);
      case "cross-validation":
        return await cmdCrossValidation(args);
      case "confusion-matrix":
        return await cmdConfusionMatrix(args);
      case "boyer-moore-majority":
        return await cmdBoyerMooreMajority(args);
      case "max-subarray":
        return await cmdMaxSubarray(args);
      case "manacher-palindrome":
        return await cmdManacherPalindrome(args);
      case "range-minimum-query":
        return await cmdRangeMinimumQuery(args);
      case "linear-programming":
        return await cmdLinearProgramming(args);
      case "binary-heap":
        return await cmdBinaryHeap(args);
      case "skip-list":
        return await cmdSkipList(args);
      case "treap":
        return await cmdTreap(args);
      case "binary-lifting-lca":
        return await cmdBinaryLiftingLca(args);
      case "eulerian-path":
        return await cmdEulerianPath(args);
      case "bridges":
        return await cmdBridges(args);
      case "chinese-remainder":
        return await cmdChineseRemainder(args);
      case "miller-rabin":
        return await cmdMillerRabin(args);
      case "extended-euclid":
        return await cmdExtendedEuclid(args);
      case "modular-inverse":
        return await cmdModularInverse(args);
      case "sieve":
        return await cmdSieve(args);
      case "z-algorithm":
        return await cmdZAlgorithm(args);
      case "avl-tree":
        return await cmdAvlTree(args);
      case "cuckoo-hashing":
        return await cmdCuckooHashing(args);
      case "shamir-secret-sharing":
        return await cmdShamirSecretSharing(args);
      case "hamming-code":
        return await cmdHammingCode(args);
      case "crc32":
        return await cmdCrc32(args);
      case "burrows-wheeler":
        return await cmdBurrowsWheeler(args);
      case "alias-method":
        return await cmdAliasMethod(args);
      case "space-saving":
        return await cmdSpaceSaving(args);
      case "rendezvous-hashing":
        return await cmdRendezvousHashing(args);
      case "reed-solomon":
        return await cmdReedSolomon(args);
      case "arithmetic-coding":
        return await cmdArithmeticCoding(args);
      case "b-tree":
        return await cmdBTree(args);
      case "red-black-tree":
        return await cmdRedBlackTree(args);
      case "pairing-heap":
        return await cmdPairingHeap(args);
      case "suffix-automaton":
        return await cmdSuffixAutomaton(args);
      case "wavelet-tree":
        return await cmdWaveletTree(args);
      case "fibonacci-heap":
        return await cmdFibonacciHeap(args);
      case "splay-tree":
        return await cmdSplayTree(args);
      case "kd-tree":
        return await cmdKdTree(args);
      case "byte-pair-encoding":
        return await cmdBytePairEncoding(args);
      case "fm-index":
        return await cmdFmIndex(args);
      case "geohash":
        return await cmdGeohash(args);
      case "lamport-clock":
        return await cmdLamportClock(args);
      case "interval-tree":
        return await cmdIntervalTree(args);
      case "radix-tree":
        return await cmdRadixTree(args);
      case "cartesian-tree":
        return await cmdCartesianTree(args);
      case "binomial-heap":
        return await cmdBinomialHeap(args);
      case "quotient-filter":
        return await cmdQuotientFilter(args);
      case "rope":
        return await cmdRope(args);
      case "delta-encoding":
        return await cmdDeltaEncoding(args);
      case "run-length-encoding":
        return await cmdRunLengthEncoding(args);
      case "lzw-compression":
        return await cmdLzwCompression(args);
      case "b-plus-tree":
        return await cmdBPlusTree(args);
      case "ternary-search-tree":
        return await cmdTernarySearchTree(args);
      case "robin-hood-hashing":
        return await cmdRobinHoodHashing(args);
      case "linear-probing":
        return await cmdLinearProbing(args);
      case "persistent-array":
        return await cmdPersistentArray(args);
      case "counting-bloom-filter":
        return await cmdCountingBloomFilter(args);
      case "hilbert-curve":
        return await cmdHilbertCurve(args);
      case "quad-tree":
        return await cmdQuadTree(args);
      case "piece-table":
        return await cmdPieceTable(args);
      case "elias-fano-encoding":
        return await cmdEliasFanoEncoding(args);
      case "front-coding":
        return await cmdFrontCoding(args);
      case "jump-consistent-hash":
        return await cmdJumpConsistentHash(args);
      case "simhash":
        return await cmdSimhash(args);
      case "bm25":
        return await cmdBm25(args);
      case "misra-gries":
        return await cmdMisraGries(args);
      case "count-sketch":
        return await cmdCountSketch(args);
      case "multiplicative-weights":
        return await cmdMultiplicativeWeights(args);
      case "successive-halving":
        return await cmdSuccessiveHalving(args);
      case "gumbel-topk":
        return await cmdGumbelTopk(args);
      case "epsilon-greedy":
        return await cmdEpsilonGreedy(args);
      case "nucleus-sampling":
        return await cmdNucleusSampling(args);
      case "attention":
        return await cmdAttention(args);
      case "particle-filter":
        return await cmdParticleFilter(args);
      case "pid-controller":
        return await cmdPidController(args);
      case "xor-filter":
        return await cmdXorFilter(args);
      case "smith-waterman":
        return await cmdSmithWaterman(args);
      case "tf-idf":
        return await cmdTfIdf(args);
      case "cosine-similarity":
        return await cmdCosineSimilarity(args);
      case "gaussian-elimination":
        return await cmdGaussianElimination(args);
      case "needleman-wunsch":
        return await cmdNeedlemanWunsch(args);
      case "hierarchical-clustering":
        return await cmdHierarchicalClustering(args);
      case "apriori":
        return await cmdApriori(args);
      case "isolation-forest":
        return await cmdIsolationForest(args);
      case "power-iteration":
        return await cmdPowerIteration(args);
      case "conjugate-gradient":
        return await cmdConjugateGradient(args);
      case "cholesky-decomposition":
        return await cmdCholeskyDecomposition(args);
      case "karatsuba-multiplication":
        return await cmdKaratsubaMultiplication(args);
      case "strassen-multiplication":
        return await cmdStrassenMultiplication(args);
      case "gauss-seidel":
        return await cmdGaussSeidel(args);
      case "lasso-regression":
        return await cmdLassoRegression(args);
      case "qr-decomposition":
        return await cmdQrDecomposition(args);
      case "gradient-boosting":
        return await cmdGradientBoosting(args);
      case "adam-optimizer":
        return await cmdAdamOptimizer(args);
      case "mutual-information":
        return await cmdMutualInformation(args);
      case "pollard-rho":
        return await cmdPollardRho(args);
      case "delaunay-triangulation":
        return await cmdDelaunayTriangulation(args);
      case "baby-step-giant-step":
        return await cmdBabyStepGiantStep(args);
      case "dpll-sat-solver":
        return await cmdDpllSatSolver(args);
      case "newton-raphson":
        return await cmdNewtonRaphson(args);
      case "shapley-value":
        return await cmdShapleyValue(args);
      case "critical-path-method":
        return await cmdCriticalPathMethod(args);
      case "bin-packing":
        return await cmdBinPacking(args);
      case "conformal-prediction":
        return await cmdConformalPrediction(args);
      case "reciprocal-rank-fusion":
        return await cmdReciprocalRankFusion(args);
      case "isotonic-regression":
        return await cmdIsotonicRegression(args);
      case "nash-equilibrium":
        return await cmdNashEquilibrium(args);
      case "kaplan-meier":
        return await cmdKaplanMeier(args);
      case "cubic-spline":
        return await cmdCubicSpline(args);
      case "halton-sequence":
        return await cmdHaltonSequence(args);
      case "differential-evolution":
        return await cmdDifferentialEvolution(args);
      case "cusum-changepoint":
        return await cmdCusumChangepoint(args);
      case "cohens-kappa":
        return await cmdCohensKappa(args);
      case "benjamini-hochberg":
        return await cmdBenjaminiHochberg(args);
      case "betweenness-centrality":
        return await cmdBetweennessCentrality(args);
      case "gaussian-mixture":
        return await cmdGaussianMixture(args);
      case "kendall-tau":
        return await cmdKendallTau(args);
      case "local-outlier-factor":
        return await cmdLocalOutlierFactor(args);
      case "tabu-search":
        return await cmdTabuSearch(args);
      case "spearman-correlation":
        return await cmdSpearmanCorrelation(args);
      case "wilcoxon-signed-rank":
        return await cmdWilcoxonSignedRank(args);
      case "chi-squared-test":
        return await cmdChiSquaredTest(args);
      case "particle-swarm":
        return await cmdParticleSwarm(args);
      case "nelder-mead":
        return await cmdNelderMead(args);
      case "spectral-clustering":
        return await cmdSpectralClustering(args);
      case "mean-shift":
        return await cmdMeanShift(args);
      case "affinity-propagation":
        return await cmdAffinityPropagation(args);
      case "gaussian-process":
        return await cmdGaussianProcess(args);
      case "birch-clustering":
        return await cmdBirchClustering(args);
      case "hdbscan":
        return await cmdHdbscan(args);
      case "local-linear-embedding":
        return await cmdLocalLinearEmbedding(args);
      case "k-medoids":
        return await cmdKMedoids(args);
      case "fuzzy-c-means":
        return await cmdFuzzyCMeans(args);
      case "optics-clustering":
        return await cmdOpticsClustering(args);
      case "kernel-pca":
        return await cmdKernelPca(args);
      case "non-negative-matrix-factorization":
        return await cmdNonNegativeMatrixFactorization(args);
      case "latent-dirichlet-allocation":
        return await cmdLatentDirichletAllocation(args);
      case "isomap":
        return await cmdIsomap(args);
      case "diffusion-map":
        return await cmdDiffusionMap(args);
      case "truncated-svd":
        return await cmdTruncatedSvd(args);
      case "t-sne":
        return await cmdTSne(args);
      case "umap":
        return await cmdUmap(args);
      case "self-organizing-map":
        return await cmdSelfOrganizingMap(args);
      case "independent-component-analysis":
        return await cmdIndependentComponentAnalysis(args);
      case "linear-discriminant-analysis":
        return await cmdLinearDiscriminantAnalysis(args);
      case "elastic-net":
        return await cmdElasticNet(args);
      case "cox-proportional-hazards":
        return await cmdCoxProportionalHazards(args);
      case "metropolis-hastings":
        return await cmdMetropolisHastings(args);
      case "multidimensional-scaling":
        return await cmdMultidimensionalScaling(args);
      case "quantile-regression":
        return await cmdQuantileRegression(args);
      case "monte-carlo-tree-search":
        return await cmdMonteCarloTreeSearch(args);
      case "bayesian-optimization":
        return await cmdBayesianOptimization(args);
      case "kolmogorov-smirnov":
        return await cmdKolmogorovSmirnov(args);
      case "word2vec":
        return await cmdWord2vec(args);
      case "fisher-exact":
        return await cmdFisherExact(args);
      case "one-way-anova":
        return await cmdOneWayAnova(args);
      case "quadratic-discriminant-analysis":
        return await cmdQuadraticDiscriminantAnalysis(args);
      case "matrix-completion":
        return await cmdMatrixCompletion(args);
      case "label-propagation":
        return await cmdLabelPropagation(args);
      case "cma-es":
        return await cmdCmaEs(args);
      case "smote":
        return await cmdSmote(args);
      case "student-t-test":
        return await cmdStudentTTest(args);
      case "kruskal-wallis":
        return await cmdKruskalWallis(args);
      case "friedman-test":
        return await cmdFriedmanTest(args);
      case "feedback":
        return await cmdFeedback(args);
      case "fork":
        return await cmdFork(args);
      case "replay":
        return await cmdReplay(args);
      case "from-chat":
        return await cmdFromChat(args);
      case "automation":
        return await cmdAutomation(args);
      case "pool":
        return await cmdPool(args);
      case "webhook":
        return await cmdWebhook(args);
      case "deadline":
        return await cmdDeadline(args);
      case "forecast":
        return await cmdForecast(args);
      case "asset":
        return await cmdAsset(args);
      case "schedule":
        return await cmdSchedule(args);
      case "budget":
        return await cmdBudget(args);
      case "inbox":
        return await cmdInbox(args);
      case "state":
        return await cmdState(args);
      case "deliver-result":
        return await cmdDeliverResult(args);
      case "deliveries":
        return await cmdDeliveries(args);
      case "escalate":
        return await cmdEscalate(args);
      case "watchdog":
        return await cmdWatchdog(args);
      case "status":
        return await cmdStatus(args);
      case "timeline":
        return await cmdTimeline(args);
      case "runs":
        return await cmdRuns(args);
      case "cancel":
        return await cmdCancel(args);
      case "queue":
        return await cmdQueue(args);
      case "sync-task":
        return await cmdSyncTask(args);
      case "admit":
        return await cmdAdmit(args);
      case "cost-model":
        return await cmdCostModel(args);
      case "profile":
        return await cmdProfile(args);
      case "worker":
        return await cmdWorker(args);
      case "snapshot":
        return await cmdSnapshot(args);
      case "version":
        console.log(`agentts-host v0 (BRA-44), typescript ${compilerVersion()}`);
        return 0;
      default:
        usage();
        return 1;
    }
  } catch (e) {
    if (e instanceof HostRefusalError || e instanceof NamespaceRefusal || e instanceof PoolRefusal || e instanceof WebhookRefusal || e instanceof DeadlineRefusal || e instanceof StateEditRefusal) {
      console.error(`REFUSED: ${e.message}`);
      return 1;
    }
    console.error(`ERROR: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  } finally {
    // BRA-96: notifyEvent POSTs are fire-and-forget fetches — an
    // explicit process.exit() abandons them, so flush every
    // in-flight notification before the process exits. Without
    // this, a submit's run-submitted event is lost and the tick
    // agent never wakes to drive the run (BRA-110). All
    // process.exit(1) calls in this file happen before any Host
    // exists, so there is nothing to flush on those paths.
    // Slice 6: same graceful-exit duty for async journal
    // buffers — every Host this process built flushes before
    // exit, so a clean CLI exit loses no buffered record.
    for (const host of cliHosts) host.flushDurability();
    await flushNotifications();
  }
}

process.exit(await main());
