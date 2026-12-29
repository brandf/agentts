// suite-inventory — the single source for the test-suite inventory.
//
// suite-inventory.json (next to run.sh) holds slug / tier / estimate /
// label for every section. run.sh reads it for --list, tier selection,
// and the workflow driver; the run-tests workflow takes its section
// list from it (via the driver). The per-section COMMAND stays in
// run.sh's `section` definitions — this file owns the metadata, run.sh
// owns the commands, and `check` proves the two agree, so the list
// cannot drift between the two readers.
//
// Areas (BRA-155, the tier-1 re-tiering): every section also carries
// an `area` (the code area it covers) and `alwaysRun` (whether it runs
// in every change-selected tier-1). The tier-1 run for a change is the
// always-run set plus the area tests for the code areas the change
// touches; the full tier-1 (all 73 sections) still runs when the
// runner or the engine changes, or when no selection is given. The
// AREAS table below is the definition of the areas; `areasForFiles`
// maps changed files to areas. A file that maps to no area is
// reported (loud, on stderr) and contributes nothing — the run is
// the always-run set only. The `suite` area means "the runner or
// the engine changed" and selects the full tier-1. The `test-batching`
// area is excluded from change-selected runs (its single section
// exceeds the whole budget) and is named loudly when it would have
// been selected.
//
// Usage (plain bun, no node_modules needed):
//   bun scripts/suite-inventory.ts list [--tier N]
//     Print the 5-column table (slug, tier, est-seconds or —, label,
//     area) in the layout run.sh --list has always used.
//   bun scripts/suite-inventory.ts check
//     Validate the JSON (shape + unique slugs + areas) and that
//     run.sh's `section <slug> <tier>` call sites agree with it on
//     slug set and tier. Also validate the change-selected coverage:
//     every file a section reads (per section-reads.json) maps to an
//     area (docs excluded by design), and every FILE_AREA_EXACT key
//     exists on disk. Exit 0 on agreement, 1 with the mismatches
//     listed. Labels are NOT compared: the JSON carries the short
//     label for --list, while the section call carries the long label
//     for the section header — different strings by design.
//   bun scripts/suite-inventory.ts sections --tier N [--only a,b]
//     Print JSON [{slug, label}] for the tier (tier <= N), or exactly
//     the --only slugs (loud error on an unknown slug). The workflow
//     driver feeds this to the run-tests workflow as its input.
//   bun scripts/suite-inventory.ts sections --areas a,b
//     Print JSON [{slug, label}] for the tier-1 sections of the named
//     areas plus the always-run set, in inventory order, deduped.
//     An unknown area is a loud error (exit 1). The `suite` area
//     selects the full tier-1. An excluded area (test-batching) is
//     selected out and named loudly on stderr.
//   bun scripts/suite-inventory.ts sections --change-files f,g
//     Print JSON [{slug, label}] for the tier-1 sections selected by
//     the changed files (the always-run set plus the areas the files
//     map to), in inventory order, deduped. Files that map to no area
//     are named loudly on stderr and contribute nothing.
//   bun scripts/suite-inventory.ts areas --change-files f,g
//     Print JSON [{area, description}] for the areas the changed
//     files map to (for the merge workflow's report). Files that map
//     to no area are named loudly on stderr.

import * as fs from "node:fs";
import * as path from "node:path";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const REPO_ROOT = path.resolve(ROOT, "..", "..");
const INVENTORY = path.join(ROOT, "suite-inventory.json");
const READS_MAP = path.join(ROOT, "section-reads.json");
const RUNSH = path.join(ROOT, "run.sh");

interface Section {
  slug: string;
  tier: number;
  estSeconds: number | null;
  label: string;
  /** The code area this section covers (BRA-155). */
  area: string;
  /** Whether the section runs in every change-selected tier-1. */
  alwaysRun: boolean;
  /** The test file, when the section declares one. */
  file?: string;
}

/** The areas (BRA-155). `excluded` means the area is never selected
 * into a change-selected tier-1 — its sections still run in the full
 * tier-1, and the selection names the exclusion loudly. `suite` is
 * not a code area but the runner/engine itself: selecting it means
 * "run the full tier-1". */
export const AREAS: Record<string, { description: string; excluded?: boolean }> = {
  "core-plugin": { description: "the plugin/driver + host core" },
  "core-checker": { description: "the checker + bundle validation" },
  "core-gate": { description: "the gate / deliver / run-lifecycle path" },
  "core-adapter": { description: "adapters + notify" },
  "core-lint": { description: "verbatim-copy + layering lint" },
  "core-exec": { description: "exec / trap / callback path" },
  "core-snapshot": { description: "snapshot format + convert" },
  "core-trap": { description: "large trap-result delivery" },
  "core-spawn": { description: "spawn / input delivery" },
  "core-cli": { description: "CLI e2e for library workflows" },
  "core-direct": { description: "CLI / direct e2e for engine features" },
  "core-worker": { description: "bugfix worker + run-tests driver" },
  dispatch: { description: "the dispatch workflow" },
  scheduler: { description: "the dynamic scheduler" },
  workers: { description: "long-lived workers" },
  attribution: { description: "launch-attribution + owner-resolution" },
  triage: { description: "the triage workflow" },
  breakdown: { description: "the breakdown workflow" },
  deps: { description: "dependency mapping" },
  feed: { description: "the daily queue feed" },
  ledger: { description: "the run ledger" },
  gc: { description: "garbage collection" },
  merge: { description: "the merge workflow" },
  "land-queue": { description: "the land-queue workflow" },
  rebase: { description: "the rebase workflow" },
  push: { description: "the push workflow" },
  "lead-loop": { description: "the lead-loop workflow" },
  "daily-brief": { description: "the daily-brief workflow" },
  briefing: { description: "briefing content" },
  throughput: { description: "the throughput report" },
  bottleneck: { description: "bottleneck detection" },
  "verify-fix": { description: "the verify-fix workflow + audit" },
  "dual-report": { description: "dual-report verification" },
  "server-restart": { description: "server auto-restart" },
  "vm-recovery": { description: "VM-replacement recovery" },
  "alarm-check": { description: "the alarm-check watchdog" },
  "role-targeted-traps": { description: "the role-targeted traps mechanism" },
  "main-breakage": { description: "the main-breakage incident-response workflow" },
  "director-loop": { description: "the Director loop workflow" },
  "four-alarm-check": { description: "the Fleet Ops four-alarm check workflow" },
  "drive-watcher": { description: "the drive-watcher workflow (unrecorded deliveries + stale running drives)" },
  "test-batching": { description: "the test-batching workflow", excluded: true },
  suite: { description: "the suite runner itself (run.sh / inventory / bench / engine) — selects the full tier-1" },
};

/** Exact file -> area(s), by repo-relative path. A file may map to
 * several areas. The runner and the engine map to `suite` (a change
 * there selects the full tier-1). The `test-<slug>.ts` files are NOT
 * listed here — they are resolved from the inventory (the section's
 * `file` field, then the slug) below. Workflow implementation files
 * ARE listed here: the old `workflows/` prefix rule silently skipped
 * every file under workflows/ as docs, so a change to a workflow's
 * own implementation selected nothing — every workflow `.ts` file
 * carries an explicit entry (review-push change-selected fix). */
const FILE_AREA_EXACT: Record<string, string[]> = {
  "apps/agentts/run.sh": ["suite"],
  "apps/agentts/suite-inventory.json": ["suite"],
  "apps/agentts/scripts/suite-inventory.ts": ["suite"],
  "apps/agentts/scripts/alarm-check-watchdog.ts": ["alarm-check"],
  "apps/agentts/scripts/coordinator-trap.ts": ["role-targeted-traps"],
  "apps/agentts/package.json": ["suite"],
  "apps/agentts/tsconfig.json": ["suite"],
  "apps/agentts/bun.lock": ["suite"],
  "apps/agentts/src/adapter.ts": ["core-plugin"],
  "apps/agentts/src/automations.ts": ["core-plugin"],
  "apps/agentts/src/assets.ts": ["core-plugin"],
  "apps/agentts/src/schedules.ts": ["core-plugin"],
  "apps/agentts/src/progress.ts": ["core-plugin"],
  "apps/agentts/src/stream-runner.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-streaming.ts": ["core-plugin"],
  "apps/agentts/tests/fixtures/streaming-worker.ts": ["core-plugin"],
  "apps/agentts/src/artifacts.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-artifacts.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-artifacts-mismatch.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-saga.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-saga-parent.ts": ["core-plugin"],
  "apps/agentts/src/environments.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-environments.ts": ["core-plugin"],
  "apps/agentts/src/run-lifecycle.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-versioning.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-versioning-legacy.ts": ["core-plugin"],
  "apps/agentts/src/namespaces.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-namespaces.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-namespaces-child.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-namespace-auth.ts": ["core-plugin"],
  "apps/agentts/src/run-timeline.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-timeline.ts": ["core-plugin"],
  "apps/agentts/src/pools.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pools.ts": ["core-plugin"],
  "apps/agentts/src/webhooks.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-webhooks.ts": ["core-plugin"],
  "apps/agentts/src/deadlines.ts": ["core-plugin"],
  "apps/agentts/src/trap-timeouts.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-trap-timeouts.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-trap-timeouts-child.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-deadlines.ts": ["core-plugin"],
  "apps/agentts/src/run-state.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-state-edit.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-replay-state-edit-early.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-replay-state-edit-overwrite.ts": ["core-plugin"],
  "apps/agentts/src/memory-store.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-memory-store.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-visibility-query.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-visibility-other.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-durability.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-durability-child.ts": ["core-plugin"],
  "apps/agentts/src/workflow-refs.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-workflow-refs.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-workflow-refs-parent.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fanout.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fanout-child.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fanout-nonliteral.ts": ["core-plugin"],
  "apps/agentts/src/agent-traps.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-tool-call.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-handoff.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-handoff-child.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-handoff-nonliteral.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-eval-harness.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-version-pinning.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-structured-output.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-context-compaction.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sandbox-exec.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-model-call.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-guardrail.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-grounded-answer.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-approval-escalation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-trace-span.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-feedback.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-agent-plan.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-retrieval.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-memory-recall.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-budget-alert.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-checkpoint.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-delegation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-observation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-retry-policy.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-circuit-breaker.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fallback-chain.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-consensus-vote.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reflection.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-file-watch.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-dependency-wait.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-lineage.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-lease.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-barrier.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-priority-queue.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sampling.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-diff.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-assertion.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-routing.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-deduplication.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-batching.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-aggregation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-ranking.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-join.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-window-counter.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-semaphore.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cache.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pagination.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-debounce.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fencing.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-outbox.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-feature-flag.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-schema-migration.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-quota.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-snapshot-diff.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-vector-clock.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-leader-election.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-merkle-proof.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-blackboard.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-drift-detection.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bloom-filter.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hyperloglog.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-escrow.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-auction.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-invite.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-streak.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-calibration.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-count-min-sketch.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reservoir.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-gossip.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-anti-entropy.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-two-phase-commit.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-log-replication.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-crdt-counter.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bulkhead.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-token-bucket.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-consistent-hash.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-quorum-read.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-shard-map.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-minhash.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-t-digest.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-ucb-bandit.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-beam-search.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-union-find.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-inverted-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-watermark.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-mvcc.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-or-set.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-capability-attenuation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hash-chain-audit.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-policy-decision.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-edf-scheduler.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-weighted-fair-queue.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-a-star-planner.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-topological-plan.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-knapsack.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-stable-matching.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-aho-corasick.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-trie.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-viterbi.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pagerank.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-singleflight.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-edit-distance.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-interval-scheduling.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-huffman.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kruskal.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-k-means.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-naive-bayes.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kalman-filter.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-dijkstra.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fenwick-tree.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kmp.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-lcs.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-convex-hull.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-matrix-chain.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bipartite-matching.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bellman-ford.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-segment-tree.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-rabin-karp.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-suffix-array.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-tarjan-scc.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-max-flow.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-assignment.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-floyd-warshall.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-welford.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-linear-regression.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-decision-tree.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-min-cost-flow.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-longest-increasing-subsequence.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-closest-pair.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-traveling-salesman.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-k-nearest-neighbors.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-dbscan.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-exponential-smoothing.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-markov-chain.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-gradient-descent.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-graph-coloring.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-perceptron.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-logistic-regression.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-principal-component.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-dynamic-time-warping.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-monte-carlo.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-simulated-annealing.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-prim-mst.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-random-forest.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-support-vector.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-adaboost.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hidden-markov.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-q-learning.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-thompson-sampling.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fourier-transform.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-genetic-algorithm.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-alpha-beta-search.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-autocorrelation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-ridge-regression.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-set-cover.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-articulation-points.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-roc-auc.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cross-validation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-confusion-matrix.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-boyer-moore-majority.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-max-subarray.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-manacher-palindrome.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-range-minimum-query.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-linear-programming.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-binary-heap.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-skip-list.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-treap.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-binary-lifting-lca.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-eulerian-path.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bridges.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-chinese-remainder.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-miller-rabin.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-extended-euclid.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-modular-inverse.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sieve.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-z-algorithm.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-avl-tree.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cuckoo-hashing.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-shamir-secret-sharing.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hamming-code.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-crc32.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-burrows-wheeler.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-alias-method.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-space-saving.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-rendezvous-hashing.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reed-solomon.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-arithmetic-coding.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-b-tree.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-red-black-tree.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pairing-heap.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-suffix-automaton.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-wavelet-tree.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fibonacci-heap.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-splay-tree.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kd-tree.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-byte-pair-encoding.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fm-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-geohash.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-lamport-clock.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-interval-tree.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-radix-tree.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cartesian-tree.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-binomial-heap.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-quotient-filter.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-rope.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-delta-encoding.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-run-length-encoding.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-lzw-compression.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-b-plus-tree.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-ternary-search-tree.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-robin-hood-hashing.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-linear-probing.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-persistent-array.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-counting-bloom-filter.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hilbert-curve.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-quad-tree.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-piece-table.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-elias-fano-encoding.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-front-coding.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-jump-consistent-hash.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-simhash.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bm25.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-misra-gries.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-count-sketch.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-multiplicative-weights.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-successive-halving.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-gumbel-topk.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-epsilon-greedy.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-nucleus-sampling.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-attention.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-particle-filter.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pid-controller.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-xor-filter.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-smith-waterman.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-tf-idf.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cosine-similarity.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-gaussian-elimination.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-needleman-wunsch.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hierarchical-clustering.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-apriori.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-isolation-forest.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-power-iteration.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-conjugate-gradient.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cholesky-decomposition.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-karatsuba-multiplication.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-strassen-multiplication.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-gauss-seidel.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-lasso-regression.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-qr-decomposition.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-gradient-boosting.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-adam-optimizer.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-mutual-information.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pollard-rho.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-delaunay-triangulation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-baby-step-giant-step.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-dpll-sat-solver.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-newton-raphson.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-shapley-value.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-critical-path-method.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bin-packing.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-conformal-prediction.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reciprocal-rank-fusion.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-isotonic-regression.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-nash-equilibrium.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kaplan-meier.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cubic-spline.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-halton-sequence.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-differential-evolution.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cusum-changepoint.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cohens-kappa.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-benjamini-hochberg.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-betweenness-centrality.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-gaussian-mixture.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kendall-tau.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-local-outlier-factor.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-tabu-search.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-spearman-correlation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-wilcoxon-signed-rank.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-chi-squared-test.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-particle-swarm.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-nelder-mead.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-spectral-clustering.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-mean-shift.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-affinity-propagation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-gaussian-process.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-birch-clustering.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hdbscan.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-local-linear-embedding.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-k-medoids.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fuzzy-c-means.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-optics-clustering.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kernel-pca.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-non-negative-matrix-factorization.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-latent-dirichlet-allocation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-isomap.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-diffusion-map.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-truncated-svd.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-t-sne.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-umap.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-self-organizing-map.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-independent-component-analysis.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-linear-discriminant-analysis.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-elastic-net.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cox-proportional-hazards.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-metropolis-hastings.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-multidimensional-scaling.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-quantile-regression.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-monte-carlo-tree-search.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bayesian-optimization.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kolmogorov-smirnov.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-word2vec.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fisher-exact.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-one-way-anova.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-quadratic-discriminant-analysis.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-matrix-completion.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-label-propagation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cma-es.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-smote.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-student-t-test.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kruskal-wallis.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-friedman-test.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-mcnemar-test.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cochran-q.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sign-test.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-runs-test.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kernel-ridge.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-ransac.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-theil-sen.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-poisson-regression.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-probit.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-nelson-aalen.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-log-rank.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-mann-whitney.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-levene.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-durbin-watson.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-jarque-bera.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-ljung-box.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-breusch-pagan.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hodges-lehmann.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bartlett.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-ansari-bradley.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-box-pierce.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-chow-test.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-dickey-fuller.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cronbach-alpha.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cohens-d.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hedges-g.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-glass-delta.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-omega-squared.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-point-biserial.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cramers-v.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-phi-coefficient.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cliffs-delta.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-partial-eta-squared.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-rank-biserial.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-somers-d.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-goodman-kruskal-gamma.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-yule-q.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-epsilon-squared.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-adjusted-r-squared.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cohens-f.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fleiss-kappa.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-scotts-pi.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bland-altman.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-aicc.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-mallows-cp.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cooks-distance.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-variance-inflation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-press-statistic.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pseudo-r-squared.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-gini-coefficient.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-theils-u.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-studentized-residual.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-leverage-hat.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-holm-bonferroni.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-dffits.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hosmer-lemeshow.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-matthews-correlation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-intraclass-correlation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-goldfeld-quandt.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-youden-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-welch-t-test.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sidak-correction.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hochberg-stepup.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-diagnostic-odds-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-risk-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-number-needed-to-treat.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cohens-h.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-attributable-fraction.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-population-attributable-fraction.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-benjamini-yekutieli.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cohens-w.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-spearman-brown.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bowker-symmetry.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-wald-test.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-score-test.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-moods-median.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cochran-armitage.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-jonckheere-terpstra.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-grubbs-test.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-dixon-q.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hartley-fmax.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-vanderweele-evalue.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-win-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-mantel-haenszel.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-egger-test.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-dersimonian-laird.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-wilson-interval.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-decision-curve.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-clopper-pearson.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hartung-knapp.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-begg-test.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-peto-odds-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-breslow-day.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fragility-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-brier-score.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-krippendorff-alpha.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-gwet-ac1.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-concordance-correlation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-deming-regression.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-net-reclassification.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-integrated-discrimination.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-restricted-mean-survival.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pabak.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-weighted-kappa.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-average-precision.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-partial-auc.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-f-beta.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-adjusted-rand-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-normalized-mutual-information.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-silhouette-score.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-jensen-shannon-divergence.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-wasserstein-distance.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-expected-calibration-error.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-balanced-accuracy.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fowlkes-mallows-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-davies-bouldin-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-calinski-harabasz-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-dunn-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-homogeneity-score.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-completeness-score.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-v-measure.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-adjusted-mutual-information.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hellinger-distance.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kullback-leibler-divergence.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-total-variation-distance.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-dice-coefficient.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-overlap-coefficient.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-tversky-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-ochiai-coefficient.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kulczynski-similarity.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-renyi-divergence.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bray-curtis-dissimilarity.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-canberra-distance.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pielou-evenness.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-margalef-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-berger-parker-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-atkinson-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-theil-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hoover-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-palma-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-menhinick-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-chao1-richness.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hill-number.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-tsallis-entropy.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-simpson-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-shannon-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-brillouin-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fisher-alpha.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-renyi-entropy.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hartley-entropy.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-min-entropy.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-mcintosh-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-gleason-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-morisita-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-horn-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-simpson-evenness.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-heip-evenness.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-camargo-evenness.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-buzas-evenness.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-alatalo-evenness.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-smith-wilson-evenness.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bulla-evenness.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sorensen-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-renkonen-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-whittaker-beta.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-jaccard-similarity.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cody-beta.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-lande-beta.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-baselga-turnover.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-goods-coverage.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-jackknife-richness.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-ace-richness.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-rarefaction-richness.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bootstrap-richness.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-ruzicka-similarity.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-rao-quadratic-entropy.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hardy-weinberg.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-wright-fst.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-nei-distance.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-levins-niche-breadth.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pianka-overlap.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-morisita-horn-similarity.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-inbreeding-coefficient.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-watterson-theta.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-nucleotide-diversity.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-linkage-disequilibrium.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-narrow-sense-heritability.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-effective-population-size.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-tajima-d.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-haldane-mapping.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-breeders-equation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-net-reproductive-rate.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-lotka-volterra.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kosambi-mapping.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-mutation-selection-balance.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-genetic-drift-variance.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-levins-patch-occupancy.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-species-area-relationship.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-ricker-model.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fst-fixation-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-beverton-holt-recruitment.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-holling-functional-response.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-von-bertalanffy-growth.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kimura-fixation-probability.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-coalescent-ancestor-time.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-nernst-potential.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-q10-temperature-coefficient.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-logistic-population-growth.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-michaelis-menten-kinetics.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-alveolar-gas-equation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-henderson-hasselbalch-equation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kleiber-metabolic-rate.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-nicholson-bailey-model.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hamilton-rule.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cobb-douglas-production.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-solow-steady-state.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-gordon-growth-model.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-capital-asset-pricing-model.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-macaulay-duration.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-little-law-queue.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-erlang-b-blocking.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-black-scholes-option.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sharpe-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sortino-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-treynor-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-information-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-jensen-alpha.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kelly-criterion.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-calmar-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-omega-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-ulcer-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pain-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sterling-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-burke-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-martin-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-gain-to-pain-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-rachev-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-upside-potential-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-appraisal-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-modigliani-performance.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-diversification-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-effective-number-assets.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-active-share.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-tracking-error.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-current-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-quick-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-debt-equity-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-return-on-equity.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-portfolio-turnover.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-return-on-assets.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-gross-margin.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-operating-margin.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-interest-coverage.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cash-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-debt-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-dividend-payout.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-net-margin.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-asset-turnover.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-inventory-turnover.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-receivables-turnover.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-equity-multiplier.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-price-earnings.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-dividend-yield.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-price-book.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-price-sales.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-earnings-yield.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-debt-service-coverage.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fixed-charge-coverage.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-free-cash-flow-yield.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-return-on-invested-capital.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-ebitda-margin.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-return-on-capital-employed.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-book-value-per-share.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cash-conversion-cycle.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cash-flow-margin.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pretax-margin.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-tangible-book-value.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-enterprise-value-multiple.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-price-to-cash-flow.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-operating-cash-flow-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fixed-asset-turnover.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-debt-to-ebitda.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-dupont-decomposition.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sustainable-growth-rate.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-altman-z-score.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cash-flow-to-debt.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-debt-to-capital.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-retained-earnings-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-dividend-coverage.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-capex-to-sales.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sales-to-working-capital.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-days-sales-outstanding.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-days-inventory-outstanding.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-days-payables-outstanding.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-net-debt-to-ebitda.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-equity-to-assets.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-price-to-free-cash-flow.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sales-per-employee.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-profit-per-employee.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-loan-to-value-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-loan-to-deposit-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-capital-adequacy-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-liquidity-coverage-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-net-interest-margin.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cost-to-income-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-nonperforming-loan-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-provision-coverage-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-net-stable-funding-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-efficiency-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-texas-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-leverage-ratio-tier-one.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-return-on-average-assets.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-return-on-average-equity.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cost-of-funds.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-yield-on-earning-assets.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-deposit-beta.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-loan-loss-reserve-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-core-deposit-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-wholesale-funding-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cash-reserve-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-statutory-liquidity-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-priority-sector-lending-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-credit-deposit-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-investment-deposit-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-casa-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-advance-deposit-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-combined-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-loss-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-expense-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-solvency-margin-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-premium-to-surplus-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reserves-to-premium-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-ceded-premium-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-retention-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-underwriting-margin-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-claim-frequency-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-claim-severity-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reinsurance-recoverable-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-investment-income-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-policyholder-surplus-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-unearned-premium-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-agents-balance-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-salvage-subrogation-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-policy-loan-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-surrender-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-lapse-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-persistency-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-mortality-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-morbidity-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-commission-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-acquisition-cost-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-claims-settlement-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reinsurance-dependence-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-investment-yield-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-net-premium-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-incurred-loss-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reserve-development-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-renewal-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-churn-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-quote-conversion-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bind-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hit-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-close-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-submission-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-declination-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-endorsement-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reinstatement-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cancellation-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-audit-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-inspection-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-survey-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-loss-control-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-premium-audit-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-safety-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-compliance-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-training-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-licensing-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-staffing-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-backlog-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-escalation-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-resolution-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-remediation-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-onboarding-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-attrition-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-engagement-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-utilization-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-productivity-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-quality-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-delivery-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-activation-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-adoption-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-satisfaction-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-referral-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-accuracy-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-throughput-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-availability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reliability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-durability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-maintainability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-observability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-recoverability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-portability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-interoperability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-scalability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-elasticity-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-testability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-modularity-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reusability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-extensibility-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-configurability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-deployability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-monitorability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-supportability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-upgradability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-diagnosability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-learnability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-installability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-auditability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-traceability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reproducibility-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-accessibility-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-compatibility-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-flexibility-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-adaptability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-understandability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-controllability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-repeatability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-verifiability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-serviceability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-discoverability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-replaceability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-debuggability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-inspectability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-restartability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-resumability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cancellability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-interchangeability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-substitutability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-undoability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-rollbackability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-replayability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-forkability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-mergeability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-checkpointability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pausability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-schedulability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-retryability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-shardability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cacheability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-batchability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-streamability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-parallelizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-vectorizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-memoizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-compressibility-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-deduplicability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-indexability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-queryability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-filterability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sortability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-rankability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-groupability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-aggregability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pivotability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-searchability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-browsability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-navigability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-findability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-shareability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-printability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-exportability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-importability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-embeddability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-linkability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bookmarkability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-annotatability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-commentability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-subscribability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-followability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-mentionability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-taggability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pinnability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-archivability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reactability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-rateability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-flaggability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-quotability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-highlightability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-collapsibility-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-expandability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-resizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-draggability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hoverability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-clickability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-scrollability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-zoomability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-selectability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-focusability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-swipeability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-tappability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pressability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pinchability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-rotatability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-flippability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-foldability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-dockability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-minimizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-maximizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-closability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hidability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-showability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-lockability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-unlockability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-mutability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-unmutability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-dimmability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-copyability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pasteability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cutability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-movability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-deletability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-renamability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-uploadability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-downloadability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-syncability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-backupability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-restorability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-migratability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-clonability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-snapshotability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-versionability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-branchability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-diffability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-patchability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-revertability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-serializability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-deserializability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-encodability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-decodability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hashability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-comparability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-orderability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-enumerability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-iterability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-traversability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-materializability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-chunkability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-paginability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cursorability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-seekability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-addressability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-routability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fetchability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-savability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-renderability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-parsability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-compilability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-executability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-transpilability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-inlinability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-optimizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-quantizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-prunability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-distillability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-trainability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-calibratability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-regularizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sparsifiability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-augmentability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-labelability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-samplability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-tokenizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-promptability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-groundability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-steerability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-explainability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-generalizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-transferability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-corrigibility-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-legibility-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-contestability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-appealability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-overridability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-interruptibility-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-shutdownability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-governability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-constrainability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-alignability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sandboxability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-revocability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-attestability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-vetoability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-ratifiability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-endorsability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-certifiability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-licensability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-delegatability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-escalatability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-deescalatability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-adjudicability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-arbitrability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-mediability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-enforceability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-waivability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-severability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-indemnifiability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-subrogability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-garnishability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-attachability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-foreclosability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-redeemability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-forfeitability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-escheatability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-leviability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-distrainability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sequestrability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-impoundability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-lienability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-mortgageability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pledgeability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hypothecability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-collateralizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-escrowability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-repleviability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bondability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-insurability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-underwritability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reinsurability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-retrocedability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-securitizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-factorability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-discountability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-negotiability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-guaranteeability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-warrantability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cosignability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-countersignability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-novatability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-setoffability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-nettingability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-marginability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-voidability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-rescindability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-terminability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-renewability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-extendability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-exercisability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-vestability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-lapsability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-expirability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reinstatability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-convertibility-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-refundability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-chargeability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-billability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-invoicability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-payability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-receivability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-collectability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-disbursability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reimbursability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-creditability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-debitability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-settleability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-clearability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-remittability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-withdrawability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-depositability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-allocability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-distributability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-contributability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-apportionability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-capitalizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-amortizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-depreciability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-expensability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-deductibility-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-taxability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-assessability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-appraisability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reconciliability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-matchability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-validatability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-confirmability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-corroborability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-substantiability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-provability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-demonstrability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-falsifiability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-refutability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reviewability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-scrutinizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-examinability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-detectability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-measurability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-quantifiability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-benchmarkability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-profilability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-estimability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-forecastability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-scorability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-tunability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-trackability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-loggability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-alertability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reportability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-dashboardability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-visualizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-chartability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-graphability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-plottability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-mappability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-summarizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-digestibility-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-tabulability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-listability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-narratability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-translatability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-paraphrasability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-citability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-referencability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-excerptability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-footnotability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-glossability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-crossreferencability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bibliographability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-catalogability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-shelveability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-lendability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-borrowability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-reservability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-recallability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-holdability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-waitlistability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-checkinability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-checkoutability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fineability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-accessionability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-deaccessionability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-interlibraryloanability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-weedingability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-circulationability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-preservationability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-digitizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-microfilmability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bindingability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-restorationability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-conservationability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-provenanceability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-classificationability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-deacidifiability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-rebindability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-inventoryability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-shelfreadability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-relabelability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-repairability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-mendability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-laminatability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-encapsulationability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fumigability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-quarantinability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-exhibitionability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-displayability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-storageability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-retrievalability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-transportability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-shippability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-deliverability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-packagability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-palletizability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-crateability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-insulatability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-refrigerability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-freezability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-thawability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-coolability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-warmability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-chillability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-defrostability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-meltability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-boilability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-steamability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bakeability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-roastability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-toastability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-grillability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fryability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-simmerability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-poachability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-braisability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-searability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-stewability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-blanchability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-broilability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sauteability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-microwaveability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-parboilability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-scaldability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-stirfryability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-deepfryability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-airfryability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pressurecookability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-slowcookability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sousvidability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-smokeability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-charability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cureability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-fermentability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pickleability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-dehydratability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-canningability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-brineability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-marinatability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-saltability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-jellyability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bottlingability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-jamability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-jarringability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-freezedryability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sugaringability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-waxability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sealability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-vacuumsealability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-freezeability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-proofability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kneadability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-slicability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-diceability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-grateability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-peelability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-chopability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-minceability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-grindability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-siftability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-whiskability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-stirrability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-blendability-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-erlang-c-waiting.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kingman-waiting-approximation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-black-76-call.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-put-call-parity.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pollaczek-khinchine-waiting.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-value-at-risk-parametric.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cash-or-nothing-call.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kappa-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-lake-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-tobin-q.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-piotroski-f-score.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-beneish-m-score.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-graham-number.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-peg-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-farinelli-tibiletti-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-bernardo-ledoit-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-stutzer-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-adjusted-sharpe-peizer-white.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-probabilistic-sharpe-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-deflated-sharpe-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-minimum-track-record-length.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-generalized-rachev-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-conditional-sharpe-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kappa-3-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kappa-4-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sortino-satchell-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-gain-loss-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-prospect-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cer-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-upr-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-hpm-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-lpm-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-sharpe-lpm-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-omega-lpm-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-omega-excess-return.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-slugging-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-win-loss-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-downside-risk-adjusted-return.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-risk-of-ruin.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-expectancy-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kelly-growth-rate.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-recovery-factor.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-gamblers-ruin.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-optimal-f.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-kelly-fractional.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-half-kelly.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-drawdown-duration.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-ulcer-performance-index.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-time-under-water.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-average-drawdown.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-conditional-drawdown-at-risk.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-drawdown-at-risk.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-max-drawdown-duration.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-pain-duration.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-recovery-time-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-expected-shortfall-drawdown.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-tail-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-expected-tail-loss.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-loss-frequency.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-gain-frequency.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-downside-frequency.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-drawdown-volatility.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-tail-gain-loss-ratio.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-cornish-fisher-var.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-modified-var.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-historical-var.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-monte-carlo-var.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-delta-normal-var.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-skewness-adjusted-var.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-incremental-var.ts": ["core-plugin"],
  "apps/agentts/src/admittance.ts": ["scheduler"],
  "apps/agentts/src/agentts.ts": ["core-plugin"],
  "apps/agentts/src/branch-worker.ts": ["core-plugin"],
  "apps/agentts/src/chat-workflow.ts": ["core-plugin"],
  "apps/agentts/src/checker.ts": ["core-checker"],
  "apps/agentts/src/cli.ts": ["core-cli", "core-direct"],
  "apps/agentts/src/corruption.ts": ["core-snapshot"],
  "apps/agentts/src/cost-model.ts": ["ledger"],
  "apps/agentts/src/decision-model.ts": ["dispatch"],
  "apps/agentts/src/extract.ts": ["core-checker"],
  "apps/agentts/src/gate.ts": ["core-gate"],
  "apps/agentts/src/heartbeat-interval.ts": ["core-lint", "core-plugin", "workers"],
  "apps/agentts/src/host.ts": ["core-plugin"],
  "apps/agentts/src/microarchitecture.ts": ["ledger", "core-lint"],
  "apps/agentts/src/microarchitecture-loop.ts": ["ledger", "core-lint"],
  "apps/agentts/src/profiler.ts": ["core-plugin"],
  "apps/agentts/src/quotas.ts": ["scheduler"],
  "apps/agentts/src/run-ledger.ts": ["ledger"],
  "apps/agentts/src/run-summary.ts": ["core-cli", "attribution"],
  "apps/agentts/src/scheduler.ts": ["scheduler"],
  "apps/agentts/src/snapshot-convert.ts": ["core-snapshot"],
  "apps/agentts/src/task-backend.ts": ["dispatch"],
  "apps/agentts/src/token-budgets.ts": ["ledger", "core-lint"],
  "apps/agentts/src/validate.ts": ["core-direct"],
  "apps/agentts/src/wait-hub.ts": ["core-exec"],
  "apps/agentts/src/watchdog.ts": ["server-restart"],
  "apps/agentts/src/worker-http.ts": ["workers"],
  "apps/agentts/src/worker-protocol.ts": ["workers", "role-targeted-traps"],
  "apps/agentts/src/worker-registry.ts": ["workers"],
  "apps/agentts/src/agentts-worker.ts": ["server-restart", "role-targeted-traps"],
  "apps/agentts/src/slot-resolution.ts": ["role-targeted-traps"],
  "apps/agentts/src/workflow-audit.ts": ["verify-fix"],
  "apps/agentts/workflows/library/bottleneck-detect.ts": ["bottleneck"],
  "apps/agentts/workflows/library/breakdown.ts": ["breakdown"],
  "apps/agentts/workflows/library/concision.ts": ["core-lint"],
  "apps/agentts/workflows/library/coordinator.ts": ["role-targeted-traps"],
  "apps/agentts/workflows/library/main-breakage.ts": ["main-breakage"],
  "apps/agentts/workflows/library/director-loop.ts": ["director-loop"],
  "apps/agentts/workflows/library/four-alarm-check.ts": ["four-alarm-check"],
  "apps/agentts/workflows/library/drive-watcher.ts": ["drive-watcher"],
  "apps/agentts/scripts/drive-watcher-poll.ts": ["drive-watcher"],
  "apps/agentts/workflows/library/consequence-rank.ts": ["briefing"],
  "apps/agentts/workflows/library/daily-brief.ts": ["daily-brief"],
  "apps/agentts/workflows/library/daily-feed.ts": ["feed"],
  "apps/agentts/workflows/library/dependency-mapping.ts": ["deps"],
  "apps/agentts/workflows/library/diagnosis.ts": ["core-cli"],
  "apps/agentts/workflows/library/dispatch.ts": ["dispatch"],
  "apps/agentts/workflows/library/dual-report.ts": ["dual-report"],
  "apps/agentts/workflows/library/gc.ts": ["gc"],
  "apps/agentts/workflows/library/hello.ts": ["core-cli"],
  "apps/agentts/workflows/library/improve-loop.ts": ["core-cli"],
  "apps/agentts/workflows/library/judge-fix-loop.ts": ["core-cli"],
  "apps/agentts/workflows/library/land-queue.ts": ["land-queue"],
  "apps/agentts/workflows/library/lead-loop.ts": ["lead-loop"],
  "apps/agentts/workflows/library/merge.ts": ["merge"],
  "apps/agentts/workflows/library/phase-review.ts": ["core-cli"],
  "apps/agentts/workflows/library/plan-driven-work.ts": ["core-cli"],
  "apps/agentts/workflows/library/pool-promotion.ts": ["workers"],
  "apps/agentts/workflows/library/presentations.ts": ["core-cli"],
  "apps/agentts/workflows/library/push.ts": ["push"],
  "apps/agentts/workflows/library/rebase.ts": ["rebase"],
  "apps/agentts/workflows/library/role-loops.ts": ["lead-loop"],
  "apps/agentts/workflows/library/rubric-review.ts": ["core-cli"],
  "apps/agentts/workflows/library/rubric-shape.ts": ["core-cli"],
  "apps/agentts/workflows/library/run-tests.ts": ["core-worker"],
  "apps/agentts/workflows/library/scheduler.ts": ["scheduler"],
  "apps/agentts/workflows/library/server-restart.ts": ["server-restart"],
  "apps/agentts/workflows/library/test-batching.ts": ["test-batching"],
  "apps/agentts/workflows/library/throughput-report.ts": ["throughput"],
  "apps/agentts/workflows/library/triage.ts": ["triage"],
  "apps/agentts/workflows/library/verify-fix.ts": ["verify-fix"],
  "apps/agentts/workflows/library/vm-recovery.ts": ["vm-recovery"],
  "apps/agentts/workflows/library/worker-lifecycle.ts": ["workers"],
  "apps/agentts/workflows/library/worker.ts": ["workers"],
  // Change-selected fix (review-push): workflow implementation files
  // the old workflows/ prefix rule swallowed as docs. Each maps to
  // the area of the section that covers it.
  "apps/agentts/workflows/library/message-queue.ts": ["lead-loop"],
  "apps/agentts/workflows/library/message-check.ts": ["lead-loop"],
  "apps/agentts/workflows/library/message-send.ts": ["lead-loop"],
  "apps/agentts/workflows/dogfood/daily-ai-briefing.ts": ["briefing"],
  "apps/agentts/workflows/dogfood/briefing-prep.ts": ["briefing"],
  "apps/agentts/workflows/dogfood/briefing-prior-work.ts": ["briefing"],
  "apps/agentts/workflows/dogfood/briefing-worker.ts": ["briefing"],
  "apps/agentts/workflows/dogfood/bugfix-worker.ts": ["core-worker"],
  "apps/agentts/workflows/dogfood/workflow-bugfix-bra54.ts": ["core-plugin", "core-worker"],
  "apps/agentts/workflows/dogfood/briefing-workers.json": ["briefing"],
  // Change-selected fix (review-push): scripts the reads map shows a
  // section reading, plus the never-read helper scripts (a change to
  // one still has to select the workflow it serves).
  "apps/agentts/scripts/message-queue-poll.ts": ["lead-loop"],
  "apps/agentts/scripts/message-queue-send.ts": ["lead-loop"],
  "apps/agentts/scripts/preflight.ts": ["merge"],
  "apps/agentts/scripts/daily-feed-publish.ts": ["feed"],
  "apps/agentts/scripts/scheduler-reassign.ts": ["scheduler"],
  "apps/agentts/scripts/worker-lifecycle.ts": ["workers"],
  "apps/agentts/scripts/triage-rank.ts": ["triage"],
  "apps/agentts/scripts/dependency-graph.ts": ["deps"],
  "apps/agentts/scripts/merge-driver-shape.ts": ["merge"],
  "apps/agentts/scripts/combine-tier1.ts": ["merge"],
  "apps/agentts/scripts/phase1-sections.ts": ["merge"],
  "apps/agentts/scripts/split-tier1-chunks.ts": ["merge"],
  "apps/agentts/scripts/record-copy-manifest.sh": ["merge"],
  "apps/agentts/scripts/build-merge-input.ts": ["merge"],
  // Change-selected fix (review-push): the reads map itself, and the
  // test-support files + fixtures the reads map shows a section
  // reading. Multi-area entries are files shared by sections of
  // different areas (each reading section's area is listed).
  "apps/agentts/section-reads.json": ["merge"],
  "apps/agentts/tests/fixtures/bra124-discover.json": ["briefing"],
  "apps/agentts/tests/fixtures/bra124-pool.json": ["briefing"],
  "apps/agentts/tests/fixtures/bra214-stale-durablets": ["core-trap"],
  "apps/agentts/tests/fixtures/judge-fix-loop-input.json": ["core-plugin", "core-gate", "workers"],
  "apps/agentts/tests/fixtures/never-lands-worker.ts": ["server-restart"],
  "apps/agentts/tests/fixtures/plan-driven-work/bra110-plan-input.json": ["core-cli"],
  "apps/agentts/tests/fixtures/plan-driven-work/mock-plan-input.json": ["core-exec", "core-cli"],
  "apps/agentts/tests/tick-standin.ts": ["core-gate", "briefing", "dispatch"],
  "apps/agentts/tests/workflows/bra71-lib.ts": ["core-snapshot"],
  "apps/agentts/tests/workflows/workflow-bra161-propose.ts": ["ledger"],
  "apps/agentts/tests/workflows/workflow-bra165-ledger.ts": ["ledger"],
  "apps/agentts/tests/workflows/workflow-bra166-audit.ts": ["verify-fix"],
  "apps/agentts/tests/workflows/workflow-bra170-loop.ts": ["ledger"],
  "apps/agentts/tests/workflows/workflow-bra61-slow.ts": ["dispatch"],
  "apps/agentts/tests/workflows/workflow-bra71.ts": ["core-snapshot"],
  "apps/agentts/tests/workflows/workflow-bra72-exec.ts": ["dispatch"],
  "apps/agentts/tests/workflows/workflow-checker-class.ts": ["core-checker"],
  "apps/agentts/tests/workflows/workflow-checker-wiring-pass.ts": ["core-checker"],
  "apps/agentts/tests/workflows/workflow-clock.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-gate-hold.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-idempotency-key.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-matrix.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-automation.ts": ["core-plugin"],
  "apps/agentts/tests/workflows/workflow-judge-fix-loop.ts": ["core-gate"],
  "apps/agentts/tests/run-host-suite.ts": ["core-plugin"],
  "apps/agentts/tests/swap-test-host.ts": ["core-plugin"],
  "apps/agentts/tests/run-worker-pool-suite.ts": ["workers"],
  "apps/agentts/tests/test-tick-driver.ts": ["dispatch"],
  "apps/agentts/tests/test-improve-loop.ts": ["core-cli"],
  "apps/agentts/tests/test-rubric-review.ts": ["core-cli"],
};

/** Map changed files (repo-relative paths) to areas. Returns the
 * areas (in first-seen order), the files that map to no area, and the
 * excluded areas that were selected (test-batching). Resolution order
 * per file: the exact table; a section's `file` field; the
 * `test-<slug>.ts` slug (then the slug with hyphens stripped, for
 * test-bra124-pool.ts -> bra124pool); the prefix rules (plugins ->
 * core-plugin, bench -> suite, the engine -> suite); docs (`.md`,
 * `docs/`) map to nothing. Anything else is unmapped.
 *
 * The `workflows/` prefix rule used to sit here and skip ALL workflow
 * files as docs — so a change to a workflow's own implementation
 * selected nothing. It is gone: the only genuine doc files under
 * workflows/ are `.md` (covered by the `.md` rule), the two `.json`
 * data files carry exact entries or are loud when unregistered, and
 * every workflow `.ts` file resolves through the exact table above.
 * A workflow file with no entry is unmapped (loud on stderr), never
 * silently swallowed. */
export function areasForFiles(
  files: string[],
  sections: Section[],
): { areas: string[]; unmapped: string[]; excluded: string[] } {
  const areas: string[] = [];
  const unmapped: string[] = [];
  const excluded: string[] = [];
  const add = (a: string) => {
    if (AREAS[a]?.excluded) {
      if (!excluded.includes(a)) excluded.push(a);
      return;
    }
    if (!areas.includes(a)) areas.push(a);
  };
  const byFile = new Map<string, Section>();
  for (const s of sections) if (s.file) byFile.set(s.file, s);
  const bySlug = new Map(sections.map((s) => [s.slug, s]));
  for (const f of files) {
    // Normalize to a repo-relative path: the caller may pass paths
    // relative to apps/agentts/ instead of the repo root.
    const p =
      f.startsWith("apps/agentts/") || f.startsWith("packages/")
        ? f
        : "apps/agentts/" + f;
    const exact = FILE_AREA_EXACT[p];
    if (exact) {
      for (const a of exact) add(a);
      continue;
    }
    if (p.startsWith("apps/agentts/tests/test-") && p.endsWith(".ts")) {
      const fromFile = byFile.get(p.replace(/^apps\/agentts\//, ""));
      if (fromFile) {
        add(fromFile.area);
        continue;
      }
      const slug = p.slice("apps/agentts/tests/test-".length, -".ts".length);
      const bySlugHit = bySlug.get(slug) ?? bySlug.get(slug.replace(/-/g, ""));
      if (bySlugHit) {
        add(bySlugHit.area);
        continue;
      }
      unmapped.push(f);
      continue;
    }
    if (p.startsWith("apps/agentts/plugins/")) {
      add("core-plugin");
      continue;
    }
    if (p.startsWith("apps/agentts/bench/")) {
      add("suite");
      continue;
    }
    if (p.startsWith("packages/durablets/")) {
      add("suite");
      continue;
    }
    if (p.endsWith(".md") || p.startsWith("docs/")) {
      // Docs do not affect the tests.
      continue;
    }
    unmapped.push(f);
  }
  return { areas, unmapped, excluded };
}

function loadInventory(): { version: number; sections: Section[] } {
  const raw = fs.readFileSync(INVENTORY, "utf8");
  const inv = JSON.parse(raw) as { version: number; sections: Section[] };
  return inv;
}

function validateShape(inv: { version: number; sections: Section[] }): string[] {
  const problems: string[] = [];
  if (inv.version !== 1) problems.push(`version is ${inv.version}, expected 1`);
  if (!Array.isArray(inv.sections)) {
    problems.push("sections is not an array");
    return problems;
  }
  const seen = new Set<string>();
  const areaCounts = new Map<string, number>();
  let alwaysRunCount = 0;
  for (let i = 0; i < inv.sections.length; i++) {
    const s = inv.sections[i];
    if (typeof s.slug !== "string" || !s.slug) problems.push(`sections[${i}]: bad slug`);
    else if (seen.has(s.slug)) problems.push(`duplicate slug ${s.slug}`);
    else seen.add(s.slug);
    if (s.tier !== 1 && s.tier !== 2 && s.tier !== 3)
      problems.push(`${s.slug}: tier ${s.tier} is not 1, 2, or 3`);
    if (!(s.estSeconds === null || (typeof s.estSeconds === "number" && s.estSeconds >= 0)))
      problems.push(`${s.slug}: estSeconds ${s.estSeconds} is not null or a non-negative number`);
    if (typeof s.label !== "string" || !s.label)
      problems.push(`${s.slug}: label is empty`);
    if (typeof s.area !== "string" || !(s.area in AREAS))
      problems.push(`${s.slug}: area ${JSON.stringify(s.area)} is not a defined area`);
    else areaCounts.set(s.area, (areaCounts.get(s.area) ?? 0) + 1);
    if (typeof s.alwaysRun !== "boolean")
      problems.push(`${s.slug}: alwaysRun ${JSON.stringify(s.alwaysRun)} is not a boolean`);
    else if (s.alwaysRun) alwaysRunCount++;
    if (s.file !== undefined && typeof s.file !== "string")
      problems.push(`${s.slug}: file ${JSON.stringify(s.file)} is not a string`);
  }
  for (const area of Object.keys(AREAS)) {
    if ((areaCounts.get(area) ?? 0) === 0)
      problems.push(`area ${area} has no section`);
  }
  if (alwaysRunCount === 0) problems.push("no section is marked alwaysRun");
  return problems;
}

/** Extract `section <slug> <tier> "..."` call sites from run.sh.
 * Leading whitespace is allowed (the bench call sits in an if);
 * duplicate slugs (bench is defined twice) collapse to one entry. */
function sectionCalls(): Map<string, number> {
  const src = fs.readFileSync(RUNSH, "utf8");
  const calls = new Map<string, number>();
  const re = /^\s*section (\S+) (\d+) "/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const slug = m[1];
    const tier = Number(m[2]);
    if (calls.has(slug) && calls.get(slug) !== tier) {
      // A slug defined twice with different tiers is itself drift.
      calls.set(slug, -1);
    } else {
      calls.set(slug, tier);
    }
  }
  return calls;
}

function cmdList(tierArg: string | null): number {
  const inv = loadInventory();
  const tier = tierArg === null ? 3 : Number(tierArg);
  for (const s of inv.sections) {
    if (s.tier > tier) continue;
    const est = s.estSeconds === null ? "—" : String(s.estSeconds);
    console.log(
      `${s.slug.padEnd(14)} ${String(s.tier).padEnd(4)} ${est.padEnd(4)} ${s.label} ${s.area}`,
    );
  }
  return 0;
}

function cmdCheck(): number {
  const problems: string[] = [];
  let inv: { version: number; sections: Section[] };
  try {
    inv = loadInventory();
  } catch (e) {
    console.error(`inventory check FAILED: cannot read ${INVENTORY}: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  problems.push(...validateShape(inv));
  const calls = sectionCalls();
  const jsonSlugs = new Set(inv.sections.map((s) => s.slug));
  for (const s of inv.sections) {
    if (!calls.has(s.slug)) problems.push(`${s.slug}: in inventory, no section call in run.sh`);
    else if (calls.get(s.slug) === -1)
      problems.push(`${s.slug}: defined twice in run.sh with different tiers`);
    else if (calls.get(s.slug) !== s.tier)
      problems.push(`${s.slug}: tier ${s.tier} in inventory, tier ${calls.get(s.slug)} in run.sh`);
  }
  for (const slug of calls.keys()) {
    if (!jsonSlugs.has(slug)) problems.push(`${slug}: section call in run.sh, no inventory row`);
  }
  // Change-selected coverage (review-push, filing "change-selected
  // tier-1 never selects the message-queue section (or several other
  // sections) for changes to their own implementation files",
  // acceptance (b)): every file a section reads must map to an area,
  // or a change to that file selects nothing. Docs (.md, docs/) map
  // to nothing by design and are skipped; a file mapping only to an
  // excluded area still counts as mapped (its sections run in the
  // full tier-1). A reads-map file that no longer exists on disk is
  // a stale-map note, not a failure — regenerating the map is its
  // own item, and a file that does not exist cannot be changed.
  // The exact table must not carry dead entries either: every key
  // must exist on disk.
  for (const key of Object.keys(FILE_AREA_EXACT)) {
    if (!fs.existsSync(path.join(REPO_ROOT, key)))
      problems.push(`FILE_AREA_EXACT: ${key} does not exist on disk (stale entry)`);
  }
  let readsMap: { sections?: Record<string, string[]> };
  try {
    readsMap = JSON.parse(fs.readFileSync(READS_MAP, "utf8")) as {
      sections?: Record<string, string[]>;
    };
  } catch (e) {
    problems.push(
      `cannot read ${READS_MAP}: ${e instanceof Error ? e.message : String(e)} (regenerate with: bun scripts/preflight.ts scan-reads)`,
    );
    readsMap = {};
  }
  if (readsMap.sections) {
    for (const [slug, files] of Object.entries(readsMap.sections)) {
      for (const f of files) {
        if (f.endsWith(".md") || f.startsWith("docs/")) continue;
        if (!fs.existsSync(path.join(REPO_ROOT, f))) {
          console.error(`note: reads map lists ${f} (read by ${slug}) but it does not exist on disk — regenerate the map`);
          continue;
        }
        const { unmapped } = areasForFiles([f], inv.sections);
        if (unmapped.includes(f))
          problems.push(`${f} (read by ${slug}) maps to no area — a change to it selects no section`);
      }
    }
  }
  if (problems.length > 0) {
    for (const p of problems) console.error(`inventory check FAILED: ${p}`);
    return 1;
  }
  console.log(`inventory check passed: ${inv.sections.length} sections, run.sh agrees`);
  return 0;
}

/** The tier-1 sections for a set of areas: the always-run set plus
 * the tier-1 sections of the named areas, in inventory order,
 * deduped. `suite` selects the full tier-1. Excluded areas are
 * selected out and named loudly on stderr (their sections still run
 * in the full tier-1). */
function selectForAreas(inv: { sections: Section[] }, areas: string[]): Section[] {
  if (areas.includes("suite")) return inv.sections.filter((s) => s.tier === 1);
  const wanted = new Set(areas);
  const picked: Section[] = [];
  for (const s of inv.sections) {
    if (s.tier !== 1) continue;
    if (s.alwaysRun || wanted.has(s.area)) picked.push(s);
  }
  return picked;
}

function cmdSections(args: string[]): number {
  let tier = 3;
  let only: string[] | null = null;
  let areas: string[] | null = null;
  let changeFiles: string[] | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--tier" && i + 1 < args.length) tier = Number(args[++i]);
    else if (args[i].startsWith("--tier=")) tier = Number(args[i].slice("--tier=".length));
    else if (args[i] === "--only" && i + 1 < args.length)
      only = args[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (args[i].startsWith("--only="))
      only = args[i].slice("--only=".length).split(",").map((s) => s.trim()).filter(Boolean);
    else if (args[i] === "--areas" && i + 1 < args.length)
      areas = args[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (args[i].startsWith("--areas="))
      areas = args[i].slice("--areas=".length).split(",").map((s) => s.trim()).filter(Boolean);
    else if (args[i] === "--change-files" && i + 1 < args.length)
      changeFiles = args[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (args[i].startsWith("--change-files="))
      changeFiles = args[i].slice("--change-files=".length).split(",").map((s) => s.trim()).filter(Boolean);
    else {
      console.error(`unknown argument: ${args[i]}`);
      return 2;
    }
  }
  const inv = loadInventory();
  const bySlug = new Map(inv.sections.map((s) => [s.slug, s]));
  if (changeFiles !== null) {
    const { areas: fileAreas, unmapped, excluded } = areasForFiles(changeFiles, inv.sections);
    for (const f of unmapped)
      console.error(`note: ${f} maps to no area — contributes nothing to the selection`);
    for (const a of excluded)
      console.error(
        `note: area ${a} is excluded from change-selected runs — its sections run only in the full tier-1`,
      );
    if (fileAreas.length === 0 && excluded.length === 0)
      console.error(
        "note: no changed file maps to an area — running the always-run set only (the full tier-1 still runs when the runner or the engine changes)",
      );
    const picked = selectForAreas(inv, fileAreas);
    console.log(JSON.stringify(picked.map((s) => ({ slug: s.slug, label: s.label }))));
    return 0;
  }
  if (areas !== null) {
    const unknown = areas.filter((a) => !(a in AREAS));
    if (unknown.length > 0) {
      for (const a of unknown) console.error(`unknown area: ${a}`);
      return 1;
    }
    const excluded = areas.filter((a) => AREAS[a]?.excluded);
    for (const a of excluded)
      console.error(
        `note: area ${a} is excluded from change-selected runs — its sections run only in the full tier-1`,
      );
    const picked = selectForAreas(inv, areas.filter((a) => !AREAS[a]?.excluded));
    console.log(JSON.stringify(picked.map((s) => ({ slug: s.slug, label: s.label }))));
    return 0;
  }
  let picked: Section[];
  if (only !== null) {
    picked = [];
    for (const slug of only) {
      const s = bySlug.get(slug);
      if (!s) {
        console.error(`unknown section: ${slug}`);
        return 1;
      }
      picked.push(s);
    }
  } else {
    picked = inv.sections.filter((s) => s.tier <= tier);
  }
  console.log(JSON.stringify(picked.map((s) => ({ slug: s.slug, label: s.label }))));
  return 0;
}

/** `areas --change-files f,g`: the areas the changed files map to,
 * as JSON [{area, description}] (for the merge workflow's report).
 * Excluded areas are reported too (they are areas the change
 * touches, even though their sections are not selected). */
function cmdAreas(args: string[]): number {
  let changeFiles: string[] | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--change-files" && i + 1 < args.length)
      changeFiles = args[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (args[i].startsWith("--change-files="))
      changeFiles = args[i].slice("--change-files=".length).split(",").map((s) => s.trim()).filter(Boolean);
    else {
      console.error(`unknown argument: ${args[i]}`);
      return 2;
    }
  }
  if (changeFiles === null) {
    console.error("usage: bun scripts/suite-inventory.ts areas --change-files f,g");
    return 2;
  }
  const inv = loadInventory();
  const { areas, unmapped, excluded } = areasForFiles(changeFiles, inv.sections);
  for (const f of unmapped)
    console.error(`note: ${f} maps to no area — contributes nothing to the selection`);
  const all = [...areas];
  for (const a of excluded) if (!all.includes(a)) all.push(a);
  console.log(
    JSON.stringify(all.map((a) => ({ area: a, description: AREAS[a]?.description ?? "" }))),
  );
  return 0;
}

function main(): number {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "list") {
    let tier: string | null = null;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--tier" && i + 1 < rest.length) tier = rest[++i];
      else if (rest[i].startsWith("--tier=")) tier = rest[i].slice("--tier=".length);
      else {
        console.error(`unknown argument: ${rest[i]}`);
        return 2;
      }
    }
    return cmdList(tier);
  }
  if (cmd === "check") return cmdCheck();
  if (cmd === "sections") return cmdSections(rest);
  if (cmd === "areas") return cmdAreas(rest);
  console.error(
    "usage: bun scripts/suite-inventory.ts <list [--tier N] | check | sections --tier N [--only a,b] | sections --areas a,b | sections --change-files f,g | areas --change-files f,g>",
  );
  return 2;
}

process.exit(main());
